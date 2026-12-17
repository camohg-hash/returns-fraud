import crypto from 'node:crypto';
import { registerCollection, registerValue } from './db.ts';
import { decryptField, encryptField } from './dataCrypto.ts';
import type {
  AccountStatus,
  AuthSource,
  AuthenticatedUser,
  DataAccessScope,
  MerchantOnboardingRecord,
  RbacAuditRecord,
  RbacPermission,
  UserRole,
  VerificationStatus,
} from '../engine/rbac.ts';
import {
  MERCHANT_NAME_MAX_LEN,
  MERCHANT_NAME_MIN_LEN,
  MUTATION_PERMISSIONS,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  ROLE_DEFINITIONS,
  STORE_DOMAIN_MAX_LEN,
  STORE_DOMAIN_MIN_LEN,
  STORE_DOMAIN_REGEX,
  USER_ID_MAX_LEN,
  USER_ID_MIN_LEN,
  USER_ID_REGEX,
  enforceAccountCreationScopes,
  enforceMerchantOnboardingScopes,
  getScopesForRole,
  hasPermission,
  isExemptOperationalRole,
  isValidAccountStatus,
  isValidRole,
  normalizeUserId,
  validateRegistrationFields,
} from '../engine/rbac.ts';

interface StoredRecoveryHash {
  salt: string;
  hash: string;
}

interface StoredAccount {
  uid: string;
  userId: string;
  displayName: string;
  role: UserRole;
  scopes: DataAccessScope[];
  storeId: string;
  status: AccountStatus;
  authSource: AuthSource;
  email?: string;
  isAdmin?: boolean;
  verificationStatus: VerificationStatus;
  verifiedAt: string | null;
  verifiedBy: string | null;
  mfaEnabled: boolean;
  mfaSecret: string | null;
  mfaPendingSecret: string | null;
  mfaLastUsedStep: number | null;
  mfaRecoveryHashes: StoredRecoveryHash[];
  passwordSalt: string;
  passwordHash: string;
  /** Wrong passwords in a row; after MAX_FAILED_LOGINS the account is locked for a while. */
  failedLogins?: number;
  lockedUntilMs?: number;
  createdAt: string;
  updatedAt: string;
}

interface TokenPayload {
  sub: string;
  uid: string;
  role: UserRole;
  bv: boolean; // backendVerified
  mfa: boolean; // mfaVerified in this session
  jti: string;
  iat: number;
  exp: number;
}

export type VerificationChallengeAction = 'register' | 'login';

interface ChallengePayload {
  act: VerificationChallengeAction;
  sub: string;
  nonce: string;
  iat: number;
  exp: number;
}

interface GoogleCertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

interface QrAuthSession {
  sessionId: string;
  pollSecretHash: string;
  confirmCode: string;
  requesterIp: string;
  status: 'pending' | 'approved' | 'rejected';
  approvedUserId: string | null;
  approvedMfaVerified: boolean;
  createdAtMs: number;
  expiresAtMs: number;
}

const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const CHALLENGE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const QR_SESSION_TTL_MS = 3 * 60 * 1000; // 3 minutes
const MAX_QR_SESSIONS = 200;
const QR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const QR_SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{12,64}$/;
const QR_CONFIRM_CODE_REGEX = /^[A-Z0-9]{6}$/;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_ISSUER = 'Tudu';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MAX_ACCOUNTS = 500;
const MAX_MERCHANT_ONBOARDINGS = 200;
const MAX_RBAC_AUDIT_EVENTS = 300;
const MAX_CONSUMED_CHALLENGES = 2000;
const SCRYPT_KEYLEN = 64;
const MAX_FAILED_LOGINS = 5;
const LOGIN_LOCK_MS = 15 * 60_000;
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_MAX_REQUESTS = 30;
// The one platform administrator's Google email, set in .env (ADMIN_EMAIL).
const BOOTSTRAPPED_ADMIN_EMAIL = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
if (!BOOTSTRAPPED_ADMIN_EMAIL) {
  console.warn('[auth] ADMIN_EMAIL is not set: nobody can sign in as the platform administrator.');
}
export const VERIFICATION_ADMIN_EMAIL = BOOTSTRAPPED_ADMIN_EMAIL;
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v1/certs';

const ALLOWED_MERCHANT_PLATFORMS = new Set<MerchantOnboardingRecord['platform']>([
  'shopify',
  'loop',
  'narvar',
  'pos_store',
  'custom',
]);

// Our Google OAuth Client ID (public). Google ID tokens must be issued for this exact ID.
const GOOGLE_CLIENT_ID: string = (process.env.GOOGLE_CLIENT_ID ?? process.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();

// Signing secret: AUTH_SESSION_SECRET if set. Otherwise a random 256-bit key that is
// generated once and saved in the database (see registerAuthPersistence), so sessions
// survive a restart and are shared by every server instance.
const CONFIGURED_SESSION_SECRET: Buffer | null = (() => {
  const configured = process.env.AUTH_SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  return null;
})();
let SESSION_SIGNING_SECRET: Buffer = CONFIGURED_SESSION_SECRET ?? crypto.randomBytes(32);

const accountsByUserId = new Map<string, StoredAccount>();
const merchantOnboardings: MerchantOnboardingRecord[] = [];
const revokedTokenIds = new Map<string, number>(); // session id (jti) -> expiry (ms)
const issuedChallengeNonces = new Map<string, number>(); // nonce -> expMs
const consumedChallengeNonces = new Set<string>();
const qrAuthSessions = new Map<string, QrAuthSession>();
const authRateBuckets = new Map<string, number[]>();
const rbacAuditLog: RbacAuditRecord[] = [];
let auditSeq = 0;

// First-run claimed admin verification key hash (used ONLY when process.env.MERCHANT_ADMIN_VERIFICATION_KEY is unset)
let claimedAdminKeySalt: string | null = null;
let claimedAdminKeyHash: string | null = null;
let claimedAdminKeyAt: string | null = null;

// Cached Google public X.509 certificates for Google ID token verification
let googleCertCache: GoogleCertCache | null = null;

// =========================================================================
// RFC 6238 TOTP MFA UTILITIES (Pure Node crypto, zero external dependencies)
// =========================================================================

function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buffer.length; i += 1) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function computeTotpAtStep(secretBase32: string, step: number): string {
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  const high = Math.floor(step / 0x100000000);
  const low = step >>> 0;
  counter.writeUInt32BE(high, 0);
  counter.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function generateCurrentTotpForSecret(secretBase32: string, nowMs = Date.now()): string {
  const step = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  return computeTotpAtStep(secretBase32, step);
}

function verifyTotpAgainstSecret(
  secretBase32: string,
  rawCode: string,
  lastUsedStep: number | null,
  nowMs = Date.now()
): { valid: boolean; matchedStep: number | null } {
  const clean = rawCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) {
    return { valid: false, matchedStep: null };
  }
  const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  const providedBuf = Buffer.from(clean, 'utf8');

  for (const offset of [-1, 0, 1]) {
    const candidateStep = currentStep + offset;
    if (candidateStep < 0) continue;
    if (lastUsedStep !== null && candidateStep <= lastUsedStep) {
      continue;
    }
    const expected = computeTotpAtStep(secretBase32, candidateStep);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return { valid: true, matchedStep: candidateStep };
    }
  }
  return { valid: false, matchedStep: null };
}

function generateRecoveryCodes(): { plaintext: string[]; hashes: StoredRecoveryHash[] } {
  const plaintext: string[] = [];
  const hashes: StoredRecoveryHash[] = [];
  for (let i = 0; i < 6; i += 1) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(formatted, salt);
    plaintext.push(formatted);
    hashes.push({ salt, hash });
  }
  return { plaintext, hashes };
}

export function isMfaRequiredForAccount(account: {
  role: UserRole;
  isAdmin?: boolean;
  mfaEnabled?: boolean;
}): boolean {
  return (
    isExemptOperationalRole(account.role) ||
    Boolean(account.isAdmin) ||
    Boolean(account.mfaEnabled)
  );
}

function toPublicUser(account: StoredAccount, sessionMfaVerified = false): AuthenticatedUser {
  const mfaRequired = isMfaRequiredForAccount(account);
  return {
    uid: account.uid,
    userId: account.userId,
    displayName: account.displayName,
    role: account.role,
    scopes: [...account.scopes],
    storeId: account.storeId,
    status: account.status,
    authSource: account.authSource,
    email: account.email,
    isAdmin: account.isAdmin,
    verificationStatus: account.verificationStatus,
    backendVerified: account.verificationStatus === 'verified',
    verifiedAt: account.verifiedAt,
    verifiedBy: account.verifiedBy,
    mfaEnabled: account.mfaEnabled,
    mfaVerified: sessionMfaVerified,
    mfaRequired,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, SCRYPT_KEYLEN).toString('hex');
}

