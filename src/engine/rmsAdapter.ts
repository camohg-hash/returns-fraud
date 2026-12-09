import type { DecisionAction, GiftcardLoad, Item, ReturnRequest } from './models.ts';
import { sanitizeSingleLineText } from './promptSecurity.ts';

export type RmsPlatformId = 'shopify' | 'loop' | 'narvar' | 'returnly' | 'custom';

export interface RmsFieldMapping {
  request_id: string;
  customer_id: string;
  customer_email: string;
  account_created: string;
  lifetime_orders: string;
  lifetime_returns: string;
  prior_fraud_flags: string;
  loyalty_tier: string;
  items_path: string;
  item_sku: string;
  item_name: string;
  item_category: string;
  item_unit_price: string;
  item_quantity: string;
  order_date: string;
  return_date: string;
  reason: string;
  opened: string;
  original_packaging: string;
}

export interface RmsRoutingPolicy {
  approveAction: string;
  manualReviewAction: string;
  denyAction: string;
  timeoutFallback: DecisionAction;
  enforceSerialGate: boolean;
}

export interface RmsConnectorPreset {
  id: RmsPlatformId;
  name: string;
  webhookEvent: string;
  description: string;
  mapping: RmsFieldMapping;
  reasonAliases: Record<string, string>;
  samplePayload: Record<string, unknown>;
}

export const DEFAULT_ROUTING_POLICY: RmsRoutingPolicy = {
  approveAction: 'Auto-approve RMA and generate prepaid return label immediately',
  manualReviewAction: 'Pause instant refund, queue ticket for Fraud Operations review',
  denyAction: 'Block automated RMA issuance and trigger policy review notification',
  timeoutFallback: 'manual_review',
  enforceSerialGate: true,
};

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Safely resolves a dot-separated path (e.g. "customer.stats.orders_count")
 * against an untrusted JSON object while blocking prototype traversal.
 */
