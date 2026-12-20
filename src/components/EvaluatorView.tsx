import { useMemo, useState } from 'react';
import { Plus, Trash2, Check, ArrowRight } from 'lucide-react';
import {
  Item,
  ReturnRequest,
  RuleConfig,
  SignalDomain,
} from '../engine/models';
import {
  ReturnsFraudAgent,
  formatCliLine,
  formatCurrency,
  formatDomainLabel,
  formatFlagSeverityLabel,
  formatRefundGateLabel,
} from '../engine/agent';
import { PROMPT_SAMPLE_RETURNS } from '../engine/sampleData';
import { DecisionLabel, RiskRuler } from './RiskRuler';
import { useToast } from '../toast';

interface EvaluatorViewProps {
  initialRequest: ReturnRequest;
  config: RuleConfig;
  onAddToQueue: (req: ReturnRequest) => void;
}

const REASON_OPTIONS = [
  { value: 'changed_mind', label: 'Changed mind (standard)' },
  { value: 'not_as_described', label: 'Not as described (defect claim)' },
  { value: 'defective', label: 'Defective (defect claim)' },
  { value: 'damaged', label: 'Damaged in transit (defect claim)' },
  { value: 'wrong_size', label: 'Wrong size (standard)' },
  { value: 'wardrobing', label: 'Wardrobing (abuse pattern)' },
  { value: 'empty_box', label: 'Empty box (abuse pattern)' },
  { value: 'counterfeit_swap', label: 'Counterfeit / item swap (abuse pattern)' },
  { value: 'stolen_merchandise', label: 'Stolen merchandise / ORC (abuse pattern)' },
  { value: 'forged_receipt', label: 'Forged / altered receipt (abuse pattern)' },
  { value: 'gift_card_fraud', label: 'Gift card fraud / unfunded drain (abuse pattern)' },
  { value: 'money_order_fraud', label: 'Money order fraud / counterfeit / structuring (abuse pattern)' },
];

const CATEGORY_OPTIONS = [
  'electronics',
  'apparel',
  'jewelry',
  'general',
  'home',
  'footwear',
];

