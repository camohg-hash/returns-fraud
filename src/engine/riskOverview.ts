import { DEFAULT_RULE_CONFIG, DEFAULT_RULE_CONDITIONS } from './models.ts';
import type {
  Decision,
  LoyaltyTier,
  ReturnRegion,
  ReturnRequest,
  RuleConfig,
} from './models.ts';
import { ReturnsFraudAgent } from './agent.ts';

export const RETURN_REGIONS: readonly ReturnRegion[] = [
  'Northeast',
  'South',
  'Midwest',
  'West',
  'Europe',
  'APAC',
] as const;

export const LOYALTY_TIERS: readonly LoyaltyTier[] = [
  'standard',
  'silver',
  'gold',
  'platinum',
] as const;

export const LOYALTY_TIER_LABELS: Record<LoyaltyTier, string> = {
  standard: 'Standard',
  silver: 'Silver',
  gold: 'Gold',
  platinum: 'Platinum',
};

export type RiskBandId = 'low' | 'medium' | 'high' | 'critical';

export interface EvaluatedReturnRow {
  request: ReturnRequest;
  decision: Decision;
}

export interface RiskOverviewFilters {
  region: ReturnRegion | 'all';
  loyaltyTier: LoyaltyTier | 'all';
}

export interface RegionRiskStats {
  region: ReturnRegion;
  total: number;
  approve: number;
  manual_review: number;
  deny: number;
  flagged: number;
  avgRiskScore: number;
  maxRiskScore: number;
  totalValue: number;
  exposureValue: number;
  flagRatePct: number;
  lowBand: number;
  mediumBand: number;
  highBand: number;
  criticalBand: number;
}

export interface LoyaltyTierRiskStats {
  tier: LoyaltyTier;
  label: string;
  total: number;
  approve: number;
  manual_review: number;
  deny: number;
  flagged: number;
  avgRiskScore: number;
  maxRiskScore: number;
  totalValue: number;
  exposureValue: number;
  flagRatePct: number;
  lowBand: number;
  mediumBand: number;
  highBand: number;
  criticalBand: number;
}

export interface ScoreHistogramBucket {
  bucket: string;
  min: number;
  max: number;
  total: number;
  standard: number;
  silver: number;
  gold: number;
  platinum: number;
}

export interface RegionTierCrossRow {
  key: string;
  region: ReturnRegion;
  tier: LoyaltyTier;
  tierLabel: string;
  total: number;
  approve: number;
  manual_review: number;
  deny: number;
  flagged: number;
  avgRiskScore: number;
  exposureValue: number;
}

export interface RiskOverviewSummary {
  totalReturns: number;
  filteredReturns: number;
  flaggedCount: number;
  deniedCount: number;
  manualReviewCount: number;
  approvedCount: number;
  flagRatePct: number;
  avgRiskScore: number;
  totalValue: number;
  exposureValue: number;
  highestRiskRegion: { region: ReturnRegion; avgRiskScore: number; count: number } | null;
  highestRiskTier: { tier: LoyaltyTier; label: string; avgRiskScore: number; count: number } | null;
}

export interface RiskOverTimePoint {
  date: string; // YYYY-MM-DD (UTC)
  shortLabel: string; // e.g. Nov 23
  totalProcessed: number;
  flaggedHighRisk: number;
  highRiskRatePct: number;
  exposureValue: number;
}

export interface RiskOverTimeSummary {
  startDate: string;
  endDate: string;
  days: RiskOverTimePoint[];
  totalProcessed30d: number;
  totalFlaggedHighRisk30d: number;
  highRiskRatePct: number;
  peakHighRiskDay: RiskOverTimePoint | null;
  activeDaysCount: number;
  outOfWindowCount: number;
}

export type BaselinePolicyId = 'legacy_static' | 'default_policy';

export interface BaselinePolicyOption {
  id: BaselinePolicyId;
  label: string;
  shortLabel: string;
  description: string;
  denyThreshold: number;
}

