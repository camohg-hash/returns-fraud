import { registerCollection } from './db.ts';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Decision, ReturnRequest } from '../engine/models.ts';
import { sanitizeSingleLineText } from '../engine/promptSecurity.ts';

export interface DenyEmailWebhook {
  id: string;
  name: string;
  webhook_url: string;
  recipients: string[];
  min_risk_score: number;
  include_payload_details: boolean;
  enabled: boolean;
  created_at: string;
  last_triggered_at: string | null;
  last_status: 'never' | 'delivered' | 'failed';
  delivery_count: number;
}

export interface DenyAlertDelivery {
  delivery_id: string;
  webhook_id: string;
  webhook_name: string;
  webhook_url: string;
  recipients: string[];
  request_id: string;
  risk_score: number;
  total_value: number;
  is_test: boolean;
  sent_at: string;
  status: 'delivered' | 'failed';
  http_status: number | null;
  latency_ms: number;
  error: string | null;
}

export interface DenyEmailAlertPayload {
  event: 'decision.deny';
  triggered_at: string;
  is_test: boolean;
  webhook_id: string;
  email: {
    to: string[];
    subject: string;
    text: string;
  };
  decision: {
    request_id: string;
    action: Decision['action'];
    reason_code: Decision['reason_code'];
    escalation_code: Decision['escalation_code'];
    risk_score: number;
    raw_score: number;
    total_value: number;
    domain_scores: Decision['domain_scores'];
    recommended_refund_gate: Decision['recommended_refund_gate'];
    signals: Decision['signals'];
    intake_notes: string[];
  };
  details?: {
    customer_id: string;
    customer_email: string;
    reason: string;
    items: ReturnRequest['items'];
  };
}

const MAX_ALERT_WEBHOOKS = 20;
const MAX_ALERT_DELIVERIES = 50;
const OUTBOUND_TIMEOUT_MS = 4000;
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

const denyWebhooks: DenyEmailWebhook[] = [];
const alertDeliveries: DenyAlertDelivery[] = [];

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local fc00::/7
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      return net.isIP(mapped) === 4 ? isPrivateOrReservedIpv4(mapped) : true;
    }
    return false;
  }
  return true;
}

export function validateWebhookUrl(rawUrl: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'Webhook URL is required.' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 500) {
    return { ok: false, error: 'Webhook URL must be 500 characters or fewer.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Webhook URL must be a valid URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Webhook URL must use HTTPS (https://).' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Webhook URL must not include embedded credentials.' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    return { ok: false, error: 'Webhook URL cannot target localhost or internal hostnames.' };
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    return { ok: false, error: 'Webhook URL cannot target private, loopback, or metadata IP addresses.' };
  }

  return { ok: true, url: parsed.toString() };
}

export async function assertPublicHostResolution(urlStr: string): Promise<void> {
  const parsed = new URL(urlStr);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Blocked outbound webhook to private or reserved IP.');
    }
    return;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Unable to resolve webhook hostname.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Blocked outbound webhook resolving to a private or reserved network address.');
    }
  }
}

export function parseAndValidateEmails(
  input: unknown
): { ok: true; recipients: string[] } | { ok: false; error: string } {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\s,;]+/)
      : [];

  const cleaned: string[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const email = item.trim().toLowerCase();
    if (!email) continue;
    if (email.length > 120 || !EMAIL_REGEX.test(email)) {
      return { ok: false, error: `Invalid alert email address: '${email.slice(0, 60)}'.` };
    }
    if (!seen.has(email)) {
      seen.add(email);
      cleaned.push(email);
    }
  }

  if (cleaned.length === 0) {
    return { ok: false, error: 'At least one valid alert email recipient is required.' };
  }
  if (cleaned.length > 10) {
    return { ok: false, error: 'A webhook can notify at most 10 email recipients.' };
  }

  return { ok: true, recipients: cleaned };
}