function verifyPassword(password: string, saltHex: string, expectedHashHex: string): boolean {
  try {
    const derived = crypto.scryptSync(password, saltHex, SCRYPT_KEYLEN);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getConfiguredEnvAdminVerificationKey(): string {
  return (process.env.MERCHANT_ADMIN_VERIFICATION_KEY ?? '').trim();
}

export function getAdminVerificationStatus(): {
  configuredViaEnv: boolean;
  claimedFallbackActive: boolean;
  verificationKeyReady: boolean;
  claimedAt: string | null;
} {
  const configuredViaEnv = getConfiguredEnvAdminVerificationKey().length >= PASSWORD_MIN_LEN;
  const claimedFallbackActive = !configuredViaEnv && Boolean(claimedAdminKeyHash);
  return {
    configuredViaEnv,
    claimedFallbackActive,
    verificationKeyReady: configuredViaEnv || claimedFallbackActive,
    claimedAt: claimedFallbackActive ? claimedAdminKeyAt : null,
  };
}

export function isMfaVerifiedActor(actor: AuthenticatedUser | null | undefined): boolean {
  if (!actor) return false;
  if (actor.status !== 'active') return false;
  if (actor.backendVerified !== true || actor.verificationStatus !== 'verified') return false;
  if (actor.mfaRequired && actor.mfaVerified !== true) return false;
  return true;
}

export function isPlatformAdminActor(actor: AuthenticatedUser | null | undefined): boolean {
  return Boolean(
    actor &&
      isMfaVerifiedActor(actor) &&
      actor.isAdmin === true &&
      actor.mfaVerified === true
  );
}

export function claimAdminVerificationKey(params: {
  actor: AuthenticatedUser;
  verificationKey: string;
}):
  | { ok: true; status: ReturnType<typeof getAdminVerificationStatus> }
  | { ok: false; status: number; error: string } {
  if (!isMfaVerifiedActor(params.actor) || params.actor.mfaVerified !== true) {
    return {
      ok: false,
      status: 403,
      error: 'MFA verification is required to configure the Merchant Admin verification key.',
    };
  }
  if (!isPlatformAdminActor(params.actor)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Only the Platform Administrator can claim the onboarding verification key.',
    };
  }
  if (getConfiguredEnvAdminVerificationKey().length >= PASSWORD_MIN_LEN) {
    return {
      ok: false,
      status: 409,
      error: 'MERCHANT_ADMIN_VERIFICATION_KEY is already configured via environment secrets.',
    };
  }
  if (claimedAdminKeyHash) {
    return {
      ok: false,
      status: 409,
      error: 'Admin verification key has already been claimed for this server session.',
    };
  }
  const cleanKey = (params.verificationKey ?? '').trim();
  if (cleanKey.length < PASSWORD_MIN_LEN || cleanKey.length > PASSWORD_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      error: `Verification key must be between ${PASSWORD_MIN_LEN} and ${PASSWORD_MAX_LEN} characters.`,
    };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  claimedAdminKeySalt = salt;
  claimedAdminKeyHash = hashPassword(cleanKey, salt);
  claimedAdminKeyAt = new Date().toISOString();

  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'account_verified',
    targetId: 'merchant_admin_verification_key',
    summary: `MFA-verified admin ${params.actor.userId} initialized the first-run Merchant Admin verification key`,
  });

  return { ok: true, status: getAdminVerificationStatus() };
}

export function verifyAdminOnboardingCode(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  const trimmed = code.trim();
  if (trimmed.length < PASSWORD_MIN_LEN || trimmed.length > PASSWORD_MAX_LEN) {
    return false;
  }

  // Configured environment secret always takes precedence over any first-run claimed fallback hash
  const envKey = getConfiguredEnvAdminVerificationKey();
  if (envKey.length >= PASSWORD_MIN_LEN) {
    return timingSafeCompareStrings(trimmed, envKey);
  }

  if (claimedAdminKeySalt && claimedAdminKeyHash) {
    return verifyPassword(trimmed, claimedAdminKeySalt, claimedAdminKeyHash);
  }

  return false;
}

