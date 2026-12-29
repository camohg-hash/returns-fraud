import { registerCollection, registerValue } from './db.ts';
import crypto from 'node:crypto';
import {
  DEFAULT_ABUSE_ALERT_ROUTING,
  SIGNAL_METADATA,
} from '../engine/models.ts';
import type {
  AbuseAlertRoutingConfig,
  AbuseAlertSeverity,
  AbuseAlertTeam,
  AbuseTeamRouteConfig,
  Decision,
  ReturnRequest,
  SignalName,
} from '../engine/models.ts';
import {
  assertPublicHostResolution,
  parseAndValidateEmails,
  validateWebhookUrl,
} from './denyAlerts.ts';

export type RoutedAlertStatus = 'routed' | 'acknowledged' | 'resolved';
export type WebhookDeliveryState = 'in_app_only' | 'delivered' | 'failed';

export interface RoutedAbuseAlertRecord {
  alert_id: string;
  team: AbuseAlertTeam;
  team_label: string;
  channel: string;
  recipients: string[];
  severity: AbuseAlertSeverity;
  request_id: string;
  customer_id: string;
  customer_email: string;
  action: Decision['action'];
  reason_code: string;
  risk_score: number;
  total_value: number;
  matched_signals: SignalName[];
  playbook_guidance: string;
  summary: string;
  routed_at: string;
  is_test: boolean;
  status: RoutedAlertStatus;
  webhook_delivery: WebhookDeliveryState;
  http_status: number | null;
  latency_ms: number | null;
  webhook_error: string | null;
}

const MAX_ROUTED_ALERTS = 100;
const OUTBOUND_TIMEOUT_MS = 4000;
const ALLOWED_SIGNALS = new Set<SignalName>(Object.keys(SIGNAL_METADATA) as SignalName[]);

let routingConfig: AbuseAlertRoutingConfig = cloneAbuseAlertRoutingConfig(
  DEFAULT_ABUSE_ALERT_ROUTING
);
const routedAlerts: RoutedAbuseAlertRecord[] = [];

export function cloneAbuseAlertRoutingConfig(
  cfg: AbuseAlertRoutingConfig
): AbuseAlertRoutingConfig {
  return {
    customerService: {
      ...cfg.customerService,
      recipients: [...cfg.customerService.recipients],
      signals: [...cfg.customerService.signals],
    },
    fraudOperations: {
      ...cfg.fraudOperations,
      recipients: [...cfg.fraudOperations.recipients],
      signals: [...cfg.fraudOperations.signals],
    },
  };
}

export function getAbuseAlertRoutingState(): {
  config: AbuseAlertRoutingConfig;
  alerts: RoutedAbuseAlertRecord[];
  counts: {
    total: number;
    customer_service: number;
    fraud_operations: number;
    unacknowledged: number;
  };
} {
  let csCount = 0;
  let foCount = 0;
  let unack = 0;
  for (const a of routedAlerts) {
    if (a.team === 'customer_service') csCount += 1;
    else foCount += 1;
    if (a.status === 'routed') unack += 1;
  }
  return {
    config: cloneAbuseAlertRoutingConfig(routingConfig),
    alerts: routedAlerts,
    counts: {
      total: routedAlerts.length,
      customer_service: csCount,
      fraud_operations: foCount,
      unacknowledged: unack,
    },
  };
}

