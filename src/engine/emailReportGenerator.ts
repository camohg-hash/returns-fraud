import { deleteWorkspaceMany, listWorkspace, putWorkspaceBulk } from '../workspaceApi';
import {
  SIGNAL_METADATA,
} from './models.ts';
import type {
  Decision,
  ReturnRequest,
  RuleConfig,
  SignalName,
} from './models.ts';

export interface EvaluatedReturnRow {
  request: ReturnRequest;
  decision: Decision;
}

export type EmailReportSectionId =
  | 'executive_kpis'
  | 'daily_flag_breakdown'
  | 'highest_risk_returns'
  | 'signal_drivers'
  | 'gift_card_alerts'
  | 'team_routing_summary';

export type ReportScheduleCadence = 'daily' | 'weekdays' | 'weekly' | 'manual';

export interface ReportScheduleConfig {
  enabled: boolean;
  cadence: ReportScheduleCadence;
  sendTimeUtc: string; // HH:mm
  timezone: string;
}

export interface EmailReportTemplate {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
  recipients: string[];
  cc: string[];
  subjectTemplate: string;
  introNote: string;
  footerNote: string;
  topRiskLimit: number;
  minRiskScore: number;
  flaggedOnly: boolean;
  includeSections: Record<EmailReportSectionId, boolean>;
  schedule: ReportScheduleConfig;
}

export interface DailyFlagBucket {
  date: string;
  total: number;
  flagged: number;
  critical: number;
  denied: number;
  manualReview: number;
  valueAtRisk: number;
}

export interface SignalDriverStat {
  signal: SignalName;
  label: string;
  count: number;
  totalPoints: number;
}

export interface DailyFlagSummary {
  reportDate: string;
  dateFilter: string; // 'all' or YYYY-MM-DD
  totalEvaluated: number;
  dailyFlagCount: number;
  flagRatePct: number;
  criticalCount: number;
  highRiskCount: number;
  suspiciousCount: number;
  deniedCount: number;
  manualReviewCount: number;
  approvedCount: number;
  totalValueAtRisk: number;
  totalFlaggedValue: number;
  giftCardAlertsCount: number;
  highestRiskScore: number;
  highestRiskRequestId: string | null;
  dailyTrend: DailyFlagBucket[];
  topRiskReturns: EvaluatedReturnRow[];
  topSignals: SignalDriverStat[];
  giftCardAlerts: EvaluatedReturnRow[];
  teamRouting: {
    customerServiceCount: number;
    fraudOperationsCount: number;
    csRecipients: string[];
    foRecipients: string[];
  };
}

export interface GeneratedEmailReport {
  generatedAt: string;
  templateId: string | null;
  templateName: string;
  subject: string;
  recipients: string[];
  cc: string[];
  summary: DailyFlagSummary;
  plainText: string;
  htmlBody: string;
  emlContent: string;
}

export interface ReportDispatchLogEntry {
  id: string;
  dispatchedAt: string;
  templateId: string | null;
  templateName: string;
  subject: string;
  recipients: string[];
  dailyFlagCount: number;
  highestRiskCount: number;
  mode: 'manual' | 'scheduled_preview' | 'scheduled';
  deliveryAction: 'generated' | 'copied' | 'downloaded_eml' | 'downloaded_html' | 'emailed';
  /** Set when the server really tried to send the email. */
  status?: 'sent' | 'failed';
  error?: string;
  /** The day this scheduled run belongs to (YYYY-MM-DD, UTC). */
  slot?: string;
  attempt?: number;
}



export const REPORT_SECTION_META: Array<{
  id: EmailReportSectionId;
  label: string;
  description: string;
}> = [
  {
    id: 'executive_kpis',
    label: 'Executive Summary KPIs',
    description: 'Daily flag count, flag rate, denial volume, and total value at risk.',
  },
  {
    id: 'daily_flag_breakdown',
    label: 'Daily Flag Count by Date',
    description: 'Day-by-day breakdown of flagged, critical, and denied return volumes.',
  },
  {
    id: 'highest_risk_returns',
    label: 'Highest Risk Returns Table',
    description: 'Ranked list of top high-risk returns with scores, values, and signals.',
  },
  {
    id: 'signal_drivers',
    label: 'Top Triggered Fraud Signals',
    description: 'Most frequent risk signals contributing to daily flags.',
  },
  {
    id: 'gift_card_alerts',
    label: 'Gift Card & POS Fraud Alerts',
    description: 'Active GC-ALERT-001 unfunded drains and POS operational fraud cases.',
  },
  {
    id: 'team_routing_summary',
    label: 'Team Escalation Routing',
    description: 'Volume routed to Customer Service vs. Fraud Operations queues.',
  },
];