export const BASELINE_REJECTION_POLICIES: Record<BaselinePolicyId, BaselinePolicyOption> = {
  legacy_static: {
    id: 'legacy_static',
    label: 'Legacy Static Baseline (Score >= 85)',
    shortLabel: 'Legacy Baseline (>=85)',
    description:
      'Pre-automation static rejection policy denying only extreme risk scores (>= 85) without automated return-abuse or mitigation auto-denies.',
    denyThreshold: 85,
  },
  default_policy: {
    id: 'default_policy',
    label: 'Standard Default Policy (Score >= 65)',
    shortLabel: 'Standard Policy (>=65)',
    description:
      'Out-of-the-box balanced rejection policy (review >= 35, deny >= 65) with default return-abuse automation and mitigation rules.',
    denyThreshold: DEFAULT_RULE_CONFIG.denyThreshold,
  },
};

export interface IncrementalDeniedReturn {
  requestId: string;
  valueUsd: number;
  activeRiskScore: number;
  baselineAction: Decision['action'];
  baselineRiskScore: number;
}

export interface EstimatedFraudSavings {
  baselinePolicyId: BaselinePolicyId;
  baselineLabel: string;
  baselineShortLabel: string;
  baselineDescription: string;
  baselineDenyThreshold: number;
  activeDenyThreshold: number;
  deniedValueUsd: number;
  deniedCount: number;
  baselineDeniedValueUsd: number;
  baselineDeniedCount: number;
  incrementalSavingsUsd: number;
  savingsLiftPct: number;
  additionalDeniedCount: number;
  deniedShareOfTotalPct: number;
  totalEvaluatedValueUsd: number;
  newlyBlockedReturns: IncrementalDeniedReturn[];
  releasedReturns: IncrementalDeniedReturn[];
}

export interface RiskOverviewDataset {
  summary: RiskOverviewSummary;
  fraudSavings: EstimatedFraudSavings;
  riskOverTime: RiskOverTimeSummary;
  byRegion: RegionRiskStats[];
  byLoyaltyTier: LoyaltyTierRiskStats[];
  scoreDistribution: ScoreHistogramBucket[];
  crossMatrix: RegionTierCrossRow[];
  matchingRows: Array<
    EvaluatedReturnRow & {
      resolvedRegion: ReturnRegion;
      resolvedTier: LoyaltyTier;
      riskBand: RiskBandId;
    }
  >;
}

const REGION_ALIASES: Record<string, ReturnRegion> = {
  northeast: 'Northeast',
  ne: 'Northeast',
  'north america - east': 'Northeast',
  east: 'Northeast',
  south: 'South',
  se: 'South',
  sw: 'South',
  'north america - south': 'South',
  midwest: 'Midwest',
  mw: 'Midwest',
  central: 'Midwest',
  'north america - midwest': 'Midwest',
  west: 'West',
  'north america - west': 'West',
  pacific: 'West',
  europe: 'Europe',
  eu: 'Europe',
  emea: 'Europe',
  uk: 'Europe',
  apac: 'APAC',
  'asia-pacific': 'APAC',
  asia: 'APAC',
};

const STORE_PREFIX_REGION_HINTS: Array<[RegExp, ReturnRegion]> = [
  [/NYC|BOS|PHL|NJ|DC|ATL-NE/i, 'Northeast'],
  [/DAL|FTW|HOU|MIA|ATL|AUS|TX/i, 'South'],
  [/CHI|DET|MSP|STL|CLE|OH/i, 'Midwest'],
  [/LAX|SFO|SEA|PDX|SAN|DEN|PHX/i, 'West'],
  [/LON|BER|PAR|AMS|MAD|EU|UK/i, 'Europe'],
  [/TYO|SIN|SYD|HKG|SEO|APAC/i, 'APAC'],
];

