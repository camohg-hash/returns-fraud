import {
  resolveReturnPriority,
  type Decision,
  type ReturnRequest,
  type RuleConfig,
} from './models.ts';

export interface QueueCsvRow {
  request: ReturnRequest;
  decision: Decision;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

export function escapeCsvCell(
  value: string | number | boolean | null | undefined
): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Neutralize spreadsheet formula injection on string cells
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** CSV for the Batch screen. Every cell goes through escapeCsvCell (commas, quotes and formulas are made safe). */
export function buildBatchCsv(
  decisions: Array<{
    request_id: string;
    action: string;
    risk_score: number;
    raw_score: number;
    total_value: number;
    signals: Array<{ name: string; points: number }>;
  }>
): string {
  const header = ['request_id', 'action', 'risk_score', 'raw_score', 'total_value', 'signals'];
  const rows = decisions.map((d) => [
    d.request_id,
    d.action,
    d.risk_score.toFixed(1),
    String(d.raw_score),
    d.total_value.toFixed(2),
    d.signals.map((s) => `${s.name}(+${s.points})`).join('; '),
  ]);
  return [header, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

export function buildQueueCsv(items: QueueCsvRow[], config: RuleConfig): string {
  const headers = [
    'request_id',
    'priority',
    'return_date',
    'order_date',
    'decision',
    'flagged',
    'flag_severity',
    'flag_reasons',
    'gift_card_fraud_alert',
    'reason_code',
    'reason_code_label',
    'escalation_code',
    'risk_score',
    'raw_score',
    'policy_thresholds',
    'core_points',
    'return_abuse_points',
    'refund_fraud_points',
    'recommended_refund_gate',
    'total_value_usd',
    'customer_id',
    'customer_email',
    'loyalty_tier',
    'lifetime_orders',
    'lifetime_returns',
    'prior_fraud_flags',
    'reason',
    'opened',
    'original_packaging',
    'item_count',
    'items_summary',
    'triggered_signals',
    'intake_notes',
  ];

  const lines = [headers.join(',')];
  const policyLabel = `${config.manualReviewThreshold}/${config.denyThreshold}`;

  for (const { request, decision } of items) {
    const itemsSummary = request.items
      .map(
        (i) =>
          `${i.sku} (${i.name} x${i.quantity ?? 1} @ $${i.unit_price.toFixed(2)})`
      )
      .join('; ');
    const signalsSummary = decision.signals
      .map((s) => `${s.name}(+${s.points})`)
      .join('; ');
    const flagReasonsSummary = (decision.flag_reasons ?? []).join('; ');
    const gcAlertSummary = decision.gift_card_fraud_alert
      ? `${decision.gift_card_fraud_alert.alert_code}: ${decision.gift_card_fraud_alert.flow_stages.join(' -> ')}`
      : '';
    const intakeNotes = decision.intake_notes.join('; ');

    const rowValues = [
      request.request_id,
      resolveReturnPriority(request, decision),
      formatShortDate(request.return_date),
      formatShortDate(request.order_date),
      decision.action,
      decision.flagged,
      decision.flag_severity,
      flagReasonsSummary,
      gcAlertSummary,
      decision.reason_code?.code ?? '',
      decision.reason_code?.label ?? '',
      decision.escalation_code?.code ?? '',
      Number(decision.risk_score.toFixed(1)),
      decision.raw_score,
      policyLabel,
      decision.domain_scores.core,
      decision.domain_scores.return_abuse,
      decision.domain_scores.refund_fraud,
      decision.recommended_refund_gate,
      Number(decision.total_value.toFixed(2)),
      request.customer.customer_id,
      request.customer.email,
      request.customer.loyalty_tier ?? 'standard',
      request.customer.lifetime_orders,
      request.customer.lifetime_returns,
      request.customer.prior_fraud_flags,
      request.reason,
      request.opened,
      request.original_packaging,
      request.items.length,
      itemsSummary,
      signalsSummary,
      intakeNotes,
    ];

    lines.push(rowValues.map(escapeCsvCell).join(','));
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