export const SUBJECT_TOKENS: Array<{ token: string; description: string }> = [
  { token: '{{date}}', description: 'Report date (YYYY-MM-DD)' },
  { token: '{{flag_count}}', description: 'Total flagged returns' },
  { token: '{{critical_count}}', description: 'Critical severity flags' },
  { token: '{{deny_count}}', description: 'Denied returns count' },
  { token: '{{top_risk_score}}', description: 'Highest risk score (0-100)' },
  { token: '{{value_at_risk}}', description: 'Dollar value at risk' },
];

export const BUILT_IN_EMAIL_TEMPLATES: EmailReportTemplate[] = [
  {
    id: 'tpl-daily-fraud-ops',
    name: 'Daily Fraud Operations Briefing',
    description:
      'Complete daily summary of flagged returns, highest-risk cases, top fraud signals, and active gift card alerts for Fraud Ops.',
    builtIn: true,
    createdAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-11-20T08:00:00Z',
    recipients: ['fraud-ops@company.com', 'risk-analysts@company.com'],
    cc: ['loss-prevention@company.com'],
    subjectTemplate:
      '[Fraud Ops Daily] {{date}} — {{flag_count}} Flagged Returns ({{critical_count}} Critical · {{value_at_risk}} at Risk)',
    introNote:
      'Automated daily digest summarizing all flagged returns, critical escalations, and highest-risk cases detected by the Returns Fraud Agent.',
    footerNote:
      'Review and action pending cases in the Returns Fraud Agent Review Queue. Reply to fraud-ops@company.com for threshold adjustments.',
    topRiskLimit: 5,
    minRiskScore: 30,
    flaggedOnly: true,
    includeSections: {
      executive_kpis: true,
      daily_flag_breakdown: true,
      highest_risk_returns: true,
      signal_drivers: true,
      gift_card_alerts: true,
      team_routing_summary: true,
    },
    schedule: {
      enabled: true,
      cadence: 'daily',
      sendTimeUtc: '08:00',
      timezone: 'UTC',
    },
  },
  {
    id: 'tpl-exec-high-risk',
    name: 'Executive High-Risk Digest',
    description:
      'Concise leadership snapshot highlighting daily flag volume, dollar exposure, and top 3 severe fraud cases (score 70+).',
    builtIn: true,
    createdAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-11-20T08:00:00Z',
    recipients: ['vp-risk@company.com', 'finance-loss-prevention@company.com'],
    cc: [],
    subjectTemplate:
      'Executive Returns Risk Brief ({{date}}): {{flag_count}} Flags · {{value_at_risk}} Protected',
    introNote:
      'Daily executive overview of high-severity return fraud activity and merchandise value protected from unauthorized refunds.',
    footerNote:
      'Generated automatically for Risk & Finance leadership. Full case telemetry is retained in Compliance Audit Logs.',
    topRiskLimit: 3,
    minRiskScore: 70,
    flaggedOnly: true,
    includeSections: {
      executive_kpis: true,
      daily_flag_breakdown: true,
      highest_risk_returns: true,
      signal_drivers: false,
      gift_card_alerts: true,
      team_routing_summary: false,
    },
    schedule: {
      enabled: true,
      cadence: 'weekdays',
      sendTimeUtc: '07:30',
      timezone: 'America/New_York',
    },
  },
  {
    id: 'tpl-cs-shift-handoff',
    name: 'Customer Service Shift Handoff',
    description:
      'Daily flagged return queue and denial summary for customer service leads handling escalations and policy inquiries.',
    builtIn: true,
    createdAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-11-20T08:00:00Z',
    recipients: ['cs-supervisors@company.com', 'returns-desk@company.com'],
    cc: ['fraud-ops@company.com'],
    subjectTemplate:
      'CS Shift Handoff ({{date}}): {{flag_count}} Flagged · {{deny_count}} Denied Returns',
    introNote:
      'Summary of today’s flagged and denied returns requiring customer service awareness and scripted policy responses.',
    footerNote:
      'Use the Review Queue "Why This Was Denied" summary for customer-facing explanation language.',
    topRiskLimit: 8,
    minRiskScore: 20,
    flaggedOnly: true,
    includeSections: {
      executive_kpis: true,
      daily_flag_breakdown: false,
      highest_risk_returns: true,
      signal_drivers: true,
      gift_card_alerts: false,
      team_routing_summary: true,
    },
    schedule: {
      enabled: true,
      cadence: 'daily',
      sendTimeUtc: '09:00',
      timezone: 'America/Chicago',
    },
  },
  {
    id: 'tpl-gc-pos-watch',
    name: 'Gift Card & POS Insider Watch',
    description:
      'End-of-day store operations report focused on gift card unfunded drains, voided activations, POS offline loads, and insider collusion.',
    builtIn: true,
    createdAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-11-20T08:00:00Z',
    recipients: ['pos-loss-prevention@company.com', 'fraud-ops@company.com'],
    cc: ['store-audit@company.com'],
    subjectTemplate:
      '[POS & Gift Card Alert] {{date}} — Top Score {{top_risk_score}}/100 · {{flag_count}} Daily Flags',
    introNote:
      'End-of-shift POS and gift card fraud monitoring digest highlighting unfunded loads, void-after-activation, offline loads, and threshold structuring.',
    footerNote:
      'Freeze affected gift card ledgers immediately and preserve POS register video/audit logs for Loss Prevention.',
    topRiskLimit: 6,
    minRiskScore: 50,
    flaggedOnly: true,
    includeSections: {
      executive_kpis: true,
      daily_flag_breakdown: true,
      highest_risk_returns: true,
      signal_drivers: true,
      gift_card_alerts: true,
      team_routing_summary: true,
    },
    schedule: {
      enabled: true,
      cadence: 'daily',
      sendTimeUtc: '22:00',
      timezone: 'UTC',
    },
  },
];

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function extractDateOnly(iso: string | undefined): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : iso.slice(0, 10);
}

