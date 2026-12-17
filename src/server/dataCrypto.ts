/**
 * Encryption for secrets stored in the database (for example the authenticator
 * secret behind a person's 6-digit code). AES-256-GCM with a key taken from the
 * DATA_ENCRYPTION_KEY setting. The key lives in the server settings, never in
 * the database, so a stolen database copy does not expose the secrets.
 */
import crypto from 'node:crypto';

const PREFIX = 'enc:v1:';

function getKey(): Buffer | null {
  const raw = process.env.DATA_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  if (raw.length < 16) {
    throw new Error('DATA_ENCRYPTION_KEY must be at least 16 characters.');
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

/** Call at start-up: production must have a key; development warns once. */
export function assertEncryptionConfigured(): void {
  const key = getKey();
  if (key) return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('DATA_ENCRYPTION_KEY is required in production.');
  }
  console.warn(
    '[db] DATA_ENCRYPTION_KEY is not set: authenticator secrets are stored unencrypted. Set it before any real use.'
  );
}

export function encryptField(plain: string | null): string | null {
  if (plain === null || plain === undefined) return null;
  if (plain.startsWith(PREFIX)) return plain;
  const key = getKey();
  if (!key) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`;
}

export function decryptField(stored: string | null): string | null {
  if (stored === null || stored === undefined) return null;
  if (!stored.startsWith(PREFIX)) return stored; // saved before a key was set
  const key = getKey();
  if (!key) throw new Error('Encrypted data found but DATA_ENCRYPTION_KEY is not set.');
  const [iv, tag, ct] = stored.slice(PREFIX.length).split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}
