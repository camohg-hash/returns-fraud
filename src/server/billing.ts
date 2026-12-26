import crypto from 'node:crypto';
import { registerCollection, registerValue } from './db.ts';
import type { MerchantPlanTier } from '../engine/tenants.ts';

/**
 * Manual payment records (SHOP-06). There is no online payment: the administrator records each
 * payment by hand after the money arrives (bank transfer, cheque, cash, card taken elsewhere ...).
 * Records are never deleted; a wrong one is voided with a reason, and every change is logged.
 */
export const PAYMENT_METHODS = ['bank_transfer', 'cheque', 'cash', 'card_offline', 'paypal', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'] as const;

export interface PaymentRecord {
  paymentId: string;
  invoiceNumber: string;
  merchantId: string;
  amount: number;
  currency: string;
  method: PaymentMethod;
  /** Bank reference, cheque number, receipt number ... */
  reference: string;
  planTier: MerchantPlanTier;
  /** Dates (YYYY-MM-DD) the payment covers. */
  periodStart: string;
  periodEnd: string;
  receivedOn: string;
  note: string;
  /** The amount equals the plan price set by the administrator. */
  matchesPlanPrice: boolean;
  status: 'recorded' | 'voided';
  recordedBy: string;
  recordedAt: string;
  voidedBy?: string;
  voidedAt?: string;
  voidReason?: string;
}

export interface PlanChangeRecord {
  changeId: string;
  merchantId: string;
  from: MerchantPlanTier;
  to: MerchantPlanTier;
  changedBy: string;
  changedAt: string;
  reason: string;
  paymentId?: string;
}

export type PlanPrices = Record<MerchantPlanTier, number>;
// Placeholder prices until the administrator sets the real ones.
const DEFAULT_PRICES: PlanPrices = { starter: 99, growth: 299, enterprise: 999 };

const payments: PaymentRecord[] = [];
const planChanges: PlanChangeRecord[] = [];
let prices: PlanPrices = { ...DEFAULT_PRICES };
let invoiceSeq = 0;

const MAX_AMOUNT = 10_000_000;
const MAX_PERIOD_DAYS = 400;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateMs(d: string): number | null {
  if (!DATE_RE.test(d)) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) return null; // 2026-02-31 etc.
  return t;
}

export function getPlanPrices(): PlanPrices {
  return { ...prices };
}

export function setPlanPrices(input: unknown): { ok: true; prices: PlanPrices } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Send prices for starter, growth and enterprise.' };
  const next: PlanPrices = { ...prices };
  for (const tier of ['starter', 'growth', 'enterprise'] as const) {
    const v = (input as Record<string, unknown>)[tier];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_AMOUNT) {
      return { ok: false, error: `The ${tier} price must be a number from 0 to ${MAX_AMOUNT.toLocaleString()}.` };
    }
    next[tier] = Math.round(v * 100) / 100;
  }
  prices = next;
  return { ok: true, prices: getPlanPrices() };
}

export function listPaymentsFor(merchantId?: string): PaymentRecord[] {
  return payments
    .filter((p) => !merchantId || p.merchantId === merchantId)
    .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
    .map((p) => ({ ...p }));
}

export function listPlanChanges(merchantId?: string): PlanChangeRecord[] {
  return planChanges
    .filter((c) => !merchantId || c.merchantId === merchantId)
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt))
    .map((c) => ({ ...c }));
}

export function recordPlanChange(input: Omit<PlanChangeRecord, 'changeId' | 'changedAt'>): PlanChangeRecord {
  const rec: PlanChangeRecord = {
    ...input,
    changeId: `chg_${crypto.randomBytes(6).toString('hex')}`,
    changedAt: new Date().toISOString(),
  };
  planChanges.unshift(rec);
  if (planChanges.length > 20_000) planChanges.length = 20_000;
  return rec;
}