export function parseEmailList(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return SIMPLE_EMAIL_RE.test(email.trim());
}

export function getAvailableReportDates(rows: EvaluatedReturnRow[]): string[] {
  const set = new Set<string>();
  for (const row of rows) {
    set.add(extractDateOnly(row.request.return_date));
  }
  return Array.from(set).sort((a, b) => b.localeCompare(a));
}

export function computeDailyFlagSummary(
  rows: EvaluatedReturnRow[],
  config: RuleConfig,
  options: {
    dateFilter?: string; // 'all' or YYYY-MM-DD
    topRiskLimit: number;
    minRiskScore: number;
    flaggedOnly: boolean;
  }
): DailyFlagSummary {
  const dateFilter = options.dateFilter && options.dateFilter !== 'all' ? options.dateFilter : 'all';

  const scopedRows =
    dateFilter === 'all'
      ? rows
      : rows.filter((r) => extractDateOnly(r.request.return_date) === dateFilter);

  const reportDate =
    dateFilter !== 'all'
      ? dateFilter
      : getAvailableReportDates(rows)[0] ?? new Date().toISOString().slice(0, 10);

  let dailyFlagCount = 0;
  let criticalCount = 0;
  let highRiskCount = 0;
  let suspiciousCount = 0;
  let deniedCount = 0;
  let manualReviewCount = 0;
  let approvedCount = 0;
  let totalValueAtRisk = 0;
  let totalFlaggedValue = 0;
  let highestRiskScore = 0;
  let highestRiskRequestId: string | null = null;
  let customerServiceCount = 0;
  let fraudOperationsCount = 0;

  const dailyMap = new Map<string, DailyFlagBucket>();
  const signalMap = new Map<SignalName, SignalDriverStat>();
  const giftCardAlerts: EvaluatedReturnRow[] = [];

  for (const row of scopedRows) {
    const { decision, request } = row;
    const day = extractDateOnly(request.return_date);

    let bucket = dailyMap.get(day);
    if (!bucket) {
      bucket = {
        date: day,
        total: 0,
        flagged: 0,
        critical: 0,
        denied: 0,
        manualReview: 0,
        valueAtRisk: 0,
      };
      dailyMap.set(day, bucket);
    }
    bucket.total += 1;

    if (decision.action === 'deny') {
      deniedCount += 1;
      bucket.denied += 1;
    } else if (decision.action === 'manual_review') {
      manualReviewCount += 1;
      bucket.manualReview += 1;
    } else {
      approvedCount += 1;
    }

    if (decision.flagged) {
      dailyFlagCount += 1;
      bucket.flagged += 1;
      totalFlaggedValue += decision.total_value;
      if (decision.flag_severity === 'critical') {
        criticalCount += 1;
        bucket.critical += 1;
      } else if (decision.flag_severity === 'high_risk') {
        highRiskCount += 1;
      } else if (decision.flag_severity === 'suspicious') {
        suspiciousCount += 1;
      }
    }

    if (decision.flagged || decision.action !== 'approve') {
      totalValueAtRisk += decision.total_value;
      bucket.valueAtRisk = Number((bucket.valueAtRisk + decision.total_value).toFixed(2));
    }

    if (decision.risk_score > highestRiskScore) {
      highestRiskScore = decision.risk_score;
      highestRiskRequestId = decision.request_id;
    }

    if (decision.gift_card_fraud_alert) {
      giftCardAlerts.push(row);
    }

    for (const sig of decision.signals) {
      const existing = signalMap.get(sig.name);
      if (existing) {
        existing.count += 1;
        existing.totalPoints += sig.points;
      } else {
        signalMap.set(sig.name, {
          signal: sig.name,
          label: SIGNAL_METADATA[sig.name]?.label ?? sig.name,
          count: 1,
          totalPoints: sig.points,
        });
      }
    }

    for (const alert of decision.abuse_alert_routes ?? []) {
      if (alert.team === 'customer_service') customerServiceCount += 1;
      if (alert.team === 'fraud_operations') fraudOperationsCount += 1;
    }
  }

  const dailyTrend = Array.from(dailyMap.values()).sort((a, b) =>
    b.date.localeCompare(a.date)
  );

  const topRiskReturns = [...scopedRows]
    .filter((row) => {
      if (options.flaggedOnly && !row.decision.flagged) return false;
      return row.decision.risk_score >= options.minRiskScore;
    })
    .sort((a, b) => {
      if (b.decision.risk_score !== a.decision.risk_score) {
        return b.decision.risk_score - a.decision.risk_score;
      }
      return b.decision.total_value - a.decision.total_value;
    })
    .slice(0, Math.max(1, options.topRiskLimit));

  const topSignals = Array.from(signalMap.values())
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return b.totalPoints - a.totalPoints;
    })
    .slice(0, 8);

  const totalEvaluated = scopedRows.length;
  const flagRatePct =
    totalEvaluated > 0
      ? Number(((dailyFlagCount / totalEvaluated) * 100).toFixed(1))
      : 0;

  return {
    reportDate,
    dateFilter,
    totalEvaluated,
    dailyFlagCount,
    flagRatePct,
    criticalCount,
    highRiskCount,
    suspiciousCount,
    deniedCount,
    manualReviewCount,
    approvedCount,
    totalValueAtRisk: Number(totalValueAtRisk.toFixed(2)),
    totalFlaggedValue: Number(totalFlaggedValue.toFixed(2)),
    giftCardAlertsCount: giftCardAlerts.length,
    highestRiskScore: Number(highestRiskScore.toFixed(1)),
    highestRiskRequestId,
    dailyTrend,
    topRiskReturns,
    topSignals,
    giftCardAlerts,
    teamRouting: {
      customerServiceCount,
      fraudOperationsCount,
      csRecipients: config.abuseAlertRouting.customerService.recipients,
      foRecipients: config.abuseAlertRouting.fraudOperations.recipients,
    },
  };
}

