import { randomUUID } from 'node:crypto';
import { registerCollection } from './db.ts';
import type { RuleConfig } from '../engine/models.ts';

/**
 * History of every change to scoring rules (RULE-01): who, when, what changed (old and new value).
 * Kept in PostgreSQL, so it survives restarts. scope is "global" or a shop id.
 */
export interface PolicyChange {
  id: string;
  scope: string;
  kind: 'save' | 'reset' | 'restore';
  at: string;
  by: { userId: string; name: string; role: string };
  note: string;
  changes: Array<{ field: string; from: unknown; to: unknown }>;
  before: RuleConfig;
  after: RuleConfig;
}

const MAX_MEMORY = 500;
const store: PolicyChange[] = [];

function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else {
    out.set(prefix, value);
  }
}

/** Lists every setting that differs between two rule sets, with old and new value. */
export function diffPolicies(before: RuleConfig, after: RuleConfig): PolicyChange['changes'] {
  const a = new Map<string, unknown>();
  const b = new Map<string, unknown>();
  flatten(before, '', a);
  flatten(after, '', b);
  const keys = new Set([...a.keys(), ...b.keys()]);
  const changes: PolicyChange['changes'] = [];
  for (const k of keys) {
    const from = a.get(k);
    const to = b.get(k);
    if (JSON.stringify(from) !== JSON.stringify(to)) changes.push({ field: k, from, to });
  }
  return changes.sort((x, y) => x.field.localeCompare(y.field));
}

export function recordPolicyChange(input: {
  scope: string;
  kind: PolicyChange['kind'];
  by: PolicyChange['by'];
  note?: string;
  before: RuleConfig;
  after: RuleConfig;
}): PolicyChange | null {
  const changes = diffPolicies(input.before, input.after);
  if (changes.length === 0) return null;
  const entry: PolicyChange = {
    id: randomUUID(),
    scope: input.scope,
    kind: input.kind,
    at: new Date().toISOString(),
    by: input.by,
    note: (input.note ?? '').slice(0, 500),
    changes,
    before: JSON.parse(JSON.stringify(input.before)),
    after: JSON.parse(JSON.stringify(input.after)),
  };
  store.unshift(entry);
  if (store.length > MAX_MEMORY) store.length = MAX_MEMORY;
  return entry;
}

export function listPolicyChanges(scope: string, limit = 50, offset = 0): { items: PolicyChange[]; total: number } {
  const all = store.filter((c) => c.scope === scope);
  return { items: all.slice(offset, offset + limit), total: all.length };
}

export function getPolicyChange(id: string): PolicyChange | undefined {
  return store.find((c) => c.id === id);
}

export function registerPolicyHistoryPersistence(): void {
  registerCollection<PolicyChange>({
    table: 'policy_changes',
    id: (c) => c.id,
    extraColumns: ['scope', 'changed_at'],
    extra: (c) => [c.scope, c.at],
    immutable: true,
    keepWhenTrimmed: true,
    read: () => store,
    hydrate: (rows) => {
      store.length = 0;
      store.push(...rows.slice(0, MAX_MEMORY));
    },
    loadLimit: MAX_MEMORY,
  });
}
