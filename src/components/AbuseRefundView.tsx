import { sessionAuthHeader } from '../workspaceApi';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Check,
  Headphones,
  Lock,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  AbuseAlertRoutingConfig,
  AbuseAlertSeverity,
  AbuseAlertTeam,
  AbuseTeamRouteConfig,
  Decision,
  ReturnAbuseSignalName,
  ReturnRequest,
  RuleConfig,
  SIGNAL_METADATA,
  SignalName,
} from '../engine/models';
import {
  formatCurrency,
  formatRefundGateLabel,
} from '../engine/agent';
import { DecisionLabel } from './RiskRuler';
import { useToast } from '../toast';

interface QueueRow {
  request: ReturnRequest;
  decision: Decision;
}

interface ServerRoutedAbuseAlert {
  alert_id: string;
  team: AbuseAlertTeam;
  team_label: string;
  channel: string;
  recipients: string[];
  severity: AbuseAlertSeverity;
  request_id: string;
  customer_id: string;
  customer_email: string;
  action: Decision['action'];
  reason_code: string;
  risk_score: number;
  total_value: number;
  matched_signals: SignalName[];
  playbook_guidance: string;
  summary: string;
  routed_at: string;
  is_test: boolean;
  status: 'routed' | 'acknowledged' | 'resolved';
  webhook_delivery: 'in_app_only' | 'delivered' | 'failed';
  http_status: number | null;
  latency_ms: number | null;
  webhook_error: string | null;
}

interface AbuseRoutingApiState {
  config: AbuseAlertRoutingConfig;
  alerts: ServerRoutedAbuseAlert[];
  counts: {
    total: number;
    customer_service: number;
    fraud_operations: number;
    unacknowledged: number;
  };
}

interface AbuseRefundViewProps {
  rows: QueueRow[];
  config: RuleConfig;
  onChangeConfig: (next: RuleConfig) => void;
  onInspectInQueue: (requestId: string) => void;
  onSimulateRequest: (request: ReturnRequest) => void;
  onInjectScenario: (request: ReturnRequest) => void;
}

type ModuleTab = 'return_abuse' | 'refund_fraud' | 'alert_routing' | 'scenarios';

const ROUTABLE_ABUSE_SIGNALS: SignalName[] = [
  'wardrobing_pattern',
  'bracketing_abuse',
  'policy_window_gaming',
  'cross_account_ring',
  'serial_returner_abuse',
  'frequent_returner',
  'suspicious_reason',
  'fraud_history',
  'stolen_goods_return',
  'receipt_fraud',
  'item_swap_detected',
  'empty_box_return',
  'gift_card_unfunded_drain',
  'ml_feature_anomaly',
  'gc_activated_then_voided',
  'gc_pos_offline_load',
  'gc_rapid_load_redeem',
  'gc_excessive_manager_overrides',
  'gc_shift_end_load',
  'gc_threshold_structuring',
  'gc_same_employee_collusion',
  'gc_suspended_canceled_sale',
  'money_order_fraud',
  'money_order_structuring',
  'ftid_carrier_anomaly',
  'friendly_fraud_chargeback',
  'refund_method_mismatch',
  'instant_refund_abuse',
  'promo_bundle_exploit',
];

async function callConsoleApi<T = Record<string, unknown>>(params: {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
}): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch('/api/console/try', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
    },
    body: JSON.stringify({
      method: params.method,
      path: params.path,
      body: params.body,
      sourceHeader: 'abuse-alert-router-ui',
    }),
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

const RETURN_ABUSE_SIGNALS: Array<{
  name: ReturnAbuseSignalName;
  weightKey: keyof RuleConfig['weights'];
}> = [
  { name: 'wardrobing_pattern', weightKey: 'wardrobingPattern' },
  { name: 'bracketing_abuse', weightKey: 'bracketingAbuse' },
  { name: 'policy_window_gaming', weightKey: 'policyWindowGaming' },
  { name: 'cross_account_ring', weightKey: 'crossAccountRing' },
  { name: 'serial_returner_abuse', weightKey: 'serialReturnerAbuse' },
];

const REFUND_FRAUD_SIGNALS: Array<{
  name: SignalName;
  weightKey: keyof RuleConfig['weights'];
}> = [
  { name: 'stolen_goods_return', weightKey: 'stolenGoodsReturn' },
  { name: 'receipt_fraud', weightKey: 'receiptFraud' },
  { name: 'item_swap_detected', weightKey: 'itemSwapDetected' },
  { name: 'empty_box_return', weightKey: 'emptyBoxReturn' },
  { name: 'gift_card_unfunded_drain', weightKey: 'giftCardUnfundedDrain' },
  { name: 'ml_feature_anomaly', weightKey: 'mlFeatureAnomaly' },
  { name: 'gc_activated_then_voided', weightKey: 'gcActivatedThenVoided' },
  { name: 'gc_pos_offline_load', weightKey: 'gcPosOfflineLoad' },
  { name: 'gc_rapid_load_redeem', weightKey: 'gcRapidLoadRedeem' },
  { name: 'gc_excessive_manager_overrides', weightKey: 'gcExcessiveManagerOverrides' },
  { name: 'gc_shift_end_load', weightKey: 'gcShiftEndLoad' },
  { name: 'gc_threshold_structuring', weightKey: 'gcThresholdStructuring' },
  { name: 'gc_same_employee_collusion', weightKey: 'gcSameEmployeeCollusion' },
  { name: 'gc_suspended_canceled_sale', weightKey: 'gcSuspendedCanceledSale' },
  { name: 'money_order_fraud', weightKey: 'moneyOrderFraud' },
  { name: 'money_order_structuring', weightKey: 'moneyOrderStructuring' },
  { name: 'friendly_fraud_chargeback', weightKey: 'friendlyFraudChargeback' },
  { name: 'ftid_carrier_anomaly', weightKey: 'ftidCarrierAnomaly' },
  { name: 'refund_method_mismatch', weightKey: 'refundMethodMismatch' },
  { name: 'instant_refund_abuse', weightKey: 'instantRefundAbuse' },
  { name: 'promo_bundle_exploit', weightKey: 'promoBundleExploit' },
];

