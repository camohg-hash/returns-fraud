// Audit helper: create a test account, sign in and pass the authenticator (TOTP) step
// so API checks can run as any role. Test-only; talks to the local server.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const BASE = process.env.BASE_URL || 'http://localhost:3000';
const env = Object.fromEntries(
  fs.readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split('\n').filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()])
);
// Staff accounts are now created through one-time invitations by the administrator.
// Set AUDIT_ADMIN_TOKEN to an MFA-verified administrator session token to let register() do that.
export const ADMIN_TOKEN = process.env.AUDIT_ADMIN_TOKEN || '';
export const TEST_PASSWORD = env.QA_TEST_PASSWORD;
if (!TEST_PASSWORD || TEST_PASSWORD.length < 12) throw new Error('Set QA_TEST_PASSWORD in .env (12+ characters, not a common password).');
export const API_KEY = env.FRAUD_AGENT_API_KEY;
export const RMS_SECRET = env.RMS_WEBHOOK_SECRET;

const CONSOLE_HEADERS = {
  'content-type': 'application/json',
  'x-requested-with': 'ReturnsFraudConsole',
  origin: BASE,
};

export async function call(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...CONSOLE_HEADERS, ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json, headers: res.headers };
}

function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret, offsetSteps = 0) {
  const step = Math.floor(Date.now() / 1000 / 30) + offsetSteps;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}

async function challenge(action, userId) {
  const r = await call('POST', '/api/auth/challenge', { body: { action, userId } });
  return r.json.challenge_token;
}

export async function register(userId, role, { password = TEST_PASSWORD } = {}) {
  if (!ADMIN_TOKEN) throw new Error('register(): set AUDIT_ADMIN_TOKEN (an MFA-verified admin session token); accounts are created by invitation.');
  const inv = await call('POST', '/api/auth/invitations', {
    token: ADMIN_TOKEN,
    body: { email: `${userId}@example.com`, role, storeId: '', displayName: `QA ${role}` },
  });
  const invite = inv.json.link && new URL(inv.json.link).searchParams.get('invite');
  if (!invite) return inv;
  return call('POST', '/api/auth/invitations/accept', {
    body: { token: invite, userId, displayName: `QA ${role}`, password, verificationChallenge: await challenge('register', userId) },
  });
}

export async function login(userId, password = TEST_PASSWORD, mfaCode) {
  return call('POST', '/api/auth/login', {
    body: { userId, password, verificationChallenge: await challenge('login', userId), mfaCode },
  });
}

// Register (if needed), sign in, enrol MFA and return an MFA-verified session token.
export async function sessionFor(userId, role) {
  await register(userId, role);
  const l = await login(userId);
  if (!l.json.token) throw new Error(`login ${userId}: ${JSON.stringify(l.json)}`);
  const e = await call('POST', '/api/auth/mfa/enroll', { token: l.json.token });
  if (!e.json.secret) throw new Error(`enroll ${userId}: ${JSON.stringify(e.json)}`);
  const c = await call('POST', '/api/auth/mfa/confirm', { token: l.json.token, body: { code: totp(e.json.secret) } });
  if (!c.json.token) throw new Error(`confirm ${userId}: ${JSON.stringify(c.json)}`);
  return { token: c.json.token, secret: e.json.secret, user: c.json.user };
}

export const api = (method, path, body, key = API_KEY) =>
  call(method, path, { body, headers: { authorization: `Bearer ${key}` } });