function sanitizeTeamConfig(
  input: unknown,
  base: AbuseTeamRouteConfig,
  teamLabel: string
): { ok: true; config: AbuseTeamRouteConfig } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: true, config: { ...base, recipients: [...base.recipients], signals: [...base.signals] } };
  }
  const raw = input as Record<string, unknown>;
  const next: AbuseTeamRouteConfig = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    channel:
      typeof raw.channel === 'string' && raw.channel.trim()
        ? raw.channel.trim().slice(0, 80)
        : base.channel,
    recipients: [...base.recipients],
    webhookUrl: base.webhookUrl,
    minRiskScore: base.minRiskScore,
    signals: [...base.signals],
  };

  if (raw.recipients !== undefined) {
    const emailCheck = parseAndValidateEmails(raw.recipients);
    if (!emailCheck.ok) {
      return { ok: false, error: `${teamLabel}: ${emailCheck.error}` };
    }
    next.recipients = emailCheck.recipients;
  }

  if (raw.webhookUrl !== undefined) {
    const urlStr = typeof raw.webhookUrl === 'string' ? raw.webhookUrl.trim() : '';
    if (!urlStr) {
      next.webhookUrl = '';
    } else {
      const urlCheck = validateWebhookUrl(urlStr);
      if (!urlCheck.ok) {
        return { ok: false, error: `${teamLabel}: ${urlCheck.error}` };
      }
      next.webhookUrl = urlCheck.url;
    }
  }

  if (typeof raw.minRiskScore === 'number' && Number.isFinite(raw.minRiskScore)) {
    next.minRiskScore = Math.max(0, Math.min(100, Math.round(raw.minRiskScore)));
  }

  if (Array.isArray(raw.signals)) {
    const filtered = raw.signals.filter(
      (s): s is SignalName => typeof s === 'string' && ALLOWED_SIGNALS.has(s as SignalName)
    );
    next.signals = Array.from(new Set(filtered));
  }

  // SCORE-12: a team that is switched on needs somewhere to send alerts to.
  if (next.enabled && next.recipients.length === 0 && !next.webhookUrl) {
    return { ok: false, error: `${teamLabel}: add at least one email address or a webhook URL before switching this team on.` };
  }

  return { ok: true, config: next };
}

export function updateAbuseAlertRoutingConfig(
  input: unknown
): { ok: true; config: AbuseAlertRoutingConfig } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Abuse alert routing config must be a JSON object.' };
  }
  const raw = input as Record<string, unknown>;
  const csResult = sanitizeTeamConfig(
    raw.customerService,
    routingConfig.customerService,
    'Customer Service'
  );
  if (!csResult.ok) return csResult;

  const foResult = sanitizeTeamConfig(
    raw.fraudOperations,
    routingConfig.fraudOperations,
    'Fraud Operations'
  );
  if (!foResult.ok) return foResult;

  routingConfig = {
    customerService: csResult.config,
    fraudOperations: foResult.config,
  };
  return { ok: true, config: cloneAbuseAlertRoutingConfig(routingConfig) };
}

export function syncAbuseAlertRoutingFromPolicy(cfg: AbuseAlertRoutingConfig): void {
  const res = updateAbuseAlertRoutingConfig(cfg);
  if (res.ok) {
    routingConfig = res.config;
  }
}

export function updateRoutedAlertStatus(
  alertId: string,
  status: RoutedAlertStatus
): RoutedAbuseAlertRecord | null {
  const target = routedAlerts.find((a) => a.alert_id === alertId);
  if (!target) return null;
  target.status = status;
  return target;
}

export function clearRoutedAbuseAlerts(): void {
  routedAlerts.length = 0;
}

