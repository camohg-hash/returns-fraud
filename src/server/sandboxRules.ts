import { registerCollection, registerValue } from './db.ts';

export interface SandboxRulesConfig {
  enforced: boolean;
  allowPolicyMutationsInSandbox: boolean;
  allowDestructiveDeletesInSandbox: boolean;
  allowExternalWebhooksInSandbox: boolean;
  requireMfaForConsoleMutations: boolean;
  blockProductionIdentifiersInSandbox: boolean;
  maxBatchSize: number;
  maxSingleReturnValueUsd: number;
}

export interface SandboxViolationRecord {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  rule: string;
  reason: string;
  actor: string;
}

export interface SandboxEvaluationResult {
  allowed: boolean;
  status?: number;
  code?: string;
  rule?: string;
  error?: string;
}

export const DEFAULT_SANDBOX_RULES: SandboxRulesConfig = {
  enforced: true,
  allowPolicyMutationsInSandbox: false,
  allowDestructiveDeletesInSandbox: false,
  allowExternalWebhooksInSandbox: false,
  requireMfaForConsoleMutations: true,
  blockProductionIdentifiersInSandbox: true,
  maxBatchSize: 25,
  maxSingleReturnValueUsd: 25_000,
};

let activeSandboxRules: SandboxRulesConfig = { ...DEFAULT_SANDBOX_RULES };
const violationLog: SandboxViolationRecord[] = [];
let totalViolationsBlocked = 0;
let violationSeq = 0;

export function getActiveSandboxRules(): SandboxRulesConfig {
  return { ...activeSandboxRules };
}

export function getSandboxRulesSummary(): {
  rules: SandboxRulesConfig;
  totalViolationsBlocked: number;
  recentViolations: SandboxViolationRecord[];
} {
  return {
    rules: getActiveSandboxRules(),
    totalViolationsBlocked,
    recentViolations: violationLog.slice(0, 30),
  };
}

export function recordSandboxViolation(params: {
  method: string;
  path: string;
  rule: string;
  reason: string;
  actor?: string;
}): SandboxViolationRecord {
  totalViolationsBlocked += 1;
  violationSeq += 1;
  const entry: SandboxViolationRecord = {
    id: `sbx_${Date.now().toString(36)}_${String(violationSeq).padStart(4, '0')}`,
    timestamp: new Date().toISOString(),
    method: params.method.toUpperCase(),
    path: params.path,
    rule: params.rule,
    reason: params.reason,
    actor: params.actor ?? 'anonymous_sandbox',
  };
  violationLog.unshift(entry);
  if (violationLog.length > 100) {
    violationLog.length = 100;
  }
  return entry;
}

export function updateSandboxRules(patch: Partial<SandboxRulesConfig>): {
  ok: true;
  rules: SandboxRulesConfig;
} | { ok: false; error: string } {
  const next: SandboxRulesConfig = { ...activeSandboxRules };

  if (typeof patch.allowPolicyMutationsInSandbox === 'boolean') {
    next.allowPolicyMutationsInSandbox = patch.allowPolicyMutationsInSandbox;
  }
  if (typeof patch.allowDestructiveDeletesInSandbox === 'boolean') {
    next.allowDestructiveDeletesInSandbox = patch.allowDestructiveDeletesInSandbox;
  }
  if (typeof patch.allowExternalWebhooksInSandbox === 'boolean') {
    next.allowExternalWebhooksInSandbox = patch.allowExternalWebhooksInSandbox;
  }
  if (patch.maxBatchSize !== undefined) {
    const n = Number(patch.maxBatchSize);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { ok: false, error: 'maxBatchSize must be an integer between 1 and 100.' };
    }
    next.maxBatchSize = n;
  }
  if (patch.maxSingleReturnValueUsd !== undefined) {
    const n = Number(patch.maxSingleReturnValueUsd);
    if (!Number.isFinite(n) || n < 100 || n > 100_000) {
      return {
        ok: false,
        error: 'maxSingleReturnValueUsd must be a number between 100 and 100,000.',
      };
    }
    next.maxSingleReturnValueUsd = Math.round(n);
  }

  // Non-negotiable fail-closed sandbox safety invariants cannot be disabled
  next.enforced = true;
  next.requireMfaForConsoleMutations = true;
  next.blockProductionIdentifiersInSandbox = true;

  activeSandboxRules = next;
  return { ok: true, rules: getActiveSandboxRules() };
}

