import { registerCollection } from './db.ts';
import crypto from 'node:crypto';
import { ReturnsFraudAgent } from '../engine/agent.ts';
import { DEFAULT_RULE_CONFIG } from '../engine/models.ts';
import type { Decision, ReturnRegion, ReturnRequest, RuleConfig } from '../engine/models.ts';
import {
  MERCHANT_NAME_MAX_LEN,
  MERCHANT_NAME_MIN_LEN,
  normalizeStoreDomain,
  ONBOARDING_READ_ONLY_SCOPES,
  enforceMerchantOnboardingScopes,
} from '../engine/rbac.ts';
import type { OnboardingReadOnlyScope } from '../engine/rbac.ts';
import {
  DEFAULT_SEED_MERCHANTS,
  MERCHANT_ID_REGEX,
  buildQuotaForPlan,
  cloneRuleConfig,
  isValidMerchantPlanTier,
  isValidMerchantPlatform,
  isValidMerchantStatus,
  slugifyMerchantName,
} from '../engine/tenants.ts';
import type {
  FleetScaleSummary,
  MerchantApiKeySummary,
  MerchantPlanTier,
  MerchantQuotaConfig,
  MerchantTenant,
  MerchantTenantPlatform,
  MerchantTenantStatus,
  TenantBurstTestResult,
} from '../engine/tenants.ts';

interface StoredTenantApiKey extends MerchantApiKeySummary {
  keyHash: string;
}

interface TenantTokenBucket {
  tokens: number;
  lastRefillMs: number;
  windowStartedMs: number;
  requestsInWindow: number;
  totalRequests: number;
  throttledRequests: number;
}

interface StoredMerchantTenant {
  merchantId: string;
  slug: string;
  name: string;
  domain: string;
  platform: MerchantTenantPlatform;
  region: ReturnRegion;
  status: MerchantTenantStatus;
  planTier: MerchantPlanTier;
  quota: MerchantQuotaConfig;
  policy: RuleConfig;
  scopes: OnboardingReadOnlyScope[];
  apiKeys: StoredTenantApiKey[];
  bucket: TenantTokenBucket;
  evaluatedReturns: number;
  approvedCount: number;
  reviewCount: number;
  deniedCount: number;
  flaggedExposureUsd: number;
  riskScoreSum: number;
  latenciesMs: number[];
  /** Returns scored in one calendar month (month = YYYY-MM). */
  returnsUsage?: { month: string; count: number };
  /** A plan change takes effect on the request rate from the next minute (SHOP-09). */
  pendingQuota?: { quota: MerchantQuotaConfig; effectiveAtMs: number };
  createdAt: string;
  updatedAt: string;
}

const MAX_TENANTS = 1000;
const MAX_KEYS_PER_TENANT = 10;
const MAX_LATENCY_SAMPLES = 100;
const VALID_REGIONS = new Set<ReturnRegion>([
  'Northeast',
  'South',
  'Midwest',
  'West',
  'Europe',
  'APAC',
]);

const tenantsById = new Map<string, StoredMerchantTenant>();

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function mintHashedApiKey(
  slug: string,
  label: string,
  scopes: OnboardingReadOnlyScope[],
  nowIso: string,
  expiresAt: string | null = null
): { stored: StoredTenantApiKey; plaintext: string } {
  const randomSecret = crypto.randomBytes(24).toString('hex');
  const shortSlug = slug.replace(/[^a-z0-9]/g, '').slice(0, 10) || 'mch';
  const plaintext = `rfa_live_${shortSlug}_${randomSecret}`;
  const keyPrefix = `rfa_live_${shortSlug}_${randomSecret.slice(0, 6)}••••`;
  const stored: StoredTenantApiKey = {
    keyId: `key_${crypto.randomBytes(6).toString('hex')}`,
    label: label.trim().slice(0, 60) || 'Scoped API Key',
    keyPrefix,
    keyHash: sha256Hex(plaintext),
    scopes: [...scopes],
    status: 'active',
    createdAt: nowIso,
    lastUsedAt: null,
    expiresAt,
  };
  return { stored, plaintext };
}

function refillTenantBucket(tenant: StoredMerchantTenant, nowMs: number): void {
  if (tenant.pendingQuota && nowMs >= tenant.pendingQuota.effectiveAtMs) {
    // Fill up to the moment of the change at the old rate, then switch to the new plan's rate.
    const at = tenant.pendingQuota.effectiveAtMs;
    const oldRate = tenant.quota.requestsPerMinute / 60_000;
    tenant.bucket.tokens = Math.min(tenant.quota.burstCapacity, tenant.bucket.tokens + Math.max(0, at - tenant.bucket.lastRefillMs) * oldRate);
    tenant.bucket.lastRefillMs = Math.max(tenant.bucket.lastRefillMs, at);
    tenant.quota = tenant.pendingQuota.quota;
    tenant.bucket.tokens = Math.min(tenant.bucket.tokens, tenant.quota.burstCapacity);
    tenant.pendingQuota = undefined;
  }
  const windowMs = 60_000;
  const refillPerMs = tenant.quota.requestsPerMinute / windowMs;
  const elapsed = Math.max(0, nowMs - tenant.bucket.lastRefillMs);
  if (elapsed > 0) {
    tenant.bucket.tokens = Math.min(
      tenant.quota.burstCapacity,
      tenant.bucket.tokens + elapsed * refillPerMs
    );
    tenant.bucket.lastRefillMs = nowMs;
  }
  if (nowMs - tenant.bucket.windowStartedMs >= windowMs) {
    tenant.bucket.windowStartedMs = nowMs;
    tenant.bucket.requestsInWindow = 0;
  }
}

function monthKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

function currentMonthUsage(tenant: StoredMerchantTenant, nowMs: number): number {
  return tenant.returnsUsage && tenant.returnsUsage.month === monthKey(nowMs) ? tenant.returnsUsage.count : 0;
}

function computeP95(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return Number(sorted[idx].toFixed(2));
}

function toPublicTenant(tenant: StoredMerchantTenant, nowMs = Date.now()): MerchantTenant {
  refillTenantBucket(tenant, nowMs);
  const remainingTokens = Math.max(0, Math.floor(tenant.bucket.tokens));
  const utilizationPct =
    tenant.quota.burstCapacity > 0
      ? Math.min(
          100,
          Math.round(
            ((tenant.quota.burstCapacity - remainingTokens) / tenant.quota.burstCapacity) *
              100
          )
        )
      : 0;

  return {
    merchantId: tenant.merchantId,
    slug: tenant.slug,
    name: tenant.name,
    domain: tenant.domain,
    platform: tenant.platform,
    region: tenant.region,
    status: tenant.status,
    planTier: tenant.planTier,
    quota: { ...tenant.quota },
    policy: cloneRuleConfig(tenant.policy),
    scopes: [...tenant.scopes],
    apiKeys: tenant.apiKeys.map(({ keyHash: _omit, ...pub }) => ({ ...pub, scopes: [...pub.scopes] })),
    metrics: {
      evaluatedReturns: tenant.evaluatedReturns,
      approvedCount: tenant.approvedCount,
      reviewCount: tenant.reviewCount,
      deniedCount: tenant.deniedCount,
      flaggedExposureUsd: Number(tenant.flaggedExposureUsd.toFixed(2)),
      requestsInWindow: tenant.bucket.requestsInWindow,
      totalRequests: tenant.bucket.totalRequests,
      throttledRequests: tenant.bucket.throttledRequests,
      remainingTokens,
      returnsThisMonth: currentMonthUsage(tenant, nowMs),
      utilizationPct,
      avgRiskScore:
        tenant.evaluatedReturns > 0
          ? Number((tenant.riskScoreSum / tenant.evaluatedReturns).toFixed(1))
          : 0,
      p95LatencyMs: computeP95(tenant.latenciesMs),
    },
    createdAt: tenant.createdAt,
    updatedAt: tenant.updatedAt,
  };
}

