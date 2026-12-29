import crypto from 'node:crypto';
import { log, recordFailedSignIn } from './logger.ts';
import { registerCollection, registerValue } from './db.ts';
import { getAppBaseUrl, isMailConfigured, renderEmailHtml, sendEmail } from './mailer.ts';
import { checkPasswordLocally } from './passwordPolicy.ts';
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
  ALL_USER_ROLES,
  MUTATION_PERMISSIONS,
  NEVER_GRANTED_PERMISSIONS,
  PERMISSION_CATALOG,
  getDefaultRolePermissions,
  getRolePermissionOverrides,
  getRolePermissions,
  isEditablePermission,
  setRolePermissionOverrides,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  ROLE_DEFINITIONS,
  TEAM_ASSIGNABLE_ROLES,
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
  isValidEmail,
  isValidRole,
  normalizeEmail,
  normalizeUserId,
  validateRegistrationFields,
} from '../engine/rbac.ts';

interface StoredRecoveryHash {
  salt: string;
  hash: string;
}

interface StoredAccount {
  /** Signed up alone and has not opened the emailed confirmation link yet. */
  emailUnconfirmed?: boolean;
  emailConfirmHash?: string;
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
  /** Hash settings used for the password: 1 = original, 2 = stronger (AUTH-07). Upgraded at next sign-in. */
  passwordKdf?: number;
  /** The next sign-in must set a new password first (admin-chosen or weak password). */
  mustChangePassword?: boolean;
  /** Sessions issued before this time are refused (set when the password changes). */
  passwordChangedAtMs?: number;
  /** The administrator ended all sessions of this user at this time; older sessions are refused. */
  sessionsRevokedAtMs?: number;
  /** Wrong 6-digit codes in a row (from anywhere); after MAX_MFA_FAILURES code entry locks for a while. */
  mfaFailures?: number;
  mfaLockedUntilMs?: number;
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

interface InvitationRecord {
  /** SHA-256 of the one-time token (the token itself is never stored). */
  id: string;
  email: string;
  /** The User ID the administrator chose for this person (older invitations have none). */
  userId?: string;
  role: UserRole;
  storeId: string;
  displayName: string;
  createdBy: string;
  createdAt: string;
  expiresAtMs: number;
  /** Wrong tries to use this invitation; it is cancelled after MAX_INVITATION_ATTEMPTS. */
  attempts: number;
  usedAt: string | null;
  usedBy: string | null;
  revokedAt: string | null;
}

interface PasswordResetRecord {
  /** SHA-256 of the one-time token. */
  id: string;
  userId: string;
  purpose: 'forgot' | 'admin_reset' | 'change_required';
  createdAt: string;
  expiresAtMs: number;
  usedAt: string | null;
}

// Sessions last 4 hours by default (SESSION_TTL_HOURS, 1 to 12).
const SESSION_TTL_MS = (() => {
  const hours = Number(process.env.SESSION_TTL_HOURS);
  return (Number.isFinite(hours) && hours >= 1 && hours <= 12 ? hours : 4) * 60 * 60 * 1000;
})();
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
const MAX_ACCOUNTS = 2000;
/** Self sign-ups waiting for approval at one time; more are refused until the administrator catches up. */
const MAX_PENDING_ACCOUNTS = Math.max(1, Number(process.env.MAX_PENDING_ACCOUNTS) || 50);
/** A sign-up nobody approved is removed after this many days. */
const PENDING_ACCOUNT_TTL_DAYS = 7;
const MAX_MERCHANT_ONBOARDINGS = 200;
const MAX_RBAC_AUDIT_EVENTS = 300;
const MAX_CONSUMED_CHALLENGES = 2000;
const SCRYPT_KEYLEN = 64;
const MAX_FAILED_LOGINS = 5; // wrong passwords from one address before the account locks for that address
const MAX_MFA_FAILURES = 5; // wrong 6-digit codes before code entry locks for the account
const MAX_FAILED_LOGINS_ACCOUNT = 25; // wrong passwords from all addresses together before the account locks for everyone
const LOGIN_LOCK_MS = 15 * 60_000;
const MAX_FAILED_LOGINS_PER_IP = 20; // wrong passwords from one address before it is blocked
const IP_FAILURE_WINDOW_MS = 15 * 60_000;
const INVITATION_TTL_MS = 72 * 60 * 60_000; // 3 days
const RESET_TTL_MS = 30 * 60_000;
const CHANGE_REQUIRED_TTL_MS = 15 * 60_000;
const MAX_INVITATION_ATTEMPTS = 5;
const MAX_INVITATIONS = 2000;
/** Pending invitations one shop may have at once, so one shop cannot use up everyone's allowance. */
const MAX_INVITATIONS_PER_SHOP = Math.max(1, Number(process.env.MAX_INVITATIONS_PER_SHOP) || 50);
const MAX_PASSWORD_RESETS = 500;
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_MAX_REQUESTS = 30;
// The platform administrators' Google emails, set in .env (ADMIN_EMAIL). Several are allowed,
// separated by commas: ADMIN_EMAIL=first@example.com,second@example.com
export const ADMIN_EMAILS: readonly string[] = Array.from(
  new Set(
    (process.env.ADMIN_EMAIL ?? '')
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
  )
);
if (ADMIN_EMAILS.length === 0) {
  console.warn('[auth] ADMIN_EMAIL is not set: nobody can sign in as the platform administrator.');
}
/** The first administrator is the contact address shown to people. */
export const VERIFICATION_ADMIN_EMAIL = ADMIN_EMAILS[0] ?? '';
/** Every administrator, for alert emails (one message to all of them). */
export const ALL_ADMIN_EMAILS_TO = ADMIN_EMAILS.join(', ');

/** Administrators sign in with Google only. No password, invitation or reset can ever exist for their addresses. */
function isSuperAdminEmail(email: string | undefined | null): boolean {
  return Boolean(email && ADMIN_EMAILS.includes(email.trim().toLowerCase()));
}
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

// Signing secret: AUTH_SESSION_SECRET is REQUIRED (at least 32 characters). Every server that uses
// the same value accepts the same sessions, and a restart never signs anyone out.
const MIN_SESSION_SECRET_LENGTH = 32;
const CONFIGURED_SESSION_SECRET: Buffer | null = (() => {
  const configured = process.env.AUTH_SESSION_SECRET?.trim();
  if (configured && configured.length >= MIN_SESSION_SECRET_LENGTH) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  return null;
})();

/** Call at start-up. The server will not start without a session secret. */
export function assertSessionSecretConfigured(): void {
  if (!CONFIGURED_SESSION_SECRET) {
    throw new Error(
      `AUTH_SESSION_SECRET is required and must be at least ${MIN_SESSION_SECRET_LENGTH} characters. ` +
        'Create one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
    );
  }
}
const SESSION_SIGNING_SECRET: Buffer = CONFIGURED_SESSION_SECRET ?? Buffer.alloc(32); // never used: start-up stops first

const accountsByUserId = new Map<string, StoredAccount>();
const merchantOnboardings: MerchantOnboardingRecord[] = [];
const revokedTokenIds = new Map<string, number>(); // session id (jti) -> expiry (ms)
const issuedChallengeNonces = new Map<string, number>(); // nonce -> expMs
const consumedChallengeNonces = new Set<string>();
const qrAuthSessions = new Map<string, QrAuthSession>();
const authRateBuckets = new Map<string, number[]>();
const rbacAuditLog: RbacAuditRecord[] = [];
let auditSeq = 0;

const invitations = new Map<string, InvitationRecord>();
const passwordResets = new Map<string, PasswordResetRecord>();
const ipFailures = new Map<string, { count: number; firstAtMs: number; blockedUntilMs: number }>();
/** Wrong passwords for one account from one address (key: userId|address). */
const accountIpFailures = new Map<string, { count: number; lockedUntilMs: number }>();
const adminEmailSentAt = new Map<string, number>();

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

// Password hashing (scrypt). Version 1 = Node's default cost (N=16384); version 2 = N=32768 (AUTH-07).
// Older accounts keep working and are upgraded to version 2 the next time they sign in.
const PASSWORD_KDF_CURRENT = 2;

function scryptFor(password: string, saltHex: string, version: number): Buffer {
  if (version >= 2) {
    return crypto.scryptSync(password, saltHex, SCRYPT_KEYLEN, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  }
  return crypto.scryptSync(password, saltHex, SCRYPT_KEYLEN);
}

function hashPassword(password: string, saltHex: string, version = PASSWORD_KDF_CURRENT): string {
  return scryptFor(password, saltHex, version).toString('hex');
}

function verifyPassword(password: string, saltHex: string, expectedHashHex: string, version = 1): boolean {
  try {
    const derived = scryptFor(password, saltHex, version);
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

/** Emails that may receive a shop's reports: that shop's active, approved people, and the administrators. */
export function shopTeamEmails(shopId: string): Set<string> {
  const shop = shopId.trim().toLowerCase();
  const out = new Set<string>(ADMIN_EMAILS.map((e) => e.toLowerCase()));
  for (const a of accountsByUserId.values()) {
    if ((a.storeId ?? '').trim().toLowerCase() !== shop || a.status !== 'active') continue;
    if (a.verificationStatus !== 'verified' || a.emailUnconfirmed) continue;
    const e = (a.email ?? '').trim().toLowerCase();
    if (e) out.add(e);
  }
  return out;
}

/** Accounts that signed up alone and are still waiting for the administrator's approval. */
export function countPendingAccounts(): number {
  let n = 0;
  for (const a of accountsByUserId.values()) if (!a.isAdmin && a.verificationStatus === 'pending_verification') n += 1;
  return n;
}

/**
 * Removes sign-ups nobody approved within PENDING_ACCOUNT_TTL_DAYS, so junk sign-ups do not pile up.
 * An account that was ever approved, or that has done anything, is never removed here.
 */
export function purgeStalePendingAccounts(nowMs = Date.now()): number {
  const cutoff = nowMs - PENDING_ACCOUNT_TTL_DAYS * 86_400_000;
  const setupOnly = new Set(['account_created', 'verification_challenge_issued']);
  let removed = 0;
  for (const a of Array.from(accountsByUserId.values())) {
    if (a.isAdmin || a.verificationStatus !== 'pending_verification') continue;
    const created = Date.parse(a.createdAt);
    if (!Number.isFinite(created) || created > cutoff) continue;
    if (rbacAuditLog.some((e) => e.actorUserId === a.userId && !setupOnly.has(e.action))) continue;
    accountsByUserId.delete(a.userId);
    removed += 1;
    recordRbacAudit({
      actorUid: 'system',
      actorUserId: 'system',
      actorRole: a.role,
      action: 'account_deleted',
      targetId: a.userId,
      summary: `Removed sign-up ${a.userId}: not approved within ${PENDING_ACCOUNT_TTL_DAYS} days`,
    });
  }
  return removed;
}

/**
 * The email a shop's customers should answer to: the shop's oldest active, confirmed account that
 * manages the team (the owner), else null. Never an administrator's address.
 */
export function shopContactEmail(shopId: string | null | undefined): string | null {
  const shop = (shopId ?? '').trim().toLowerCase();
  if (!shop) return null;
  const owners = Array.from(accountsByUserId.values())
    .filter(
      (a) =>
        (a.storeId ?? '').trim().toLowerCase() === shop &&
        a.status === 'active' &&
        !a.isAdmin &&
        !a.emailUnconfirmed &&
        hasPermission(a.role, 'team:manage') &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((a.email ?? '').trim())
    )
    .sort((x, y) => x.createdAt.localeCompare(y.createdAt));
  return owners[0]?.email?.trim() ?? null;
}

// ---- Team management by Store Managers ("Manage team" permission) -----------------------------

/** A Store Manager (or a role given "Manage team") who manages the people of their own shop only. */
export function isTeamManagerActor(actor: AuthenticatedUser | null | undefined): boolean {
  return Boolean(
    actor &&
      !isPlatformAdminActor(actor) &&
      isMfaVerifiedActor(actor) &&
      actor.mfaVerified === true &&
      (actor.storeId || '').trim() &&
      hasPermission(actor.role, 'team:manage')
  );
}

function sameShop(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a || '').trim().toLowerCase();
  return Boolean(x) && x === (b || '').trim().toLowerCase();
}

/** Why a team manager may not act on this account, or null when they may. */
function teamTargetError(actor: AuthenticatedUser, target: StoredAccount): string | null {
  if (target.userId === actor.userId) return 'You cannot change your own account here.';
  if (target.isAdmin || isSuperAdminEmail(target.email)) return 'Administrator accounts cannot be managed here.';
  if (!sameShop(target.storeId, actor.storeId)) return 'You can only manage people in your own shop.';
  if (!TEAM_ASSIGNABLE_ROLES.includes(target.role)) return 'Only the administrator can manage Store Managers.';
  return null;
}

function teamRoleError(role: unknown): string | null {
  if (role === undefined) return null;
  return isValidRole(role) && TEAM_ASSIGNABLE_ROLES.includes(role)
    ? null
    : `You can give these roles only: ${TEAM_ASSIGNABLE_ROLES.map((r) => ROLE_DEFINITIONS[r].label).join(', ')}.`;
}

function teamShopError(actor: AuthenticatedUser, storeId: unknown): string | null {
  if (storeId === undefined) return null;
  return typeof storeId === 'string' && sameShop(storeId, actor.storeId) ? null : 'You can only add people to your own shop.';
}

/** Who did it, for the audit trail. */
function actorLabel(actor: AuthenticatedUser): string {
  return isPlatformAdminActor(actor) ? `Administrator ${actor.userId}` : `Store Manager ${actor.userId}`;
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
  // Sign-in also accepts an email address (AUTH-05); registration needs a real User ID.
  const looksLikeEmail = action === 'login' && isValidEmail(normalizedUserId);
  if (
    !looksLikeEmail &&
    (normalizedUserId.length < USER_ID_MIN_LEN ||
      normalizedUserId.length > USER_ID_MAX_LEN ||
      !USER_ID_REGEX.test(normalizedUserId))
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
  // CODE-02: every sign-in, admin action and security event is also written to the structured log.
  log.info('audit', {
    audit_event: record.action,
    actor: record.actorUserId,
    actor_role: record.actorRole,
    target: record.targetId,
    summary: record.summary,
  });
  rbacAuditLog.unshift(record);
  if (rbacAuditLog.length > MAX_RBAC_AUDIT_EVENTS) {
    rbacAuditLog.length = MAX_RBAC_AUDIT_EVENTS;
  }
  return record;
}


// =========================================================================
// Account helpers: lookup by email, admin alerts, new-account builder
// =========================================================================

function findAccountByEmail(emailRaw: string): StoredAccount | undefined {
  const email = normalizeEmail(emailRaw);
  if (!email) return undefined;
  for (const account of accountsByUserId.values()) {
    if (account.email && normalizeEmail(account.email) === email) return account;
  }
  return undefined;
}

/** Sign-in accepts a User ID or an email address (AUTH-05). */
function findAccountByIdentifier(identifierRaw: string): StoredAccount | undefined {
  const identifier = normalizeUserId(identifierRaw ?? '');
  if (!identifier) return undefined;
  if (identifier.includes('@')) return findAccountByEmail(identifier);
  return accountsByUserId.get(identifier);
}

/**
 * Emails the Platform Administrator about something that needs attention.
 * At most one email per kind every 10 minutes, so an attack cannot flood the inbox.
 * The same events are always visible in the app (see listAdminAlerts).
 */
function notifyAdmin(kind: string, subject: string, lines: string[]): void {
  if (ADMIN_EMAILS.length === 0) return;
  const now = Date.now();
  const last = adminEmailSentAt.get(kind) ?? 0;
  if (now - last < 10 * 60_000) return;
  adminEmailSentAt.set(kind, now);
  const base = getAppBaseUrl();
  void sendEmail({
    to: ALL_ADMIN_EMAILS_TO,
    subject: `[Tudu] ${subject}`,
    text: [...lines, base ? `Open the app: ${base}` : ''].filter(Boolean).join('\n\n'),
    html: renderEmailHtml(subject, lines, base ? { label: 'Open Tudu', url: base } : undefined),
  });
}

// ---- Shop link (ROLE-05, ROLE-06) ------------------------------------------------------------
// An account is linked to a shop by the shop's real ID, picked by the administrator. server.ts
// tells this file how to check that a shop exists.
let shopExists: (shopId: string) => boolean = () => true;

export function registerShopLookup(fn: (shopId: string) => boolean): void {
  shopExists = fn;
}

/**
 * Checks the shop link. Every account belongs to a real shop; only the Platform Administrator
 * (who looks after all shops) has none.
 */
export function validateShopLink(
  _role: UserRole,
  storeIdRaw: unknown,
  options?: { isAdmin?: boolean }
): { ok: true; storeId: string } | { ok: false; error: string } {
  const storeId = (typeof storeIdRaw === 'string' ? storeIdRaw : '').trim().toLowerCase();
  if (!storeId) {
    return options?.isAdmin
      ? { ok: true, storeId: '' }
      : { ok: false, error: 'Choose the shop this person belongs to. Every account needs a shop.' };
  }
  if (!/^[a-z0-9_-]{1,64}$/.test(storeId) || !shopExists(storeId)) {
    return { ok: false, error: 'That shop does not exist. Pick one from the list.' };
  }
  return { ok: true, storeId };
}

function newStoredAccount(params: {
  userId: string;
  displayName: string;
  role: UserRole;
  scopes: DataAccessScope[];
  storeId: string;
  email: string;
  password: string;
  verified: boolean;
  verifiedBy: string | null;
  mustChangePassword?: boolean;
}): StoredAccount {
  const nowIso = new Date().toISOString();
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    uid: `usr_${crypto.randomBytes(10).toString('hex')}`,
    userId: params.userId,
    displayName: params.displayName,
    role: params.role,
    scopes: params.scopes,
    storeId: params.storeId,
    status: 'active',
    authSource: 'server_password',
    email: params.email,
    verificationStatus: params.verified ? 'verified' : 'pending_verification',
    verifiedAt: params.verified ? nowIso : null,
    verifiedBy: params.verified ? params.verifiedBy : null,
    mfaEnabled: false,
    mfaSecret: null,
    mfaPendingSecret: null,
    mfaLastUsedStep: null,
    mfaRecoveryHashes: [],
    passwordSalt: salt,
    passwordHash: hashPassword(params.password, salt),
    passwordKdf: PASSWORD_KDF_CURRENT,
    mustChangePassword: params.mustChangePassword === true ? true : undefined,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function sendEmailConfirmation(account: StoredAccount): void {
  const token = newToken();
  account.emailUnconfirmed = true;
  account.emailConfirmHash = hashToken(token);
  const link = `${getAppBaseUrl()}/?confirm_email=${encodeURIComponent(token)}`;
  const text = `Confirm that this email address is yours by opening this link: ${link}\n\nIf you did not create an account, ignore this message.`;
  void sendEmail({
    to: account.email!,
    subject: 'Confirm your email address',
    text,
    html: renderEmailHtml('Confirm your email address', text.split('\n\n')),
  });
}

/** The person opened the link we emailed them. */
export function confirmAccountEmail(token: unknown): boolean {
  if (typeof token !== 'string' || !token) return false;
  const hash = hashToken(token);
  for (const account of accountsByUserId.values()) {
    if (account.emailConfirmHash !== hash) continue;
    account.emailUnconfirmed = false;
    account.emailConfirmHash = undefined;
    account.updatedAt = new Date().toISOString();
    return true;
  }
  return false;
}

/** Shop an account is limited to: null = administrator, '' = unknown account or no shop. */
export function accountShopLimit(userId: string): string | null {
  const account = accountsByUserId.get(userId);
  if (!account) return '';
  return account.isAdmin ? null : (account.storeId || '').trim().toLowerCase();
}

export function registerAccount(input: {
  userId: string;
  displayName: string;
  role: unknown;
  storeId?: string;
  password: string;
  email?: string;
  requestedScopes?: unknown;
  verificationChallenge?: unknown;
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

  // 3. Only a signed-in Platform Administrator can create a verified account here.
  //    (There is no shared "admin code" any more: staff join through invitations, see createInvitation.)
  const actorIsVerifiedAdmin = isPlatformAdminActor(input.actor);
  const backendVerifiedOnCreate = actorIsVerifiedAdmin;
  if (!backendVerifiedOnCreate && countPendingAccounts() >= MAX_PENDING_ACCOUNTS) {
    return {
      ok: false,
      status: 429,
      error: 'Many sign-ups are waiting for approval right now, so new sign-ups are paused. Please try again later or ask the administrator for an invitation.',
    };
  }

  // Reject self-registration of elevated operational/admin roles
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
        'Store Manager, Fraud Analyst and Support Agent accounts are created by invitation from the Platform Administrator.',
      verificationRequired: true,
    };
  }

  const policyError = checkPasswordLocally(input.password, {
    userId: validated.normalizedUserId,
    email: validated.cleanEmail,
  });
  if (policyError) {
    return { ok: false, status: 400, error: policyError };
  }

  if (accountsByUserId.has(validated.normalizedUserId)) {
    return {
      ok: false,
      status: 409,
      error: `User ID "${validated.normalizedUserId}" is already registered.`,
    };
  }
  if (isSuperAdminEmail(validated.cleanEmail)) {
    return { ok: false, status: 400, error: 'That email cannot be used to create an account.' };
  }
  if (findAccountByEmail(validated.cleanEmail)) {
    return { ok: false, status: 409, error: 'An account with this email already exists.' };
  }

  // Every account belongs to a shop. On sign-up the person names their shop; the administrator
  // checks it (and can change it) when approving the account.
  const link = validateShopLink(validated.role, validated.cleanStoreId);
  if (!link.ok) return { ok: false, status: 400, error: link.error };
  const linkedShop = link.storeId;

  const verifiedBy = actorIsVerifiedAdmin ? input.actor!.userId : null;
  const account = newStoredAccount({
    userId: validated.normalizedUserId,
    displayName: validated.cleanDisplayName,
    role: validated.role,
    scopes: validated.scopes,
    storeId: linkedShop,
    email: validated.cleanEmail,
    password: input.password,
    verified: backendVerifiedOnCreate,
    verifiedBy,
    // A password chosen by the administrator must be replaced by the person at first sign-in.
    mustChangePassword: actorIsVerifiedAdmin,
  });
  accountsByUserId.set(account.userId, account);
  // Someone who signs up alone must prove the email is theirs (only possible when the server can send email).
  if (!backendVerifiedOnCreate && isMailConfigured()) sendEmailConfirmation(account);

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
    // AUTH-06: tell the administrator that someone is waiting.
    notifyAdmin('pending_account', `New account waiting for approval: ${account.userId}`, [
      `${account.displayName} (${account.userId}, ${account.email}) created an account and is waiting for your approval.`,
      'Open Access Control and choose Approve or Reject.',
    ]);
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

type LoginResult =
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
      /** pending_verification or rejected, shown only after the correct password was given. */
      accountStatus?: VerificationStatus;
      submittedAt?: string;
      /** The person must choose a new password first; sign in with this one-time token. */
      passwordChangeRequired?: boolean;
      resetToken?: string;
    };

function ipBlockedMinutes(ip: string, nowMs: number): number {
  const entry = ipFailures.get(ip);
  if (!entry || entry.blockedUntilMs <= nowMs) return 0;
  return Math.max(1, Math.ceil((entry.blockedUntilMs - nowMs) / 60_000));
}

function recordIpFailure(ip: string, nowMs: number): void {
  if (!ip) return;
  let entry = ipFailures.get(ip);
  if (!entry || nowMs - entry.firstAtMs > IP_FAILURE_WINDOW_MS) {
    entry = { count: 0, firstAtMs: nowMs, blockedUntilMs: 0 };
  }
  entry.count += 1;
  if (entry.count >= MAX_FAILED_LOGINS_PER_IP && entry.blockedUntilMs <= nowMs) {
    entry.blockedUntilMs = nowMs + LOGIN_LOCK_MS;
    entry.count = 0;
    entry.firstAtMs = nowMs;
    recordRbacAudit({
      actorUid: 'anonymous',
      actorUserId: ip,
      actorRole: 'merchant_user',
      action: 'ip_blocked',
      targetId: ip,
      summary: `Sign-in blocked for address ${ip} for 15 minutes after ${MAX_FAILED_LOGINS_PER_IP} wrong passwords`,
    });
    notifyAdmin('ip_blocked', 'Repeated wrong passwords from one address', [
      `The address ${ip} entered ${MAX_FAILED_LOGINS_PER_IP} wrong passwords and is blocked from signing in for 15 minutes.`,
    ]);
  }
  ipFailures.set(ip, entry);
  if (ipFailures.size > 2000) {
    const first = ipFailures.keys().next().value;
    if (first) ipFailures.delete(first);
  }
}

export function loginAccount(input: {
  /** User ID or email address. */
  userId: string;
  password: string;
  verificationChallenge?: unknown;
  mfaCode?: unknown;
  clientIp?: string;
}): LoginResult {
  const identifier = normalizeUserId(input.userId ?? '');
  const password = typeof input.password === 'string' ? input.password : '';
  const clientIp = (input.clientIp ?? '').trim();

  // 1. Mandatory backend single-use verification challenge check
  const challengeCheck = consumeVerificationChallenge({
    challengeToken: input.verificationChallenge,
    expectedAction: 'login',
    expectedUserId: identifier,
  });
  if (!challengeCheck.ok) {
    recordRbacAudit({
      actorUid: 'anonymous',
      actorUserId: identifier || 'unknown',
      actorRole: 'merchant_user',
      action: 'verification_denied',
      targetId: identifier || 'login',
      summary: `Sign-in blocked: ${challengeCheck.error}`,
    });
    return {
      ok: false,
      status: 403,
      error: challengeCheck.error,
      verificationRequired: true,
    };
  }

  // AUTH-03: one address that keeps guessing is blocked for a while, whichever accounts it tries.
  const nowMs = Date.now();
  const blockedMin = clientIp ? ipBlockedMinutes(clientIp, nowMs) : 0;
  if (blockedMin > 0) {
    return {
      ok: false,
      status: 429,
      error: `Too many failed sign-in attempts from this address. Try again in ${blockedMin} minute${blockedMin === 1 ? '' : 's'}.`,
    };
  }

  if (!identifier || password.length < 1 || password.length > PASSWORD_MAX_LEN) {
    recordIpFailure(clientIp, nowMs);
    recordFailedSignIn(identifier || 'unknown');
    return { ok: false, status: 401, error: 'Invalid user ID or password.' };
  }

  const account = findAccountByIdentifier(identifier);
  if (!account || account.authSource !== 'server_password' || account.isAdmin || isSuperAdminEmail(account.email)) {
    recordIpFailure(clientIp, nowMs);
    recordFailedSignIn(identifier);
    log.warn('sign_in_failed', { user: identifier, reason: 'unknown_account_or_not_password_login' });
    return { ok: false, status: 401, error: 'Invalid user ID or password.' };
  }

  // Lock-out: after repeated wrong passwords the account refuses sign-in for a while,
  // even with the right password, so passwords cannot be guessed one after another.
  // Someone typing wrong passwords from their own connection locks the account only for that connection,
  // so a stranger cannot lock the real person out. Many wrong passwords from many places lock it for everyone.
  const pairKey = `${account.userId}|${clientIp}`;
  const pair = accountIpFailures.get(pairKey);
  const pairLockedUntil = pair && pair.lockedUntilMs > nowMs ? pair.lockedUntilMs : 0;
  const lockedUntil = Math.max(account.lockedUntilMs && account.lockedUntilMs > nowMs ? account.lockedUntilMs : 0, pairLockedUntil);
  if (lockedUntil > nowMs) {
    const minutes = Math.max(1, Math.ceil((lockedUntil - nowMs) / 60_000));
    return {
      ok: false,
      status: 429,
      error: `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    };
  }

  if (!verifyPassword(password, account.passwordSalt, account.passwordHash, account.passwordKdf ?? 1)) {
    recordIpFailure(clientIp, nowMs);
    recordFailedSignIn(account.userId);
    log.warn('sign_in_failed', { user: account.userId, reason: 'wrong_password' });
    const p = accountIpFailures.get(pairKey) ?? { count: 0, lockedUntilMs: 0 };
    p.count += 1;
    if (p.count >= MAX_FAILED_LOGINS) {
      p.count = 0;
      p.lockedUntilMs = nowMs + LOGIN_LOCK_MS;
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'account_locked',
        targetId: account.userId,
        summary: `Sign-in to ${account.userId} blocked for 15 minutes from one address after ${MAX_FAILED_LOGINS} wrong passwords`,
      });
    }
    accountIpFailures.set(pairKey, p);
    if (accountIpFailures.size > 5000) {
      for (const [k, v] of accountIpFailures) if (v.lockedUntilMs <= nowMs) accountIpFailures.delete(k);
      while (accountIpFailures.size > 5000) {
        const oldest = accountIpFailures.keys().next().value;
        if (!oldest) break;
        accountIpFailures.delete(oldest);
      }
    }
    account.failedLogins = (account.failedLogins ?? 0) + 1;
    if (account.failedLogins >= MAX_FAILED_LOGINS_ACCOUNT) {
      account.failedLogins = 0;
      account.lockedUntilMs = nowMs + LOGIN_LOCK_MS;
      recordRbacAudit({
        actorUid: account.uid,
        actorUserId: account.userId,
        actorRole: account.role,
        action: 'account_locked',
        targetId: account.userId,
        summary: `Account locked for 15 minutes after ${MAX_FAILED_LOGINS_ACCOUNT} wrong passwords from several places (${account.userId})`,
      });
      notifyAdmin(`account_locked:${account.userId}`, `Account locked: ${account.userId}`, [
        `${account.userId} got ${MAX_FAILED_LOGINS_ACCOUNT} wrong passwords from several places and is locked for 15 minutes.`,
        'Someone may be guessing the password. You can send the owner a password reset from Access Control.',
      ]);
    }
    return { ok: false, status: 401, error: 'Invalid user ID or password.' };
  }
  accountIpFailures.delete(pairKey);
  if (account.failedLogins || account.lockedUntilMs) {
    account.failedLogins = 0;
    account.lockedUntilMs = undefined;
  }

  // Stronger hashing (AUTH-07): move old hashes to the current cost now that the password is known.
  if ((account.passwordKdf ?? 1) < PASSWORD_KDF_CURRENT) {
    account.passwordSalt = crypto.randomBytes(16).toString('hex');
    account.passwordHash = hashPassword(password, account.passwordSalt);
    account.passwordKdf = PASSWORD_KDF_CURRENT;
  }

  if (account.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: 'This account is suspended. Contact a Store Manager or Fraud Analyst.',
    };
  }

  // 2. Enforce backend verification status before issuing a session token.
  //    The status is only revealed here, after the correct password (AUTH-06).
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
      error: 'Your account was not approved by the administrator. Contact them if you think this is a mistake.',
      verificationRequired: true,
      accountStatus: 'rejected',
      submittedAt: account.createdAt,
      verificationEmail: VERIFICATION_ADMIN_EMAIL,
    };
  }

  if (account.verificationStatus !== 'verified') {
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
      error: 'Your account is waiting for administrator approval.',
      verificationRequired: true,
      accountStatus: 'pending_verification',
      submittedAt: account.createdAt,
      verificationEmail: VERIFICATION_ADMIN_EMAIL,
    };
  }

  // A password that breaks today's rules (for example an old 8-character one), or one the
  // administrator chose, must be replaced before a session is issued (AUTH-07, AUTH-08).
  if (
    account.mustChangePassword ||
    checkPasswordLocally(password, { userId: account.userId, email: account.email })
  ) {
    account.mustChangePassword = true;
    const resetToken = issuePasswordResetToken(account.userId, 'change_required', CHANGE_REQUIRED_TTL_MS);
    return {
      ok: false,
      status: 403,
      error: 'Choose a new password to continue.',
      passwordChangeRequired: true,
      resetToken,
    };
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

  // Someone who has the password cannot keep guessing codes: the lock is per account, from every address.
  const nowMs = Date.now();
  if (account.mfaLockedUntilMs && account.mfaLockedUntilMs > nowMs) {
    const minutes = Math.max(1, Math.ceil((account.mfaLockedUntilMs - nowMs) / 60_000));
    return { ok: false, status: 429, error: `Too many wrong codes. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` };
  }
  const rawCode = (params.code ?? '').trim();
  const totpResult = verifyTotpAgainstSecret(
    account.mfaSecret,
    rawCode,
    account.mfaLastUsedStep
  );

  if (totpResult.valid) {
    account.mfaLastUsedStep = totpResult.matchedStep;
    account.mfaFailures = 0;
    account.mfaLockedUntilMs = undefined;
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
      account.mfaFailures = 0;
      account.mfaLockedUntilMs = undefined;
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
  account.mfaFailures = (account.mfaFailures ?? 0) + 1;
  if (account.mfaFailures >= MAX_MFA_FAILURES) {
    account.mfaFailures = 0;
    account.mfaLockedUntilMs = nowMs + LOGIN_LOCK_MS;
    recordRbacAudit({
      actorUid: account.uid,
      actorUserId: account.userId,
      actorRole: account.role,
      action: 'account_locked',
      targetId: account.userId,
      summary: `6-digit code entry locked for 15 minutes after ${MAX_MFA_FAILURES} wrong codes (${account.userId})`,
    });
    notifyAdmin(`mfa_locked:${account.userId}`, `Wrong 6-digit codes: ${account.userId}`, [
      `${account.userId} entered ${MAX_MFA_FAILURES} wrong 6-digit codes, so code entry is locked for 15 minutes.`,
      'The password was right, so if this was not the owner, the password may be known to someone else. Consider sending them a password reset from Access Control.',
    ]);
    return { ok: false, status: 429, error: 'Too many wrong codes. Code entry is locked for 15 minutes.' };
  }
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
  storeId?: unknown;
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
  const teamVerify = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !teamVerify) {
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
  if (teamVerify) {
    const why = teamTargetError(params.actor, target) ?? teamRoleError(params.role) ?? teamShopError(params.actor, params.storeId);
    if (why) return { ok: false, status: 403, error: why };
  }

  if (params.role !== undefined && !isValidRole(params.role)) {
    return { ok: false, status: 400, error: 'Invalid role value.' };
  }

  const nowIso = new Date().toISOString();
  if (params.decision === 'approve' && target.emailUnconfirmed) {
    return { ok: false, status: 409, error: 'This person has not confirmed their email yet. They must open the link we emailed them.' };
  }

  if (params.decision === 'approve') {
    // A merchant user must be linked to a real shop before being approved (ROLE-05).
    const approvedRole: UserRole = params.role !== undefined && isValidRole(params.role) ? params.role : target.role;
    const link = validateShopLink(approvedRole, params.storeId !== undefined ? params.storeId : target.storeId, {
      isAdmin: Boolean(target.isAdmin),
    });
    if (!link.ok) return { ok: false, status: 400, error: link.error };
    if (link.storeId !== target.storeId) {
      recordRbacAudit({
        actorUid: params.actor.uid,
        actorUserId: params.actor.userId,
        actorRole: params.actor.role,
        action: 'shop_link_updated',
        targetId: target.userId,
        summary: `${params.actor.userId} linked ${target.userId} to shop "${link.storeId || 'none'}" (was "${target.storeId || 'none'}")`,
      });
    }
    target.storeId = link.storeId;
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

/** A new User ID for a Google sign-up that is not already taken by another account. */
function uniqueGoogleUserId(email: string, uid: string): string {
  const base = sanitizeGoogleUserId(email, uid);
  if (!accountsByUserId.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const suffix = `_${i}`;
    const candidate = `${base.slice(0, USER_ID_MAX_LEN - suffix.length)}${suffix}`;
    if (!accountsByUserId.has(candidate)) return candidate;
  }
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
  const isBootstrappedAdmin = isSuperAdminEmail(normalizedEmail);
  const nowIso = new Date().toISOString();

  // Find this person's account by their Google ID first, then by their verified email.
  // Never by the part before the @: john@a.com and john@b.com are different people.
  let account: StoredAccount | undefined;
  for (const candidate of accountsByUserId.values()) {
    if (candidate.authSource === 'google' && candidate.uid === verifiedClaims.uid) {
      account = candidate;
      break;
    }
  }
  if (!account) account = findAccountByEmail(normalizedEmail);
  const userId = account ? account.userId : uniqueGoogleUserId(normalizedEmail, verifiedClaims.uid);
  if (account && account.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: 'This workspace account is suspended. Contact a Store Manager or Fraud Analyst.',
    };
  }

  if (!account && !isBootstrappedAdmin && countPendingAccounts() >= MAX_PENDING_ACCOUNTS) {
    return {
      ok: false,
      status: 429,
      error: 'Many sign-ups are waiting for approval right now, so new sign-ups are paused. Please try again later or ask the administrator for an invitation.',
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
    // Google proves who owns the email. A password set by someone who never proved that is removed.
    if (account.authSource === 'server_password' && (account.emailUnconfirmed || account.verificationStatus !== 'verified')) {
      account.passwordSalt = '';
      account.passwordHash = '';
      // Whoever made the account may not be the email's owner: end their sessions and remove the
      // 2-step setup they chose, so the real owner starts clean (pre-made account takeover).
      account.sessionsRevokedAtMs = Date.now() - 1; // the new Google session (created next) stays valid
      account.mfaEnabled = false;
      account.mfaSecret = null;
      account.mfaPendingSecret = null;
      account.mfaRecoveryHashes = [];
      account.mfaLastUsedStep = null;
    } else if (account.authSource === 'server_password') {
      // Moving a confirmed password account to Google: sessions opened with the password end.
      account.sessionsRevokedAtMs = Date.now() - 1;
    }
    account.emailUnconfirmed = false;
    account.emailConfirmHash = undefined;
    account.uid = verifiedClaims.uid;
    account.authSource = 'google';
    account.email = verifiedClaims.email;
    // Admin comes only from ADMIN_EMAIL: taking an email off the list removes its admin rights.
    account.isAdmin = isBootstrappedAdmin;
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
  if (account.passwordChangedAtMs && payload.iat < account.passwordChangedAtMs) {
    return null; // issued before the password was changed
  }
  if (account.sessionsRevokedAtMs && payload.iat <= account.sessionsRevokedAtMs) {
    return null; // the administrator signed this user out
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
  // Only the Platform Administrator sees everyone (with email addresses). Everyone else sees only their own profile (ROLE-02).
  if (isPlatformAdminActor(actor)) {
    return Array.from(accountsByUserId.values())
      .map((acc) => toPublicUser(acc, acc.userId === actor.userId ? Boolean(actor.mfaVerified) : false))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  // A team manager sees everyone in their own shop.
  if (isTeamManagerActor(actor)) {
    return Array.from(accountsByUserId.values())
      .filter((acc) => acc.userId === actor.userId || (sameShop(acc.storeId, actor.storeId) && !acc.isAdmin))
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
  storeId?: unknown;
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
  const teamUpdate = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !teamUpdate) {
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
  if (teamUpdate) {
    const why = teamTargetError(params.actor, target) ?? teamRoleError(params.role) ?? teamShopError(params.actor, params.storeId);
    if (why) return { ok: false, status: 403, error: why };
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

  // A status-only change (switching an account on or off) leaves the shop as it is.
  const statusOnly = params.role === undefined && params.storeId === undefined;
  const link = statusOnly
    ? ({ ok: true, storeId: target.storeId } as const)
    : validateShopLink(nextRole, params.storeId !== undefined ? params.storeId : target.storeId, {
        isAdmin: Boolean(target.isAdmin),
      });
  if (!link.ok) return { ok: false, status: 400, error: link.error };
  if (link.storeId !== target.storeId) {
    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'shop_link_updated',
      targetId: target.userId,
      summary: `${params.actor.userId} linked ${target.userId} to shop "${link.storeId || 'none'}" (was "${target.storeId || 'none'}")`,
    });
    target.storeId = link.storeId;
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

// =========================================================================
// Editable role permissions (ROLE-07)
// =========================================================================

export function getPermissionMatrix(): {
  roles: Record<string, RbacPermission[]>;
  defaults: Record<string, RbacPermission[]>;
  locked: RbacPermission[];
} {
  const roles: Record<string, RbacPermission[]> = {};
  const defaults: Record<string, RbacPermission[]> = {};
  for (const role of ALL_USER_ROLES) {
    roles[role] = getRolePermissions(role);
    defaults[role] = getDefaultRolePermissions(role);
  }
  return {
    roles,
    defaults,
    locked: PERMISSION_CATALOG.map((p) => p.id).filter((id) => !isEditablePermission(id)),
  };
}

/** The administrator changes what one role may do. Takes effect on the very next request. */
export function updateRolePermissions(params: {
  actor: AuthenticatedUser;
  role: unknown;
  permissions: unknown;
}):
  | { ok: true; matrix: ReturnType<typeof getPermissionMatrix> }
  | { ok: false; status: number; error: string } {
  if (!isPlatformAdminActor(params.actor)) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can change role permissions.' };
  }
  if (!isValidRole(params.role)) return { ok: false, status: 400, error: 'Choose a valid role.' };
  if (!Array.isArray(params.permissions)) {
    return { ok: false, status: 400, error: 'permissions must be a list.' };
  }
  const known = new Map(PERMISSION_CATALOG.map((p) => [p.id as string, p.id]));
  const requested: RbacPermission[] = [];
  for (const raw of params.permissions) {
    const id = typeof raw === 'string' ? known.get(raw) : undefined;
    if (!id) return { ok: false, status: 400, error: `Unknown permission "${String(raw).slice(0, 60)}".` };
    if (!isEditablePermission(id)) {
      return { ok: false, status: 400, error: `"${id}" is locked and cannot be given to a role.` };
    }
    if (!requested.includes(id)) requested.push(id);
  }
  // The Auditor role stays read-only whatever is ticked.
  if (params.role === 'auditor') {
    const writes = requested.filter((p) => MUTATION_PERMISSIONS.has(p));
    if (writes.length > 0) {
      return { ok: false, status: 400, error: `The Auditor role is read-only and cannot get: ${writes.join(', ')}.` };
    }
  }

  const before = getRolePermissions(params.role);
  const overrides = getRolePermissionOverrides();
  overrides[params.role] = requested;
  setRolePermissionOverrides(overrides);
  const added = requested.filter((p) => !before.includes(p));
  const removed = before.filter((p) => !requested.includes(p));
  if (added.length || removed.length) {
    recordRbacAudit({
      actorUid: params.actor.uid,
      actorUserId: params.actor.userId,
      actorRole: params.actor.role,
      action: 'permissions_updated',
      targetId: params.role,
      summary: `${params.actor.userId} changed ${ROLE_DEFINITIONS[params.role].label} permissions: +[${added.join(', ') || 'none'}] -[${removed.join(', ') || 'none'}]`,
    });
  }
  return { ok: true, matrix: getPermissionMatrix() };
}

/** Puts one role back to the built-in permissions. */
export function resetRolePermissions(params: {
  actor: AuthenticatedUser;
  role: unknown;
}): ReturnType<typeof updateRolePermissions> {
  if (!isPlatformAdminActor(params.actor)) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can change role permissions.' };
  }
  if (!isValidRole(params.role)) return { ok: false, status: 400, error: 'Choose a valid role.' };
  const overrides = getRolePermissionOverrides();
  delete overrides[params.role];
  setRolePermissionOverrides(overrides);
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'permissions_updated',
    targetId: params.role,
    summary: `${params.actor.userId} reset ${ROLE_DEFINITIONS[params.role].label} permissions to the defaults`,
  });
  return { ok: true, matrix: getPermissionMatrix() };
}

export function listVisibleRbacAudit(actor: AuthenticatedUser): RbacAuditRecord[] {
  if (isPlatformAdminActor(actor)) {
    return rbacAuditLog.slice(0, 100);
  }
  return rbacAuditLog.filter((evt) => evt.actorUserId === actor.userId).slice(0, 50);
}


// =========================================================================
// Password reset (AUTH-04) and forced password change (AUTH-07, AUTH-08)
// =========================================================================

function issuePasswordResetToken(
  userId: string,
  purpose: PasswordResetRecord['purpose'],
  ttlMs: number
): string {
  const now = Date.now();
  // One live link per account: older unused links stop working.
  for (const [id, r] of passwordResets) {
    if (r.userId === userId && !r.usedAt && r.expiresAtMs > now) {
      r.usedAt = new Date(now).toISOString();
      passwordResets.set(id, r);
    }
  }
  if (passwordResets.size >= MAX_PASSWORD_RESETS) {
    const oldest = passwordResets.keys().next().value;
    if (oldest) passwordResets.delete(oldest);
  }
  const token = newToken();
  passwordResets.set(hashToken(token), {
    id: hashToken(token),
    userId,
    purpose,
    createdAt: new Date(now).toISOString(),
    expiresAtMs: now + ttlMs,
    usedAt: null,
  });
  return token;
}

function resetLink(token: string): string | null {
  const base = getAppBaseUrl();
  return base ? `${base}/?reset=${encodeURIComponent(token)}` : null;
}

async function emailResetLink(account: StoredAccount, token: string, byAdmin: boolean): Promise<boolean> {
  const link = resetLink(token);
  if (!account.email || !link) return false;
  const lines = [
    `Hello ${account.displayName},`,
    byAdmin
      ? 'The administrator started a password reset for your Tudu account. Use the link below to choose a new password.'
      : 'We received a request to reset your Tudu password. Use the link below to choose a new one.',
    'The link works once and expires in 30 minutes. If you did not ask for this, you can ignore this email; your password stays the same.',
  ];
  return sendEmail({
    to: account.email,
    subject: 'Reset your Tudu password',
    text: `${lines.join('\n\n')}\n\n${link}`,
    html: renderEmailHtml('Reset your password', lines, { label: 'Choose a new password', url: link }),
  });
}

/**
 * "Forgot password": always succeeds from the caller's point of view, so it cannot be used to
 * find out which emails or User IDs exist. The email is sent only when the account exists.
 */

/** Platform Administrator starts a reset for someone else (they cannot see or choose the password). */
export async function adminCreatePasswordReset(params: {
  actor: AuthenticatedUser;
  targetUserId: string;
}): Promise<
  | { ok: true; emailed: boolean; link: string | null; expiresInMinutes: number }
  | { ok: false; status: number; error: string }
> {
  const teamReset = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !teamReset) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can reset passwords.' };
  }
  const target = accountsByUserId.get(normalizeUserId(params.targetUserId));
  if (!target) return { ok: false, status: 404, error: 'Account not found.' };
  if (teamReset) {
    const why = teamTargetError(params.actor, target);
    if (why) return { ok: false, status: 403, error: why };
  }
  if (target.authSource !== 'server_password' || target.isAdmin || isSuperAdminEmail(target.email)) {
    return { ok: false, status: 400, error: 'This account signs in with Google and has no password.' };
  }
  const token = issuePasswordResetToken(target.userId, 'admin_reset', RESET_TTL_MS);
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'password_reset_requested',
    targetId: target.userId,
    summary: `${actorLabel(params.actor)} started a password reset for ${target.userId}`,
  });
  const emailed = await emailResetLink(target, token, true);
  // The administrator or shop owner always gets the one-time link to send to the user themselves
  // (it is also emailed when an email service is set up).
  // Without APP_URL the link is site-relative; the page adds its own address before showing it.
  return { ok: true, emailed, link: resetLink(token) ?? `/?reset=${encodeURIComponent(token)}`, expiresInMinutes: RESET_TTL_MS / 60_000 };
}

/** The administrator ends every session of one user (the user can sign in again). */
export function adminSignOutUser(params: {
  actor: AuthenticatedUser;
  targetUserId: string;
}): { ok: true; userId: string } | { ok: false; status: number; error: string } {
  const teamSignOut = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !teamSignOut) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can sign a user out.' };
  }
  const target = accountsByUserId.get(normalizeUserId(params.targetUserId));
  if (!target) return { ok: false, status: 404, error: 'Account not found.' };
  if (teamSignOut) {
    const why = teamTargetError(params.actor, target);
    if (why) return { ok: false, status: 403, error: why };
  }
  target.sessionsRevokedAtMs = Date.now();
  target.updatedAt = new Date().toISOString();
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'sessions_revoked',
    targetId: target.userId,
    summary: `${actorLabel(params.actor)} signed ${target.userId} out of all sessions`,
  });
  return { ok: true, userId: target.userId };
}

/** FUNC-01: the administrator edits a person's name, email or shop link. The user ID never changes. */
export function adminEditAccount(params: {
  actor: AuthenticatedUser;
  targetUserId: string;
  displayName?: unknown;
  email?: unknown;
  storeId?: unknown;
}): { ok: true; user: AuthenticatedUser } | { ok: false; status: number; error: string } {
  const teamEdit = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !teamEdit) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can edit accounts.' };
  }
  const target = accountsByUserId.get(normalizeUserId(params.targetUserId));
  if (!target) return { ok: false, status: 404, error: 'Account not found.' };
  if (teamEdit) {
    const why = teamTargetError(params.actor, target) ?? teamShopError(params.actor, params.storeId);
    if (why) return { ok: false, status: 403, error: why };
  }
  const changes: string[] = [];
  if (params.displayName !== undefined) {
    const name = typeof params.displayName === 'string' ? params.displayName.trim().replace(/\s+/g, ' ') : '';
    if (name.length < 2 || name.length > 80) {
      return { ok: false, status: 400, error: 'Name must be between 2 and 80 characters.' };
    }
    if (name !== target.displayName) changes.push(`name "${target.displayName}" -> "${name}"`);
    target.displayName = name;
  }
  if (params.email !== undefined) {
    const email = normalizeEmail(typeof params.email === 'string' ? params.email : '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 160) {
      return { ok: false, status: 400, error: 'Enter a valid email address.' };
    }
    if (target.isAdmin || isSuperAdminEmail(target.email)) {
      return { ok: false, status: 400, error: 'The administrator email is set in the server settings (ADMIN_EMAIL), not here.' };
    }
    const owner = findAccountByEmail(email);
    if (owner && owner.userId !== target.userId) {
      return { ok: false, status: 409, error: 'Another account already uses that email.' };
    }
    if (email !== (target.email ?? '')) changes.push(`email "${target.email ?? ''}" -> "${email}"`);
    target.email = email;
  }
  if (params.storeId !== undefined) {
    const link = validateShopLink(target.role, params.storeId, { isAdmin: Boolean(target.isAdmin) });
    if (!link.ok) return { ok: false, status: 400, error: link.error };
    if (link.storeId !== target.storeId) changes.push(`shop "${target.storeId || 'none'}" -> "${link.storeId || 'none'}"`);
    target.storeId = link.storeId;
  }
  if (changes.length === 0) return { ok: true, user: toPublicUser(target, target.userId === params.actor.userId) };
  target.updatedAt = new Date().toISOString();
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'account_edited',
    targetId: target.userId,
    summary: `${actorLabel(params.actor)} edited ${target.userId}: ${changes.join('; ')}`.slice(0, 240),
  });
  return { ok: true, user: toPublicUser(target, target.userId === params.actor.userId) };
}

/**
 * FUNC-01: delete is for test accounts only. The account must already be deactivated (suspended), must never have
 * done anything that was logged, and the administrator must type the user ID to confirm. Everyone else is deactivated.
 */
export function adminDeleteAccount(params: {
  actor: AuthenticatedUser;
  targetUserId: string;
  confirm: unknown;
}): { ok: true; userId: string } | { ok: false; status: number; error: string } {
  if (!isPlatformAdminActor(params.actor)) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can delete accounts.' };
  }
  const target = accountsByUserId.get(normalizeUserId(params.targetUserId));
  if (!target) return { ok: false, status: 404, error: 'Account not found.' };
  if (target.userId === params.actor.userId || target.isAdmin || isSuperAdminEmail(target.email)) {
    return { ok: false, status: 400, error: 'The administrator account cannot be deleted.' };
  }
  if (params.confirm !== target.userId) {
    return { ok: false, status: 400, error: `Type the user ID "${target.userId}" to confirm the deletion.` };
  }
  if (target.status !== 'suspended') {
    return { ok: false, status: 409, error: 'Deactivate the account first. Only deactivated test accounts can be deleted.' };
  }
  const setupOnly = new Set(['account_created', 'verification_challenge_issued', 'account_verified', 'account_verification_rejected']);
  if (rbacAuditLog.some((e) => e.actorUserId === target.userId && !setupOnly.has(e.action))) {
    return {
      ok: false,
      status: 409,
      error: 'This account has activity in the audit trail, so it cannot be deleted. Keep it deactivated instead.',
    };
  }
  accountsByUserId.delete(target.userId);
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'account_deleted',
    targetId: target.userId,
    summary: `Administrator ${params.actor.userId} deleted test account ${target.userId} (${target.role})`,
  });
  return { ok: true, userId: target.userId };
}

/** How many accounts are linked to this shop (a shop with people linked to it cannot be deleted). */
export function countAccountsForShop(shopId: string): number {
  const id = shopId.trim().toLowerCase();
  let n = 0;
  for (const a of accountsByUserId.values()) if ((a.storeId || '').trim().toLowerCase() === id) n += 1;
  return n;
}

function findLiveResetToken(token: string): PasswordResetRecord | null {
  const record = passwordResets.get(hashToken(token));
  if (!record || record.usedAt || record.expiresAtMs <= Date.now()) return null;
  return record;
}

/** Tells the sign-in page whether a reset link is still valid (and for which kind of reset). */
export function checkPasswordResetToken(token: unknown):
  | { ok: true; purpose: PasswordResetRecord['purpose']; userId: string }
  | { ok: false } {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return { ok: false };
  const record = findLiveResetToken(token);
  return record ? { ok: true, purpose: record.purpose, userId: record.userId } : { ok: false };
}

export function completePasswordReset(params: {
  token: unknown;
  newPassword: string;
}): { ok: true; userId: string } | { ok: false; status: number; error: string } {
  if (typeof params.token !== 'string' || params.token.length < 20 || params.token.length > 100) {
    return { ok: false, status: 400, error: 'This reset link is not valid or has expired.' };
  }
  const record = findLiveResetToken(params.token);
  const account = record ? accountsByUserId.get(record.userId) : undefined;
  if (!record || !account) {
    return { ok: false, status: 400, error: 'This reset link is not valid or has expired.' };
  }
  const policyError = checkPasswordLocally(params.newPassword, { userId: account.userId, email: account.email });
  if (policyError) return { ok: false, status: 400, error: policyError };
  if (verifyPassword(params.newPassword, account.passwordSalt, account.passwordHash, account.passwordKdf ?? 1)) {
    return { ok: false, status: 400, error: 'Choose a different password from the current one.' };
  }

  const nowMs = Date.now();
  account.passwordSalt = crypto.randomBytes(16).toString('hex');
  account.passwordHash = hashPassword(params.newPassword, account.passwordSalt);
  account.passwordKdf = PASSWORD_KDF_CURRENT;
  account.mustChangePassword = undefined;
  account.failedLogins = 0;
  account.lockedUntilMs = undefined;
  account.passwordChangedAtMs = nowMs; // every older session stops working
  account.updatedAt = new Date(nowMs).toISOString();
  record.usedAt = new Date(nowMs).toISOString();
  passwordResets.set(record.id, record);

  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'password_reset_completed',
    targetId: account.userId,
    summary: `Password changed for ${account.userId} (${record.purpose.replace('_', ' ')})`,
  });
  return { ok: true, userId: account.userId };
}

// =========================================================================
// Invitations (AUTH-02, AUTH-08): the only way to create staff accounts
// =========================================================================

function invitationLink(token: string): string | null {
  const base = getAppBaseUrl();
  return base ? `${base}/?invite=${encodeURIComponent(token)}` : null;
}

function publicInvitation(i: InvitationRecord): {
  id: string;
  email: string;
  userId: string;
  role: UserRole;
  storeId: string;
  displayName: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'used' | 'revoked' | 'expired';
} {
  const status = i.usedAt ? 'used' : i.revokedAt ? 'revoked' : i.expiresAtMs <= Date.now() ? 'expired' : 'pending';
  return {
    id: i.id.slice(0, 16),
    email: i.email,
    userId: i.userId ?? '',
    role: i.role,
    storeId: i.storeId,
    displayName: i.displayName,
    createdBy: i.createdBy,
    createdAt: i.createdAt,
    expiresAt: new Date(i.expiresAtMs).toISOString(),
    status,
  };
}

export async function createInvitation(params: {
  actor: AuthenticatedUser;
  email: unknown;
  userId: unknown;
  role: unknown;
  storeId?: unknown;
  displayName?: unknown;
}): Promise<
  | {
      ok: true;
      invitation: ReturnType<typeof publicInvitation>;
      emailed: boolean;
      link: string | null;
    }
  | { ok: false; status: number; error: string }
> {
  const teamInvite = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !teamInvite) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can invite people.' };
  }
  if (teamInvite) {
    // A team manager invites only to their own shop, and only into the roles they may give.
    const why = teamRoleError(params.role) ?? teamShopError(params.actor, params.storeId ?? params.actor.storeId);
    if (why) return { ok: false, status: 403, error: why };
    if (params.storeId === undefined || params.storeId === '') params = { ...params, storeId: params.actor.storeId };
  }
  const email = normalizeEmail(typeof params.email === 'string' ? params.email : '');
  if (!isValidEmail(email)) return { ok: false, status: 400, error: 'Enter a valid email address.' };
  const userId = normalizeUserId(typeof params.userId === 'string' ? params.userId : '');
  if (userId.length < USER_ID_MIN_LEN || userId.length > USER_ID_MAX_LEN || !USER_ID_REGEX.test(userId)) {
    return {
      ok: false,
      status: 400,
      error: `User ID must be ${USER_ID_MIN_LEN}-${USER_ID_MAX_LEN} letters, numbers, dots, underscores or hyphens.`,
    };
  }
  if (!isValidRole(params.role)) return { ok: false, status: 400, error: 'Choose a valid role.' };
  const shopCheck = validateShopLink(params.role as UserRole, params.storeId);
  if (!shopCheck.ok) return { ok: false, status: 400, error: shopCheck.error };
  const storeId = shopCheck.storeId;
  const displayName = (typeof params.displayName === 'string' ? params.displayName : '').trim().slice(0, 60);

  if (isSuperAdminEmail(email)) {
    return { ok: false, status: 400, error: 'That address is the Platform Administrator, who signs in with Google. It cannot be invited.' };
  }
  if (findAccountByEmail(email)) {
    return { ok: false, status: 409, error: 'An account with this email already exists.' };
  }
  if (accountsByUserId.has(userId)) {
    return { ok: false, status: 409, error: `User ID "${userId}" is already taken. Choose another.` };
  }
  const now = Date.now();
  for (const existing of invitations.values()) {
    if (existing.usedAt || existing.revokedAt || existing.expiresAtMs <= now) continue;
    if (existing.email === email) {
      return { ok: false, status: 409, error: 'This email already has a pending invitation. Cancel it first to send a new one.' };
    }
    if (existing.userId === userId) {
      return { ok: false, status: 409, error: `User ID "${userId}" is already in a pending invitation. Choose another.` };
    }
  }
  if (storeId) {
    let shopPending = 0;
    for (const i of invitations.values()) {
      if ((i.storeId ?? '').trim().toLowerCase() === storeId.trim().toLowerCase() && !i.usedAt && !i.revokedAt && i.expiresAtMs > Date.now()) shopPending += 1;
    }
    if (shopPending >= MAX_INVITATIONS_PER_SHOP) {
      return { ok: false, status: 429, error: `This shop already has ${MAX_INVITATIONS_PER_SHOP} invitations waiting. Cancel old ones first.` };
    }
  }
  // Finished invitations (used, cancelled or expired) are kept 30 days for the record, then removed,
  // so they never fill the store and block new invitations.
  for (const [key, inv] of invitations) {
    const endedAt = inv.usedAt ? Date.parse(inv.usedAt) : inv.revokedAt ? Date.parse(inv.revokedAt) : inv.expiresAtMs <= now ? inv.expiresAtMs : NaN;
    if (Number.isFinite(endedAt) && now - endedAt > 30 * 86_400_000) invitations.delete(key);
  }
  if (invitations.size >= MAX_INVITATIONS) {
    return { ok: false, status: 429, error: 'Too many invitations stored. Cancel old ones first.' };
  }

  const token = newToken();
  const record: InvitationRecord = {
    id: hashToken(token),
    email,
    userId,
    role: params.role,
    storeId,
    displayName,
    createdBy: params.actor.userId,
    createdAt: new Date(now).toISOString(),
    expiresAtMs: now + INVITATION_TTL_MS,
    attempts: 0,
    usedAt: null,
    usedBy: null,
    revokedAt: null,
  };
  invitations.set(record.id, record);
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'invitation_created',
    targetId: email,
    summary: `${actorLabel(params.actor)} invited ${email} as ${ROLE_DEFINITIONS[record.role].label}`,
  });

  const link = invitationLink(token);
  let emailed = false;
  if (link) {
    const lines = [
      displayName ? `Hello ${displayName},` : 'Hello,',
      `You are invited to join Tudu as ${ROLE_DEFINITIONS[record.role].label}.`,
      'Open the link below to choose your User ID and password. The link works once and expires in 3 days.',
    ];
    emailed = await sendEmail({
      to: email,
      subject: 'You are invited to Tudu',
      text: `${lines.join('\n\n')}\n\n${link}`,
      html: renderEmailHtml('You are invited to Tudu', lines, { label: 'Create your account', url: link }),
    });
  }
  return { ok: true, invitation: publicInvitation(record), emailed, link: emailed ? null : link };
}

export function listInvitations(actor: AuthenticatedUser): ReturnType<typeof publicInvitation>[] {
  const team = isTeamManagerActor(actor);
  if (!isPlatformAdminActor(actor) && !team) return [];
  return Array.from(invitations.values())
    .filter((i) => !team || sameShop(i.storeId, actor.storeId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 50)
    .map(publicInvitation);
}

export function revokeInvitation(params: {
  actor: AuthenticatedUser;
  invitationId: string;
}): { ok: true } | { ok: false; status: number; error: string } {
  const team = isTeamManagerActor(params.actor);
  if (!isPlatformAdminActor(params.actor) && !team) {
    return { ok: false, status: 403, error: 'Only the MFA-verified Platform Administrator can cancel invitations.' };
  }
  const record = Array.from(invitations.values()).find((i) => i.id.startsWith(params.invitationId) && params.invitationId.length >= 16);
  if (!record || record.usedAt) return { ok: false, status: 404, error: 'Invitation not found.' };
  if (team && !sameShop(record.storeId, params.actor.storeId)) return { ok: false, status: 404, error: 'Invitation not found.' };
  record.revokedAt = new Date().toISOString();
  invitations.set(record.id, record);
  recordRbacAudit({
    actorUid: params.actor.uid,
    actorUserId: params.actor.userId,
    actorRole: params.actor.role,
    action: 'invitation_revoked',
    targetId: record.email,
    summary: `${actorLabel(params.actor)} cancelled the invitation for ${record.email}`,
  });
  return { ok: true };
}

function findLiveInvitation(token: unknown): InvitationRecord | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const record = invitations.get(hashToken(token));
  if (!record || record.usedAt || record.revokedAt || record.expiresAtMs <= Date.now()) return null;
  return record;
}

/** Lets the invitation page show who the invitation is for (email and role), if the link is still valid. */
export function previewInvitation(token: unknown):
  | { ok: true; email: string; userId: string; role: UserRole; displayName: string }
  | { ok: false } {
  const record = findLiveInvitation(token);
  return record
    ? { ok: true, email: record.email, userId: record.userId ?? '', role: record.role, displayName: record.displayName }
    : { ok: false };
}

export function acceptInvitation(params: {
  token: unknown;
  userId: string;
  displayName: string;
  password: string;
  verificationChallenge?: unknown;
  clientIp?: string;
}):
  | { ok: true; user: AuthenticatedUser; token: string; expiresAt: string; mfaRequired: boolean }
  | { ok: false; status: number; error: string } {
  const nowMs = Date.now();
  const clientIp = (params.clientIp ?? '').trim();
  const blockedMin = clientIp ? ipBlockedMinutes(clientIp, nowMs) : 0;
  if (blockedMin > 0) {
    return { ok: false, status: 429, error: `Too many failed attempts from this address. Try again in ${blockedMin} minutes.` };
  }

  const invite = findLiveInvitation(params.token);
  if (!invite) {
    // A wrong or reused code: count it against the address and alert on repeats.
    recordIpFailure(clientIp, nowMs);
    recordRbacAudit({
      actorUid: 'anonymous',
      actorUserId: clientIp || 'unknown',
      actorRole: 'merchant_user',
      action: 'invitation_failed',
      targetId: 'invitation',
      summary: `Invalid or expired invitation code used from ${clientIp || 'unknown address'}`,
    });
    return { ok: false, status: 400, error: 'This invitation is not valid or has expired. Ask the administrator for a new one.' };
  }

  const normalizedCandidateId = normalizeUserId(params.userId || '');
  const challengeCheck = consumeVerificationChallenge({
    challengeToken: params.verificationChallenge,
    expectedAction: 'register',
    expectedUserId: normalizedCandidateId,
  });
  if (!challengeCheck.ok) return { ok: false, status: 403, error: challengeCheck.error };
  // The administrator chose the User ID: the person cannot pick a different one.
  if (invite.userId && normalizedCandidateId !== invite.userId) {
    return { ok: false, status: 400, error: `This invitation is for User ID "${invite.userId}".` };
  }

  const failAttempt = (status: number, error: string) => {
    invite.attempts += 1;
    if (invite.attempts >= MAX_INVITATION_ATTEMPTS) {
      invite.revokedAt = new Date().toISOString();
      recordRbacAudit({
        actorUid: 'anonymous',
        actorUserId: clientIp || 'unknown',
        actorRole: 'merchant_user',
        action: 'invitation_failed',
        targetId: invite.email,
        summary: `Invitation for ${invite.email} cancelled after ${MAX_INVITATION_ATTEMPTS} failed attempts`,
      });
      notifyAdmin(`invite_failed:${invite.email}`, `Invitation cancelled: ${invite.email}`, [
        `The invitation for ${invite.email} was cancelled after ${MAX_INVITATION_ATTEMPTS} failed attempts. Send a new invitation if this was the right person.`,
      ]);
    }
    invitations.set(invite.id, invite);
    return { ok: false as const, status, error };
  };

  const validated = validateRegistrationFields({
    userId: params.userId,
    displayName: params.displayName || invite.displayName,
    role: invite.role,
    storeId: invite.storeId,
    password: params.password,
    email: invite.email,
    requestedScopes: undefined,
  });
  if (!validated.ok) return failAttempt(400, validated.error);
  const policyError = checkPasswordLocally(params.password, {
    userId: validated.normalizedUserId,
    email: invite.email,
  });
  if (policyError) return failAttempt(400, policyError);
  const inviteShop = validateShopLink(invite.role, invite.storeId);
  if (!inviteShop.ok) return failAttempt(400, 'The shop for this invitation no longer exists. Ask the administrator for a new invitation.');
  if (accountsByUserId.has(validated.normalizedUserId)) {
    return failAttempt(409, `User ID "${validated.normalizedUserId}" is already taken. Choose another.`);
  }
  if (isSuperAdminEmail(invite.email) || findAccountByEmail(invite.email)) {
    return failAttempt(409, 'An account with this email already exists.');
  }
  if (accountsByUserId.size >= MAX_ACCOUNTS) {
    return { ok: false, status: 429, error: 'Maximum workspace account limit reached.' };
  }

  const account = newStoredAccount({
    userId: validated.normalizedUserId,
    displayName: validated.cleanDisplayName,
    role: validated.role,
    scopes: validated.scopes,
    storeId: inviteShop.storeId,
    email: invite.email,
    password: params.password,
    verified: true,
    verifiedBy: `invitation:${invite.createdBy}`,
  });
  accountsByUserId.set(account.userId, account);
  invite.usedAt = new Date().toISOString();
  invite.usedBy = account.userId;
  invitations.set(invite.id, invite);

  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'invitation_accepted',
    targetId: account.userId,
    summary: `${account.userId} accepted the invitation sent by ${invite.createdBy} and joined as ${ROLE_DEFINITIONS[account.role].label}`,
  });
  recordRbacAudit({
    actorUid: account.uid,
    actorUserId: account.userId,
    actorRole: account.role,
    action: 'account_created',
    targetId: account.userId,
    summary: `Created ${ROLE_DEFINITIONS[account.role].label} (${account.userId}) from an invitation [backend-verified by ${invite.createdBy}]`,
  });

  const { token, expiresAt } = signSessionToken(account, false);
  return { ok: true, user: toPublicUser(account, false), token, expiresAt, mfaRequired: isMfaRequiredForAccount(account) };
}

// =========================================================================
// Administrator alerts (AUTH-03, AUTH-06): who is waiting and what looks wrong
// =========================================================================

export function listAdminAlerts(actor: AuthenticatedUser): {
  pendingAccounts: Array<{ userId: string; displayName: string; email: string | null; createdAt: string }>;
  securityEvents: RbacAuditRecord[];
} {
  if (!isPlatformAdminActor(actor)) return { pendingAccounts: [], securityEvents: [] };
  const pendingAccounts = Array.from(accountsByUserId.values())
    .filter((a) => a.verificationStatus === 'pending_verification')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 50)
    .map((a) => ({ userId: a.userId, displayName: a.displayName, email: a.email ?? null, createdAt: a.createdAt }));
  const watched = new Set(['account_locked', 'ip_blocked', 'invitation_failed', 'password_reset_requested']);
  const since = Date.now() - 7 * 86_400_000;
  const securityEvents = rbacAuditLog
    .filter((e) => watched.has(e.action) && Date.parse(e.createdAt) >= since)
    .slice(0, 20);
  return { pendingAccounts, securityEvents };
}

/** Emails of the active, approved people who belong to a shop (for payment reminders). */
export function listShopUserEmails(merchantId: string): string[] {
  const id = merchantId.trim().toLowerCase();
  const out = new Set<string>();
  for (const a of accountsByUserId.values()) {
    if ((a.storeId || '').trim().toLowerCase() !== id) continue;
    if (a.status !== 'active' || a.verificationStatus !== 'verified' || !a.email) continue;
    out.add(a.email.trim().toLowerCase());
  }
  return Array.from(out);
}

/** Alert ids the administrator has marked as read (saved in the database). */
const readAdminAlertIds = new Set<string>();
const MAX_READ_ALERT_IDS = 2000;

export function adminAlertId(kind: 'pending' | 'event', key: string): string {
  return `${kind}:${key}`;
}

export function isAdminAlertRead(id: string): boolean {
  return readAdminAlertIds.has(id);
}

/** Marks the given alert ids as read. Only the administrator may do this. */
export function markAdminAlertsRead(actor: AuthenticatedUser, ids: string[]): boolean {
  if (!isPlatformAdminActor(actor)) return false;
  for (const raw of ids.slice(0, 200)) {
    const id = String(raw ?? '').trim().slice(0, 200);
    if (/^(pending|event):/.test(id)) readAdminAlertIds.add(id);
  }
  // Keep the newest ids only, so the saved list cannot grow without end.
  while (readAdminAlertIds.size > MAX_READ_ALERT_IDS) {
    const oldest = readAdminAlertIds.values().next().value;
    if (oldest === undefined) break;
    readAdminAlertIds.delete(oldest);
  }
  return true;
}

export function authorizePermission(
  user: AuthenticatedUser | null,
  permission: RbacPermission
): boolean {
  if (!isMfaVerifiedActor(user)) return false;
  if (NEVER_GRANTED_PERMISSIONS.has(permission)) return false;
  // The administrator may do everything that is allowed at all. Everyone else gets exactly what
  // their role was given in the permission matrix.
  if (isPlatformAdminActor(user)) return true;
  return user!.status === 'active' && hasPermission(user!.role, permission);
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
  invitations.clear();
  passwordResets.clear();
  ipFailures.clear();
  adminEmailSentAt.clear();
  googleCertCache = null;
}

// =========================================================================
// DATABASE PERSISTENCE (accounts, sessions, audit trail). See db.ts.
// =========================================================================
export function registerAuthPersistence(): void {
  registerValue<string[]>({
    key: 'admin_alerts_read',
    read: () => Array.from(readAdminAlertIds),
    hydrate: (v) => {
      readAdminAlertIds.clear();
      for (const id of Array.isArray(v) ? v : []) if (typeof id === 'string') readAdminAlertIds.add(id);
    },
  });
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
      for (const a of rows) {
        // A Google account is admin only while its email is in ADMIN_EMAIL.
        if (a.authSource === 'google' && a.isAdmin && !isSuperAdminEmail(a.email)) a.isAdmin = false;
        accountsByUserId.set(a.userId, a);
      }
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

  registerCollection<InvitationRecord>({
    table: 'invitations',
    id: (i) => i.id,
    read: () => Array.from(invitations.values()),
    hydrate: (rows) => {
      invitations.clear();
      for (const i of rows) invitations.set(i.id, i);
    },
    orderBy: 'seq ASC',
  });

  registerCollection<PasswordResetRecord>({
    table: 'password_resets',
    id: (r) => r.id,
    read: () => {
      const now = Date.now();
      for (const [id, r] of passwordResets) if (r.expiresAtMs < now - 86_400_000) passwordResets.delete(id);
      return Array.from(passwordResets.values());
    },
    hydrate: (rows) => {
      passwordResets.clear();
      const now = Date.now();
      for (const r of rows) if (r.expiresAtMs >= now - 86_400_000) passwordResets.set(r.id, r);
    },
    orderBy: 'seq ASC',
  });

  // Role permissions edited by the administrator (empty until something is changed).
  registerValue<Record<string, unknown>>({
    key: 'role_permissions',
    read: () => getRolePermissionOverrides() as Record<string, unknown>,
    hydrate: (v) => setRolePermissionOverrides(v),
  });

}
