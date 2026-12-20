import { analyzePromptInjection } from './promptSecurity.ts';

export type DecisionAction = 'approve' | 'manual_review' | 'deny';

export type ReasonCodeCategory = 'approve' | 'review' | 'deny' | 'escalate';

export interface ReasonCode {
  code: string;
  category: ReasonCodeCategory;
  label: string;
  description: string;
}

export type SignalDomain = 'core' | 'return_abuse' | 'refund_fraud';

export type RefundReleaseGate =
  | 'release_instant'
  | 'hold_until_warehouse_qc'
  | 'block_and_escalate';

export type LoyaltyTier = 'standard' | 'silver' | 'gold' | 'platinum';

export type ReturnRegion =
  | 'Northeast'
  | 'South'
  | 'Midwest'
  | 'West'
  | 'Europe'
  | 'APAC';

export type ReturnPriority = 'low' | 'medium' | 'high';

export const RETURN_PRIORITY_RANK: Record<ReturnPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export function resolveReturnPriority(
  request: ReturnRequest,
  decision?: Pick<Decision, 'action' | 'risk_score' | 'flagged' | 'flag_severity'>
): ReturnPriority {
  if (
    request.priority === 'high' ||
    request.priority === 'medium' ||
    request.priority === 'low'
  ) {
    return request.priority;
  }
  if (decision) {
    if (
      decision.action === 'deny' ||
      decision.risk_score >= 65 ||
      decision.flag_severity === 'critical'
    ) {
      return 'high';
    }
    if (
      decision.action === 'manual_review' ||
      decision.risk_score >= 35 ||
      decision.flagged
    ) {
      return 'medium';
    }
    return 'low';
  }
  return 'medium';
}

export type ReturnNoteCategory =
  | 'general'
  | 'override_approve'
  | 'override_deny'
  | 'escalation';

export interface ReturnRequestNote {
  noteId: string;
  requestId: string;
  authorUid: string;
  authorUserId: string;
  authorName: string;
  authorRole: string;
  category: ReturnNoteCategory;
  content: string;
  createdAt: string;
  /** Set when the author changed the note after posting it. */
  editedAt?: string;
}

export const NOTE_CONTENT_MIN_LEN = 2;
export const NOTE_CONTENT_MAX_LEN = 600;
export const NOTE_REQUEST_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

export function isValidNoteCategory(value: unknown): value is ReturnNoteCategory {
  return (
    value === 'general' ||
    value === 'override_approve' ||
    value === 'override_deny' ||
    value === 'escalation'
  );
}

export function validateReturnNoteInput(input: {
  requestId: unknown;
  content: unknown;
  category?: unknown;
}):
  | { ok: true; requestId: string; content: string; category: ReturnNoteCategory }
  | { ok: false; error: string } {
  const cleanReqId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
  if (
    cleanReqId.length < 1 ||
    cleanReqId.length > 128 ||
    !NOTE_REQUEST_ID_REGEX.test(cleanReqId)
  ) {
    return {
      ok: false,
      error: 'Valid return request ID is required.',
    };
  }

  const rawContent = typeof input.content === 'string' ? input.content : '';
  const injectionAudit = analyzePromptInjection(rawContent);
  if (injectionAudit.blocked) {
    return {
      ok: false,
      error:
        'Note rejected by security policy: contains prompt-injection, control-delimiter, or hidden Unicode smuggling patterns.',
    };
  }
  const cleanContent = injectionAudit.cleanedText;
  if (
    cleanContent.length < NOTE_CONTENT_MIN_LEN ||
    cleanContent.length > NOTE_CONTENT_MAX_LEN
  ) {
    return {
      ok: false,
      error: `Note must be between ${NOTE_CONTENT_MIN_LEN} and ${NOTE_CONTENT_MAX_LEN} characters.`,
    };
  }

  if (
    input.category !== undefined &&
    input.category !== null &&
    !isValidNoteCategory(input.category)
  ) {
    return {
      ok: false,
      error: 'Invalid note category.',
    };
  }

  const category: ReturnNoteCategory = isValidNoteCategory(input.category)
    ? input.category
    : 'general';

  return {
    ok: true,
    requestId: cleanReqId,
    content: cleanContent,
    category,
  };
}

export type ItemCategory = 'electronics' | 'apparel' | 'jewelry' | 'general' | 'home' | 'footwear';

export type PaymentMethod =
  | 'credit_card'
  | 'debit_card'
  | 'paypal'
  | 'apple_pay'
  | 'gift_card'
  | 'money_order'
  | 'store_credit'
  | 'different_card'
  | 'bank_transfer';

export type ReturnReason =
  | 'changed_mind'
  | 'not_as_described'
  | 'defective'
  | 'damaged'
  | 'wrong_size'
  | 'wardrobing'
  | 'empty_box'
  | 'counterfeit_swap'
  | 'stolen_merchandise'
  | 'forged_receipt'
  | 'gift_card_fraud'
  | 'money_order_fraud';

/** Every reason a return may give. Anything else is refused with a clear error (API-15). */
export const RETURN_REASONS: readonly ReturnReason[] = [
  'changed_mind', 'not_as_described', 'defective', 'damaged', 'wrong_size', 'wardrobing', 'empty_box',
  'counterfeit_swap', 'stolen_merchandise', 'forged_receipt', 'gift_card_fraud', 'money_order_fraud',
];