export function checkAuthRateLimit(bucketKey: string): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  const key = bucketKey.trim().toLowerCase() || 'anonymous';
  const prev = authRateBuckets.get(key) ?? [];
  const active = prev.filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
  if (active.length >= AUTH_RATE_MAX_REQUESTS) {
    authRateBuckets.set(key, active);
    const oldest = active[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((AUTH_RATE_WINDOW_MS - (now - oldest)) / 1000)
    );
    return { allowed: false, retryAfterSeconds };
  }
  active.push(now);
  authRateBuckets.set(key, active);
  if (authRateBuckets.size > 1000) {
    const firstKey = authRateBuckets.keys().next().value;
    if (firstKey) authRateBuckets.delete(firstKey);
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function pruneExpiredChallenges(nowMs: number): void {
  for (const [nonce, exp] of issuedChallengeNonces.entries()) {
    if (nowMs > exp) {
      issuedChallengeNonces.delete(nonce);
    }
  }
  if (consumedChallengeNonces.size > MAX_CONSUMED_CHALLENGES) {
    consumedChallengeNonces.clear();
  }
}

export function issueVerificationChallenge(input: {
  action: unknown;
  userId: string;
}):
  | {
      ok: true;
      challengeToken: string;
      expiresAt: string;
      action: VerificationChallengeAction;
      userId: string;
    }
  | { ok: false; status: number; error: string } {
  const action =
    input.action === 'register' || input.action === 'login' ? input.action : null;
  if (!action) {
    return {
      ok: false,
      status: 400,
      error: 'Verification challenge action must be "register" or "login".',
    };
  }

  const normalizedUserId = normalizeUserId(input.userId ?? '');
  if (
    normalizedUserId.length < USER_ID_MIN_LEN ||
    normalizedUserId.length > USER_ID_MAX_LEN ||
    !USER_ID_REGEX.test(normalizedUserId)
  ) {
    return {
      ok: false,
      status: 400,
      error: `User ID must be ${USER_ID_MIN_LEN}–${USER_ID_MAX_LEN} valid characters to issue a backend verification challenge.`,
    };
  }

  const now = Date.now();
  pruneExpiredChallenges(now);

  const exp = now + CHALLENGE_TTL_MS;
  const nonce = crypto.randomBytes(16).toString('hex');
  issuedChallengeNonces.set(nonce, exp);

  const payload: ChallengePayload = {
    act: action,
    sub: normalizedUserId,
    nonce,
    iat: now,
    exp,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(`challenge:${encoded}`)
    .digest('base64url');

  recordRbacAudit({
    actorUid: 'challenge_service',
    actorUserId: normalizedUserId,
    actorRole: 'merchant_user',
    action: 'verification_challenge_issued',
    targetId: normalizedUserId,
    summary: `Issued single-use backend ${action} verification challenge for "${normalizedUserId}"`,
  });

  return {
    ok: true,
    challengeToken: `${encoded}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
    action,
    userId: normalizedUserId,
  };
}

export function consumeVerificationChallenge(params: {
  challengeToken: unknown;
  expectedAction: VerificationChallengeAction;
  expectedUserId: string;
}): { ok: true } | { ok: false; error: string } {
  if (typeof params.challengeToken !== 'string' || !params.challengeToken.trim()) {
    return {
      ok: false,
      error: 'Missing backend verification challenge token. Please retry through the sign-in form.',
    };
  }
  const parts = params.challengeToken.trim().split('.');
  if (parts.length !== 2) {
    return { ok: false, error: 'Malformed backend verification challenge token.' };
  }
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return { ok: false, error: 'Malformed backend verification challenge token.' };
  }

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(`challenge:${encoded}`)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false, error: 'Invalid backend verification signature.' };
  }

  let payload: ChallengePayload;
  try {
    payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as ChallengePayload;
  } catch {
    return { ok: false, error: 'Unreadable backend verification challenge payload.' };
  }

  const now = Date.now();
  if (
    !payload ||
    payload.act !== params.expectedAction ||
    payload.sub !== normalizeUserId(params.expectedUserId) ||
    typeof payload.nonce !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    return {
      ok: false,
      error: 'Backend verification challenge does not match this account or action.',
    };
  }

  if (now > payload.exp) {
    issuedChallengeNonces.delete(payload.nonce);
    return {
      ok: false,
      error: 'Backend verification challenge expired. Please try again.',
    };
  }

  if (consumedChallengeNonces.has(payload.nonce) || !issuedChallengeNonces.has(payload.nonce)) {
    return {
      ok: false,
      error: 'Backend verification challenge was already used or is unrecognized.',
    };
  }

  issuedChallengeNonces.delete(payload.nonce);
  consumedChallengeNonces.add(payload.nonce);
  return { ok: true };
}

function signSessionToken(
  account: StoredAccount,
  mfaVerified: boolean
): { token: string; expiresAt: string } {
  const now = Date.now();
  const exp = now + SESSION_TTL_MS;
  const payload: TokenPayload = {
    sub: account.userId,
    uid: account.uid,
    role: account.role,
    bv: account.verificationStatus === 'verified',
    mfa: mfaVerified,
    jti: crypto.randomBytes(12).toString('hex'),
    iat: now,
    exp,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${signature}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

function verifySessionToken(token: string): TokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as TokenPayload;
    if (
      !parsed ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.uid !== 'string' ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.bv !== true ||
      typeof parsed.mfa !== 'boolean'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    if (revokedTokenIds.has(parsed.jti)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i);
  return match ? match[1] : null;
}

export function recordRbacAudit(entry: Omit<RbacAuditRecord, 'eventId' | 'createdAt'>): RbacAuditRecord {
  auditSeq += 1;
  const record: RbacAuditRecord = {
    eventId: `rbac_${Date.now().toString(36)}_${String(auditSeq).padStart(4, '0')}`,
    ...entry,
    createdAt: new Date().toISOString(),
  };
  rbacAuditLog.unshift(record);
  if (rbacAuditLog.length > MAX_RBAC_AUDIT_EVENTS) {
    rbacAuditLog.length = MAX_RBAC_AUDIT_EVENTS;
  }
  return record;
}

export function registerAccount(input: {
  userId: string;
  displayName: string;
  role: unknown;
  storeId?: string;
  password: string;
  requestedScopes?: unknown;
  verificationChallenge?: unknown;
  adminVerificationCode?: unknown;
  actor?: AuthenticatedUser | null;
}):
  | {
      ok: true;
      user: AuthenticatedUser;
      token: string | null;
      expiresAt: string | null;
      verificationRequired: boolean;
      verificationEmail?: string;
      mfaRequired: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      verificationRequired?: boolean;
      verificationEmail?: string;
    } {
  if (accountsByUserId.size >= MAX_ACCOUNTS) {
    return {
      ok: false,
      status: 429,
      error: 'Maximum workspace account limit reached.',
    };
  }

  const normalizedCandidateId = normalizeUserId(input.userId || '');

  // 1. Mandatory backend single-use verification challenge check
  const challengeCheck = consumeVerificationChallenge({
    challengeToken: input.verificationChallenge,
    expectedAction: 'register',
    expectedUserId: normalizedCandidateId,
  });
  if (!challengeCheck.ok) {
    recordRbacAudit({
      actorUid: input.actor?.uid ?? 'anonymous',
      actorUserId: input.actor?.userId ?? (normalizedCandidateId || 'unknown'),
      actorRole: input.actor?.role ?? 'merchant_user',
      action: 'verification_denied',
      targetId: normalizedCandidateId || 'account',
      summary: `Account creation blocked: ${challengeCheck.error}`,
    });
    return {
      ok: false,
      status: 403,
      error: challengeCheck.error,
      verificationRequired: true,
    };
  }

  // 2. Enforce strict read-only onboarding scopes for non-exempt accounts
  if (isValidRole(input.role) && !isExemptOperationalRole(input.role)) {
    const scopeCheck = enforceAccountCreationScopes(input.role, input.requestedScopes);
    if (!scopeCheck.ok) {
      recordRbacAudit({
        actorUid: input.actor?.uid ?? 'anonymous',
        actorUserId: input.actor?.userId ?? (normalizedCandidateId || 'unknown'),
        actorRole: input.role,
        action: 'scope_denied',
        targetId: normalizedCandidateId || 'account',
        summary: scopeCheck.error,
      });
      return { ok: false, status: 403, error: scopeCheck.error };
    }
  }

  const validated = validateRegistrationFields(input);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  // 3. Determine backend admin verification authority (strictly Platform Administrator if using actor)
  const actorIsVerifiedAdmin = isPlatformAdminActor(input.actor);
  const codeIsVerified = verifyAdminOnboardingCode(input.adminVerificationCode);
  const backendVerifiedOnCreate = actorIsVerifiedAdmin || codeIsVerified;

  // Reject unverified self-registration of elevated operational/admin roles
  if (isExemptOperationalRole(validated.role) && !backendVerifiedOnCreate) {
    recordRbacAudit({
      actorUid: input.actor?.uid ?? 'anonymous',
      actorUserId: validated.normalizedUserId,
      actorRole: validated.role,
      action: 'verification_denied',
      targetId: validated.normalizedUserId,
      summary: `Blocked unverified creation of elevated role "${validated.role}" for "${validated.normalizedUserId}"`,
    });
    return {
      ok: false,
      status: 403,
      error:
        'MFA-verified administrator approval or a valid Admin Verification Code is required to create Store Manager, Fraud Analyst, or Support Agent accounts.',
      verificationRequired: true,
    };
  }

  if (accountsByUserId.has(validated.normalizedUserId)) {
    return {
      ok: false,
      status: 409,
      error: `User ID "${validated.normalizedUserId}" is already registered.`,
    };
  }

  const nowIso = new Date().toISOString();
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(input.password, salt);
  const uid = `usr_${crypto.randomBytes(10).toString('hex')}`;

  const verificationStatus: VerificationStatus = backendVerifiedOnCreate
    ? 'verified'
    : 'pending_verification';
  const verifiedBy = actorIsVerifiedAdmin
    ? input.actor!.userId
    : codeIsVerified
      ? 'merchant_admin_verification_key'
      : null;

  const account: StoredAccount = {
    uid,
    userId: validated.normalizedUserId,
    displayName: validated.cleanDisplayName,
    role: validated.role,
    scopes: validated.scopes,
    storeId: validated.cleanStoreId,
    status: 'active',
    authSource: 'server_password',
    verificationStatus,
    verifiedAt: backendVerifiedOnCreate ? nowIso : null,
    verifiedBy,
    mfaEnabled: false,
    mfaSecret: null,
    mfaPendingSecret: null,
    mfaLastUsedStep: null,
    mfaRecoveryHashes: [],
    passwordSalt: salt,
    passwordHash,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  accountsByUserId.set(account.userId, account);

  const scopeNote = isExemptOperationalRole(account.role)
    ? 'exempt operational role'
    : `read-only scopes: ${account.scopes.join(', ')}`;
  const verifyNote = backendVerifiedOnCreate
    ? `backend-verified by ${verifiedBy}`
    : 'pending backend admin verification';

  recordRbacAudit({
    actorUid: input.actor?.uid ?? account.uid,
    actorUserId: input.actor?.userId ?? account.userId,
    actorRole: input.actor?.role ?? account.role,
    action: 'account_created',
    targetId: account.userId,
    summary: `Created ${ROLE_DEFINITIONS[account.role].label} (${account.userId}) — ${scopeNote} [${verifyNote}]`,
  });

  const mfaRequired = isMfaRequiredForAccount(account);
  if (!backendVerifiedOnCreate) {
    return {
      ok: true,
      user: toPublicUser(account, false),
      token: null,
      expiresAt: null,
      verificationRequired: true,
      verificationEmail: VERIFICATION_ADMIN_EMAIL,
      mfaRequired,
    };
  }

  const { token, expiresAt } = signSessionToken(account, false);
  return {
    ok: true,
    user: toPublicUser(account, false),
    token,
    expiresAt,
    verificationRequired: false,
    mfaRequired,
  };
}

export function loginAccount(input: {
  userId: string;
  password: string;
  verificationChallenge?: unknown;
  adminVerificationCode?: unknown;
  mfaCode?: unknown;
}):
  | {
      ok: true;
      user: AuthenticatedUser;
      token: string;
      expiresAt: string;
      mfaRequired: boolean;
      mfaVerified: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      verificationRequired?: boolean;
      verificationEmail?: string;
    } {
  const userId = normalizeUserId(input.userId ?? '');
  const password = typeof input.password === 'string' ? input.password : '';

  // 1. Mandatory backend single-use verification challenge check
  const challengeCheck = consumeVerificationChallenge({
    challengeToken: input.verificationChallenge,
    expectedAction: 'login',
    expectedUserId: userId,
  });
  if (!challengeCheck.ok) {
    recordRbacAudit({
      actorUid: 'anonymous',
      actorUserId: userId || 'unknown',
      actorRole: 'merchant_user',
      action: 'verification_denied',
      targetId: userId || 'login',
      summary: `Sign-in blocked: ${challengeCheck.error}`,
    });
    return {
      ok: false,
      status: 403,
      error: challengeCheck.error,
      verificationRequired: true,
    };
  }

  if (
    !userId ||
    password.length < PASSWORD_MIN_LEN ||
    password.length > PASSWORD_MAX_LEN
  ) {
    return { ok: false, status: 401, error: 'Invalid user ID or password.' };
  }

  const account = accountsByUserId.get(userId);
  if (!account || account.authSource !== 'server_password') {
    return { ok: false, status: 401, error: 'Invalid user ID or password.' };
  }

  // Lock-out: after repeated wrong passwords the account refuses sign-in for a while,
  // even with the right password, so passwords cannot be guessed one after another.
  const nowMs = Date.now();
  if (account.lockedUntilMs && account.lockedUntilMs > nowMs) {
    const minutes = Math.max(1, Math.ceil((account.lockedUntilMs - nowMs) / 60_000));
    return {
      ok: false,
      status: 429,
      error: `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    };
  }

  if (!verifyPassword(password, account.passwordSalt, account.passwordHash)) {
    account.failedLogins = (account.failedLogins ?? 0) + 1;
    if (account.failedLogins >= MAX_FAILED_LOGINS) {
      account.failedLogins = 0;
      account.lockedUntilMs = nowMs + LOGIN_LOCK_MS;
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'verification_denied',
        targetId: account.userId,
        summary: `Account locked for 15 minutes after ${MAX_FAILED_LOGINS} wrong passwords (${account.userId})`,
      });
    }
    return { ok: false, status: 401, error: 'Invalid user ID or password.' };
  }
  if (account.failedLogins || account.lockedUntilMs) {
    account.failedLogins = 0;
    account.lockedUntilMs = undefined;
  }

  if (account.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: 'This account is suspended. Contact a Store Manager or Fraud Analyst.',
    };
  }

  // 2. Enforce backend verification status before issuing a session token
  if (account.verificationStatus === 'rejected') {
    recordRbacAudit({
      actorUid: account.uid,
      actorUserId: account.userId,
      actorRole: account.role,
      action: 'verification_denied',
      targetId: account.userId,
      summary: `Blocked sign-in for rejected account (${account.userId})`,
    });
    return {
      ok: false,
      status: 403,
      error: 'Account verification was rejected by an administrator.',
      verificationRequired: true,
    };
  }

  if (account.verificationStatus !== 'verified') {
    if (verifyAdminOnboardingCode(input.adminVerificationCode)) {
      const nowIso = new Date().toISOString();
      account.verificationStatus = 'verified';
      account.verifiedAt = nowIso;
      account.verifiedBy = 'merchant_admin_verification_key';
      account.updatedAt = nowIso;
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'account_verified',
        targetId: account.userId,
        summary: `Verified pending account (${account.userId}) via Merchant Admin verification key during sign-in`,
      });
    } else {
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'verification_denied',
        targetId: account.userId,
        summary: `Blocked sign-in for unverified account (${account.userId}) — pending backend admin verification`,
      });
      return {
        ok: false,
        status: 403,
        error: 'Merchant and user login requires administrator verification.',
        verificationRequired: true,
        verificationEmail: VERIFICATION_ADMIN_EMAIL,
      };
    }
  }

  // 3. Evaluate MFA requirement & optional inline TOTP code
  let sessionMfaVerified = false;
  if (account.mfaEnabled && account.mfaSecret && typeof input.mfaCode === 'string' && input.mfaCode.trim()) {
    const totpCheck = verifyTotpAgainstSecret(
      account.mfaSecret,
      input.mfaCode,
      account.mfaLastUsedStep
    );
    if (!totpCheck.valid) {
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'mfa_denied',
        targetId: account.userId,
        summary: `Invalid TOTP MFA code provided during sign-in for (${account.userId})`,
      });
      return {
        ok: false,
        status: 401,
        error: 'Invalid MFA verification code.',
      };
    }
    account.mfaLastUsedStep = totpCheck.matchedStep;
    sessionMfaVerified = true;
  }

  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'sign_in',
    targetId: account.userId,
    summary: `Backend-verified sign-in as ${ROLE_DEFINITIONS[account.role].label} (${account.userId})${sessionMfaVerified ? ' [MFA verified]' : isMfaRequiredForAccount(account) ? ' [MFA challenge required]' : ''}`,
  });

  const { token, expiresAt } = signSessionToken(account, sessionMfaVerified);
  return {
    ok: true,
    user: toPublicUser(account, sessionMfaVerified),
    token,
    expiresAt,
    mfaRequired: isMfaRequiredForAccount(account),
    mfaVerified: sessionMfaVerified,
  };
}