export function interpolateSubject(
  subjectTemplate: string,
  summary: DailyFlagSummary
): string {
  return subjectTemplate
    .replace(/\{\{date\}\}/g, summary.reportDate)
    .replace(/\{\{flag_count\}\}/g, String(summary.dailyFlagCount))
    .replace(/\{\{critical_count\}\}/g, String(summary.criticalCount))
    .replace(/\{\{deny_count\}\}/g, String(summary.deniedCount))
    .replace(/\{\{top_risk_score\}\}/g, summary.highestRiskScore.toFixed(1))
    .replace(/\{\{value_at_risk\}\}/g, formatMoney(summary.totalValueAtRisk));
}

function formatActionLabel(action: Decision['action']): string {
  if (action === 'deny') return 'DENY';
  if (action === 'manual_review') return 'MANUAL REVIEW';
  return 'APPROVE';
}

function formatSeverityLabel(sev: Decision['flag_severity']): string {
  if (sev === 'critical') return 'Critical';
  if (sev === 'high_risk') return 'High Risk';
  if (sev === 'suspicious') return 'Suspicious';
  return 'Clear';
}

export function generateEmailReport(
  rows: EvaluatedReturnRow[],
  config: RuleConfig,
  template: Omit<EmailReportTemplate, 'id' | 'createdAt' | 'updatedAt'> & {
    id?: string | null;
  },
  dateFilter = 'all'
): GeneratedEmailReport {
  const generatedAt = new Date().toISOString();
  const summary = computeDailyFlagSummary(rows, config, {
    dateFilter,
    topRiskLimit: template.topRiskLimit,
    minRiskScore: template.minRiskScore,
    flaggedOnly: template.flaggedOnly,
  });
  const subject = interpolateSubject(template.subjectTemplate, summary);
  const inc = template.includeSections;

  // 1. Plain Text Report
  const lines: string[] = [];
  lines.push(subject);
  lines.push('='.repeat(Math.min(78, Math.max(40, subject.length))));
  lines.push(`Report Date: ${summary.reportDate}${dateFilter === 'all' ? ' (All Queue Dates)' : ' (Single Day Filter)'}`);
  lines.push(`Generated At: ${generatedAt}`);
  lines.push(`Template: ${template.name}`);
  if (template.recipients.length > 0) {
    lines.push(`To: ${template.recipients.join(', ')}`);
  }
  if (template.cc.length > 0) {
    lines.push(`CC: ${template.cc.join(', ')}`);
  }
  lines.push('');

  if (template.introNote.trim()) {
    lines.push(template.introNote.trim());
    lines.push('');
  }

  if (inc.executive_kpis) {
    lines.push('1. DAILY FLAG SUMMARY');
    lines.push('------------------------------------------------------------');
    lines.push(`Daily Flag Count : ${summary.dailyFlagCount} / ${summary.totalEvaluated} evaluated (${summary.flagRatePct}%)`);
    lines.push(`Severity Split   : ${summary.criticalCount} Critical | ${summary.highRiskCount} High Risk | ${summary.suspiciousCount} Suspicious`);
    lines.push(`Decision Split   : ${summary.deniedCount} Denied | ${summary.manualReviewCount} Manual Review | ${summary.approvedCount} Approved`);
    lines.push(`Value at Risk    : ${formatMoney(summary.totalValueAtRisk)}`);
    lines.push(
      `Highest Risk     : ${summary.highestRiskScore.toFixed(1)}/100${summary.highestRiskRequestId ? ` (${summary.highestRiskRequestId})` : ''}`
    );
    lines.push('');
  }

  if (inc.daily_flag_breakdown && summary.dailyTrend.length > 0) {
    lines.push('2. DAILY FLAG COUNT BY DATE');
    lines.push('------------------------------------------------------------');
    for (const day of summary.dailyTrend) {
      lines.push(
        `  ${day.date}  |  Flags: ${String(day.flagged).padStart(2, ' ')} / ${String(day.total).padStart(2, ' ')}  |  Critical: ${day.critical}  |  Denied: ${day.denied}  |  At Risk: ${formatMoney(day.valueAtRisk)}`
      );
    }
    lines.push('');
  }

  if (inc.highest_risk_returns) {
    lines.push(
      `3. HIGHEST RISK RETURNS (TOP ${template.topRiskLimit}, SCORE >= ${template.minRiskScore})`
    );
    lines.push('------------------------------------------------------------');
    if (summary.topRiskReturns.length === 0) {
      lines.push('  No returns matched the configured risk threshold and filter.');
    } else {
      summary.topRiskReturns.forEach((row, idx) => {
        const d = row.decision;
        const r = row.request;
        const topSigs = [...d.signals]
          .sort((a, b) => b.points - a.points)
          .slice(0, 3)
          .map((s) => `${SIGNAL_METADATA[s.name]?.label ?? s.name} (+${s.points})`)
          .join(', ');
        lines.push(
          `  #${idx + 1} ${d.request_id}  |  Score: ${d.risk_score.toFixed(1)}/100  |  ${formatActionLabel(d.action)} (${formatSeverityLabel(d.flag_severity)})  |  ${formatMoney(d.total_value)}`
        );
        lines.push(
          `     Customer: ${r.customer.email} (${r.customer.customer_id})  |  Date: ${extractDateOnly(r.return_date)}  |  Code: ${d.reason_code.code}`
        );
        if (topSigs) {
          lines.push(`     Signals : ${topSigs}`);
        }
      });
    }
    lines.push('');
  }

  if (inc.signal_drivers && summary.topSignals.length > 0) {
    lines.push('4. TOP TRIGGERED FRAUD SIGNALS');
    lines.push('------------------------------------------------------------');
    for (const sig of summary.topSignals) {
      lines.push(
        `  - ${sig.label}: ${sig.count} return${sig.count === 1 ? '' : 's'} (${sig.totalPoints} total pts)`
      );
    }
    lines.push('');
  }

  if (inc.gift_card_alerts && summary.giftCardAlerts.length > 0) {
    lines.push(`5. ACTIVE GIFT CARD & POS FRAUD ALERTS (${summary.giftCardAlerts.length})`);
    lines.push('------------------------------------------------------------');
    for (const row of summary.giftCardAlerts) {
      const alert = row.decision.gift_card_fraud_alert!;
      lines.push(
        `  - ${row.decision.request_id} [${alert.alert_code}] Card: ${alert.card_id ?? 'N/A'} | Loaded: ${formatMoney(alert.loaded_amount ?? 0)} | Spent: ${formatMoney(alert.spent_amount ?? 0)}`
      );
      lines.push(`    ${alert.summary}`);
    }
    lines.push('');
  }

  if (inc.team_routing_summary) {
    lines.push('6. TEAM ESCALATION ROUTING');
    lines.push('------------------------------------------------------------');
    lines.push(
      `  Fraud Operations : ${summary.teamRouting.fraudOperationsCount} routed alert(s) -> ${summary.teamRouting.foRecipients.join(', ') || 'Unconfigured'}`
    );
    lines.push(
      `  Customer Service : ${summary.teamRouting.customerServiceCount} routed alert(s) -> ${summary.teamRouting.csRecipients.join(', ') || 'Unconfigured'}`
    );
    lines.push('');
  }

  if (template.footerNote.trim()) {
    lines.push('------------------------------------------------------------');
    lines.push(template.footerNote.trim());
  }

  const plainText = lines.join('\n');

  // 2. Responsive Executive HTML Email Source (all dynamic content strictly HTML-escaped)
  const htmlParts: string[] = [];
  htmlParts.push(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:24px;background-color:#0a0a0a;color:#e5e5e5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:720px;margin:0 auto;background-color:#111111;border:1px solid #262626;border-radius:8px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;border-bottom:1px solid #262626;">
        <div style="font-size:12px;color:#a3a3a3;margin-bottom:6px;">Returns Fraud Agent · Automated Daily Report · ${escapeHtml(summary.reportDate)}</div>
        <h1 style="margin:0;font-size:20px;line-height:1.3;color:#ffffff;font-weight:700;">${escapeHtml(subject)}</h1>
        ${
          template.introNote.trim()
            ? `<p style="margin:12px 0 0;font-size:14px;line-height:1.5;color:#d4d4d4;">${escapeHtml(template.introNote.trim())}</p>`
            : ''
        }
      </td>
    </tr>`);

  if (inc.executive_kpis) {
    htmlParts.push(`
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #262626;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <td width="25%" style="padding:8px 8px 8px 0;">
              <div style="font-size:11px;color:#a3a3a3;">Daily Flag Count</div>
              <div style="font-size:22px;font-weight:700;color:#ffffff;font-family:monospace;">${summary.dailyFlagCount}</div>
              <div style="font-size:11px;color:#a3a3a3;">${summary.flagRatePct}% of ${summary.totalEvaluated}</div>
            </td>
            <td width="25%" style="padding:8px;">
              <div style="font-size:11px;color:#a3a3a3;">Critical / High</div>
              <div style="font-size:22px;font-weight:700;color:#f87171;font-family:monospace;">${summary.criticalCount} / ${summary.highRiskCount}</div>
              <div style="font-size:11px;color:#a3a3a3;">${summary.suspiciousCount} suspicious</div>
            </td>
            <td width="25%" style="padding:8px;">
              <div style="font-size:11px;color:#a3a3a3;">Denied Returns</div>
              <div style="font-size:22px;font-weight:700;color:#ffffff;font-family:monospace;">${summary.deniedCount}</div>
              <div style="font-size:11px;color:#a3a3a3;">${summary.manualReviewCount} review</div>
            </td>
            <td width="25%" style="padding:8px 0 8px 8px;">
              <div style="font-size:11px;color:#a3a3a3;">Value at Risk</div>
              <div style="font-size:22px;font-weight:700;color:#ffffff;font-family:monospace;">${escapeHtml(formatMoney(summary.totalValueAtRisk))}</div>
              <div style="font-size:11px;color:#a3a3a3;">Top score ${summary.highestRiskScore.toFixed(1)}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>`);
  }

  if (inc.daily_flag_breakdown && summary.dailyTrend.length > 0) {
    const trendRows = summary.dailyTrend
      .map(
        (day) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #1f1f1f;font-family:monospace;font-size:12px;color:#ffffff;">${escapeHtml(day.date)}</td>
            <td align="right" style="padding:8px 0;border-bottom:1px solid #1f1f1f;font-family:monospace;font-size:12px;color:#f87171;font-weight:600;">${day.flagged} / ${day.total}</td>
            <td align="right" style="padding:8px 0;border-bottom:1px solid #1f1f1f;font-family:monospace;font-size:12px;color:#e5e5e5;">${day.critical}</td>
            <td align="right" style="padding:8px 0;border-bottom:1px solid #1f1f1f;font-family:monospace;font-size:12px;color:#e5e5e5;">${day.denied}</td>
            <td align="right" style="padding:8px 0;border-bottom:1px solid #1f1f1f;font-family:monospace;font-size:12px;color:#e5e5e5;">${escapeHtml(formatMoney(day.valueAtRisk))}</td>
          </tr>`
      )
      .join('');
    htmlParts.push(`
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #262626;">
        <h2 style="margin:0 0 12px;font-size:14px;color:#ffffff;font-weight:600;">Daily Flag Count by Date</h2>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <th align="left" style="padding:6px 0;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Return Date</th>
            <th align="right" style="padding:6px 0;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Flagged / Total</th>
            <th align="right" style="padding:6px 0;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Critical</th>
            <th align="right" style="padding:6px 0;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Denied</th>
            <th align="right" style="padding:6px 0;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Value at Risk</th>
          </tr>
          ${trendRows}
        </table>
      </td>
    </tr>`);
  }

  if (inc.highest_risk_returns) {
    const returnRows =
      summary.topRiskReturns.length === 0
        ? `<tr><td colspan="5" style="padding:12px 0;font-size:13px;color:#a3a3a3;">No returns matched the selected risk threshold.</td></tr>`
        : summary.topRiskReturns
            .map((row) => {
              const d = row.decision;
              const r = row.request;
              const topSigs = [...d.signals]
                .sort((a, b) => b.points - a.points)
                .slice(0, 2)
                .map((s) => SIGNAL_METADATA[s.name]?.label ?? s.name)
                .join(' · ');
              return `
          <tr>
            <td style="padding:10px 8px 10px 0;border-bottom:1px solid #1f1f1f;vertical-align:top;">
              <div style="font-family:monospace;font-size:12px;font-weight:600;color:#ffffff;">${escapeHtml(d.request_id)}</div>
              <div style="font-size:11px;color:#a3a3a3;">${escapeHtml(r.customer.email)}</div>
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #1f1f1f;vertical-align:top;font-size:12px;color:#d4d4d4;">
              <div>${escapeHtml(topSigs || 'No signals')}</div>
              <div style="font-size:11px;color:#a3a3a3;">${escapeHtml(d.reason_code.code)} · ${escapeHtml(d.reason_code.label)}</div>
            </td>
            <td align="right" style="padding:10px 8px;border-bottom:1px solid #1f1f1f;vertical-align:top;font-family:monospace;font-size:12px;font-weight:700;color:#f87171;">${d.risk_score.toFixed(1)}</td>
            <td align="right" style="padding:10px 8px;border-bottom:1px solid #1f1f1f;vertical-align:top;font-family:monospace;font-size:12px;color:#ffffff;">${escapeHtml(formatMoney(d.total_value))}</td>
            <td align="right" style="padding:10px 0 10px 8px;border-bottom:1px solid #1f1f1f;vertical-align:top;font-size:11px;font-weight:600;color:#ffffff;">${escapeHtml(formatActionLabel(d.action))}</td>
          </tr>`;
            })
            .join('');

    htmlParts.push(`
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #262626;">
        <h2 style="margin:0 0 12px;font-size:14px;color:#ffffff;font-weight:600;">Highest Risk Returns (Top ${template.topRiskLimit})</h2>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <th align="left" style="padding:6px 8px 6px 0;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Return / Customer</th>
            <th align="left" style="padding:6px 8px;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Primary Risk Drivers</th>
            <th align="right" style="padding:6px 8px;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Score</th>
            <th align="right" style="padding:6px 8px;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Value</th>
            <th align="right" style="padding:6px 0 6px 8px;border-bottom:1px solid #333333;font-size:11px;color:#a3a3a3;font-weight:600;">Action</th>
          </tr>
          ${returnRows}
        </table>
      </td>
    </tr>`);
  }

  if (inc.signal_drivers && summary.topSignals.length > 0) {
    const sigItems = summary.topSignals
      .map(
        (s) =>
          `<li style="margin:4px 0;font-size:12px;color:#d4d4d4;"><strong style="color:#ffffff;">${escapeHtml(s.label)}</strong> — ${s.count} flagged (${s.totalPoints} pts)</li>`
      )
      .join('');
    htmlParts.push(`
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #262626;">
        <h2 style="margin:0 0 10px;font-size:14px;color:#ffffff;font-weight:600;">Top Triggered Fraud Signals</h2>
        <ul style="margin:0;padding-left:18px;">${sigItems}</ul>
      </td>
    </tr>`);
  }

  if (inc.gift_card_alerts && summary.giftCardAlerts.length > 0) {
    const gcRows = summary.giftCardAlerts
      .map((row) => {
        const a = row.decision.gift_card_fraud_alert!;
        return `<div style="padding:10px 12px;margin-bottom:8px;background-color:#1a1111;border:1px solid #451a1a;border-radius:6px;">
          <div style="font-family:monospace;font-size:12px;font-weight:600;color:#f87171;">${escapeHtml(row.decision.request_id)} · ${escapeHtml(a.alert_code)} · Card ${escapeHtml(a.card_id ?? 'N/A')}</div>
          <div style="margin-top:4px;font-size:12px;color:#e5e5e5;">${escapeHtml(a.summary)}</div>
        </div>`;
      })
      .join('');
    htmlParts.push(`
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #262626;">
        <h2 style="margin:0 0 12px;font-size:14px;color:#ffffff;font-weight:600;">Gift Card &amp; POS Fraud Alerts (${summary.giftCardAlerts.length})</h2>
        ${gcRows}
      </td>
    </tr>`);
  }

  if (inc.team_routing_summary) {
    htmlParts.push(`
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #262626;">
        <h2 style="margin:0 0 8px;font-size:14px;color:#ffffff;font-weight:600;">Team Escalation Routing</h2>
        <div style="font-size:12px;color:#d4d4d4;line-height:1.6;">
          <div><strong style="color:#ffffff;">Fraud Operations:</strong> ${summary.teamRouting.fraudOperationsCount} alert(s) · ${escapeHtml(summary.teamRouting.foRecipients.join(', ') || 'Unconfigured')}</div>
          <div><strong style="color:#ffffff;">Customer Service:</strong> ${summary.teamRouting.customerServiceCount} alert(s) · ${escapeHtml(summary.teamRouting.csRecipients.join(', ') || 'Unconfigured')}</div>
        </div>
      </td>
    </tr>`);
  }

  htmlParts.push(`
    <tr>
      <td style="padding:18px 28px;font-size:12px;color:#737373;line-height:1.5;">
        ${escapeHtml(template.footerNote.trim() || 'Generated by Returns Fraud Agent.')}
      </td>
    </tr>
  </table>
</body>
</html>`);

  const htmlBody = htmlParts.join('');

  // 3. RFC 5322 .eml Multipart Export (Plain Text + HTML)
  const boundary = `----=_Part_RFA_${Date.now().toString(36)}`;
  const sanitizeHeader = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
  const emlLines = [
    `From: Returns Fraud Agent <noreply@returnsfraud.local>`,
    `To: ${sanitizeHeader(template.recipients.join(', ') || 'fraud-ops@company.com')}`,
    ...(template.cc.length > 0 ? [`Cc: ${sanitizeHeader(template.cc.join(', '))}`] : []),
    `Subject: ${sanitizeHeader(subject)}`,
    `Date: ${new Date(generatedAt).toUTCString()}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    plainText,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    htmlBody,
    ``,
    `--${boundary}--`,
  ];

  return {
    generatedAt,
    templateId: template.id ?? null,
    templateName: template.name,
    subject,
    recipients: [...template.recipients],
    cc: [...template.cc],
    summary,
    plainText,
    htmlBody,
    emlContent: emlLines.join('\r\n'),
  };
}

// Saved email templates and the send log live on the server (PostgreSQL), not in the browser.
let knownEmailTemplateIds = new Set<string>();
let knownDispatchIds = new Set<string>();

export async function loadCustomEmailTemplates(): Promise<EmailReportTemplate[]> {
  const records = await listWorkspace<unknown>('email_report_template');
  const templates = records
    .map((r) => r.data)
    .filter(
      (item): item is EmailReportTemplate =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as EmailReportTemplate).id === 'string' &&
        typeof (item as EmailReportTemplate).name === 'string' &&
        typeof (item as EmailReportTemplate).subjectTemplate === 'string'
    );
  knownEmailTemplateIds = new Set(templates.map((t) => t.id));
  return templates;
}

/** Make the server's saved templates match `templates`. */
export async function saveCustomEmailTemplates(templates: EmailReportTemplate[]): Promise<boolean> {
  const custom = templates.filter((t) => !t.builtIn);
  const saved = await putWorkspaceBulk(
    'email_report_template',
    custom.map((t) => ({ id: t.id, data: t }))
  );
  const keep = new Set(custom.map((t) => t.id));
  const removed = [...knownEmailTemplateIds].filter((id) => !keep.has(id));
  const deleted = removed.length === 0 ? true : await deleteWorkspaceMany('email_report_template', removed);
  if (saved.ok && deleted) knownEmailTemplateIds = keep;
  return saved.ok && deleted;
}

function dispatchEntryId(entry: ReportDispatchLogEntry, index: number): string {
  const raw = (entry as { id?: unknown }).id;
  return typeof raw === 'string' && raw ? raw : `dispatch_${index}`;
}

export async function loadReportDispatchHistory(): Promise<ReportDispatchLogEntry[]> {
  const records = await listWorkspace<ReportDispatchLogEntry>('email_dispatch_log');
  const entries = records.map((r) => r.data).filter((d) => d && typeof d === 'object');
  knownDispatchIds = new Set(records.map((r) => r.id));
  return entries
    .sort((a, b) => String(b.dispatchedAt).localeCompare(String(a.dispatchedAt)))
    .slice(0, 40);
}

export async function saveReportDispatchHistory(entries: ReportDispatchLogEntry[]): Promise<boolean> {
  const trimmed = entries.slice(0, 40);
  const items = trimmed.map((e, i) => ({ id: dispatchEntryId(e, i), data: e as object }));
  const saved = await putWorkspaceBulk('email_dispatch_log', items);
  const keep = new Set(items.map((i) => i.id));
  // Entries are never deleted from here: the server also writes to this log (scheduled sends) and trims it itself.
  void keep;
  return saved.ok;
}
