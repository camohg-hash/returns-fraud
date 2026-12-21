// Shared by the server and the browser (the built-in tests run in the browser), so it lives in src/engine.
import { RETURN_REASONS, suggestReason } from './models.ts';

// Input checks for return requests sent to the scoring API (SCORE-03 / SCORE-04).
// A return with unknown, missing or impossible data is refused with a clear list,
// instead of being silently scored (and possibly approved) on bad data.

export const KNOWN_RETURN_FIELDS = new Set<string>([
  'request_id', 'merchant_id', 'priority', 'region', 'device_id', 'customer', 'items', 'order_date',
  'return_date', 'reason', 'opened', 'original_packaging', 'history', 'tags_removed', 'wear_detected',
  'bracketing_variant_count', 'policy_window_days', 'purchase_store_id', 'return_store_id',
  'cross_store_mismatch', 'unmatched_purchase_record', 'orc_theft_alert', 'no_receipt_return',
  'receipt_tampered', 'receipt_duplicate_count', 'serial_mismatch', 'counterfeit_or_wrong_item',
  'empty_box_confirmed', 'original_payment_method', 'refund_method', 'carrier_weight_discrepancy_pct',
  'ftid_scan_anomaly', 'active_chargeback_dispute', 'instant_refund_requested', 'carrier_verified_drop',
  'promo_arbitrage_detected', 'gift_card_id', 'gift_card_loaded', 'gift_card_payment_recorded',
  'gift_card_activated', 'gift_card_balance_spent', 'gift_card_loaded_amount', 'gift_card_spent_amount',
  'gift_card_load_event', 'GiftcardLoad', 'money_order_serial', 'money_order_issuer', 'money_order_amount',
  'money_order_tender_amount', 'money_order_payment_recorded', 'money_order_counterfeit_or_altered',
  'money_order_duplicate_serial', 'money_order_presentment_count', 'money_order_voided_after_issuance',
  'money_order_structuring_count_24h', 'money_order_cumulative_24h', 'money_order_cash_refund_demanded',
  'money_order_event', 'MoneyOrderEvent', 'employee_override_flag', 'manager_override_flag', 'register_id',
  'redemption_delay', 'employee_risk_score', 'store_risk_score', 'ml_features',
  'gift_card_activated_then_voided', 'pos_offline_mode', 'rapid_load_redeem', 'manager_override_count_24h',
  'excessive_manager_overrides', 'minutes_before_shift_end', 'loaded_near_shift_end',
  'cards_loaded_below_threshold_count', 'threshold_structuring_detected', 'activation_employee_id',
  'redemption_employee_id', 'same_employee_full_lifecycle', 'created_from_suspended_or_canceled_sale',
  'source_sale_status',
]);

export const KNOWN_CUSTOMER_FIELDS = new Set<string>([
  'customer_id', 'email', 'account_created', 'lifetime_orders', 'lifetime_returns', 'prior_fraud_flags',
  'loyalty_tier', 'linked_accounts_count', 'device_fingerprint', 'device_id', 'distinct_stores_returned_30d',
  'returns_last_90_days', 'serial_return_streak', 'prior_chargebacks', 'prior_late_returns',
  'prior_instant_refund_defaults',
]);

export const KNOWN_ITEM_FIELDS = new Set<string>(['sku', 'name', 'category', 'unit_price', 'quantity']);