export function initiateMfaEnrollment(actor: AuthenticatedUser):
  | {
      ok: true;
      secret: string;
      otpauthUri: string;
      issuer: string;
      accountName: string;
      period: number;
      digits: number;
    }
  | { ok: false; status: number; error: string } {
  const account = accountsByUserId.get(actor.userId);
  if (!account || account.status !== 'active' || account.verificationStatus !== 'verified') {
    return { ok: false, status: 403, error: 'Verified active account required to enroll MFA.' };
  }
  if (account.mfaEnabled && actor.mfaVerified !== true) {
    return {
      ok: false,
      status: 403,
      error: 'Verify your current authenticator code before pairing a new device.',
    };
  }

  const secretBytes = crypto.randomBytes(20);
  const secretBase32 = encodeBase32(secretBytes);
  account.mfaPendingSecret = secretBase32;
  account.updatedAt = new Date().toISOString();

  const label = encodeURIComponent(`${TOTP_ISSUER}:${account.userId}`);
  const issuer = encodeURIComponent(TOTP_ISSUER);
  const otpauthUri = `otpauth://totp/${label}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;

  return {
    ok: true,
    secret: secretBase32,
    otpauthUri,
    issuer: TOTP_ISSUER,
    accountName: account.userId,
    period: TOTP_PERIOD_SECONDS,
    digits: TOTP_DIGITS,
  };
}

export function confirmMfaEnrollment(params: {
  actor: AuthenticatedUser;
  code: string;
}):
  | {
      ok: true;
      user: AuthenticatedUser;
      token: string;
      expiresAt: string;
      recoveryCodes: string[];
    }
  | { ok: false; status: number; error: string } {
  const account = accountsByUserId.get(params.actor.userId);
  if (!account || account.status !== 'active' || account.verificationStatus !== 'verified') {
    return { ok: false, status: 403, error: 'Verified active account required.' };
  }
  if (!account.mfaPendingSecret) {
    return {
      ok: false,
      status: 400,
      error: 'No pending MFA enrollment found. Start MFA setup first.',
    };
  }

  const check = verifyTotpAgainstSecret(account.mfaPendingSecret, params.code ?? '', null);
  if (!check.valid) {
    recordRbacAudit({
      actorUid: account.uid,
      actorUserId: account.userId,
      actorRole: account.role,
      action: 'mfa_denied',
      targetId: account.userId,
      summary: `Failed TOTP verification while enrolling MFA for (${account.userId})`,
    });
    return {
      ok: false,
      status: 401,
      error: 'Invalid 6-digit authenticator code. Check device clock and try again.',
    };
  }

  const { plaintext: recoveryCodes, hashes } = generateRecoveryCodes();
  account.mfaSecret = account.mfaPendingSecret;
  account.mfaPendingSecret = null;
  account.mfaEnabled = true;
  account.mfaLastUsedStep = check.matchedStep;
  account.mfaRecoveryHashes = hashes;
  account.updatedAt = new Date().toISOString();

  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'mfa_enrolled',
    targetId: account.userId,
    summary: `Enrolled and verified TOTP MFA for ${ROLE_DEFINITIONS[account.role].label} (${account.userId})`,
  });

  const { token, expiresAt } = signSessionToken(account, true);
  return {
    ok: true,
    user: toPublicUser(account, true),
    token,
    expiresAt,
    recoveryCodes,
  };
}

export function verifyMfaChallenge(params: {
  actor: AuthenticatedUser;
  code: string;
}):
  | {
      ok: true;
      user: AuthenticatedUser;
      token: string;
      expiresAt: string;
      usedRecoveryCode: boolean;
    }
  | { ok: false; status: number; error: string } {
  const account = accountsByUserId.get(params.actor.userId);
  if (!account || account.status !== 'active' || account.verificationStatus !== 'verified') {
    return { ok: false, status: 403, error: 'Verified active account required.' };
  }
  if (!account.mfaEnabled || !account.mfaSecret) {
    return {
      ok: false,
      status: 400,
      error: 'MFA is not yet enrolled on this account. Complete enrollment first.',
    };
  }

  const rawCode = (params.code ?? '').trim();
  const totpResult = verifyTotpAgainstSecret(
    account.mfaSecret,
    rawCode,
    account.mfaLastUsedStep
  );

  if (totpResult.valid) {
    account.mfaLastUsedStep = totpResult.matchedStep;
    account.updatedAt = new Date().toISOString();
    recordRbacAudit({
      actorUid: account.uid,
      actorUserId: account.userId,
      actorRole: account.role,
      action: 'mfa_verified',
      targetId: account.userId,
      summary: `Verified TOTP MFA session for (${account.userId})`,
    });
    const { token, expiresAt } = signSessionToken(account, true);
    return {
      ok: true,
      user: toPublicUser(account, true),
      token,
      expiresAt,
      usedRecoveryCode: false,
    };
  }

  // Fallback: single-use recovery code (format XXXX-XXXX)
  const normalizedRecovery = rawCode.toUpperCase();
  if (/^[A-F0-9]{4}-[A-F0-9]{4}$/.test(normalizedRecovery)) {
    const matchIndex = account.mfaRecoveryHashes.findIndex((entry) =>
      verifyPassword(normalizedRecovery, entry.salt, entry.hash)
    );
    if (matchIndex !== -1) {
      account.mfaRecoveryHashes.splice(matchIndex, 1);
      account.updatedAt = new Date().toISOString();
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'mfa_verified',
        targetId: account.userId,
        summary: `Verified MFA session using single-use recovery code for (${account.userId})`,
      });
      const { token, expiresAt } = signSessionToken(account, true);
      return {
        ok: true,
        user: toPublicUser(account, true),
        token,
        expiresAt,
        usedRecoveryCode: true,
      };
    }
  }

  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'mfa_denied',
    targetId: account.userId,
    summary: `Rejected invalid MFA code for (${account.userId})`,
  });
  return {
    ok: false,
    status: 401,
    error: 'Invalid MFA code or recovery code.',
  };
}

export function verifyAccountByAdmin(params: {
  actor: AuthenticatedUser;
  targetUserId: string;
  decision: unknown;
  role?: unknown;
}):
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; status: number; error: string } {
  if (!isMfaVerifiedActor(params.actor) || params.actor.mfaVerified !== true) {
    return {
      ok: false,
      status: 403,
      error: 'MFA-verified Platform Administrator session is required to verify merchant accounts.',
    };
  }
  if (!isPlatformAdminActor(params.actor)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Only the Platform Administrator can verify or reject merchant accounts.',
    };
  }
  if (params.decision !== 'approve' && params.decision !== 'reject') {
    return {
      ok: false,
      status: 400,
      error: 'Verification decision must be "approve" or "reject".',
    };
  }

  const normalizedTarget = normalizeUserId(params.targetUserId);
  const target = accountsByUserId.get(normalizedTarget);
  if (!target) {
    return { ok: false, status: 404, error: 'Target user account not found.' };
  }

  if (params.role !== undefined && !isValidRole(params.role)) {
    return { ok: false, status: 400, error: 'Invalid role value.' };
  }

  const nowIso = new Date().toISOString();
  if (params.decision === 'approve') {
    target.verificationStatus = 'verified';
    target.verifiedAt = nowIso;
    target.verifiedBy = params.actor.userId;
    if (params.role !== undefined && isValidRole(params.role)) {
      target.role = params.role;
      target.scopes = getScopesForRole(params.role);
    }
    target.updatedAt = nowIso;

    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'account_verified',
      targetId: target.userId,
      summary: `MFA-verified admin ${params.actor.userId} verified account "${target.userId}" as ${ROLE_DEFINITIONS[target.role].label}`,
    });
  } else {
    target.verificationStatus = 'rejected';
    target.verifiedAt = null;
    target.verifiedBy = params.actor.userId;
    target.updatedAt = nowIso;

    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'account_verification_rejected',
      targetId: target.userId,
      summary: `MFA-verified admin ${params.actor.userId} rejected verification for account "${target.userId}"`,
    });
  }

  return { ok: true, user: toPublicUser(target, false) };
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && googleCertCache && now < googleCertCache.expiresAtMs) {
    return googleCertCache.certs;
  }

  const response = await fetch(GOOGLE_CERTS_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error('Unable to retrieve Google signing certificates.');
  }
  const certs = (await response.json()) as Record<string, string>;
  if (!certs || typeof certs !== 'object' || Object.keys(certs).length === 0) {
    throw new Error('Received empty Google certificate set.');
  }

  const cacheControl = response.headers.get('cache-control') ?? '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(86_400, Number(maxAgeMatch[1]))) : 3600;

  googleCertCache = {
    certs,
    expiresAtMs: now + maxAgeSec * 1000,
  };
  return certs;
}

function sanitizeGoogleUserId(email: string, uid: string): string {
  const local = email.split('@')[0] ?? '';
  const cleaned = local
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_')
    .slice(0, USER_ID_MAX_LEN);
  if (cleaned.length >= USER_ID_MIN_LEN) return cleaned;
  return `g_${uid.slice(0, 12).toLowerCase()}`;
}

export async function verifyGoogleIdTokenAndIssueSession(params: {
  idToken: string;
  customVerifier?: (token: string) => Promise<{
    uid: string;
    email: string;
    emailVerified: boolean;
    name?: string;
    provider?: string;
  }>;
}): Promise<
  | {
      ok: true;
      user: AuthenticatedUser;
      token: string;
      expiresAt: string;
      mfaRequired: boolean;
      mfaVerified: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      verificationRequired?: boolean;
      verificationEmail?: string;
    }
> {
  const rawToken = (params.idToken ?? '').trim();
  if (!rawToken) {
    return { ok: false, status: 401, error: 'Missing Google ID token for backend verification.' };
  }

  let verifiedClaims: {
    uid: string;
    email: string;
    emailVerified: boolean;
    name?: string;
    provider?: string;
  };

  if (params.customVerifier) {
    try {
      verifiedClaims = await params.customVerifier(rawToken);
    } catch (err) {
      return {
        ok: false,
        status: 401,
        error: err instanceof Error ? err.message : 'Google token verification failed.',
      };
    }
  } else {
    const parts = rawToken.split('.');
    if (parts.length !== 3) {
      return { ok: false, status: 401, error: 'Malformed Google ID token.' };
    }
    const [encodedHeader, encodedPayload, encodedSig] = parts;
    if (!encodedHeader || !encodedPayload || !encodedSig) {
      return { ok: false, status: 401, error: 'Malformed Google ID token.' };
    }

    let header: { alg?: unknown; kid?: unknown };
    let payload: {
      aud?: unknown;
      iss?: unknown;
      sub?: unknown;
      user_id?: unknown;
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
      exp?: unknown;
      iat?: unknown;
      auth_time?: unknown;
    };
    try {
      header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as {
        alg?: unknown;
        kid?: unknown;
      };
      payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as typeof payload;
    } catch {
      return { ok: false, status: 401, error: 'Unable to decode Google ID token.' };
    }

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return { ok: false, status: 401, error: 'Unsupported Google ID token algorithm or missing key ID.' };
    }

    if (!GOOGLE_CLIENT_ID) {
      return { ok: false, status: 503, error: 'Google sign-in is not configured on the server (GOOGLE_CLIENT_ID).' };
    }

    let certPem: string | undefined;
    try {
      let certs = await fetchGooglePublicCerts(false);
      certPem = certs[header.kid];
      if (!certPem) {
        certs = await fetchGooglePublicCerts(true);
        certPem = certs[header.kid];
      }
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error: err instanceof Error ? err.message : 'Unable to verify Google signature certificates.',
      };
    }

    if (!certPem) {
      return { ok: false, status: 401, error: 'Google ID token key ID is unrecognized.' };
    }

    try {
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${encodedHeader}.${encodedPayload}`);
      verifier.end();
      const sigBuf = Buffer.from(encodedSig, 'base64url');
      if (!verifier.verify(certPem, sigBuf)) {
        return { ok: false, status: 401, error: 'Invalid Google ID token cryptographic signature.' };
      }
    } catch {
      return { ok: false, status: 401, error: 'Failed to verify Google ID token signature.' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== GOOGLE_CLIENT_ID) {
      return { ok: false, status: 401, error: 'Google ID token audience mismatch.' };
    }
    if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
      return { ok: false, status: 401, error: 'Google ID token issuer mismatch.' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return { ok: false, status: 401, error: 'Google ID token has expired.' };
    }
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
      return { ok: false, status: 401, error: 'Google ID token issued-at timestamp is invalid.' };
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
      return { ok: false, status: 401, error: 'Google ID token subject is invalid.' };
    }
    if (typeof payload.email !== 'string' || !payload.email.includes('@')) {
      return { ok: false, status: 403, error: 'Verified email address is required for Google sign-in.' };
    }
    if (payload.email_verified !== true) {
      return { ok: false, status: 403, error: 'Google account email must be verified before access is granted.' };
    }
    const provider = 'google.com';

    verifiedClaims = {
      uid: payload.sub,
      email: payload.email,
      emailVerified: true,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      provider,
    };
  }

  if (!verifiedClaims.emailVerified) {
    return {
      ok: false,
      status: 403,
      error: 'Google account email must be verified before backend access is granted.',
    };
  }

  const normalizedEmail = verifiedClaims.email.trim().toLowerCase();
  const isBootstrappedAdmin = normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL;
  const userId = sanitizeGoogleUserId(normalizedEmail, verifiedClaims.uid);
  const nowIso = new Date().toISOString();

  let account = accountsByUserId.get(userId);
  if (account && account.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: 'This workspace account is suspended. Contact a Store Manager or Fraud Analyst.',
    };
  }

  if (!account) {
    const role: UserRole = isBootstrappedAdmin ? 'fraud_analyst' : 'merchant_user';
    account = {
      uid: verifiedClaims.uid,
      userId,
      displayName: (verifiedClaims.name?.trim() || userId).slice(0, 60),
      role,
      scopes: getScopesForRole(role),
      storeId: '',
      status: 'active',
      authSource: 'google',
      email: verifiedClaims.email,
      isAdmin: isBootstrappedAdmin,
      verificationStatus: isBootstrappedAdmin ? 'verified' : 'pending_verification',
      verifiedAt: isBootstrappedAdmin ? nowIso : null,
      verifiedBy: isBootstrappedAdmin ? 'google_id_token_rs256' : null,
      mfaEnabled: false,
      mfaSecret: null,
      mfaPendingSecret: null,
      mfaLastUsedStep: null,
      mfaRecoveryHashes: [],
      passwordSalt: '',
      passwordHash: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    accountsByUserId.set(userId, account);
  } else {
    account.uid = verifiedClaims.uid;
    account.authSource = 'google';
    account.email = verifiedClaims.email;
    account.isAdmin = isBootstrappedAdmin || account.isAdmin;
    if (isBootstrappedAdmin) {
      if (account.role !== 'fraud_analyst') {
        account.role = 'fraud_analyst';
        account.scopes = getScopesForRole('fraud_analyst');
      }
      account.verificationStatus = 'verified';
      account.verifiedAt = account.verifiedAt ?? nowIso;
      account.verifiedBy = account.verifiedBy ?? 'google_id_token_rs256';
    }
    account.updatedAt = nowIso;
  }

  // Non-admin merchants and users must be explicitly verified by muqadaskhan.dev@gmail.com before sign-in
  if (!isBootstrappedAdmin && account.verificationStatus !== 'verified') {
    recordRbacAudit({
      actorUid: account.uid,
      actorUserId: account.userId,
      actorRole: account.role,
      action: 'verification_denied',
      targetId: account.userId,
      summary: `Redirected unverified merchant/user login (${account.userId}) for administrator verification`,
    });
    return {
      ok: false,
      status: 403,
      error: 'Merchant and user login requires administrator verification.',
      verificationRequired: true,
      verificationEmail: VERIFICATION_ADMIN_EMAIL,
    };
  }

  const mfaRequired = isMfaRequiredForAccount(account);
  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'google_session_verified',
    targetId: account.userId,
    summary: `Backend verified Google RS256 ID token for ${account.userId} (${ROLE_DEFINITIONS[account.role].label})${mfaRequired ? ' [MFA required]' : ''}`,
  });

  // Always start Google session with mfa=false; MFA enrollment/verification upgrades the session to mfa=true
  const { token, expiresAt } = signSessionToken(account, false);
  return {
    ok: true,
    user: toPublicUser(account, false),
    token,
    expiresAt,
    mfaRequired,
    mfaVerified: false,
  };
}