function deterministicHash(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function resolveReturnRegion(request: ReturnRequest): ReturnRegion {
  if (typeof request.region === 'string' && request.region.trim().length > 0) {
    const normalized = request.region.trim().toLowerCase();
    const mapped = REGION_ALIASES[normalized];
    if (mapped) return mapped;
  }

  const storeCandidates = [
    request.return_store_id,
    request.purchase_store_id,
    request.gift_card_load_event?.store_id,
    request.GiftcardLoad?.store_id,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  for (const storeId of storeCandidates) {
    for (const [pattern, region] of STORE_PREFIX_REGION_HINTS) {
      if (pattern.test(storeId)) return region;
    }
  }

  const seed = `${request.request_id}:${request.customer?.customer_id ?? ''}`;
  return RETURN_REGIONS[deterministicHash(seed) % RETURN_REGIONS.length];
}

export function normalizeLoyaltyTier(raw: string | undefined | null): LoyaltyTier {
  const clean = (raw ?? 'standard').trim().toLowerCase();
  if (clean === 'platinum' || clean === 'vip') return 'platinum';
  if (clean === 'gold') return 'gold';
  if (clean === 'silver') return 'silver';
  return 'standard';
}

export function classifyRiskBand(score: number, config: RuleConfig): RiskBandId {
  if (score >= Math.max(85, config.denyThreshold + 15)) return 'critical';
  if (score >= config.denyThreshold) return 'high';
  if (score >= config.manualReviewThreshold) return 'medium';
  return 'low';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function formatUtcYmd(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatShortUtcDate(ymd: string): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  const monthIdx = Number.parseInt(parts[1], 10) - 1;
  const day = Number.parseInt(parts[2], 10);
  if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(day)) return ymd;
  return `${MONTH_SHORT[monthIdx]} ${day}`;
}

function extractReturnUtcDateKey(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const prefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (prefix) return prefix[1];
  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) return null;
  return formatUtcYmd(parsed);
}

/**
 * Determines whether a processed return counts as a "flagged high-risk return":
 * flagged by policy or analyst AND meeting high/critical severity, deny action,
 * or policy denyThreshold score.
 */
export function isFlaggedHighRiskReturn(
  decision: Decision,
  config: RuleConfig
): boolean {
  if (!decision.flagged) return false;
  return (
    decision.risk_score >= config.denyThreshold ||
    decision.flag_severity === 'high_risk' ||
    decision.flag_severity === 'critical' ||
    decision.action === 'deny'
  );
}

/**
 * Builds a 30-day daily Risk-over-Time series comparing flagged high-risk
 * returns against total processed returns for each calendar day (UTC).
 */
export function buildRiskOverTimeSeries(
  rows: EvaluatedReturnRow[],
  config: RuleConfig,
  options: { anchorDate?: Date } = {}
): RiskOverTimeSummary {
  const anchor = options.anchorDate
    ? new Date(options.anchorDate.getTime())
    : new Date();
  let endYmd = formatUtcYmd(anchor);

  for (const row of rows) {
    const key = extractReturnUtcDateKey(row.request?.return_date);
    if (key && key > endYmd) {
      endYmd = key;
    }
  }

  const endMidnight = new Date(`${endYmd}T00:00:00.000Z`);
  const dayMap = new Map<string, RiskOverTimePoint>();
  const orderedKeys: string[] = [];

  for (let offset = 29; offset >= 0; offset -= 1) {
    const dt = new Date(endMidnight.getTime() - offset * 86_400_000);
    const key = formatUtcYmd(dt);
    orderedKeys.push(key);
    dayMap.set(key, {
      date: key,
      shortLabel: formatShortUtcDate(key),
      totalProcessed: 0,
      flaggedHighRisk: 0,
      highRiskRatePct: 0,
      exposureValue: 0,
    });
  }

  let outOfWindowCount = 0;

  for (const row of rows) {
    const key = extractReturnUtcDateKey(row.request?.return_date);
    if (!key) {
      outOfWindowCount += 1;
      continue;
    }
    const bucket = dayMap.get(key);
    if (!bucket) {
      outOfWindowCount += 1;
      continue;
    }

    bucket.totalProcessed += 1;
    if (isFlaggedHighRiskReturn(row.decision, config)) {
      bucket.flaggedHighRisk += 1;
      const val = Number.isFinite(row.decision.total_value)
        ? row.decision.total_value
        : 0;
      bucket.exposureValue = round2(bucket.exposureValue + val);
    }
  }

  let totalProcessed30d = 0;
  let totalFlaggedHighRisk30d = 0;
  let activeDaysCount = 0;
  let peakHighRiskDay: RiskOverTimePoint | null = null;

  const days = orderedKeys.map((key) => {
    const point = dayMap.get(key)!;
    point.highRiskRatePct =
      point.totalProcessed > 0
        ? round1((point.flaggedHighRisk / point.totalProcessed) * 100)
        : 0;

    totalProcessed30d += point.totalProcessed;
    totalFlaggedHighRisk30d += point.flaggedHighRisk;
    if (point.totalProcessed > 0) activeDaysCount += 1;

    if (
      point.flaggedHighRisk > 0 &&
      (!peakHighRiskDay ||
        point.flaggedHighRisk > peakHighRiskDay.flaggedHighRisk ||
        (point.flaggedHighRisk === peakHighRiskDay.flaggedHighRisk &&
          point.exposureValue > peakHighRiskDay.exposureValue))
    ) {
      peakHighRiskDay = point;
    }

    return point;
  });

  return {
    startDate: orderedKeys[0],
    endDate: orderedKeys[orderedKeys.length - 1],
    days,
    totalProcessed30d,
    totalFlaggedHighRisk30d,
    highRiskRatePct:
      totalProcessed30d > 0
        ? round1((totalFlaggedHighRisk30d / totalProcessed30d) * 100)
        : 0,
    peakHighRiskDay,
    activeDaysCount,
    outOfWindowCount,
  };
}

/**
 * Constructs the deterministic RuleConfig representing the selected baseline
 * rejection policy used to benchmark active fraud savings.
 */
export function buildBaselineRejectionConfig(
  baselinePolicyId: BaselinePolicyId = 'legacy_static'
): RuleConfig {
  const base: RuleConfig = {
    manualReviewThreshold: DEFAULT_RULE_CONFIG.manualReviewThreshold,
    denyThreshold: DEFAULT_RULE_CONFIG.denyThreshold,
    highValueThreshold: DEFAULT_RULE_CONFIG.highValueThreshold,
    serialSwapMinPrice: DEFAULT_RULE_CONFIG.serialSwapMinPrice,
    returnAbuseAutomation: {
      ...DEFAULT_RULE_CONFIG.returnAbuseAutomation,
      autoDenySignals: [...DEFAULT_RULE_CONFIG.returnAbuseAutomation.autoDenySignals],
    },
    abuseAlertRouting: {
      customerService: {
        ...DEFAULT_RULE_CONFIG.abuseAlertRouting.customerService,
        recipients: [...DEFAULT_RULE_CONFIG.abuseAlertRouting.customerService.recipients],
        signals: [...DEFAULT_RULE_CONFIG.abuseAlertRouting.customerService.signals],
      },
      fraudOperations: {
        ...DEFAULT_RULE_CONFIG.abuseAlertRouting.fraudOperations,
        recipients: [...DEFAULT_RULE_CONFIG.abuseAlertRouting.fraudOperations.recipients],
        signals: [...DEFAULT_RULE_CONFIG.abuseAlertRouting.fraudOperations.signals],
      },
    },
    automatedMitigations: DEFAULT_RULE_CONFIG.automatedMitigations.map((rule) => ({ ...rule })),
    alwaysReviewAbove: null,
    reasonAliases: {},
    conditions: { ...DEFAULT_RULE_CONDITIONS, highAbuseCategories: [...DEFAULT_RULE_CONDITIONS.highAbuseCategories] },
    weights: { ...DEFAULT_RULE_CONFIG.weights },
  };

  if (baselinePolicyId === 'legacy_static') {
    return {
      ...base,
      manualReviewThreshold: 50,
      denyThreshold: 85,
      returnAbuseAutomation: {
        ...base.returnAbuseAutomation,
        enabled: false,
        autoDenySignals: [],
        autoBlockRefundPayout: false,
      },
      automatedMitigations: [],
    };
  }

  return base;
}

/**
 * Calculates Estimated Fraud Savings by summing the USD value of denied returns
 * under the active policy and comparing against what the selected baseline
 * rejection policy would have denied on the exact same return set.
 */
export function calculateEstimatedFraudSavings(
  rows: EvaluatedReturnRow[],
  activeConfig: RuleConfig,
  baselinePolicyId: BaselinePolicyId = 'legacy_static'
): EstimatedFraudSavings {
  const baselineMeta = BASELINE_REJECTION_POLICIES[baselinePolicyId];
  const baselineConfig = buildBaselineRejectionConfig(baselinePolicyId);
  const baselineAgent = new ReturnsFraudAgent(baselineConfig);

  let deniedValueUsd = 0;
  let deniedCount = 0;
  let baselineDeniedValueUsd = 0;
  let baselineDeniedCount = 0;
  let totalEvaluatedValueUsd = 0;

  const newlyBlockedReturns: IncrementalDeniedReturn[] = [];
  const releasedReturns: IncrementalDeniedReturn[] = [];

  for (const row of rows) {
    const valueUsd = Number.isFinite(row.decision.total_value)
      ? Math.max(0, row.decision.total_value)
      : 0;
    totalEvaluatedValueUsd += valueUsd;

    const activeDenied = row.decision.action === 'deny';
    if (activeDenied) {
      deniedValueUsd += valueUsd;
      deniedCount += 1;
    }

    const baselineDecision = baselineAgent.process(row.request);
    const baselineDenied = baselineDecision.action === 'deny';
    if (baselineDenied) {
      baselineDeniedValueUsd += valueUsd;
      baselineDeniedCount += 1;
    }

    if (activeDenied && !baselineDenied) {
      newlyBlockedReturns.push({
        requestId: row.request.request_id,
        valueUsd: round2(valueUsd),
        activeRiskScore: round1(row.decision.risk_score),
        baselineAction: baselineDecision.action,
        baselineRiskScore: round1(baselineDecision.risk_score),
      });
    } else if (!activeDenied && baselineDenied) {
      releasedReturns.push({
        requestId: row.request.request_id,
        valueUsd: round2(valueUsd),
        activeRiskScore: round1(row.decision.risk_score),
        baselineAction: baselineDecision.action,
        baselineRiskScore: round1(baselineDecision.risk_score),
      });
    }
  }

  newlyBlockedReturns.sort((a, b) => {
    if (b.valueUsd !== a.valueUsd) return b.valueUsd - a.valueUsd;
    return b.activeRiskScore - a.activeRiskScore;
  });

  releasedReturns.sort((a, b) => {
    if (b.valueUsd !== a.valueUsd) return b.valueUsd - a.valueUsd;
    return b.baselineRiskScore - a.baselineRiskScore;
  });

  const roundedDenied = round2(deniedValueUsd);
  const roundedBaseline = round2(baselineDeniedValueUsd);
  const roundedTotal = round2(totalEvaluatedValueUsd);
  const incrementalSavingsUsd = round2(roundedDenied - roundedBaseline);
  const savingsLiftPct =
    roundedBaseline > 0
      ? round1(((roundedDenied - roundedBaseline) / roundedBaseline) * 100)
      : roundedDenied > 0
        ? 100
        : 0;
  const deniedShareOfTotalPct =
    roundedTotal > 0 ? round1((roundedDenied / roundedTotal) * 100) : 0;

  return {
    baselinePolicyId,
    baselineLabel: baselineMeta.label,
    baselineShortLabel: baselineMeta.shortLabel,
    baselineDescription: baselineMeta.description,
    baselineDenyThreshold: baselineConfig.denyThreshold,
    activeDenyThreshold: activeConfig.denyThreshold,
    deniedValueUsd: roundedDenied,
    deniedCount,
    baselineDeniedValueUsd: roundedBaseline,
    baselineDeniedCount,
    incrementalSavingsUsd,
    savingsLiftPct,
    additionalDeniedCount: deniedCount - baselineDeniedCount,
    deniedShareOfTotalPct,
    totalEvaluatedValueUsd: roundedTotal,
    newlyBlockedReturns,
    releasedReturns,
  };
}

export function buildRiskOverviewMetrics(
  rows: EvaluatedReturnRow[],
  config: RuleConfig,
  filters: RiskOverviewFilters = { region: 'all', loyaltyTier: 'all' },
  options: { anchorDate?: Date; baselinePolicyId?: BaselinePolicyId } = {}
): RiskOverviewDataset {
  const enrichedAll = rows.map((row) => ({
    ...row,
    resolvedRegion: resolveReturnRegion(row.request),
    resolvedTier: normalizeLoyaltyTier(row.request.customer?.loyalty_tier),
    riskBand: classifyRiskBand(row.decision.risk_score, config),
  }));

  const filtered = enrichedAll.filter((row) => {
    if (filters.region !== 'all' && row.resolvedRegion !== filters.region) return false;
    if (filters.loyaltyTier !== 'all' && row.resolvedTier !== filters.loyaltyTier) return false;
    return true;
  });

  // Regional aggregations
  const byRegion: RegionRiskStats[] = RETURN_REGIONS.map((region) => {
    const subset = filtered.filter((r) => r.resolvedRegion === region);
    const total = subset.length;
    let approve = 0;
    let manual_review = 0;
    let deny = 0;
    let flagged = 0;
    let riskSum = 0;
    let maxRiskScore = 0;
    let totalValue = 0;
    let exposureValue = 0;
    let lowBand = 0;
    let mediumBand = 0;
    let highBand = 0;
    let criticalBand = 0;

    for (const r of subset) {
      if (r.decision.action === 'approve') approve += 1;
      else if (r.decision.action === 'manual_review') manual_review += 1;
      else deny += 1;

      if (r.decision.flagged || r.decision.action !== 'approve') {
        flagged += 1;
        exposureValue += r.decision.total_value;
      }
      totalValue += r.decision.total_value;
      riskSum += r.decision.risk_score;
      if (r.decision.risk_score > maxRiskScore) maxRiskScore = r.decision.risk_score;

      if (r.riskBand === 'low') lowBand += 1;
      else if (r.riskBand === 'medium') mediumBand += 1;
      else if (r.riskBand === 'high') highBand += 1;
      else criticalBand += 1;
    }

    return {
      region,
      total,
      approve,
      manual_review,
      deny,
      flagged,
      avgRiskScore: total > 0 ? round1(riskSum / total) : 0,
      maxRiskScore: round1(maxRiskScore),
      totalValue: round2(totalValue),
      exposureValue: round2(exposureValue),
      flagRatePct: total > 0 ? round1((flagged / total) * 100) : 0,
      lowBand,
      mediumBand,
      highBand,
      criticalBand,
    };
  });

  // Loyalty tier aggregations
  const byLoyaltyTier: LoyaltyTierRiskStats[] = LOYALTY_TIERS.map((tier) => {
    const subset = filtered.filter((r) => r.resolvedTier === tier);
    const total = subset.length;
    let approve = 0;
    let manual_review = 0;
    let deny = 0;
    let flagged = 0;
    let riskSum = 0;
    let maxRiskScore = 0;
    let totalValue = 0;
    let exposureValue = 0;
    let lowBand = 0;
    let mediumBand = 0;
    let highBand = 0;
    let criticalBand = 0;

    for (const r of subset) {
      if (r.decision.action === 'approve') approve += 1;
      else if (r.decision.action === 'manual_review') manual_review += 1;
      else deny += 1;

      if (r.decision.flagged || r.decision.action !== 'approve') {
        flagged += 1;
        exposureValue += r.decision.total_value;
      }
      totalValue += r.decision.total_value;
      riskSum += r.decision.risk_score;
      if (r.decision.risk_score > maxRiskScore) maxRiskScore = r.decision.risk_score;

      if (r.riskBand === 'low') lowBand += 1;
      else if (r.riskBand === 'medium') mediumBand += 1;
      else if (r.riskBand === 'high') highBand += 1;
      else criticalBand += 1;
    }

    return {
      tier,
      label: LOYALTY_TIER_LABELS[tier],
      total,
      approve,
      manual_review,
      deny,
      flagged,
      avgRiskScore: total > 0 ? round1(riskSum / total) : 0,
      maxRiskScore: round1(maxRiskScore),
      totalValue: round2(totalValue),
      exposureValue: round2(exposureValue),
      flagRatePct: total > 0 ? round1((flagged / total) * 100) : 0,
      lowBand,
      mediumBand,
      highBand,
      criticalBand,
    };
  });

  // Score distribution histogram (5 fixed ranges) broken down by loyalty tier
  const bucketDefs: Array<{ bucket: string; min: number; max: number }> = [
    { bucket: '0–19', min: 0, max: 19.99 },
    { bucket: '20–34', min: 20, max: 34.99 },
    { bucket: '35–64', min: 35, max: 64.99 },
    { bucket: '65–84', min: 65, max: 84.99 },
    { bucket: '85–100', min: 85, max: 100 },
  ];

  const scoreDistribution: ScoreHistogramBucket[] = bucketDefs.map((def) => {
    const entry: ScoreHistogramBucket = {
      bucket: def.bucket,
      min: def.min,
      max: def.max,
      total: 0,
      standard: 0,
      silver: 0,
      gold: 0,
      platinum: 0,
    };
    for (const r of filtered) {
      const score = r.decision.risk_score;
      if (score >= def.min && score <= def.max) {
        entry.total += 1;
        entry[r.resolvedTier] += 1;
      }
    }
    return entry;
  });

  // Region x Loyalty Tier cross-tabulation (only populated segments, sorted by risk desc)
  const crossMatrix: RegionTierCrossRow[] = [];
  for (const region of RETURN_REGIONS) {
    for (const tier of LOYALTY_TIERS) {
      const subset = filtered.filter(
        (r) => r.resolvedRegion === region && r.resolvedTier === tier
      );
      if (subset.length === 0) continue;
      let approve = 0;
      let manual_review = 0;
      let deny = 0;
      let flagged = 0;
      let riskSum = 0;
      let exposureValue = 0;
      for (const r of subset) {
        if (r.decision.action === 'approve') approve += 1;
        else if (r.decision.action === 'manual_review') manual_review += 1;
        else deny += 1;
        if (r.decision.flagged || r.decision.action !== 'approve') {
          flagged += 1;
          exposureValue += r.decision.total_value;
        }
        riskSum += r.decision.risk_score;
      }
      crossMatrix.push({
        key: `${region}:${tier}`,
        region,
        tier,
        tierLabel: LOYALTY_TIER_LABELS[tier],
        total: subset.length,
        approve,
        manual_review,
        deny,
        flagged,
        avgRiskScore: round1(riskSum / subset.length),
        exposureValue: round2(exposureValue),
      });
    }
  }
  crossMatrix.sort((a, b) => {
    if (b.avgRiskScore !== a.avgRiskScore) return b.avgRiskScore - a.avgRiskScore;
    return b.exposureValue - a.exposureValue;
  });

  // Overall KPI summary
  const filteredCount = filtered.length;
  let flaggedCount = 0;
  let deniedCount = 0;
  let manualReviewCount = 0;
  let approvedCount = 0;
  let riskSum = 0;
  let totalValue = 0;
  let exposureValue = 0;

  for (const r of filtered) {
    if (r.decision.action === 'approve') approvedCount += 1;
    else if (r.decision.action === 'manual_review') manualReviewCount += 1;
    else deniedCount += 1;

    if (r.decision.flagged || r.decision.action !== 'approve') {
      flaggedCount += 1;
      exposureValue += r.decision.total_value;
    }
    riskSum += r.decision.risk_score;
    totalValue += r.decision.total_value;
  }

  const populatedRegions = byRegion.filter((r) => r.total > 0);
  const topRegion =
    populatedRegions.length > 0
      ? [...populatedRegions].sort((a, b) => {
          if (b.avgRiskScore !== a.avgRiskScore) return b.avgRiskScore - a.avgRiskScore;
          return b.exposureValue - a.exposureValue;
        })[0]
      : null;

  const populatedTiers = byLoyaltyTier.filter((t) => t.total > 0);
  const topTier =
    populatedTiers.length > 0
      ? [...populatedTiers].sort((a, b) => {
          if (b.avgRiskScore !== a.avgRiskScore) return b.avgRiskScore - a.avgRiskScore;
          return b.exposureValue - a.exposureValue;
        })[0]
      : null;

  const matchingRows = [...filtered].sort((a, b) => {
    if (b.decision.risk_score !== a.decision.risk_score) {
      return b.decision.risk_score - a.decision.risk_score;
    }
    return b.decision.total_value - a.decision.total_value;
  });

  const riskOverTime = buildRiskOverTimeSeries(filtered, config, options);
  const fraudSavings = calculateEstimatedFraudSavings(
    filtered,
    config,
    options.baselinePolicyId ?? 'legacy_static'
  );

  return {
    summary: {
      totalReturns: rows.length,
      filteredReturns: filteredCount,
      flaggedCount,
      deniedCount,
      manualReviewCount,
      approvedCount,
      flagRatePct: filteredCount > 0 ? round1((flaggedCount / filteredCount) * 100) : 0,
      avgRiskScore: filteredCount > 0 ? round1(riskSum / filteredCount) : 0,
      totalValue: round2(totalValue),
      exposureValue: round2(exposureValue),
      highestRiskRegion: topRegion
        ? {
            region: topRegion.region,
            avgRiskScore: topRegion.avgRiskScore,
            count: topRegion.total,
          }
        : null,
      highestRiskTier: topTier
        ? {
            tier: topTier.tier,
            label: topTier.label,
            avgRiskScore: topTier.avgRiskScore,
            count: topTier.total,
          }
        : null,
    },
    fraudSavings,
    riskOverTime,
    byRegion,
    byLoyaltyTier,
    scoreDistribution,
    crossMatrix,
    matchingRows,
  };
}