export function getPathValue(obj: unknown, pathExpr: string): unknown {
  if (!obj || typeof obj !== 'object' || !pathExpr.trim()) {
    return undefined;
  }
  const segments = pathExpr
    .trim()
    .split('.')
    .filter((s) => s.length > 0);
  let current: unknown = obj;
  for (const seg of segments) {
    if (FORBIDDEN_PATH_KEYS.has(seg)) {
      return undefined;
    }
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

function toBoolean(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (['true', 'yes', '1', 'opened', 'unsealed'].includes(lower)) return true;
    if (['false', 'no', '0', 'sealed', 'unopened', 'missing'].includes(lower)) return false;
  }
  if (typeof val === 'number') return val !== 0;
  return fallback;
}

function toSafeNumber(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toIsoDate(val: unknown, fallbackIso: string): string {
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = new Date(val);
    if (Number.isFinite(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return fallbackIso;
}

/**
 * Normalizes any external Returns Management System payload into the canonical
 * ReturnRequest model required by ReturnsFraudAgent.
 */
export function normalizeRmsPayload(
  payload: Record<string, unknown>,
  mapping: RmsFieldMapping,
  reasonAliases: Record<string, string> = {}
): ReturnRequest {
  const nowIso = new Date().toISOString();
  const rawItems = getPathValue(payload, mapping.items_path);
  const itemList = Array.isArray(rawItems) ? rawItems : [];

  const items: Item[] = itemList.map((entry, idx) => {
    const skuVal = getPathValue(entry, mapping.item_sku);
    const nameVal = getPathValue(entry, mapping.item_name);
    const catVal = getPathValue(entry, mapping.item_category);
    const priceVal = getPathValue(entry, mapping.item_unit_price);
    const qtyVal = mapping.item_quantity
      ? getPathValue(entry, mapping.item_quantity)
      : 1;

    return {
      sku: sanitizeSingleLineText(String(skuVal ?? `SKU-${idx + 1}`), 80) || `SKU-${idx + 1}`,
      name: sanitizeSingleLineText(String(nameVal ?? 'Returned Item'), 200) || 'Returned Item',
      category:
        sanitizeSingleLineText(String(catVal ?? 'general'), 60).toLowerCase() || 'general',
      unit_price: Math.max(0, toSafeNumber(priceVal, 0)),
      quantity: Math.max(1, Math.round(toSafeNumber(qtyVal, 1))),
    };
  });

  const rawReason = sanitizeSingleLineText(
    String(getPathValue(payload, mapping.reason) ?? 'changed_mind'),
    160
  ).toLowerCase();
  const normalizedReason = sanitizeSingleLineText(
    reasonAliases[rawReason] ?? rawReason,
    160
  ).toLowerCase();

  const base: ReturnRequest = {
    request_id:
      sanitizeSingleLineText(
        String(getPathValue(payload, mapping.request_id) ?? `RMA-${Date.now()}`),
        120
      ) || `RMA-${Date.now()}`,
    customer: {
      customer_id:
        sanitizeSingleLineText(
          String(getPathValue(payload, mapping.customer_id) ?? 'CUST-UNKNOWN'),
          120
        ) || 'CUST-UNKNOWN',
      email:
        sanitizeSingleLineText(
          String(getPathValue(payload, mapping.customer_email) ?? 'unknown@example.com'),
          160
        ) || 'unknown@example.com',
      account_created: toIsoDate(getPathValue(payload, mapping.account_created), nowIso),
      lifetime_orders: Math.max(0, Math.round(toSafeNumber(getPathValue(payload, mapping.lifetime_orders), 1))),
      lifetime_returns: Math.max(0, Math.round(toSafeNumber(getPathValue(payload, mapping.lifetime_returns), 0))),
      prior_fraud_flags: Math.max(0, Math.round(toSafeNumber(getPathValue(payload, mapping.prior_fraud_flags), 0))),
      loyalty_tier:
        sanitizeSingleLineText(
          String(getPathValue(payload, mapping.loyalty_tier) ?? 'standard'),
          40
        ) || 'standard',
    },
    items:
      items.length > 0
        ? items
        : [{ sku: 'UNKNOWN', name: 'Unspecified Item', category: 'general', unit_price: 0 }],
    order_date: toIsoDate(getPathValue(payload, mapping.order_date), nowIso),
    return_date: toIsoDate(getPathValue(payload, mapping.return_date), nowIso),
    reason: normalizedReason || 'changed_mind',
    opened: toBoolean(getPathValue(payload, mapping.opened), false),
    original_packaging: toBoolean(getPathValue(payload, mapping.original_packaging), true),
  };

  // Optional Return Abuse & Refund Fraud enrichment fields if present on the RMS payload
  const linkedAccounts = getPathValue(payload, 'customer.linked_accounts_count') ?? getPathValue(payload, 'risk.linked_accounts_count');
  if (linkedAccounts !== undefined) {
    base.customer.linked_accounts_count = Math.max(0, Math.round(toSafeNumber(linkedAccounts, 0)));
  }
  const distinctStores = getPathValue(payload, 'customer.distinct_stores_returned_30d') ?? getPathValue(payload, 'risk.distinct_stores_returned_30d');
  if (distinctStores !== undefined) {
    base.customer.distinct_stores_returned_30d = Math.max(0, Math.round(toSafeNumber(distinctStores, 0)));
  }
  const returns90d = getPathValue(payload, 'customer.returns_last_90_days') ?? getPathValue(payload, 'risk.returns_last_90_days');
  if (returns90d !== undefined) {
    base.customer.returns_last_90_days = Math.max(0, Math.round(toSafeNumber(returns90d, 0)));
  }
  const serialStreak = getPathValue(payload, 'customer.serial_return_streak') ?? getPathValue(payload, 'risk.serial_return_streak');
  if (serialStreak !== undefined) {
    base.customer.serial_return_streak = Math.max(0, Math.round(toSafeNumber(serialStreak, 0)));
  }
  const priorChargebacks = getPathValue(payload, 'customer.prior_chargebacks') ?? getPathValue(payload, 'risk.prior_chargebacks');
  if (priorChargebacks !== undefined) {
    base.customer.prior_chargebacks = Math.max(0, Math.round(toSafeNumber(priorChargebacks, 0)));
  }
  const tagsRemoved = getPathValue(payload, 'tags_removed') ?? getPathValue(payload, 'return.inspection.tags_removed');
  if (tagsRemoved !== undefined) base.tags_removed = toBoolean(tagsRemoved, false);
  const wearDetected = getPathValue(payload, 'wear_detected') ?? getPathValue(payload, 'return.inspection.wear_detected');
  if (wearDetected !== undefined) base.wear_detected = toBoolean(wearDetected, false);
  const bracketCount = getPathValue(payload, 'bracketing_variant_count') ?? getPathValue(payload, 'return.bracketing_variant_count');
  if (bracketCount !== undefined) base.bracketing_variant_count = Math.max(0, Math.round(toSafeNumber(bracketCount, 0)));
  const purchaseStore = getPathValue(payload, 'purchase_store_id') ?? getPathValue(payload, 'order.store_id');
  if (typeof purchaseStore === 'string' && purchaseStore.trim()) base.purchase_store_id = purchaseStore.trim();
  const returnStore = getPathValue(payload, 'return_store_id') ?? getPathValue(payload, 'return.store_id');
  if (typeof returnStore === 'string' && returnStore.trim()) base.return_store_id = returnStore.trim();
  const crossStore = getPathValue(payload, 'cross_store_mismatch') ?? getPathValue(payload, 'risk.cross_store_mismatch');
  if (crossStore !== undefined) base.cross_store_mismatch = toBoolean(crossStore, false);
  const orcAlert = getPathValue(payload, 'orc_theft_alert') ?? getPathValue(payload, 'risk.orc_theft_alert');
  if (orcAlert !== undefined) base.orc_theft_alert = toBoolean(orcAlert, false);
  const unmatchedSale = getPathValue(payload, 'unmatched_purchase_record') ?? getPathValue(payload, 'order.unmatched_purchase_record');
  if (unmatchedSale !== undefined) base.unmatched_purchase_record = toBoolean(unmatchedSale, false);
  const noReceipt = getPathValue(payload, 'no_receipt_return') ?? getPathValue(payload, 'return.no_receipt_return');
  if (noReceipt !== undefined) base.no_receipt_return = toBoolean(noReceipt, false);
  const receiptTampered = getPathValue(payload, 'receipt_tampered') ?? getPathValue(payload, 'return.receipt_tampered');
  if (receiptTampered !== undefined) base.receipt_tampered = toBoolean(receiptTampered, false);
  const dupReceipt = getPathValue(payload, 'receipt_duplicate_count') ?? getPathValue(payload, 'return.receipt_duplicate_count');
  if (dupReceipt !== undefined) base.receipt_duplicate_count = Math.max(0, Math.round(toSafeNumber(dupReceipt, 0)));
  const serialMismatch = getPathValue(payload, 'serial_mismatch') ?? getPathValue(payload, 'return.inspection.serial_mismatch');
  if (serialMismatch !== undefined) base.serial_mismatch = toBoolean(serialMismatch, false);
  const counterfeitItem = getPathValue(payload, 'counterfeit_or_wrong_item') ?? getPathValue(payload, 'return.inspection.counterfeit_or_wrong_item');
  if (counterfeitItem !== undefined) base.counterfeit_or_wrong_item = toBoolean(counterfeitItem, false);
  const emptyBox = getPathValue(payload, 'empty_box_confirmed') ?? getPathValue(payload, 'return.inspection.empty_box_confirmed');
  if (emptyBox !== undefined) base.empty_box_confirmed = toBoolean(emptyBox, false);
  const origPay = getPathValue(payload, 'original_payment_method') ?? getPathValue(payload, 'order.payment_method');
  if (typeof origPay === 'string' && origPay.trim()) base.original_payment_method = origPay.trim().toLowerCase();
  const refMethod = getPathValue(payload, 'refund_method') ?? getPathValue(payload, 'return.refund_method');
  if (typeof refMethod === 'string' && refMethod.trim()) base.refund_method = refMethod.trim().toLowerCase();
  const weightDelta = getPathValue(payload, 'carrier_weight_discrepancy_pct') ?? getPathValue(payload, 'shipment.weight_discrepancy_pct');
  if (weightDelta !== undefined) base.carrier_weight_discrepancy_pct = Math.max(0, toSafeNumber(weightDelta, 0));
  const ftid = getPathValue(payload, 'ftid_scan_anomaly') ?? getPathValue(payload, 'shipment.ftid_scan_anomaly');
  if (ftid !== undefined) base.ftid_scan_anomaly = toBoolean(ftid, false);
  const activeDispute = getPathValue(payload, 'active_chargeback_dispute') ?? getPathValue(payload, 'payment.active_chargeback_dispute');
  if (activeDispute !== undefined) base.active_chargeback_dispute = toBoolean(activeDispute, false);
  const instantReq = getPathValue(payload, 'instant_refund_requested') ?? getPathValue(payload, 'return.instant_refund_requested');
  if (instantReq !== undefined) base.instant_refund_requested = toBoolean(instantReq, false);
  const carrierDrop = getPathValue(payload, 'carrier_verified_drop') ?? getPathValue(payload, 'shipment.carrier_verified_drop');
  if (carrierDrop !== undefined) base.carrier_verified_drop = toBoolean(carrierDrop, true);
  const promoAbuse = getPathValue(payload, 'promo_arbitrage_detected') ?? getPathValue(payload, 'order.promo_arbitrage_detected');
  if (promoAbuse !== undefined) base.promo_arbitrage_detected = toBoolean(promoAbuse, false);
  const gcId = getPathValue(payload, 'gift_card_id') ?? getPathValue(payload, 'gift_card.id') ?? getPathValue(payload, 'payment.gift_card_id');
  if (typeof gcId === 'string' && gcId.trim()) base.gift_card_id = gcId.trim();
  const gcLoaded = getPathValue(payload, 'gift_card_loaded') ?? getPathValue(payload, 'gift_card.loaded');
  if (gcLoaded !== undefined) base.gift_card_loaded = toBoolean(gcLoaded, false);
  const gcPayment = getPathValue(payload, 'gift_card_payment_recorded') ?? getPathValue(payload, 'gift_card.payment_recorded');
  if (gcPayment !== undefined) base.gift_card_payment_recorded = toBoolean(gcPayment, true);
  const gcActivated = getPathValue(payload, 'gift_card_activated') ?? getPathValue(payload, 'gift_card.activated');
  if (gcActivated !== undefined) base.gift_card_activated = toBoolean(gcActivated, false);
  const gcSpent = getPathValue(payload, 'gift_card_balance_spent') ?? getPathValue(payload, 'gift_card.balance_spent');
  if (gcSpent !== undefined) base.gift_card_balance_spent = toBoolean(gcSpent, false);
  const gcLoadedAmt = getPathValue(payload, 'gift_card_loaded_amount') ?? getPathValue(payload, 'gift_card.loaded_amount');
  if (gcLoadedAmt !== undefined) base.gift_card_loaded_amount = Math.max(0, toSafeNumber(gcLoadedAmt, 0));
  const gcSpentAmt = getPathValue(payload, 'gift_card_spent_amount') ?? getPathValue(payload, 'gift_card.spent_amount');
  if (gcSpentAmt !== undefined) base.gift_card_spent_amount = Math.max(0, toSafeNumber(gcSpentAmt, 0));

  const nestedGcLoad =
    (getPathValue(payload, 'gift_card_load_event') as Record<string, unknown> | undefined) ??
    (getPathValue(payload, 'GiftcardLoad') as Record<string, unknown> | undefined);
  const flatLoadId = getPathValue(payload, 'load_id');
  const flatCardNum = getPathValue(payload, 'card_number');
  if (
    (nestedGcLoad && typeof nestedGcLoad === 'object') ||
    flatLoadId !== undefined ||
    flatCardNum !== undefined
  ) {
    const src = nestedGcLoad && typeof nestedGcLoad === 'object' ? nestedGcLoad : payload;
    const rawLoadAmt = src.load_amount ?? src.load_amout ?? base.gift_card_loaded_amount ?? 0;
    const loadAmt = Math.max(0, toSafeNumber(rawLoadAmt, 0));
    const tenderAmt = Math.max(0, toSafeNumber(src.tender_amount, 0));
    const activationStatus = String(src.activation_status ?? 'pending').trim() || 'pending';
    const actLower = activationStatus.toLowerCase();
    const cardNumber = String(src.card_number ?? base.gift_card_id ?? 'GC-UNASSIGNED').trim();
    const storeId = String(src.store_id ?? base.purchase_store_id ?? 'STR-ONLINE').trim();
    const gcLoad: GiftcardLoad = {
      load_id: String(src.load_id ?? `GCL-${base.request_id}`).trim(),
      card_number: cardNumber,
      transaction_id: String(src.transaction_id ?? `TXN-${base.request_id}`).trim(),
      employee_id: String(src.employee_id ?? 'EMP-UNKNOWN').trim(),
      store_id: storeId,
      load_amount: loadAmt,
      load_timestamp: toIsoDate(src.load_timestamp, base.order_date),
      tender_amount: tenderAmt,
      activation_status: activationStatus,
      risk_score: Math.max(0, Math.min(100, toSafeNumber(src.risk_score, 0))),
    };
    base.gift_card_load_event = gcLoad;
    base.gift_card_id = base.gift_card_id ?? gcLoad.card_number;
    base.gift_card_loaded = base.gift_card_loaded ?? gcLoad.load_amount > 0;
    if (base.gift_card_payment_recorded === undefined && gcLoad.load_amount > 0) {
      base.gift_card_payment_recorded = gcLoad.tender_amount >= gcLoad.load_amount;
    }
    base.gift_card_activated =
      base.gift_card_activated ?? ['activated', 'active', 'spent', 'drained', 'redeemed'].includes(actLower);
    base.gift_card_balance_spent =
      base.gift_card_balance_spent ?? ['spent', 'drained', 'redeemed'].includes(actLower);
    base.gift_card_loaded_amount = base.gift_card_loaded_amount ?? gcLoad.load_amount;
    if (base.purchase_store_id === undefined && storeId) base.purchase_store_id = storeId;
  }

  // Optional Machine Learning feature telemetry
  const nestedMl = getPathValue(payload, 'ml_features') as Record<string, unknown> | undefined;
  const mlSrc = nestedMl && typeof nestedMl === 'object' ? nestedMl : payload;
  const empOverride = mlSrc.employee_override_flag ?? getPathValue(payload, 'employee_override_flag');
  if (empOverride !== undefined) base.employee_override_flag = toBoolean(empOverride, false);
  const mgrOverride = mlSrc.manager_override_flag ?? getPathValue(payload, 'manager_override_flag');
  if (mgrOverride !== undefined) base.manager_override_flag = toBoolean(mgrOverride, false);
  const regId = mlSrc.register_id ?? getPathValue(payload, 'register_id');
  if (typeof regId === 'string' && regId.trim()) base.register_id = regId.trim();
  const redDelay = mlSrc.redemption_delay ?? getPathValue(payload, 'redemption_delay');
  if (redDelay !== undefined) base.redemption_delay = Math.max(0, toSafeNumber(redDelay, 0));
  const empRisk = mlSrc.employee_risk_score ?? getPathValue(payload, 'employee_risk_score');
  if (empRisk !== undefined) base.employee_risk_score = Math.max(0, Math.min(100, toSafeNumber(empRisk, 0)));
  const storeRisk = mlSrc.store_risk_score ?? getPathValue(payload, 'store_risk_score');
  if (storeRisk !== undefined) base.store_risk_score = Math.max(0, Math.min(100, toSafeNumber(storeRisk, 0)));
  if (nestedMl && typeof nestedMl === 'object') {
    base.ml_features = {
      ...(nestedMl.load_amount !== undefined ? { load_amount: Math.max(0, toSafeNumber(nestedMl.load_amount, 0)) } : {}),
      ...(nestedMl.tender_amount !== undefined ? { tender_amount: Math.max(0, toSafeNumber(nestedMl.tender_amount, 0)) } : {}),
      ...(nestedMl.payment_gap !== undefined ? { payment_gap: Math.max(0, toSafeNumber(nestedMl.payment_gap, 0)) } : {}),
      ...(nestedMl.activation_flag !== undefined ? { activation_flag: toBoolean(nestedMl.activation_flag, false) } : {}),
      ...(empOverride !== undefined ? { employee_override_flag: toBoolean(empOverride, false) } : {}),
      ...(mgrOverride !== undefined ? { manager_override_flag: toBoolean(mgrOverride, false) } : {}),
      ...(typeof regId === 'string' && regId.trim() ? { register_id: regId.trim() } : {}),
      ...(typeof nestedMl.store_id === 'string' && nestedMl.store_id.trim() ? { store_id: nestedMl.store_id.trim() } : {}),
      ...(redDelay !== undefined ? { redemption_delay: Math.max(0, toSafeNumber(redDelay, 0)) } : {}),
      ...(typeof nestedMl.customer_id === 'string' && nestedMl.customer_id.trim() ? { customer_id: nestedMl.customer_id.trim() } : {}),
      ...(empRisk !== undefined ? { employee_risk_score: Math.max(0, Math.min(100, toSafeNumber(empRisk, 0))) } : {}),
      ...(storeRisk !== undefined ? { store_risk_score: Math.max(0, Math.min(100, toSafeNumber(storeRisk, 0))) } : {}),
    };
  }

  // Optional POS & Gift Card Operational / Insider Fraud telemetry
  const actThenVoid =
    getPathValue(payload, 'gift_card_activated_then_voided') ??
    getPathValue(payload, 'transaction_voided_after_activation') ??
    getPathValue(payload, 'GiftcardLoad.transaction_voided_after_activation');
  if (actThenVoid !== undefined) base.gift_card_activated_then_voided = toBoolean(actThenVoid, false);

  const posOffline =
    getPathValue(payload, 'pos_offline_mode') ??
    getPathValue(payload, 'GiftcardLoad.pos_offline_mode');
  if (posOffline !== undefined) base.pos_offline_mode = toBoolean(posOffline, false);

  const rapidRedeem = getPathValue(payload, 'rapid_load_redeem');
  if (rapidRedeem !== undefined) base.rapid_load_redeem = toBoolean(rapidRedeem, false);

  const mgrOverrideCount =
    getPathValue(payload, 'manager_override_count_24h') ??
    getPathValue(payload, 'GiftcardLoad.manager_override_count_24h');
  if (mgrOverrideCount !== undefined) {
    base.manager_override_count_24h = Math.max(0, Math.round(toSafeNumber(mgrOverrideCount, 0)));
  }
  const excMgr = getPathValue(payload, 'excessive_manager_overrides');
  if (excMgr !== undefined) base.excessive_manager_overrides = toBoolean(excMgr, false);

  const minsShiftEnd =
    getPathValue(payload, 'minutes_before_shift_end') ??
    getPathValue(payload, 'GiftcardLoad.minutes_before_shift_end');
  if (minsShiftEnd !== undefined) {
    base.minutes_before_shift_end = Math.max(0, toSafeNumber(minsShiftEnd, 0));
  }
  const nearShiftEnd =
    getPathValue(payload, 'loaded_near_shift_end') ??
    getPathValue(payload, 'GiftcardLoad.loaded_near_shift_end');
  if (nearShiftEnd !== undefined) base.loaded_near_shift_end = toBoolean(nearShiftEnd, false);

  const belowThreshCount =
    getPathValue(payload, 'cards_loaded_below_threshold_count') ??
    getPathValue(payload, 'GiftcardLoad.cards_loaded_below_threshold_count');
  if (belowThreshCount !== undefined) {
    base.cards_loaded_below_threshold_count = Math.max(0, Math.round(toSafeNumber(belowThreshCount, 0)));
  }
  const structFlag = getPathValue(payload, 'threshold_structuring_detected');
  if (structFlag !== undefined) base.threshold_structuring_detected = toBoolean(structFlag, false);

  const actEmpId =
    getPathValue(payload, 'activation_employee_id') ??
    getPathValue(payload, 'GiftcardLoad.activation_employee_id');
  if (typeof actEmpId === 'string' && actEmpId.trim()) base.activation_employee_id = actEmpId.trim();
  const redEmpId =
    getPathValue(payload, 'redemption_employee_id') ??
    getPathValue(payload, 'GiftcardLoad.redemption_employee_id');
  if (typeof redEmpId === 'string' && redEmpId.trim()) base.redemption_employee_id = redEmpId.trim();
  const sameEmpFlag =
    getPathValue(payload, 'same_employee_full_lifecycle') ??
    getPathValue(payload, 'GiftcardLoad.same_employee_full_lifecycle');
  if (sameEmpFlag !== undefined) base.same_employee_full_lifecycle = toBoolean(sameEmpFlag, false);

  const suspSaleFlag =
    getPathValue(payload, 'created_from_suspended_or_canceled_sale') ??
    getPathValue(payload, 'GiftcardLoad.created_from_suspended_or_canceled_sale');
  if (suspSaleFlag !== undefined) {
    base.created_from_suspended_or_canceled_sale = toBoolean(suspSaleFlag, false);
  }
  const saleStatus =
    getPathValue(payload, 'source_sale_status') ??
    getPathValue(payload, 'GiftcardLoad.source_sale_status');
  if (typeof saleStatus === 'string' && saleStatus.trim()) {
    base.source_sale_status = saleStatus.trim().toLowerCase();
  }

  return base;
}

export const RMS_CONNECTOR_PRESETS: RmsConnectorPreset[] = [
  {
    id: 'shopify',
    name: 'Shopify Returns',
    webhookEvent: 'returns/request',
    description: 'Maps Shopify ReturnRequest GraphQL / webhook payloads and customer metafields.',
    mapping: {
      request_id: 'return.name',
      customer_id: 'order.customer.id',
      customer_email: 'order.customer.email',
      account_created: 'order.customer.created_at',
      lifetime_orders: 'order.customer.orders_count',
      lifetime_returns: 'order.customer.metafields.returns_count',
      prior_fraud_flags: 'order.customer.metafields.fraud_flags',
      loyalty_tier: 'order.customer.tags_tier',
      items_path: 'return.return_line_items',
      item_sku: 'sku',
      item_name: 'title',
      item_category: 'product_type',
      item_unit_price: 'unit_price',
      item_quantity: 'quantity',
      order_date: 'order.created_at',
      return_date: 'return.created_at',
      reason: 'return.return_reason_code',
      opened: 'return.inspection.package_opened',
      original_packaging: 'return.inspection.has_original_box',
    },
    reasonAliases: {
      box_arrived_empty: 'empty_box',
      worn_or_used: 'wardrobing',
      item_mismatch: 'counterfeit_swap',
      unwanted: 'changed_mind',
    },
    samplePayload: {
      topic: 'returns/request',
      return: {
        name: 'SHP-9042',
        created_at: '2026-11-23T14:20:00Z',
        return_reason_code: 'box_arrived_empty',
        inspection: {
          package_opened: true,
          has_original_box: false,
        },
        return_line_items: [
          {
            sku: 'GPU-4090',
            title: 'Creator Graphics Card',
            product_type: 'electronics',
            unit_price: 1599.0,
            quantity: 1,
          },
        ],
      },
      order: {
        created_at: '2026-11-19T09:00:00Z',
        customer: {
          id: 'gid://shopify/Customer/88412',
          email: 'd.morris@example.com',
          created_at: '2026-11-18T11:00:00Z',
          orders_count: 1,
          tags_tier: 'standard',
          metafields: {
            returns_count: 1,
            fraud_flags: 1,
          },
        },
      },
    },
  },
  {
    id: 'loop',
    name: 'Loop Returns',
    webhookEvent: 'return.created',
    description: 'Connects Loop Returns webhook events with CRM return-rate enrichment.',
    mapping: {
      request_id: 'rma_id',
      customer_id: 'shopper.id',
      customer_email: 'shopper.email',
      account_created: 'shopper.signup_date',
      lifetime_orders: 'shopper.metrics.orders_total',
      lifetime_returns: 'shopper.metrics.returns_total',
      prior_fraud_flags: 'shopper.metrics.risk_strikes',
      loyalty_tier: 'shopper.vip_level',
      items_path: 'line_items',
      item_sku: 'sku',
      item_name: 'product_name',
      item_category: 'department',
      item_unit_price: 'price',
      item_quantity: 'qty',
      order_date: 'order_placed_at',
      return_date: 'submitted_at',
      reason: 'primary_reason',
      opened: 'condition_flags.is_opened',
      original_packaging: 'condition_flags.original_packaging_intact',
    },
    reasonAliases: {
      event_wear: 'wardrobing',
      missing_contents: 'empty_box',
      damaged_on_arrival: 'damaged',
    },
    samplePayload: {
      event: 'return.created',
      rma_id: 'LOOP-7721',
      order_placed_at: '2026-11-14T16:10:00Z',
      submitted_at: '2026-11-23T18:05:00Z',
      primary_reason: 'event_wear',
      condition_flags: {
        is_opened: true,
        original_packaging_intact: false,
      },
      shopper: {
        id: 'LP-4410',
        email: 'hannah.l@example.com',
        signup_date: '2024-03-11T00:00:00Z',
        vip_level: 'silver',
        metrics: {
          orders_total: 12,
          returns_total: 7,
          risk_strikes: 0,
        },
      },
      line_items: [
        {
          sku: 'COAT-88',
          product_name: 'Cashmere Evening Coat',
          department: 'apparel',
          price: 620.0,
          qty: 1,
        },
      ],
    },
  },
  {
    id: 'narvar',
    name: 'Narvar Return & Exchange',
    webhookEvent: 'rma.submitted',
    description: 'Integrates Narvar Return Portal submissions before prepaid carrier label generation.',
    mapping: {
      request_id: 'rma_number',
      customer_id: 'consumer.account_id',
      customer_email: 'consumer.email_address',
      account_created: 'consumer.created_date',
      lifetime_orders: 'consumer.order_history_count',
      lifetime_returns: 'consumer.return_history_count',
      prior_fraud_flags: 'consumer.abuse_incidents',
      loyalty_tier: 'consumer.membership',
      items_path: 'return_items',
      item_sku: 'item_sku',
      item_name: 'description',
      item_category: 'merchandise_group',
      item_unit_price: 'unit_amount',
      item_quantity: 'return_qty',
      order_date: 'purchase_date',
      return_date: 'rma_created_at',
      reason: 'reason_slug',
      opened: 'item_state.opened_seal',
      original_packaging: 'item_state.original_box',
    },
    reasonAliases: {
      wrong_item_returned: 'counterfeit_swap',
      not_as_expected: 'not_as_described',
    },
    samplePayload: {
      rma_number: 'NRV-5109',
      purchase_date: '2026-11-12T00:00:00Z',
      rma_created_at: '2026-11-22T12:00:00Z',
      reason_slug: 'not_as_expected',
      item_state: {
        opened_seal: true,
        original_box: true,
      },
      consumer: {
        account_id: 'NV-2091',
        email_address: 'claire.w@example.com',
        created_date: '2022-05-08T00:00:00Z',
        order_history_count: 28,
        return_history_count: 3,
        abuse_incidents: 0,
        membership: 'gold',
      },
      return_items: [
        {
          item_sku: 'TAB-210',
          description: '11-inch Drawing Tablet',
          merchandise_group: 'electronics',
          unit_amount: 349.0,
          return_qty: 1,
        },
      ],
    },
  },
  {
    id: 'returnly',
    name: 'Returnly / AfterShip',
    webhookEvent: 'rma.pending_approval',
    description: 'Gates Instant Credit / Refund release on real-time fraud risk scoring.',
    mapping: {
      request_id: 'rma_code',
      customer_id: 'buyer.external_id',
      customer_email: 'buyer.email',
      account_created: 'buyer.registered_at',
      lifetime_orders: 'buyer.total_orders',
      lifetime_returns: 'buyer.total_returns',
      prior_fraud_flags: 'buyer.fraud_alerts',
      loyalty_tier: 'buyer.tier',
      items_path: 'items',
      item_sku: 'sku_code',
      item_name: 'name',
      item_category: 'category',
      item_unit_price: 'price_usd',
      item_quantity: 'quantity',
      order_date: 'order_date',
      return_date: 'requested_at',
      reason: 'reason_code',
      opened: 'opened',
      original_packaging: 'in_original_packaging',
    },
    reasonAliases: {
      counterfeit: 'counterfeit_swap',
      empty_parcel: 'empty_box',
    },
    samplePayload: {
      rma_code: 'AFT-3190',
      order_date: '2026-11-16T00:00:00Z',
      requested_at: '2026-11-23T10:30:00Z',
      reason_code: 'changed_mind',
      opened: false,
      in_original_packaging: true,
      buyer: {
        external_id: 'USR-702',
        email: 's.alvarez@example.com',
        registered_at: '2023-08-01T00:00:00Z',
        total_orders: 19,
        total_returns: 2,
        fraud_alerts: 0,
        tier: 'gold',
      },
      items: [
        {
          sku: 'HOME-92',
          sku_code: 'HOME-92',
          name: 'Espresso Burr Grinder',
          category: 'general',
          price_usd: 185.0,
          quantity: 1,
        },
      ],
    },
  },
  {
    id: 'custom',
    name: 'Custom ERP / WMS',
    webhookEvent: 'custom.rma.ingest',
    description: 'Direct canonical JSON integration for SAP, NetSuite, Manhattan WMS, or custom APIs.',
    mapping: {
      request_id: 'request_id',
      customer_id: 'customer.customer_id',
      customer_email: 'customer.email',
      account_created: 'customer.account_created',
      lifetime_orders: 'customer.lifetime_orders',
      lifetime_returns: 'customer.lifetime_returns',
      prior_fraud_flags: 'customer.prior_fraud_flags',
      loyalty_tier: 'customer.loyalty_tier',
      items_path: 'items',
      item_sku: 'sku',
      item_name: 'name',
      item_category: 'category',
      item_unit_price: 'unit_price',
      item_quantity: 'quantity',
      order_date: 'order_date',
      return_date: 'return_date',
      reason: 'reason',
      opened: 'opened',
      original_packaging: 'original_packaging',
    },
    reasonAliases: {},
    samplePayload: {
      request_id: 'ERP-8801',
      customer: {
        customer_id: 'ACC-912',
        email: 'ops.test@example.com',
        account_created: '2026-11-21T00:00:00Z',
        lifetime_orders: 2,
        lifetime_returns: 1,
        prior_fraud_flags: 1,
        loyalty_tier: 'standard',
      },
      items: [
        {
          sku: 'JWL-900',
          name: 'Platinum Signet Ring',
          category: 'jewelry',
          unit_price: 890.0,
          quantity: 1,
        },
      ],
      order_date: '2026-11-21T00:00:00Z',
      return_date: '2026-11-23T00:00:00Z',
      reason: 'counterfeit_swap',
      opened: true,
      original_packaging: false,
    },
  },
];