/** Lower-case, trim and turn spaces/hyphens into underscores: "Wrong Size" -> "wrong_size". */
export function normalizeReasonWord(word: unknown): string {
  return String(word ?? '').toLowerCase().trim().replace(/[\s-]+/g, '_');
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** The standard reason closest to a mistyped word, or null if nothing is close. */
export function suggestReason(word: unknown): ReturnReason | null {
  const w = normalizeReasonWord(word);
  if (!w) return null;
  let best: ReturnReason | null = null;
  let bestD = 3;
  for (const r of RETURN_REASONS) {
    const d = editDistance(w, r);
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}

/** Checks a shop's own reason words. Returns the cleaned map and any problems. */
export function sanitizeReasonAliases(raw: unknown): { value: Record<string, string>; errors: string[] } {
  const value: Record<string, string> = {};
  const errors: string[] = [];
  if (raw === undefined || raw === null) return { value, errors };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { value, errors: ['Reason words must be a list of "word = standard reason".'] };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 100) errors.push('At most 100 reason words are allowed.');
  for (const [k, v] of entries.slice(0, 100)) {
    const key = normalizeReasonWord(k);
    if (!key || key.length > 60) {
      errors.push(`Reason word "${String(k).slice(0, 30)}" must be 1 to 60 characters.`);
    } else if (typeof v !== 'string' || !(RETURN_REASONS as readonly string[]).includes(v)) {
      errors.push(`"${key}" must map to one of: ${RETURN_REASONS.join(', ')}.`);
    } else {
      value[key] = v;
    }
  }
  return { value, errors };
}

export interface Customer {
  customer_id: string;
  email: string;
  account_created: string; // ISO date string
  lifetime_orders: number;
  lifetime_returns: number;
  prior_fraud_flags: number;
  loyalty_tier?: LoyaltyTier | string;
  // Optional Return Abuse & Refund Fraud customer telemetry
  linked_accounts_count?: number;
  device_fingerprint?: string;
  device_id?: string;
  distinct_stores_returned_30d?: number;
  returns_last_90_days?: number;
  serial_return_streak?: number;
  prior_chargebacks?: number;
  prior_late_returns?: number;
  prior_instant_refund_defaults?: number;
}

export interface Item {
  sku: string;
  name: string;
  category: ItemCategory | string;
  unit_price: number;
  quantity?: number;
}

export interface ReturnRequest {
  request_id: string;
  merchant_id?: string;
  priority?: ReturnPriority;
  region?: ReturnRegion | string;
  device_id?: string;
  customer: Customer;
  items: Item[];
  order_date: string; // ISO date string
  return_date: string; // ISO date string
  reason: ReturnReason | string;
  opened: boolean;
  original_packaging: boolean;
  history?: ReturnRequest[];
  // Optional Return Abuse Detection telemetry
  tags_removed?: boolean;
  wear_detected?: boolean;
  bracketing_variant_count?: number;
  policy_window_days?: number;
  purchase_store_id?: string;
  return_store_id?: string;
  cross_store_mismatch?: boolean;
  // Optional Retail & Refund Fraud telemetry
  unmatched_purchase_record?: boolean;
  orc_theft_alert?: boolean;
  no_receipt_return?: boolean;
  receipt_tampered?: boolean;
  receipt_duplicate_count?: number;
  serial_mismatch?: boolean;
  counterfeit_or_wrong_item?: boolean;
  empty_box_confirmed?: boolean;
  original_payment_method?: PaymentMethod | string;
  refund_method?: PaymentMethod | string;
  carrier_weight_discrepancy_pct?: number;
  ftid_scan_anomaly?: boolean;
  active_chargeback_dispute?: boolean;
  instant_refund_requested?: boolean;
  carrier_verified_drop?: boolean;
  promo_arbitrage_detected?: boolean;
  // Gift Card Fraud telemetry (card loaded -> no payment recorded -> activated -> balance spent)
  gift_card_id?: string;
  gift_card_loaded?: boolean;
  gift_card_payment_recorded?: boolean;
  gift_card_activated?: boolean;
  gift_card_balance_spent?: boolean;
  gift_card_loaded_amount?: number;
  gift_card_spent_amount?: number;
  gift_card_load_event?: GiftcardLoad;
  GiftcardLoad?: GiftcardLoad;
  // Money Order Fraud telemetry (counterfeit/altered, duplicate serial, unfunded/voided issuance, AML structuring, cash-out laundering)
  money_order_serial?: string;
  money_order_issuer?: string;
  money_order_amount?: number;
  money_order_tender_amount?: number;
  money_order_payment_recorded?: boolean;
  money_order_counterfeit_or_altered?: boolean;
  money_order_duplicate_serial?: boolean;
  money_order_presentment_count?: number;
  money_order_voided_after_issuance?: boolean;
  money_order_structuring_count_24h?: number;
  money_order_cumulative_24h?: number;
  money_order_cash_refund_demanded?: boolean;
  money_order_event?: MoneyOrderEvent;
  MoneyOrderEvent?: MoneyOrderEvent;
  // Machine Learning Features (12-feature risk vector)
  employee_override_flag?: boolean;
  manager_override_flag?: boolean;
  register_id?: string;
  redemption_delay?: number; // minutes between load/order and redemption
  employee_risk_score?: number; // 0-100
  store_risk_score?: number; // 0-100
  ml_features?: Partial<MachineLearningFeatures>;
  // POS & Gift Card Operational / Insider Fraud telemetry
  gift_card_activated_then_voided?: boolean;
  pos_offline_mode?: boolean;
  rapid_load_redeem?: boolean;
  manager_override_count_24h?: number;
  excessive_manager_overrides?: boolean;
  minutes_before_shift_end?: number;
  loaded_near_shift_end?: boolean;
  cards_loaded_below_threshold_count?: number;
  threshold_structuring_detected?: boolean;
  activation_employee_id?: string;
  redemption_employee_id?: string;
  same_employee_full_lifecycle?: boolean;
  created_from_suspended_or_canceled_sale?: boolean;
  source_sale_status?: 'completed' | 'suspended' | 'canceled' | 'cancelled' | 'voided' | string;
}

export interface MachineLearningFeatures {
  load_amount: number;
  tender_amount: number;
  payment_gap: number;
  activation_flag: boolean;
  employee_override_flag: boolean;
  manager_override_flag: boolean;
  register_id: string;
  store_id: string;
  redemption_delay: number;
  customer_id: string;
  employee_risk_score: number;
  store_risk_score: number;
}

export interface MlFeatureContribution {
  feature: keyof MachineLearningFeatures;
  value: string | number | boolean;
  normalized: number;
  weight: number;
  contribution: number;
}

export interface MlRiskAssessment {
  model_version: string;
  ml_risk_score: number;
  fraud_probability: number;
  risk_band: 'low' | 'elevated' | 'high' | 'critical';
  features: MachineLearningFeatures;
  top_contributors: MlFeatureContribution[];
}

export type GiftcardActivationStatus =
  | 'pending'
  | 'inactive'
  | 'activated'
  | 'spent'
  | 'frozen';

export interface GiftcardLoad {
  load_id: string;
  card_number: string;
  transaction_id: string;
  employee_id: string;
  store_id: string;
  load_amount: number;
  load_amout?: number;
  load_timestamp: string;
  tender_amount: number;
  activation_status: GiftcardActivationStatus | string;
  risk_score: number;
  // Optional ML feature telemetry on GiftcardLoad events
  payment_gap?: number;
  activation_flag?: boolean;
  employee_override_flag?: boolean;
  manager_override_flag?: boolean;
  register_id?: string;
  redemption_delay?: number;
  customer_id?: string;
  employee_risk_score?: number;
  store_risk_score?: number;
  // Optional POS & Gift Card operational fraud telemetry
  transaction_voided_after_activation?: boolean;
  pos_offline_mode?: boolean;
  rapid_load_redeem?: boolean;
  manager_override_count_24h?: number;
  minutes_before_shift_end?: number;
  loaded_near_shift_end?: boolean;
  cards_loaded_below_threshold_count?: number;
  activation_employee_id?: string;
  redemption_employee_id?: string;
  same_employee_full_lifecycle?: boolean;
  created_from_suspended_or_canceled_sale?: boolean;
  source_sale_status?: string;
}

export type MoneyOrderStatus =
  | 'issued'
  | 'cleared'
  | 'cashed'
  | 'voided'
  | 'stopped'
  | 'counterfeit'
  | 'returned';

export interface MoneyOrderEvent {
  order_event_id: string;
  serial_number: string;
  issuer: string;
  transaction_id: string;
  employee_id: string;
  store_id: string;
  face_amount: number;
  tender_amount: number;
  issued_timestamp: string;
  status: MoneyOrderStatus | string;
  issuer_verified?: boolean;
  counterfeit_or_altered?: boolean;
  duplicate_serial_detected?: boolean;
  presentment_count?: number;
  voided_after_issuance?: boolean;
  structuring_count_24h?: number;
  cumulative_amount_24h?: number;
  cash_refund_demanded?: boolean;
  redemption_delay_minutes?: number;
  register_id?: string;
  customer_id?: string;
}

export type SignalName =
  // Core 9 policy signals
  | 'fraud_history'
  | 'suspicious_reason'
  | 'frequent_returner'
  | 'high_value'
  | 'new_account'
  | 'return_velocity'
  | 'condition'
  | 'abuse_category'
  | 'serial_swap_risk'
  // Return Abuse Detection signals (5)
  | 'wardrobing_pattern'
  | 'bracketing_abuse'
  | 'policy_window_gaming'
  | 'serial_returner_abuse'
  | 'cross_account_ring'
  // Retail & Refund Fraud signals
  | 'stolen_goods_return'
  | 'receipt_fraud'
  | 'item_swap_detected'
  | 'empty_box_return'
  | 'gift_card_unfunded_drain'
  | 'gc_activated_then_voided'
  | 'gc_pos_offline_load'
  | 'gc_rapid_load_redeem'
  | 'gc_excessive_manager_overrides'
  | 'gc_shift_end_load'
  | 'gc_threshold_structuring'
  | 'gc_same_employee_collusion'
  | 'gc_suspended_canceled_sale'
  | 'money_order_fraud'
  | 'money_order_structuring'
  | 'ml_feature_anomaly'
  | 'refund_method_mismatch'
  | 'ftid_carrier_anomaly'
  | 'friendly_fraud_chargeback'
  | 'instant_refund_abuse'
  | 'promo_bundle_exploit';

export interface Signal {
  name: SignalName;
  domain: SignalDomain;
  points: number;
  detail: string;
}

export interface RuleEvaluation {
  name: SignalName;
  domain: SignalDomain;
  label: string;
  triggered: boolean;
  points: number;
  maxPoints: number;
  detail: string;
  triggerSummary: string;
}

export type ReturnAbuseSignalName =
  | 'wardrobing_pattern'
  | 'bracketing_abuse'
  | 'policy_window_gaming'
  | 'serial_returner_abuse'
  | 'cross_account_ring';

export interface ReturnAbuseAutomationConfig {
  enabled: boolean;
  autoDenyMinAbusePoints: number;
  autoDenyMinCompositeScore: number;
  autoDenySignals: ReturnAbuseSignalName[];
  autoBlockRefundPayout: boolean;
}

export interface AutomatedAbuseEnforcement {
  enabled: boolean;
  triggered: boolean;
  bypassed_manual_review: boolean;
  original_action: DecisionAction;
  enforced_action: DecisionAction;
  matched_signals: SignalName[];
  summary: string;
}

export type MitigationActionType =
  | 'restocking_delay'
  | 'partial_refund'
  | 'store_credit_only'
  | 'require_warehouse_qc'
  | 'restrict_original_rail'
  | 'disable_instant_refund'
  | 'block_and_auto_deny';

export type MitigationTriggerType = 'signal' | 'domain' | 'risk_band';

export interface AutomatedMitigationRule {
  id: string;
  name: string;
  enabled: boolean;
  triggerType: MitigationTriggerType;
  signal?: SignalName;
  domain?: SignalDomain;
  minRiskScore: number;
  maxRiskScore?: number;
  actionType: MitigationActionType;
  restockingDelayDays?: number;
  partialRefundPct?: number;
  bypassManualReview: boolean;
}

export interface TriggeredMitigationAction {
  rule_id: string;
  rule_name: string;
  action_type: MitigationActionType;
  action_label: string;
  scenario_summary: string;
  execution_detail: string;
  bypassed_manual_review: boolean;
  restocking_delay_days?: number;
  partial_refund_pct?: number;
  adjusted_refund_amount?: number;
}

export type AbuseAlertTeam = 'customer_service' | 'fraud_operations';

export type AbuseAlertSeverity = 'medium' | 'high' | 'critical';

export interface AbuseTeamRouteConfig {
  enabled: boolean;
  channel: string;
  recipients: string[];
  webhookUrl: string;
  minRiskScore: number;
  signals: SignalName[];
}

export interface AbuseAlertRoutingConfig {
  customerService: AbuseTeamRouteConfig;
  fraudOperations: AbuseTeamRouteConfig;
}

export interface AbuseTeamAlertRoute {
  team: AbuseAlertTeam;
  team_label: string;
  severity: AbuseAlertSeverity;
  channel: string;
  recipients: string[];
  matched_signals: SignalName[];
  playbook_guidance: string;
  summary: string;
}

export type SuspiciousFlagSeverity = 'none' | 'suspicious' | 'high_risk' | 'critical';

export interface GiftCardFraudAlert {
  alert_code: 'GC-ALERT-001';
  severity: 'critical' | 'high';
  card_id: string | null;
  card_loaded: boolean;
  payment_recorded: boolean;
  card_activated: boolean;
  balance_spent: boolean;
  loaded_amount: number | null;
  spent_amount: number | null;
  flow_stages: string[];
  recommended_action: string;
  summary: string;
  gift_card_load?: GiftcardLoad | null;
}

export interface MoneyOrderFraudAlert {
  alert_code: 'MO-ALERT-001';
  severity: 'critical' | 'high';
  serial_number: string | null;
  issuer: string | null;
  face_amount: number | null;
  tender_amount: number | null;
  payment_gap: number;
  indicators: string[];
  flow_stages: string[];
  recommended_action: string;
  summary: string;
  money_order_event?: MoneyOrderEvent | null;
}

export interface Decision {
  request_id: string;
  action: DecisionAction;
  flagged: boolean;
  flag_severity: SuspiciousFlagSeverity;
  flag_reasons: string[];
  gift_card_fraud_alert: GiftCardFraudAlert | null;
  gift_card_load_event: GiftcardLoad | null;
  money_order_fraud_alert: MoneyOrderFraudAlert | null;
  money_order_event: MoneyOrderEvent | null;
  ml_features: MachineLearningFeatures;
  ml_assessment: MlRiskAssessment;
  reason_code: ReasonCode;
  escalation_code: ReasonCode | null;
  reason_codes: ReasonCode[];
  automated_abuse_enforcement: AutomatedAbuseEnforcement;
  automated_mitigations: TriggeredMitigationAction[];
  abuse_alert_routes: AbuseTeamAlertRoute[];
  risk_score: number;
  raw_score: number;
  total_value: number;
  domain_scores: Record<SignalDomain, number>;
  recommended_refund_gate: RefundReleaseGate;
  signals: Signal[];
  evaluations: RuleEvaluation[];
  intake_notes: string[];
}

/**
 * The conditions that make the main signals fire (RULE-03). They are per shop and editable on the Rules screen.
 * Each one is explained in plain words in RULE_CONDITION_FIELDS.
 */
export interface RuleConditions {
  fraudFlagsHighCount: number;
  frequentReturnerMinOrders: number;
  frequentReturnerHighRatePct: number;
  frequentReturnerMediumRatePct: number;
  newAccountMaxAgeDays: number;
  newAccountMaxOrders: number;
  velocityWindowDays: number;
  velocityMediumCount: number;
  velocityHighCount: number;
  defaultReturnWindowDays: number;
  windowEdgeDays: number;
  lateReturnsCount: number;
  bracketingMinVariants: number;
  serialReturns90dCount: number;
  serialStreakCount: number;
  linkedAccountsCount: number;
  distinctStoresCount: number;
  highAbuseCategories: string[];
}

export const DEFAULT_RULE_CONDITIONS: RuleConditions = {
  fraudFlagsHighCount: 2,
  frequentReturnerMinOrders: 5,
  frequentReturnerHighRatePct: 80,
  frequentReturnerMediumRatePct: 50,
  newAccountMaxAgeDays: 7,
  newAccountMaxOrders: 2,
  velocityWindowDays: 7,
  velocityMediumCount: 3,
  velocityHighCount: 5,
  defaultReturnWindowDays: 30,
  windowEdgeDays: 3,
  lateReturnsCount: 2,
  bracketingMinVariants: 3,
  serialReturns90dCount: 6,
  serialStreakCount: 3,
  linkedAccountsCount: 2,
  distinctStoresCount: 3,
  highAbuseCategories: ['electronics', 'apparel', 'jewelry'],
};

/** Plain-words description of each condition, shown on the Rules screen. min/max are the accepted range. */
export const RULE_CONDITION_FIELDS: Array<{
  key: Exclude<keyof RuleConditions, 'highAbuseCategories'>;
  label: string;
  help: string;
  min: number;
  max: number;
}> = [
  { key: 'fraudFlagsHighCount', label: 'Prior fraud flags that count as high risk', help: 'A customer with at least this many earlier fraud flags gets the full "fraud history" points.', min: 1, max: 20 },
  { key: 'frequentReturnerMinOrders', label: 'Orders needed before return rate is judged', help: 'Customers with fewer lifetime orders than this are not treated as frequent returners.', min: 1, max: 100 },
  { key: 'frequentReturnerHighRatePct', label: 'High return rate (%)', help: 'Share of orders returned that counts as a high return rate.', min: 10, max: 100 },
  { key: 'frequentReturnerMediumRatePct', label: 'Medium return rate (%)', help: 'Share of orders returned that counts as a medium return rate. Must be below the high rate.', min: 5, max: 99 },
  { key: 'newAccountMaxAgeDays', label: 'New account: younger than (days)', help: 'An account younger than this counts as new.', min: 1, max: 365 },
  { key: 'newAccountMaxOrders', label: 'New account: at most this many orders', help: 'A new account is only flagged if it has no more orders than this.', min: 0, max: 50 },
  { key: 'velocityWindowDays', label: 'Return speed: look back (days)', help: 'How far back to count the recent returns of a customer.', min: 1, max: 90 },
  { key: 'velocityMediumCount', label: 'Return speed: medium at (returns)', help: 'This many returns inside the look-back period gives the medium points.', min: 2, max: 50 },
  { key: 'velocityHighCount', label: 'Return speed: high at (returns)', help: 'This many returns inside the look-back period gives the high points. Must be above the medium count.', min: 3, max: 100 },
  { key: 'defaultReturnWindowDays', label: 'Return window when the order does not say (days)', help: 'The return window of the shop, used when a return does not state its own.', min: 7, max: 365 },
  { key: 'windowEdgeDays', label: 'Last days of the window that look suspicious', help: 'An opened item returned in these final days of the return window is flagged.', min: 1, max: 30 },
  { key: 'lateReturnsCount', label: 'Earlier late returns that look suspicious', help: 'A customer with this many earlier last-minute returns is flagged.', min: 1, max: 20 },
  { key: 'bracketingMinVariants', label: 'Bracketing: sizes or colours returned', help: 'Ordering this many variants of one item and returning them is flagged as bracketing.', min: 2, max: 20 },
  { key: 'serialReturns90dCount', label: 'Serial returner: returns in 90 days', help: 'This many returns in the last 90 days marks a serial returner.', min: 2, max: 100 },
  { key: 'serialStreakCount', label: 'Serial returner: orders returned in a row', help: 'This many orders in a row returned marks a serial returner.', min: 2, max: 50 },
  { key: 'linkedAccountsCount', label: 'Linked accounts that look like a ring', help: 'This many accounts sharing a device or address is flagged.', min: 2, max: 20 },
  { key: 'distinctStoresCount', label: 'Different stores used in 30 days', help: 'Returning in this many different stores within 30 days is flagged.', min: 2, max: 20 },
];

/** Fills in any missing condition (older saved settings) with the defaults. */
export function resolveConditions(config: { conditions?: Partial<RuleConditions> }): RuleConditions {
  return { ...DEFAULT_RULE_CONDITIONS, ...(config.conditions ?? {}) } as RuleConditions;
}

/** Merges untrusted conditions over a base and validates them. Unknown keys are ignored. */
export function mergeConditions(raw: unknown, base: RuleConditions): { value: RuleConditions; errors: string[] } {
  const value: RuleConditions = { ...base, highAbuseCategories: [...base.highAbuseCategories] };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    for (const f of RULE_CONDITION_FIELDS) {
      if (r[f.key] !== undefined) (value as unknown as Record<string, unknown>)[f.key] = r[f.key];
    }
    if (r.highAbuseCategories !== undefined) {
      value.highAbuseCategories = Array.isArray(r.highAbuseCategories)
        ? (r.highAbuseCategories as unknown[]).map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : x as string))
        : (r.highAbuseCategories as never);
    }
  }
  return { value, errors: validateRuleConditions(value) };
}

