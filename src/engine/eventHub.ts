import type {
  Decision,
  GiftcardLoad,
  MachineLearningFeatures,
  MlRiskAssessment,
  MoneyOrderEvent,
  ReturnRequest,
} from './models.ts';
import {
  RMS_CONNECTOR_PRESETS,
  getPathValue,
  normalizeRmsPayload,
} from './rmsAdapter.ts';
import type { RmsFieldMapping } from './rmsAdapter.ts';

export type SourceSystemId =
  | 'shopify'
  | 'loop'
  | 'narvar'
  | 'returnly'
  | 'erp_wms'
  | 'pos_store'
  | 'payment_gateway'
  | 'carrier_tracking'
  | 'gift_card_ledger'
  | 'money_order_desk'
  | 'custom';

export type SystemCategory =
  | 'Storefront & OMS'
  | 'Returns Portal'
  | 'ERP & Warehouse'
  | 'Retail POS'
  | 'Payments & Risk'
  | 'Carrier & Logistics';

export interface RegisteredSourceSystem {
  id: SourceSystemId;
  name: string;
  category: SystemCategory;
  event_type: string;
  transport: string;
  description: string;
  mapping: RmsFieldMapping;
  reasonAliases: Record<string, string>;
  sampleEventPayload: Record<string, unknown>;
}

export interface ReturnEventEnvelope {
  event_id: string;
  source_system: SourceSystemId;
  source_name: string;
  event_type: string;
  received_at: string;
  latency_ms: number;
  cross_system_history_count: number;
  decision_id: string;
  request_id: string;
  routing_action: string;
  cli: string;
  decision: Decision;
  normalized_request: ReturnRequest;
  gift_card_load?: GiftcardLoad | null;
  money_order_event?: MoneyOrderEvent | null;
  ml_features?: MachineLearningFeatures;
  ml_assessment?: MlRiskAssessment;
}

export interface SystemIngestionStats {
  id: SourceSystemId;
  name: string;
  category: SystemCategory;
  event_type: string;
  transport: string;
  description: string;
  events_received: number;
  approved: number;
  manual_review: number;
  denied: number;
  total_value: number;
  last_event_at: string | null;
}

const shopifyPreset = RMS_CONNECTOR_PRESETS.find((p) => p.id === 'shopify')!;
const loopPreset = RMS_CONNECTOR_PRESETS.find((p) => p.id === 'loop')!;
const narvarPreset = RMS_CONNECTOR_PRESETS.find((p) => p.id === 'narvar')!;
const returnlyPreset = RMS_CONNECTOR_PRESETS.find((p) => p.id === 'returnly')!;
const customPreset = RMS_CONNECTOR_PRESETS.find((p) => p.id === 'custom')!;

