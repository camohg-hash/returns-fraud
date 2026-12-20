/**
 * Password rules for new passwords (AUTH-07):
 *  - 12 to 128 characters
 *  - not a very common password, not built from the User ID or email, not a simple pattern
 *  - not found in known data breaches (Have I Been Pwned "range" service; only the first
 *    5 characters of the password's SHA-1 are sent, never the password)
 */
import crypto from 'node:crypto';
import { PASSWORD_MAX_LEN, PASSWORD_MIN_LEN } from '../engine/rbac.ts';

const COMMON_PASSWORDS = new Set(
  (
    'password,password1,password12,password123,password1234,passw0rd,p@ssw0rd,p@ssword,letmein,welcome,welcome1,' +
    'admin,administrator,administrator1,qwerty,qwerty123,qwertyuiop,asdfghjkl,zxcvbnm,1qaz2wsx,iloveyou,monkey,' +
    'dragon,football,baseball,abc123,trustno1,sunshine,princess,master,shadow,superman,michael,login,changeme,' +
    'changeme123,default,secret,test,test123,testtest,qazwsx,starwars,whatever,freedom,passpass,hello123,' +
    'tudu,tudu123,returnsfraud,fraudagent,returns123,charlie,mustang,access,flower,hottie,jordan,hunter,ranger'
  ).split(',')
);

function isSimplePattern(password: string): boolean {
  const lower = password.toLowerCase();
  if (/^(.)\1+$/.test(lower)) return true; // aaaaaaaaaaaa
  if (/^(.{1,4})\1{2,}$/.test(lower)) return true; // abcabcabcabc
  const digits = '01234567890123456789';
  const letters = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz';
  const keyboard = 'qwertyuiopasdfghjklzxcvbnm';
  for (const run of [digits, letters, keyboard]) {
    if (run.includes(lower) || run.split('').reverse().join('').includes(lower)) return true;
  }
  return false;
}

/** Quick checks that need no network. Returns an error message, or null when acceptable. */
export function checkPasswordLocally(
  password: string,
  context: { userId?: string; email?: string } = {}
): string | null {
  if (password.length < PASSWORD_MIN_LEN || password.length > PASSWORD_MAX_LEN) {
    return `Password must be between ${PASSWORD_MIN_LEN} and ${PASSWORD_MAX_LEN} characters.`;
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(lower.replace(/[^a-z0-9@]/g, ''))) {
    return 'This password is too common. Choose something harder to guess.';
  }
  if (isSimplePattern(password)) {
    return 'This password is a simple pattern. Use a longer mix of words, numbers or symbols.';
  }
  const idPart = (context.userId ?? '').toLowerCase();
  const emailLocal = (context.email ?? '').toLowerCase().split('@')[0] ?? '';
  for (const part of [idPart, emailLocal]) {
    if (part.length >= 4 && lower.includes(part)) {
      return 'The password must not contain your User ID or email name.';
    }
  }
  if (new Set(password).size < 5) {
    return 'The password uses too few different characters.';
  }
  return null;
}

/**
 * Asks the Have I Been Pwned range service whether the password appears in known breaches.
 * If the service cannot be reached the check is skipped (sign-up must not depend on a third party).
 * Set PASSWORD_BREACH_CHECK=off to turn it off.
 */
export async function isPasswordBreached(password: string): Promise<boolean> {
  if ((process.env.PASSWORD_BREACH_CHECK ?? '').toLowerCase() === 'off') return false;
  const sha1 = crypto.createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'returns-fraud-agent' },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const body = await res.text();
    for (const line of body.split('\n')) {
      const [hashSuffix, count] = line.trim().split(':');
      if (hashSuffix === suffix && Number(count) > 0) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Full check used when a password is created or changed. */
export async function checkNewPassword(
  password: string,
  context: { userId?: string; email?: string } = {}
): Promise<string | null> {
  const local = checkPasswordLocally(password, context);
  if (local) return local;
  if (await isPasswordBreached(password)) {
    return 'This password appears in known data breaches. Choose a different one.';
  }
  return null;
}