/** Checks a set of conditions. Returns the problems found (empty list = fine). */
export function validateRuleConditions(c: RuleConditions): string[] {
  const errors: string[] = [];
  for (const f of RULE_CONDITION_FIELDS) {
    const v = c[f.key];
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v < f.min || v > f.max) {
      errors.push(`${f.label} must be a whole number from ${f.min} to ${f.max}.`);
    }
  }
  if (c.frequentReturnerMediumRatePct >= c.frequentReturnerHighRatePct) errors.push('The medium return rate must be below the high return rate.');
  if (c.velocityMediumCount >= c.velocityHighCount) errors.push('The medium return-speed count must be below the high count.');
  if (!Array.isArray(c.highAbuseCategories) || c.highAbuseCategories.length > 30 || c.highAbuseCategories.some((x) => typeof x !== 'string' || !/^[a-z0-9_ -]{1,40}$/.test(x))) {
    errors.push('High-abuse categories must be a list of up to 30 short lower-case names.');
  }
  return errors;
}

export interface RuleConfig {
  manualReviewThreshold: number;
  denyThreshold: number;
  highValueThreshold: number;
  serialSwapMinPrice: number;
  returnAbuseAutomation: ReturnAbuseAutomationConfig;
  abuseAlertRouting: AbuseAlertRoutingConfig;
  automatedMitigations: AutomatedMitigationRule[];
  /** Conditions behind the signals (RULE-03). Missing in older saved settings; use resolveConditions(). */
  conditions?: RuleConditions;
  /** SCORE-11: a return worth at least this much (USD) is never approved automatically. null/missing = rule is off. */
  alwaysReviewAbove?: number | null;
  /** SCORE-10: this shop's own words for a reason, mapped to a standard reason (for example "too small" -> wrong_size). */
  reasonAliases?: Record<string, string>;
  weights: {
    // Core 9
    fraudHistoryHigh: number;
    fraudHistorySingle: number;
    suspiciousReason: number;
    frequentReturnerHigh: number;
    frequentReturnerMedium: number;
    highValueStandard: number;
    highValueTriple: number;
    newAccount: number;
    returnVelocityMedium: number;
    returnVelocityHigh: number;
    conditionMissingPackaging: number;
    conditionOpenedDefect: number;
    abuseCategory: number;
    serialSwapRisk: number;
    // Return Abuse Detection
    wardrobingPattern: number;
    bracketingAbuse: number;
    policyWindowGaming: number;
    serialReturnerAbuse: number;
    crossAccountRing: number;
    // Retail & Refund Fraud
    stolenGoodsReturn: number;
    receiptFraud: number;
    itemSwapDetected: number;
    emptyBoxReturn: number;
    giftCardUnfundedDrain: number;
    gcActivatedThenVoided: number;
    gcPosOfflineLoad: number;
    gcRapidLoadRedeem: number;
    gcExcessiveManagerOverrides: number;
    gcShiftEndLoad: number;
    gcThresholdStructuring: number;
    gcSameEmployeeCollusion: number;
    gcSuspendedCanceledSale: number;
    moneyOrderFraud: number;
    moneyOrderStructuring: number;
    mlFeatureAnomaly: number;
    refundMethodMismatch: number;
    ftidCarrierAnomaly: number;
    friendlyFraudChargeback: number;
    instantRefundAbuse: number;
    promoBundleExploit: number;
  };
}