function isPolicyMutationRoute(method: string, routePath: string): boolean {
  const m = method.toUpperCase();
  if (m === 'PUT' && (routePath === '/policy' || routePath === '/rate-limit' || routePath === '/alerts/abuse-routing' || routePath === '/sandbox-rules')) {
    return true;
  }
  if (m === 'POST' && (routePath === '/policy/reset' || routePath === '/rate-limit/reset')) {
    return true;
  }
  return false;
}

function isExternalWebhookRoute(method: string, routePath: string): boolean {
  const m = method.toUpperCase();
  if (routePath.startsWith('/alerts/webhooks') && (m === 'POST' || m === 'PATCH' || m === 'DELETE')) {
    return true;
  }
  if (routePath === '/alerts/abuse-routing/test' && m === 'POST') {
    return true;
  }
  return false;
}

function isDestructiveDeleteRoute(method: string, routePath: string): boolean {
  const m = method.toUpperCase();
  if (m !== 'DELETE') return false;
  return (
    routePath === '/decisions' ||
    routePath === '/events' ||
    routePath === '/webhooks/logs' ||
    routePath.startsWith('/alerts/')
  );
}

/**
 * Evaluates an incoming /api/v1/* request against active Sandbox Rules.
 * Callers authenticated with a production FRAUD_AGENT_API_KEY or an MFA-verified
 * operational Fraud Analyst session bypass sandbox-only restrictions.
 */
export function evaluateSandboxRequest(params: {
  method: string;
  path: string;
  body?: unknown;
  isProductionApiKey: boolean;
  isMfaVerifiedOperator: boolean;
  envHeader?: string;
  apiKeyHeader?: string;
  actorLabel?: string;
}): SandboxEvaluationResult {
  const rules = activeSandboxRules;
  if (!rules.enforced) {
    return { allowed: true };
  }

  const method = params.method.toUpperCase();
  const routePath = params.path.split('?')[0] || '/';
  const inSandboxContext = !params.isProductionApiKey;

  // 1. Block production environment headers / production key prefixes in sandbox mode
  if (inSandboxContext && rules.blockProductionIdentifiersInSandbox) {
    const envVal = (params.envHeader ?? '').trim().toLowerCase();
    const keyVal = (params.apiKeyHeader ?? '').trim();
    if (envVal === 'production' || envVal === 'prod' || keyVal.startsWith('rfa_prod_')) {
      const reason =
        'Production environment headers or rfa_prod_ credentials are rejected while operating in enforced Sandbox mode.';
      recordSandboxViolation({
        method,
        path: routePath,
        rule: 'blockProductionIdentifiersInSandbox',
        reason,
        actor: params.actorLabel,
      });
      return {
        allowed: false,
        status: 403,
        code: 'SANDBOX_PRODUCTION_BLOCKED',
        rule: 'blockProductionIdentifiersInSandbox',
        error: reason,
      };
    }
  }

  // Size limits apply to every caller, including the master API key and MFA-verified operators (SCORE-06)
  // 5. Enforce batch size cap on /returns/batch and /events/batch
  if (method === 'POST' && (routePath === '/returns/batch' || routePath === '/events/batch')) {
    const b = params.body as
      | { requests?: unknown; events?: unknown; payloads?: unknown }
      | unknown[]
      | null;
    const list = Array.isArray(b)
      ? b
      : Array.isArray(b?.requests)
        ? b.requests
        : Array.isArray(b?.payloads)
          ? b.payloads
          : Array.isArray(b?.events)
            ? b.events
            : null;
    if (list && list.length > rules.maxBatchSize) {
      const reason = `Sandbox batch cap exceeded (${list.length} > ${rules.maxBatchSize} items max per batch).`;
      recordSandboxViolation({
        method,
        path: routePath,
        rule: 'maxBatchSize',
        reason,
        actor: params.actorLabel,
      });
      return {
        allowed: false,
        status: 400,
        code: 'SANDBOX_BATCH_LIMIT_EXCEEDED',
        rule: 'maxBatchSize',
        error: reason,
      };
    }
  }

  // 6. Enforce single-return USD ceiling on sandbox scoring requests
  if (method === 'POST' && routePath === '/returns/score') {
    type Line = { unit_price?: unknown; quantity?: unknown };
    const raw = params.body as { items?: Line[]; request?: { items?: Line[] } } | null;
    const lines = Array.isArray(raw?.items) ? raw!.items : Array.isArray(raw?.request?.items) ? raw!.request!.items : null;
    if (lines) {
      const totalValue = lines.reduce((sum, item) => {
        const price = Number(item?.unit_price ?? 0);
        const qty = Number(item?.quantity ?? 1);
        if (!Number.isFinite(price) || !Number.isFinite(qty) || price < 0 || qty < 0) return sum;
        return sum + price * qty;
      }, 0);
      if (totalValue > rules.maxSingleReturnValueUsd) {
        const reason = `Sandbox single-return value cap exceeded ($${totalValue.toFixed(2)} > $${rules.maxSingleReturnValueUsd.toLocaleString()} limit).`;
        recordSandboxViolation({
          method,
          path: routePath,
          rule: 'maxSingleReturnValueUsd',
          reason,
          actor: params.actorLabel,
        });
        return {
          allowed: false,
          status: 400,
          code: 'SANDBOX_VALUE_LIMIT_EXCEEDED',
          rule: 'maxSingleReturnValueUsd',
          error: reason,
        };
      }
    }
  }


  // MFA-verified operators or production API key callers are authorized for privileged mutations
  if (params.isProductionApiKey || params.isMfaVerifiedOperator) {
    return { allowed: true };
  }

  // 2. Block policy / rate-limit / abuse-routing mutations in sandbox mode
  if (!rules.allowPolicyMutationsInSandbox && isPolicyMutationRoute(method, routePath)) {
    const reason =
      'Sandbox rule blocked policy or rate-limit mutation. Authenticate with an MFA-verified Fraud Analyst session or production API key.';
    recordSandboxViolation({
      method,
      path: routePath,
      rule: 'allowPolicyMutationsInSandbox',
      reason,
      actor: params.actorLabel,
    });
    return {
      allowed: false,
      status: 403,
      code: 'SANDBOX_RULE_VIOLATION',
      rule: 'allowPolicyMutationsInSandbox',
      error: reason,
    };
  }

  // 3. Block destructive ledger / log deletes in sandbox mode
  if (!rules.allowDestructiveDeletesInSandbox && isDestructiveDeleteRoute(method, routePath)) {
    const reason =
      'Sandbox rule blocked destructive DELETE on audit ledgers or event logs. MFA-verified Fraud Analyst authentication is required.';
    recordSandboxViolation({
      method,
      path: routePath,
      rule: 'allowDestructiveDeletesInSandbox',
      reason,
      actor: params.actorLabel,
    });
    return {
      allowed: false,
      status: 403,
      code: 'SANDBOX_RULE_VIOLATION',
      rule: 'allowDestructiveDeletesInSandbox',
      error: reason,
    };
  }

  // 4. Block external outbound webhook mutations/dispatches in sandbox mode
  if (!rules.allowExternalWebhooksInSandbox && isExternalWebhookRoute(method, routePath)) {
    const reason =
      'Sandbox rule blocked outbound webhook configuration or dispatch. MFA-verified administrator authentication is required.';
    recordSandboxViolation({
      method,
      path: routePath,
      rule: 'allowExternalWebhooksInSandbox',
      reason,
      actor: params.actorLabel,
    });
    return {
      allowed: false,
      status: 403,
      code: 'SANDBOX_RULE_VIOLATION',
      rule: 'allowExternalWebhooksInSandbox',
      error: reason,
    };
  }

  return { allowed: true };
}