export function authenticateBearerToken(
  token: string | null,
  options?: { allowPendingMfa?: boolean }
): AuthenticatedUser | null {
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  const account = accountsByUserId.get(payload.sub);
  if (
    !account ||
    account.uid !== payload.uid ||
    account.status !== 'active' ||
    account.verificationStatus !== 'verified'
  ) {
    return null;
  }
  const mfaRequired = isMfaRequiredForAccount(account);
  if (mfaRequired && !payload.mfa && !options?.allowPendingMfa) {
    return null;
  }
  return toPublicUser(account, payload.mfa);
}

export function revokeBearerToken(token: string | null): boolean {
  if (!token) return false;
  const payload = verifySessionToken(token);
  if (!payload) return false;
  revokedTokenIds.set(payload.jti, payload.exp);
  return true;
}

export function listVisibleAccounts(actor: AuthenticatedUser): AuthenticatedUser[] {
  // Only operational staff (or people who manage users) see the whole team. A merchant account sees only itself.
  if (hasPermission(actor.role, 'rbac:manage_users') || isExemptOperationalRole(actor.role)) {
    return Array.from(accountsByUserId.values())
      .map((acc) => toPublicUser(acc, acc.userId === actor.userId ? Boolean(actor.mfaVerified) : false))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const own = accountsByUserId.get(actor.userId);
  return own ? [toPublicUser(own, Boolean(actor.mfaVerified))] : [];
}

export function updateAccountRoleOrStatus(params: {
  actor: AuthenticatedUser;
  targetUserId: string;
  role?: unknown;
  status?: unknown;
}):
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; status: number; error: string } {
  if (!isMfaVerifiedActor(params.actor) || params.actor.mfaVerified !== true) {
    return {
      ok: false,
      status: 403,
      error: 'MFA verification is required to modify team roles or account status.',
    };
  }
  if (!isPlatformAdminActor(params.actor)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Only the Platform Administrator can modify team roles or account status.',
    };
  }

  const normalizedTarget = normalizeUserId(params.targetUserId);
  const target = accountsByUserId.get(normalizedTarget);
  if (!target) {
    return { ok: false, status: 404, error: 'Target user account not found.' };
  }

  const nextRole: UserRole =
    params.role !== undefined ? (isValidRole(params.role) ? params.role : target.role) : target.role;
  if (params.role !== undefined && !isValidRole(params.role)) {
    return { ok: false, status: 400, error: 'Invalid role value.' };
  }

  const nextStatus: AccountStatus =
    params.status !== undefined
      ? isValidAccountStatus(params.status)
        ? params.status
        : target.status
      : target.status;
  if (params.status !== undefined && !isValidAccountStatus(params.status)) {
    return { ok: false, status: 400, error: 'Invalid account status.' };
  }

  if (target.userId === params.actor.userId && nextStatus === 'suspended') {
    return { ok: false, status: 400, error: 'You cannot suspend your own active account.' };
  }

  const previousRole = target.role;
  const previousStatus = target.status;
  target.role = nextRole;
  target.scopes = getScopesForRole(nextRole);
  target.status = nextStatus;
  target.updatedAt = new Date().toISOString();

  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'role_updated',
    targetId: target.userId,
    summary: `Updated ${target.userId}: role ${previousRole} -> ${nextRole}, status ${previousStatus} -> ${nextStatus}`,
  });

  return { ok: true, user: toPublicUser(target, target.userId === params.actor.userId) };
}