function seedDefaultTenants(): void {
  // Audit/test switch: SEED_DEMO_MERCHANTS=false starts with no demo shops.
  if (tenantsById.size > 0 || process.env.SEED_DEMO_MERCHANTS === 'false') return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  for (const seed of DEFAULT_SEED_MERCHANTS) {
    const policy = cloneRuleConfig(DEFAULT_RULE_CONFIG);
    policy.manualReviewThreshold = seed.manualReviewThreshold;
    policy.denyThreshold = seed.denyThreshold;
    const quota = buildQuotaForPlan(seed.planTier);
    const { stored } = mintHashedApiKey(
      seed.slug,
      'Primary Production Key',
      [...ONBOARDING_READ_ONLY_SCOPES],
      nowIso
    );

    tenantsById.set(seed.merchantId, {
      merchantId: seed.merchantId,
      slug: seed.slug,
      name: seed.name,
      domain: seed.domain,
      platform: seed.platform,
      region: seed.region,
      status: 'active',
      planTier: seed.planTier,
      quota,
      policy,
      scopes: [...ONBOARDING_READ_ONLY_SCOPES],
      apiKeys: [stored],
      bucket: {
        tokens: quota.burstCapacity,
        lastRefillMs: nowMs,
        windowStartedMs: nowMs,
        requestsInWindow: 0,
        totalRequests: 0,
        throttledRequests: 0,
      },
      evaluatedReturns: 0,
      approvedCount: 0,
      reviewCount: 0,
      deniedCount: 0,
      flaggedExposureUsd: 0,
      riskScoreSum: 0,
      latenciesMs: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
}

seedDefaultTenants();

export function listMerchantTenants(options?: {
  merchantIdFilter?: string;
}): { tenants: MerchantTenant[]; fleet: FleetScaleSummary } {
  const nowMs = Date.now();
  const all = Array.from(tenantsById.values());
  const visible = options?.merchantIdFilter
    ? all.filter((t) => t.merchantId === options.merchantIdFilter)
    : all;

  const publicTenants = visible
    .map((t) => toPublicTenant(t, nowMs))
    .sort((a, b) => a.name.localeCompare(b.name));

  let activeMerchants = 0;
  let suspendedMerchants = 0;
  let combinedRpmCapacity = 0;
  let combinedBurstCapacity = 0;
  let totalRequestsInWindow = 0;
  let totalThrottledRequests = 0;
  let totalEvaluatedReturns = 0;
  let totalFlaggedExposureUsd = 0;

  for (const t of publicTenants) {
    if (t.status === 'active') {
      activeMerchants += 1;
      combinedRpmCapacity += t.quota.requestsPerMinute;
      combinedBurstCapacity += t.quota.burstCapacity;
    } else {
      suspendedMerchants += 1;
    }
    totalRequestsInWindow += t.metrics.requestsInWindow;
    totalThrottledRequests += t.metrics.throttledRequests;
    totalEvaluatedReturns += t.metrics.evaluatedReturns;
    totalFlaggedExposureUsd += t.metrics.flaggedExposureUsd;
  }

  return {
    tenants: publicTenants,
    fleet: {
      totalMerchants: publicTenants.length,
      activeMerchants,
      suspendedMerchants,
      combinedRpmCapacity,
      combinedBurstCapacity,
      totalRequestsInWindow,
      totalThrottledRequests,
      totalEvaluatedReturns,
      totalFlaggedExposureUsd: Number(totalFlaggedExposureUsd.toFixed(2)),
    },
  };
}

export function getMerchantTenantById(merchantId: string): MerchantTenant | null {
  const clean = merchantId.trim().toLowerCase();
  const tenant = tenantsById.get(clean);
  return tenant ? toPublicTenant(tenant) : null;
}

export function getMerchantPolicy(merchantId: string | undefined): RuleConfig | null {
  if (!merchantId) return null;
  const tenant = tenantsById.get(merchantId.trim().toLowerCase());
  return tenant ? cloneRuleConfig(tenant.policy) : null;
}

/** Replaces the whole scoring policy of one shop (already checked by the caller). */
export function setMerchantPolicy(merchantId: string, policy: RuleConfig): boolean {
  const tenant = tenantsById.get(merchantId.trim().toLowerCase());
  if (!tenant) return false;
  tenant.policy = cloneRuleConfig(policy);
  tenant.updatedAt = new Date().toISOString();
  return true;
}

export function authenticateTenantApiKey(
  rawToken: string | null | undefined
): { tenant: MerchantTenant; keyId: string } | null {
  if (!rawToken || typeof rawToken !== 'string' || !rawToken.startsWith('rfa_live_')) {
    return null;
  }
  const incomingHash = sha256Hex(rawToken.trim());
  const nowIso = new Date().toISOString();

  for (const tenant of tenantsById.values()) {
    for (const key of tenant.apiKeys) {
      if (key.status !== 'active') continue;
      if (timingSafeHexEquals(incomingHash, key.keyHash)) {
        if (key.expiresAt && Date.parse(key.expiresAt) <= Date.now()) return null; // expired key
        // Record "last used" at most once a minute so normal traffic does not rewrite the shop every call.
        if (!key.lastUsedAt || Date.now() - Date.parse(key.lastUsedAt) > 60_000) key.lastUsedAt = nowIso;
        return { tenant: toPublicTenant(tenant), keyId: key.keyId };
      }
    }
  }
  return null;
}

export function provisionMerchantTenant(input: {
  name: unknown;
  domain: unknown;
  platform: unknown;
  region?: unknown;
  planTier?: unknown;
  requestedScopes?: unknown;
}):
  | { ok: true; tenant: MerchantTenant; initialApiKey: string }
  | { ok: false; status: number; error: string } {
  if (tenantsById.size >= MAX_TENANTS) {
    return {
      ok: false,
      status: 429,
      error: `Maximum multi-tenant fleet capacity (${MAX_TENANTS}) reached.`,
    };
  }

  const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
  if (cleanName.length < MERCHANT_NAME_MIN_LEN || cleanName.length > MERCHANT_NAME_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      error: `Merchant name must be between ${MERCHANT_NAME_MIN_LEN} and ${MERCHANT_NAME_MAX_LEN} characters.`,
    };
  }

  const domainCheck = normalizeStoreDomain(input.domain);
  if (!domainCheck.ok) {
    return { ok: false, status: 400, error: domainCheck.error };
  }
  const cleanDomain = domainCheck.domain;

  for (const existing of tenantsById.values()) {
    if (existing.domain === cleanDomain) {
      return {
        ok: false,
        status: 409,
        error: `A shop for the domain "${cleanDomain}" already exists.`,
      };
    }
    if (existing.name.trim().toLowerCase() === cleanName.toLowerCase()) {
      return {
        ok: false,
        status: 409,
        error: `A shop named "${existing.name}" already exists. Choose a different name.`,
      };
    }
  }

  if (!isValidMerchantPlatform(input.platform)) {
    return {
      ok: false,
      status: 400,
      error: 'Select a valid platform (shopify, loop, narvar, pos_store, erp_wms, or custom).',
    };
  }

  // A missing plan or region gets the default; a wrong one is refused (it is not silently replaced).
  if (input.planTier !== undefined && input.planTier !== null && input.planTier !== '' && !isValidMerchantPlanTier(input.planTier)) {
    return { ok: false, status: 400, error: 'Plan must be starter, growth or enterprise.' };
  }
  if (
    input.region !== undefined && input.region !== null && input.region !== '' &&
    !(typeof input.region === 'string' && VALID_REGIONS.has(input.region as ReturnRegion))
  ) {
    return { ok: false, status: 400, error: `Region must be one of: ${Array.from(VALID_REGIONS).join(', ')}.` };
  }
  const planTier: MerchantPlanTier = isValidMerchantPlanTier(input.planTier) ? input.planTier : 'growth';
  const region: ReturnRegion = (typeof input.region === 'string' && VALID_REGIONS.has(input.region as ReturnRegion) ? input.region : 'Northeast') as ReturnRegion;

  // Enforce strict read-only onboarding scopes on every newly provisioned merchant tenant
  const scopeCheck = enforceMerchantOnboardingScopes(input.requestedScopes);
  if (!scopeCheck.ok) {
    return {
      ok: false,
      status: 403,
      error: scopeCheck.error,
    };
  }

  const slug = slugifyMerchantName(cleanName);
  const merchantId = `mch_${slug.slice(0, 18)}_${crypto.randomBytes(3).toString('hex')}`;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const quota = buildQuotaForPlan(planTier);
  const { stored, plaintext } = mintHashedApiKey(
    slug,
    'Primary Production Key',
    scopeCheck.scopes,
    nowIso
  );

  const created: StoredMerchantTenant = {
    merchantId,
    slug,
    name: cleanName,
    domain: cleanDomain,
    platform: input.platform,
    region,
    status: 'active',
    planTier,
    quota,
    policy: cloneRuleConfig(DEFAULT_RULE_CONFIG),
    scopes: scopeCheck.scopes,
    apiKeys: [stored],
    bucket: {
      tokens: quota.burstCapacity,
      lastRefillMs: nowMs,
      windowStartedMs: nowMs,
      requestsInWindow: 0,
      totalRequests: 0,
      throttledRequests: 0,
    },
    evaluatedReturns: 0,
    approvedCount: 0,
    reviewCount: 0,
    deniedCount: 0,
    flaggedExposureUsd: 0,
    riskScoreSum: 0,
    latenciesMs: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  tenantsById.set(merchantId, created);
  return {
    ok: true,
    tenant: toPublicTenant(created, nowMs),
    initialApiKey: plaintext,
  };
}

/** FUNC-01: change a shop's name or domain. The shop ID and its keys stay the same. */
export function editMerchantDetails(
  merchantId: string,
  patch: { name?: unknown; domain?: unknown }
): { ok: true; tenant: MerchantTenant; changes: string[] } | { ok: false; status: number; error: string } {
  const cleanId = merchantId.trim().toLowerCase();
  const tenant = tenantsById.get(cleanId);
  if (!tenant) return { ok: false, status: 404, error: `Shop "${cleanId}" not found.` };
  const changes: string[] = [];
  let nextName = tenant.name;
  let nextDomain = tenant.domain;
  if (patch.name !== undefined) {
    nextName = typeof patch.name === 'string' ? patch.name.trim() : '';
    if (nextName.length < MERCHANT_NAME_MIN_LEN || nextName.length > MERCHANT_NAME_MAX_LEN) {
      return { ok: false, status: 400, error: `Shop name must be between ${MERCHANT_NAME_MIN_LEN} and ${MERCHANT_NAME_MAX_LEN} characters.` };
    }
  }
  if (patch.domain !== undefined) {
    const check = normalizeStoreDomain(patch.domain);
    if (!check.ok) return { ok: false, status: 400, error: check.error };
    nextDomain = check.domain;
  }
  for (const other of tenantsById.values()) {
    if (other.merchantId === tenant.merchantId) continue;
    if (other.domain === nextDomain) return { ok: false, status: 409, error: `A shop for the domain "${nextDomain}" already exists.` };
    if (other.name.trim().toLowerCase() === nextName.toLowerCase()) {
      return { ok: false, status: 409, error: `A shop named "${other.name}" already exists.` };
    }
  }
  if (nextName !== tenant.name) changes.push(`name "${tenant.name}" -> "${nextName}"`);
  if (nextDomain !== tenant.domain) changes.push(`domain "${tenant.domain}" -> "${nextDomain}"`);
  tenant.name = nextName;
  tenant.domain = nextDomain;
  if (changes.length > 0) tenant.updatedAt = new Date().toISOString();
  return { ok: true, tenant: toPublicTenant(tenant), changes };
}

/** FUNC-01: delete a test shop. The caller has already checked it has no saved decisions or linked people. */
export function deleteMerchantTenant(merchantId: string): { ok: true; name: string } | { ok: false; status: number; error: string } {
  const cleanId = merchantId.trim().toLowerCase();
  const tenant = tenantsById.get(cleanId);
  if (!tenant) return { ok: false, status: 404, error: `Shop "${cleanId}" not found.` };
  tenantsById.delete(cleanId);
  return { ok: true, name: tenant.name };
}

export function updateMerchantTenant(
  merchantId: string,
  patch: {
    status?: unknown;
    planTier?: unknown;
    manualReviewThreshold?: unknown;
    denyThreshold?: unknown;
    highValueThreshold?: unknown;
  },
  canEditPolicy: boolean
): { ok: true; tenant: MerchantTenant; planChange?: { from: MerchantPlanTier; to: MerchantPlanTier } } | { ok: false; status: number; error: string } {
  const cleanId = merchantId.trim().toLowerCase();
  if (!MERCHANT_ID_REGEX.test(cleanId)) {
    return { ok: false, status: 400, error: 'Invalid merchant ID format.' };
  }
  const tenant = tenantsById.get(cleanId);
  if (!tenant) {
    return { ok: false, status: 404, error: `Merchant tenant "${cleanId}" not found.` };
  }

  const wantsPolicyChange =
    patch.manualReviewThreshold !== undefined ||
    patch.denyThreshold !== undefined ||
    patch.highValueThreshold !== undefined;

  if (wantsPolicyChange && !canEditPolicy) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Only Fraud Analysts (rules:edit) can modify tenant scoring thresholds.',
    };
  }

  let planChange: { from: MerchantPlanTier; to: MerchantPlanTier } | undefined;
  if (patch.status !== undefined) {
    if (!isValidMerchantStatus(patch.status)) {
      return { ok: false, status: 400, error: 'Status must be active or suspended.' };
    }
    tenant.status = patch.status;
  }

  if (patch.planTier !== undefined) {
    if (!isValidMerchantPlanTier(patch.planTier)) {
      return { ok: false, status: 400, error: 'Plan tier must be starter, growth, or enterprise.' };
    }
    if (patch.planTier !== tenant.planTier) {
      // SHOP-09: no fresh allowance. Add what has refilled so far at the old rate, keep the tokens left,
      // cap them at the new burst size, and let the new rate start from the next minute.
      const nowMs = Date.now();
      refillTenantBucket(tenant, nowMs);
      const nextQuota = buildQuotaForPlan(patch.planTier);
      planChange = { from: tenant.planTier, to: patch.planTier };
      tenant.planTier = patch.planTier;
      tenant.bucket.tokens = Math.min(tenant.bucket.tokens, nextQuota.burstCapacity);
      if (nextQuota.burstCapacity < tenant.quota.burstCapacity) {
        tenant.quota = { ...tenant.quota, burstCapacity: nextQuota.burstCapacity };
      }
      tenant.pendingQuota = { quota: nextQuota, effectiveAtMs: (Math.floor(nowMs / 60_000) + 1) * 60_000 };
    }
  }

  if (wantsPolicyChange) {
    const nextManual =
      patch.manualReviewThreshold !== undefined
        ? Number(patch.manualReviewThreshold)
        : tenant.policy.manualReviewThreshold;
    const nextDeny =
      patch.denyThreshold !== undefined
        ? Number(patch.denyThreshold)
        : tenant.policy.denyThreshold;
    const nextHighVal =
      patch.highValueThreshold !== undefined
        ? Number(patch.highValueThreshold)
        : tenant.policy.highValueThreshold;

    if (
      !Number.isFinite(nextManual) ||
      !Number.isFinite(nextDeny) ||
      nextManual < 5 ||
      nextDeny > 100 ||
      nextManual >= nextDeny
    ) {
      return {
        ok: false,
        status: 400,
        error: 'manualReviewThreshold must be >= 5 and strictly less than denyThreshold (<= 100).',
      };
    }
    if (!Number.isFinite(nextHighVal) || nextHighVal < 50 || nextHighVal > 50_000) {
      return {
        ok: false,
        status: 400,
        error: 'highValueThreshold must be between $50 and $50,000.',
      };
    }

    tenant.policy.manualReviewThreshold = Math.round(nextManual);
    tenant.policy.denyThreshold = Math.round(nextDeny);
    tenant.policy.highValueThreshold = Math.round(nextHighVal);
  }

  tenant.updatedAt = new Date().toISOString();
  return { ok: true, tenant: toPublicTenant(tenant), planChange };
}

/**
 * Makes a new key. By default the old keys stop working at once ("replace").
 * oldKeys: 'revoke_now' (default), 'keep_24h' (old keys stop in 24 hours) or 'keep' (old keys keep working until revoked).
 */
export function rotateMerchantApiKey(
  merchantId: string,
  options?: {
    label?: unknown;
    oldKeys?: unknown;
    expiresInDays?: unknown;
  }
):
  | {
      ok: true;
      tenant: MerchantTenant;
      plaintextKey: string;
      key: MerchantApiKeySummary;
      oldKeys: 'revoke_now' | 'keep_24h' | 'keep';
      affectedKeyIds: string[];
    }
  | { ok: false; status: number; error: string } {
  const cleanId = merchantId.trim().toLowerCase();
  const tenant = tenantsById.get(cleanId);
  if (!tenant) {
    return { ok: false, status: 404, error: `Merchant tenant "${cleanId}" not found.` };
  }
  if (tenant.status !== 'active') {
    return { ok: false, status: 403, error: 'Cannot mint API keys for a suspended merchant tenant.' };
  }
  const mode = options?.oldKeys === undefined || options.oldKeys === null || options.oldKeys === '' ? 'revoke_now' : options.oldKeys;
  if (mode !== 'revoke_now' && mode !== 'keep_24h' && mode !== 'keep') {
    return { ok: false, status: 400, error: 'oldKeys must be revoke_now, keep_24h or keep.' };
  }
  let expiresAt: string | null = null;
  if (options?.expiresInDays !== undefined && options.expiresInDays !== null && options.expiresInDays !== '') {
    const days = Number(options.expiresInDays);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      return { ok: false, status: 400, error: 'Key expiry must be between 1 and 3650 days.' };
    }
    expiresAt = new Date(Date.now() + Math.round(days) * 86_400_000).toISOString();
  }

  const nowIso = new Date().toISOString();
  const affectedKeyIds: string[] = [];
  for (const k of tenant.apiKeys) {
    if (k.status !== 'active') continue;
    if (mode === 'revoke_now') {
      k.status = 'revoked';
      affectedKeyIds.push(k.keyId);
    } else if (mode === 'keep_24h') {
      const limit = new Date(Date.now() + 24 * 3600_000).toISOString();
      if (!k.expiresAt || k.expiresAt > limit) k.expiresAt = limit;
      affectedKeyIds.push(k.keyId);
    }
  }

  const label =
    typeof options?.label === 'string' && options.label.trim().length >= 2
      ? options.label.trim().slice(0, 60)
      : `Rotated Key (${nowIso.slice(0, 10)})`;

  const { stored, plaintext } = mintHashedApiKey(tenant.slug, label, tenant.scopes, nowIso, expiresAt);
  tenant.apiKeys.unshift(stored);
  if (tenant.apiKeys.length > MAX_KEYS_PER_TENANT) {
    tenant.apiKeys.length = MAX_KEYS_PER_TENANT;
  }
  tenant.updatedAt = nowIso;

  const { keyHash: _omit, ...publicKey } = stored;
  return {
    ok: true,
    tenant: toPublicTenant(tenant),
    plaintextKey: plaintext,
    key: publicKey,
    oldKeys: mode,
    affectedKeyIds,
  };
}

