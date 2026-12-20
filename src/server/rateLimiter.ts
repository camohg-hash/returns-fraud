import { registerValue } from './db.ts';

export type RateLimitScope = 'ip_and_source' | 'rms_source' | 'ip';

export interface RateLimitConfig {
  enabled: boolean;
  requests_per_window: number;
  window_seconds: number;
  burst_capacity: number;
  key_scope: RateLimitScope;
  exempt_health: boolean;
}

export const DEFAULT_RATE_LIMIT_CONFIG: RateLimitConfig = {
  enabled: true,
  requests_per_window: 120,
  window_seconds: 60,
  burst_capacity: 150,
  key_scope: 'ip_and_source',
  exempt_health: true,
};

const MIN_REQUESTS_PER_WINDOW = 5;
const MAX_REQUESTS_PER_WINDOW = 10_000;
const MIN_WINDOW_SECONDS = 10;
const MAX_WINDOW_SECONDS = 3_600;
const MAX_BURST_HARD_CAP = 20_000;
const MAX_TRACKED_BUCKETS = 1_000;
const VALID_SCOPES = new Set<RateLimitScope>(['ip_and_source', 'rms_source', 'ip']);

interface InternalTokenBucket {
  key: string;
  rms_source: string;
  masked_ip: string;
  tokens: number;
  last_refill_ms: number;
  window_started_ms: number;
  requests_in_window: number;
  total_requests: number;
  throttled_requests: number;
  last_seen_ms: number;
}

export interface RateLimitBucketSnapshot {
  bucket_key: string;
  rms_source: string;
  masked_ip: string;
  remaining_tokens: number;
  burst_capacity: number;
  used_in_window: number;
  total_requests: number;
  throttled_requests: number;
  utilization_pct: number;
  refill_rate_per_sec: number;
  seconds_until_full: number;
  reset_at: string;
  last_seen_at: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  exempt: boolean;
  limit: number;
  remaining: number;
  resetUnix: number;
  retryAfterSeconds: number;
  policyHeader: string;
  config: RateLimitConfig;
}

let activeRateLimitConfig: RateLimitConfig = { ...DEFAULT_RATE_LIMIT_CONFIG };
const buckets = new Map<string, InternalTokenBucket>();

function sanitizeRmsSource(raw: string | undefined): string {
  if (!raw) return 'default-rms';
  const trimmed = raw.trim().slice(0, 48);
  return /^[a-zA-Z0-9._-]+$/.test(trimmed) ? trimmed : 'default-rms';
}

function maskClientIp(ip: string): string {
  const clean = ip.replace(/^::ffff:/, '').trim();
  if (!clean) return 'unknown';
  if (clean === '::1' || clean === '127.0.0.1') return '127.0.0.1';
  const v4 = clean.split('.');
  if (v4.length === 4) {
    return `${v4[0]}.${v4[1]}.x.x`;
  }
  const v6 = clean.split(':');
  if (v6.length >= 2) {
    return `${v6[0]}:${v6[1]}::x`;
  }
  return 'masked';
}

// API-03: the X-RMS-Source header is written by the caller, so it must never decide which bucket is used.
// Every scope is counted per real connection address; the source name is only a label.
function resolveBucketKey(clientIp: string, _rmsSource: string): string {
  return `ip:${clientIp}`;
}

// API-03: a second limit per API key, so one key cannot use everyone's allowance from many addresses.
const keyWindows = new Map<string, { startedMs: number; count: number }>();
export function consumeKeyBudget(keyId: string, limitPerMinute: number): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  let w = keyWindows.get(keyId);
  if (!w || now - w.startedMs >= 60_000) {
    w = { startedMs: now, count: 0 };
    keyWindows.set(keyId, w);
    if (keyWindows.size > 5000) {
      for (const [k, v] of keyWindows) if (now - v.startedMs >= 60_000) keyWindows.delete(k);
    }
  }
  w.count += 1;
  return { allowed: w.count <= limitPerMinute, retryAfterSeconds: Math.max(1, Math.ceil((w.startedMs + 60_000 - now) / 1000)) };
}

function refillBucket(bucket: InternalTokenBucket, now: number): void {
  const windowMs = activeRateLimitConfig.window_seconds * 1000;
  const refillPerMs = activeRateLimitConfig.requests_per_window / windowMs;
  const elapsedMs = Math.max(0, now - bucket.last_refill_ms);

  if (elapsedMs > 0) {
    bucket.tokens = Math.min(
      activeRateLimitConfig.burst_capacity,
      bucket.tokens + elapsedMs * refillPerMs
    );
    bucket.last_refill_ms = now;
  }

  if (now - bucket.window_started_ms >= windowMs) {
    bucket.window_started_ms = now;
    bucket.requests_in_window = 0;
  }
}