export function createMerchantOnboarding(params: {
  actor: AuthenticatedUser;
  merchantName: string;
  storeDomain: string;
  platform: unknown;
  requestedScopes?: unknown;
}):
  | { ok: true; onboarding: MerchantOnboardingRecord }
  | { ok: false; status: number; error: string } {
  // Enforce backend verification + MFA + Merchant Admin authorization on onboarding
  if (!isMfaVerifiedActor(params.actor) || params.actor.mfaVerified !== true) {
    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'mfa_denied',
      targetId: (params.storeDomain ?? 'merchant').trim().toLowerCase(),
      summary: `Blocked merchant onboarding "${params.merchantName}": MFA-verified admin session required`,
    });
    return {
      ok: false,
      status: 403,
      error: 'MFA verification is required before onboarding a merchant.',
    };
  }

  if (!isPlatformAdminActor(params.actor)) {
    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'scope_denied',
      targetId: (params.storeDomain ?? 'merchant').trim().toLowerCase(),
      summary: `Blocked merchant onboarding "${params.merchantName}": only the Platform Administrator may onboard merchants`,
    });
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Only the MFA-verified Platform Administrator can onboard merchants.',
    };
  }

  if (merchantOnboardings.length >= MAX_MERCHANT_ONBOARDINGS) {
    return { ok: false, status: 429, error: 'Maximum onboarded merchant limit reached.' };
  }

  const cleanName = (params.merchantName ?? '').trim();
  if (cleanName.length < MERCHANT_NAME_MIN_LEN || cleanName.length > MERCHANT_NAME_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      error: `Merchant name must be between ${MERCHANT_NAME_MIN_LEN} and ${MERCHANT_NAME_MAX_LEN} characters.`,
    };
  }

  const cleanDomain = (params.storeDomain ?? '').trim().toLowerCase();
  if (
    cleanDomain.length < STORE_DOMAIN_MIN_LEN ||
    cleanDomain.length > STORE_DOMAIN_MAX_LEN ||
    !STORE_DOMAIN_REGEX.test(cleanDomain)
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Store domain must be 3–120 valid domain characters (letters, numbers, dots, hyphens).',
    };
  }

  const platform =
    typeof params.platform === 'string' &&
    ALLOWED_MERCHANT_PLATFORMS.has(params.platform as MerchantOnboardingRecord['platform'])
      ? (params.platform as MerchantOnboardingRecord['platform'])
      : null;
  if (!platform) {
    return {
      ok: false,
      status: 400,
      error: 'Select a valid merchant platform (shopify, loop, narvar, pos_store, or custom).',
    };
  }

  // Strictly enforce only_request, read_orders, read_customers, read_returns, read_users
  const scopeCheck = enforceMerchantOnboardingScopes(params.requestedScopes);
  if (!scopeCheck.ok) {
    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'scope_denied',
      targetId: cleanDomain,
      summary: `Merchant onboarding "${cleanName}" blocked: ${scopeCheck.error}`,
    });
    return { ok: false, status: 403, error: scopeCheck.error };
  }

  const record: MerchantOnboardingRecord = {
    onboardingId: `mch_${crypto.randomBytes(6).toString('hex')}`,
    merchantName: cleanName,
    storeDomain: cleanDomain,
    platform,
    scopes: scopeCheck.scopes,
    createdByUserId: params.actor.userId,
    createdByRole: params.actor.role,
    status: 'active',
    createdAt: new Date().toISOString(),
  };

  merchantOnboardings.unshift(record);

  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'merchant_onboarded',
    targetId: record.onboardingId,
    summary: `MFA-verified onboarding of merchant "${cleanName}" (${cleanDomain}) with enforced scopes: ${record.scopes.join(', ')}`,
  });

  return { ok: true, onboarding: record };
}

