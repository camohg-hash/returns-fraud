import type { AuditLogEntry } from './models.ts';

export type AuditDateAxis = 'return_date' | 'scored_at';

export interface DailyFlagTrendPoint {
  date: string; // YYYY-MM-DD (UTC)
  shortLabel: string; // e.g. Nov 23
  flagged: number;
  nonFlagged: number;
  total: number;
  critical: number;
  highRisk: number;
  suspicious: number;
  flaggedValue: number;
  totalValue: number;
  flagRatePct: number;
  isSpike: boolean;
  spikeMultiple: number;
}

export interface ThirtyDayFlagTrendSummary {
  startDate: string;
  endDate: string;
  dateAxis: AuditDateAxis;
  days: DailyFlagTrendPoint[];
  totalFlagged: number;
  totalNonFlagged: number;
  totalReturns: number;
  overallFlagRatePct: number;
  avgDailyFlagged: number;
  spikeThreshold: number;
  spikeDays: DailyFlagTrendPoint[];
  peakDay: DailyFlagTrendPoint | null;
  maxDailyTotal: number;
  maxDailySeries: number;
  activeDaysCount: number;
  outOfWindowCount: number;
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
];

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

export function extractUtcDateKey(iso: string | undefined | null): string | null {
  if (!iso || typeof iso !== 'string') return null;
  const trimmed = iso.trim();
  const prefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (prefix) return prefix[1];
  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) return null;
  return formatUtcYmd(parsed);
}

export function getEntryAxisDate(
  entry: AuditLogEntry,
  dateAxis: AuditDateAxis
): string | null {
  if (dateAxis === 'return_date') {
    return (
      extractUtcDateKey(entry.request?.return_date) ??
      extractUtcDateKey(entry.scored_at)
    );
  }
  return extractUtcDateKey(entry.scored_at);
}

export function isEntryFlagged(entry: AuditLogEntry): boolean {
  if (typeof entry.decision.flagged === 'boolean') {
    return entry.decision.flagged;
  }
  return entry.decision.action !== 'approve' || entry.decision.signals.length > 0;
}

export function build30DayFlagTrend(
  entries: AuditLogEntry[],
  options: {
    dateAxis?: AuditDateAxis;
    anchorDate?: Date;
  } = {}
): ThirtyDayFlagTrendSummary {
  const dateAxis: AuditDateAxis = options.dateAxis ?? 'return_date';

  // Determine the 30-day window end date (anchor at today UTC, or the latest entry date if newer)
  const nowUtc = options.anchorDate ? new Date(options.anchorDate.getTime()) : new Date();
  let endYmd = formatUtcYmd(nowUtc);

  for (const entry of entries) {
    const key = getEntryAxisDate(entry, dateAxis);
    if (key && key > endYmd) {
      endYmd = key;
    }
  }

  const endMidnight = new Date(`${endYmd}T00:00:00.000Z`);
  const dayMap = new Map<string, DailyFlagTrendPoint>();
  const orderedKeys: string[] = [];

  for (let offset = 29; offset >= 0; offset -= 1) {
    const dt = new Date(endMidnight.getTime() - offset * 86_400_000);
    const key = formatUtcYmd(dt);
    orderedKeys.push(key);
    dayMap.set(key, {
      date: key,
      shortLabel: formatShortUtcDate(key),
      flagged: 0,
      nonFlagged: 0,
      total: 0,
      critical: 0,
      highRisk: 0,
      suspicious: 0,
      flaggedValue: 0,
      totalValue: 0,
      flagRatePct: 0,
      isSpike: false,
      spikeMultiple: 0,
    });
  }

  let outOfWindowCount = 0;

  for (const entry of entries) {
    const key = getEntryAxisDate(entry, dateAxis);
    if (!key) {
      outOfWindowCount += 1;
      continue;
    }
    const bucket = dayMap.get(key);
    if (!bucket) {
      outOfWindowCount += 1;
      continue;
    }

    const flagged = isEntryFlagged(entry);
    const val = Number.isFinite(entry.decision.total_value)
      ? entry.decision.total_value
      : 0;

    bucket.total += 1;
    bucket.totalValue = Number((bucket.totalValue + val).toFixed(2));

    if (flagged) {
      bucket.flagged += 1;
      bucket.flaggedValue = Number((bucket.flaggedValue + val).toFixed(2));
      if (entry.decision.flag_severity === 'critical') {
        bucket.critical += 1;
      } else if (entry.decision.flag_severity === 'high_risk') {
        bucket.highRisk += 1;
      } else {
        bucket.suspicious += 1;
      }
    } else {
      bucket.nonFlagged += 1;
    }
  }

  const days = orderedKeys.map((k) => {
    const b = dayMap.get(k)!;
    b.flagRatePct =
      b.total > 0 ? Number(((b.flagged / b.total) * 100).toFixed(1)) : 0;
    return b;
  });

  const totalFlagged = days.reduce((sum, d) => sum + d.flagged, 0);
  const totalNonFlagged = days.reduce((sum, d) => sum + d.nonFlagged, 0);
  const totalReturns = totalFlagged + totalNonFlagged;
  const overallFlagRatePct =
    totalReturns > 0 ? Number(((totalFlagged / totalReturns) * 100).toFixed(1)) : 0;

  const avgDailyFlagged = Number((totalFlagged / 30).toFixed(2));
  const variance =
    days.reduce((sum, d) => sum + (d.flagged - avgDailyFlagged) ** 2, 0) / 30;
  const stdDev = Math.sqrt(variance);

  // Spike threshold: statistically elevated above 30-day mean (+1.5 sigma) with a minimum floor of 2 flagged returns
  const spikeThreshold = Math.max(2, Math.ceil(avgDailyFlagged + 1.5 * stdDev));

  const spikeDays: DailyFlagTrendPoint[] = [];
  let peakDay: DailyFlagTrendPoint | null = null;
  let maxDailyTotal = 0;
  let maxDailySeries = 0;
  let activeDaysCount = 0;

  for (const day of days) {
    if (day.total > 0) activeDaysCount += 1;
    if (day.total > maxDailyTotal) maxDailyTotal = day.total;
    if (day.flagged > maxDailySeries) maxDailySeries = day.flagged;
    if (day.nonFlagged > maxDailySeries) maxDailySeries = day.nonFlagged;

    day.spikeMultiple =
      avgDailyFlagged > 0
        ? Number((day.flagged / avgDailyFlagged).toFixed(1))
        : day.flagged;

    if (day.flagged >= spikeThreshold && day.flagged > avgDailyFlagged) {
      day.isSpike = true;
      spikeDays.push(day);
    }

    if (
      day.flagged > 0 &&
      (!peakDay ||
        day.flagged > peakDay.flagged ||
        (day.flagged === peakDay.flagged && day.flaggedValue > peakDay.flaggedValue))
    ) {
      peakDay = day;
    }
  }

  spikeDays.sort((a, b) =>
    b.flagged !== a.flagged
      ? b.flagged - a.flagged
      : b.date.localeCompare(a.date)
  );

  return {
    startDate: orderedKeys[0],
    endDate: orderedKeys[orderedKeys.length - 1],
    dateAxis,
    days,
    totalFlagged,
    totalNonFlagged,
    totalReturns,
    overallFlagRatePct,
    avgDailyFlagged,
    spikeThreshold,
    spikeDays,
    peakDay,
    maxDailyTotal,
    maxDailySeries,
    activeDaysCount,
    outOfWindowCount,
  };
}