async function dispatchTeamWebhook(params: {
  webhookUrl: string;
  alert: RoutedAbuseAlertRecord;
  decision: Decision;
  request: ReturnRequest;
  signingSecret: string | null;
}): Promise<{
  state: WebhookDeliveryState;
  httpStatus: number | null;
  latencyMs: number;
  error: string | null;
}> {
  const start = performance.now();
  const payload = {
    event: 'abuse.alert.routed',
    alert_id: params.alert.alert_id,
    team: params.alert.team,
    team_label: params.alert.team_label,
    channel: params.alert.channel,
    recipients: params.alert.recipients,
    severity: params.alert.severity,
    routed_at: params.alert.routed_at,
    is_test: params.alert.is_test,
    playbook_guidance: params.alert.playbook_guidance,
    summary: params.alert.summary,
    decision: {
      request_id: params.decision.request_id,
      action: params.decision.action,
      reason_code: params.decision.reason_code,
      escalation_code: params.decision.escalation_code,
      risk_score: params.decision.risk_score,
      total_value: params.decision.total_value,
      recommended_refund_gate: params.decision.recommended_refund_gate,
      matched_signals: params.alert.matched_signals,
    },
    customer: {
      customer_id: params.request.customer.customer_id,
      email: params.request.customer.email,
    },
  };
  const rawBody = JSON.stringify(payload);

  try {
    const urlCheck = validateWebhookUrl(params.webhookUrl);
    if (!urlCheck.ok) {
      throw new Error(urlCheck.error);
    }
    await assertPublicHostResolution(urlCheck.url);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'ReturnsFraudAgent-AbuseRouter/1.0',
      'X-Fraud-Alert-Event': 'abuse.alert.routed',
      'X-Fraud-Alert-Team': params.alert.team,
      'X-Fraud-Alert-Recipients': params.alert.recipients.join(','),
    };
    if (params.signingSecret) {
      headers['X-Fraud-Alert-Signature'] =
        'sha256=' +
        crypto.createHmac('sha256', params.signingSecret).update(rawBody).digest('hex');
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
      const latencyMs = Number((performance.now() - start).toFixed(1));
      if (resp.ok) {
        return { state: 'delivered', httpStatus: resp.status, latencyMs, error: null };
      }
      return {
        state: 'failed',
        httpStatus: resp.status,
        latencyMs,
        error: `Endpoint responded with HTTP ${resp.status}`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const latencyMs = Number((performance.now() - start).toFixed(1));
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? `Timed out after ${OUTBOUND_TIMEOUT_MS} ms`
        : err instanceof Error
          ? err.message
          : 'Webhook dispatch failed.';
    return { state: 'failed', httpStatus: null, latencyMs, error: message };
  }
}

export async function routeAbuseAlerts(params: {
  decision: Decision;
  request: ReturnRequest;
  signingSecret: string | null;
  isTest?: boolean;
  filterTeam?: AbuseAlertTeam;
}): Promise<RoutedAbuseAlertRecord[]> {
  const routes = Array.isArray(params.decision.abuse_alert_routes)
    ? params.decision.abuse_alert_routes
    : [];
  const filteredRoutes = params.filterTeam
    ? routes.filter((r) => r.team === params.filterTeam)
    : routes;

  if (filteredRoutes.length === 0) return [];

  const created: RoutedAbuseAlertRecord[] = [];
  const routedAt = new Date().toISOString();

  for (const route of filteredRoutes) {
    const teamCfg =
      route.team === 'customer_service'
        ? routingConfig.customerService
        : routingConfig.fraudOperations;

    const record: RoutedAbuseAlertRecord = {
      alert_id: `abt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      team: route.team,
      team_label: route.team_label,
      channel: route.channel,
      recipients: [...route.recipients],
      severity: route.severity,
      request_id: params.decision.request_id,
      customer_id: params.request.customer.customer_id,
      customer_email: params.request.customer.email,
      action: params.decision.action,
      reason_code: params.decision.reason_code.code,
      risk_score: params.decision.risk_score,
      total_value: params.decision.total_value,
      matched_signals: [...route.matched_signals],
      playbook_guidance: route.playbook_guidance,
      summary: route.summary,
      routed_at: routedAt,
      is_test: Boolean(params.isTest),
      status: 'routed',
      webhook_delivery: teamCfg.webhookUrl ? 'failed' : 'in_app_only',
      http_status: null,
      latency_ms: null,
      webhook_error: null,
    };

    if (teamCfg.webhookUrl) {
      const outcome = await dispatchTeamWebhook({
        webhookUrl: teamCfg.webhookUrl,
        alert: record,
        decision: params.decision,
        request: params.request,
        signingSecret: params.signingSecret,
      });
      record.webhook_delivery = outcome.state;
      record.http_status = outcome.httpStatus;
      record.latency_ms = outcome.latencyMs;
      record.webhook_error = outcome.error;
    }

    routedAlerts.unshift(record);
    created.push(record);
  }

  if (routedAlerts.length > MAX_ROUTED_ALERTS) {
    routedAlerts.length = MAX_ROUTED_ALERTS;
  }

  return created;
}

// DATABASE PERSISTENCE (routed alerts and the routing settings). See db.ts.
export function registerAbuseAlertPersistence(): void {
  registerCollection<RoutedAbuseAlertRecord>({
    table: 'routed_alerts',
    id: (a) => a.alert_id,
    read: () => routedAlerts,
    hydrate: (rows) => {
      routedAlerts.length = 0;
      routedAlerts.push(...rows.slice(0, MAX_ROUTED_ALERTS));
    },
    loadLimit: MAX_ROUTED_ALERTS,
  });
  registerValue<AbuseAlertRoutingConfig>({
    key: 'abuse_alert_routing',
    read: () => routingConfig,
    hydrate: (v) => {
      routingConfig = cloneAbuseAlertRoutingConfig(v);
    },
  });
}

/** For erasing one customer's personal data: the stored alerts, changed in place by the caller. */
export function routedAlertRecordsForErase(): object[] {
  return routedAlerts as unknown as object[];
}