export function listMerchantOnboardings(actor: AuthenticatedUser): MerchantOnboardingRecord[] {
  if (isPlatformAdminActor(actor)) {
    return [...merchantOnboardings];
  }
  return merchantOnboardings.filter((m) => m.createdByUserId === actor.userId);
}

export function listVisibleRbacAudit(actor: AuthenticatedUser): RbacAuditRecord[] {
  if (isPlatformAdminActor(actor)) {
    return rbacAuditLog.slice(0, 100);
  }
  return rbacAuditLog.filter((evt) => evt.actorUserId === actor.userId).slice(0, 50);
}

export function authorizePermission(
  user: AuthenticatedUser | null,
  permission: RbacPermission
): boolean {
  if (!isMfaVerifiedActor(user)) return false;
  if (MUTATION_PERMISSIONS.has(permission)) {
    return isPlatformAdminActor(user);
  }
  return hasPermission(user!.role, permission);
}

function hashPollSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

function generateQrConfirmCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += QR_CODE_ALPHABET[bytes[i] % QR_CODE_ALPHABET.length];
  }
  return code;
}

function pruneExpiredQrSessions(nowMs: number): void {
  for (const [id, session] of qrAuthSessions.entries()) {
    if (nowMs >= session.expiresAtMs) {
      qrAuthSessions.delete(id);
    }
  }
  while (qrAuthSessions.size >= MAX_QR_SESSIONS) {
    const oldestKey = qrAuthSessions.keys().next().value;
    if (!oldestKey) break;
    qrAuthSessions.delete(oldestKey);
  }
}

export function createQrAuthSession(params?: { requesterIp?: string }): {
  sessionId: string;
  pollSecret: string;
  confirmCode: string;
  expiresAt: string;
  ttlSeconds: number;
} {
  const now = Date.now();
  pruneExpiredQrSessions(now);

  const sessionId = crypto.randomBytes(16).toString('base64url');
  const pollSecret = crypto.randomBytes(24).toString('base64url');
  const confirmCode = generateQrConfirmCode();
  const expiresAtMs = now + QR_SESSION_TTL_MS;

  qrAuthSessions.set(sessionId, {
    sessionId,
    pollSecretHash: hashPollSecret(pollSecret),
    confirmCode,
    requesterIp: (params?.requesterIp ?? 'unknown').slice(0, 64),
    status: 'pending',
    approvedUserId: null,
    approvedMfaVerified: false,
    createdAtMs: now,
    expiresAtMs,
  });

  return {
    sessionId,
    pollSecret,
    confirmCode,
    expiresAt: new Date(expiresAtMs).toISOString(),
    ttlSeconds: Math.floor(QR_SESSION_TTL_MS / 1000),
  };
}

export function pollQrAuthSession(params: {
  sessionId: string;
  pollSecret: string;
}):
  | { ok: true; status: 'pending'; expiresAt: string }
  | { ok: true; status: 'expired' }
  | { ok: true; status: 'rejected' }
  | {
      ok: true;
      status: 'approved';
      user: AuthenticatedUser;
      token: string;
      expiresAt: string;
      mfaRequired: boolean;
      mfaVerified: boolean;
    }
  | { ok: false; status: number; error: string } {
  const sessionId = (params.sessionId ?? '').trim();
  const pollSecret = (params.pollSecret ?? '').trim();
  if (!QR_SESSION_ID_REGEX.test(sessionId) || pollSecret.length < 16 || pollSecret.length > 128) {
    return { ok: false, status: 400, error: 'Invalid QR authentication session parameters.' };
  }

  const session = qrAuthSessions.get(sessionId);
  if (!session) {
    return { ok: true, status: 'expired' };
  }

  const providedHash = hashPollSecret(pollSecret);
  if (!timingSafeCompareStrings(providedHash, session.pollSecretHash)) {
    return { ok: false, status: 401, error: 'Unauthorized QR session poll secret.' };
  }

  if (Date.now() >= session.expiresAtMs) {
    qrAuthSessions.delete(sessionId);
    return { ok: true, status: 'expired' };
  }

  if (session.status === 'rejected') {
    qrAuthSessions.delete(sessionId);
    return { ok: true, status: 'rejected' };
  }

  if (session.status === 'pending') {
    return {
      ok: true,
      status: 'pending',
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    };
  }

  // Single-use atomic consumption on approval
  qrAuthSessions.delete(sessionId);
  if (!session.approvedUserId) {
    return { ok: true, status: 'expired' };
  }

  const account = accountsByUserId.get(session.approvedUserId);
  if (
    !account ||
    account.status !== 'active' ||
    account.verificationStatus !== 'verified'
  ) {
    return { ok: true, status: 'rejected' };
  }

  const mfaRequired = isMfaRequiredForAccount(account);
  const mfaVerified = session.approvedMfaVerified;
  const { token, expiresAt } = signSessionToken(account, mfaVerified);

  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'sign_in',
    targetId: account.userId,
    summary: `Completed cross-device QR authentication sign-in for ${account.userId}`,
  });

  return {
    ok: true,
    status: 'approved',
    user: toPublicUser(account, mfaVerified),
    token,
    expiresAt,
    mfaRequired,
    mfaVerified,
  };
}