export const MITIGATION_ACTION_METADATA: Record<
  MitigationActionType,
  {
    label: string;
    shortLabel: string;
    description: string;
    hasDelayDays?: boolean;
    hasPartialPct?: boolean;
  }
> = {
  restocking_delay: {
    label: 'Flag for Restocking Delay',
    shortLabel: 'Restocking Delay',
    description: 'Automatically holds inventory restocking and refund payout for a configured inspection window.',
    hasDelayDays: true,
  },
  partial_refund: {
    label: 'Apply Partial Refund',
    shortLabel: 'Partial Refund',
    description: 'Automatically deducts a restocking/promo adjustment fee and issues a configured percentage refund.',
    hasPartialPct: true,
  },
  store_credit_only: {
    label: 'Issue Store Credit Only',
    shortLabel: 'Store Credit Only',
    description: 'Converts cash or card refund payouts into non-transferable store credit automatically.',
  },
  require_warehouse_qc: {
    label: 'Require Warehouse QC Gate',
    shortLabel: 'Warehouse QC Gate',
    description: 'Enforces physical warehouse receiving inspection before releasing funds.',
  },
  restrict_original_rail: {
    label: 'Lock to Original Payment Rail',
    shortLabel: 'Original Rail Lock',
    description: 'Overrides alternate payout requests and forces refund back to the original payment method.',
  },
  disable_instant_refund: {
    label: 'Disable Instant Refund',
    shortLabel: 'No Instant Refund',
    description: 'Revokes scan-based instant payout and defers settlement until warehouse receiving confirmation.',
  },
  block_and_auto_deny: {
    label: 'Auto-Deny & Block Payout',
    shortLabel: 'Auto-Deny & Block',
    description: 'Autonomously denies the return request and blocks refund disbursement without analyst review.',
  },
};

