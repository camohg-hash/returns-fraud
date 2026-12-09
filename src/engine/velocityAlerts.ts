import type { Decision, ReturnRequest } from './models.ts';

export const VELOCITY_ALERT_THRESHOLD_EXCLUSIVE = 3; // Triggers when count > 3 (i.e. >= 4)
export const VELOCITY_ALERT_WINDOW_HOURS = 24;
export const VELOCITY_ALERT_WINDOW_MS = VELOCITY_ALERT_WINDOW_HOURS * 60 * 60 * 1000;

export type VelocityIdentifierType = 'device_id' | 'email';

export interface VelocityEvaluatedRow {
  request: ReturnRequest;
  decision: Decision;
}

export interface VelocityAlert {
  id: string;
  identifierType: VelocityIdentifierType;
  identifierValue: string;
  normalizedKey: string;
  requestCount: number;
  requestIds: string[];
  customerIds: string[];
  emails: string[];
  totalValueUsd: number;
  maxRiskScore: number;
  windowStartIso: string;
  windowEndIso: string;
  spanHours: number;
  spanLabel: string;
  severity: 'critical' | 'high';
}

export interface VelocityDetectionOptions {
  /** Exclusive minimum request count within the window (default: 3 => triggers at 4+) */
  thresholdExclusive?: number;
  /** Sliding time window in hours (default: 24) */
  windowHours?: number;
}