const PAYMENT_OPTIONS = [
  { value: '', label: 'Unspecified' },
  { value: 'credit_card', label: 'Credit Card' },
  { value: 'debit_card', label: 'Debit Card' },
  { value: 'paypal', label: 'PayPal' },
  { value: 'apple_pay', label: 'Apple Pay' },
  { value: 'gift_card', label: 'Gift Card' },
  { value: 'money_order', label: 'Money Order' },
  { value: 'store_credit', label: 'Store Credit' },
  { value: 'different_card', label: 'Different Card' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
];

function toDateInputValue(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '2026-11-23';
  return d.toISOString().slice(0, 10);
}

function buildSyntheticHistory(
  baseRequest: ReturnRequest,
  priorCount: number
): ReturnRequest[] {
  const retMs = new Date(baseRequest.return_date).getTime();
  const baseMs = Number.isFinite(retMs) ? retMs : Date.now();
  return Array.from({ length: priorCount }, (_, idx) => {
    const dt = new Date(baseMs - (idx + 1) * 86400 * 1000).toISOString();
    return {
      request_id: `HIST-${idx + 1}`,
      customer: baseRequest.customer,
      items: [{ sku: `PREV-${idx + 1}`, name: 'Prior Returned Item', category: 'general', unit_price: 45 }],
      order_date: new Date(baseMs - (idx + 5) * 86400 * 1000).toISOString(),
      return_date: dt,
      reason: 'changed_mind',
      opened: false,
      original_packaging: true,
    };
  });
}

export function EvaluatorView({
  initialRequest,
  config,
  onAddToQueue,
}: EvaluatorViewProps) {
  const [draft, setDraft] = useState<ReturnRequest>(() => ({
    ...initialRequest,
    customer: { ...initialRequest.customer },
    items: initialRequest.items.map((item) => ({ ...item })),
    history: initialRequest.history ? [...initialRequest.history] : [],
  }));
  const [recentHistoryCount, setRecentHistoryCount] = useState<number>(
    initialRequest.history?.length ?? 0
  );
  const [traceFilter, setTraceFilter] = useState<'all' | SignalDomain>('all');
  const [savedNotice, setSavedNotice] = useState(false);
  useToast(savedNotice ? 'Saved to the queue' : null, 'success');

  const effectiveRequest = useMemo<ReturnRequest>(() => {
    return {
      ...draft,
      history:
        recentHistoryCount > 0
          ? buildSyntheticHistory(draft, recentHistoryCount)
          : [],
    };
  }, [draft, recentHistoryCount]);

  const decision = useMemo(() => {
    const agent = new ReturnsFraudAgent(config);
    return agent.process(effectiveRequest);
  }, [effectiveRequest, config]);

  const filteredEvaluations = useMemo(() => {
    if (traceFilter === 'all') return decision.evaluations;
    return decision.evaluations.filter((ev) => ev.domain === traceFilter);
  }, [decision.evaluations, traceFilter]);

  const applyPreset = (
    preset:
      | 'clean'
      | 'ret1001'
      | 'ret1002'
      | 'ret1003'
      | 'ftid'
      | 'chargeback'
      | 'wardrobe_ring'
      | 'stolen_receipt'
      | 'item_swap'
      | 'serial_cross_store'
      | 'gift_card_fraud'
      | 'pos_gc_insider'
      | 'money_order_fraud'
  ) => {
    setSavedNotice(false);
    if (preset === 'clean') {
      setDraft({
        request_id: 'RET-2001',
        customer: {
          customer_id: 'C-100',
          email: 't@example.com',
          account_created: '2024-01-01T00:00:00',
          lifetime_orders: 20,
          lifetime_returns: 2,
          prior_fraud_flags: 0,
          loyalty_tier: 'gold',
        },
        items: [{ sku: 'A-1', name: 'Widget', category: 'general', unit_price: 50.0 }],
        order_date: '2026-11-01T00:00:00',
        return_date: '2026-11-10T00:00:00',
        reason: 'changed_mind',
        opened: false,
        original_packaging: true,
        original_payment_method: 'credit_card',
        refund_method: 'credit_card',
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'ftid') {
      setDraft({
        request_id: 'RET-2010',
        customer: {
          customer_id: 'C-210',
          email: 'ftid.parcel@example.com',
          account_created: '2025-04-12T00:00:00',
          lifetime_orders: 8,
          lifetime_returns: 2,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [{ sku: 'GPU-5090', name: 'Workstation GPU', category: 'electronics', unit_price: 1599.0 }],
        order_date: '2026-11-18T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'changed_mind',
        opened: true,
        original_packaging: true,
        original_payment_method: 'credit_card',
        refund_method: 'gift_card',
        carrier_weight_discrepancy_pct: 82,
        ftid_scan_anomaly: true,
        empty_box_confirmed: true,
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'chargeback') {
      setDraft({
        request_id: 'RET-2011',
        customer: {
          customer_id: 'C-211',
          email: 'double.dip@example.com',
          account_created: '2024-08-01T00:00:00',
          lifetime_orders: 10,
          lifetime_returns: 2,
          prior_fraud_flags: 0,
          loyalty_tier: 'silver',
          prior_chargebacks: 1,
        },
        items: [{ sku: 'CAM-9', name: 'Cinema Camera Body', category: 'electronics', unit_price: 1299.0 }],
        order_date: '2026-11-15T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'not_as_described',
        opened: true,
        original_packaging: true,
        original_payment_method: 'credit_card',
        refund_method: 'credit_card',
        active_chargeback_dispute: true,
        instant_refund_requested: true,
        carrier_verified_drop: false,
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'wardrobe_ring') {
      setDraft({
        request_id: 'RET-2012',
        customer: {
          customer_id: 'C-212',
          email: 'ring.wardrober@example.com',
          account_created: '2025-02-14T00:00:00',
          lifetime_orders: 12,
          lifetime_returns: 6,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
          linked_accounts_count: 3,
          device_fingerprint: 'fp_9a72c4d1',
          prior_late_returns: 2,
        },
        items: [{ sku: 'GWN-99', name: 'Silk Evening Gown (4 Sizes)', category: 'apparel', unit_price: 495.0 }],
        order_date: '2026-10-26T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'wrong_size',
        opened: true,
        original_packaging: true,
        tags_removed: true,
        wear_detected: true,
        bracketing_variant_count: 4,
        policy_window_days: 30,
        promo_arbitrage_detected: true,
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'stolen_receipt') {
      setDraft({
        request_id: 'RET-2013',
        customer: {
          customer_id: 'C-213',
          email: 'orc.cashout@example.com',
          account_created: '2026-11-19T00:00:00',
          lifetime_orders: 1,
          lifetime_returns: 1,
          prior_fraud_flags: 1,
          loyalty_tier: 'standard',
          distinct_stores_returned_30d: 4,
        },
        items: [{ sku: 'PWR-900', name: 'Cordless Hammer Drill Kit', category: 'home', unit_price: 429.0 }],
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
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'item_swap') {
      setDraft({
        request_id: 'RET-2014',
        customer: {
          customer_id: 'C-214',
          email: 'serial.swap@example.com',
          account_created: '2025-05-10T00:00:00',
          lifetime_orders: 7,
          lifetime_returns: 2,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [{ sku: 'LP-PRO', name: 'Creator Pro 16" Laptop', category: 'electronics', unit_price: 1799.0 }],
        order_date: '2026-11-17T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'counterfeit_swap',
        opened: true,
        original_packaging: false,
        original_payment_method: 'credit_card',
        refund_method: 'credit_card',
        serial_mismatch: true,
        counterfeit_or_wrong_item: true,
        empty_box_confirmed: false,
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'serial_cross_store') {
      setDraft({
        request_id: 'RET-2015',
        customer: {
          customer_id: 'C-215',
          email: 'serial.store@example.com',
          account_created: '2024-04-01T00:00:00',
          lifetime_orders: 16,
          lifetime_returns: 11,
          prior_fraud_flags: 0,
          loyalty_tier: 'silver',
          returns_last_90_days: 9,
          serial_return_streak: 4,
          distinct_stores_returned_30d: 4,
        },
        items: [{ sku: 'APR-310', name: 'Tailored Wool Overcoat', category: 'apparel', unit_price: 440.0 }],
        order_date: '2026-11-12T00:00:00',
        return_date: '2026-11-23T00:00:00',
        reason: 'wrong_size',
        opened: true,
        original_packaging: true,
        original_payment_method: 'credit_card',
        refund_method: 'credit_card',
        purchase_store_id: 'STR-110',
        return_store_id: 'STR-388',
        cross_store_mismatch: true,
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'gift_card_fraud') {
      setDraft({
        request_id: 'RET-2016',
        customer: {
          customer_id: 'C-216',
          email: 'gc.unfunded.drain@example.com',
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
        gift_card_id: 'GC-8841-9920',
        gift_card_loaded: true,
        gift_card_payment_recorded: false,
        gift_card_activated: true,
        gift_card_balance_spent: true,
        gift_card_loaded_amount: 500.0,
        gift_card_spent_amount: 487.5,
        gift_card_load_event: {
          load_id: 'GCL-90412',
          card_number: 'GC-8841-9920',
          transaction_id: 'TXN-774920',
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
          customer_id: 'C-216',
          employee_risk_score: 84,
          store_risk_score: 76,
        },
        employee_override_flag: true,
        manager_override_flag: true,
        register_id: 'REG-04',
        redemption_delay: 4.5,
        employee_risk_score: 84,
        store_risk_score: 76,
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'pos_gc_insider') {
      setDraft({
        request_id: 'RET-2017',
        customer: {
          customer_id: 'C-217',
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
        gift_card_id: 'GC-9910-4402',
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
          load_id: 'GCL-91709',
          card_number: 'GC-9910-4402',
          transaction_id: 'TXN-881209',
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
          customer_id: 'C-217',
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
      });
      setRecentHistoryCount(0);
      return;
    }

    if (preset === 'money_order_fraud') {
      setDraft({
        request_id: 'RET-2018',
        customer: {
          customer_id: 'C-218',
          email: 'mo.fraud.desk@example.com',
          account_created: '2026-11-18T00:00:00',
          lifetime_orders: 2,
          lifetime_returns: 1,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [
          {
            sku: 'MO-WU-99402811',
            name: 'Money Order Instrument (Western Union · $950)',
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
        money_order_serial: 'MO-WU-99402811',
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
          order_event_id: 'MOE-88402',
          serial_number: 'MO-WU-99402811',
          issuer: 'Western Union',
          transaction_id: 'TXN-MO-77410',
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
          customer_id: 'C-218',
        },
      });
      setRecentHistoryCount(0);
      return;
    }

    const indexMap = { ret1001: 0, ret1002: 1, ret1003: 2 } as const;
    const sample = PROMPT_SAMPLE_RETURNS[indexMap[preset]];
    setDraft({
      ...sample,
      customer: { ...sample.customer },
      items: sample.items.map((i) => ({ ...i })),
      history: [],
    });
    setRecentHistoryCount(0);
  };

  const updateItem = (idx: number, patch: Partial<Item>) => {
    setDraft((prev) => ({
      ...prev,
      items: prev.items.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const addItem = () => {
    setDraft((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          sku: `SKU-${prev.items.length + 101}`,
          name: 'New Item',
          category: 'general',
          unit_price: 75.0,
        },
      ],
    }));
  };

  const removeItem = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      items: prev.items.length > 1 ? prev.items.filter((_, i) => i !== idx) : prev.items,
    }));
  };

  const handleSaveToQueue = () => {
    onAddToQueue(effectiveRequest);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2000);
  };

  return (
    <div className="space-y-5">
      {/* Preset Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-neutral-950 border border-neutral-800 rounded-lg px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-neutral-400 mr-1">Load preset:</span>
          {(
            [
              { id: 'clean', label: 'Clean Return (0.0)' },
              { id: 'ret1001', label: 'RET-1001 (10.0)' },
              { id: 'ret1003', label: 'RET-1003 (35.0)' },
              { id: 'stolen_receipt', label: 'Stolen Goods + Receipt Fraud' },
              { id: 'item_swap', label: 'Item Swap (Serial Mismatch)' },
              { id: 'serial_cross_store', label: 'Serial Returner + Cross-Store' },
              { id: 'gift_card_fraud', label: 'Gift Card Unfunded Drain' },
              { id: 'pos_gc_insider', label: 'POS GC Insider / Void / Offline' },
              { id: 'money_order_fraud', label: 'Money Order Fraud / Structuring' },
              { id: 'ftid', label: 'FTID / Empty Box' },
              { id: 'chargeback', label: 'Chargeback Double-Dip' },
            ] as const
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset.id)}
              className="px-2.5 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleSaveToQueue}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {savedNotice ? (
            <>
              <Check size={14} aria-hidden="true" />
              <span>Added to Review Queue</span>
            </>
          ) : (
            <>
              <span>Add to Review Queue</span>
              <ArrowRight size={14} aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      {/* 2-Column Live Evaluator */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Input Form */}
        <section className="lg:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
          {/* Request Metadata */}
          <div className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Request Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Request ID
                </label>
                <input
                  type="text"
                  value={draft.request_id}
                  onChange={(e) => setDraft({ ...draft, request_id: e.target.value })}
                  className="w-full h-9 px-3 text-sm font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Order Date
                </label>
                <input
                  type="date"
                  value={toDateInputValue(draft.order_date)}
                  onChange={(e) =>
                    setDraft({ ...draft, order_date: `${e.target.value}T00:00:00` })
                  }
                  className="w-full h-9 px-3 text-sm font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Return Date
                </label>
                <input
                  type="date"
                  value={toDateInputValue(draft.return_date)}
                  onChange={(e) =>
                    setDraft({ ...draft, return_date: `${e.target.value}T00:00:00` })
                  }
                  className="w-full h-9 px-3 text-sm font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Return Reason
                </label>
                <select
                  value={draft.reason}
                  onChange={(e) => setDraft({ ...draft, reason: e.target.value })}
                  className="w-full h-9 px-3 text-sm bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                >
                  {REASON_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-6 h-9">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.opened}
                    onChange={(e) => setDraft({ ...draft, opened: e.target.checked })}
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Item opened</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.original_packaging}
                    onChange={(e) =>
                      setDraft({ ...draft, original_packaging: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Original packaging</span>
                </label>
              </div>
            </div>
          </div>

          {/* Customer Profile */}
          <div className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Customer History</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Customer ID
                </label>
                <input
                  type="text"
                  value={draft.customer.customer_id}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: { ...draft.customer, customer_id: e.target.value },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Email
                </label>
                <input
                  type="email"
                  value={draft.customer.email}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: { ...draft.customer, email: e.target.value },
                    })
                  }
                  className="w-full h-9 px-3 text-sm bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Account Created
                </label>
                <input
                  type="date"
                  value={toDateInputValue(draft.customer.account_created)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        account_created: `${e.target.value}T00:00:00`,
                      },
                    })
                  }
                  className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Lifetime Orders
                </label>
                <input
                  type="number"
                  min={0}
                  value={draft.customer.lifetime_orders}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        lifetime_orders: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Lifetime Returns
                </label>
                <input
                  type="number"
                  min={0}
                  value={draft.customer.lifetime_returns}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        lifetime_returns: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Prior Fraud Flags
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.customer.prior_fraud_flags}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        prior_fraud_flags: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            {/* 7-Day Velocity Slider */}
            <div className="pt-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="velocity-range" className="font-medium text-neutral-300">
                  Prior Returns in Last 7 Days (Velocity Window)
                </label>
                <span className="font-mono font-semibold text-white tabular-nums">
                  {recentHistoryCount} prior ({recentHistoryCount + 1} total in 7d)
                </span>
              </div>
              <input
                id="velocity-range"
                type="range"
                min={0}
                max={6}
                step={1}
                value={recentHistoryCount}
                onChange={(e) => setRecentHistoryCount(Number(e.target.value))}
                className="mt-2 w-full accent-white cursor-pointer"
              />
            </div>
          </div>

          {/* Return Abuse Detection Controls */}
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Return Abuse Telemetry</h2>
              <span className="font-mono text-xs text-amber-400 tabular-nums">
                +{decision.domain_scores.return_abuse} pts
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.tags_removed)}
                  onChange={(e) => setDraft({ ...draft, tags_removed: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Retail tags removed</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.wear_detected)}
                  onChange={(e) => setDraft({ ...draft, wear_detected: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Wear / usage detected</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.cross_store_mismatch)}
                  onChange={(e) =>
                    setDraft({ ...draft, cross_store_mismatch: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Cross-store mismatch</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Bracketing Variants
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.bracketing_variant_count ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      bracketing_variant_count: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Linked Accounts (Ring)
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.customer.linked_accounts_count ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        linked_accounts_count: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Prior Late Returns
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.customer.prior_late_returns ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        prior_late_returns: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Returns in 90 Days (Serial)
                </label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={draft.customer.returns_last_90_days ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        returns_last_90_days: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Consecutive Return Streak
                </label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  value={draft.customer.serial_return_streak ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        serial_return_streak: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Distinct Stores (30d)
                </label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  value={draft.customer.distinct_stores_returned_30d ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customer: {
                        ...draft.customer,
                        distinct_stores_returned_30d: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Purchase Store ID
                </label>
                <input
                  type="text"
                  placeholder="e.g. STR-104"
                  value={draft.purchase_store_id ?? ''}
                  onChange={(e) =>
                    setDraft({ ...draft, purchase_store_id: e.target.value || undefined })
                  }
                  className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Return Store ID
                </label>
                <input
                  type="text"
                  placeholder="e.g. STR-512"
                  value={draft.return_store_id ?? ''}
                  onChange={(e) =>
                    setDraft({ ...draft, return_store_id: e.target.value || undefined })
                  }
                  className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Refund Fraud Controls */}
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Refund Fraud Telemetry</h2>
              <span className="font-mono text-xs text-red-400 tabular-nums">
                +{decision.domain_scores.refund_fraud} pts
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Original Payment Rail
                </label>
                <select
                  value={draft.original_payment_method ?? ''}
                  onChange={(e) =>
                    setDraft({ ...draft, original_payment_method: e.target.value || undefined })
                  }
                  className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                >
                  {PAYMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Requested Refund Rail
                </label>
                <select
                  value={draft.refund_method ?? ''}
                  onChange={(e) =>
                    setDraft({ ...draft, refund_method: e.target.value || undefined })
                  }
                  className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                >
                  {PAYMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Carrier Weight Loss (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={draft.carrier_weight_discrepancy_pct ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      carrier_weight_discrepancy_pct: Math.max(
                        0,
                        Math.min(100, Number(e.target.value) || 0)
                      ),
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Receipt Duplicate Uses
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.receipt_duplicate_count ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      receipt_duplicate_count: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.orc_theft_alert)}
                  onChange={(e) => setDraft({ ...draft, orc_theft_alert: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>ORC / Stolen goods alert</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.unmatched_purchase_record)}
                  onChange={(e) =>
                    setDraft({ ...draft, unmatched_purchase_record: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Unmatched purchase record</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.no_receipt_return)}
                  onChange={(e) => setDraft({ ...draft, no_receipt_return: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>No-receipt return</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.receipt_tampered)}
                  onChange={(e) => setDraft({ ...draft, receipt_tampered: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Tampered / forged receipt</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.serial_mismatch)}
                  onChange={(e) => setDraft({ ...draft, serial_mismatch: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Serial / IMEI mismatch</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.counterfeit_or_wrong_item)}
                  onChange={(e) =>
                    setDraft({ ...draft, counterfeit_or_wrong_item: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Counterfeit / wrong item swap</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.empty_box_confirmed)}
                  onChange={(e) => setDraft({ ...draft, empty_box_confirmed: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Empty box confirmed</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.ftid_scan_anomaly)}
                  onChange={(e) => setDraft({ ...draft, ftid_scan_anomaly: e.target.checked })}
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>FTID scan tampering</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.active_chargeback_dispute)}
                  onChange={(e) =>
                    setDraft({ ...draft, active_chargeback_dispute: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Active chargeback dispute</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.instant_refund_requested)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      instant_refund_requested: e.target.checked,
                      carrier_verified_drop: e.target.checked ? false : undefined,
                    })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Unverified instant refund</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.promo_arbitrage_detected)}
                  onChange={(e) =>
                    setDraft({ ...draft, promo_arbitrage_detected: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Promo / bundle arbitrage</span>
              </label>
            </div>

            {/* Gift Card Fraud Flow & GiftcardLoad Event Telemetry */}
            <div className="pt-4 border-t border-neutral-800/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-white">
                  GiftcardLoad Event &amp; Fraud Indicators (Load → No Payment → Activated → Spent)
                </h3>
                {decision.gift_card_fraud_alert && (
                  <span className="font-mono text-[11px] font-semibold text-red-400">
                    {decision.gift_card_fraud_alert.alert_code} ACTIVE
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    load_id
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. GCL-90412"
                    value={draft.gift_card_load_event?.load_id ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft({
                        ...draft,
                        gift_card_load_event: {
                          load_id: val,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    card_number
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. GC-8841-9920"
                    value={draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft({
                        ...draft,
                        gift_card_id: val || undefined,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: val,
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    transaction_id
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. TXN-774920"
                    value={draft.gift_card_load_event?.transaction_id ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft({
                        ...draft,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: val,
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    employee_id
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. EMP-412"
                    value={draft.gift_card_load_event?.employee_id ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft({
                        ...draft,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: val,
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    store_id
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. STR-DAL-04"
                    value={draft.gift_card_load_event?.store_id ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft({
                        ...draft,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: val,
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    activation_status
                  </label>
                  <select
                    value={draft.gift_card_load_event?.activation_status ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const isAct = val === 'activated' || val === 'spent';
                      const isSp = val === 'spent';
                      setDraft({
                        ...draft,
                        gift_card_activated: isAct,
                        gift_card_balance_spent: isSp,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: val || 'inactive',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  >
                    <option value="">Not set</option>
                    <option value="pending">pending</option>
                    <option value="inactive">inactive</option>
                    <option value="activated">activated</option>
                    <option value="spent">spent</option>
                    <option value="frozen">frozen</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    load_amount ($)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0}
                    onChange={(e) => {
                      const amt = Math.max(0, Number(e.target.value) || 0);
                      const tender = draft.gift_card_load_event?.tender_amount ?? 0;
                      setDraft({
                        ...draft,
                        gift_card_loaded: amt > 0,
                        gift_card_loaded_amount: amt,
                        gift_card_payment_recorded: amt > 0 ? tender >= amt : undefined,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: amt,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: tender,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    tender_amount ($)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={draft.gift_card_load_event?.tender_amount ?? 0}
                    onChange={(e) => {
                      const tender = Math.max(0, Number(e.target.value) || 0);
                      const amt = draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0;
                      setDraft({
                        ...draft,
                        gift_card_payment_recorded: amt > 0 ? tender >= amt : true,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: amt,
                          load_timestamp: draft.gift_card_load_event?.load_timestamp ?? draft.order_date,
                          tender_amount: tender,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Spent Amount ($)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={draft.gift_card_spent_amount ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        gift_card_spent_amount: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    load_timestamp
                  </label>
                  <input
                    type="text"
                    placeholder="2026-11-22T18:14:22Z"
                    value={draft.gift_card_load_event?.load_timestamp ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft({
                        ...draft,
                        gift_card_load_event: {
                          load_id: draft.gift_card_load_event?.load_id ?? `GCL-${draft.request_id}`,
                          card_number: draft.gift_card_load_event?.card_number ?? draft.gift_card_id ?? '',
                          transaction_id: draft.gift_card_load_event?.transaction_id ?? '',
                          employee_id: draft.gift_card_load_event?.employee_id ?? '',
                          store_id: draft.gift_card_load_event?.store_id ?? draft.purchase_store_id ?? '',
                          load_amount: draft.gift_card_load_event?.load_amount ?? draft.gift_card_loaded_amount ?? 0,
                          load_timestamp: val,
                          tender_amount: draft.gift_card_load_event?.tender_amount ?? 0,
                          activation_status: draft.gift_card_load_event?.activation_status ?? 'pending',
                          risk_score: decision.risk_score,
                        },
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.gift_card_loaded)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        gift_card_loaded: e.target.checked,
                        gift_card_payment_recorded: e.target.checked
                          ? draft.gift_card_payment_recorded ?? false
                          : undefined,
                      })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>1. Card loaded</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.gift_card_payment_recorded === false}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        gift_card_payment_recorded: e.target.checked ? false : true,
                      })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>2. No payment recorded</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.gift_card_activated)}
                    onChange={(e) =>
                      setDraft({ ...draft, gift_card_activated: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>3. Card activated</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.gift_card_balance_spent)}
                    onChange={(e) =>
                      setDraft({ ...draft, gift_card_balance_spent: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>4. Balance spent</span>
                </label>
              </div>
            </div>

            {/* Machine Learning Features (12-Feature Vector) */}
            <div className="pt-4 border-t border-neutral-800/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-white">
                  Rule-based risk estimate (12 factors)
                </h3>
                <span className="font-mono text-[11px] tabular-nums text-neutral-300">
                  Estimate:{' '}
                  <span
                    className={
                      decision.ml_assessment.ml_risk_score >= 65
                        ? 'text-red-400 font-semibold'
                        : decision.ml_assessment.ml_risk_score >= 35
                          ? 'text-amber-400 font-semibold'
                          : 'text-emerald-400 font-semibold'
                    }
                  >
                    {decision.ml_assessment.ml_risk_score.toFixed(1)}
                  </span>
                  {' '}· payment_gap {formatCurrency(decision.ml_features.payment_gap)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    register_id
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. REG-04"
                    value={draft.register_id ?? draft.gift_card_load_event?.register_id ?? ''}
                    onChange={(e) =>
                      setDraft({ ...draft, register_id: e.target.value || undefined })
                    }
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    redemption_delay (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={draft.redemption_delay ?? decision.ml_features.redemption_delay}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        redemption_delay: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    employee_risk_score (0–100)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={draft.employee_risk_score ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        employee_risk_score: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                      })
                    }
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    store_risk_score (0–100)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={draft.store_risk_score ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        store_risk_score: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                      })
                    }
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.employee_override_flag)}
                    onChange={(e) =>
                      setDraft({ ...draft, employee_override_flag: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>employee_override_flag</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.manager_override_flag)}
                    onChange={(e) =>
                      setDraft({ ...draft, manager_override_flag: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>manager_override_flag</span>
                </label>
              </div>
            </div>

            {/* POS & Gift Card Operational / Insider Fraud Indicators */}
            <div className="pt-3 border-t border-neutral-800/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-neutral-200">
                  POS & Gift Card Operational Fraud Indicators
                </h3>
                <span className="text-[11px] font-mono text-neutral-400">
                  Void · Offline · Rapid Redeem · Structuring · Collusion
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Manager Overrides (24h)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={draft.manager_override_count_24h ?? 0}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setDraft({
                        ...draft,
                        manager_override_count_24h: val,
                        excessive_manager_overrides: val >= 3,
                      });
                    }}
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Mins Before Shift End
                  </label>
                  <input
                    type="number"
                    min={0}
                    placeholder="e.g. 6"
                    value={draft.minutes_before_shift_end ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const val = raw === '' ? undefined : Math.max(0, Number(raw) || 0);
                      setDraft({
                        ...draft,
                        minutes_before_shift_end: val,
                        loaded_near_shift_end: val !== undefined ? val <= 15 : false,
                      });
                    }}
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Below-Threshold Cards
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={draft.cards_loaded_below_threshold_count ?? 0}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setDraft({
                        ...draft,
                        cards_loaded_below_threshold_count: val,
                        threshold_structuring_detected: val >= 3,
                      });
                    }}
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Source Sale Status
                  </label>
                  <select
                    value={draft.source_sale_status ?? 'completed'}
                    onChange={(e) => {
                      const st = e.target.value as
                        | 'completed'
                        | 'suspended'
                        | 'canceled'
                        | 'voided';
                      setDraft({
                        ...draft,
                        source_sale_status: st,
                        created_from_suspended_or_canceled_sale:
                          st === 'suspended' || st === 'canceled',
                        gift_card_activated_then_voided:
                          st === 'voided' ? true : draft.gift_card_activated_then_voided,
                      });
                    }}
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  >
                    <option value="completed">completed</option>
                    <option value="suspended">suspended</option>
                    <option value="canceled">canceled</option>
                    <option value="voided">voided</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.gift_card_activated_then_voided)}
                    onChange={(e) =>
                      setDraft({ ...draft, gift_card_activated_then_voided: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Activated then transaction voided</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.pos_offline_mode)}
                    onChange={(e) =>
                      setDraft({ ...draft, pos_offline_mode: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>POS offline mode load</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.rapid_load_redeem)}
                    onChange={(e) =>
                      setDraft({ ...draft, rapid_load_redeem: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Load-and-redeem within minutes</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.same_employee_full_lifecycle)}
                    onChange={(e) =>
                      setDraft({ ...draft, same_employee_full_lifecycle: e.target.checked })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Same employee load/activate/redeem</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.created_from_suspended_or_canceled_sale)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        created_from_suspended_or_canceled_sale: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Suspended / canceled sale balance</span>
                </label>
              </div>
            </div>
          </div>

          {/* Money Order Fraud Capture Telemetry */}
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Money Order Fraud Capture
                </h2>
                <p className="text-xs text-neutral-400 mt-0.5">
                  Capture serial verification, issuer, face vs. tender gap, duplicate presentments, void status, and 24h AML structuring.
                </p>
              </div>
              {decision.money_order_fraud_alert && (
                <span className="font-mono text-xs font-semibold text-red-400 whitespace-nowrap">
                  {decision.money_order_fraud_alert.alert_code}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Money Order Serial #
                </label>
                <input
                  type="text"
                  placeholder="MO-WU-99402811"
                  value={draft.money_order_serial ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      money_order_serial: e.target.value || undefined,
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Issuer
                </label>
                <input
                  type="text"
                  placeholder="Western Union / USPS / MoneyGram"
                  value={draft.money_order_issuer ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      money_order_issuer: e.target.value || undefined,
                    })
                  }
                  className="w-full h-9 px-3 text-sm bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Presentment Count
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.money_order_presentment_count ?? 0}
                  onChange={(e) => {
                    const cnt = Math.max(0, Number(e.target.value) || 0);
                    setDraft({
                      ...draft,
                      money_order_presentment_count: cnt,
                      money_order_duplicate_serial: cnt >= 2 ? true : draft.money_order_duplicate_serial,
                    });
                  }}
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Face Amount ($)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={draft.money_order_amount ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      money_order_amount: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Tender Recorded ($)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={draft.money_order_tender_amount ?? 0}
                  onChange={(e) => {
                    const tender = Math.max(0, Number(e.target.value) || 0);
                    const face = draft.money_order_amount ?? 0;
                    setDraft({
                      ...draft,
                      money_order_tender_amount: tender,
                      money_order_payment_recorded: face > 0 ? tender >= face : true,
                    });
                  }}
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  24h Instruments (#)
                </label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={draft.money_order_structuring_count_24h ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      money_order_structuring_count_24h: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  24h Cumulative ($)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={draft.money_order_cumulative_24h ?? 0}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      money_order_cumulative_24h: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.money_order_counterfeit_or_altered)}
                  onChange={(e) =>
                    setDraft({ ...draft, money_order_counterfeit_or_altered: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Counterfeit / altered instrument</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.money_order_duplicate_serial)}
                  onChange={(e) =>
                    setDraft({ ...draft, money_order_duplicate_serial: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Duplicate serial (double-cashing)</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.money_order_voided_after_issuance)}
                  onChange={(e) =>
                    setDraft({ ...draft, money_order_voided_after_issuance: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Voided / stopped after issuance</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.money_order_cash_refund_demanded)}
                  onChange={(e) =>
                    setDraft({ ...draft, money_order_cash_refund_demanded: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Cash refund demanded</span>
              </label>
            </div>
          </div>

          {/* Line Items */}
          <div className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Returned Items · {formatCurrency(decision.total_value)}
              </h2>
              <button
                type="button"
                onClick={addItem}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                <Plus size={13} aria-hidden="true" />
                <span>Add Item</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {draft.items.map((item, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 gap-2 items-center"
                >
                  <input
                    type="text"
                    value={item.sku}
                    onChange={(e) => updateItem(idx, { sku: e.target.value })}
                    placeholder="SKU"
                    aria-label="Item SKU"
                    className="col-span-3 sm:col-span-2 h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={item.name}
                    onChange={(e) => updateItem(idx, { name: e.target.value })}
                    placeholder="Item name"
                    aria-label="Item name"
                    className="col-span-9 sm:col-span-4 h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                  <select
                    value={item.category}
                    onChange={(e) => updateItem(idx, { category: e.target.value })}
                    aria-label="Item category"
                    className="col-span-5 sm:col-span-3 h-9 px-2 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none capitalize"
                  >
                    {CATEGORY_OPTIONS.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={item.unit_price}
                    onChange={(e) =>
                      updateItem(idx, {
                        unit_price: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    aria-label="Unit price"
                    className="col-span-5 sm:col-span-2 h-9 px-2.5 text-xs font-mono tabular-nums text-right bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    disabled={draft.items.length === 1}
                    aria-label="Remove item"
                    className="col-span-2 sm:col-span-1 h-9 inline-flex items-center justify-center text-neutral-500 hover:text-red-400 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Right: Real-Time Rule Trace */}
        <aside className="lg:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 flex flex-col">
          <div className="p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-neutral-400">Live Agent Decision</p>
                <div className="mt-1.5">
                  <DecisionLabel action={decision.action} size="lg" />
                </div>
              </div>
              <div className="text-right">
                <p className="text-xs font-medium text-neutral-400">Risk Score</p>
                <div className="mt-0.5 font-mono text-3xl font-semibold text-white tabular-nums leading-none">
                  {decision.risk_score.toFixed(1)}
                </div>
              </div>
            </div>

            <div className="mt-4">
              <RiskRuler
                score={decision.risk_score}
                manualReviewThreshold={config.manualReviewThreshold}
                denyThreshold={config.denyThreshold}
              />
            </div>

            <div className="mt-3 flex items-center justify-between text-xs text-neutral-400 font-mono tabular-nums">
              <span>Raw: {decision.raw_score} pts</span>
              <span>
                Core {decision.domain_scores.core} · Abuse {decision.domain_scores.return_abuse} · Refund {decision.domain_scores.refund_fraud}
              </span>
            </div>

            <div className="mt-3 pt-3 border-t border-neutral-800/80 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-neutral-400">Suspicious Flag</span>
                <span
                  className={`font-semibold ${
                    decision.flagged
                      ? decision.flag_severity === 'critical' ||
                        decision.flag_severity === 'high_risk'
                        ? 'text-red-400'
                        : 'text-amber-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {decision.flagged
                    ? `Flagged · ${formatFlagSeverityLabel(decision.flag_severity)}`
                    : 'Not Flagged'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-neutral-400">Reason Code</span>
                <span className="font-mono font-semibold text-white">
                  {decision.reason_code.code}{' '}
                  <span className="font-sans font-normal text-neutral-300">
                    · {decision.reason_code.label}
                  </span>
                </span>
              </div>
              {decision.escalation_code && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-neutral-400">Escalation Code</span>
                  <span className="font-mono font-semibold text-amber-400">
                    {decision.escalation_code.code}{' '}
                    <span className="font-sans font-normal text-neutral-300">
                      · {decision.escalation_code.label}
                    </span>
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-neutral-400">Refund Payout Gate</span>
                <span
                  className={`font-semibold ${
                    decision.recommended_refund_gate === 'block_and_escalate'
                      ? 'text-red-400'
                      : decision.recommended_refund_gate === 'hold_until_warehouse_qc'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                  }`}
                >
                  {formatRefundGateLabel(decision.recommended_refund_gate)}
                </span>
              </div>
              {decision.automated_abuse_enforcement?.triggered && (
                <div className="pt-2 border-t border-neutral-800/60">
                  <div className="text-emerald-400 font-medium">
                    Auto-Enforced Return Abuse · Zero Manual Review
                  </div>
                  <p className="mt-0.5 text-neutral-400">
                    {decision.automated_abuse_enforcement.summary}
                  </p>
                </div>
              )}
              {decision.automated_mitigations && decision.automated_mitigations.length > 0 && (
                <div className="pt-2 border-t border-neutral-800/60 space-y-1.5">
                  <div className="text-amber-400 font-medium">
                    Automated Mitigations ({decision.automated_mitigations.length}) · Autonomous
                  </div>
                  {decision.automated_mitigations.map((mit) => (
                    <div key={mit.rule_id} className="text-xs">
                      <div className="text-white font-medium">
                        {mit.action_label}
                        {mit.bypassed_manual_review && (
                          <span className="text-emerald-400 font-normal"> · Bypassed manual review</span>
                        )}
                      </div>
                      <p className="text-neutral-400">{mit.execution_detail}</p>
                    </div>
                  ))}
                </div>
              )}
              {decision.abuse_alert_routes && decision.abuse_alert_routes.length > 0 && (
                <div className="pt-2 border-t border-neutral-800/60 space-y-1.5">
                  <div className="text-neutral-200 font-medium">
                    Abuse Alerts Routed ({decision.abuse_alert_routes.length} Team
                    {decision.abuse_alert_routes.length === 1 ? '' : 's'})
                  </div>
                  {decision.abuse_alert_routes.map((route) => (
                    <div key={route.team} className="text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`font-semibold ${
                            route.team === 'fraud_operations'
                              ? 'text-red-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {route.team_label}
                        </span>
                        <span className="text-neutral-600" aria-hidden="true">·</span>
                        <span className="text-neutral-300">{route.channel}</span>
                      </div>
                      <p className="text-neutral-400">{route.playbook_guidance}</p>
                    </div>
                  ))}
                </div>
              )}
              {decision.gift_card_fraud_alert && (
                <div className="mt-2 p-3 rounded-md border border-red-500/40 bg-red-950/20 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-red-400">
                      {decision.gift_card_fraud_alert.alert_code} · Gift Card Fraud Alert
                    </span>
                    <span className="font-mono text-[11px] uppercase font-semibold text-red-400">
                      {decision.gift_card_fraud_alert.severity}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-neutral-100">
                    {decision.gift_card_fraud_alert.flow_stages.join(' → ')}
                  </div>
                  {decision.gift_card_load_event && (
                    <div className="pt-1.5 border-t border-red-500/20 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-neutral-200">
                      <div>load_id: {decision.gift_card_load_event.load_id}</div>
                      <div>card: {decision.gift_card_load_event.card_number}</div>
                      <div>txn: {decision.gift_card_load_event.transaction_id}</div>
                      <div>emp: {decision.gift_card_load_event.employee_id}</div>
                      <div>store: {decision.gift_card_load_event.store_id}</div>
                      <div>status: {decision.gift_card_load_event.activation_status}</div>
                      <div>load: {formatCurrency(decision.gift_card_load_event.load_amount)}</div>
                      <div className="text-red-400">
                        tender: {formatCurrency(decision.gift_card_load_event.tender_amount)}
                      </div>
                      <div className="col-span-2 text-white">
                        risk_score: {decision.gift_card_load_event.risk_score.toFixed(1)}
                      </div>
                    </div>
                  )}
                  <p className="text-neutral-300 leading-relaxed">
                    {decision.gift_card_fraud_alert.recommended_action}
                  </p>
                </div>
              )}

              {decision.money_order_fraud_alert && (
                <div className="mt-2 p-3 rounded-md border border-red-500/40 bg-red-950/20 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-red-400">
                      {decision.money_order_fraud_alert.alert_code} · Money Order Fraud Alert
                    </span>
                    <span className="font-mono text-[11px] uppercase font-semibold text-red-400">
                      {decision.money_order_fraud_alert.severity}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-neutral-100">
                    {decision.money_order_fraud_alert.flow_stages.join(' → ')}
                  </div>
                  {decision.money_order_event && (
                    <div className="pt-1.5 border-t border-red-500/20 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-neutral-200">
                      <div>serial: {decision.money_order_event.serial_number}</div>
                      <div>issuer: {decision.money_order_event.issuer}</div>
                      <div>status: {decision.money_order_event.status}</div>
                      <div>presentments: {decision.money_order_event.presentment_count ?? 1}x</div>
                      <div>face: {formatCurrency(decision.money_order_event.face_amount)}</div>
                      <div
                        className={
                          decision.money_order_event.tender_amount <
                          decision.money_order_event.face_amount
                            ? 'text-red-400 font-semibold'
                            : 'text-emerald-400'
                        }
                      >
                        tender: {formatCurrency(decision.money_order_event.tender_amount)}
                      </div>
                      {(decision.money_order_event.structuring_count_24h ?? 0) > 0 && (
                        <div className="col-span-2 text-amber-400">
                          24h structuring: {decision.money_order_event.structuring_count_24h}x ·{' '}
                          {formatCurrency(decision.money_order_event.cumulative_amount_24h ?? 0)}
                        </div>
                      )}
                    </div>
                  )}
                  <p className="text-neutral-300 leading-relaxed">
                    {decision.money_order_fraud_alert.recommended_action}
                  </p>
                </div>
              )}

              {/* Live ML Features & Score Readout */}
              <div className="mt-2 p-3 rounded-md border border-neutral-800 bg-black space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    Rule-based estimate ({decision.ml_assessment.model_version}). Separate from the decision score
                  </span>
                  <span
                    className={`font-mono text-[11px] font-semibold tabular-nums ${
                      decision.ml_assessment.ml_risk_score >= 65
                        ? 'text-red-400'
                        : decision.ml_assessment.ml_risk_score >= 35
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                    }`}
                  >
                    {decision.ml_assessment.ml_risk_score.toFixed(1)}/100 ({decision.ml_assessment.risk_band})
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-neutral-300">
                  <div>load_amount: {formatCurrency(decision.ml_features.load_amount)}</div>
                  <div>tender_amount: {formatCurrency(decision.ml_features.tender_amount)}</div>
                  <div className={decision.ml_features.payment_gap > 0 ? 'text-red-400' : ''}>
                    payment_gap: {formatCurrency(decision.ml_features.payment_gap)}
                  </div>
                  <div>activation_flag: {String(decision.ml_features.activation_flag)}</div>
                  <div>emp_override: {String(decision.ml_features.employee_override_flag)}</div>
                  <div>mgr_override: {String(decision.ml_features.manager_override_flag)}</div>
                  <div>register_id: {decision.ml_features.register_id}</div>
                  <div>store_id: {decision.ml_features.store_id}</div>
                  <div>redemption_delay: {decision.ml_features.redemption_delay}m</div>
                  <div>customer_id: {decision.ml_features.customer_id}</div>
                  <div>emp_risk: {decision.ml_features.employee_risk_score}</div>
                  <div>store_risk: {decision.ml_features.store_risk_score}</div>
                </div>
              </div>
            </div>
          </div>

          {/* All 24 Rules Trace with Domain Filter */}
          <div className="p-5 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-xs font-semibold text-white">
                Rule Trace ({filteredEvaluations.length})
              </h3>
              <div className="flex items-center gap-1 p-0.5 bg-neutral-900 border border-neutral-800 rounded-md">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'core', label: 'Core' },
                    { id: 'return_abuse', label: 'Abuse' },
                    { id: 'refund_fraud', label: 'Refund' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTraceFilter(item.id)}
                    className={`px-2 py-0.5 text-[11px] font-medium rounded-xs cursor-pointer ${
                      traceFilter === item.id
                        ? 'bg-white text-black'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-neutral-800/70 max-h-[420px] overflow-y-auto pr-1">
              {filteredEvaluations.map((ev) => (
                <div
                  key={ev.name}
                  className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span
                        className={`font-mono ${
                          ev.triggered
                            ? 'font-semibold text-white'
                            : 'font-normal text-neutral-500'
                        }`}
                      >
                        {ev.name}
                      </span>
                      <span className="text-neutral-700" aria-hidden="true">·</span>
                      <span className="text-[11px] text-neutral-500">
                        {formatDomainLabel(ev.domain)}
                      </span>
                    </div>
                    <p
                      className={`mt-0.5 text-xs ${
                        ev.triggered ? 'text-neutral-300' : 'text-neutral-600'
                      }`}
                    >
                      {ev.detail}
                    </p>
                  </div>
                  <span
                    className={`font-mono text-xs tabular-nums whitespace-nowrap shrink-0 ${
                      ev.triggered
                        ? 'font-semibold text-white'
                        : 'text-neutral-700'
                    }`}
                  >
                    {ev.triggered ? `+${ev.points}` : '0'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* CLI Preview */}
          <div className="p-5">
            <p className="text-xs font-medium text-neutral-400">Formatted CLI Output</p>
            <pre className="mt-1.5 px-3 py-2.5 bg-black border border-neutral-800 text-neutral-100 rounded-md font-mono text-xs overflow-x-auto tabular-nums">
              {formatCliLine(decision)}
            </pre>
          </div>
        </aside>
      </div>
    </div>
  );
}