export const REGISTERED_SOURCE_SYSTEMS: RegisteredSourceSystem[] = [
  {
    id: 'shopify',
    name: 'Shopify Storefront & OMS',
    category: 'Storefront & OMS',
    event_type: 'returns/request',
    transport: 'Webhook / EventBridge',
    description: 'Streams online return requests, order line items, and customer metafields from Shopify.',
    mapping: shopifyPreset.mapping,
    reasonAliases: shopifyPreset.reasonAliases,
    sampleEventPayload: shopifyPreset.samplePayload,
  },
  {
    id: 'loop',
    name: 'Loop Returns Portal',
    category: 'Returns Portal',
    event_type: 'return.created',
    transport: 'Webhook POST',
    description: 'Sends shopper portal RMA submissions, instant-exchange flags, and apparel wear/bracketing signals.',
    mapping: loopPreset.mapping,
    reasonAliases: loopPreset.reasonAliases,
    sampleEventPayload: {
      ...loopPreset.samplePayload,
      tags_removed: true,
      wear_detected: true,
      bracketing_variant_count: 4,
    },
  },
  {
    id: 'narvar',
    name: 'Narvar Return & Exchange',
    category: 'Returns Portal',
    event_type: 'rma.submitted',
    transport: 'Webhook POST',
    description: 'Pre-label return event stream for gating carrier label issuance and serial intake checks.',
    mapping: narvarPreset.mapping,
    reasonAliases: narvarPreset.reasonAliases,
    sampleEventPayload: narvarPreset.samplePayload,
  },
  {
    id: 'returnly',
    name: 'Returnly / AfterShip',
    category: 'Returns Portal',
    event_type: 'rma.pending_approval',
    transport: 'REST / Webhook',
    description: 'Evaluates instant-credit return events before releasing immediate store credit or card refunds.',
    mapping: returnlyPreset.mapping,
    reasonAliases: returnlyPreset.reasonAliases,
    sampleEventPayload: {
      ...returnlyPreset.samplePayload,
      instant_refund_requested: true,
      carrier_verified_drop: true,
    },
  },
  {
    id: 'erp_wms',
    name: 'NetSuite / SAP ERP & WMS',
    category: 'ERP & Warehouse',
    event_type: 'wms.receiving.rma_inspected',
    transport: 'REST API / Kafka Sink',
    description: 'Warehouse dock receiving events including packaging inspection, serial verification, and counterfeit swap alerts.',
    mapping: customPreset.mapping,
    reasonAliases: customPreset.reasonAliases,
    sampleEventPayload: customPreset.samplePayload,
  },
  {
    id: 'pos_store',
    name: 'In-Store Retail POS (BORIS)',
    category: 'Retail POS',
    event_type: 'pos.boris.return_initiated',
    transport: 'REST Sync Call',
    description: 'Buy-Online-Return-In-Store register events checking receiptless returns, wardrobing, and gift-card refund diversion.',
    mapping: {
      request_id: 'pos_txn_id',
      customer_id: 'loyalty_member.id',
      customer_email: 'loyalty_member.email',
      account_created: 'loyalty_member.enrolled_at',
      lifetime_orders: 'loyalty_member.orders',
      lifetime_returns: 'loyalty_member.returns',
      prior_fraud_flags: 'loyalty_member.loss_prevention_flags',
      loyalty_tier: 'loyalty_member.tier',
      items_path: 'returned_skus',
      item_sku: 'sku',
      item_name: 'title',
      item_category: 'category',
      item_unit_price: 'amount',
      item_quantity: 'qty',
      order_date: 'original_purchase_date',
      return_date: 'register_timestamp',
      reason: 'cashier_reason_code',
      opened: 'inspection.opened',
      original_packaging: 'inspection.packaging_intact',
    },
    reasonAliases: {
      worn_item: 'wardrobing',
      no_receipt_swap: 'counterfeit_swap',
      customer_remorse: 'changed_mind',
    },
    sampleEventPayload: {
      pos_txn_id: 'POS-NYC-4492',
      store_id: 'STORE-014-SOHO',
      original_purchase_date: '2026-10-27T14:00:00Z',
      register_timestamp: '2026-11-23T19:15:00Z',
      cashier_reason_code: 'customer_remorse',
      inspection: {
        opened: true,
        packaging_intact: false,
      },
      tags_removed: true,
      wear_detected: true,
      original_payment_method: 'credit_card',
      refund_method: 'gift_card',
      loyalty_member: {
        id: 'MEM-8832',
        email: 'riley.v@example.com',
        enrolled_at: '2025-04-10T00:00:00Z',
        orders: 8,
        returns: 5,
        loss_prevention_flags: 0,
        tier: 'standard',
      },
      returned_skus: [
        {
          sku: 'BAG-501',
          title: 'Leather Weekender Tote',
          category: 'apparel',
          amount: 540.0,
          qty: 1,
        },
      ],
    },
  },
  {
    id: 'payment_gateway',
    name: 'Stripe / Adyen Payment Gateway',
    category: 'Payments & Risk',
    event_type: 'charge.dispute.rma_overlap',
    transport: 'Webhook POST',
    description: 'Correlates active bank chargebacks, payout rail changes, and instant-refund defaults against open RMAs.',
    mapping: {
      request_id: 'rma_reference',
      customer_id: 'payer.customer_id',
      customer_email: 'payer.email',
      account_created: 'payer.created_at',
      lifetime_orders: 'payer.charge_count',
      lifetime_returns: 'payer.refund_count',
      prior_fraud_flags: 'payer.radar_flags',
      loyalty_tier: 'payer.segment',
      items_path: 'disputed_items',
      item_sku: 'sku',
      item_name: 'name',
      item_category: 'category',
      item_unit_price: 'unit_price',
      item_quantity: 'quantity',
      order_date: 'charge_created_at',
      return_date: 'event_timestamp',
      reason: 'reason_code',
      opened: 'opened',
      original_packaging: 'original_packaging',
    },
    reasonAliases: {
      product_not_received: 'empty_box',
      fraudulent_claim: 'counterfeit_swap',
    },
    sampleEventPayload: {
      rma_reference: 'PAY-DSP-6104',
      charge_created_at: '2026-11-11T08:00:00Z',
      event_timestamp: '2026-11-23T16:40:00Z',
      reason_code: 'defective',
      opened: true,
      original_packaging: true,
      original_payment_method: 'credit_card',
      refund_method: 'different_card',
      active_chargeback_dispute: true,
      instant_refund_requested: true,
      carrier_verified_drop: false,
      payer: {
        customer_id: 'CUS-PAY-309',
        email: 'dispute.acct@example.com',
        created_at: '2025-11-01T00:00:00Z',
        charge_count: 6,
        refund_count: 2,
        radar_flags: 1,
        segment: 'standard',
      },
      disputed_items: [
        {
          sku: 'EL-902',
          name: 'UltraWide 34-inch Monitor',
          category: 'electronics',
          unit_price: 899.0,
          quantity: 1,
        },
      ],
    },
  },
  {
    id: 'carrier_tracking',
    name: 'UPS / FedEx Carrier Telemetry',
    category: 'Carrier & Logistics',
    event_type: 'carrier.return_parcel.scan',
    transport: 'Carrier Webhook / EDI',
    description: 'Ingests real-time return parcel drop scans, outbound-vs-return weight variance, and FTID label tampering alerts.',
    mapping: {
      request_id: 'rma_id',
      customer_id: 'shipper.customer_id',
      customer_email: 'shipper.email',
      account_created: 'shipper.account_created',
      lifetime_orders: 'shipper.orders',
      lifetime_returns: 'shipper.returns',
      prior_fraud_flags: 'shipper.prior_flags',
      loyalty_tier: 'shipper.tier',
      items_path: 'manifest_items',
      item_sku: 'sku',
      item_name: 'description',
      item_category: 'category',
      item_unit_price: 'declared_value',
      item_quantity: 'qty',
      order_date: 'outbound_ship_date',
      return_date: 'scan_timestamp',
      reason: 'rma_reason',
      opened: 'parcel_opened',
      original_packaging: 'original_box',
    },
    reasonAliases: {
      empty_carton: 'empty_box',
    },
    sampleEventPayload: {
      rma_id: 'TRK-FTID-9920',
      tracking_number: '1Z999AA10123456784',
      outbound_ship_date: '2026-11-15T00:00:00Z',
      scan_timestamp: '2026-11-23T20:05:00Z',
      rma_reason: 'defective',
      parcel_opened: true,
      original_box: true,
      carrier_weight_discrepancy_pct: 82,
      ftid_scan_anomaly: true,
      instant_refund_requested: true,
      carrier_verified_drop: false,
      shipper: {
        customer_id: 'C-TRK-771',
        email: 'parcel.swap@example.com',
        account_created: '2026-10-01T00:00:00Z',
        orders: 3,
        returns: 1,
        prior_flags: 0,
        tier: 'standard',
      },
      manifest_items: [
        {
          sku: 'EL-CAM-12',
          description: 'Full-Frame Cinema Lens 50mm',
          category: 'electronics',
          declared_value: 1299.0,
          qty: 1,
        },
      ],
    },
  },
  {
    id: 'gift_card_ledger',
    name: 'Gift Card Ledger / POS Load',
    category: 'Payments & Risk',
    event_type: 'GiftcardLoad',
    transport: 'POS / Ledger Webhook',
    description:
      'Streams real-time GiftcardLoad events (load_id, card_number, transaction_id, employee_id, store_id, load_amount, tender_amount, activation_status, risk_score) to catch unfunded activations and drains.',
    mapping: customPreset.mapping,
    reasonAliases: customPreset.reasonAliases,
    sampleEventPayload: {
      event_type: 'GiftcardLoad',
      GiftcardLoad: {
        load_id: 'GCL-90412',
        card_number: 'GC-8841-9920',
        transaction_id: 'TXN-774920',
        employee_id: 'EMP-412',
        store_id: 'STR-DAL-04',
        load_amount: 500.0,
        load_timestamp: '2026-11-23T18:14:22Z',
        tender_amount: 0.0,
        activation_status: 'spent',
        risk_score: 0,
        payment_gap: 500.0,
        activation_flag: true,
        employee_override_flag: true,
        manager_override_flag: true,
        register_id: 'REG-04',
        redemption_delay: 4.5,
        customer_id: 'C-GC-884',
        employee_risk_score: 84,
        store_risk_score: 76,
      },
      spent_amount: 487.5,
      customer_id: 'C-GC-884',
      customer_email: 'gc.unfunded@example.com',
    },
  },
  {
    id: 'money_order_desk',
    name: 'Financial Services / Money Order Desk',
    category: 'Payments & Risk',
    event_type: 'MoneyOrderEvent',
    transport: 'POS / Financial Services Webhook',
    description:
      'Streams real-time MoneyOrderEvent payloads (serial_number, issuer, face_amount, tender_amount, duplicate serials, counterfeit flags, 24h AML structuring counts, and cash-out refund demands).',
    mapping: customPreset.mapping,
    reasonAliases: customPreset.reasonAliases,
    sampleEventPayload: {
      event_type: 'MoneyOrderEvent',
      MoneyOrderEvent: {
        order_event_id: 'MOE-88402',
        serial_number: 'MO-WU-99402811',
        issuer: 'Western Union',
        transaction_id: 'TXN-MO-77410',
        employee_id: 'EMP-219',
        store_id: 'STR-ATL-07',
        face_amount: 950.0,
        tender_amount: 0.0,
        issued_timestamp: '2026-11-23T19:05:12Z',
        status: 'counterfeit',
        issuer_verified: false,
        counterfeit_or_altered: true,
        duplicate_serial_detected: true,
        presentment_count: 2,
        voided_after_issuance: false,
        structuring_count_24h: 3,
        cumulative_amount_24h: 2850.0,
        cash_refund_demanded: true,
        redemption_delay_minutes: 8,
        register_id: 'REG-FIN-02',
        customer_id: 'C-MO-512',
      },
      customer_id: 'C-MO-512',
      customer_email: 'mo.structuring@example.com',
    },
  },
];

