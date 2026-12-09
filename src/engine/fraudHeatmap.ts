import type { AuditLogEntry, LoyaltyTier } from './models.ts';
import { isEntryFlagged } from './auditTrend.ts';

export type HeatmapGranularity = '4h_blocks' | 'hourly';
export type HeatmapTimeSource = 'return_time' | 'scored_at';
export type HeatmapMetricMode = 'flagged_count' | 'flag_rate' | 'flagged_value';

export interface TimeOfDayBucket {
  id: string;
  shortLabel: string;
  rangeLabel: string;
  periodName: string;
  startHour: number;
  endHour: number; // inclusive
}

export interface LoyaltyTierRowMeta {
  tier: LoyaltyTier;
  label: string;
}

export interface FraudHeatmapCell {
  tier: LoyaltyTier;
  tierLabel: string;
  bucketId: string;
  bucketShortLabel: string;
  bucketRangeLabel: string;
  periodName: string;
  startHour: number;
  endHour: number;
  flaggedCount: number;
  nonFlaggedCount: number;
  totalCount: number;
  flagRatePct: number;
  avgRiskScore: number;
  flaggedValue: number;
  criticalCount: number;
  requestIds: string[];
}

export interface FraudHeatmapSelection {
  tier: LoyaltyTier;
  tierLabel: string;
  bucketId: string;
  bucketRangeLabel: string;
  granularity: HeatmapGranularity;
  timeSource: HeatmapTimeSource;
}

export interface FraudHeatmapMatrix {
  granularity: HeatmapGranularity;
  timeSource: HeatmapTimeSource;
  metricMode: HeatmapMetricMode;
  tiers: LoyaltyTierRowMeta[];
  buckets: TimeOfDayBucket[];
  cells: FraudHeatmapCell[];
  tierTotals: Record<LoyaltyTier, { flagged: number; total: number; value: number }>;
  bucketTotals: Record<string, { flagged: number; total: number; value: number }>;
  maxMetricValue: number;
  totalFlagged: number;
  totalEvaluated: number;
  peakCell: FraudHeatmapCell | null;
}

export const LOYALTY_TIER_ROWS: LoyaltyTierRowMeta[] = [
  { tier: 'standard', label: 'Standard' },
  { tier: 'silver', label: 'Silver' },
  { tier: 'gold', label: 'Gold' },
  { tier: 'platinum', label: 'Platinum' },
];

export const FOUR_HOUR_BUCKETS: TimeOfDayBucket[] = [
  {
    id: '00-04',
    shortLabel: '00–04',
    rangeLabel: '00:00–03:59',
    periodName: 'Late Night',
    startHour: 0,
    endHour: 3,
  },
  {
    id: '04-08',
    shortLabel: '04–08',
    rangeLabel: '04:00–07:59',
    periodName: 'Early Morning',
    startHour: 4,
    endHour: 7,
  },
  {
    id: '08-12',
    shortLabel: '08–12',
    rangeLabel: '08:00–11:59',
    periodName: 'Morning',
    startHour: 8,
    endHour: 11,
  },
  {
    id: '12-16',
    shortLabel: '12–16',
    rangeLabel: '12:00–15:59',
    periodName: 'Afternoon',
    startHour: 12,
    endHour: 15,
  },
  {
    id: '16-20',
    shortLabel: '16–20',
    rangeLabel: '16:00–19:59',
    periodName: 'Evening',
    startHour: 16,
    endHour: 19,
  },
  {
    id: '20-24',
    shortLabel: '20–24',
    rangeLabel: '20:00–23:59',
    periodName: 'Shift Close',
    startHour: 20,
    endHour: 23,
  },
];

export const HOURLY_BUCKETS: TimeOfDayBucket[] = Array.from({ length: 24 }, (_, hour) => {
  const hh = String(hour).padStart(2, '0');
  const periodName =
    hour < 4
      ? 'Late Night'
      : hour < 8
        ? 'Early Morning'
        : hour < 12
          ? 'Morning'
          : hour < 16
            ? 'Afternoon'
            : hour < 20
              ? 'Evening'
              : 'Shift Close';
  return {
    id: `h-${hh}`,
    shortLabel: hh,
    rangeLabel: `${hh}:00–${hh}:59`,
    periodName,
    startHour: hour,
    endHour: hour,
  };
});

export function getTimeBuckets(granularity: HeatmapGranularity): TimeOfDayBucket[] {
  return granularity === 'hourly' ? HOURLY_BUCKETS : FOUR_HOUR_BUCKETS;
}