export function approveQrAuthSession(params: {
  actor: AuthenticatedUser;
  sessionId: string;
  confirmCode: string;
}):
  | { ok: true; sessionId: string; approvedBy: string }
  | { ok: false; status: number; error: string } {
  if (!isMfaVerifiedActor(params.actor)) {
    return {
      ok: false,
      status: 403,
      error: 'A verified, MFA-authenticated session is required to approve QR sign-in.',
    };
  }

  const sessionId = (params.sessionId ?? '').trim();
  const confirmCode = (params.confirmCode ?? '').trim().toUpperCase();
  if (!QR_SESSION_ID_REGEX.test(sessionId)) {
    return { ok: false, status: 400, error: 'Invalid QR sign-in session ID.' };
  }
  if (!QR_CONFIRM_CODE_REGEX.test(confirmCode)) {
    return { ok: false, status: 400, error: 'Verification code must be 6 alphanumeric characters.' };
  }

  const session = qrAuthSessions.get(sessionId);
  if (!session || Date.now() >= session.expiresAtMs) {
    if (session) qrAuthSessions.delete(sessionId);
    return { ok: false, status: 410, error: 'This QR sign-in code has expired. Refresh the QR code and try again.' };
  }

  if (session.status !== 'pending') {
    return { ok: false, status: 409, error: 'This QR sign-in request has already been processed.' };
  }

  if (!timingSafeCompareStrings(confirmCode, session.confirmCode)) {
    return { ok: false, status: 400, error: 'Verification code does not match the requesting browser.' };
  }

  const account = accountsByUserId.get(params.actor.userId);
  if (!account || account.status !== 'active' || account.verificationStatus !== 'verified') {
    return { ok: false, status: 403, error: 'Approving account is not active or verified.' };
  }

  session.status = 'approved';
  session.approvedUserId = account.userId;
  session.approvedMfaVerified = Boolean(params.actor.mfaVerified);

  return { ok: true, sessionId, approvedBy: account.userId };
}

export function approveQrAuthByConfirmCode(params: {
  actor: AuthenticatedUser;
  confirmCode: string;
}):
  | { ok: true; sessionId: string; approvedBy: string }
  | { ok: false; status: number; error: string } {
  if (!isMfaVerifiedActor(params.actor)) {
    return {
      ok: false,
      status: 403,
      error: 'A verified, MFA-authenticated session is required to approve QR sign-in.',
    };
  }

  const confirmCode = (params.confirmCode ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!QR_CONFIRM_CODE_REGEX.test(confirmCode)) {
    return { ok: false, status: 400, error: 'Enter the 6-character verification code shown under the QR code.' };
  }

  const now = Date.now();
  pruneExpiredQrSessions(now);

  let matched: QrAuthSession | null = null;
  for (const session of qrAuthSessions.values()) {
    if (
      session.status === 'pending' &&
      now < session.expiresAtMs &&
      timingSafeCompareStrings(confirmCode, session.confirmCode)
    ) {
      matched = session;
      break;
    }
  }

  if (!matched) {
    return {
      ok: false,
      status: 404,
      error: 'No active QR sign-in matches that 6-character code. Refresh the QR code and try again.',
    };
  }

  const account = accountsByUserId.get(params.actor.userId);
  if (!account || account.status !== 'active' || account.verificationStatus !== 'verified') {
    return { ok: false, status: 403, error: 'Approving account is not active or verified.' };
  }

  matched.status = 'approved';
  matched.approvedUserId = account.userId;
  matched.approvedMfaVerified = Boolean(params.actor.mfaVerified);

  return { ok: true, sessionId: matched.sessionId, approvedBy: account.userId };
}

export function rejectQrAuthSession(params: {
  actor: AuthenticatedUser;
  sessionId: string;
}):
  | { ok: true; sessionId: string }
  | { ok: false; status: number; error: string } {
  if (!isMfaVerifiedActor(params.actor)) {
    return { ok: false, status: 403, error: 'Verified session required to deny QR sign-in.' };
  }
  const sessionId = (params.sessionId ?? '').trim();
  if (!QR_SESSION_ID_REGEX.test(sessionId)) {
    return { ok: false, status: 400, error: 'Invalid QR sign-in session ID.' };
  }
  const session = qrAuthSessions.get(sessionId);
  if (session && session.status === 'pending') {
    session.status = 'rejected';
  }
  return { ok: true, sessionId };
}

export function resetRbacStoreForTests(): void {
  accountsByUserId.clear();
  merchantOnboardings.length = 0;
  revokedTokenIds.clear();
  issuedChallengeNonces.clear();
  consumedChallengeNonces.clear();
  qrAuthSessions.clear();
  authRateBuckets.clear();
  rbacAuditLog.length = 0;
  auditSeq = 0;
  claimedAdminKeySalt = null;
  claimedAdminKeyHash = null;
  claimedAdminKeyAt = null;
  googleCertCache = null;
}

// =========================================================================
// DATABASE PERSISTENCE (accounts, sessions, audit trail). See db.ts.
// =========================================================================
export function registerAuthPersistence(): void {
  registerCollection<StoredAccount>({
    table: 'accounts',
    id: (a) => a.userId,
    extraColumns: ['uid', 'email', 'role', 'status'],
    extra: (a) => [a.uid, a.email ?? null, a.role, a.status],
    serialize: (a) => ({
      ...a,
      mfaSecret: encryptField(a.mfaSecret),
      mfaPendingSecret: encryptField(a.mfaPendingSecret),
    }),
    deserialize: (d: StoredAccount) => ({
      ...d,
      mfaSecret: decryptField(d.mfaSecret),
      mfaPendingSecret: decryptField(d.mfaPendingSecret),
    }),
    read: () => Array.from(accountsByUserId.values()),
    hydrate: (rows) => {
      accountsByUserId.clear();
      for (const a of rows) accountsByUserId.set(a.userId, a);
    },
    orderBy: 'seq ASC',
  });

  registerCollection<MerchantOnboardingRecord>({
    table: 'merchant_onboardings',
    id: (m) => m.onboardingId,
    read: () => merchantOnboardings,
    hydrate: (rows) => {
      merchantOnboardings.length = 0;
      merchantOnboardings.push(...rows);
    },
  });

  registerCollection<RbacAuditRecord>({
    table: 'rbac_audit',
    id: (r) => r.eventId,
    extraColumns: ['actor_user_id', 'action'],
    extra: (r) => [r.actorUserId, r.action],
    immutable: true,
    read: () => rbacAuditLog,
    hydrate: (rows) => {
      rbacAuditLog.length = 0;
      rbacAuditLog.push(...rows.slice(0, MAX_RBAC_AUDIT_EVENTS));
      auditSeq = rows.length;
    },
    loadLimit: MAX_RBAC_AUDIT_EVENTS,
  });

  // Signed-out sessions stay refused after a restart, until they would have expired.
  registerCollection<{ jti: string; exp: number }>({
    table: 'revoked_tokens',
    id: (t) => t.jti,
    extraColumns: ['expires_at'],
    extra: (t) => [new Date(t.exp).toISOString()],
    immutable: true,
    read: () => {
      const now = Date.now();
      for (const [jti, exp] of revokedTokenIds) if (exp < now) revokedTokenIds.delete(jti);
      return Array.from(revokedTokenIds, ([jti, exp]) => ({ jti, exp }));
    },
    hydrate: (rows) => {
      revokedTokenIds.clear();
      const now = Date.now();
      for (const t of rows) if (t.exp >= now) revokedTokenIds.set(t.jti, t.exp);
    },
  });

  registerValue<{ salt: string; hash: string; at: string | null }>({
    key: 'claimed_admin_key',
    read: () =>
      claimedAdminKeySalt && claimedAdminKeyHash
        ? { salt: claimedAdminKeySalt, hash: claimedAdminKeyHash, at: claimedAdminKeyAt }
        : null,
    hydrate: (v) => {
      claimedAdminKeySalt = v.salt;
      claimedAdminKeyHash = v.hash;
      claimedAdminKeyAt = v.at;
    },
  });

  // Session signing secret: generated once and kept in the database unless
  // AUTH_SESSION_SECRET is set.
  registerValue<{ secretHex: string }>({
    key: 'session_secret',
    read: () =>
      CONFIGURED_SESSION_SECRET ? null : { secretHex: SESSION_SIGNING_SECRET.toString('hex') },
    hydrate: (v) => {
      if (!CONFIGURED_SESSION_SECRET && /^[0-9a-f]{64}$/.test(v.secretHex)) {
        SESSION_SIGNING_SECRET = Buffer.from(v.secretHex, 'hex');
      }
    },
  });
}