export function listDenyEmailWebhooks(): {
  webhooks: DenyEmailWebhook[];
  deliveries: DenyAlertDelivery[];
} {
  return {
    webhooks: denyWebhooks,
    deliveries: alertDeliveries,
  };
}

export function createDenyEmailWebhook(input: {
  name?: unknown;
  webhook_url?: unknown;
  recipients?: unknown;
  min_risk_score?: unknown;
  include_payload_details?: unknown;
  enabled?: unknown;
}): { ok: true; webhook: DenyEmailWebhook } | { ok: false; error: string } {
  if (denyWebhooks.length >= MAX_ALERT_WEBHOOKS) {
    return { ok: false, error: `Maximum of ${MAX_ALERT_WEBHOOKS} DENY email webhooks reached.` };
  }

  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  if (!name) {
    return { ok: false, error: 'Webhook label / name is required.' };
  }

  const urlCheck = validateWebhookUrl(input.webhook_url);
  if (!urlCheck.ok) return urlCheck;

  const emailCheck = parseAndValidateEmails(input.recipients);
  if (!emailCheck.ok) return emailCheck;

  const rawMin =
    typeof input.min_risk_score === 'number' && Number.isFinite(input.min_risk_score)
      ? Math.round(input.min_risk_score)
      : 65;
  const minRiskScore = Math.max(1, Math.min(100, rawMin));

  const webhook: DenyEmailWebhook = {
    id: `emw_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    name,
    webhook_url: urlCheck.url,
    recipients: emailCheck.recipients,
    min_risk_score: minRiskScore,
    include_payload_details:
      typeof input.include_payload_details === 'boolean' ? input.include_payload_details : true,
    enabled: typeof input.enabled === 'boolean' ? input.enabled : true,
    created_at: new Date().toISOString(),
    last_triggered_at: null,
    last_status: 'never',
    delivery_count: 0,
  };

  denyWebhooks.unshift(webhook);
  return { ok: true, webhook };
}

export function updateDenyEmailWebhook(
  id: string,
  patch: {
    name?: unknown;
    webhook_url?: unknown;
    recipients?: unknown;
    min_risk_score?: unknown;
    include_payload_details?: unknown;
    enabled?: unknown;
  }
): { ok: true; webhook: DenyEmailWebhook } | { ok: false; status: number; error: string } {
  const target = denyWebhooks.find((w) => w.id === id);
  if (!target) {
    return { ok: false, status: 404, error: `No DENY email webhook found with id '${id}'.` };
  }

  if (patch.name !== undefined) {
    const cleanName = typeof patch.name === 'string' ? patch.name.trim().slice(0, 80) : '';
    if (!cleanName) return { ok: false, status: 400, error: 'Webhook label / name cannot be empty.' };
    target.name = cleanName;
  }
  if (patch.webhook_url !== undefined) {
    const urlCheck = validateWebhookUrl(patch.webhook_url);
    if (!urlCheck.ok) return { ok: false, status: 400, error: urlCheck.error };
    target.webhook_url = urlCheck.url;
  }
  if (patch.recipients !== undefined) {
    const emailCheck = parseAndValidateEmails(patch.recipients);
    if (!emailCheck.ok) return { ok: false, status: 400, error: emailCheck.error };
    target.recipients = emailCheck.recipients;
  }
  if (patch.min_risk_score !== undefined) {
    const num = Number(patch.min_risk_score);
    if (!Number.isFinite(num)) {
      return { ok: false, status: 400, error: 'min_risk_score must be a number between 1 and 100.' };
    }
    target.min_risk_score = Math.max(1, Math.min(100, Math.round(num)));
  }
  if (typeof patch.include_payload_details === 'boolean') {
    target.include_payload_details = patch.include_payload_details;
  }
  if (typeof patch.enabled === 'boolean') {
    target.enabled = patch.enabled;
  }

  return { ok: true, webhook: target };
}

export function deleteDenyEmailWebhook(id: string): boolean {
  const idx = denyWebhooks.findIndex((w) => w.id === id);
  if (idx < 0) return false;
  denyWebhooks.splice(idx, 1);
  return true;
}

export function clearAlertDeliveries(): void {
  alertDeliveries.length = 0;
}

export function findDenyEmailWebhook(id: string): DenyEmailWebhook | undefined {
  return denyWebhooks.find((w) => w.id === id);
}

export function buildDenyAlertPayload(params: {
  webhook: DenyEmailWebhook;
  decision: Decision;
  request: ReturnRequest;
  isTest: boolean;
}): DenyEmailAlertPayload {
  const { webhook, decision, request, isTest } = params;
  const triggeredAt = new Date().toISOString();
  const formattedValue = `$${decision.total_value.toFixed(2)}`;
  const topSignals = decision.signals.map((s) => `${s.name} (+${s.points})`).join(', ') || 'none';
  const subjectPrefix = isTest ? '[TEST] [DENY Alert]' : '[DENY Alert]';
  const safeRequestId = sanitizeSingleLineText(decision.request_id, 120);
  const safeCustomerEmail = sanitizeSingleLineText(request.customer.email, 160);
  const safeCustomerId = sanitizeSingleLineText(request.customer.customer_id, 120);
  const safeReason = sanitizeSingleLineText(request.reason, 160);
  const subject = `${subjectPrefix} ${safeRequestId} · Risk ${decision.risk_score.toFixed(1)}/100 · ${formattedValue}`;

  const textLines = [
    `Returns Fraud Agent triggered a DENY decision for ${safeRequestId}.`,
    `Reason Code: ${decision.reason_code.code} — ${decision.reason_code.label}`,
    ...(decision.escalation_code
      ? [`Escalation Code: ${decision.escalation_code.code} — ${decision.escalation_code.label}`]
      : []),
    `Risk Score: ${decision.risk_score.toFixed(1)} / 100 (Raw: ${decision.raw_score})`,
    `Return Value: ${formattedValue}`,
    `Refund Payout Gate: ${decision.recommended_refund_gate}`,
    `Domain Points: Core ${decision.domain_scores.core} | Return Abuse ${decision.domain_scores.return_abuse} | Refund Fraud ${decision.domain_scores.refund_fraud}`,
    `Triggered Signals: ${topSignals}`,
  ];
  if (webhook.include_payload_details) {
    textLines.push(`Customer: ${safeCustomerEmail} (${safeCustomerId})`);
    textLines.push(`Reason: ${safeReason}`);
  }

  const payload: DenyEmailAlertPayload = {
    event: 'decision.deny',
    triggered_at: triggeredAt,
    is_test: isTest,
    webhook_id: webhook.id,
    email: {
      to: webhook.recipients,
      subject,
      text: textLines.join('\n'),
    },
    decision: {
      request_id: decision.request_id,
      action: decision.action,
      reason_code: decision.reason_code,
      escalation_code: decision.escalation_code,
      risk_score: decision.risk_score,
      raw_score: decision.raw_score,
      total_value: decision.total_value,
      domain_scores: decision.domain_scores,
      recommended_refund_gate: decision.recommended_refund_gate,
      signals: decision.signals,
      intake_notes: decision.intake_notes,
    },
  };

  if (webhook.include_payload_details) {
    payload.details = {
      customer_id: request.customer.customer_id,
      customer_email: request.customer.email,
      reason: request.reason,
      items: request.items,
    };
  }

  return payload;
}

export async function dispatchDenyEmailWebhook(params: {
  webhook: DenyEmailWebhook;
  decision: Decision;
  request: ReturnRequest;
  isTest: boolean;
  signingSecret: string | null;
}): Promise<DenyAlertDelivery> {
  const { webhook, decision, request, isTest, signingSecret } = params;
  const start = performance.now();
  const payload = buildDenyAlertPayload({ webhook, decision, request, isTest });
  const rawBody = JSON.stringify(payload);
  const sentAt = new Date().toISOString();

  let status: 'delivered' | 'failed' = 'failed';
  let httpStatus: number | null = null;
  let error: string | null = null;

  try {
    // Re-validate URL & DNS resolution right before dispatch to prevent SSRF / DNS rebinding
    const urlCheck = validateWebhookUrl(webhook.webhook_url);
    if (!urlCheck.ok) {
      throw new Error(urlCheck.error);
    }
    await assertPublicHostResolution(urlCheck.url);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'ReturnsFraudAgent-DenyAlert/1.0',
      'X-Fraud-Alert-Event': 'decision.deny',
      'X-Fraud-Alert-Recipients': webhook.recipients.join(','),
    };
    if (signingSecret) {
      headers['X-Fraud-Alert-Signature'] =
        'sha256=' + crypto.createHmac('sha256', signingSecret).update(rawBody).digest('hex');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OUTBOUND_TIMEOUT_MS);
    try {
      const resp = await fetch(urlCheck.url, {
        method: 'POST',
        headers,
        body: rawBody,
        redirect: 'error',
        signal: controller.signal,
      });
      httpStatus = resp.status;
      if (resp.ok) {
        status = 'delivered';
      } else {
        error = `Endpoint responded with HTTP ${resp.status}`;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      error = `Timed out after ${OUTBOUND_TIMEOUT_MS} ms`;
    } else {
      error = err instanceof Error ? err.message : 'Outbound webhook delivery failed.';
    }
  }

  const latencyMs = Number((performance.now() - start).toFixed(1));
  webhook.last_triggered_at = sentAt;
  webhook.last_status = status;
  webhook.delivery_count += 1;

  const record: DenyAlertDelivery = {
    delivery_id: `alr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    webhook_id: webhook.id,
    webhook_name: webhook.name,
    webhook_url: webhook.webhook_url,
    recipients: [...webhook.recipients],
    request_id: decision.request_id,
    risk_score: decision.risk_score,
    total_value: decision.total_value,
    is_test: isTest,
    sent_at: sentAt,
    status,
    http_status: httpStatus,
    latency_ms: latencyMs,
    error,
  };

  alertDeliveries.unshift(record);
  if (alertDeliveries.length > MAX_ALERT_DELIVERIES) {
    alertDeliveries.length = MAX_ALERT_DELIVERIES;
  }
  return record;
}