const ATTACK_SCENARIOS: Array<{
  id: string;
  domain: 'Return Abuse' | 'Refund Fraud';
  title: string;
  summary: string;
  buildRequest: () => ReturnRequest;
}> = [
  {
    id: 'sc-ftid',
    domain: 'Refund Fraud',
    title: 'FTID Label Tampering + Gift Card Diversion',
    summary: 'Parcel weighs 84% less than outbound shipment with FTID scan tampering while requesting gift-card payout.',
    buildRequest: () => ({
      request_id: `RET-FTID-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-FTID',
        email: 'ftid.test@example.com',
        account_created: '2025-08-12T00:00:00',
        lifetime_orders: 6,
        lifetime_returns: 2,
        prior_fraud_flags: 0,
        loyalty_tier: 'standard',
      },
      items: [
        { sku: 'PHN-16P', name: 'Flagship Smartphone 512GB', category: 'electronics', unit_price: 1199.0 },
      ],
      order_date: '2026-11-17T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'changed_mind',
      opened: true,
      original_packaging: true,
      original_payment_method: 'credit_card',
      refund_method: 'gift_card',
      carrier_weight_discrepancy_pct: 84,
      ftid_scan_anomaly: true,
    }),
  },
  {
    id: 'sc-chargeback',
    domain: 'Refund Fraud',
    title: 'Friendly Fraud Chargeback Double-Dip',
    summary: 'Active bank dispute filed simultaneously with an unverified instant scan refund request.',
    buildRequest: () => ({
      request_id: `RET-CBK-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-CBK',
        email: 'dispute.buyer@example.com',
        account_created: '2024-09-01T00:00:00',
        lifetime_orders: 9,
        lifetime_returns: 2,
        prior_fraud_flags: 0,
        loyalty_tier: 'silver',
        prior_chargebacks: 1,
      },
      items: [
        { sku: 'WTC-90', name: 'Chronograph Titanium Watch', category: 'jewelry', unit_price: 840.0 },
      ],
      order_date: '2026-11-14T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'not_as_described',
      opened: true,
      original_packaging: true,
      original_payment_method: 'credit_card',
      refund_method: 'credit_card',
      active_chargeback_dispute: true,
      instant_refund_requested: true,
      carrier_verified_drop: false,
    }),
  },
  {
    id: 'sc-wardrobe',
    domain: 'Return Abuse',
    title: 'Post-Event Wardrobing & 4-Size Bracketing',
    summary: 'Luxury apparel returned on day 28 of a 30-day window with removed tags, visible wear, and 4 bracketed sizes.',
    buildRequest: () => ({
      request_id: `RET-WRD-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-WRD',
        email: 'event.wardrober@example.com',
        account_created: '2024-03-20T00:00:00',
        lifetime_orders: 14,
        lifetime_returns: 8,
        prior_fraud_flags: 0,
        loyalty_tier: 'standard',
        prior_late_returns: 2,
      },
      items: [
        { sku: 'LUX-DR4', name: 'Runway Wool Trench Coat', category: 'apparel', unit_price: 760.0 },
      ],
      order_date: '2026-10-26T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'wrong_size',
      opened: true,
      original_packaging: true,
      tags_removed: true,
      wear_detected: true,
      bracketing_variant_count: 4,
      policy_window_days: 30,
    }),
  },
  {
    id: 'sc-ring',
    domain: 'Return Abuse',
    title: 'Multi-Account Shared Device Abuse Ring',
    summary: '4 distinct accounts linked to the same device fingerprint and address rotating returns to evade return-rate caps.',
    buildRequest: () => ({
      request_id: `RET-RNG-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-RNG',
        email: 'ring.alt4@example.com',
        account_created: '2026-11-20T00:00:00',
        lifetime_orders: 2,
        lifetime_returns: 1,
        prior_fraud_flags: 0,
        loyalty_tier: 'standard',
        linked_accounts_count: 4,
        device_fingerprint: 'fp_77c1e2a9',
      },
      items: [
        { sku: 'SNK-22', name: 'Limited Edition Runners', category: 'apparel', unit_price: 310.0 },
      ],
      order_date: '2026-11-20T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'changed_mind',
      opened: true,
      original_packaging: false,
      tags_removed: true,
    }),
  },
  {
    id: 'sc-promo',
    domain: 'Refund Fraud',
    title: 'Promo Threshold & Free-Gift Bundle Arbitrage',
    summary: 'Buyer returns primary high-value item while keeping promotional free gift and loyalty points.',
    buildRequest: () => ({
      request_id: `RET-PRM-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-PRM',
        email: 'promo.exploit@example.com',
        account_created: '2025-01-10T00:00:00',
        lifetime_orders: 11,
        lifetime_returns: 6,
        prior_fraud_flags: 0,
        loyalty_tier: 'gold',
      },
      items: [
        { sku: 'BND-50', name: 'Smart Espresso Station (Bundle Qualifier)', category: 'electronics', unit_price: 520.0 },
      ],
      order_date: '2026-11-15T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'changed_mind',
      opened: false,
      original_packaging: true,
      promo_arbitrage_detected: true,
      original_payment_method: 'paypal',
      refund_method: 'store_credit',
    }),
  },
  {
    id: 'sc-instant',
    domain: 'Refund Fraud',
    title: 'Instant Scan Refund Exploitation',
    summary: 'Customer with prior unreturned instant-refund default demands instant payout before carrier verification.',
    buildRequest: () => ({
      request_id: `RET-INS-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-INS',
        email: 'fast.refund@example.com',
        account_created: '2025-06-05T00:00:00',
        lifetime_orders: 7,
        lifetime_returns: 4,
        prior_fraud_flags: 1,
        loyalty_tier: 'standard',
        prior_instant_refund_defaults: 2,
      },
      items: [
        { sku: 'TAB-PRO', name: '13-inch Pro Tablet', category: 'electronics', unit_price: 899.0 },
      ],
      order_date: '2026-11-18T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'defective',
      opened: true,
      original_packaging: true,
      original_payment_method: 'debit_card',
      refund_method: 'debit_card',
      instant_refund_requested: true,
      carrier_verified_drop: false,
    }),
  },
  {
    id: 'sc-stolen-receipt',
    domain: 'Refund Fraud',
    title: 'Stolen Goods (ORC) + Forged Receipt Return',
    summary: 'Organized retail crime theft alert with unmatched purchase record, altered receipt reused 3 times, and gift-card cashout across stores.',
    buildRequest: () => ({
      request_id: `RET-ORC-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-ORC',
        email: 'orc.return@example.com',
        account_created: '2026-11-19T00:00:00',
        lifetime_orders: 1,
        lifetime_returns: 1,
        prior_fraud_flags: 1,
        loyalty_tier: 'standard',
        distinct_stores_returned_30d: 4,
      },
      items: [
        { sku: 'PWR-900', name: 'Cordless Hammer Drill Kit (2x)', category: 'home', unit_price: 389.0, quantity: 2 },
      ],
      order_date: '2026-11-20T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'stolen_merchandise',
      opened: false,
      original_packaging: true,
      original_payment_method: 'credit_card',
      refund_method: 'gift_card',
      purchase_store_id: 'STR-104',
      return_store_id: 'STR-512',
      cross_store_mismatch: true,
      orc_theft_alert: true,
      unmatched_purchase_record: true,
      no_receipt_return: true,
      receipt_tampered: true,
      receipt_duplicate_count: 3,
    }),
  },
  {
    id: 'sc-item-swap',
    domain: 'Refund Fraud',
    title: 'Item Swap / Serial Mismatch & Counterfeit Unit',
    summary: 'Opened flagship electronics return where dock QC found a mismatched serial/IMEI and a counterfeit replacement unit.',
    buildRequest: () => ({
      request_id: `RET-SWP-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-SWP',
        email: 'swap.device@example.com',
        account_created: '2025-07-09T00:00:00',
        lifetime_orders: 6,
        lifetime_returns: 2,
        prior_fraud_flags: 0,
        loyalty_tier: 'standard',
      },
      items: [
        { sku: 'GPU-4090', name: 'Creator Pro 4K Laptop', category: 'electronics', unit_price: 1849.0 },
      ],
      order_date: '2026-11-16T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'counterfeit_swap',
      opened: true,
      original_packaging: false,
      original_payment_method: 'credit_card',
      refund_method: 'credit_card',
      serial_mismatch: true,
      counterfeit_or_wrong_item: true,
    }),
  },
  {
    id: 'sc-serial-store',
    domain: 'Return Abuse',
    title: 'Serial Returner + Cross-Store Hopping',
    summary: '9 returns in 90 days (4-order consecutive return streak) rotated across 5 retail stores to evade per-store velocity checks.',
    buildRequest: () => ({
      request_id: `RET-SER-${Math.floor(100 + Math.random() * 899)}`,
      customer: {
        customer_id: 'C-SER',
        email: 'serial.hopper@example.com',
        account_created: '2024-05-12T00:00:00',
        lifetime_orders: 16,
        lifetime_returns: 11,
        prior_fraud_flags: 0,
        loyalty_tier: 'silver',
        returns_last_90_days: 9,
        serial_return_streak: 4,
        distinct_stores_returned_30d: 5,
      },
      items: [
        { sku: 'APR-441', name: 'Cashmere Tailored Blazer', category: 'apparel', unit_price: 410.0 },
      ],
      order_date: '2026-11-12T00:00:00',
      return_date: '2026-11-23T00:00:00',
      reason: 'wrong_size',
      opened: true,
      original_packaging: true,
      purchase_store_id: 'STR-110',
      return_store_id: 'STR-388',
      cross_store_mismatch: true,
    }),
  },
  {
    id: 'sc-gift-card-fraud',
    domain: 'Refund Fraud',
    title: 'Unfunded Gift Card Load, Activation & Balance Drain',
    summary:
      'Gift card loaded for $500 with no payment recorded, yet activated and $487.50 balance spent — triggers GC-ALERT-001, DEN-210, ESC-307, and critical team alerts.',
    buildRequest: () => {
      const cardNum = `GC-${Math.floor(1000 + Math.random() * 8999)}-9920`;
      const loadId = `GCL-${Math.floor(10000 + Math.random() * 89999)}`;
      return {
        request_id: `RET-GCF-${Math.floor(100 + Math.random() * 899)}`,
        customer: {
          customer_id: 'C-GCF',
          email: 'unfunded.gc@example.com',
          account_created: '2026-11-20T00:00:00',
          lifetime_orders: 1,
          lifetime_returns: 1,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [
          {
            sku: 'GC-500-DIG',
            name: 'Prepaid Store Gift Card ($500 Load)',
            category: 'general',
            unit_price: 500.0,
          },
        ],
        order_date: '2026-11-22T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'gift_card_fraud',
        opened: false,
        original_packaging: true,
        original_payment_method: 'gift_card',
        refund_method: 'gift_card',
        gift_card_id: cardNum,
        gift_card_loaded: true,
        gift_card_payment_recorded: false,
        gift_card_activated: true,
        gift_card_balance_spent: true,
        gift_card_loaded_amount: 500.0,
        gift_card_spent_amount: 487.5,
        gift_card_load_event: {
          load_id: loadId,
          card_number: cardNum,
          transaction_id: `TXN-${Math.floor(100000 + Math.random() * 899999)}`,
          employee_id: 'EMP-412',
          store_id: 'STR-DAL-04',
          load_amount: 500.0,
          load_timestamp: '2026-11-22T18:14:22Z',
          tender_amount: 0.0,
          activation_status: 'spent',
          risk_score: 0,
          payment_gap: 500.0,
          activation_flag: true,
          employee_override_flag: true,
          manager_override_flag: true,
          register_id: 'REG-04',
          redemption_delay: 4.5,
          customer_id: 'C-GCF',
          employee_risk_score: 84,
          store_risk_score: 76,
        },
        employee_override_flag: true,
        manager_override_flag: true,
        register_id: 'REG-04',
        redemption_delay: 4.5,
        employee_risk_score: 84,
        store_risk_score: 76,
      };
    },
  },
  {
    id: 'sc-pos-gc-insider',
    domain: 'Refund Fraud',
    title: 'POS Gift Card Insider Ring (Void, Offline, Structuring & Collusion)',
    summary:
      'Cashier loads 4x $195 cards just below approval threshold during POS offline mode 6m before shift end, voids/suspends sale after activation, uses 5 manager overrides, and redeems within 3m under same employee ID.',
    buildRequest: () => {
      const cardNum = `GC-9910-${Math.floor(1000 + Math.random() * 8999)}`;
      const loadId = `GCL-${Math.floor(10000 + Math.random() * 89999)}`;
      return {
        request_id: `RET-POSGC-${Math.floor(100 + Math.random() * 899)}`,
        customer: {
          customer_id: 'C-POSGC',
          email: 'pos.insider.gc@example.com',
          account_created: '2026-11-21T00:00:00',
          lifetime_orders: 1,
          lifetime_returns: 1,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [
          {
            sku: 'GC-195-BATCH',
            name: 'Prepaid Gift Card Batch (4x $195 Structuring)',
            category: 'general',
            unit_price: 780.0,
          },
        ],
        order_date: '2026-11-23T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'gift_card_fraud',
        opened: false,
        original_packaging: true,
        original_payment_method: 'gift_card',
        refund_method: 'gift_card',
        gift_card_id: cardNum,
        gift_card_loaded: true,
        gift_card_payment_recorded: false,
        gift_card_activated: true,
        gift_card_balance_spent: true,
        gift_card_loaded_amount: 780.0,
        gift_card_spent_amount: 780.0,
        gift_card_activated_then_voided: true,
        pos_offline_mode: true,
        rapid_load_redeem: true,
        manager_override_count_24h: 5,
        excessive_manager_overrides: true,
        minutes_before_shift_end: 6,
        loaded_near_shift_end: true,
        cards_loaded_below_threshold_count: 4,
        threshold_structuring_detected: true,
        activation_employee_id: 'EMP-709',
        redemption_employee_id: 'EMP-709',
        same_employee_full_lifecycle: true,
        created_from_suspended_or_canceled_sale: true,
        source_sale_status: 'suspended',
        employee_override_flag: true,
        manager_override_flag: true,
        register_id: 'REG-09',
        redemption_delay: 3.0,
        employee_risk_score: 91,
        store_risk_score: 80,
        gift_card_load_event: {
          load_id: loadId,
          card_number: cardNum,
          transaction_id: `TXN-${Math.floor(100000 + Math.random() * 899999)}`,
          employee_id: 'EMP-709',
          store_id: 'STR-HOU-09',
          load_amount: 780.0,
          load_timestamp: '2026-11-23T21:54:00Z',
          tender_amount: 0.0,
          activation_status: 'spent',
          risk_score: 0,
          payment_gap: 780.0,
          activation_flag: true,
          employee_override_flag: true,
          manager_override_flag: true,
          register_id: 'REG-09',
          redemption_delay: 3.0,
          customer_id: 'C-POSGC',
          employee_risk_score: 91,
          store_risk_score: 80,
          transaction_voided_after_activation: true,
          pos_offline_mode: true,
          rapid_load_redeem: true,
          manager_override_count_24h: 5,
          minutes_before_shift_end: 6,
          cards_loaded_below_threshold_count: 4,
          activation_employee_id: 'EMP-709',
          redemption_employee_id: 'EMP-709',
          same_employee_full_lifecycle: true,
          created_from_suspended_or_canceled_sale: true,
          source_sale_status: 'suspended',
        },
      };
    },
  },
  {
    id: 'sc-money-order-fraud',
    domain: 'Refund Fraud',
    title: 'Money Order Counterfeit + Duplicate Serial + AML Structuring',
    summary:
      'Unfunded counterfeit Western Union money order ($950) presented twice with 3 structured instruments in 24h ($2,850) demanding cash payout — triggers MO-ALERT-001, DEN-211, and ESC-308.',
    buildRequest: () => {
      const serial = `MO-WU-${Math.floor(10000000 + Math.random() * 89999999)}`;
      const evtId = `MOE-${Math.floor(10000 + Math.random() * 89999)}`;
      return {
        request_id: `RET-MO-${Math.floor(100 + Math.random() * 899)}`,
        customer: {
          customer_id: 'C-MO-FRAUD',
          email: 'mo.structuring@example.com',
          account_created: '2026-11-18T00:00:00',
          lifetime_orders: 2,
          lifetime_returns: 1,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [
          {
            sku: serial,
            name: `Money Order Instrument (Western Union · ${serial})`,
            category: 'general',
            unit_price: 950.0,
          },
        ],
        order_date: '2026-11-23T18:50:00',
        return_date: '2026-11-23T19:02:00',
        reason: 'money_order_fraud',
        opened: false,
        original_packaging: true,
        purchase_store_id: 'STR-ATL-07',
        return_store_id: 'STR-ATL-07',
        original_payment_method: 'money_order',
        refund_method: 'bank_transfer',
        money_order_serial: serial,
        money_order_issuer: 'Western Union',
        money_order_amount: 950.0,
        money_order_tender_amount: 0.0,
        money_order_payment_recorded: false,
        money_order_counterfeit_or_altered: true,
        money_order_duplicate_serial: true,
        money_order_presentment_count: 2,
        money_order_voided_after_issuance: false,
        money_order_structuring_count_24h: 3,
        money_order_cumulative_24h: 2850.0,
        money_order_cash_refund_demanded: true,
        register_id: 'REG-FIN-02',
        redemption_delay: 8.0,
        money_order_event: {
          order_event_id: evtId,
          serial_number: serial,
          issuer: 'Western Union',
          transaction_id: `TXN-MO-${Math.floor(10000 + Math.random() * 89999)}`,
          employee_id: 'EMP-219',
          store_id: 'STR-ATL-07',
          face_amount: 950.0,
          tender_amount: 0.0,
          issued_timestamp: '2026-11-23T18:50:00Z',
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
          customer_id: 'C-MO-FRAUD',
        },
      };
    },
  },
];

export function AbuseRefundView({
  rows,
  config,
  onChangeConfig,
  onInspectInQueue,
  onSimulateRequest,
  onInjectScenario,
}: AbuseRefundViewProps) {
  const [tab, setTab] = useState<ModuleTab>('return_abuse');
  const [addedId, setAddedId] = useState<string | null>(null);

  // Team Alert Routing state (draft synced with workspace config + live server state)
  const [routingDraft, setRoutingDraft] = useState<AbuseAlertRoutingConfig>(
    () => config.abuseAlertRouting
  );
  const [csRecipientsText, setCsRecipientsText] = useState(() =>
    config.abuseAlertRouting.customerService.recipients.join(', ')
  );
  const [foRecipientsText, setFoRecipientsText] = useState(() =>
    config.abuseAlertRouting.fraudOperations.recipients.join(', ')
  );
  const [serverAlerts, setServerAlerts] = useState<ServerRoutedAbuseAlert[]>([]);
  const [teamFilter, setTeamFilter] = useState<'all' | AbuseAlertTeam>('all');
  const [loadingAlerts, setLoadingAlerts] = useState(false);
  const [savingRouting, setSavingRouting] = useState(false);
  const [testingTeam, setTestingTeam] = useState<'both' | 'gift_card_fraud' | AbuseAlertTeam | null>(null);
  const [updatingAlertId, setUpdatingAlertId] = useState<string | null>(null);
  const [routingFeedback, setRoutingFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  useToast(routingFeedback?.text, routingFeedback?.kind === 'error' ? 'error' : 'success');

  // Keep draft synchronized when external config changes (e.g. policy template load or reset)
  useEffect(() => {
    setRoutingDraft(config.abuseAlertRouting);
    setCsRecipientsText(config.abuseAlertRouting.customerService.recipients.join(', '));
    setFoRecipientsText(config.abuseAlertRouting.fraudOperations.recipients.join(', '));
  }, [config.abuseAlertRouting]);

  const fetchServerAlerts = useCallback(async () => {
    setLoadingAlerts(true);
    try {
      const res = await callConsoleApi<AbuseRoutingApiState>({
        method: 'GET',
        path: '/api/v1/alerts/abuse-routing',
      });
      if (res.ok && Array.isArray(res.data.alerts)) {
        setServerAlerts(res.data.alerts);
      }
    } catch {
      // Non-fatal in offline/preview transitions; workspace queue routes remain visible
    } finally {
      setLoadingAlerts(false);
    }
  }, []);

  useEffect(() => {
    void fetchServerAlerts();
  }, [fetchServerAlerts]);

  const autoCfg = config.returnAbuseAutomation;

  const updateAutomation = (patch: Partial<RuleConfig['returnAbuseAutomation']>) => {
    onChangeConfig({
      ...config,
      returnAbuseAutomation: {
        ...autoCfg,
        ...patch,
      },
    });
  };

  const toggleInstantAutoDenySignal = (sigName: ReturnAbuseSignalName) => {
    const exists = autoCfg.autoDenySignals.includes(sigName);
    const nextSignals = exists
      ? autoCfg.autoDenySignals.filter((s) => s !== sigName)
      : [...autoCfg.autoDenySignals, sigName];
    updateAutomation({ autoDenySignals: nextSignals });
  };

  const updateTeamDraft = (
    key: 'customerService' | 'fraudOperations',
    patch: Partial<AbuseTeamRouteConfig>
  ) => {
    setRoutingDraft((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        ...patch,
      },
    }));
  };

  const toggleTeamSignal = (
    key: 'customerService' | 'fraudOperations',
    signalName: SignalName
  ) => {
    setRoutingDraft((prev) => {
      const current = prev[key].signals;
      const exists = current.includes(signalName);
      const nextSignals = exists
        ? current.filter((s) => s !== signalName)
        : [...current, signalName];
      return {
        ...prev,
        [key]: {
          ...prev[key],
          signals: nextSignals,
        },
      };
    });
  };

  const parseRecipientList = (raw: string): string[] =>
    raw
      .split(/[,;\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);

  const handleSaveTeamRouting = async () => {
    setSavingRouting(true);
    setRoutingFeedback(null);
    const nextPayload: AbuseAlertRoutingConfig = {
      customerService: {
        ...routingDraft.customerService,
        recipients: parseRecipientList(csRecipientsText),
      },
      fraudOperations: {
        ...routingDraft.fraudOperations,
        recipients: parseRecipientList(foRecipientsText),
      },
    };
    try {
      const res = await callConsoleApi<
        AbuseRoutingApiState & { ok?: boolean; error?: { message?: string } | string }
      >({
        method: 'PUT',
        path: '/api/v1/alerts/abuse-routing',
        body: nextPayload,
      });
      if (!res.ok) {
        const errMsg =
          typeof res.data.error === 'string'
            ? res.data.error
            : res.data.error?.message || 'Failed to save team alert routing configuration.';
        setRoutingFeedback({ kind: 'error', text: errMsg });
        return;
      }
      const savedConfig = res.data.config ?? nextPayload;
      onChangeConfig({
        ...config,
        abuseAlertRouting: savedConfig,
      });
      if (Array.isArray(res.data.alerts)) {
        setServerAlerts(res.data.alerts);
      }
      setRoutingFeedback({
        kind: 'success',
        text: 'Team alert routing rules saved and synced to the scoring engine.',
      });
    } catch {
      setRoutingFeedback({
        kind: 'error',
        text: 'Unable to reach the alert routing service. Please try again.',
      });
    } finally {
      setSavingRouting(false);
    }
  };

  const handleDispatchTestAlert = async (target: 'both' | 'gift_card_fraud' | AbuseAlertTeam) => {
    setTestingTeam(target);
    setRoutingFeedback(null);
    try {
      const payload =
        target === 'gift_card_fraud'
          ? { scenario: 'gift_card_fraud' }
          : target === 'both'
            ? {}
            : { team: target };
      const res = await callConsoleApi<{
        ok?: boolean;
        routed_count?: number;
        state?: AbuseRoutingApiState;
        error?: { message?: string } | string;
      }>({
        method: 'POST',
        path: '/api/v1/alerts/abuse-routing/test',
        body: payload,
      });
      if (!res.ok) {
        const errMsg =
          typeof res.data.error === 'string'
            ? res.data.error
            : res.data.error?.message || 'Failed to dispatch test abuse alert.';
        setRoutingFeedback({ kind: 'error', text: errMsg });
        return;
      }
      if (res.data.state && Array.isArray(res.data.state.alerts)) {
        setServerAlerts(res.data.state.alerts);
      } else {
        await fetchServerAlerts();
      }
      const routedCount = res.data.routed_count ?? 0;
      if (routedCount === 0) {
        setRoutingFeedback({
          kind: 'error',
          text: 'No alert was routed. Enable the selected team route and save before sending a test alert.',
        });
      } else {
        const label =
          target === 'gift_card_fraud'
            ? 'Customer Service & Fraud Operations (GC-ALERT-001)'
            : target === 'both'
              ? 'Customer Service & Fraud Operations'
              : target === 'customer_service'
                ? 'Customer Service'
                : 'Fraud Operations';
        setRoutingFeedback({
          kind: 'success',
          text: `Dispatched ${routedCount} ${target === 'gift_card_fraud' ? 'gift card fraud' : 'test abuse'} alert${routedCount > 1 ? 's' : ''} to ${label}.`,
        });
      }
    } catch {
      setRoutingFeedback({
        kind: 'error',
        text: 'Unable to dispatch test alert right now.',
      });
    } finally {
      setTestingTeam(null);
    }
  };

  const handleUpdateAlertStatus = async (
    alertId: string,
    status: 'acknowledged' | 'resolved'
  ) => {
    setUpdatingAlertId(alertId);
    try {
      const res = await callConsoleApi<{
        ok?: boolean;
        alert?: ServerRoutedAbuseAlert;
      }>({
        method: 'PATCH',
        path: `/api/v1/alerts/abuse-routing/alerts/${encodeURIComponent(alertId)}`,
        body: { status },
      });
      if (res.ok && res.data.alert) {
        setServerAlerts((prev) =>
          prev.map((item) => (item.alert_id === alertId ? res.data.alert! : item))
        );
      }
    } finally {
      setUpdatingAlertId(null);
    }
  };

  const handleClearServerAlerts = async () => {
    setRoutingFeedback(null);
    const res = await callConsoleApi({
      method: 'DELETE',
      path: '/api/v1/alerts/abuse-routing/alerts',
    });
    if (res.ok) {
      setServerAlerts([]);
      setRoutingFeedback({ kind: 'success', text: 'Cleared server routed alert history.' });
    }
  };

  const metrics = useMemo(() => {
    const abuseRows = rows.filter((r) => r.decision.domain_scores.return_abuse > 0);
    const autoResolvedAbuse = abuseRows.filter(
      (r) => r.decision.automated_abuse_enforcement?.triggered
    );
    const bypassedReviewCount = abuseRows.filter(
      (r) => r.decision.automated_abuse_enforcement?.bypassed_manual_review
    ).length;
    const manualReviewAbuseCount = abuseRows.filter(
      (r) => r.decision.action === 'manual_review'
    ).length;
    const refundRows = rows.filter((r) => r.decision.domain_scores.refund_fraud > 0);
    const heldRefunds = rows.filter(
      (r) => r.decision.recommended_refund_gate !== 'release_instant'
    );
    const criticalTelemetry = rows.filter(
      (r) =>
        Boolean(r.request.ftid_scan_anomaly) ||
        (r.request.carrier_weight_discrepancy_pct ?? 0) >= 35 ||
        Boolean(r.request.active_chargeback_dispute) ||
        Boolean(r.request.orc_theft_alert) ||
        Boolean(r.request.receipt_tampered) ||
        Boolean(r.request.serial_mismatch) ||
        Boolean(r.request.counterfeit_or_wrong_item) ||
        Boolean(r.request.empty_box_confirmed) ||
        Boolean(r.decision.gift_card_fraud_alert) ||
        Boolean(r.decision.money_order_fraud_alert) ||
        (r.request.customer.linked_accounts_count ?? 0) >= 2 ||
        (r.request.customer.distinct_stores_returned_30d ?? 0) >= 3
    );

    const queueRoutedAlerts = rows.flatMap(({ request, decision }) =>
      (decision.abuse_alert_routes ?? []).map((route) => ({
        id: `queue-${request.request_id}-${route.team}`,
        source: 'queue' as const,
        team: route.team,
        team_label: route.team_label,
        channel: route.channel,
        recipients: route.recipients,
        severity: route.severity,
        request_id: request.request_id,
        customer_id: request.customer.customer_id,
        customer_email: request.customer.email,
        action: decision.action,
        reason_code: decision.reason_code.code,
        risk_score: decision.risk_score,
        total_value: decision.total_value,
        matched_signals: route.matched_signals,
        playbook_guidance: route.playbook_guidance,
        routed_at: null as string | null,
        is_test: false,
        status: 'routed' as 'routed' | 'acknowledged' | 'resolved',
        webhook_delivery: null as 'in_app_only' | 'delivered' | 'failed' | null,
        webhook_error: null as string | null,
        http_status: null as number | null,
      }))
    );

    const sumVal = (list: QueueRow[]) =>
      list.reduce((acc, r) => acc + r.decision.total_value, 0);

    return {
      abuseRows,
      autoResolvedAbuse,
      bypassedReviewCount,
      manualReviewAbuseCount,
      refundRows,
      heldRefunds,
      criticalTelemetry,
      queueRoutedAlerts,
      abuseValue: sumVal(abuseRows),
      refundValue: sumVal(refundRows),
      heldValue: sumVal(heldRefunds),
    };
  }, [rows]);

  const combinedRoutedAlerts = useMemo(() => {
    const serverMapped = serverAlerts.map((a) => ({
      id: a.alert_id,
      source: 'server' as const,
      team: a.team,
      team_label: a.team_label,
      channel: a.channel,
      recipients: a.recipients,
      severity: a.severity,
      request_id: a.request_id,
      customer_id: a.customer_id,
      customer_email: a.customer_email,
      action: a.action,
      reason_code: a.reason_code,
      risk_score: a.risk_score,
      total_value: a.total_value,
      matched_signals: a.matched_signals,
      playbook_guidance: a.playbook_guidance,
      routed_at: a.routed_at,
      is_test: a.is_test,
      status: a.status,
      webhook_delivery: a.webhook_delivery,
      webhook_error: a.webhook_error,
      http_status: a.http_status,
    }));

    const seenKeys = new Set(
      serverMapped.map((a) => `${a.request_id}:${a.team}`)
    );
    const dedupedQueue = metrics.queueRoutedAlerts.filter(
      (q) => !seenKeys.has(`${q.request_id}:${q.team}`)
    );
    return [...serverMapped, ...dedupedQueue];
  }, [serverAlerts, metrics.queueRoutedAlerts]);

  const filteredRoutedAlerts = useMemo(() => {
    if (teamFilter === 'all') return combinedRoutedAlerts;
    return combinedRoutedAlerts.filter((a) => a.team === teamFilter);
  }, [combinedRoutedAlerts, teamFilter]);

  const csAlertCount = combinedRoutedAlerts.filter(
    (a) => a.team === 'customer_service'
  ).length;
  const foAlertCount = combinedRoutedAlerts.filter(
    (a) => a.team === 'fraud_operations'
  ).length;

  const detectorStats = (signalName: SignalName) => {
    const matched = rows.filter((r) =>
      r.decision.signals.some((s) => s.name === signalName)
    );
    const exposure = matched.reduce((acc, r) => acc + r.decision.total_value, 0);
    return { count: matched.length, exposure };
  };

  return (
    <div className="space-y-6">
      {/* Top 4-Metric Intelligence Strip */}
      <section
        aria-label="Abuse and refund intelligence summary"
        className="bg-neutral-950 border border-neutral-800 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-neutral-800"
      >
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Return Abuse Flagged</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-amber-400 font-mono tabular-nums">
              {metrics.abuseRows.length}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {formatCurrency(metrics.abuseValue)}
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Refund Fraud Flagged</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-red-400 font-mono tabular-nums">
              {metrics.refundRows.length}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {formatCurrency(metrics.refundValue)}
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Refund Payouts Held / Blocked</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-white font-mono tabular-nums">
              {metrics.heldRefunds.length}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {formatCurrency(metrics.heldValue)} protected
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Critical Fraud &amp; Ring Alerts</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-red-400 font-mono tabular-nums">
              {metrics.criticalTelemetry.length}
            </span>
            <span className="text-xs text-neutral-400">high-severity vectors</span>
          </div>
        </div>
      </section>

      {/* Module Switch Header */}
      <div className="bg-neutral-950 border border-neutral-800 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
          {(
            [
              { id: 'return_abuse', label: `Return Abuse Detection (${metrics.abuseRows.length})` },
              { id: 'refund_fraud', label: `Refund & Retail Fraud (${metrics.refundRows.length})` },
              { id: 'alert_routing', label: `Team Alert Routing (${combinedRoutedAlerts.length})` },
              { id: 'scenarios', label: `Attack Scenario Launcher (${ATTACK_SCENARIOS.length})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.id
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <span className="text-xs text-neutral-400 font-mono tabular-nums">
          {RETURN_ABUSE_SIGNALS.length + REFUND_FRAUD_SIGNALS.length} dedicated abuse &amp; fraud detectors · {csAlertCount} CS / {foAlertCount} Fraud Ops alerts
        </span>
      </div>

      {/* TAB 1: RETURN ABUSE DETECTION */}
      {tab === 'return_abuse' && (
        <div className="space-y-6">
          {/* Autonomous Zero-Manual-Review Enforcement Control Strip */}
          <section
            aria-label="Automated return abuse enforcement"
            className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800"
          >
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Zap
                    size={15}
                    className={autoCfg.enabled ? 'text-emerald-400' : 'text-neutral-500'}
                    aria-hidden="true"
                  />
                  <h2 className="text-sm font-semibold text-white">
                    Autonomous Return Abuse Enforcement (Zero Manual Review)
                  </h2>
                </div>
                <p className="text-xs text-neutral-400">
                  Automatically resolves return abuse cases directly to Deny or QC-held Approve without queuing human reviewers.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <span className="text-xs font-mono tabular-nums text-neutral-400">
                  {metrics.autoResolvedAbuse.length} auto-resolved · {metrics.manualReviewAbuseCount} in manual review
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoCfg.enabled}
                  onClick={() => updateAutomation({ enabled: !autoCfg.enabled })}
                  className={`inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    autoCfg.enabled
                      ? 'bg-white text-black hover:bg-neutral-200'
                      : 'bg-neutral-900 text-neutral-300 border border-neutral-700 hover:bg-neutral-800'
                  }`}
                >
                  <span>{autoCfg.enabled ? 'Auto-Enforce: ON' : 'Auto-Enforce: OFF'}</span>
                </button>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-black/40 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <label
                  htmlFor="auto-deny-abuse-pts"
                  className="block text-neutral-400 font-medium mb-1"
                >
                  Auto-Deny Abuse Points (≥)
                </label>
                <input
                  id="auto-deny-abuse-pts"
                  type="number"
                  min={1}
                  max={100}
                  disabled={!autoCfg.enabled}
                  value={autoCfg.autoDenyMinAbusePoints}
                  onChange={(e) =>
                    updateAutomation({
                      autoDenyMinAbusePoints: Math.max(
                        1,
                        Math.min(100, Number(e.target.value) || 20)
                      ),
                    })
                  }
                  className="w-full h-8 px-2.5 font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none disabled:opacity-40"
                />
              </div>

              <div>
                <label
                  htmlFor="auto-deny-composite"
                  className="block text-neutral-400 font-medium mb-1"
                >
                  Auto-Deny Composite Score (≥)
                </label>
                <input
                  id="auto-deny-composite"
                  type="number"
                  min={1}
                  max={100}
                  disabled={!autoCfg.enabled}
                  value={autoCfg.autoDenyMinCompositeScore}
                  onChange={(e) =>
                    updateAutomation({
                      autoDenyMinCompositeScore: Math.max(
                        1,
                        Math.min(100, Number(e.target.value) || 35)
                      ),
                    })
                  }
                  className="w-full h-8 px-2.5 font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none disabled:opacity-40"
                />
              </div>

              <div className="flex items-end">
                <label className="flex items-center gap-2 h-8 text-neutral-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={!autoCfg.enabled}
                    checked={autoCfg.autoBlockRefundPayout}
                    onChange={(e) =>
                      updateAutomation({ autoBlockRefundPayout: e.target.checked })
                    }
                    className="h-3.5 w-3.5 rounded-xs border-neutral-700 accent-white cursor-pointer disabled:opacity-40"
                  />
                  <span>Auto-block refund payout on abuse deny</span>
                </label>
              </div>
            </div>
          </section>

          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-800">
              <h2 className="text-sm font-semibold text-white">
                Return Abuse Detectors (Wardrobing · Bracketing · Window Gaming · Serial Returners · Cross-Account &amp; Cross-Store)
              </h2>
              <p className="mt-0.5 text-xs text-neutral-400">
                Identifies serial policy exploiters automatically and enforces instant deny rules. A return below the deny line goes to manual review instead of being auto-denied.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Detector</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Trigger Logic</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Instant Auto-Deny</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Weight</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Queue Hits</th>
                    <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Exposure</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {RETURN_ABUSE_SIGNALS.map((sig) => {
                    const meta = SIGNAL_METADATA[sig.name];
                    const stats = detectorStats(sig.name);
                    const isInstantDeny = autoCfg.autoDenySignals.includes(sig.name);
                    return (
                      <tr key={sig.name} className="hover:bg-neutral-900/60">
                        <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                          <div className="font-mono font-semibold text-white">{sig.name}</div>
                          <div className="text-neutral-500">{meta.label}</div>
                        </td>
                        <td className="py-3 px-3 text-neutral-300 max-w-md">
                          {meta.triggerDescription}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              disabled={!autoCfg.enabled}
                              checked={isInstantDeny}
                              onChange={() => toggleInstantAutoDenySignal(sig.name)}
                              aria-label={`Instant auto-deny on ${sig.name}`}
                              className="h-3.5 w-3.5 rounded-xs border-neutral-700 accent-white cursor-pointer disabled:opacity-40"
                            />
                            <span
                              className={
                                autoCfg.enabled && isInstantDeny
                                  ? 'text-emerald-400 font-medium'
                                  : 'text-neutral-500'
                              }
                            >
                              {autoCfg.enabled && isInstantDeny ? 'Immediate Deny' : 'Threshold'}
                            </span>
                          </label>
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-neutral-200 tabular-nums whitespace-nowrap">
                          +{config.weights[sig.weightKey]} pts
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                          {stats.count}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-neutral-200 tabular-nums whitespace-nowrap">
                          {formatCurrency(stats.exposure)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">
                Flagged Return Abuse Cases ({metrics.abuseRows.length})
              </h3>
              <span className="text-xs text-neutral-400 font-mono tabular-nums">
                {autoCfg.enabled
                  ? `${metrics.bypassedReviewCount} bypassed manual review`
                  : 'Manual review routing active'}
              </span>
            </div>

            {metrics.abuseRows.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-400">
                No requests in the current queue triggered Return Abuse signals. Use the Attack Scenario Launcher to inject wardrobing, bracketing, or ring cases.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                      <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Request</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Abuse Telemetry</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Abuse Pts</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Routed Teams</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Decision</th>
                      <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800/70 text-xs">
                    {metrics.abuseRows.map(({ request, decision }) => {
                      const abuseSignals = decision.signals.filter(
                        (s) => s.domain === 'return_abuse'
                      );
                      const autoEnforced = decision.automated_abuse_enforcement?.triggered;
                      const routes = decision.abuse_alert_routes ?? [];
                      return (
                        <tr key={request.request_id} className="hover:bg-neutral-900/60">
                          <td className="py-3 pl-5 pr-3 align-top whitespace-nowrap">
                            <div className="font-mono font-semibold text-white">
                              {request.request_id}
                            </div>
                            <div className="text-neutral-400">{request.customer.email}</div>
                          </td>
                          <td className="py-3 px-3 align-top space-y-1">
                            {abuseSignals.map((s) => (
                              <div key={s.name} className="text-neutral-300">
                                <span className="font-mono text-amber-400">{s.name}</span>
                                <span className="text-neutral-500"> · </span>
                                <span>{s.detail}</span>
                              </div>
                            ))}
                          </td>
                          <td className="py-3 px-3 align-top text-right font-mono font-semibold text-amber-400 tabular-nums whitespace-nowrap">
                            +{decision.domain_scores.return_abuse} pts
                          </td>
                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            {routes.length === 0 ? (
                              <span className="text-neutral-500">None</span>
                            ) : (
                              <div className="space-y-1">
                                {routes.map((route) => (
                                  <div key={route.team} className="flex items-center gap-1.5">
                                    <span
                                      className={
                                        route.team === 'fraud_operations'
                                          ? 'text-red-400 font-medium'
                                          : 'text-amber-300 font-medium'
                                      }
                                    >
                                      {route.team_label}
                                    </span>
                                    <span className="text-neutral-500 font-mono text-[11px] uppercase">
                                      {route.severity}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <DecisionLabel action={decision.action} size="sm" />
                            <div className="mt-0.5 text-[11px] font-mono text-neutral-400">
                              {decision.reason_code?.code}
                              {autoEnforced && (
                                <span className="text-emerald-400 font-sans font-medium">
                                  {' '}· Auto-Enforced
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 pl-3 pr-5 align-top text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onInspectInQueue(request.request_id)}
                                className="text-xs font-medium text-white hover:text-neutral-300 cursor-pointer"
                              >
                                Inspect
                              </button>
                              <span className="text-neutral-700">·</span>
                              <button
                                type="button"
                                onClick={() => onSimulateRequest(request)}
                                className="text-xs font-medium text-neutral-400 hover:text-white cursor-pointer"
                              >
                                Simulate
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: REFUND FRAUD PREVENTION */}
      {tab === 'refund_fraud' && (
        <div className="space-y-6">
          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-800">
              <h2 className="text-sm font-semibold text-white">
                Retail &amp; Refund Fraud Detectors (Gift Card Fraud · Stolen Goods / ORC · Receipt Fraud · Item Swaps · Empty Box · FTID · Chargeback)
              </h2>
              <p className="mt-0.5 text-xs text-neutral-400">
                Blocks unfunded gift card activation drains, stolen merchandise returns, forged receipts, swapped units, empty boxes, and fraudulent refund payouts before funds leave your account.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Detector</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Trigger Logic</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Weight</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Queue Hits</th>
                    <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Exposure</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {REFUND_FRAUD_SIGNALS.map((sig) => {
                    const meta = SIGNAL_METADATA[sig.name];
                    const stats = detectorStats(sig.name);
                    return (
                      <tr key={sig.name} className="hover:bg-neutral-900/60">
                        <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                          <div className="font-mono font-semibold text-white">{sig.name}</div>
                          <div className="text-neutral-500">{meta.label}</div>
                        </td>
                        <td className="py-3 px-3 text-neutral-300 max-w-md">
                          {meta.triggerDescription}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-neutral-200 tabular-nums whitespace-nowrap">
                          +{config.weights[sig.weightKey]} pts
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                          {stats.count}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-neutral-200 tabular-nums whitespace-nowrap">
                          {formatCurrency(stats.exposure)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Refund Release Gate Ledger */}
          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">
                Refund Payout Gate &amp; Payment Rail Controls ({rows.length} Queue Cases)
              </h3>
              <span className="text-xs text-neutral-400">Automated refund disbursement controls</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Request</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Payment Rail</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Carrier / Dispute Telemetry</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Value</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Refund Gate</th>
                    <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {rows.map(({ request, decision }) => {
                    const gate = decision.recommended_refund_gate;
                    const gateColor =
                      gate === 'block_and_escalate'
                        ? 'text-red-400'
                        : gate === 'hold_until_warehouse_qc'
                          ? 'text-amber-400'
                          : 'text-emerald-400';

                    const origPay = request.original_payment_method || 'original_rail';
                    const refPay = request.refund_method || origPay;
                    const railMismatch = origPay !== refPay;

                    return (
                      <tr key={request.request_id} className="hover:bg-neutral-900/60">
                        <td className="py-3 pl-5 pr-3 align-top whitespace-nowrap">
                          <div className="font-mono font-semibold text-white">
                            {request.request_id}
                          </div>
                          <div className="text-neutral-500 font-mono tabular-nums">
                            refund +{decision.domain_scores.refund_fraud} pts
                          </div>
                        </td>
                        <td className="py-3 px-3 align-top font-mono whitespace-nowrap">
                          <span className={railMismatch ? 'text-red-400 font-semibold' : 'text-neutral-300'}>
                            {origPay} → {refPay}
                          </span>
                        </td>
                        <td className="py-3 px-3 align-top text-neutral-300">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {decision.gift_card_fraud_alert && (
                              <span className="text-red-400 font-semibold">
                                Gift card unfunded drain
                                {decision.gift_card_fraud_alert.card_id
                                  ? ` (${decision.gift_card_fraud_alert.card_id})`
                                  : ''}
                              </span>
                            )}
                            {decision.money_order_fraud_alert && (
                              <span className="text-red-400 font-semibold">
                                Money order fraud [{decision.money_order_fraud_alert.alert_code}]
                                {decision.money_order_fraud_alert.serial_number
                                  ? ` (${decision.money_order_fraud_alert.serial_number})`
                                  : ''}
                              </span>
                            )}
                            {(request.orc_theft_alert || request.unmatched_purchase_record) && (
                              <span className="text-red-400 font-medium">
                                {request.orc_theft_alert ? 'ORC / Stolen goods' : 'Unmatched purchase'}
                              </span>
                            )}
                            {(request.receipt_tampered || (request.receipt_duplicate_count ?? 0) >= 2 || request.no_receipt_return) && (
                              <span className="text-red-400 font-medium">
                                {request.receipt_tampered
                                  ? 'Forged receipt'
                                  : (request.receipt_duplicate_count ?? 0) >= 2
                                    ? `Reused receipt (${request.receipt_duplicate_count}x)`
                                    : 'No receipt'}
                              </span>
                            )}
                            {(request.serial_mismatch || request.counterfeit_or_wrong_item) && (
                              <span className="text-red-400 font-medium">
                                {request.serial_mismatch ? 'Serial mismatch' : 'Item swap'}
                              </span>
                            )}
                            {request.empty_box_confirmed && (
                              <span className="text-red-400 font-medium">Empty box confirmed</span>
                            )}
                            {request.active_chargeback_dispute && (
                              <span className="text-red-400 font-medium">Active chargeback</span>
                            )}
                            {request.ftid_scan_anomaly && (
                              <span className="text-red-400 font-medium">FTID scan alert</span>
                            )}
                            {(request.carrier_weight_discrepancy_pct ?? 0) > 0 && (
                              <span className="font-mono tabular-nums text-amber-400">
                                -{request.carrier_weight_discrepancy_pct}% weight
                              </span>
                            )}
                            {request.instant_refund_requested && (
                              <span className="text-neutral-300">
                                Instant refund ({request.carrier_verified_drop === false ? 'unverified drop' : 'verified'})
                              </span>
                            )}
                            {request.promo_arbitrage_detected && (
                              <span className="text-amber-400">Promo arbitrage</span>
                            )}
                            {!decision.gift_card_fraud_alert &&
                              !decision.money_order_fraud_alert &&
                              !request.orc_theft_alert &&
                              !request.unmatched_purchase_record &&
                              !request.receipt_tampered &&
                              (request.receipt_duplicate_count ?? 0) < 2 &&
                              !request.no_receipt_return &&
                              !request.serial_mismatch &&
                              !request.counterfeit_or_wrong_item &&
                              !request.empty_box_confirmed &&
                              !request.active_chargeback_dispute &&
                              !request.ftid_scan_anomaly &&
                              !(request.carrier_weight_discrepancy_pct ?? 0) &&
                              !request.instant_refund_requested &&
                              !request.promo_arbitrage_detected && (
                                <span className="text-neutral-500">Nominal telemetry</span>
                              )}
                          </div>
                        </td>
                        <td className="py-3 px-3 align-top text-right font-mono text-neutral-200 tabular-nums whitespace-nowrap">
                          {formatCurrency(decision.total_value)}
                        </td>
                        <td className="py-3 px-3 align-top whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1.5 font-semibold ${gateColor}`}>
                            {gate === 'block_and_escalate' ? (
                              <Lock size={13} aria-hidden="true" />
                            ) : gate === 'hold_until_warehouse_qc' ? (
                              <ShieldAlert size={13} aria-hidden="true" />
                            ) : null}
                            <span>{formatRefundGateLabel(gate)}</span>
                          </span>
                        </td>
                        <td className="py-3 pl-3 pr-5 align-top text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onInspectInQueue(request.request_id)}
                            className="text-xs font-medium text-white hover:text-neutral-300 cursor-pointer"
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: TEAM ALERT ROUTING (CUSTOMER SERVICE & FRAUD OPERATIONS) */}
      {tab === 'alert_routing' && (
        <div className="space-y-6">
          {/* 2-Column Team Alert Routing Configuration */}
          <section
            aria-label="Abuse alert routing configuration"
            className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800"
          >
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Bell size={15} className="text-white" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-white">
                    Automated Abuse Alert Routing (Customer Service &amp; Fraud Operations)
                  </h2>
                </div>
                <p className="text-xs text-neutral-400">
                  Route detected return abuse and refund fraud alerts with team-specific recipients, escalation queues, webhook relays, and response playbooks.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-neutral-400">
                {csAlertCount} CS routed · {foAlertCount} Fraud Ops routed
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-neutral-800">
              {(
                [
                  {
                    key: 'customerService' as const,
                    teamId: 'customer_service' as const,
                    title: 'Customer Service Team',
                    subtitle: 'Customer outreach, return policy education, and de-escalation handling.',
                    icon: Headphones,
                    accentText: 'text-amber-300',
                    recipientsText: csRecipientsText,
                    setRecipientsText: setCsRecipientsText,
                  },
                  {
                    key: 'fraudOperations' as const,
                    teamId: 'fraud_operations' as const,
                    title: 'Fraud Operations Team',
                    subtitle: 'SIU investigations, linked-account ring containment, and payout holds.',
                    icon: ShieldAlert,
                    accentText: 'text-red-400',
                    recipientsText: foRecipientsText,
                    setRecipientsText: setFoRecipientsText,
                  },
                ]
              ).map((team) => {
                const cfg = routingDraft[team.key];
                const Icon = team.icon;
                return (
                  <div key={team.key} className="p-5 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <Icon size={15} className={team.accentText} aria-hidden="true" />
                          <h3 className="text-sm font-semibold text-white">{team.title}</h3>
                        </div>
                        <p className="text-xs text-neutral-400">{team.subtitle}</p>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={cfg.enabled}
                        onClick={() => updateTeamDraft(team.key, { enabled: !cfg.enabled })}
                        className={`h-8 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          cfg.enabled
                            ? 'bg-white text-black hover:bg-neutral-200'
                            : 'bg-neutral-900 text-neutral-400 border border-neutral-800 hover:text-white'
                        }`}
                      >
                        {cfg.enabled ? 'Routing: ON' : 'Routing: OFF'}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="sm:col-span-2">
                        <label
                          htmlFor={`${team.key}-channel`}
                          className="block text-neutral-400 font-medium mb-1"
                        >
                          Queue / Channel Name
                        </label>
                        <input
                          id={`${team.key}-channel`}
                          type="text"
                          value={cfg.channel}
                          disabled={!cfg.enabled}
                          onChange={(e) =>
                            updateTeamDraft(team.key, { channel: e.target.value })
                          }
                          placeholder="e.g. CS Escalations Queue"
                          className="w-full h-8 px-2.5 bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none disabled:opacity-40"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`${team.key}-min-score`}
                          className="block text-neutral-400 font-medium mb-1"
                        >
                          Min Risk Score (≥)
                        </label>
                        <input
                          id={`${team.key}-min-score`}
                          type="number"
                          min={0}
                          max={100}
                          value={cfg.minRiskScore}
                          disabled={!cfg.enabled}
                          onChange={(e) =>
                            updateTeamDraft(team.key, {
                              minRiskScore: Math.max(
                                0,
                                Math.min(100, Number(e.target.value) || 0)
                              ),
                            })
                          }
                          className="w-full h-8 px-2.5 font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none disabled:opacity-40"
                        />
                      </div>
                    </div>

                    <div className="space-y-3 text-xs">
                      <div>
                        <label
                          htmlFor={`${team.key}-recipients`}
                          className="block text-neutral-400 font-medium mb-1"
                        >
                          Email Recipients (comma-separated)
                        </label>
                        <input
                          id={`${team.key}-recipients`}
                          type="text"
                          value={team.recipientsText}
                          disabled={!cfg.enabled}
                          onChange={(e) => team.setRecipientsText(e.target.value)}
                          placeholder="team-alerts@company.com, escalations@company.com"
                          className="w-full h-8 px-2.5 font-mono text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none disabled:opacity-40"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`${team.key}-webhook`}
                          className="block text-neutral-400 font-medium mb-1"
                        >
                          Optional HTTPS Webhook Relay URL (Slack / PagerDuty / Zendesk)
                        </label>
                        <input
                          id={`${team.key}-webhook`}
                          type="url"
                          value={cfg.webhookUrl}
                          disabled={!cfg.enabled}
                          onChange={(e) =>
                            updateTeamDraft(team.key, { webhookUrl: e.target.value })
                          }
                          placeholder="https://hooks.example.com/services/..."
                          className="w-full h-8 px-2.5 font-mono text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none disabled:opacity-40"
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-neutral-400">
                          Trigger Signals ({cfg.signals.length} subscribed)
                        </span>
                        <button
                          type="button"
                          disabled={!cfg.enabled || testingTeam !== null}
                          onClick={() => handleDispatchTestAlert(team.teamId)}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-300 hover:text-white disabled:opacity-40 whitespace-nowrap cursor-pointer"
                        >
                          <Send size={12} aria-hidden="true" />
                          <span>
                            {testingTeam === team.teamId
                              ? 'Dispatching...'
                              : team.teamId === 'customer_service'
                                ? 'Send Test CS Alert'
                                : 'Send Test Fraud Ops Alert'}
                          </span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1.5 pt-1 border-t border-neutral-800/70">
                        {ROUTABLE_ABUSE_SIGNALS.map((sigName) => {
                          const checked = cfg.signals.includes(sigName);
                          return (
                            <label
                              key={sigName}
                              className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer select-none py-0.5"
                            >
                              <input
                                type="checkbox"
                                disabled={!cfg.enabled}
                                checked={checked}
                                onChange={() => toggleTeamSignal(team.key, sigName)}
                                className="h-3.5 w-3.5 rounded-xs border-neutral-700 accent-white cursor-pointer disabled:opacity-40"
                              />
                              <span className="truncate font-mono text-[11px]">
                                {sigName}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="px-5 py-3.5 bg-black/40 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={savingRouting}
                  onClick={handleSaveTeamRouting}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  <Check size={13} aria-hidden="true" />
                  <span>{savingRouting ? 'Saving...' : 'Save Team Routing'}</span>
                </button>
                <button
                  type="button"
                  disabled={testingTeam !== null}
                  onClick={() => handleDispatchTestAlert('both')}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  <Send size={13} aria-hidden="true" />
                  <span>
                    {testingTeam === 'both' ? 'Routing Test...' : 'Test Both Teams'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={testingTeam !== null}
                  onClick={() => handleDispatchTestAlert('gift_card_fraud')}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-red-300 bg-red-950/30 border border-red-500/40 rounded-md hover:bg-red-950/50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  <ShieldAlert size={13} aria-hidden="true" />
                  <span>
                    {testingTeam === 'gift_card_fraud'
                      ? 'Dispatching GC Alert...'
                      : 'Test Gift Card Fraud Alert'}
                  </span>
                </button>
              </div>

              {routingFeedback && (
                <p
                  role="status"
                  className={`text-xs font-medium ${
                    routingFeedback.kind === 'error' ? 'text-red-400' : 'text-emerald-400'
                  }`}
                >
                  {routingFeedback.text}
                </p>
              )}
            </div>
          </section>

          {/* Routed Abuse Alerts Feed */}
          <section
            aria-label="Routed abuse alerts log"
            className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Routed Abuse Alerts ({filteredRoutedAlerts.length})
                </h3>
                <p className="mt-0.5 text-xs text-neutral-400">
                  Live server dispatches and workspace queue alerts routed to Customer Service and Fraud Operations.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1 p-0.5 bg-neutral-900 border border-neutral-800 rounded-md">
                  {(
                    [
                      { id: 'all', label: `All (${combinedRoutedAlerts.length})` },
                      { id: 'customer_service', label: `Customer Service (${csAlertCount})` },
                      { id: 'fraud_operations', label: `Fraud Ops (${foAlertCount})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setTeamFilter(f.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                        teamFilter === f.id
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => void fetchServerAlerts()}
                  disabled={loadingAlerts}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:text-white hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw
                    size={12}
                    className={loadingAlerts ? 'animate-spin' : ''}
                    aria-hidden="true"
                  />
                  <span>Refresh</span>
                </button>

                {serverAlerts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearServerAlerts()}
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-neutral-400 bg-neutral-900 border border-neutral-800 rounded-md hover:text-red-400 hover:border-neutral-700 whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>Clear Server Log</span>
                  </button>
                )}
              </div>
            </div>

            {filteredRoutedAlerts.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-400">
                No abuse alerts have been routed for this filter yet. Click &ldquo;Test Both Teams&rdquo; above or score a return with abuse signals.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                      <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Team &amp; Queue</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Case &amp; Risk</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Recipients &amp; Playbook</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                      <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800/70 text-xs">
                    {filteredRoutedAlerts.map((alert) => {
                      const severityColor =
                        alert.severity === 'critical'
                          ? 'text-red-400'
                          : alert.severity === 'high'
                            ? 'text-amber-400'
                            : 'text-neutral-300';
                      const statusColor =
                        alert.status === 'resolved'
                          ? 'text-emerald-400'
                          : alert.status === 'acknowledged'
                            ? 'text-sky-400'
                            : 'text-amber-300';
                      const inQueue = rows.some(
                        (r) => r.request.request_id === alert.request_id
                      );

                      return (
                        <tr key={alert.id} className="hover:bg-neutral-900/60">
                          <td className="py-3 pl-5 pr-3 align-top whitespace-nowrap">
                            <div
                              className={`font-semibold ${
                                alert.team === 'fraud_operations'
                                  ? 'text-red-400'
                                  : 'text-amber-300'
                              }`}
                            >
                              {alert.team_label}
                            </div>
                            <div className="text-neutral-400">{alert.channel}</div>
                            <div className={`mt-0.5 font-mono text-[11px] uppercase ${severityColor}`}>
                              {alert.severity}
                              {alert.is_test ? ' · TEST' : ''}
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <div className="font-mono font-semibold text-white">
                              {alert.request_id}
                            </div>
                            <div className="text-neutral-400">{alert.customer_email}</div>
                            <div className="mt-0.5 font-mono text-[11px] text-neutral-400 tabular-nums">
                              Score {alert.risk_score} · {formatCurrency(alert.total_value)} · {alert.reason_code}
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top max-w-md space-y-1">
                            <div className="font-mono text-[11px] text-neutral-300">
                              {alert.recipients.length > 0
                                ? alert.recipients.join(', ')
                                : 'Queue only (no email recipients)'}
                            </div>
                            <div className="text-neutral-400 leading-relaxed">
                              {alert.playbook_guidance}
                            </div>
                            <div className="font-mono text-[11px] text-neutral-500">
                              Signals: {alert.matched_signals.join(', ')}
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <div className={`font-medium capitalize ${statusColor}`}>
                              {alert.status}
                            </div>
                            {alert.source === 'server' ? (
                              <div className="mt-0.5 font-mono text-[11px] text-neutral-500">
                                {alert.webhook_delivery === 'delivered'
                                  ? `Webhook HTTP ${alert.http_status ?? 200}`
                                  : alert.webhook_delivery === 'failed'
                                    ? `Webhook failed${alert.webhook_error ? `: ${alert.webhook_error}` : ''}`
                                    : 'In-app & email route'}
                              </div>
                            ) : (
                              <div className="mt-0.5 font-mono text-[11px] text-neutral-500">
                                Active queue route
                              </div>
                            )}
                          </td>

                          <td className="py-3 pl-3 pr-5 align-top text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              {alert.source === 'server' && alert.status === 'routed' && (
                                <button
                                  type="button"
                                  disabled={updatingAlertId === alert.id}
                                  onClick={() =>
                                    void handleUpdateAlertStatus(alert.id, 'acknowledged')
                                  }
                                  className="text-xs font-medium text-white hover:text-neutral-300 disabled:opacity-40 cursor-pointer"
                                >
                                  Acknowledge
                                </button>
                              )}
                              {alert.source === 'server' && alert.status !== 'resolved' && (
                                <>
                                  {alert.status === 'routed' && (
                                    <span className="text-neutral-700">·</span>
                                  )}
                                  <button
                                    type="button"
                                    disabled={updatingAlertId === alert.id}
                                    onClick={() =>
                                      void handleUpdateAlertStatus(alert.id, 'resolved')
                                    }
                                    className="text-xs font-medium text-emerald-400 hover:text-emerald-300 disabled:opacity-40 cursor-pointer"
                                  >
                                    Resolve
                                  </button>
                                </>
                              )}
                              {inQueue && (
                                <>
                                  {alert.source === 'server' && alert.status !== 'resolved' && (
                                    <span className="text-neutral-700">·</span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onInspectInQueue(alert.request_id)}
                                    className="text-xs font-medium text-neutral-300 hover:text-white cursor-pointer"
                                  >
                                    Inspect
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 4: ATTACK SCENARIO LAUNCHER */}
      {tab === 'scenarios' && (
        <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
          <div className="px-5 py-4">
            <h2 className="text-sm font-semibold text-white">
              Return Abuse &amp; Refund Fraud Scenario Launcher
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Test real-world abuse and refund-fraud vectors directly in the Live Simulator or inject them into the Review Queue.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-neutral-800">
            {ATTACK_SCENARIOS.map((sc) => (
              <div
                key={sc.id}
                className="p-5 border-b border-neutral-800 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="text-xs font-mono text-neutral-400">{sc.domain}</div>
                  <h3 className="mt-1 text-sm font-semibold text-white">{sc.title}</h3>
                  <p className="mt-1.5 text-xs text-neutral-400 leading-relaxed">
                    {sc.summary}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSimulateRequest(sc.buildRequest())}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                  >
                    <SlidersHorizontal size={13} aria-hidden="true" />
                    <span>Open in Simulator</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onInjectScenario(sc.buildRequest());
                      setAddedId(sc.id);
                      window.setTimeout(() => setAddedId(null), 1800);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                  >
                    {addedId === sc.id ? (
                      <>
                        <span>Injected into Queue</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </>
                    ) : (
                      <>
                        <Plus size={13} aria-hidden="true" />
                        <span>Inject into Queue</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