/** The most returns one call may carry on this shop's plan. */
export function getTenantMaxBatchSize(merchantId: string): number {
  const t = tenantsById.get(merchantId.trim().toLowerCase());
  return t ? buildQuotaForPlan(t.planTier).maxBatchSize : 0;
}

/**
 * Consumes 1 token from a specific merchant tenant's isolated quota bucket.
 * Guarantees noisy-neighbor isolation: throttling one merchant never touches any other tenant.
 */
/**
 * cost: tokens for the per-minute rate limit (at least 1 per call).
 * monthlyReturns: returns this call sends, counted against the plan's monthly limit (0 for reads).
 */
export function consumeTenantQuota(merchantId: string, cost = 1, monthlyReturns = 0): {
  allowed: boolean;
  found: boolean;
  suspended: boolean;
  remaining: number;
  limit: number;
  retryAfterSeconds: number;
  /** The plan's returns for this month are used up (allowed is false). */
  monthlyLimitReached?: boolean;
  monthlyLimit?: number;
} {
  const cleanId = merchantId.trim().toLowerCase();
  const tenant = tenantsById.get(cleanId);
  if (!tenant) {
    return {
      allowed: false,
      found: false,
      suspended: false,
      remaining: 0,
      limit: 0,
      retryAfterSeconds: 0,
    };
  }
  if (tenant.status !== 'active') {
    return {
      allowed: false,
      found: true,
      suspended: true,
      remaining: 0,
      limit: tenant.quota.burstCapacity,
      retryAfterSeconds: 0,
    };
  }

  const nowMs = Date.now();
  refillTenantBucket(tenant, nowMs);

  // The plan's monthly return limit. Only calls that send returns count; reads never do.
  const monthly = Math.max(0, Math.floor(monthlyReturns) || 0);
  const monthlyLimit = tenant.quota.maxMonthlyReturns;
  if (monthly > 0 && monthlyLimit > 0 && currentMonthUsage(tenant, nowMs) + monthly > monthlyLimit) {
    const d = new Date(nowMs);
    const nextMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return {
      allowed: false,
      found: true,
      suspended: false,
      remaining: 0,
      limit: tenant.quota.burstCapacity,
      retryAfterSeconds: Math.max(1, Math.ceil((nextMonth - nowMs) / 1000)),
      monthlyLimitReached: true,
      monthlyLimit,
    };
  }

  // SHOP-07: one token per return (a batch of 500 costs 500), not one per call.
  const tokensNeeded = Math.max(1, Math.min(Math.floor(cost) || 1, tenant.quota.burstCapacity));
  if (tenant.bucket.tokens >= tokensNeeded) {
    tenant.bucket.tokens -= tokensNeeded;
    tenant.bucket.requestsInWindow += tokensNeeded;
    tenant.bucket.totalRequests += tokensNeeded;
    const monthNow = monthKey(nowMs);
    if (!tenant.returnsUsage || tenant.returnsUsage.month !== monthNow) tenant.returnsUsage = { month: monthNow, count: 0 };
    tenant.returnsUsage.count += monthly;
    return {
      allowed: true,
      found: true,
      suspended: false,
      remaining: Math.max(0, Math.floor(tenant.bucket.tokens)),
      limit: tenant.quota.burstCapacity,
      retryAfterSeconds: 0,
    };
  }

  tenant.bucket.throttledRequests += tokensNeeded;
  const refillPerSec = tenant.quota.requestsPerMinute / 60;
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((tokensNeeded - tenant.bucket.tokens) / Math.max(0.01, refillPerSec))
  );
  return {
    allowed: false,
    found: true,
    suspended: false,
    remaining: 0,
    limit: tenant.quota.burstCapacity,
    retryAfterSeconds,
  };
}

