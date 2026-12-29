import { randomUUID } from 'node:crypto';
import { sendEmail, isMailConfigured } from './mailer.ts';
import { shopTeamEmails } from './rbacAuth.ts';
import {
  generateEmailReport,
  isValidEmail,
  type EmailReportTemplate,
  type EvaluatedReturnRow,
  type ReportDispatchLogEntry,
} from '../engine/emailReportGenerator.ts';
import type { RuleConfig } from '../engine/models.ts';

/**
 * Sends the scheduled email reports (REPORT-01). The server checks every minute:
 * a saved template with its schedule switched on is sent once a day at its send time (UTC).
 * Every attempt (sent or failed) is written to the send log, which is saved in PostgreSQL.
 */
export type ShopTemplate = EmailReportTemplate & { shopId: string | null };
export type ShopLogEntry = ReportDispatchLogEntry & { shopId: string | null };

export interface SchedulerDeps {
  listTemplates: () => ShopTemplate[];
  listLog: () => ShopLogEntry[];
  addLog: (entry: ReportDispatchLogEntry, shopId: string | null) => void;
  /** shopId null = all shops (the administrator's reports). */
  loadRows: (sinceIso: string, shopId: string | null) => Promise<EvaluatedReturnRow[]>;
  getConfig: () => RuleConfig;
}

const MAX_ATTEMPTS_PER_DAY = 3;
const RETRY_AFTER_MS = 10 * 60_000;

function isDue(t: EmailReportTemplate, now: Date): boolean {
  const s = t.schedule;
  if (!s?.enabled || s.cadence === 'manual') return false;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.sendTimeUtc ?? '');
  if (!m) return false;
  const dow = now.getUTCDay(); // 0 = Sunday
  if (s.cadence === 'weekdays' && (dow === 0 || dow === 6)) return false;
  if (s.cadence === 'weekly' && dow !== 1) return false; // weekly reports go out on Monday
  return now.getUTCHours() * 60 + now.getUTCMinutes() >= Number(m[1]) * 60 + Number(m[2]);
}

/** Builds the report from the saved decisions and emails it. Always writes a log entry. */
export async function sendReportNow(
  deps: SchedulerDeps,
  template: ShopTemplate,
  mode: 'manual' | 'scheduled',
  slot?: string,
  attempt = 1
): Promise<ReportDispatchLogEntry> {
  const now = new Date();
  const weekly = template.schedule?.cadence === 'weekly';
  const today = now.toISOString().slice(0, 10);
  const since = new Date(now.getTime() - (weekly ? 7 : 1) * 86_400_000).toISOString();
  const base: Omit<ReportDispatchLogEntry, 'status' | 'error'> = {
    id: `run_${randomUUID()}`,
    dispatchedAt: now.toISOString(),
    templateId: template.id,
    templateName: template.name,
    subject: template.subjectTemplate,
    recipients: template.recipients ?? [],
    dailyFlagCount: 0,
    highestRiskCount: 0,
    mode,
    deliveryAction: 'emailed',
    slot,
    attempt,
  };
  let entry: ReportDispatchLogEntry;
  try {
    let recipients = (template.recipients ?? []).filter(isValidEmail);
    let cc = (template.cc ?? []).filter(isValidEmail);
    // A shop's report holds that shop's data, so it goes only to people of that shop (or the administrators).
    if (template.shopId) {
      const team = shopTeamEmails(template.shopId);
      const before = recipients.length + cc.length;
      recipients = recipients.filter((e) => team.has(e.trim().toLowerCase()));
      cc = cc.filter((e) => team.has(e.trim().toLowerCase()));
      if (recipients.length === 0) {
        throw new Error(
          before > 0
            ? "A shop's report can only be sent to that shop's team members. Add their account emails as recipients."
            : 'The template has no valid recipient email address.'
        );
      }
    }
    if (recipients.length === 0) throw new Error('The template has no valid recipient email address.');
    if (!isMailConfigured()) throw new Error('The email service is not set up (GMAIL_USER and GMAIL_APP_PASSWORD are missing).');
    const rows = await deps.loadRows(since, template.shopId);
    const report = generateEmailReport(rows, deps.getConfig(), template, weekly ? 'all' : today);
    const ok = await sendEmail({
      to: recipients.join(', '),
      cc: cc.join(', ') || undefined,
      subject: report.subject,
      text: report.plainText,
      html: report.htmlBody,
    });
    entry = {
      ...base,
      subject: report.subject,
      recipients,
      dailyFlagCount: report.summary.dailyFlagCount,
      highestRiskCount: report.summary.topRiskReturns.length,
      status: ok ? 'sent' : 'failed',
      ...(ok ? {} : { error: 'The email service did not accept the message.' }),
    };
  } catch (err) {
    entry = { ...base, status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
  }
  deps.addLog(entry, template.shopId);
  return entry;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export async function runSchedulerTick(deps: SchedulerDeps, now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  let sent = 0;
  try {
    const slot = now.toISOString().slice(0, 10);
    const log = deps.listLog();
    for (const t of deps.listTemplates()) {
      if (!isDue(t, now)) continue;
      const mine = log.filter((l) => l.templateId === t.id && l.shopId === t.shopId && l.slot === slot && l.mode === 'scheduled');
      if (mine.some((l) => l.status === 'sent')) continue;
      if (mine.length >= MAX_ATTEMPTS_PER_DAY) continue;
      const last = mine.map((l) => Date.parse(l.dispatchedAt)).sort((a, b) => b - a)[0];
      if (last && now.getTime() - last < RETRY_AFTER_MS) continue;
      await sendReportNow(deps, t, 'scheduled', slot, mine.length + 1);
      sent++;
    }
  } finally {
    running = false;
  }
  return sent;
}

export function startReportScheduler(deps: SchedulerDeps): void {
  if (timer) return;
  timer = setInterval(() => {
    void runSchedulerTick(deps).catch((e) => console.error('[reports] scheduler error:', e instanceof Error ? e.message : e));
  }, 60_000);
  timer.unref?.();
}

export function stopReportScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