// Fields the fraud score depends on. If they are absent the return cannot be scored safely.
export const REQUIRED_CUSTOMER_FIELDS = [
  'customer_id', 'account_created', 'lifetime_orders', 'lifetime_returns', 'prior_fraud_flags',
] as const;
const COUNT_CUSTOMER_FIELDS = [
  'linked_accounts_count', 'distinct_stores_returned_30d', 'returns_last_90_days', 'serial_return_streak',
  'prior_chargebacks', 'prior_late_returns', 'prior_instant_refund_defaults',
] as const;
const COUNT_RETURN_FIELDS = ['bracketing_variant_count', 'receipt_duplicate_count', 'manager_override_count_24h'] as const;
const BOOLEAN_RETURN_FIELDS = [
  'opened', 'original_packaging', 'tags_removed', 'wear_detected', 'cross_store_mismatch', 'unmatched_purchase_record',
  'orc_theft_alert', 'no_receipt_return', 'receipt_tampered', 'serial_mismatch', 'counterfeit_or_wrong_item',
  'empty_box_confirmed', 'ftid_scan_anomaly', 'active_chargeback_dispute', 'instant_refund_requested',
  'carrier_verified_drop', 'promo_arbitrage_detected',
] as const;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const REQUIRED_RETURN_FIELDS = ['order_date', 'return_date', 'reason'] as const;

