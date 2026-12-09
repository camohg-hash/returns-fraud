import { type AuditLogEntry } from './models.ts';
import { escapeCsvCell } from './queueCsv.ts';

export { escapeCsvCell };

export type AuditReviewStatus = 'pending' | 'reviewed' | 'escalated';

export interface AuditCaseReviewRecord {
  status: AuditReviewStatus;
  reason_code?: string;
  note: string;
  updated_at: string;
}

export interface AuditCsvFilenameOptions {
  dateStr?: string;
  isFiltered?: boolean;
  actionFilter?: string;
  flaggedFilter?: string;
  originFilter?: string;
  reviewFilter?: string;
  selectedDate?: string | null;
}

function sanitizeFilenameToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function buildAuditCsvFilename(options: AuditCsvFilenameOptions = {}): string {
  const datePart =
    options.dateStr && /^\d{4}-\d{2}-\d{2}$/.test(options.dateStr)
      ? options.dateStr
      : new Date().toISOString().slice(0, 10);

  const tokens: string[] = [];

  if (options.actionFilter && options.actionFilter !== 'all') {
    const t = sanitizeFilenameToken(options.actionFilter);
    if (t) tokens.push(t);
  }
  if (options.flaggedFilter && options.flaggedFilter !== 'all') {
    const t = sanitizeFilenameToken(options.flaggedFilter);
    if (t) tokens.push(t);
  }
  if (options.originFilter && options.originFilter !== 'all') {
    const t = sanitizeFilenameToken(options.originFilter);
    if (t) tokens.push(t);
  }
  if (options.reviewFilter && options.reviewFilter !== 'all') {
    const t = sanitizeFilenameToken(options.reviewFilter);
    if (t) tokens.push(t);
  }
  if (options.selectedDate) {
    const t = sanitizeFilenameToken(options.selectedDate);
    if (t) tokens.push(`day-${t}`);
  }

  if (options.isFiltered && tokens.length === 0) {
    tokens.push('filtered');
  }

  const suffix = tokens.length > 0 ? `-${tokens.join('-')}` : '';
  return `returns-fraud-audit-logs-${datePart}${suffix}.csv`;
}

export const AUDIT_LOG_CSV_HEADERS = [
  'scored_at_utc',
  'decision_id',
  'request_id',
  'flagged',
  'flag_severity',
  'review_status',
  'review_reason_code',
  'review_note',
  'origin',
  'source',
  'endpoint',
  'decision',
  'reason_code',
  'reason_code_label',
  'escalation_code',
  'risk_score',
  'raw_score',
  'core_score',
  'return_abuse_score',
  'refund_fraud_score',
  'total_value_usd',
  'recommended_refund_gate',
  'latency_ms',
  'customer_id',
  'customer_email',
  'reason',
  'triggered_signals',
  'gift_card_fraud_alert',
  'money_order_fraud_alert',
  'request_json',
] as const;

export function buildAuditLogCsv(
  entries: AuditLogEntry[],
  reviews: Record<string, AuditCaseReviewRecord> = {}
): string {
  const lines = [AUDIT_LOG_CSV_HEADERS.join(',')];

  for (const entry of entries) {
    const signalsText = entry.decision.signals
      .map((s) => `${s.name}(+${s.points})`)
      .join('; ');
    const review = reviews[entry.decision_id];
    const gcAlertSummary = entry.decision.gift_card_fraud_alert
      ? `${entry.decision.gift_card_fraud_alert.alert_code}: ${entry.decision.gift_card_fraud_alert.flow_stages.join(' -> ')}`
      : '';
    const moAlertSummary = entry.decision.money_order_fraud_alert
      ? `${entry.decision.money_order_fraud_alert.alert_code}: ${entry.decision.money_order_fraud_alert.flow_stages.join(' -> ')}`
      : '';

    const row = [
      entry.scored_at,
      entry.decision_id,
      entry.request_id,
      entry.decision.flagged,
      entry.decision.flag_severity,
      review?.status ?? 'pending',
      review?.reason_code ?? '',
      review?.note ?? '',
      entry.origin,
      entry.source,
      entry.endpoint,
      entry.decision.action,
      entry.decision.reason_code?.code ?? '',
      entry.decision.reason_code?.label ?? '',
      entry.decision.escalation_code?.code ?? '',
      Number(entry.decision.risk_score.toFixed(1)),
      entry.decision.raw_score,
      entry.decision.domain_scores.core,
      entry.decision.domain_scores.return_abuse,
      entry.decision.domain_scores.refund_fraud,
      Number(entry.decision.total_value.toFixed(2)),
      entry.decision.recommended_refund_gate,
      entry.latency_ms ?? '',
      entry.request.customer.customer_id,
      entry.request.customer.email,
      entry.request.reason,
      signalsText,
      gcAlertSummary,
      moAlertSummary,
      JSON.stringify(entry.request),
    ];

    lines.push(row.map(escapeCsvCell).join(','));
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
