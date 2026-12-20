import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { deleteWorkspaceMany, listWorkspace, putWorkspace } from '../workspaceApi';
import type { AuthenticatedUser, UserRole, WorkspaceViewId } from '../engine/rbac';
import { escapeCsvCell } from '../engine/queueCsv';

export type InteractionCategory =
  | 'navigation'
  | 'search'
  | 'config_change'
  | 'queue_action'
  | 'tenant_scope';

export interface InteractionEvent {
  id: string;
  timestamp: string;
  category: InteractionCategory;
  action: string;
  label: string;
  view: WorkspaceViewId;
  actorUserId: string;
  actorRole: UserRole;
  metadata?: Record<string, string | number | boolean>;
}

export interface AnalyticsViewCount {
  view: WorkspaceViewId;
  count: number;
  sharePct: number;
}

export interface AnalyticsSearchTerm {
  query: string;
  count: number;
  lastSearchedAt: string;
  lastView: WorkspaceViewId;
}

export interface AnalyticsHourlyBucket {
  hourLabel: string;
  navigation: number;
  search: number;
  config_change: number;
  other: number;
  total: number;
}

export interface AnalyticsSummary {
  totalEvents: number;
  navigationCount: number;
  searchCount: number;
  configChangeCount: number;
  queueActionCount: number;
  tenantScopeCount: number;
  uniqueOperators: number;
  topViews: AnalyticsViewCount[];
  topSearchTerms: AnalyticsSearchTerm[];
  recentConfigChanges: InteractionEvent[];
  hourlyBuckets: AnalyticsHourlyBucket[];
}

const MAX_STORED_EVENTS = 500;
const SENSITIVE_KEY_PATTERN = /(password|token|secret|key|auth|cookie|totp|recovery)/i;

let cachedEvents: InteractionEvent[] | null = null;
const listeners = new Set<() => void>();
let lastRecordedSearchKey = '';
let lastRecordedSearchAt = 0;
let activeActorContext: { userId: string; role: UserRole } = {
  userId: 'operator',
  role: 'fraud_analyst',
};

export function setActiveAnalyticsActor(
  actor: Pick<AuthenticatedUser, 'userId' | 'role'> | null | undefined
): void {
  if (!actor) return;
  activeActorContext = {
    userId: sanitizeText(actor.userId, 64) || 'operator',
    role: actor.role,
  };
}

function sanitizeText(value: string, maxLen = 120): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sanitizeMetadata(
  raw?: Record<string, string | number | boolean | undefined>
): Record<string, string | number | boolean> | undefined {
  if (!raw) return undefined;
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || SENSITIVE_KEY_PATTERN.test(k)) continue;
    if (typeof v === 'string') {
      clean[k] = sanitizeText(v, 100);
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      clean[k] = v;
    } else if (typeof v === 'boolean') {
      clean[k] = v;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

// Usage events are saved on the server (PostgreSQL). The browser only keeps a copy in memory.
function loadEventsFromStorage(): InteractionEvent[] {
  if (cachedEvents === null) cachedEvents = [];
  return cachedEvents;
}

function isInteractionEvent(item: unknown): item is InteractionEvent {
  return (
    Boolean(item) &&
    typeof item === 'object' &&
    typeof (item as InteractionEvent).id === 'string' &&
    typeof (item as InteractionEvent).timestamp === 'string' &&
    typeof (item as InteractionEvent).category === 'string' &&
    typeof (item as InteractionEvent).action === 'string' &&
    typeof (item as InteractionEvent).label === 'string'
  );
}

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

/** Load this person's saved usage events from the server. Call after sign-in. */
export async function hydrateInteractionEvents(): Promise<void> {
  const records = await listWorkspace<unknown>('analytics_event');
  const events = records
    .map((r) => r.data)
    .filter(isInteractionEvent)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, MAX_STORED_EVENTS);
  cachedEvents = events;
  notifyListeners();
}

/** Forget the in-memory copy (used on sign-out). */
export function resetInteractionEvents(): void {
  cachedEvents = [];
  notifyListeners();
}