export const DEFAULT_MITIGATION_RULES: AutomatedMitigationRule[] = [
  {
    id: 'mit-restocking-delay',
    name: 'Restocking Delay on Damaged / Unboxed Returns',
    enabled: true,
    triggerType: 'signal',
    signal: 'condition',
    minRiskScore: 10,
    actionType: 'restocking_delay',
    restockingDelayDays: 5,
    bypassManualReview: false,
  },
  {
    id: 'mit-partial-refund-promo',
    name: 'Partial Refund on Promo / Bundle Arbitrage',
    enabled: true,
    triggerType: 'signal',
    signal: 'promo_bundle_exploit',
    minRiskScore: 15,
    actionType: 'partial_refund',
    partialRefundPct: 80,
    bypassManualReview: true,
  },
  {
    id: 'mit-lock-original-rail',
    name: 'Lock Payout to Original Payment Rail',
    enabled: true,
    triggerType: 'signal',
    signal: 'refund_method_mismatch',
    minRiskScore: 25,
    actionType: 'restrict_original_rail',
    bypassManualReview: true,
  },
  {
    id: 'mit-disable-instant',
    name: 'Disable Instant Refund on Unverified Drop',
    enabled: true,
    triggerType: 'signal',
    signal: 'instant_refund_abuse',
    minRiskScore: 20,
    actionType: 'disable_instant_refund',
    bypassManualReview: true,
  },
];