export const SYSTEM_REGISTRY_MAP: Record<string, RegisteredSourceSystem> = Object.fromEntries(
  REGISTERED_SOURCE_SYSTEMS.map((sys) => [sys.id, sys])
);

function isGiftcardLoadPayload(payload: Record<string, unknown>): boolean {
  if (payload.GiftcardLoad && typeof payload.GiftcardLoad === 'object') return true;
  if (payload.gift_card_load_event && typeof payload.gift_card_load_event === 'object') return true;
  if (String(payload.event_type ?? '').trim().toLowerCase() === 'giftcardload') return true;
  if (
    payload.load_id !== undefined &&
    (payload.card_number !== undefined ||
      payload.load_amount !== undefined ||
      payload.load_amout !== undefined ||
      payload.tender_amount !== undefined)
  ) {
    return true;
  }
  return false;
}

function isMoneyOrderEventPayload(payload: Record<string, unknown>): boolean {
  if (payload.MoneyOrderEvent && typeof payload.MoneyOrderEvent === 'object') return true;
  if (payload.money_order_event && typeof payload.money_order_event === 'object') return true;
  if (String(payload.event_type ?? '').trim().toLowerCase() === 'moneyorderevent') return true;
  if (
    (payload.serial_number !== undefined || payload.money_order_serial !== undefined) &&
    (payload.issuer !== undefined ||
      payload.face_amount !== undefined ||
      payload.money_order_amount !== undefined ||
      payload.order_event_id !== undefined)
  ) {
    return true;
  }
  return false;
}

function toSafeNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toSafeIso(val: unknown, fallback: string): string {
  if (typeof val === 'string' && val.trim()) {
    const parsed = new Date(val);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return fallback;
}

export function normalizeGiftcardLoadPayload(payload: Record<string, unknown>): ReturnRequest {
  const nowIso = new Date().toISOString();
  const inner =
    (payload.GiftcardLoad && typeof payload.GiftcardLoad === 'object'
      ? (payload.GiftcardLoad as Record<string, unknown>)
      : null) ??
    (payload.gift_card_load_event && typeof payload.gift_card_load_event === 'object'
      ? (payload.gift_card_load_event as Record<string, unknown>)
      : null) ??
    payload;

  const loadId = String(inner.load_id ?? payload.load_id ?? `GCL-${Date.now()}`).trim();
  const cardNumber = String(inner.card_number ?? payload.card_number ?? payload.gift_card_id ?? 'GC-UNASSIGNED').trim();
  const transactionId = String(inner.transaction_id ?? payload.transaction_id ?? `TXN-${loadId}`).trim();
  const employeeId = String(inner.employee_id ?? payload.employee_id ?? 'EMP-UNKNOWN').trim();
  const storeId = String(inner.store_id ?? payload.store_id ?? 'STR-POS-01').trim();
  const loadAmount = Math.max(
    0,
    Number(
      toSafeNum(
        inner.load_amount ??
          inner.load_amout ??
          payload.load_amount ??
          payload.load_amout ??
          payload.gift_card_loaded_amount,
        0
      ).toFixed(2)
    )
  );
  const tenderAmount = Math.max(
    0,
    Number(toSafeNum(inner.tender_amount ?? payload.tender_amount, 0).toFixed(2))
  );
  const loadTimestamp = toSafeIso(inner.load_timestamp ?? payload.load_timestamp, nowIso);
  const activationStatus =
    String(inner.activation_status ?? payload.activation_status ?? 'activated').trim() || 'activated';
  const actLower = activationStatus.toLowerCase();
  const initialRiskScore = Math.max(
    0,
    Math.min(100, toSafeNum(inner.risk_score ?? payload.risk_score, 0))
  );

  const isActivated = ['activated', 'active', 'spent', 'drained', 'redeemed'].includes(actLower);
  const isSpent =
    ['spent', 'drained', 'redeemed'].includes(actLower) || Boolean(payload.balance_spent);
  const paymentRecorded = loadAmount > 0 ? tenderAmount >= loadAmount : true;
  const spentAmtRaw = payload.spent_amount ?? payload.gift_card_spent_amount ?? inner.spent_amount;
  const spentAmount =
    spentAmtRaw !== undefined
      ? Math.max(0, Number(toSafeNum(spentAmtRaw, 0).toFixed(2)))
      : isSpent
        ? loadAmount
        : 0;

  const mlObj =
    payload.ml_features && typeof payload.ml_features === 'object'
      ? (payload.ml_features as Record<string, unknown>)
      : {};
  const paymentGap = Math.max(
    0,
    Number(
      toSafeNum(
        mlObj.payment_gap ?? inner.payment_gap ?? payload.payment_gap,
        Math.max(0, loadAmount - tenderAmount)
      ).toFixed(2)
    )
  );
  const activationFlag =
    mlObj.activation_flag !== undefined
      ? Boolean(mlObj.activation_flag)
      : inner.activation_flag !== undefined
        ? Boolean(inner.activation_flag)
        : payload.activation_flag !== undefined
          ? Boolean(payload.activation_flag)
          : isActivated;
  const employeeOverrideFlag = Boolean(
    mlObj.employee_override_flag ??
      inner.employee_override_flag ??
      payload.employee_override_flag ??
      false
  );
  const managerOverrideFlag = Boolean(
    mlObj.manager_override_flag ??
      inner.manager_override_flag ??
      payload.manager_override_flag ??
      false
  );
  const registerId =
    String(
      mlObj.register_id ?? inner.register_id ?? payload.register_id ?? 'REG-POS-01'
    ).trim() || 'REG-POS-01';
  const rawDelay =
    mlObj.redemption_delay ?? inner.redemption_delay ?? payload.redemption_delay;
  const redemptionDelay =
    rawDelay !== undefined ? Math.max(0, Number(toSafeNum(rawDelay, 0).toFixed(2))) : undefined;
  const empRiskRaw =
    mlObj.employee_risk_score ?? inner.employee_risk_score ?? payload.employee_risk_score;
  const employeeRiskScore =
    empRiskRaw !== undefined ? Math.max(0, Math.min(100, toSafeNum(empRiskRaw, 0))) : undefined;
  const storeRiskRaw =
    mlObj.store_risk_score ?? inner.store_risk_score ?? payload.store_risk_score;
  const storeRiskScore =
    storeRiskRaw !== undefined ? Math.max(0, Math.min(100, toSafeNum(storeRiskRaw, 0))) : undefined;
  const customerIdResolved = String(
    mlObj.customer_id ??
      inner.customer_id ??
      payload.customer_id ??
      `GC-${employeeId}`
  );

  const txVoidedAfterActivation = Boolean(
    inner.transaction_voided_after_activation ??
      payload.gift_card_activated_then_voided ??
      payload.transaction_voided_after_activation ??
      false
  );
  const posOfflineMode = Boolean(inner.pos_offline_mode ?? payload.pos_offline_mode ?? false);
  const rapidLoadRedeem = Boolean(payload.rapid_load_redeem ?? false);
  const mgrOverrideCountRaw =
    inner.manager_override_count_24h ?? payload.manager_override_count_24h;
  const mgrOverrideCount =
    mgrOverrideCountRaw !== undefined
      ? Math.max(0, Math.round(toSafeNum(mgrOverrideCountRaw, 0)))
      : undefined;
  const excessiveMgrOverrides = Boolean(payload.excessive_manager_overrides ?? false);
  const minsBeforeShiftRaw =
    inner.minutes_before_shift_end ?? payload.minutes_before_shift_end;
  const minsBeforeShiftEnd =
    minsBeforeShiftRaw !== undefined
      ? Math.max(0, toSafeNum(minsBeforeShiftRaw, 0))
      : undefined;
  const loadedNearShiftEnd = Boolean(
    inner.loaded_near_shift_end ?? payload.loaded_near_shift_end ?? false
  );
  const belowThreshRaw =
    inner.cards_loaded_below_threshold_count ?? payload.cards_loaded_below_threshold_count;
  const belowThreshCount =
    belowThreshRaw !== undefined ? Math.max(0, Math.round(toSafeNum(belowThreshRaw, 0))) : undefined;
  const thresholdStructuring = Boolean(payload.threshold_structuring_detected ?? false);
  const actEmpId =
    typeof (inner.activation_employee_id ?? payload.activation_employee_id) === 'string'
      ? String(inner.activation_employee_id ?? payload.activation_employee_id).trim()
      : undefined;
  const redEmpId =
    typeof (inner.redemption_employee_id ?? payload.redemption_employee_id) === 'string'
      ? String(inner.redemption_employee_id ?? payload.redemption_employee_id).trim()
      : undefined;
  const sameEmpLifecycle = Boolean(
    inner.same_employee_full_lifecycle ?? payload.same_employee_full_lifecycle ?? false
  );
  const createdFromSuspCanceled = Boolean(
    inner.created_from_suspended_or_canceled_sale ??
      payload.created_from_suspended_or_canceled_sale ??
      false
  );
  const sourceSaleStatus =
    typeof (inner.source_sale_status ?? payload.source_sale_status) === 'string'
      ? String(inner.source_sale_status ?? payload.source_sale_status).trim().toLowerCase()
      : undefined;

  const giftCardLoadEvent: GiftcardLoad = {
    load_id: loadId,
    card_number: cardNumber,
    transaction_id: transactionId,
    employee_id: employeeId,
    store_id: storeId,
    load_amount: loadAmount,
    load_timestamp: loadTimestamp,
    tender_amount: tenderAmount,
    activation_status: activationStatus,
    risk_score: initialRiskScore,
    payment_gap: paymentGap,
    activation_flag: activationFlag,
    employee_override_flag: employeeOverrideFlag,
    manager_override_flag: managerOverrideFlag,
    register_id: registerId,
    ...(redemptionDelay !== undefined ? { redemption_delay: redemptionDelay } : {}),
    customer_id: customerIdResolved,
    ...(employeeRiskScore !== undefined ? { employee_risk_score: employeeRiskScore } : {}),
    ...(storeRiskScore !== undefined ? { store_risk_score: storeRiskScore } : {}),
    ...(txVoidedAfterActivation ? { transaction_voided_after_activation: true } : {}),
    ...(posOfflineMode ? { pos_offline_mode: true } : {}),
    ...(mgrOverrideCount !== undefined ? { manager_override_count_24h: mgrOverrideCount } : {}),
    ...(minsBeforeShiftEnd !== undefined ? { minutes_before_shift_end: minsBeforeShiftEnd } : {}),
    ...(loadedNearShiftEnd ? { loaded_near_shift_end: true } : {}),
    ...(belowThreshCount !== undefined ? { cards_loaded_below_threshold_count: belowThreshCount } : {}),
    ...(actEmpId ? { activation_employee_id: actEmpId } : {}),
    ...(redEmpId ? { redemption_employee_id: redEmpId } : {}),
    ...(sameEmpLifecycle ? { same_employee_full_lifecycle: true } : {}),
    ...(createdFromSuspCanceled ? { created_from_suspended_or_canceled_sale: true } : {}),
    ...(sourceSaleStatus ? { source_sale_status: sourceSaleStatus } : {}),
  };

  const unfundedActivated = loadAmount > 0 && !paymentRecorded && isActivated;
  const customerObj =
    payload.customer && typeof payload.customer === 'object'
      ? (payload.customer as Record<string, unknown>)
      : {};

  return {
    request_id: String(payload.request_id ?? loadId),
    customer: {
      customer_id: String(customerObj.customer_id ?? customerIdResolved),
      email: String(customerObj.email ?? payload.customer_email ?? `${employeeId.toLowerCase()}@pos.store`),
      account_created: toSafeIso(customerObj.account_created, loadTimestamp),
      lifetime_orders: Math.max(1, Math.round(toSafeNum(customerObj.lifetime_orders, 1))),
      lifetime_returns: Math.max(0, Math.round(toSafeNum(customerObj.lifetime_returns, 1))),
      prior_fraud_flags: Math.max(0, Math.round(toSafeNum(customerObj.prior_fraud_flags, 0))),
      loyalty_tier: String(customerObj.loyalty_tier ?? 'standard'),
    },
    items: [
      {
        sku: cardNumber,
        name: `Gift Card Load (${cardNumber})`,
        category: 'general',
        unit_price: loadAmount,
        quantity: 1,
      },
    ],
    order_date: loadTimestamp,
    return_date: nowIso,
    reason: unfundedActivated ? 'gift_card_fraud' : String(payload.reason ?? 'changed_mind'),
    opened: false,
    original_packaging: true,
    purchase_store_id: storeId,
    return_store_id: storeId,
    original_payment_method: 'gift_card',
    refund_method: 'gift_card',
    gift_card_id: cardNumber,
    gift_card_loaded: loadAmount > 0,
    gift_card_payment_recorded: paymentRecorded,
    gift_card_activated: isActivated,
    gift_card_balance_spent: isSpent,
    gift_card_loaded_amount: loadAmount,
    gift_card_spent_amount: spentAmount,
    gift_card_load_event: giftCardLoadEvent,
    employee_override_flag: employeeOverrideFlag,
    manager_override_flag: managerOverrideFlag,
    register_id: registerId,
    ...(redemptionDelay !== undefined ? { redemption_delay: redemptionDelay } : {}),
    ...(employeeRiskScore !== undefined ? { employee_risk_score: employeeRiskScore } : {}),
    ...(storeRiskScore !== undefined ? { store_risk_score: storeRiskScore } : {}),
    ...(txVoidedAfterActivation ? { gift_card_activated_then_voided: true } : {}),
    ...(posOfflineMode ? { pos_offline_mode: true } : {}),
    ...(rapidLoadRedeem ? { rapid_load_redeem: true } : {}),
    ...(mgrOverrideCount !== undefined ? { manager_override_count_24h: mgrOverrideCount } : {}),
    ...(excessiveMgrOverrides ? { excessive_manager_overrides: true } : {}),
    ...(minsBeforeShiftEnd !== undefined ? { minutes_before_shift_end: minsBeforeShiftEnd } : {}),
    ...(loadedNearShiftEnd ? { loaded_near_shift_end: true } : {}),
    ...(belowThreshCount !== undefined ? { cards_loaded_below_threshold_count: belowThreshCount } : {}),
    ...(thresholdStructuring ? { threshold_structuring_detected: true } : {}),
    ...(actEmpId ? { activation_employee_id: actEmpId } : {}),
    ...(redEmpId ? { redemption_employee_id: redEmpId } : {}),
    ...(sameEmpLifecycle ? { same_employee_full_lifecycle: true } : {}),
    ...(createdFromSuspCanceled ? { created_from_suspended_or_canceled_sale: true } : {}),
    ...(sourceSaleStatus ? { source_sale_status: sourceSaleStatus } : {}),
  };
}

export function normalizeMoneyOrderEventPayload(payload: Record<string, unknown>): ReturnRequest {
  const nowIso = new Date().toISOString();
  const inner =
    (payload.MoneyOrderEvent && typeof payload.MoneyOrderEvent === 'object'
      ? (payload.MoneyOrderEvent as Record<string, unknown>)
      : null) ??
    (payload.money_order_event && typeof payload.money_order_event === 'object'
      ? (payload.money_order_event as Record<string, unknown>)
      : null) ??
    payload;

  const orderEventId = String(inner.order_event_id ?? payload.order_event_id ?? `MOE-${Date.now()}`).trim();
  const serialNumber = String(
    inner.serial_number ?? payload.serial_number ?? payload.money_order_serial ?? 'MO-UNASSIGNED'
  ).trim();
  const issuer = String(
    inner.issuer ?? payload.issuer ?? payload.money_order_issuer ?? 'Western Union'
  ).trim();
  const transactionId = String(inner.transaction_id ?? payload.transaction_id ?? `TXN-${orderEventId}`).trim();
  const employeeId = String(inner.employee_id ?? payload.employee_id ?? 'EMP-UNKNOWN').trim();
  const storeId = String(inner.store_id ?? payload.store_id ?? 'STR-FIN-01').trim();
  const faceAmount = Math.max(
    0,
    Number(
      toSafeNum(
        inner.face_amount ?? payload.face_amount ?? payload.money_order_amount,
        0
      ).toFixed(2)
    )
  );
  const tenderAmount = Math.max(
    0,
    Number(
      toSafeNum(
        inner.tender_amount ?? payload.tender_amount ?? payload.money_order_tender_amount,
        faceAmount
      ).toFixed(2)
    )
  );
  const issuedTimestamp = toSafeIso(inner.issued_timestamp ?? payload.issued_timestamp, nowIso);
  const status = String(inner.status ?? payload.status ?? 'issued').trim() || 'issued';
  const issuerVerified =
    inner.issuer_verified !== undefined
      ? Boolean(inner.issuer_verified)
      : payload.issuer_verified !== undefined
        ? Boolean(payload.issuer_verified)
        : status.toLowerCase() !== 'counterfeit';
  const counterfeitOrAltered = Boolean(
    inner.counterfeit_or_altered ??
      payload.money_order_counterfeit_or_altered ??
      payload.counterfeit_or_altered ??
      status.toLowerCase() === 'counterfeit'
  );
  const presentmentCount = Math.max(
    1,
    Math.round(
      toSafeNum(
        inner.presentment_count ?? payload.money_order_presentment_count ?? payload.presentment_count,
        1
      )
    )
  );
  const duplicateSerialDetected = Boolean(
    inner.duplicate_serial_detected ??
      payload.money_order_duplicate_serial ??
      payload.duplicate_serial_detected ??
      presentmentCount >= 2
  );
  const voidedAfterIssuance = Boolean(
    inner.voided_after_issuance ??
      payload.money_order_voided_after_issuance ??
      payload.voided_after_issuance ??
      (status.toLowerCase() === 'voided' || status.toLowerCase() === 'stopped')
  );
  const structuringCount24h = Math.max(
    0,
    Math.round(
      toSafeNum(
        inner.structuring_count_24h ??
          payload.money_order_structuring_count_24h ??
          payload.structuring_count_24h,
        0
      )
    )
  );
  const cumulativeAmount24h = Math.max(
    0,
    Number(
      toSafeNum(
        inner.cumulative_amount_24h ??
          payload.money_order_cumulative_24h ??
          payload.cumulative_amount_24h,
        0
      ).toFixed(2)
    )
  );
  const cashRefundDemanded = Boolean(
    inner.cash_refund_demanded ??
      payload.money_order_cash_refund_demanded ??
      payload.cash_refund_demanded ??
      false
  );
  const rawDelay = inner.redemption_delay_minutes ?? payload.redemption_delay_minutes ?? payload.redemption_delay;
  const redemptionDelayMinutes =
    rawDelay !== undefined ? Math.max(0, Number(toSafeNum(rawDelay, 0).toFixed(2))) : undefined;
  const registerId = String(inner.register_id ?? payload.register_id ?? 'REG-FIN-01').trim() || 'REG-FIN-01';
  const customerIdResolved = String(inner.customer_id ?? payload.customer_id ?? `MO-${employeeId}`);
  const customerObj =
    payload.customer && typeof payload.customer === 'object'
      ? (payload.customer as Record<string, unknown>)
      : {};

  const moneyOrderEvent: MoneyOrderEvent = {
    order_event_id: orderEventId,
    serial_number: serialNumber,
    issuer,
    transaction_id: transactionId,
    employee_id: employeeId,
    store_id: storeId,
    face_amount: faceAmount,
    tender_amount: tenderAmount,
    issued_timestamp: issuedTimestamp,
    status,
    issuer_verified: issuerVerified,
    counterfeit_or_altered: counterfeitOrAltered,
    duplicate_serial_detected: duplicateSerialDetected,
    presentment_count: presentmentCount,
    voided_after_issuance: voidedAfterIssuance,
    structuring_count_24h: structuringCount24h,
    cumulative_amount_24h: cumulativeAmount24h,
    cash_refund_demanded: cashRefundDemanded,
    ...(redemptionDelayMinutes !== undefined ? { redemption_delay_minutes: redemptionDelayMinutes } : {}),
    register_id: registerId,
    customer_id: customerIdResolved,
  };

  const hasFraudFlag =
    counterfeitOrAltered ||
    !issuerVerified ||
    duplicateSerialDetected ||
    voidedAfterIssuance ||
    (faceAmount > 0 && tenderAmount < faceAmount);

  return {
    request_id: String(payload.request_id ?? `MO-${orderEventId}`),
    customer: {
      customer_id: String(customerObj.customer_id ?? customerIdResolved),
      email: String(customerObj.email ?? payload.customer_email ?? `${employeeId.toLowerCase()}@moneyorder.store`),
      account_created: toSafeIso(customerObj.account_created, issuedTimestamp),
      lifetime_orders: Math.max(1, Math.round(toSafeNum(customerObj.lifetime_orders, 1))),
      lifetime_returns: Math.max(0, Math.round(toSafeNum(customerObj.lifetime_returns, 1))),
      prior_fraud_flags: Math.max(0, Math.round(toSafeNum(customerObj.prior_fraud_flags, 0))),
      loyalty_tier: String(customerObj.loyalty_tier ?? 'standard'),
    },
    items: [
      {
        sku: serialNumber,
        name: `Money Order (${issuer} · ${serialNumber})`,
        category: 'general',
        unit_price: faceAmount,
        quantity: 1,
      },
    ],
    order_date: issuedTimestamp,
    return_date: nowIso,
    reason: hasFraudFlag ? 'money_order_fraud' : String(payload.reason ?? 'changed_mind'),
    opened: false,
    original_packaging: true,
    purchase_store_id: storeId,
    return_store_id: storeId,
    original_payment_method: 'money_order',
    refund_method: cashRefundDemanded ? 'bank_transfer' : 'money_order',
    money_order_serial: serialNumber,
    money_order_issuer: issuer,
    money_order_amount: faceAmount,
    money_order_tender_amount: tenderAmount,
    money_order_payment_recorded: faceAmount > 0 ? tenderAmount >= faceAmount : true,
    money_order_counterfeit_or_altered: counterfeitOrAltered,
    money_order_duplicate_serial: duplicateSerialDetected,
    money_order_presentment_count: presentmentCount,
    money_order_voided_after_issuance: voidedAfterIssuance,
    money_order_structuring_count_24h: structuringCount24h,
    money_order_cumulative_24h: cumulativeAmount24h,
    money_order_cash_refund_demanded: cashRefundDemanded,
    money_order_event: moneyOrderEvent,
    register_id: registerId,
    ...(redemptionDelayMinutes !== undefined ? { redemption_delay: redemptionDelayMinutes } : {}),
  };
}

export function resolveSourceSystemId(
  explicitSource: string | undefined,
  payload: Record<string, unknown>
): SourceSystemId {
  if (explicitSource) {
    const clean = explicitSource.trim().toLowerCase();
    if (clean in SYSTEM_REGISTRY_MAP) return clean as SourceSystemId;
    if (clean.includes('money_order') || clean.includes('moneyorder') || clean.includes('western') || clean.includes('moneygram')) {
      return 'money_order_desk';
    }
    if (clean.includes('gift') || clean.includes('gc_ledger') || clean.includes('giftcard')) {
      return 'gift_card_ledger';
    }
    if (clean.includes('shopify')) return 'shopify';
    if (clean.includes('loop')) return 'loop';
    if (clean.includes('narvar')) return 'narvar';
    if (clean.includes('returnly') || clean.includes('aftership')) return 'returnly';
    if (clean.includes('erp') || clean.includes('wms') || clean.includes('sap') || clean.includes('netsuite')) {
      return 'erp_wms';
    }
    if (clean.includes('pos') || clean.includes('store') || clean.includes('boris')) return 'pos_store';
    if (clean.includes('stripe') || clean.includes('adyen') || clean.includes('payment') || clean.includes('chargeback')) {
      return 'payment_gateway';
    }
    if (clean.includes('ups') || clean.includes('fedex') || clean.includes('usps') || clean.includes('carrier') || clean.includes('track')) {
      return 'carrier_tracking';
    }
  }

  // Auto-detect native system payload shapes
  if (isMoneyOrderEventPayload(payload)) return 'money_order_desk';
  if (isGiftcardLoadPayload(payload)) return 'gift_card_ledger';
  if (getPathValue(payload, 'return.return_line_items') !== undefined) return 'shopify';
  if (getPathValue(payload, 'shopper.metrics') !== undefined) return 'loop';
  if (getPathValue(payload, 'consumer.account_id') !== undefined) return 'narvar';
  if (getPathValue(payload, 'buyer.external_id') !== undefined) return 'returnly';
  if (getPathValue(payload, 'pos_txn_id') !== undefined) return 'pos_store';
  if (getPathValue(payload, 'disputed_items') !== undefined || getPathValue(payload, 'payer.customer_id') !== undefined) {
    return 'payment_gateway';
  }
  if (getPathValue(payload, 'manifest_items') !== undefined || getPathValue(payload, 'tracking_number') !== undefined) {
    return 'carrier_tracking';
  }
  if (getPathValue(payload, 'request_id') !== undefined && getPathValue(payload, 'customer.customer_id') !== undefined) {
    return 'erp_wms';
  }
  return 'custom';
}

export function normalizeSystemEventPayload(params: {
  sourceSystem?: string;
  payload: Record<string, unknown>;
  mapping?: RmsFieldMapping;
  reasonAliases?: Record<string, string>;
}): {
  sourceSystemId: SourceSystemId;
  sourceName: string;
  defaultEventType: string;
  normalized: ReturnRequest;
} {
  const sourceSystemId = resolveSourceSystemId(params.sourceSystem, params.payload);
  const registered = SYSTEM_REGISTRY_MAP[sourceSystemId];

  // If explicit mapping provided, always honor it
  if (params.mapping) {
    const normalized = normalizeRmsPayload(
      params.payload,
      params.mapping,
      params.reasonAliases ?? registered?.reasonAliases ?? {}
    );
    return {
      sourceSystemId,
      sourceName: registered?.name ?? params.sourceSystem ?? 'Custom System',
      defaultEventType: registered?.event_type ?? 'return.event',
      normalized,
    };
  }

  // If payload is already canonical ReturnRequest, keep all fields intact (including abuse/refund telemetry)
  if (
    typeof params.payload.request_id === 'string' &&
    params.payload.customer &&
    typeof params.payload.customer === 'object' &&
    Array.isArray(params.payload.items) &&
    params.payload.items.length > 0
  ) {
    return {
      sourceSystemId,
      sourceName: registered?.name ?? params.sourceSystem ?? 'Custom System',
      defaultEventType: registered?.event_type ?? 'return.event',
      normalized: params.payload as unknown as ReturnRequest,
    };
  }

  // Native MoneyOrderEvent normalization
  if (sourceSystemId === 'money_order_desk' || isMoneyOrderEventPayload(params.payload)) {
    const normalized = normalizeMoneyOrderEventPayload(params.payload);
    return {
      sourceSystemId: 'money_order_desk',
      sourceName: SYSTEM_REGISTRY_MAP.money_order_desk.name,
      defaultEventType: 'MoneyOrderEvent',
      normalized,
    };
  }

  // Native GiftcardLoad event normalization
  if (sourceSystemId === 'gift_card_ledger' || isGiftcardLoadPayload(params.payload)) {
    const normalized = normalizeGiftcardLoadPayload(params.payload);
    return {
      sourceSystemId: 'gift_card_ledger',
      sourceName: SYSTEM_REGISTRY_MAP.gift_card_ledger.name,
      defaultEventType: 'GiftcardLoad',
      normalized,
    };
  }

  // Otherwise normalize via the registered system's field adapter
  const adapter = registered ?? SYSTEM_REGISTRY_MAP.erp_wms;
  const normalized = normalizeRmsPayload(
    params.payload,
    adapter.mapping,
    {
      ...adapter.reasonAliases,
      ...(params.reasonAliases ?? {}),
    }
  );

  return {
    sourceSystemId,
    sourceName: registered?.name ?? params.sourceSystem ?? 'Custom System',
    defaultEventType: registered?.event_type ?? 'return.event',
    normalized,
  };
}
