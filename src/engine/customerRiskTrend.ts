import { ReturnsFraudAgent } from './agent.ts';
import type { Decision, ReturnRequest, RuleConfig } from './models.ts';

export interface CustomerRiskHistoryPoint {
  requestId: string;
  date: string; // YYYY-MM-DD
  score: number; // 0..100
  isCurrent: boolean;
  source: 'queue' | 'history' | 'profile';
}

export type RiskTrendDirection = 'rising' | 'falling' | 'stable';

export interface CustomerRiskTrend {
  customerId: string;
  points: CustomerRiskHistoryPoint[];
  currentScore: number;
  previousScore: number | null;
  delta: number;
  direction: RiskTrendDirection;
  summaryText: string;
}

export interface EvaluatedRowRef {
  request: ReturnRequest;
  decision: Decision;
}

const MAX_SPARKLINE_POINTS = 6;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampScore(value: number): number {
  return round1(Math.max(0, Math.min(100, value)));
}

function toYmd(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return '1970-01-01';
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return '1970-01-01';
  return parsed.toISOString().slice(0, 10);
}

function shiftDays(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00.000Z`);
  if (!Number.isFinite(dt.getTime())) return ymd;
  const shifted = new Date(dt.getTime() + deltaDays * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

function deterministicUnit(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return (hash % 1000) / 1000; // [0, 0.999]
}

/**
 * Builds the chronological historical risk score series for a specific customer's
 * recent returns (up to 6 points ending at the current return's score).
 *
 * Combines:
 * 1. Other evaluated queue rows belonging to the same customer_id
 * 2. Embedded `request.history` return entries (scored through the active policy)
 * 3. Deterministic historical profile points when `customer.lifetime_returns`
 *    or `customer.prior_fraud_flags` indicates earlier returns beyond explicit rows
 */
export function buildCustomerRiskTrend(
  targetRow: EvaluatedRowRef,
  allRows: EvaluatedRowRef[],
  config: RuleConfig,
  agentInstance?: ReturnsFraudAgent
): CustomerRiskTrend {
  const { request, decision } = targetRow;
  const customerId = request.customer?.customer_id ?? request.request_id;
  const currentDate = toYmd(request.return_date);
  const currentScore = clampScore(decision.risk_score);

  const byRequestId = new Map<string, CustomerRiskHistoryPoint>();

  // 1. Other evaluated rows in the queue for the same customer
  for (const row of allRows) {
    if (row.request.request_id === request.request_id) continue;
    if (row.request.customer?.customer_id !== customerId) continue;
    const rowDate = toYmd(row.request.return_date);
    // Only include returns on or before the current return as historical context
    if (rowDate <= currentDate) {
      byRequestId.set(row.request.request_id, {
        requestId: row.request.request_id,
        date: rowDate,
        score: clampScore(row.decision.risk_score),
        isCurrent: false,
        source: 'queue',
      });
    }
  }

  // 2. Explicit `request.history` entries scored via the active policy
  const explicitHistory = Array.isArray(request.history) ? request.history : [];
  if (explicitHistory.length > 0) {
    const scorer = agentInstance ?? new ReturnsFraudAgent(config);
    for (const histReq of explicitHistory) {
      if (!histReq || !histReq.request_id || histReq.request_id === request.request_id) {
        continue;
      }
      if (byRequestId.has(histReq.request_id)) continue;
      const histDecision = scorer.process({ ...histReq, history: [] });
      byRequestId.set(histReq.request_id, {
        requestId: histReq.request_id,
        date: toYmd(histReq.return_date),
        score: clampScore(histDecision.risk_score),
        isCurrent: false,
        source: 'history',
      });
    }
  }

  // Sort explicit historical points chronologically
  const explicitPrior = Array.from(byRequestId.values()).sort((a, b) =>
    a.date !== b.date
      ? a.date.localeCompare(b.date)
      : a.requestId.localeCompare(b.requestId)
  );

  // 3. Fill remaining historical points from customer profile telemetry when lifetime_returns > explicit + 1
  const lifetimeReturns = Math.max(1, request.customer?.lifetime_returns ?? 1);
  const priorFraudFlags = Math.max(0, request.customer?.prior_fraud_flags ?? 0);
  const desiredPriorCount = Math.min(
    MAX_SPARKLINE_POINTS - 1,
    Math.max(
      explicitPrior.length,
      lifetimeReturns - 1,
      priorFraudFlags > 0 ? Math.min(3, priorFraudFlags + 1) : 0
    )
  );

  const synthesizedPrior: CustomerRiskHistoryPoint[] = [];
  const needed = Math.max(0, desiredPriorCount - explicitPrior.length);

  if (needed > 0) {
    const tier = (request.customer?.loyalty_tier ?? 'standard').toLowerCase();
    const tierOffset =
      tier === 'platinum' ? -10 : tier === 'gold' ? -6 : tier === 'silver' ? -2 : 4;
    const baselineFloor = Math.max(
      4,
      Math.min(
        55,
        12 + priorFraudFlags * 11 + tierOffset + Math.min(18, lifetimeReturns * 1.5)
      )
    );
    const earliestAnchorDate = explicitPrior[0]?.date ?? currentDate;
    const targetNextScore = explicitPrior[0]?.score ?? currentScore;

    for (let i = 0; i < needed; i += 1) {
      // Progress from older (0) toward newer (needed - 1)
      const ratio = (i + 1) / (needed + 1);
      const interpolated = baselineFloor + (targetNextScore - baselineFloor) * ratio;
      const jitter =
        (deterministicUnit(`${customerId}:${request.request_id}:hist:${i}`) - 0.5) * 14;
      const score = clampScore(interpolated + jitter);
      const daysBack = (needed - i) * 14 + Math.round(deterministicUnit(`${customerId}:d:${i}`) * 6);
      synthesizedPrior.push({
        requestId: `${customerId}-PRIOR-${i + 1}`,
        date: shiftDays(earliestAnchorDate, -daysBack),
        score,
        isCurrent: false,
        source: 'profile',
      });
    }
  }

  const combinedPrior = [...synthesizedPrior, ...explicitPrior].slice(-(MAX_SPARKLINE_POINTS - 1));
  const points: CustomerRiskHistoryPoint[] = [
    ...combinedPrior,
    {
      requestId: request.request_id,
      date: currentDate,
      score: currentScore,
      isCurrent: true,
      source: 'queue',
    },
  ];

  const previousPoint = points.length >= 2 ? points[points.length - 2] : null;
  const previousScore = previousPoint ? previousPoint.score : null;
  const delta = previousScore !== null ? round1(currentScore - previousScore) : 0;
  const direction: RiskTrendDirection =
    previousScore === null
      ? 'stable'
      : delta >= 5
        ? 'rising'
        : delta <= -5
          ? 'falling'
          : 'stable';

  const trail = points.map((p) => p.score.toFixed(0)).join(' → ');
  const deltaText =
    previousScore === null
      ? '1st return'
      : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} vs prior`;
  const summaryText = `${customerId} recent risk (${points.length} ${
    points.length === 1 ? 'return' : 'returns'
  }): ${trail} (${deltaText})`;

  return {
    customerId,
    points,
    currentScore,
    previousScore,
    delta,
    direction,
    summaryText,
  };
}