export function recordTenantDecisionMetric(
  merchantId: string | undefined,
  decision: Decision,
  latencyMs: number
): void {
  if (!merchantId) return;
  const tenant = tenantsById.get(merchantId.trim().toLowerCase());
  if (!tenant) return;

  tenant.evaluatedReturns += 1;
  if (decision.action === 'approve') tenant.approvedCount += 1;
  else if (decision.action === 'manual_review') tenant.reviewCount += 1;
  else tenant.deniedCount += 1;

  if (decision.flagged || decision.action !== 'approve') {
    tenant.flaggedExposureUsd += decision.total_value;
  }
  tenant.riskScoreSum += decision.risk_score;
  tenant.latenciesMs.push(Math.max(0.05, latencyMs));
  if (tenant.latenciesMs.length > MAX_LATENCY_SAMPLES) {
    tenant.latenciesMs.shift();
  }
  tenant.updatedAt = new Date().toISOString();
}

/**
 * Executes a bounded server-side burst test against one merchant's isolated
 * policy and token-bucket rate limiter to verify multi-tenant throughput and
 * noisy-neighbor isolation at scale.
 */
export function runTenantBurstLoadTest(
  merchantId: string,
  requestedCallsRaw: unknown
):
  | { ok: true; result: TenantBurstTestResult; tenant: MerchantTenant }
  | { ok: false; status: number; error: string } {
  const cleanId = merchantId.trim().toLowerCase();
  const tenant = tenantsById.get(cleanId);
  if (!tenant) {
    return { ok: false, status: 404, error: `Merchant tenant "${cleanId}" not found.` };
  }
  if (tenant.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: `Merchant "${tenant.name}" is suspended and cannot accept traffic.`,
    };
  }

  const parsed = Number(requestedCallsRaw ?? 25);
  const requestedCalls = Math.max(1, Math.min(250, Math.round(Number.isFinite(parsed) ? parsed : 25)));

  // Snapshot sibling buckets to verify zero cross-tenant token drain
  const siblingSnapshots = new Map<string, number>();
  for (const [id, other] of tenantsById.entries()) {
    if (id !== cleanId) siblingSnapshots.set(id, other.bucket.totalRequests);
  }

  const agent = new ReturnsFraudAgent(tenant.policy);
  // SHOP-08: the test runs on its own copy of the limits. The shop's real allowance and statistics are never touched.
  const sim = { tokens: tenant.quota.burstCapacity, last: Date.now() };
  let acceptedCalls = 0;
  let throttledCalls = 0;
  let approvedCount = 0;
  let reviewCount = 0;
  let deniedCount = 0;
  const runLatencies: number[] = [];
  const nowIso = new Date().toISOString();
  const orderIso = new Date(Date.now() - 5 * 86_400_000).toISOString();

  for (let i = 0; i < requestedCalls; i += 1) {
    const simNow = Date.now();
    sim.tokens = Math.min(
      tenant.quota.burstCapacity,
      sim.tokens + ((simNow - sim.last) * tenant.quota.requestsPerMinute) / 60_000
    );
    sim.last = simNow;
    if (sim.tokens < 1) {
      throttledCalls += 1;
      continue;
    }
    sim.tokens -= 1;

    acceptedCalls += 1;
    const isHighRisk = i % 5 === 0;
    const isMediumRisk = i % 3 === 0 && !isHighRisk;
    const req: ReturnRequest = {
      request_id: `BURST-${tenant.slug.toUpperCase().slice(0, 6)}-${Date.now().toString(36).slice(-4)}-${i + 1}`,
      merchant_id: cleanId,
      region: tenant.region,
      customer: {
        customer_id: `C-${tenant.slug}-${i + 1}`,
        email: `shopper${i + 1}@${tenant.domain}`,
        account_created: isHighRisk ? orderIso : '2023-05-01T00:00:00Z',
        lifetime_orders: isHighRisk ? 1 : 18,
        lifetime_returns: isHighRisk ? 1 : isMediumRisk ? 9 : 2,
        prior_fraud_flags: isHighRisk ? 2 : 0,
        loyalty_tier: isHighRisk ? 'standard' : isMediumRisk ? 'silver' : 'gold',
      },
      items: [
        {
          sku: `SKU-${(i % 9) + 101}`,
          name: isHighRisk ? 'High-Value Flagship Device' : 'Standard Catalog SKU',
          category: isHighRisk ? 'electronics' : isMediumRisk ? 'apparel' : 'general',
          unit_price: isHighRisk ? 1299 : isMediumRisk ? 320 : 85,
          quantity: 1,
        },
      ],
      order_date: orderIso,
      return_date: nowIso,
      reason: isHighRisk ? 'wardrobing' : isMediumRisk ? 'changed_mind' : 'wrong_size',
      opened: isHighRisk || isMediumRisk,
      original_packaging: !isHighRisk,
    };

    const t0 = performance.now();
    const decision = agent.process(req);
    const latency = Number(Math.max(0.05, performance.now() - t0).toFixed(2));
    runLatencies.push(latency);

    if (decision.action === 'approve') approvedCount += 1;
    else if (decision.action === 'manual_review') reviewCount += 1;
    else deniedCount += 1;
  }

  let isolatedSiblingsUnaffected = true;
  for (const [id, prevCount] of siblingSnapshots.entries()) {
    const current = tenantsById.get(id)?.bucket.totalRequests ?? prevCount;
    if (current !== prevCount) {
      isolatedSiblingsUnaffected = false;
      break;
    }
  }

  const avgLatencyMs =
    runLatencies.length > 0
      ? Number((runLatencies.reduce((a, b) => a + b, 0) / runLatencies.length).toFixed(2))
      : 0;

  const publicTenant = toPublicTenant(tenant);
  return {
    ok: true,
    tenant: publicTenant,
    result: {
      merchantId: tenant.merchantId,
      merchantName: tenant.name,
      requestedCalls,
      acceptedCalls,
      throttledCalls,
      approvedCount,
      reviewCount,
      deniedCount,
      avgLatencyMs,
      p95LatencyMs: computeP95(runLatencies),
      remainingTokens: Math.max(0, Math.floor(sim.tokens)),
      simulated: true,
      isolatedSiblingsUnaffected,
      ranAt: nowIso,
    },
  };
}