export function normalizeLoyaltyTier(raw: string | undefined | null): LoyaltyTier {
  const lower = (raw ?? '').trim().toLowerCase();
  if (lower === 'platinum') return 'platinum';
  if (lower === 'gold') return 'gold';
  if (lower === 'silver') return 'silver';
  return 'standard';
}

function parseIsoHour(iso: string | undefined | null): { hour: number; isMidnightPlaceholder: boolean } | null {
  if (!iso || typeof iso !== 'string') return null;
  const trimmed = iso.trim();
  const timeMatch = trimmed.match(/T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (timeMatch) {
    const hour = Number.parseInt(timeMatch[1], 10);
    const min = Number.parseInt(timeMatch[2], 10);
    const sec = Number.parseInt(timeMatch[3] ?? '0', 10);
    if (Number.isFinite(hour) && hour >= 0 && hour <= 23) {
      return {
        hour,
        isMidnightPlaceholder: hour === 0 && min === 0 && sec === 0,
      };
    }
  }
  const dt = new Date(trimmed);
  if (!Number.isFinite(dt.getTime())) return null;
  return {
    hour: dt.getUTCHours(),
    isMidnightPlaceholder:
      dt.getUTCHours() === 0 && dt.getUTCMinutes() === 0 && dt.getUTCSeconds() === 0,
  };
}

export function getEntryHourOfDay(
  entry: AuditLogEntry,
  timeSource: HeatmapTimeSource
): number {
  if (timeSource === 'scored_at') {
    const scored = parseIsoHour(entry.scored_at);
    return scored ? scored.hour : 0;
  }

  const returnParsed = parseIsoHour(entry.request?.return_date);
  if (returnParsed && !returnParsed.isMidnightPlaceholder) {
    return returnParsed.hour;
  }

  const gcLoadParsed = parseIsoHour(
    entry.request?.gift_card_load_event?.load_timestamp ??
      entry.decision?.gift_card_load_event?.load_timestamp
  );
  if (gcLoadParsed) {
    return gcLoadParsed.hour;
  }

  if (returnParsed) {
    return returnParsed.hour;
  }

  const fallbackScored = parseIsoHour(entry.scored_at);
  return fallbackScored ? fallbackScored.hour : 0;
}

export function getBucketIdForHour(
  hour: number,
  granularity: HeatmapGranularity
): string {
  const clamped = Math.max(0, Math.min(23, Math.floor(hour)));
  if (granularity === 'hourly') {
    return `h-${String(clamped).padStart(2, '0')}`;
  }
  const idx = Math.floor(clamped / 4);
  return FOUR_HOUR_BUCKETS[idx]?.id ?? FOUR_HOUR_BUCKETS[0].id;
}

export function getCellMetricValue(
  cell: FraudHeatmapCell,
  metricMode: HeatmapMetricMode
): number {
  if (metricMode === 'flag_rate') {
    return cell.flaggedCount > 0 ? cell.flagRatePct : 0;
  }
  if (metricMode === 'flagged_value') {
    return cell.flaggedValue;
  }
  return cell.flaggedCount;
}

export function matchesHeatmapSelection(
  entry: AuditLogEntry,
  selection: FraudHeatmapSelection
): boolean {
  const tier = normalizeLoyaltyTier(entry.request?.customer?.loyalty_tier);
  if (tier !== selection.tier) return false;
  const hour = getEntryHourOfDay(entry, selection.timeSource);
  const bucketId = getBucketIdForHour(hour, selection.granularity);
  return bucketId === selection.bucketId;
}

export function buildFraudHeatmapMatrix(
  entries: AuditLogEntry[],
  options: {
    granularity?: HeatmapGranularity;
    timeSource?: HeatmapTimeSource;
    metricMode?: HeatmapMetricMode;
  } = {}
): FraudHeatmapMatrix {
  const granularity: HeatmapGranularity = options.granularity ?? '4h_blocks';
  const timeSource: HeatmapTimeSource = options.timeSource ?? 'return_time';
  const metricMode: HeatmapMetricMode = options.metricMode ?? 'flagged_count';
  const buckets = getTimeBuckets(granularity);

  const cellMap = new Map<
    string,
    FraudHeatmapCell & { riskScoreSum: number }
  >();

  const tierTotals: Record<
    LoyaltyTier,
    { flagged: number; total: number; value: number }
  > = {
    standard: { flagged: 0, total: 0, value: 0 },
    silver: { flagged: 0, total: 0, value: 0 },
    gold: { flagged: 0, total: 0, value: 0 },
    platinum: { flagged: 0, total: 0, value: 0 },
  };

  const bucketTotals: Record<
    string,
    { flagged: number; total: number; value: number }
  > = {};

  for (const bucket of buckets) {
    bucketTotals[bucket.id] = { flagged: 0, total: 0, value: 0 };
  }

  for (const row of LOYALTY_TIER_ROWS) {
    for (const bucket of buckets) {
      const key = `${row.tier}::${bucket.id}`;
      cellMap.set(key, {
        tier: row.tier,
        tierLabel: row.label,
        bucketId: bucket.id,
        bucketShortLabel: bucket.shortLabel,
        bucketRangeLabel: bucket.rangeLabel,
        periodName: bucket.periodName,
        startHour: bucket.startHour,
        endHour: bucket.endHour,
        flaggedCount: 0,
        nonFlaggedCount: 0,
        totalCount: 0,
        flagRatePct: 0,
        avgRiskScore: 0,
        flaggedValue: 0,
        criticalCount: 0,
        requestIds: [],
        riskScoreSum: 0,
      });
    }
  }

  let totalFlagged = 0;
  let totalEvaluated = 0;

  for (const entry of entries) {
    const tier = normalizeLoyaltyTier(entry.request?.customer?.loyalty_tier);
    const hour = getEntryHourOfDay(entry, timeSource);
    const bucketId = getBucketIdForHour(hour, granularity);
    const key = `${tier}::${bucketId}`;
    const cell = cellMap.get(key);
    if (!cell) continue;

    const flagged = isEntryFlagged(entry);
    const val = Number.isFinite(entry.decision.total_value)
      ? entry.decision.total_value
      : 0;

    totalEvaluated += 1;
    cell.totalCount += 1;
    tierTotals[tier].total += 1;
    bucketTotals[bucketId].total += 1;

    if (flagged) {
      totalFlagged += 1;
      cell.flaggedCount += 1;
      cell.flaggedValue = Number((cell.flaggedValue + val).toFixed(2));
      cell.riskScoreSum += entry.decision.risk_score;
      cell.requestIds.push(entry.request_id);
      if (entry.decision.flag_severity === 'critical') {
        cell.criticalCount += 1;
      }
      tierTotals[tier].flagged += 1;
      tierTotals[tier].value = Number((tierTotals[tier].value + val).toFixed(2));
      bucketTotals[bucketId].flagged += 1;
      bucketTotals[bucketId].value = Number(
        (bucketTotals[bucketId].value + val).toFixed(2)
      );
    } else {
      cell.nonFlaggedCount += 1;
    }
  }

  const cells: FraudHeatmapCell[] = [];
  let maxMetricValue = 0;
  let peakCell: FraudHeatmapCell | null = null;

  for (const raw of cellMap.values()) {
    const cell: FraudHeatmapCell = {
      tier: raw.tier,
      tierLabel: raw.tierLabel,
      bucketId: raw.bucketId,
      bucketShortLabel: raw.bucketShortLabel,
      bucketRangeLabel: raw.bucketRangeLabel,
      periodName: raw.periodName,
      startHour: raw.startHour,
      endHour: raw.endHour,
      flaggedCount: raw.flaggedCount,
      nonFlaggedCount: raw.nonFlaggedCount,
      totalCount: raw.totalCount,
      flagRatePct:
        raw.totalCount > 0
          ? Number(((raw.flaggedCount / raw.totalCount) * 100).toFixed(1))
          : 0,
      avgRiskScore:
        raw.flaggedCount > 0
          ? Number((raw.riskScoreSum / raw.flaggedCount).toFixed(1))
          : 0,
      flaggedValue: raw.flaggedValue,
      criticalCount: raw.criticalCount,
      requestIds: raw.requestIds,
    };
    cells.push(cell);

    const metric = getCellMetricValue(cell, metricMode);
    if (metric > maxMetricValue) {
      maxMetricValue = metric;
    }

    if (
      cell.flaggedCount > 0 &&
      (!peakCell ||
        cell.flaggedCount > peakCell.flaggedCount ||
        (cell.flaggedCount === peakCell.flaggedCount &&
          cell.flaggedValue > peakCell.flaggedValue))
    ) {
      peakCell = cell;
    }
  }

  return {
    granularity,
    timeSource,
    metricMode,
    tiers: LOYALTY_TIER_ROWS,
    buckets,
    cells,
    tierTotals,
    bucketTotals,
    maxMetricValue,
    totalFlagged,
    totalEvaluated,
    peakCell,
  };
}