function getOrCreateBucket(clientIp: string, rmsSource: string, now: number): InternalTokenBucket {
  const key = resolveBucketKey(clientIp, rmsSource);
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = {
      key,
      rms_source: rmsSource,
      masked_ip: maskClientIp(clientIp),
      tokens: activeRateLimitConfig.burst_capacity,
      last_refill_ms: now,
      window_started_ms: now,
      requests_in_window: 0,
      total_requests: 0,
      throttled_requests: 0,
      last_seen_ms: now,
    };
    buckets.set(key, bucket);
    pruneStaleBuckets(now);
  } else {
    refillBucket(bucket, now);
  }
  return bucket;
}

function pruneStaleBuckets(now: number): void {
  if (buckets.size <= MAX_TRACKED_BUCKETS) return;
  const staleCutoff = now - Math.max(activeRateLimitConfig.window_seconds * 2000, 120_000);
  for (const [k, b] of buckets.entries()) {
    if (b.last_seen_ms < staleCutoff) {
      buckets.delete(k);
    }
  }
  // If still above cap, evict oldest entries
  if (buckets.size > MAX_TRACKED_BUCKETS) {
    const sorted = Array.from(buckets.values()).sort((a, b) => a.last_seen_ms - b.last_seen_ms);
    const excess = buckets.size - MAX_TRACKED_BUCKETS;
    for (let i = 0; i < excess; i++) {
      buckets.delete(sorted[i].key);
    }
  }
}

function toBucketSnapshot(bucket: InternalTokenBucket, now: number): RateLimitBucketSnapshot {
  refillBucket(bucket, now);
  const refillPerSec =
    activeRateLimitConfig.requests_per_window / activeRateLimitConfig.window_seconds;
  const remaining = Math.max(0, Math.floor(bucket.tokens));
  const deficit = Math.max(0, activeRateLimitConfig.burst_capacity - bucket.tokens);
  const secondsUntilFull = refillPerSec > 0 ? Math.ceil(deficit / refillPerSec) : 0;
  const utilization =
    activeRateLimitConfig.burst_capacity > 0
      ? Math.min(
          100,
          Math.round(
            ((activeRateLimitConfig.burst_capacity - remaining) /
              activeRateLimitConfig.burst_capacity) *
              100
          )
        )
      : 0;

  return {
    bucket_key:
      activeRateLimitConfig.key_scope === 'rms_source'
        ? bucket.rms_source
        : activeRateLimitConfig.key_scope === 'ip'
          ? bucket.masked_ip
          : `${bucket.rms_source} (${bucket.masked_ip})`,
    rms_source: bucket.rms_source,
    masked_ip: bucket.masked_ip,
    remaining_tokens: remaining,
    burst_capacity: activeRateLimitConfig.burst_capacity,
    used_in_window: bucket.requests_in_window,
    total_requests: bucket.total_requests,
    throttled_requests: bucket.throttled_requests,
    utilization_pct: utilization,
    refill_rate_per_sec: Number(refillPerSec.toFixed(2)),
    seconds_until_full: secondsUntilFull,
    reset_at: new Date(now + secondsUntilFull * 1000).toISOString(),
    last_seen_at: new Date(bucket.last_seen_ms).toISOString(),
  };
}

export function getActiveRateLimitConfig(): RateLimitConfig {
  return { ...activeRateLimitConfig };
}

