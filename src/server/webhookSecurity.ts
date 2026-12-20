import crypto from 'node:crypto';
import { registerCollection } from './db.ts';

/**
 * Signed webhooks (HOOK-01).
 * The sender adds three headers:
 *   X-Webhook-Timestamp  seconds since 1970 when it was sent
 *   X-Webhook-Id         a unique id for this message
 *   X-Webhook-Signature  sha256=HMAC-SHA256(secret, "<timestamp>.<id>.<raw body>")
 * A message older than the allowed age is refused, and an id that was already seen is refused,
 * so a captured message cannot be sent again.
 */
export const WEBHOOK_MAX_AGE_SECONDS = Math.max(30, Number(process.env.WEBHOOK_MAX_AGE_SECONDS) || 300);
const MAX_SEEN = 50_000;

interface SeenWebhook {
  id: string;
  seenAt: number; // ms
}
const seen = new Map<string, SeenWebhook>();

function pruneSeen(now: number): void {
  const keepMs = (WEBHOOK_MAX_AGE_SECONDS * 2 + 60) * 1000;
  for (const [key, v] of seen) {
    if (now - v.seenAt > keepMs) seen.delete(key);
  }
  while (seen.size > MAX_SEEN) {
    const oldest = seen.keys().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}

export function signWebhook(
  secret: string,
  rawBody: string | Buffer,
  now: number = Date.now()
): { headers: Record<string, string> } {
  const timestamp = String(Math.floor(now / 1000));
  const id = crypto.randomUUID();
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody) : rawBody;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.${id}.`), body]))
    .digest('hex');
  return {
    headers: {
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Id': id,
      'X-Webhook-Signature': `sha256=${signature}`,
    },
  };
}

export type WebhookCheck =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

export function verifyWebhook(
  secret: string,
  rawBody: Buffer,
  headers: { signature?: string; timestamp?: string; id?: string },
  now: number = Date.now()
): WebhookCheck {
  const bad = (code: string, message: string, status = 401): WebhookCheck => ({ ok: false, status, code, message });
  if (!headers.signature || !headers.timestamp || !headers.id) {
    return bad(
      'INVALID_WEBHOOK_SIGNATURE',
      'X-Webhook-Signature, X-Webhook-Timestamp and X-Webhook-Id headers are all required.'
    );
  }
  if (!/^\d{9,12}$/.test(headers.timestamp) || headers.id.length < 8 || headers.id.length > 128) {
    return bad('INVALID_WEBHOOK_SIGNATURE', 'Webhook timestamp or id is malformed.');
  }
  const ageSeconds = Math.abs(now / 1000 - Number(headers.timestamp));
  if (ageSeconds > WEBHOOK_MAX_AGE_SECONDS) {
    return bad(
      'WEBHOOK_TIMESTAMP_EXPIRED',
      `Webhook is older than ${WEBHOOK_MAX_AGE_SECONDS} seconds (or its clock is wrong). Send a fresh message.`
    );
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${headers.timestamp}.${headers.id}.`), rawBody]))
    .digest('hex');
  const given = headers.signature.replace(/^sha256=/i, '').trim();
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return bad('INVALID_WEBHOOK_SIGNATURE', 'Invalid X-Webhook-Signature header.');
  }
  // Only a correctly signed message is remembered, so nobody without the secret can use up ids.
  pruneSeen(now);
  if (seen.has(headers.id)) {
    return bad('WEBHOOK_REPLAY', 'This webhook id was already received. Replayed messages are refused.', 409);
  }
  seen.set(headers.id, { id: headers.id, seenAt: now });
  return { ok: true };
}

export function resetWebhookReplayStoreForTests(): void {
  seen.clear();
}

// DATABASE PERSISTENCE (message ids already received), so a restart does not forget them.
export function registerWebhookReplayPersistence(): void {
  registerCollection<SeenWebhook>({
    table: 'webhook_seen',
    id: (v) => v.id,
    extraColumns: ['seen_at'],
    extra: (v) => [new Date(v.seenAt).toISOString()],
    immutable: true,
    read: () => Array.from(seen.values()),
    hydrate: (rows) => {
      seen.clear();
      for (const r of rows) seen.set(r.id, r);
      pruneSeen(Date.now());
    },
    loadLimit: MAX_SEEN,
  });
}