export function resetSandboxRulesForTests(): void {
  activeSandboxRules = { ...DEFAULT_SANDBOX_RULES };
  violationLog.length = 0;
  totalViolationsBlocked = 0;
  violationSeq = 0;
}

// DATABASE PERSISTENCE (sandbox limits and the log of blocked requests). See db.ts.
export function registerSandboxPersistence(): void {
  registerValue<SandboxRulesConfig>({
    key: 'sandbox_rules',
    read: () => activeSandboxRules,
    hydrate: (v) => {
      activeSandboxRules = { ...DEFAULT_SANDBOX_RULES, ...v };
    },
  });
  registerValue<{ total: number; seq: number }>({
    key: 'sandbox_counters',
    read: () => ({ total: totalViolationsBlocked, seq: violationSeq }),
    hydrate: (v) => {
      totalViolationsBlocked = v.total;
      violationSeq = v.seq;
    },
  });
  registerCollection<SandboxViolationRecord>({
    table: 'sandbox_violations',
    id: (v) => v.id,
    immutable: true,
    read: () => violationLog,
    hydrate: (rows) => {
      violationLog.length = 0;
      violationLog.push(...rows.slice(0, 100));
    },
    loadLimit: 100,
  });
}

/** For erasing one customer's personal data: the stored blocked requests, changed in place by the caller. */
export function violationRecordsForErase(): object[] {
  return violationLog as unknown as object[];
}
