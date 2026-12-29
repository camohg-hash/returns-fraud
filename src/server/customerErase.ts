/**
 * Erasing one customer's personal data (privacy requests under GDPR / CCPA).
 *
 * A record "belongs" to the customer when it contains their email address. In such a record:
 *  - every copy of the email, anywhere in the text, becomes a stand-in address (erased-xxxx@erased.invalid);
 *  - in the customer's own object (the one holding the email) and the object around it, personal fields
 *    (name, phone, address, device and IP details, customer ID) are replaced.
 * Numbers, dates, reasons, scores and decisions stay, so the fraud figures and shop totals do not change.
 * The stand-in is the same for one customer in one shop, so their returns still group together.
 */
import crypto from 'node:crypto';

const EMAIL_KEYS = new Set(['email', 'customer_email', 'customeremail', 'contact_email']);
const ID_KEYS = new Set(['customer_id', 'customerid']);
const PERSONAL_KEYS = new Set([
  'name', 'first_name', 'last_name', 'full_name', 'firstname', 'lastname', 'fullname', 'customer_name', 'customername',
  'phone', 'phone_number', 'phonenumber', 'mobile',
  'address', 'address1', 'address2', 'address_line1', 'address_line2', 'street', 'zip', 'postal_code', 'postcode',
  'shipping_address', 'billing_address', 'shippingaddress', 'billingaddress',
  'ip', 'ip_address', 'ipaddress', 'user_agent', 'useragent',
  'device_fingerprint', 'device_id', 'devicefingerprint', 'deviceid',
]);

export interface EraseTarget {
  /** Lower-case email address of the customer. */
  email: string;
  /** Only this shop's records; null = every shop. */
  shop: string | null;
}

export const ERASE_EMAIL_REGEX = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

export function pseudonymFor(target: EraseTarget, shopOfRecord: string | null): string {
  const h = crypto.createHash('sha256').update(`${shopOfRecord ?? target.shop ?? ''}|${target.email}`).digest('hex');
  return `erased-${h.slice(0, 12)}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** First merchant_id found in the record (its shop), or null. */
export function shopOfRecord(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  const obj = value as Record<string, unknown>;
  const direct = obj.merchant_id ?? obj.merchantId ?? obj.shopId;
  if (typeof direct === 'string' && direct.trim()) return direct.trim().toLowerCase();
  for (const v of Object.values(obj)) {
    const found = shopOfRecord(v, depth + 1);
    if (found) return found;
  }
  return null;
}

export function recordMentions(value: unknown, email: string): boolean {
  try {
    return JSON.stringify(value ?? null).toLowerCase().includes(email);
  } catch {
    return false;
  }
}

/** Whether this record should be erased for the target (mentions the email, and is in the chosen shop). */
export function recordMatches(value: unknown, target: EraseTarget): boolean {
  if (!recordMentions(value, target.email)) return false;
  if (!target.shop) return true;
  const shop = shopOfRecord(value);
  // A record with no shop (for example an alert) that names this customer is erased too.
  return shop === null || shop === target.shop;
}

/**
 * Erases the customer's details inside the record, changing it in place. Returns true when anything changed.
 * Call only for records where recordMatches is true.
 */
export function eraseInRecord(record: unknown, target: EraseTarget): boolean {
  if (!record || typeof record !== 'object') return false;
  const pseudo = pseudonymFor(target, shopOfRecord(record));
  const pseudoEmail = `${pseudo}@erased.invalid`;
  const emailRe = new RegExp(escapeRegExp(target.email), 'gi');
  let changed = false;

  const ownsTarget = (obj: Record<string, unknown>) =>
    Object.entries(obj).some(([k, v]) => EMAIL_KEYS.has(k.toLowerCase()) && typeof v === 'string' && v.trim().toLowerCase() === target.email);

  const scrubPersonal = (obj: Record<string, unknown>) => {
    for (const key of Object.keys(obj)) {
      const k = key.toLowerCase();
      const v = obj[key];
      if (v === null || v === undefined) continue;
      if (EMAIL_KEYS.has(k) && typeof v === 'string') {
        if (v !== pseudoEmail) {
          obj[key] = pseudoEmail;
          changed = true;
        }
      } else if (ID_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number')) {
        if (v !== pseudo) {
          obj[key] = pseudo;
          changed = true;
        }
      } else if (PERSONAL_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'object')) {
        if (v !== '[erased]') {
          obj[key] = '[erased]';
          changed = true;
        }
      }
    }
  };

  const walk = (value: unknown, parent: Record<string, unknown> | null, depth: number): unknown => {
    if (depth > 12) return value;
    if (typeof value === 'string') {
      if (value.toLowerCase().includes(target.email)) {
        changed = true;
        return value.replace(emailRe, pseudoEmail);
      }
      return value;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) value[i] = walk(value[i], parent, depth + 1);
      return value;
    }
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      if (ownsTarget(obj)) {
        scrubPersonal(obj);
        if (parent) scrubPersonal(parent);
      }
      for (const key of Object.keys(obj)) obj[key] = walk(obj[key], obj, depth + 1);
      return obj;
    }
    return value;
  };

  walk(record, null, 0);
  return changed;
}