export function consumeRateLimitToken(params: {
  clientIp: string;
  rawRmsSource?: string;
  path: string;
}): RateLimitDecision {
  const now = Date.now();
  const rmsSource = sanitizeRmsSource(params.rawRmsSource);
  const policyHeader = `${activeRateLimitConfig.requests_per_window};w=${activeRateLimitConfig.window_seconds};burst=${activeRateLimitConfig.burst_capacity}`;

  const isManagementPath =
    params.path === '/rate-limit' || params.path === '/rate-limit/reset';
  const isHealthExempt = activeRateLimitConfig.exempt_health && params.path === '/health';

  const bucket = getOrCreateBucket(params.clientIp, rmsSource, now);
  const refillPerSec =
    activeRateLimitConfig.requests_per_window / activeRateLimitConfig.window_seconds;

  if (isManagementPath || isHealthExempt) {
    const remaining = Math.max(0, Math.floor(bucket.tokens));
    const deficit = Math.max(0, activeRateLimitConfig.burst_capacity - bucket.tokens);
    const secondsUntilFull = refillPerSec > 0 ? Math.ceil(deficit / refillPerSec) : 0;
    return {
      allowed: true,
      exempt: true,
      limit: activeRateLimitConfig.burst_capacity,
      remaining,
      resetUnix: Math.floor((now + secondsUntilFull * 1000) / 1000),
      retryAfterSeconds: 0,
      policyHeader,
      config: { ...activeRateLimitConfig },
    };
  }

  bucket.last_seen_ms = now;

  if (!activeRateLimitConfig.enabled) {
    bucket.requests_in_window += 1;
    bucket.total_requests += 1;
    const remaining = Math.max(0, Math.floor(bucket.tokens));
    return {
      allowed: true,
      exempt: false,
      limit: activeRateLimitConfig.burst_capacity,
      remaining,
      resetUnix: Math.floor((now + activeRateLimitConfig.window_seconds * 1000) / 1000),
      retryAfterSeconds: 0,
      policyHeader,
      config: { ...activeRateLimitConfig },
    };
  }

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    bucket.requests_in_window += 1;
    bucket.total_requests += 1;
    const remaining = Math.max(0, Math.floor(bucket.tokens));
    const deficit = Math.max(0, activeRateLimitConfig.burst_capacity - bucket.tokens);
    const secondsUntilFull = refillPerSec > 0 ? Math.ceil(deficit / refillPerSec) : 0;
    return {
      allowed: true,
      exempt: false,
      limit: activeRateLimitConfig.burst_capacity,
      remaining,
      resetUnix: Math.floor((now + secondsUntilFull * 1000) / 1000),
      retryAfterSeconds: 0,
      policyHeader,
      config: { ...activeRateLimitConfig },
    };
  }

  bucket.throttled_requests += 1;
  const tokensNeeded = Math.max(0.01, 1 - bucket.tokens);
  const retryAfterSeconds = Math.max(1, Math.ceil(tokensNeeded / refillPerSec));
  const deficit = Math.max(0, activeRateLimitConfig.burst_capacity - bucket.tokens);
  const secondsUntilFull = refillPerSec > 0 ? Math.ceil(deficit / refillPerSec) : retryAfterSeconds;

  return {
    allowed: false,
    exempt: false,
    limit: activeRateLimitConfig.burst_capacity,
    remaining: 0,
    resetUnix: Math.floor((now + secondsUntilFull * 1000) / 1000),
    retryAfterSeconds,
    policyHeader,
    config: { ...activeRateLimitConfig },
  };
}

