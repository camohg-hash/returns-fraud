import { toast } from './toast';
import { setRolePermissionOverrides } from './engine/rbac';
/**
 * Client for /api/workspace/:kind. Everything the screens used to save in the browser
 * (rule templates, email report templates and send log, case reviews, queue overrides
 * and flags, returns added to the queue, usage analytics) is saved on the server in
 * PostgreSQL. The browser keeps only the sign-in token, in this tab's sessionStorage.
 */
export type WorkspaceKind =
  | 'policy_template'
  | 'email_report_template'
  | 'email_dispatch_log'
  | 'case_review'
  | 'queue_override'
  | 'queue_flag'
  | 'queue_return'
  | 'analytics_event';

export interface WorkspaceRecord<T = unknown> {
  id: string;
  data: T;
  ownerUserId: string;
  createdAt: string;
  updatedAt: string;
}

let sessionToken: string | null = null;

/** Called by the app whenever the signed-in session changes. */
export function setWorkspaceAuthToken(token: string | null): void {
  sessionToken = token;
}

/** Sends a JSON request to the server with the signed-in session. */
export async function sessionPost<T = unknown>(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: T }> {
  const resp = await fetch(path, { method: 'POST', headers: headers(true), body: JSON.stringify(body) });
  const data = (await resp.json().catch(() => ({}))) as T;
  return { ok: resp.ok, status: resp.status, data };
}

/** The signed-in session header, for any call to this server (for example /api/console/try). */
export function sessionAuthHeader(): Record<string, string> {
  return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
}

function headers(json = false): Record<string, string> {
  return {
    'X-Requested-With': 'ReturnsFraudConsole',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
  };
}

async function readJson<T>(res: Response): Promise<T & { ok?: boolean; error?: string }> {
  return (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
}

export async function listWorkspace<T>(kind: WorkspaceKind): Promise<Array<WorkspaceRecord<T>>> {
  if (!sessionToken) return [];
  try {
    const res = await fetch(`/api/workspace/${kind}`, { headers: headers() });
    const body = await readJson<{ items?: Array<WorkspaceRecord<T>> }>(res);
    return res.ok && body.ok && Array.isArray(body.items) ? body.items : [];
  } catch {
    return [];
  }
}

export async function putWorkspace(
  kind: WorkspaceKind,
  id: string,
  data: object
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/workspace/${kind}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: headers(true),
      body: JSON.stringify({ data }),
    });
    const body = await readJson<unknown>(res);
    if (res.ok && body.ok) return { ok: true };
    const error = body.error ?? 'Could not save.';
    toast.error(error);
    return { ok: false, error };
  } catch {
    toast.error('Could not reach the server. Your change was not saved.');
    return { ok: false, error: 'Could not reach the server.' };
  }
}

export async function putWorkspaceBulk(
  kind: WorkspaceKind,
  items: Array<{ id: string; data: object }>
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (items.length === 0) return { ok: true };
  try {
    for (let i = 0; i < items.length; i += 500) {
      const res = await fetch(`/api/workspace/${kind}/bulk`, {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({ items: items.slice(i, i + 500) }),
      });
      const body = await readJson<unknown>(res);
      if (!res.ok || !body.ok) {
        const error = body.error ?? 'Could not save.';
        toast.error(error);
        return { ok: false, error };
      }
    }
    return { ok: true };
  } catch {
    toast.error('Could not reach the server. Your change was not saved.');
    return { ok: false, error: 'Could not reach the server.' };
  }
}

export async function deleteWorkspace(kind: WorkspaceKind, id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/workspace/${kind}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: headers(),
    });
    if (!res.ok) toast.error('Could not delete the item.');
    return res.ok;
  } catch {
    toast.error('Could not reach the server. The item was not deleted.');
    return false;
  }
}

/** Remove the listed items, or every item of this type when `ids` is omitted. */
export async function deleteWorkspaceMany(kind: WorkspaceKind, ids?: string[]): Promise<boolean> {
  try {
    const res = await fetch(`/api/workspace/${kind}`, {
      method: 'DELETE',
      headers: headers(true),
      body: ids ? JSON.stringify({ ids }) : undefined,
    });
    if (!res.ok) toast.error('Could not delete the items.');
    return res.ok;
  } catch {
    toast.error('Could not reach the server. The items were not deleted.');
    return false;
  }
}

/**
 * Subscribes to the live event stream. The stream is protected: each connection first asks
 * for a one-time ticket with the sign-in token. If the connection drops, a new ticket is
 * requested and it reconnects. Returns a function that stops the subscription.
 */
export function subscribeConsoleEvents(options: {
  listeners: Record<string, (event: MessageEvent) => void>;
  onOpen?: () => void;
  onError?: () => void;
}): () => void {
  let stopped = false;
  let source: EventSource | null = null;
  let retryTimer: number | undefined;
  let delayMs = 2000;

  const scheduleRetry = () => {
    if (stopped) return;
    options.onError?.();
    retryTimer = window.setTimeout(() => void connect(), delayMs);
    delayMs = Math.min(delayMs * 2, 30_000);
  };

  const connect = async () => {
    if (stopped) return;
    let ticket: string | null = null;
    if (sessionToken) {
      try {
        const res = await fetch('/api/console/events/ticket', { method: 'POST', headers: headers() });
        const body = await readJson<{ ticket?: string }>(res);
        if (res.ok && body.ok && body.ticket) ticket = body.ticket;
      } catch {
        ticket = null;
      }
    }
    if (stopped) return;
    if (!ticket) {
      scheduleRetry();
      return;
    }
    const es = new EventSource(`/api/console/events/stream?ticket=${encodeURIComponent(ticket)}`);
    source = es;
    es.onopen = () => {
      delayMs = 2000;
      options.onOpen?.();
    };
    es.onerror = () => {
      // A used ticket cannot be reused, so close and start again with a new one.
      es.close();
      if (source === es) source = null;
      scheduleRetry();
    };
    for (const [name, handler] of Object.entries(options.listeners)) {
      es.addEventListener(name, handler as EventListener);
    }
  };

  void connect();
  return () => {
    stopped = true;
    if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    source?.close();
    source = null;
  };
}

/** What each role may do. Loaded after sign-in, and again whenever the administrator changes it. */
export interface PermissionMatrix {
  roles: Record<string, string[]>;
  defaults: Record<string, string[]>;
  locked: string[];
}

export async function loadPermissionMatrix(): Promise<PermissionMatrix | null> {
  if (!sessionToken) return null;
  try {
    const res = await fetch('/api/auth/permissions', { headers: headers() });
    const body = await readJson<Partial<PermissionMatrix>>(res);
    if (!res.ok || !body.ok || !body.roles) return null;
    setRolePermissionOverrides(body.roles);
    return { roles: body.roles, defaults: body.defaults ?? {}, locked: body.locked ?? [] };
  } catch {
    return null;
  }
}