/** Largest accepted quantity of one line item. */
export const MAX_ITEM_QUANTITY = 1000;
/** Largest accepted price of one item (USD). A bigger number is almost always a typing mistake. */
export const MAX_ITEM_PRICE = 1_000_000;
/** A date may be at most this far ahead of the server clock (clock skew between systems). */
const FUTURE_TOLERANCE_MS = 24 * 3600 * 1000;
const EARLIEST_YEAR = 2000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function parseDate(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

export interface ReturnValidationResult {
  errors: string[];
  unknownFields: string[];
  missingFields: string[];
}

/**
 * @param checkUnknown  true for canonical bodies sent by the caller (names must match the documented ones).
 *                      false for requests already built from a field mapping.
 */
export function validateReturnData(
  raw: unknown,
  opts: { checkUnknown: boolean; now?: number } = { checkUnknown: true }
): ReturnValidationResult {
  const now = opts.now ?? Date.now();
  const errors: string[] = [];
  const unknownFields: string[] = [];
  const missingFields: string[] = [];
  if (!isRecord(raw)) {
    return { errors: ['Return request must be a JSON object.'], unknownFields, missingFields };
  }
  const customer = isRecord(raw.customer) ? raw.customer : {};

  // SCORE-03: names we do not recognise (e.g. priorFraudFlags instead of prior_fraud_flags)
  if (opts.checkUnknown) {
    for (const k of Object.keys(raw)) if (!KNOWN_RETURN_FIELDS.has(k)) unknownFields.push(k);
    for (const k of Object.keys(customer)) if (!KNOWN_CUSTOMER_FIELDS.has(k)) unknownFields.push(`customer.${k}`);
    if (Array.isArray(raw.items)) {
      raw.items.forEach((it, i) => {
        if (isRecord(it)) {
          for (const k of Object.keys(it)) if (!KNOWN_ITEM_FIELDS.has(k)) unknownFields.push(`items[${i}].${k}`);
        }
      });
    }
  }
  // SCORE-03: fields the score cannot work without
  for (const k of REQUIRED_RETURN_FIELDS) {
    const v = raw[k];
    if (v === undefined || v === null || v === '') missingFields.push(k);
  }
  for (const k of REQUIRED_CUSTOMER_FIELDS) {
    const v = customer[k];
    if (v === undefined || v === null || v === '') missingFields.push(`customer.${k}`);
  }
  if (unknownFields.length) {
    errors.push(
      `Unknown field(s): ${unknownFields.join(', ')}. Only documented field names are accepted (check spelling, e.g. prior_fraud_flags).`
    );
  }
  if (missingFields.length) {
    errors.push(`Missing required field(s): ${missingFields.join(', ')}.`);
  }

  // SCORE-04: impossible values
  const orderT = parseDate(raw.order_date);
  const returnT = parseDate(raw.return_date);
  const earliest = Date.UTC(EARLIEST_YEAR, 0, 1);
  const check = (label: string, value: unknown, t: number | null) => {
    if (value === undefined || value === null || value === '') return;
    if (t === null) errors.push(`${label} is not a valid date.`);
    else if (t < earliest) errors.push(`${label} is before the year ${EARLIEST_YEAR}.`);
    else if (t > now + FUTURE_TOLERANCE_MS) errors.push(`${label} is in the future.`);
  };
  check('order_date', raw.order_date, orderT);
  check('return_date', raw.return_date, returnT);
  if (orderT !== null && returnT !== null && returnT < orderT) {
    errors.push('return_date is before order_date.');
  }
  const createdT = parseDate(customer.account_created);
  check('customer.account_created', customer.account_created, createdT);

  for (const k of ['lifetime_orders', 'lifetime_returns', 'prior_fraud_flags'] as const) {
    if (customer[k] !== undefined && customer[k] !== null && !isCount(customer[k])) {
      errors.push(`customer.${k} must be a whole number of 0 or more.`);
    }
  }
  if (
    isCount(customer.lifetime_orders) &&
    isCount(customer.lifetime_returns) &&
    customer.lifetime_returns > customer.lifetime_orders
  ) {
    errors.push(
      `customer.lifetime_returns (${customer.lifetime_returns}) cannot be more than customer.lifetime_orders (${customer.lifetime_orders}).`
    );
  }

  // API-15: reason, email, other counts and yes/no flags
  if (raw.reason !== undefined && raw.reason !== null && raw.reason !== '') {
    if (typeof raw.reason !== 'string' || !(RETURN_REASONS as readonly string[]).includes(raw.reason)) {
      const hint = suggestReason(raw.reason);
      errors.push(
        `reason "${String(raw.reason).slice(0, 40)}" is not allowed.${hint ? ` Did you mean "${hint}"?` : ''} Use one of: ${RETURN_REASONS.join(', ')} (or a word your shop has set up under Rules).`
      );
    }
  }
  if (customer.email !== undefined && customer.email !== null && customer.email !== '') {
    if (typeof customer.email !== 'string' || customer.email.length > 254 || !EMAIL_PATTERN.test(customer.email)) {
      errors.push('customer.email is not a valid email address.');
    }
  }
  for (const k of COUNT_CUSTOMER_FIELDS) {
    if (customer[k] !== undefined && customer[k] !== null && !isCount(customer[k])) {
      errors.push(`customer.${k} must be a whole number of 0 or more.`);
    }
  }
  for (const k of COUNT_RETURN_FIELDS) {
    if (raw[k] !== undefined && raw[k] !== null && !isCount(raw[k])) {
      errors.push(`${k} must be a whole number of 0 or more.`);
    }
  }
  if (raw.policy_window_days !== undefined && raw.policy_window_days !== null) {
    const w = raw.policy_window_days;
    if (typeof w !== 'number' || !Number.isInteger(w) || w < 1 || w > 365) {
      errors.push('policy_window_days must be a whole number from 1 to 365.');
    }
  }
  for (const k of BOOLEAN_RETURN_FIELDS) {
    if (raw[k] !== undefined && raw[k] !== null && typeof raw[k] !== 'boolean') {
      errors.push(`${k} must be true or false.`);
    }
  }
  if (raw.merchant_id !== undefined && raw.merchant_id !== null && typeof raw.merchant_id !== 'string') {
    errors.push('merchant_id must be text.');
  }

  if (Array.isArray(raw.items)) {
    raw.items.forEach((it, i) => {
      if (!isRecord(it)) return;
      const p = it.unit_price;
      if (p !== undefined && (typeof p !== 'number' || !Number.isFinite(p))) {
        errors.push(`items[${i}].unit_price must be a number.`);
      } else if (typeof p === 'number' && p <= 0) {
        errors.push(`items[${i}].unit_price must be greater than 0.`);
      } else if (typeof p === 'number' && p > MAX_ITEM_PRICE) {
        errors.push(`items[${i}].unit_price is unrealistically high (the most accepted is ${MAX_ITEM_PRICE}).`);
      }
      if (it.quantity !== undefined) {
        const q = it.quantity;
        if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > MAX_ITEM_QUANTITY) {
          errors.push(`items[${i}].quantity must be a whole number from 1 to ${MAX_ITEM_QUANTITY}.`);
        }
      }
    });
  }
  return { errors, unknownFields, missingFields };
}