export function getRateLimitStatus(params: {
  clientIp: string;
  rawRmsSource?: string;
}): {
  config: RateLimitConfig;
  defaults: RateLimitConfig;
  current_bucket: RateLimitBucketSnapshot;
  totals: {
    active_buckets: number;
    used_in_window: number;
    total_requests: number;
    total_throttled: number;
  };
  buckets: RateLimitBucketSnapshot[];
} {
  const now = Date.now();
  const rmsSource = sanitizeRmsSource(params.rawRmsSource);
  const callerBucket = getOrCreateBucket(params.clientIp, rmsSource, now);
  const currentSnapshot = toBucketSnapshot(callerBucket, now);

  const allSnapshots = Array.from(buckets.values())
    .map((b) => toBucketSnapshot(b, now))
    .sort((a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime());

  let usedInWindow = 0;
  let totalRequests = 0;
  let totalThrottled = 0;
  for (const snap of allSnapshots) {
    usedInWindow += snap.used_in_window;
    totalRequests += snap.total_requests;
    totalThrottled += snap.throttled_requests;
  }

  return {
    config: { ...activeRateLimitConfig },
    defaults: { ...DEFAULT_RATE_LIMIT_CONFIG },
    current_bucket: currentSnapshot,
    totals: {
      active_buckets: allSnapshots.length,
      used_in_window: usedInWindow,
      total_requests: totalRequests,
      total_throttled: totalThrottled,
    },
    buckets: allSnapshots.slice(0, 15),
  };
}

export function updateRateLimitConfig(
  patch: Record<string, unknown>
): { ok: true; config: RateLimitConfig } | { ok: false; error: string } {
  const next: RateLimitConfig = { ...activeRateLimitConfig };

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') {
      return { ok: false, error: 'enabled must be a boolean.' };
    }
    next.enabled = patch.enabled;
  }

  if (patch.exempt_health !== undefined) {
    if (typeof patch.exempt_health !== 'boolean') {
      return { ok: false, error: 'exempt_health must be a boolean.' };
    }
    next.exempt_health = patch.exempt_health;
  }

  if (patch.requests_per_window !== undefined) {
    const val = Number(patch.requests_per_window);
    if (!Number.isFinite(val) || !Number.isInteger(val)) {
      return { ok: false, error: 'requests_per_window must be a whole integer.' };
    }
    if (val < MIN_REQUESTS_PER_WINDOW || val > MAX_REQUESTS_PER_WINDOW) {
      return {
        ok: false,
        error: `requests_per_window must be between ${MIN_REQUESTS_PER_WINDOW} and ${MAX_REQUESTS_PER_WINDOW}.`,
      };
    }
    next.requests_per_window = val;
  }

  if (patch.window_seconds !== undefined) {
    const val = Number(patch.window_seconds);
    if (!Number.isFinite(val) || !Number.isInteger(val)) {
      return { ok: false, error: 'window_seconds must be a whole integer.' };
    }
    if (val < MIN_WINDOW_SECONDS || val > MAX_WINDOW_SECONDS) {
      return {
        ok: false,
        error: `window_seconds must be between ${MIN_WINDOW_SECONDS} and ${MAX_WINDOW_SECONDS} seconds.`,
      };
    }
    next.window_seconds = val;
  }

  const maxAllowedBurst = Math.min(MAX_BURST_HARD_CAP, next.requests_per_window * 2);

  if (patch.burst_capacity !== undefined) {
    const val = Number(patch.burst_capacity);
    if (!Number.isFinite(val) || !Number.isInteger(val)) {
      return { ok: false, error: 'burst_capacity must be a whole integer.' };
    }
    if (val < next.requests_per_window || val > maxAllowedBurst) {
      return {
        ok: false,
        error: `burst_capacity must be between ${next.requests_per_window} (requests_per_window) and ${maxAllowedBurst}.`,
      };
    }
    next.burst_capacity = val;
  } else {
    // Keep burst_capacity coherent when requests_per_window changes alone
    if (next.burst_capacity < next.requests_per_window) {
      next.burst_capacity = next.requests_per_window;
    } else if (next.burst_capacity > maxAllowedBurst) {
      next.burst_capacity = maxAllowedBurst;
    }
  }

  if (patch.key_scope !== undefined) {
    if (typeof patch.key_scope !== 'string' || !VALID_SCOPES.has(patch.key_scope as RateLimitScope)) {
      return {
        ok: false,
        error: "key_scope must be one of 'ip_and_source', 'rms_source', or 'ip'.",
      };
    }
    next.key_scope = patch.key_scope as RateLimitScope;
  }

  const scopeChanged = next.key_scope !== activeRateLimitConfig.key_scope;
  const prevBurst = activeRateLimitConfig.burst_capacity;
  activeRateLimitConfig = next;

  const now = Date.now();
  if (scopeChanged) {
    buckets.clear();
  } else {
    const delta = next.burst_capacity - prevBurst;
    for (const bucket of buckets.values()) {
      refillBucket(bucket, now);
      if (delta > 0) {
        bucket.tokens = Math.min(next.burst_capacity, bucket.tokens + delta);
      } else {
        bucket.tokens = Math.min(next.burst_capacity, bucket.tokens);
      }
    }
  }

  return { ok: true, config: { ...activeRateLimitConfig } };
}

export function resetRateLimiter(options?: { bucketsOnly?: boolean }): RateLimitConfig {
  buckets.clear();
  if (!options?.bucketsOnly) {
    activeRateLimitConfig = { ...DEFAULT_RATE_LIMIT_CONFIG };
  }
  return { ...activeRateLimitConfig };
}

// DATABASE PERSISTENCE (the rate-limit settings; live token buckets are short-lived). See db.ts.
export function registerRateLimitPersistence(): void {
  registerValue<RateLimitConfig>({
    key: 'rate_limit_config',
    read: () => activeRateLimitConfig,
    hydrate: (v) => {
      activeRateLimitConfig = { ...DEFAULT_RATE_LIMIT_CONFIG, ...v };
    },
  });
}