function persistAndNotify(nextEvents: InteractionEvent[]): void {
  cachedEvents = nextEvents;
  notifyListeners();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InteractionEvent[] {
  return loadEventsFromStorage();
}

export function appendInteractionEvent(input: {
  category: InteractionCategory;
  action: string;
  label: string;
  view: WorkspaceViewId;
  actorUserId?: string;
  actorRole?: UserRole;
  metadata?: Record<string, string | number | boolean | undefined>;
}): InteractionEvent {
  const event: InteractionEvent = {
    id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    category: input.category,
    action: sanitizeText(input.action, 60),
    label: sanitizeText(input.label, 140),
    view: input.view,
    actorUserId: sanitizeText(input.actorUserId ?? activeActorContext.userId, 64),
    actorRole: input.actorRole ?? activeActorContext.role,
    metadata: sanitizeMetadata(input.metadata),
  };

  const current = loadEventsFromStorage();
  const next = [event, ...current].slice(0, MAX_STORED_EVENTS);
  persistAndNotify(next);
  void putWorkspace('analytics_event', event.id, event);
  return event;
}

export function recordSearchInteraction(params: {
  query: string;
  view: WorkspaceViewId;
  resultCount?: number;
  actorUserId?: string;
  actorRole?: UserRole;
}): InteractionEvent | null {
  const cleanQuery = sanitizeText(params.query, 100);
  if (cleanQuery.length < 2) return null;

  const dedupeKey = `${params.view}::${cleanQuery.toLowerCase()}`;
  const now = Date.now();
  if (dedupeKey === lastRecordedSearchKey && now - lastRecordedSearchAt < 4000) {
    return null;
  }
  lastRecordedSearchKey = dedupeKey;
  lastRecordedSearchAt = now;

  return appendInteractionEvent({
    category: 'search',
    action: 'search_query',
    label: `Searched "${cleanQuery}"`,
    view: params.view,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
    metadata: {
      query: cleanQuery,
      ...(typeof params.resultCount === 'number' ? { results: params.resultCount } : {}),
    },
  });
}

export function clearInteractionAnalytics(): void {
  lastRecordedSearchKey = '';
  lastRecordedSearchAt = 0;
  persistAndNotify([]);
  void deleteWorkspaceMany('analytics_event');
}

export function computeAnalyticsSummary(events: InteractionEvent[]): AnalyticsSummary {
  let navigationCount = 0;
  let searchCount = 0;
  let configChangeCount = 0;
  let queueActionCount = 0;
  let tenantScopeCount = 0;

  const operators = new Set<string>();
  const viewCounts = new Map<WorkspaceViewId, number>();
  const searchTerms = new Map<
    string,
    { query: string; count: number; lastSearchedAt: string; lastView: WorkspaceViewId }
  >();
  const recentConfigChanges: InteractionEvent[] = [];

  // Build rolling 6-hour buckets ending at current hour
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const bucketMap = new Map<number, AnalyticsHourlyBucket>();
  const bucketOrder: number[] = [];
  for (let i = 5; i >= 0; i--) {
    const slotMs = now.getTime() - i * 3_600_000;
    const slotDate = new Date(slotMs);
    const hourLabel = slotDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    bucketOrder.push(slotMs);
    bucketMap.set(slotMs, {
      hourLabel,
      navigation: 0,
      search: 0,
      config_change: 0,
      other: 0,
      total: 0,
    });
  }

  for (const ev of events) {
    operators.add(ev.actorUserId);

    if (ev.category === 'navigation') {
      navigationCount += 1;
      viewCounts.set(ev.view, (viewCounts.get(ev.view) ?? 0) + 1);
    } else if (ev.category === 'search') {
      searchCount += 1;
      const rawQuery =
        typeof ev.metadata?.query === 'string' && ev.metadata.query.trim()
          ? ev.metadata.query.trim()
          : ev.label;
      const key = rawQuery.toLowerCase();
      const existing = searchTerms.get(key);
      if (existing) {
        existing.count += 1;
        if (ev.timestamp > existing.lastSearchedAt) {
          existing.lastSearchedAt = ev.timestamp;
          existing.lastView = ev.view;
        }
      } else {
        searchTerms.set(key, {
          query: rawQuery,
          count: 1,
          lastSearchedAt: ev.timestamp,
          lastView: ev.view,
        });
      }
    } else if (ev.category === 'config_change') {
      configChangeCount += 1;
      if (recentConfigChanges.length < 10) {
        recentConfigChanges.push(ev);
      }
    } else if (ev.category === 'queue_action') {
      queueActionCount += 1;
    } else if (ev.category === 'tenant_scope') {
      tenantScopeCount += 1;
    }

    const evDate = new Date(ev.timestamp);
    if (!Number.isNaN(evDate.getTime())) {
      evDate.setMinutes(0, 0, 0);
      const bucket = bucketMap.get(evDate.getTime());
      if (bucket) {
        bucket.total += 1;
        if (ev.category === 'navigation') bucket.navigation += 1;
        else if (ev.category === 'search') bucket.search += 1;
        else if (ev.category === 'config_change') bucket.config_change += 1;
        else bucket.other += 1;
      }
    }
  }

  const totalNav = Math.max(1, navigationCount);
  const topViews: AnalyticsViewCount[] = Array.from(viewCounts.entries())
    .map(([view, count]) => ({
      view,
      count,
      sharePct: Math.round((count / totalNav) * 100),
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const topSearchTerms: AnalyticsSearchTerm[] = Array.from(searchTerms.values())
    .sort((a, b) => b.count - a.count || b.lastSearchedAt.localeCompare(a.lastSearchedAt))
    .slice(0, 8);

  const hourlyBuckets = bucketOrder.map((ms) => bucketMap.get(ms)!);

  return {
    totalEvents: events.length,
    navigationCount,
    searchCount,
    configChangeCount,
    queueActionCount,
    tenantScopeCount,
    uniqueOperators: operators.size,
    topViews,
    topSearchTerms,
    recentConfigChanges,
    hourlyBuckets,
  };
}

export function buildInteractionEventsCsv(events: InteractionEvent[]): string {
  const escapeCell = escapeCsvCell; // same protection as every other export (commas, quotes, formulas)
  const header = ['timestamp', 'category', 'action', 'view', 'label', 'actor_user_id', 'actor_role', 'metadata'];
  const rows = events.map((ev) => [
    ev.timestamp,
    ev.category,
    ev.action,
    ev.view,
    ev.label,
    ev.actorUserId,
    ev.actorRole,
    ev.metadata ? JSON.stringify(ev.metadata) : '',
  ]);
  return [header.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join(
    '\n'
  );
}

export function useInteractionAnalytics(actor?: Pick<AuthenticatedUser, 'userId' | 'role'> | null) {
  const events = useSyncExternalStore(subscribe, getSnapshot, () => []);

  const summary = useMemo(() => computeAnalyticsSummary(events), [events]);

  const actorUserId = actor?.userId ?? 'operator';
  const actorRole: UserRole = actor?.role ?? 'fraud_analyst';

  const trackEvent = useCallback(
    (input: {
      category: InteractionCategory;
      action: string;
      label: string;
      view: WorkspaceViewId;
      metadata?: Record<string, string | number | boolean | undefined>;
    }) =>
      appendInteractionEvent({
        ...input,
        actorUserId,
        actorRole,
      }),
    [actorRole, actorUserId]
  );

  const trackNavigation = useCallback(
    (params: {
      fromView: WorkspaceViewId;
      toView: WorkspaceViewId;
      via?: 'sidebar' | 'shortcut' | 'redirect';
      toLabel?: string;
    }) =>
      appendInteractionEvent({
        category: 'navigation',
        action: params.via === 'shortcut' ? 'keyboard_shortcut_nav' : 'view_click',
        label: params.toLabel ? `Navigated to ${params.toLabel}` : `Navigated to ${params.toView}`,
        view: params.toView,
        actorUserId,
        actorRole,
        metadata: {
          from: params.fromView,
          to: params.toView,
          via: params.via ?? 'sidebar',
        },
      }),
    [actorRole, actorUserId]
  );

  const trackSearch = useCallback(
    (params: { query: string; view: WorkspaceViewId; resultCount?: number }) =>
      recordSearchInteraction({
        ...params,
        actorUserId,
        actorRole,
      }),
    [actorRole, actorUserId]
  );

  const trackConfigChange = useCallback(
    (params: {
      setting: string;
      summary: string;
      view: WorkspaceViewId;
      scope?: string;
      metadata?: Record<string, string | number | boolean | undefined>;
    }) =>
      appendInteractionEvent({
        category: 'config_change',
        action: params.setting,
        label: params.summary,
        view: params.view,
        actorUserId,
        actorRole,
        metadata: {
          ...(params.scope ? { scope: params.scope } : {}),
          ...params.metadata,
        },
      }),
    [actorRole, actorUserId]
  );

  const trackQueueAction = useCallback(
    (params: { action: string; label: string; count?: number }) =>
      appendInteractionEvent({
        category: 'queue_action',
        action: params.action,
        label: params.label,
        view: 'queue',
        actorUserId,
        actorRole,
        metadata: typeof params.count === 'number' ? { count: params.count } : undefined,
      }),
    [actorRole, actorUserId]
  );

  const trackTenantScope = useCallback(
    (params: { merchantId: string; merchantLabel: string; view: WorkspaceViewId }) =>
      appendInteractionEvent({
        category: 'tenant_scope',
        action: 'merchant_scope_changed',
        label: `Switched scope to ${params.merchantLabel}`,
        view: params.view,
        actorUserId,
        actorRole,
        metadata: { merchantId: params.merchantId },
      }),
    [actorRole, actorUserId]
  );

  const clearEvents = useCallback(() => {
    clearInteractionAnalytics();
  }, []);

  const exportCsv = useCallback(() => {
    return buildInteractionEventsCsv(events);
  }, [events]);

  return {
    events,
    summary,
    trackEvent,
    trackNavigation,
    trackSearch,
    trackConfigChange,
    trackQueueAction,
    trackTenantScope,
    clearEvents,
    exportCsv,
  };
}