interface IndexedEntry {
  requestId: string;
  customerId: string;
  email: string;
  ts: number;
  iso: string;
  valueUsd: number;
  riskScore: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Extracts a customer device identifier from a return request, checking
 * explicit `device_id` fields first and falling back to `device_fingerprint`.
 */
export function extractReturnDeviceId(request: ReturnRequest): string | null {
  const candidates = [
    request.device_id,
    request.customer?.device_id,
    request.customer?.device_fingerprint,
  ];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

/**
 * Extracts and trims the customer email from a return request.
 */
export function extractReturnEmail(request: ReturnRequest): string | null {
  const raw = request.customer?.email;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseReturnTimestamp(raw: string | undefined | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? ts : null;
}

export function formatVelocitySpan(spanMs: number): string {
  const clamped = Math.max(0, Math.round(spanMs));
  const totalMinutes = Math.round(clamped / 60_000);
  if (totalMinutes < 1) return '< 1m';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

function findPeakWindow(
  entries: IndexedEntry[],
  windowMs: number
): IndexedEntry[] {
  if (entries.length === 0) return [];
  const sorted = [...entries].sort((a, b) => a.ts - b.ts);

  let bestStart = 0;
  let bestEnd = 0;
  let bestCount = 0;
  let bestValue = -1;

  let left = 0;
  let runningValue = 0;

  for (let right = 0; right < sorted.length; right += 1) {
    runningValue += sorted[right].valueUsd;
    while (sorted[right].ts - sorted[left].ts > windowMs) {
      runningValue -= sorted[left].valueUsd;
      left += 1;
    }
    const count = right - left + 1;
    const roundedRunning = round2(runningValue);
    if (
      count > bestCount ||
      (count === bestCount && roundedRunning > bestValue) ||
      (count === bestCount &&
        roundedRunning === bestValue &&
        sorted[right].ts > sorted[bestEnd].ts)
    ) {
      bestCount = count;
      bestValue = roundedRunning;
      bestStart = left;
      bestEnd = right;
    }
  }

  return sorted.slice(bestStart, bestEnd + 1);
}

/**
 * Scans evaluated queue rows for any single customer device ID or email
 * appearing in strictly more than `thresholdExclusive` (default 3 => 4+)
 * distinct return requests within any sliding `windowHours` (default 24h) window.
 */
export function detectQueueVelocityAlerts(
  rows: readonly VelocityEvaluatedRow[],
  options: VelocityDetectionOptions = {}
): VelocityAlert[] {
  const thresholdExclusive = Math.max(
    1,
    Math.floor(options.thresholdExclusive ?? VELOCITY_ALERT_THRESHOLD_EXCLUSIVE)
  );
  const windowHours =
    typeof options.windowHours === 'number' && options.windowHours > 0
      ? options.windowHours
      : VELOCITY_ALERT_WINDOW_HOURS;
  const windowMs = windowHours * 60 * 60 * 1000;

  const grouped = new Map<
    string,
    {
      identifierType: VelocityIdentifierType;
      identifierValue: string;
      normalizedKey: string;
      byRequestId: Map<string, IndexedEntry>;
    }
  >();

  const register = (
    identifierType: VelocityIdentifierType,
    displayValue: string,
    entry: IndexedEntry
  ) => {
    const normalizedKey = displayValue.trim().toLowerCase();
    const mapKey = `${identifierType}:${normalizedKey}`;
    let bucket = grouped.get(mapKey);
    if (!bucket) {
      bucket = {
        identifierType,
        identifierValue: displayValue.trim(),
        normalizedKey,
        byRequestId: new Map(),
      };
      grouped.set(mapKey, bucket);
    }
    if (!bucket.byRequestId.has(entry.requestId)) {
      bucket.byRequestId.set(entry.requestId, entry);
    }
  };

  for (const row of rows) {
    const req = row.request;
    if (!req || !req.request_id) continue;
    const ts = parseReturnTimestamp(req.return_date);
    if (ts === null) continue;

    const valueUsd = Number.isFinite(row.decision?.total_value)
      ? Math.max(0, row.decision.total_value)
      : 0;
    const riskScore = Number.isFinite(row.decision?.risk_score)
      ? row.decision.risk_score
      : 0;

    const entry: IndexedEntry = {
      requestId: req.request_id,
      customerId: req.customer?.customer_id ?? '',
      email: extractReturnEmail(req) ?? '',
      ts,
      iso: new Date(ts).toISOString(),
      valueUsd,
      riskScore,
    };

    const deviceId = extractReturnDeviceId(req);
    if (deviceId) {
      register('device_id', deviceId, entry);
    }

    const email = extractReturnEmail(req);
    if (email) {
      register('email', email, entry);
    }
  }

  const alerts: VelocityAlert[] = [];

  for (const bucket of grouped.values()) {
    const entries = Array.from(bucket.byRequestId.values());
    if (entries.length <= thresholdExclusive) continue;

    const peakWindow = findPeakWindow(entries, windowMs);
    if (peakWindow.length <= thresholdExclusive) continue;

    const first = peakWindow[0];
    const last = peakWindow[peakWindow.length - 1];
    const spanMs = Math.max(0, last.ts - first.ts);
    const spanHours = round1(spanMs / 3_600_000);
    const totalValueUsd = round2(
      peakWindow.reduce((sum, item) => sum + item.valueUsd, 0)
    );
    const maxRiskScore = round1(
      peakWindow.reduce((max, item) => (item.riskScore > max ? item.riskScore : max), 0)
    );

    const customerIds = Array.from(
      new Set(peakWindow.map((item) => item.customerId).filter(Boolean))
    );
    const emails = Array.from(
      new Set(peakWindow.map((item) => item.email.toLowerCase()).filter(Boolean))
    );

    const severity: 'critical' | 'high' =
      peakWindow.length >= 6 ||
      totalValueUsd >= 2000 ||
      (bucket.identifierType === 'device_id' && customerIds.length >= 2)
        ? 'critical'
        : 'high';

    alerts.push({
      id: `${bucket.identifierType}:${bucket.normalizedKey}`,
      identifierType: bucket.identifierType,
      identifierValue: bucket.identifierValue,
      normalizedKey: bucket.normalizedKey,
      requestCount: peakWindow.length,
      requestIds: peakWindow.map((item) => item.requestId),
      customerIds,
      emails,
      totalValueUsd,
      maxRiskScore,
      windowStartIso: first.iso,
      windowEndIso: last.iso,
      spanHours,
      spanLabel: formatVelocitySpan(spanMs),
      severity,
    });
  }

  alerts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'critical' ? -1 : 1;
    if (b.requestCount !== a.requestCount) return b.requestCount - a.requestCount;
    return b.totalValueUsd - a.totalValueUsd;
  });

  return alerts;
}

/**
 * Checks whether a queue row belongs to a specific VelocityAlert's 24h burst.
 */
export function matchesVelocityAlert(
  row: VelocityEvaluatedRow,
  alert: VelocityAlert
): boolean {
  return alert.requestIds.includes(row.request.request_id);
}