/** Sets a shop's usage statistics back to zero (not its plan, keys or policy). */
export function resetTenantCounters(
  merchantId: string
): { ok: true; tenant: MerchantTenant } | { ok: false; status: number; error: string } {
  const tenant = tenantsById.get(merchantId.trim().toLowerCase());
  if (!tenant) return { ok: false, status: 404, error: 'Shop not found.' };
  tenant.evaluatedReturns = 0;
  tenant.approvedCount = 0;
  tenant.reviewCount = 0;
  tenant.deniedCount = 0;
  tenant.flaggedExposureUsd = 0;
  tenant.riskScoreSum = 0;
  tenant.latenciesMs = [];
  // The month's usage is what the plan and billing count, so a counter reset never clears it.
  tenant.bucket.totalRequests = 0;
  tenant.bucket.throttledRequests = 0;
  tenant.bucket.requestsInWindow = 0;
  tenant.updatedAt = new Date().toISOString();
  return { ok: true, tenant: toPublicTenant(tenant) };
}

export function resetTenantManagerForTests(): void {
  tenantsById.clear();
  seedDefaultTenants();
}

// =========================================================================
// DATABASE PERSISTENCE (shops, plans, key hashes, counters). See db.ts.
// The live request-rate bucket is short-lived and rebuilt fresh at start-up.
// =========================================================================
export function registerTenantPersistence(): void {
  registerCollection<StoredMerchantTenant>({
    table: 'tenants',
    id: (t) => t.merchantId,
    extraColumns: ['slug', 'status', 'plan_tier'],
    extra: (t) => [t.slug, t.status, t.planTier],
    serialize: (t) => {
      const { bucket: _bucket, ...rest } = t;
      return rest;
    },
    deserialize: (d: Omit<StoredMerchantTenant, 'bucket'>) => {
      const nowMs = Date.now();
      return {
        ...d,
        quota: { ...buildQuotaForPlan(d.planTier), ...d.quota, maxBatchSize: buildQuotaForPlan(d.planTier).maxBatchSize },
        bucket: {
          tokens: d.quota.burstCapacity,
          lastRefillMs: nowMs,
          windowStartedMs: nowMs,
          requestsInWindow: 0,
          totalRequests: 0,
          throttledRequests: 0,
        },
      } as StoredMerchantTenant;
    },
    read: () => Array.from(tenantsById.values()),
    hydrate: (rows) => {
      tenantsById.clear();
      for (const t of rows) tenantsById.set(t.merchantId, t);
    },
    orderBy: 'seq ASC',
  });
}
