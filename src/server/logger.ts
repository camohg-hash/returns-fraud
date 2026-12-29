/**
 * CODE-02: structured logging, simple metrics and alerts.
 * One JSON line per event on stdout/stderr, so any log tool (Datadog, CloudWatch, Loki ...) can read it.
 * Secrets, passwords, tokens and keys are never written.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /pass(word)?|secret|token|authorization|api[_-]?key|cookie|otp|recovery|credential|private/i;

function minLevel(): number {
  const v = (process.env.LOG_LEVEL ?? 'info').toLowerCase() as Level;
  return ORDER[v] ?? ORDER.info;
}

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack?.split('\n').slice(0, 6).join('\n') };
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (typeof value !== 'object') return value;
  if (depth > 3) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

function write(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  if (ORDER[level] < minLevel()) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...(redact(fields) as object) });
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
}

export const log = {
  debug: (event: string, fields?: Record<string, unknown>) => write('debug', event, fields),
  info: (event: string, fields?: Record<string, unknown>) => write('info', event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => write('warn', event, fields),
  error: (event: string, fields?: Record<string, unknown>) => write('error', event, fields),
};

// ---- Metrics (kept in memory; read through GET /api/admin/metrics) --------------------------------------------
const startedAt = Date.now();
const counters = new Map<string, number>();
const latencies: number[] = [];
const recent5xx: number[] = [];
const recentFailedSignIns: number[] = [];

export function incrementMetric(name: string, by = 1): void {
  counters.set(name, (counters.get(name) ?? 0) + by);
}

export function recordRequestMetric(status: number, ms: number): void {
  incrementMetric('http_requests_total');
  incrementMetric(`http_responses_${Math.floor(status / 100)}xx`);
  latencies.push(ms);
  if (latencies.length > 2000) latencies.shift();
  if (status >= 500) {
    recent5xx.push(Date.now());
    maybeAlert('error_rate', recent5xx, Number(process.env.ALERT_5XX_PER_5MIN ?? 10), `${recent5xx.length} server errors in the last 5 minutes`);
  }
}

export function recordFailedSignIn(userId: string): void {
  incrementMetric('sign_in_failures_total');
  recentFailedSignIns.push(Date.now());
  maybeAlert('failed_sign_ins', recentFailedSignIns, Number(process.env.ALERT_FAILED_SIGNINS_PER_5MIN ?? 20), `${recentFailedSignIns.length} failed sign-ins in the last 5 minutes (latest for "${userId.slice(0, 40)}")`);
}

export function getMetrics(): Record<string, unknown> {
  const sorted = [...latencies].sort((a, b) => a - b);
  const pct = (p: number) => (sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(1)) : 0);
  return {
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
    counters: Object.fromEntries(counters),
    latency_ms: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), samples: sorted.length },
    memory_mb: Math.round(process.memoryUsage().rss / 1048576),
    alerts_configured: Boolean(process.env.ALERT_WEBHOOK_URL),
  };
}

// ---- Alerts: a log line, plus a webhook message (Slack-style JSON) when ALERT_WEBHOOK_URL is set -------------
const lastAlertAt = new Map<string, number>();
const WINDOW_MS = 5 * 60_000;
let alertSender: ((subject: string, text: string) => void) | null = null;

/** server.ts can register an extra sender (for example email to the administrator). */
export function setAlertSender(fn: (subject: string, text: string) => void): void {
  alertSender = fn;
}

function maybeAlert(kind: string, stamps: number[], threshold: number, message: string): void {
  const now = Date.now();
  while (stamps.length && now - stamps[0] > WINDOW_MS) stamps.shift();
  if (stamps.length < threshold) return;
  if (now - (lastAlertAt.get(kind) ?? 0) < WINDOW_MS) return; // at most one alert per kind per 5 minutes
  lastAlertAt.set(kind, now);
  sendAlert(kind, message);
}

let alertUrlResolver: (() => string) | null = null;

/** server.ts gives the alert webhook set in the app (Admin Panel > Connections); else ALERT_WEBHOOK_URL. */
export function setAlertWebhookResolver(fn: () => string): void {
  alertUrlResolver = fn;
}

let alertUrlGuard: ((url: string) => Promise<void>) | null = null;

/** server.ts gives the check that refuses private or internal addresses (throws when the address is not allowed). */
export function setAlertWebhookGuard(fn: (url: string) => Promise<void>): void {
  alertUrlGuard = fn;
}

export function sendAlert(kind: string, message: string): void {
  incrementMetric('alerts_total');
  log.error('alert', { kind, message });
  const url = alertUrlResolver?.() || process.env.ALERT_WEBHOOK_URL;
  if (url && /^https:\/\//.test(url)) {
    // Same protection as the other webhooks: the address must be public (checked again right before
    // sending, against DNS tricks), redirects are not followed, and a slow server cannot hold the call.
    const send = async () => {
      const guard = alertUrlGuard;
      if (guard) await guard(url);
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `[Returns Fraud Agent] ${kind}: ${message}` }),
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
    };
    void send().catch((err) => log.warn('alert_webhook_failed', { error: err instanceof Error ? err.message : String(err) }));
  }
  try {
    alertSender?.(`Alert: ${kind}`, message);
  } catch {
    /* alerting must never break the app */
  }
}