export function triggerDenyEmailWebhooks(params: {
  decision: Decision;
  request: ReturnRequest;
  signingSecret: string | null;
}): void {
  if (params.decision.action !== 'deny') return;
  const matching = denyWebhooks.filter(
    (w) => w.enabled && params.decision.risk_score >= w.min_risk_score
  );
  if (matching.length === 0) return;

  for (const webhook of matching) {
    void dispatchDenyEmailWebhook({
      webhook,
      decision: params.decision,
      request: params.request,
      isTest: false,
      signingSecret: params.signingSecret,
    });
  }
}

// DATABASE PERSISTENCE (alert webhooks and their delivery log). See db.ts.
export function registerDenyAlertPersistence(): void {
  registerCollection<DenyEmailWebhook>({
    table: 'deny_webhooks',
    id: (w) => w.id,
    read: () => denyWebhooks,
    hydrate: (rows) => {
      denyWebhooks.length = 0;
      denyWebhooks.push(...rows);
    },
  });
  registerCollection<DenyAlertDelivery>({
    table: 'alert_deliveries',
    id: (d) => d.delivery_id,
    immutable: true,
    read: () => alertDeliveries,
    hydrate: (rows) => {
      alertDeliveries.length = 0;
      alertDeliveries.push(...rows.slice(0, MAX_ALERT_DELIVERIES));
    },
    loadLimit: MAX_ALERT_DELIVERIES,
  });
}

/** For erasing one customer's personal data: the stored deliveries, changed in place by the caller. */
export function alertDeliveryRecordsForErase(): object[] {
  return alertDeliveries as unknown as object[];
}
