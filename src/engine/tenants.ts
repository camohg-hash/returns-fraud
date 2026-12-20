import { DEFAULT_RULE_CONFIG } from './models.ts';
import type { ReturnRegion, RuleConfig } from './models.ts';
import { ONBOARDING_READ_ONLY_SCOPES } from './rbac.ts';
import type { OnboardingReadOnlyScope } from './rbac.ts';

export type MerchantPlanTier = 'starter' | 'growth' | 'enterprise';
export type MerchantTenantStatus = 'active' | 'suspended';
export type MerchantTenantPlatform =
  | 'shopify'
  | 'loop'
  | 'narvar'
  | 'pos_store'
  | 'erp_wms'
  | 'custom';

export interface MerchantQuotaConfig {
  planTier: MerchantPlanTier;
  requestsPerMinute: number;
  burstCapacity: number;
  maxMonthlyReturns: number;
  /** Largest batch of returns one call may carry. */
  maxBatchSize: number;
  concurrentStreams: number;
  isolationMode: 'dedicated_policy_and_ledger';
}

export interface MerchantApiKeySummary {
  keyId: string;
  label: string;
  keyPrefix: string;
  scopes: OnboardingReadOnlyScope[];
  status: 'active' | 'revoked';
  createdAt: string;
  lastUsedAt: string | null;
  /** After this time the key stops working (null = no expiry). */
  expiresAt?: string | null;
}

export interface MerchantTenantMetrics {
  evaluatedReturns: number;
  approvedCount: number;
  reviewCount: number;
  deniedCount: number;
  flaggedExposureUsd: number;
  requestsInWindow: number;
  totalRequests: number;
  throttledRequests: number;
  remainingTokens: number;
  /** Returns scored this calendar month (each return in a batch counts). */
  returnsThisMonth: number;
  utilizationPct: number;
  avgRiskScore: number;
  p95LatencyMs: number;
}

export interface MerchantTenant {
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
  apiKeys: MerchantApiKeySummary[];
  metrics: MerchantTenantMetrics;
  createdAt: string;
  updatedAt: string;
}

export interface FleetScaleSummary {
  totalMerchants: number;
  activeMerchants: number;
  suspendedMerchants: number;
  combinedRpmCapacity: number;
  combinedBurstCapacity: number;
  totalRequestsInWindow: number;
  totalThrottledRequests: number;
  totalEvaluatedReturns: number;
  totalFlaggedExposureUsd: number;
}

export interface TenantBurstTestResult {
  merchantId: string;
  merchantName: string;
  requestedCalls: number;
  acceptedCalls: number;
  throttledCalls: number;
  approvedCount: number;
  reviewCount: number;
  deniedCount: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  remainingTokens: number;
  /** The test used its own copy of the limits; the shop's real numbers were not changed. */
  simulated?: boolean;
  isolatedSiblingsUnaffected: boolean;
  ranAt: string;
}

export const PLAN_TIER_PRESETS: Record<
  MerchantPlanTier,
  {
    label: string;
    requestsPerMinute: number;
    burstCapacity: number;
    maxMonthlyReturns: number;
    maxBatchSize: number;
    concurrentStreams: number;
  }
> = {
  starter: {
    label: 'Starter',
    requestsPerMinute: 120,
    burstCapacity: 180,
    maxMonthlyReturns: 25_000,
    maxBatchSize: 50,
    concurrentStreams: 4,
  },
  growth: {
    label: 'Growth',
    requestsPerMinute: 600,
    burstCapacity: 900,
    maxMonthlyReturns: 250_000,
    maxBatchSize: 200,
    concurrentStreams: 16,
  },
  enterprise: {
    label: 'Enterprise',
    requestsPerMinute: 3_000,
    burstCapacity: 4_500,
    maxMonthlyReturns: 2_500_000,
    maxBatchSize: 500,
    concurrentStreams: 64,
  },
};

export const MERCHANT_ID_REGEX = /^[a-z0-9_-]{3,48}$/;

export function isValidMerchantPlanTier(value: unknown): value is MerchantPlanTier {
  return value === 'starter' || value === 'growth' || value === 'enterprise';
}

export function isValidMerchantStatus(value: unknown): value is MerchantTenantStatus {
  return value === 'active' || value === 'suspended';
}

export function isValidMerchantPlatform(value: unknown): value is MerchantTenantPlatform {
  return (
    value === 'shopify' ||
    value === 'loop' ||
    value === 'narvar' ||
    value === 'pos_store' ||
    value === 'erp_wms' ||
    value === 'custom'
  );
}