/** Checks and saves one manual payment. `now` is only for tests. */
export function recordPayment(
  input: {
    merchantId: string;
    amount: unknown;
    currency?: unknown;
    method: unknown;
    reference: unknown;
    planTier: unknown;
    periodStart: unknown;
    periodEnd: unknown;
    receivedOn: unknown;
    note?: unknown;
  },
  recordedBy: string,
  now: number = Date.now()
): { ok: true; payment: PaymentRecord } | { ok: false; status: number; error: string } {
  const bad = (error: string, status = 400) => ({ ok: false as const, status, error });
  const amount = typeof input.amount === 'number' ? input.amount : Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    return bad(`Amount must be more than 0 and at most ${MAX_AMOUNT.toLocaleString()}.`);
  }
  const roundedAmount = Math.round(amount * 100) / 100;
  if (Math.abs(roundedAmount - amount) > 1e-9) return bad('Amount can have at most 2 decimal places.');
  const currency = String(input.currency ?? 'USD').toUpperCase();
  if (!(CURRENCIES as readonly string[]).includes(currency)) return bad(`Currency must be one of ${CURRENCIES.join(', ')}.`);
  if (!(PAYMENT_METHODS as readonly string[]).includes(String(input.method))) {
    return bad(`Payment method must be one of ${PAYMENT_METHODS.join(', ')}.`);
  }
  const method = input.method as PaymentMethod;
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (reference.length < 3 || reference.length > 64) return bad('Reference (bank reference, cheque or receipt number) must be 3 to 64 characters.');
  if (!['starter', 'growth', 'enterprise'].includes(String(input.planTier))) return bad('Plan must be starter, growth or enterprise.');
  const planTier = input.planTier as MerchantPlanTier;

  const startMs = typeof input.periodStart === 'string' ? dateMs(input.periodStart) : null;
  const endMs = typeof input.periodEnd === 'string' ? dateMs(input.periodEnd) : null;
  const recvMs = typeof input.receivedOn === 'string' ? dateMs(input.receivedOn) : null;
  if (startMs === null || endMs === null || recvMs === null) {
    return bad('Dates must be real dates in the form YYYY-MM-DD (period start, period end, date received).');
  }
  if (endMs <= startMs) return bad('Period end must be after period start.');
  if ((endMs - startMs) / 86_400_000 > MAX_PERIOD_DAYS) return bad(`One payment can cover at most ${MAX_PERIOD_DAYS} days.`);
  if (recvMs > now + 86_400_000) return bad('Date received cannot be in the future.');
  if (recvMs < Date.UTC(2020, 0, 1)) return bad('Date received is too far in the past.');
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > 500) return bad('Note can be at most 500 characters.');

  // The same reference cannot be recorded twice for the same payment method (a double entry).
  const dup = payments.find(
    (p) => p.status === 'recorded' && p.method === method && p.reference.toLowerCase() === reference.toLowerCase()
  );
  if (dup) return bad(`A payment with this ${method.replace('_', ' ')} reference is already recorded (${dup.invoiceNumber}).`, 409);
  // A shop cannot be recorded as paid twice for overlapping days.
  const overlap = payments.find(
    (p) =>
      p.status === 'recorded' &&
      p.merchantId === input.merchantId &&
      (dateMs(p.periodStart) as number) < endMs &&
      (dateMs(p.periodEnd) as number) > startMs
  );
  if (overlap) {
    return bad(`This period overlaps payment ${overlap.invoiceNumber} (${overlap.periodStart} to ${overlap.periodEnd}). Void it first if it was a mistake.`, 409);
  }

  invoiceSeq += 1;
  const year = new Date(now).getUTCFullYear();
  const payment: PaymentRecord = {
    paymentId: `pay_${crypto.randomBytes(6).toString('hex')}`,
    invoiceNumber: `INV-${year}-${String(invoiceSeq).padStart(5, '0')}`,
    merchantId: input.merchantId,
    amount: roundedAmount,
    currency,
    method,
    reference,
    planTier,
    periodStart: input.periodStart as string,
    periodEnd: input.periodEnd as string,
    receivedOn: input.receivedOn as string,
    note,
    matchesPlanPrice: currency === 'USD' && roundedAmount === prices[planTier],
    status: 'recorded',
    recordedBy,
    recordedAt: new Date(now).toISOString(),
  };
  payments.unshift(payment);
  return { ok: true, payment: { ...payment } };
}

export function voidPayment(
  paymentId: string,
  reason: unknown,
  voidedBy: string
): { ok: true; payment: PaymentRecord } | { ok: false; status: number; error: string } {
  const p = payments.find((x) => x.paymentId === paymentId);
  if (!p) return { ok: false, status: 404, error: 'Payment not found.' };
  if (p.status === 'voided') return { ok: false, status: 409, error: 'This payment is already voided.' };
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 5 || why.length > 300) return { ok: false, status: 400, error: 'Give a reason of 5 to 300 characters.' };
  p.status = 'voided';
  p.voidedBy = voidedBy;
  p.voidedAt = new Date().toISOString();
  p.voidReason = why;
  return { ok: true, payment: { ...p } };
}

export type PaymentStanding = 'never_paid' | 'paid' | 'due_soon' | 'overdue';
export interface ShopBillingStatus {
  merchantId: string;
  standing: PaymentStanding;
  paidUntil: string | null;
  daysLeft: number | null;
  lastPaymentOn: string | null;
  totalPaid: Record<string, number>;
  /** Overdue past the grace days: the shop's API calls are refused until a payment is recorded. */
  blocked: boolean;
  /** The day the block started (YYYY-MM-DD), or null. */
  blockedSince: string | null;
}