export const DEFAULT_ABUSE_ALERT_ROUTING: AbuseAlertRoutingConfig = {
  customerService: {
    // SCORE-12: no made-up addresses. A team is switched on only after real addresses are entered.
    enabled: false,
    channel: 'CS Escalations Queue',
    recipients: [],
    webhookUrl: '',
    minRiskScore: 12,
    signals: [
      'wardrobing_pattern',
      'bracketing_abuse',
      'policy_window_gaming',
      'serial_returner_abuse',
      'cross_account_ring',
      'frequent_returner',
      'suspicious_reason',
      'receipt_fraud',
      'item_swap_detected',
      'empty_box_return',
      'gift_card_unfunded_drain',
      'gc_activated_then_voided',
      'gc_rapid_load_redeem',
      'gc_suspended_canceled_sale',
      'money_order_fraud',
      'money_order_structuring',
    ],
  },
  fraudOperations: {
    enabled: false,
    channel: 'Fraud Ops Triage & SIU',
    recipients: [],
    webhookUrl: '',
    minRiskScore: 15,
    signals: [
      'wardrobing_pattern',
      'bracketing_abuse',
      'policy_window_gaming',
      'serial_returner_abuse',
      'cross_account_ring',
      'stolen_goods_return',
      'receipt_fraud',
      'item_swap_detected',
      'empty_box_return',
      'gift_card_unfunded_drain',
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
      'ml_feature_anomaly',
      'suspicious_reason',
      'fraud_history',
      'ftid_carrier_anomaly',
      'friendly_fraud_chargeback',
    ],
  },
};

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  manualReviewThreshold: 35,
  denyThreshold: 65,
  highValueThreshold: 500,
  serialSwapMinPrice: 200,
  returnAbuseAutomation: {
    enabled: true,
    autoDenyMinAbusePoints: 20,
    autoDenyMinCompositeScore: 35,
    autoDenySignals: ['wardrobing_pattern', 'cross_account_ring', 'serial_returner_abuse'],
    autoBlockRefundPayout: true,
  },
  abuseAlertRouting: DEFAULT_ABUSE_ALERT_ROUTING,
  automatedMitigations: DEFAULT_MITIGATION_RULES,
  conditions: DEFAULT_RULE_CONDITIONS,
  alwaysReviewAbove: null,
  reasonAliases: {},
  weights: {
    fraudHistoryHigh: 70,
    fraudHistorySingle: 10,
    suspiciousReason: 40,
    frequentReturnerHigh: 40,
    frequentReturnerMedium: 20,
    highValueStandard: 10,
    highValueTriple: 20,
    newAccount: 15,
    returnVelocityMedium: 12,
    returnVelocityHigh: 25,
    conditionMissingPackaging: 10,
    conditionOpenedDefect: 5,
    abuseCategory: 5,
    serialSwapRisk: 5,
    // Return Abuse Detection
    wardrobingPattern: 20,
    bracketingAbuse: 15,
    policyWindowGaming: 12,
    serialReturnerAbuse: 25,
    crossAccountRing: 30,
    // Retail & Refund Fraud
    stolenGoodsReturn: 45,
    receiptFraud: 35,
    itemSwapDetected: 40,
    emptyBoxReturn: 35,
    giftCardUnfundedDrain: 50,
    gcActivatedThenVoided: 45,
    gcPosOfflineLoad: 30,
    gcRapidLoadRedeem: 30,
    gcExcessiveManagerOverrides: 30,
    gcShiftEndLoad: 20,
    gcThresholdStructuring: 35,
    gcSameEmployeeCollusion: 35,
    gcSuspendedCanceledSale: 45,
    moneyOrderFraud: 50,
    moneyOrderStructuring: 35,
    mlFeatureAnomaly: 30,
    refundMethodMismatch: 25,
    ftidCarrierAnomaly: 35,
    friendlyFraudChargeback: 45,
    instantRefundAbuse: 20,
    promoBundleExploit: 15,
  },
};

export const SUSPICIOUS_REASONS = new Set([
  'wardrobing',
  'empty_box',
  'counterfeit_swap',
  'stolen_merchandise',
  'forged_receipt',
  'gift_card_fraud',
  'money_order_fraud',
]);

export const DEFECT_REASONS = new Set([
  'defective',
  'damaged',
  'not_as_described',
]);

export const ABUSE_CATEGORIES = new Set([
  'electronics',
  'apparel',
  'jewelry',
]);

export const SIGNAL_METADATA: Record<
  SignalName,
  {
    label: string;
    domain: SignalDomain;
    triggerDescription: string;
    defaultPointsLabel: string;
  }