export function cloneRuleConfig(base: RuleConfig = DEFAULT_RULE_CONFIG): RuleConfig {
  return {
    ...base,
    returnAbuseAutomation: {
      ...base.returnAbuseAutomation,
      autoDenySignals: [...base.returnAbuseAutomation.autoDenySignals],
    },
    abuseAlertRouting: {
      customerService: {
        ...base.abuseAlertRouting.customerService,
        recipients: [...base.abuseAlertRouting.customerService.recipients],
        signals: [...base.abuseAlertRouting.customerService.signals],
      },
      fraudOperations: {
        ...base.abuseAlertRouting.fraudOperations,
        recipients: [...base.abuseAlertRouting.fraudOperations.recipients],
        signals: [...base.abuseAlertRouting.fraudOperations.signals],
      },
    },
    automatedMitigations: base.automatedMitigations.map((m) => ({ ...m })),
    alwaysReviewAbove: base.alwaysReviewAbove ?? null,
    reasonAliases: { ...(base.reasonAliases ?? {}) },
    conditions: base.conditions ? { ...base.conditions, highAbuseCategories: [...base.conditions.highAbuseCategories] } : undefined,
    weights: { ...base.weights },
  };
}

export function buildQuotaForPlan(planTier: MerchantPlanTier): MerchantQuotaConfig {
  const preset = PLAN_TIER_PRESETS[planTier];
  return {
    planTier,
    requestsPerMinute: preset.requestsPerMinute,
    burstCapacity: preset.burstCapacity,
    maxMonthlyReturns: preset.maxMonthlyReturns,
    maxBatchSize: preset.maxBatchSize,
    concurrentStreams: preset.concurrentStreams,
    isolationMode: 'dedicated_policy_and_ledger',
  };
}

export function slugifyMerchantName(name: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return clean || 'merchant';
}

export const DEFAULT_SEED_MERCHANTS: Array<{
  merchantId: string;
  slug: string;
  name: string;
  domain: string;
  platform: MerchantTenantPlatform;
  region: ReturnRegion;
  planTier: MerchantPlanTier;
  manualReviewThreshold: number;
  denyThreshold: number;
}> = [
  {
    merchantId: 'mch_nordic_tech',
    slug: 'nordic_tech',
    name: 'Nordic Electronics Co.',
    domain: 'nordic-electronics.myshopify.com',
    platform: 'shopify',
    region: 'Northeast',
    planTier: 'enterprise',
    manualReviewThreshold: 32,
    denyThreshold: 62,
  },
  {
    merchantId: 'mch_atelier_moda',
    slug: 'atelier_moda',
    name: 'Atelier Moda Apparel',
    domain: 'returns.ateliermoda.eu',
    platform: 'loop',
    region: 'Europe',
    planTier: 'growth',
    manualReviewThreshold: 35,
    denyThreshold: 65,
  },
  {
    merchantId: 'mch_summit_retail',
    slug: 'summit_retail',
    name: 'Summit Retail Stores',
    domain: 'pos.summitretail.us',
    platform: 'pos_store',
    region: 'South',
    planTier: 'enterprise',
    manualReviewThreshold: 35,
    denyThreshold: 65,
  },
  {
    merchantId: 'mch_harbor_home',
    slug: 'harbor_home',
    name: 'Harbor Home Goods',
    domain: 'harborhome.com',
    platform: 'narvar',
    region: 'West',
    planTier: 'starter',
    manualReviewThreshold: 45,
    denyThreshold: 72,
  },
];

export function buildDefaultClientMerchants(): MerchantTenant[] {
  const nowIso = new Date().toISOString();
  return DEFAULT_SEED_MERCHANTS.map((seed) => {
    const policy = cloneRuleConfig(DEFAULT_RULE_CONFIG);
    policy.manualReviewThreshold = seed.manualReviewThreshold;
    policy.denyThreshold = seed.denyThreshold;
    const quota = buildQuotaForPlan(seed.planTier);
    return {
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
      apiKeys: [
        {
          keyId: `key_${seed.slug}_primary`,
          label: 'Primary Production Key',
          keyPrefix: `rfa_live_${seed.slug.slice(0, 6)}_••••`,
          scopes: [...ONBOARDING_READ_ONLY_SCOPES],
          status: 'active',
          createdAt: nowIso,
          lastUsedAt: null,
        },
      ],
      metrics: {
        evaluatedReturns: 0,
        approvedCount: 0,
        reviewCount: 0,
        deniedCount: 0,
        flaggedExposureUsd: 0,
        requestsInWindow: 0,
        totalRequests: 0,
        throttledRequests: 0,
        remainingTokens: quota.burstCapacity,
        returnsThisMonth: 0,
        utilizationPct: 0,
        avgRiskScore: 0,
        p95LatencyMs: 0,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  });
}

export function resolveRequestMerchantId(
  request: { merchant_id?: string; request_id: string; region?: string; purchase_store_id?: string; items?: Array<{ category?: string }> }
): string {
  if (
    typeof request.merchant_id === 'string' &&
    MERCHANT_ID_REGEX.test(request.merchant_id.trim().toLowerCase())
  ) {
    return request.merchant_id.trim().toLowerCase();
  }
  const store = (request.purchase_store_id ?? '').toUpperCase();
  if (store.includes('DAL') || store.includes('HOU') || store.includes('POS')) {
    return 'mch_summit_retail';
  }
  const primaryCat = request.items?.[0]?.category?.toLowerCase() ?? '';
  if (primaryCat === 'apparel' || primaryCat === 'jewelry') {
    return 'mch_atelier_moda';
  }
  if (primaryCat === 'general' || primaryCat === 'home') {
    return 'mch_harbor_home';
  }
  return 'mch_nordic_tech';
}