/** Days after the paid period ends before an overdue shop is blocked (BILLING_GRACE_DAYS, default 0). */
export function billingGraceDays(): number {
  const n = Number(process.env.BILLING_GRACE_DAYS ?? 0);
  return Number.isFinite(n) && n >= 0 ? Math.min(60, Math.floor(n)) : 0;
}

/** Reminder emails go out this many days before the paid period ends. */
export const PAYMENT_REMINDER_DAYS = 7;

export function billingStatusFor(merchantId: string, now: number = Date.now()): ShopBillingStatus {
  const own = payments.filter((p) => p.merchantId === merchantId && p.status === 'recorded');
  const totalPaid: Record<string, number> = {};
  for (const p of own) totalPaid[p.currency] = Math.round(((totalPaid[p.currency] ?? 0) + p.amount) * 100) / 100;
  // A shop that never paid is not blocked (new shops start before their first payment).
  if (own.length === 0) return { merchantId, standing: 'never_paid', paidUntil: null, daysLeft: null, lastPaymentOn: null, totalPaid, blocked: false, blockedSince: null };
  const paidUntil = own.map((p) => p.periodEnd).sort().at(-1) as string;
  const lastPaymentOn = own.map((p) => p.receivedOn).sort().at(-1) as string;
  const daysLeft = Math.ceil(((dateMs(paidUntil) as number) - now) / 86_400_000);
  const standing: PaymentStanding = daysLeft < 0 ? 'overdue' : daysLeft <= PAYMENT_REMINDER_DAYS ? 'due_soon' : 'paid';
  // The paid period includes its last day; the block starts the day after it, plus any grace days.
  const blockStartMs = (dateMs(paidUntil) as number) + (1 + billingGraceDays()) * 86_400_000;
  const enforce = process.env.BILLING_BLOCK_OVERDUE !== 'false';
  const blocked = enforce && standing === 'overdue' && now >= blockStartMs;
  const blockedSince = blocked ? new Date(blockStartMs).toISOString().slice(0, 10) : null;
  return { merchantId, standing, paidUntil, daysLeft, lastPaymentOn, totalPaid, blocked, blockedSince };
}

/** Payment notices already emailed, as "<shop>:<paid until>:<kind>" (saved, so none is sent twice). */
const sentNotices = new Set<string>();
const MAX_SENT_NOTICES = 5000;

export function wasNoticeSent(key: string): boolean {
  return sentNotices.has(key);
}

export function markNoticeSent(key: string): void {
  sentNotices.add(key);
  while (sentNotices.size > MAX_SENT_NOTICES) {
    const oldest = sentNotices.values().next().value;
    if (oldest === undefined) break;
    sentNotices.delete(oldest);
  }
}

export function resetBillingForTests(): void {
  payments.length = 0;
  planChanges.length = 0;
  prices = { ...DEFAULT_PRICES };
  invoiceSeq = 0;
}

// DATABASE PERSISTENCE (payments, plan changes, plan prices). See db.ts.
export function registerBillingPersistence(): void {
  registerCollection<PaymentRecord>({
    table: 'payments',
    id: (p) => p.paymentId,
    extraColumns: ['merchant_id', 'status'],
    extra: (p) => [p.merchantId, p.status],
    keepWhenTrimmed: true,
    read: () => payments,
    hydrate: (rows) => {
      payments.length = 0;
      payments.push(...rows);
      invoiceSeq = rows.reduce((max, r) => Math.max(max, Number(r.invoiceNumber.split('-')[2]) || 0), 0);
    },
    orderBy: 'seq ASC',
  });
  registerCollection<PlanChangeRecord>({
    table: 'plan_changes',
    id: (c) => c.changeId,
    extraColumns: ['merchant_id'],
    extra: (c) => [c.merchantId],
    immutable: true,
    keepWhenTrimmed: true,
    read: () => planChanges,
    hydrate: (rows) => {
      planChanges.length = 0;
      planChanges.push(...rows);
    },
    orderBy: 'seq ASC',
  });
  registerValue<string[]>({
    key: 'billing_notices_sent',
    read: () => Array.from(sentNotices),
    hydrate: (v) => {
      sentNotices.clear();
      for (const k of Array.isArray(v) ? v : []) if (typeof k === 'string') sentNotices.add(k);
    },
  });
  registerValue<PlanPrices>({
    key: 'plan_prices',
    read: () => prices,
    hydrate: (v) => {
      prices = { ...DEFAULT_PRICES, ...v };
    },
  });
}