> = {
  fraud_history: {
    label: 'Fraud History',
    domain: 'core',
    triggerDescription: '2+ prior fraud flags (or 1 prior flag)',
    defaultPointsLabel: '70 / 10',
  },
  suspicious_reason: {
    label: 'Suspicious Reason',
    domain: 'core',
    triggerDescription: 'Matches known abuse pattern (wardrobing, empty_box, counterfeit_swap)',
    defaultPointsLabel: '40',
  },
  frequent_returner: {
    label: 'Frequent Returner',
    domain: 'core',
    triggerDescription: '50%+ return rate over 5+ lifetime orders (80%+ severe)',
    defaultPointsLabel: '40 / 20',
  },
  high_value: {
    label: 'High Value',
    domain: 'core',
    triggerDescription: 'Return value ≥ $500 (3× threshold = 20 pts)',
    defaultPointsLabel: '10 / 20',
  },
  new_account: {
    label: 'New Account',
    domain: 'core',
    triggerDescription: 'Account < 7 days old with ≤ 2 lifetime orders',
    defaultPointsLabel: '15',
  },
  return_velocity: {
    label: 'Return Velocity',
    domain: 'core',
    triggerDescription: '3+ (or 5+) returns within the last 7 days',
    defaultPointsLabel: '12 / 25',
  },
  condition: {
    label: 'Item Condition',
    domain: 'core',
    triggerDescription: 'Missing original packaging, or opened defect / not-as-described claim',
    defaultPointsLabel: '10 / 5',
  },
  abuse_category: {
    label: 'Abuse Category',
    domain: 'core',
    triggerDescription: 'Contains electronics, apparel, or jewelry items',
    defaultPointsLabel: '5',
  },
  serial_swap_risk: {
    label: 'Serial Swap Risk',
    domain: 'core',
    triggerDescription: 'Electronics item ≥ $200 — requires serial verification at intake',
    defaultPointsLabel: '5',
  },
  // Return Abuse Detection
  wardrobing_pattern: {
    label: 'Wardrobing Pattern',
    domain: 'return_abuse',
    triggerDescription: 'Removed tags or visible wear detected on opened return (even with benign reason)',
    defaultPointsLabel: '20',
  },
  bracketing_abuse: {
    label: 'Bracketing Abuse',
    domain: 'return_abuse',
    triggerDescription: '3+ size or color variants ordered together and returned from the same order',
    defaultPointsLabel: '15',
  },
  policy_window_gaming: {
    label: 'Policy Window Gaming',
    domain: 'return_abuse',
    triggerDescription: 'Opened return filed in final 3 days of policy window or 2+ prior late returns',
    defaultPointsLabel: '12',
  },
  cross_account_ring: {
    label: 'Cross-Account / Cross-Store Abuse',
    domain: 'return_abuse',
    triggerDescription:
      '2+ accounts linked via shared device/address, or cross-store return hopping across 3+ locations in 30 days',
    defaultPointsLabel: '30',
  },
  serial_returner_abuse: {
    label: 'Serial Returner Pattern',
    domain: 'return_abuse',
    triggerDescription:
      '6+ returns within 90 days or a streak of 3+ consecutive orders returned',
    defaultPointsLabel: '25',
  },
  // Refund & Retail Fraud
  refund_method_mismatch: {
    label: 'Refund Method Diversion',
    domain: 'refund_fraud',
    triggerDescription: 'Refund requested to different card, gift card, or alternate payout rail',
    defaultPointsLabel: '25',
  },
  ftid_carrier_anomaly: {
    label: 'FTID / Parcel Weight Anomaly',
    domain: 'refund_fraud',
    triggerDescription: 'Carrier scan tampering (FTID) or ≥35% outbound-vs-return parcel weight loss',
    defaultPointsLabel: '35',
  },
  friendly_fraud_chargeback: {
    label: 'Chargeback Double-Dip',
    domain: 'refund_fraud',
    triggerDescription: 'Active bank dispute/chargeback overlapping RMA, or prior chargeback history',
    defaultPointsLabel: '45',
  },
  instant_refund_abuse: {
    label: 'Instant Refund Exploitation',
    domain: 'refund_fraud',
    triggerDescription: 'Instant scan-based refund requested without verified carrier drop or prior default',
    defaultPointsLabel: '20',
  },
  promo_bundle_exploit: {
    label: 'Promo & Bundle Arbitrage',
    domain: 'refund_fraud',
    triggerDescription: 'Returning qualifying items while keeping free gift, tiered discount, or loyalty points',
    defaultPointsLabel: '15',
  },
  stolen_goods_return: {
    label: 'Stolen Goods / ORC Return',
    domain: 'refund_fraud',
    triggerDescription:
      'Organized retail crime (ORC) theft alert, stolen merchandise reason, or unmatched purchase record with no receipt',
    defaultPointsLabel: '45',
  },
  receipt_fraud: {
    label: 'Receipt Fraud / Forgery',
    domain: 'refund_fraud',
    triggerDescription:
      'Tampered/forged receipt, duplicate receipt reuse (2+ times), or high-value/alternate-rail no-receipt return',
    defaultPointsLabel: '35',
  },
  item_swap_detected: {
    label: 'Item Swap / Counterfeit',
    domain: 'refund_fraud',
    triggerDescription:
      'Returned unit serial/IMEI does not match outbound shipment or dock QC confirmed counterfeit/wrong item swap',
    defaultPointsLabel: '40',
  },
  empty_box_return: {
    label: 'Empty Box Return',
    domain: 'refund_fraud',
    triggerDescription:
      'Warehouse/store intake confirmed empty box or carrier recorded ≥75% parcel weight loss',
    defaultPointsLabel: '35',
  },
  gift_card_unfunded_drain: {
    label: 'Gift Card Unfunded Activation & Drain',
    domain: 'refund_fraud',
    triggerDescription:
      'Gift card loaded with no payment recorded, yet card was activated and balance spent',
    defaultPointsLabel: '50',
  },
  gc_activated_then_voided: {
    label: 'Gift Card Activated Then Voided',
    domain: 'refund_fraud',
    triggerDescription:
      'Gift card was activated at POS, but the underlying load transaction was voided afterward',
    defaultPointsLabel: '45',
  },
  gc_pos_offline_load: {
    label: 'POS Offline Mode Gift Card Load',
    domain: 'refund_fraud',
    triggerDescription:
      'Gift card loaded while POS terminal was operating in offline mode bypassing live tender auth',
    defaultPointsLabel: '30',
  },
  gc_rapid_load_redeem: {
    label: 'Rapid Load-and-Redeem (Minutes)',
    domain: 'refund_fraud',
    triggerDescription:
      'Gift card loaded and redeemed/spent within 15 minutes of load timestamp',
    defaultPointsLabel: '30',
  },
  gc_excessive_manager_overrides: {
    label: 'Excessive Manager Overrides',
    domain: 'refund_fraud',
    triggerDescription:
      '3+ manager overrides used within 24 hours on gift card loads, voids, or tender bypasses',
    defaultPointsLabel: '30',
  },
  gc_shift_end_load: {
    label: 'Shift-End Gift Card Load',
    domain: 'refund_fraud',
    triggerDescription:
      'Gift card loaded within 15 minutes of cashier shift end (closing-window insider risk)',
    defaultPointsLabel: '20',
  },
  gc_threshold_structuring: {
    label: 'Below-Threshold Multi-Card Structuring',
    domain: 'refund_fraud',
    triggerDescription:
      '3+ gift cards loaded just below manager approval thresholds in a single session or day',
    defaultPointsLabel: '35',
  },
  gc_same_employee_collusion: {
    label: 'Same-Employee Full Lifecycle Collusion',
    domain: 'refund_fraud',
    triggerDescription:
      'Same employee performed load, activation, and redemption-related gift card transactions',
    defaultPointsLabel: '35',
  },
  gc_suspended_canceled_sale: {
    label: 'Suspended / Canceled Sale Card Balance',
    domain: 'refund_fraud',
    triggerDescription:
      'Gift card balance was materialized from a suspended or canceled POS sale transaction',
    defaultPointsLabel: '45',
  },
  money_order_fraud: {
    label: 'Money Order Fraud (Counterfeit / Duplicate / Unfunded)',
    domain: 'refund_fraud',
    triggerDescription:
      'Counterfeit or altered money order, duplicate serial double-cashing, voided/stopped instrument, or unfunded issuance with payment gap',
    defaultPointsLabel: '50',
  },
  money_order_structuring: {
    label: 'Money Order Structuring & Cash-Out Laundering',
    domain: 'refund_fraud',
    triggerDescription:
      '3+ money orders structured within 24h below AML/BSA thresholds, split high 24h volume, or rapid money-order-to-cash/alternate-rail refund laundering',
    defaultPointsLabel: '35',
  },
  ml_feature_anomaly: {
    label: 'ML Feature Risk Anomaly',
    domain: 'refund_fraud',
    triggerDescription:
      'Rule-based estimate (payment_gap, activation_flag, employee/manager overrides, redemption_delay, employee/store risk) scored ≥65% likelihood. It is a fixed formula, not a trained model',
    defaultPointsLabel: '30',
  },
};

export const REASON_CODE_CATALOG: Record<string, ReasonCode> = {
  // APPROVE (APR-0xx)
  'APR-001': {
    code: 'APR-001',
    category: 'approve',
    label: 'Clean Return Verified',
    description: 'Zero fraud or abuse signals triggered; return satisfies standard policy.',
  },
  'APR-002': {
    code: 'APR-002',
    category: 'approve',
    label: 'Low-Risk Within Threshold',
    description: 'Minor baseline risk indicators detected, but score remains below review threshold.',
  },
  'APR-003': {
    code: 'APR-003',
    category: 'approve',
    label: 'Approved Pending Standard QC',
    description: 'Score below review threshold; approved subject to routine warehouse QC or serial check.',
  },

  // REVIEW / MANUAL REVIEW (REV-1xx)
  'REV-101': {
    code: 'REV-101',
    category: 'review',
    label: 'Elevated Composite Risk',
    description: 'Combined scoring signals reached the manual review threshold.',
  },
  'REV-102': {
    code: 'REV-102',
    category: 'review',
    label: 'Return Abuse Pattern Suspected',
    description: 'Frequent returner, wardrobing, bracketing, or policy-window gaming indicators detected.',
  },
  'REV-103': {
    code: 'REV-103',
    category: 'review',
    label: 'Suspicious Claim Verification',
    description: 'High-risk return reason (empty box, wardrobing, or counterfeit swap) requires intake inspection.',
  },
  'REV-104': {
    code: 'REV-104',
    category: 'review',
    label: 'Refund Anomaly Hold',
    description: 'Payment rail diversion, unverified instant refund, or promo arbitrage requires QC hold.',
  },
  'REV-105': {
    code: 'REV-105',
    category: 'review',
    label: 'Velocity & Account Risk Review',
    description: 'Elevated 7-day return velocity or new-account high-value return flagged for analyst review.',
  },
  'REV-106': {
    code: 'REV-106',
    category: 'review',
    label: 'Amount Ceiling Review',
    description: 'Return value is at or above the shop\'s "always review above" amount, so it is never approved automatically.',
  },

  // DENY (DEN-2xx)
  'DEN-201': {
    code: 'DEN-201',
    category: 'deny',
    label: 'Severe Prior Fraud History',
    description: 'Customer account exceeds repeat prior fraud flag threshold.',
  },
  'DEN-202': {
    code: 'DEN-202',
    category: 'deny',
    label: 'Chargeback Double-Dip Fraud',
    description: 'Active payment chargeback dispute or prior chargeback abuse overlaps return claim.',
  },
  'DEN-203': {
    code: 'DEN-203',
    category: 'deny',
    label: 'FTID / Parcel Weight Tampering',
    description: 'Carrier scan tampering (FTID) or severe outbound-vs-return parcel weight discrepancy.',
  },
  'DEN-204': {
    code: 'DEN-204',
    category: 'deny',
    label: 'Coordinated Multi-Account Ring',
    description: 'Multiple linked accounts sharing device or address combined with critical risk score.',
  },
  'DEN-205': {
    code: 'DEN-205',
    category: 'deny',
    label: 'Critical Composite Risk Score',
    description: 'Cumulative policy, abuse, and refund fraud signals exceeded the deny threshold.',
  },
  'DEN-206': {
    code: 'DEN-206',
    category: 'deny',
    label: 'Automated Return Abuse Enforcement',
    description: 'Return abuse detectors triggered autonomous auto-deny without manual review.',
  },
  'DEN-207': {
    code: 'DEN-207',
    category: 'deny',
    label: 'Stolen Goods / ORC Return Fraud',
    description: 'Returned merchandise matched an ORC theft alert or lacks a valid point-of-sale purchase record.',
  },
  'DEN-208': {
    code: 'DEN-208',
    category: 'deny',
    label: 'Receipt Forgery / Duplicate Receipt Fraud',
    description: 'Receipt tampering, duplicate receipt reuse, or high-risk receiptless refund abuse detected.',
  },
  'DEN-209': {
    code: 'DEN-209',
    category: 'deny',
    label: 'Item Swap / Counterfeit Return Fraud',
    description: 'Returned item failed serial verification or was substituted with a counterfeit/wrong unit.',
  },
  'DEN-210': {
    code: 'DEN-210',
    category: 'deny',
    label: 'Unfunded Gift Card Activation & Drain',
    description:
      'Gift card was loaded without any recorded payment, yet activated and its balance spent.',
  },
  'DEN-211': {
    code: 'DEN-211',
    category: 'deny',
    label: 'Money Order Fraud / Unfunded or Counterfeit Instrument',
    description:
      'Money order failed issuer verification, carried a duplicate serial, lacked settled tender, or exhibited AML structuring / cash-out laundering.',
  },

  // ESCALATE (ESC-3xx)
  'ESC-301': {
    code: 'ESC-301',
    category: 'escalate',
    label: 'Chargeback & Disputes Escalation',
    description: 'Freeze merchant payout and escalate overlapping chargeback claim to Payments & Disputes.',
  },
  'ESC-302': {
    code: 'ESC-302',
    category: 'escalate',
    label: 'Carrier Fraud / FTID Escalation',
    description: 'Escalate suspected FTID label manipulation or empty-parcel weight fraud to Carrier SIU.',
  },
  'ESC-303': {
    code: 'ESC-303',
    category: 'escalate',
    label: 'Organized Fraud Ring Escalation',
    description: 'Escalate a linked multi-account network or cross-store ring to Special Investigations Unit. Used only when accounts are linked.',
  },
  'ESC-309': {
    code: 'ESC-309',
    category: 'escalate',
    label: 'Repeat Fraud History Escalation',
    description: 'A single customer with prior fraud flags is escalated to Fraud Operations. No link to other accounts was found.',
  },
  'ESC-304': {
    code: 'ESC-304',
    category: 'escalate',
    label: 'High-Value Denial Escalation',
    description: 'High-value denied return or extreme risk score escalated to Fraud Operations Lead.',
  },
  'ESC-305': {
    code: 'ESC-305',
    category: 'escalate',
    label: 'Manual Compliance Escalation',
    description: 'Escalated by compliance reviewer during audit for secondary investigation.',
  },
  'ESC-306': {
    code: 'ESC-306',
    category: 'escalate',
    label: 'Loss Prevention / ORC Escalation',
    description: 'Escalate suspected stolen goods return, receipt forgery, or item swap to Loss Prevention & ORC.',
  },
  'ESC-307': {
    code: 'ESC-307',
    category: 'escalate',
    label: 'Gift Card Fraud Alert & Ledger Freeze',
    description:
      'Freeze unfunded gift card ledger, void redemption orders, and escalate POS tender anomaly to Fraud Operations.',
  },
  'ESC-308': {
    code: 'ESC-308',
    category: 'escalate',
    label: 'Money Order Fraud & AML/SIU Escalation',
    description:
      'Place stop-payment hold on money order serial, block cash/card refund disbursement, and escalate to Fraud Operations & AML Compliance.',
  },
};

export const REASON_CODES_BY_CATEGORY: Record<ReasonCodeCategory, ReasonCode[]> = {
  approve: [
    REASON_CODE_CATALOG['APR-001'],
    REASON_CODE_CATALOG['APR-002'],
    REASON_CODE_CATALOG['APR-003'],
  ],
  review: [
    REASON_CODE_CATALOG['REV-101'],
    REASON_CODE_CATALOG['REV-102'],
    REASON_CODE_CATALOG['REV-103'],
    REASON_CODE_CATALOG['REV-104'],
    REASON_CODE_CATALOG['REV-105'],
    REASON_CODE_CATALOG['REV-106'],
  ],
  deny: [
    REASON_CODE_CATALOG['DEN-201'],
    REASON_CODE_CATALOG['DEN-202'],
    REASON_CODE_CATALOG['DEN-203'],
    REASON_CODE_CATALOG['DEN-204'],
    REASON_CODE_CATALOG['DEN-205'],
    REASON_CODE_CATALOG['DEN-206'],
    REASON_CODE_CATALOG['DEN-207'],
    REASON_CODE_CATALOG['DEN-208'],
    REASON_CODE_CATALOG['DEN-209'],
    REASON_CODE_CATALOG['DEN-210'],
    REASON_CODE_CATALOG['DEN-211'],
  ],
  escalate: [
    REASON_CODE_CATALOG['ESC-301'],
    REASON_CODE_CATALOG['ESC-302'],
    REASON_CODE_CATALOG['ESC-303'],
    REASON_CODE_CATALOG['ESC-304'],
    REASON_CODE_CATALOG['ESC-305'],
    REASON_CODE_CATALOG['ESC-306'],
    REASON_CODE_CATALOG['ESC-307'],
    REASON_CODE_CATALOG['ESC-308'],
    REASON_CODE_CATALOG['ESC-309'],
  ],
};

export interface AuditLogEntry {
  decision_id: string;
  request_id: string;
  origin: 'server' | 'workspace';
  source: string;
  endpoint: string;
  scored_at: string;
  latency_ms: number | null;
  idempotency_key: string | null;
  routing_action: string | null;
  policy_thresholds?: {
    manual_review: number;
    deny: number;
  };
  decision: Decision;
  request: ReturnRequest;
}

