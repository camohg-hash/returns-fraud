import {
  DEFAULT_ABUSE_ALERT_ROUTING,
  DEFAULT_RULE_CONFIG,
  DEFECT_REASONS,
  MITIGATION_ACTION_METADATA,
  REASON_CODE_CATALOG,
  RETURN_REASONS,
  SIGNAL_METADATA,
  SUSPICIOUS_REASONS,
  resolveConditions,
} from './models.ts';
import {
  extractMachineLearningFeatures,
  hasExplicitMlRiskSignal,
  scoreMachineLearningFeatures,
} from './mlFeatures.ts';
import { sanitizeAndScanReturnRequest } from './promptSecurity.ts';
import type {
  AbuseAlertSeverity,
  AbuseTeamAlertRoute,
  AutomatedAbuseEnforcement,
  AutomatedMitigationRule,
  Decision,
  DecisionAction,
  GiftCardFraudAlert,
  GiftcardLoad,
  Item,
  MoneyOrderEvent,
  MoneyOrderFraudAlert,
  ReasonCode,
  ReasonCodeCategory,
  RefundReleaseGate,
  ReturnAbuseSignalName,
  ReturnRequest,
  RuleConfig,
  RuleEvaluation,
  Signal,
  SignalDomain,
  SignalName,
  SuspiciousFlagSeverity,
  TriggeredMitigationAction,
} from './models.ts';

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export function calculateReturnValue(items: Item[]): number {
  return items.reduce((sum, item) => {
    const qty = typeof item.quantity === 'number' && item.quantity > 0 ? item.quantity : 1;
    return sum + Number(item.unit_price || 0) * qty;
  }, 0);
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatReasonLabel(reason: string): string {
  return reason
    .split('_')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

export function formatActionLabel(action: DecisionAction): string {
  if (action === 'approve') return 'Approve';
  if (action === 'manual_review') return 'Manual Review';
  return 'Deny';
}

export function formatRefundGateLabel(gate: RefundReleaseGate): string {
  if (gate === 'release_instant') return 'Release Instant Refund';
  if (gate === 'hold_until_warehouse_qc') return 'Hold Until Warehouse QC';
  return 'Block Refund & Escalate';
}

export function formatFlagSeverityLabel(severity: SuspiciousFlagSeverity): string {
  if (severity === 'critical') return 'Critical';
  if (severity === 'high_risk') return 'High Risk';
  if (severity === 'suspicious') return 'Suspicious';
  return 'Not Flagged';
}

export function formatDomainLabel(domain: SignalDomain): string {
  if (domain === 'core') return 'Core Policy';
  if (domain === 'return_abuse') return 'Return Abuse';
  return 'Refund Fraud';
}

export function formatReasonCodeCategory(category: ReasonCodeCategory): string {
  if (category === 'approve') return 'Approve';
  if (category === 'review') return 'Review';
  if (category === 'deny') return 'Deny';
  return 'Escalate';
}

export function assignDecisionReasonCodes(params: {
  action: DecisionAction;
  riskScore: number;
  totalValue: number;
  recommendedRefundGate: RefundReleaseGate;
  signals: Signal[];
  highValueThreshold: number;
  automatedAbuseDeny?: boolean;
  amountCeilingHit?: boolean;
}): {
  reason_code: ReasonCode;
  escalation_code: ReasonCode | null;
  reason_codes: ReasonCode[];
} {
  const {
    action,
    riskScore,
    totalValue,
    recommendedRefundGate,
    signals,
    highValueThreshold,
    automatedAbuseDeny,
    amountCeilingHit,
  } = params;
  const triggered = new Set(signals.map((s) => s.name));
  const hasAnyGiftCardFraud =
    triggered.has('gift_card_unfunded_drain') ||
    triggered.has('gc_activated_then_voided') ||
    triggered.has('gc_pos_offline_load') ||
    triggered.has('gc_rapid_load_redeem') ||
    triggered.has('gc_excessive_manager_overrides') ||
    triggered.has('gc_shift_end_load') ||
    triggered.has('gc_threshold_structuring') ||
    triggered.has('gc_same_employee_collusion') ||
    triggered.has('gc_suspended_canceled_sale');
  const hasAnyMoneyOrderFraud =
    triggered.has('money_order_fraud') || triggered.has('money_order_structuring');

  let primary: ReasonCode;

  if (action === 'approve') {
    if (signals.length === 0) {
      primary = REASON_CODE_CATALOG['APR-001'];
    } else if (recommendedRefundGate === 'hold_until_warehouse_qc') {
      primary = REASON_CODE_CATALOG['APR-003'];
    } else {
      primary = REASON_CODE_CATALOG['APR-002'];
    }
  } else if (action === 'manual_review') {
    if (triggered.has('suspicious_reason')) {
      primary = REASON_CODE_CATALOG['REV-103'];
    } else if (
      hasAnyGiftCardFraud ||
      hasAnyMoneyOrderFraud ||
      triggered.has('stolen_goods_return') ||
      triggered.has('receipt_fraud') ||
      triggered.has('item_swap_detected') ||
      triggered.has('empty_box_return') ||
      triggered.has('refund_method_mismatch') ||
      triggered.has('ftid_carrier_anomaly') ||
      triggered.has('friendly_fraud_chargeback') ||
      triggered.has('instant_refund_abuse') ||
      triggered.has('promo_bundle_exploit') ||
      triggered.has('ml_feature_anomaly')
    ) {
      primary = REASON_CODE_CATALOG['REV-104'];
    } else if (
      triggered.has('frequent_returner') ||
      triggered.has('wardrobing_pattern') ||
      triggered.has('bracketing_abuse') ||
      triggered.has('policy_window_gaming') ||
      triggered.has('serial_returner_abuse') ||
      triggered.has('cross_account_ring')
    ) {
      primary = REASON_CODE_CATALOG['REV-102'];
    } else if (triggered.has('return_velocity') || triggered.has('new_account')) {
      primary = REASON_CODE_CATALOG['REV-105'];
    } else if (amountCeilingHit) {
      primary = REASON_CODE_CATALOG['REV-106'];
    } else {
      primary = REASON_CODE_CATALOG['REV-101'];
    }
  } else {
    // Deny
    if (hasAnyGiftCardFraud) {
      primary = REASON_CODE_CATALOG['DEN-210'];
    } else if (hasAnyMoneyOrderFraud) {
      primary = REASON_CODE_CATALOG['DEN-211'];
    } else if (triggered.has('stolen_goods_return')) {
      primary = REASON_CODE_CATALOG['DEN-207'];
    } else if (triggered.has('receipt_fraud')) {
      primary = REASON_CODE_CATALOG['DEN-208'];
    } else if (triggered.has('item_swap_detected')) {
      primary = REASON_CODE_CATALOG['DEN-209'];
    } else if (triggered.has('friendly_fraud_chargeback')) {
      primary = REASON_CODE_CATALOG['DEN-202'];
    } else if (triggered.has('ftid_carrier_anomaly') || triggered.has('empty_box_return')) {
      primary = REASON_CODE_CATALOG['DEN-203'];
    } else if (triggered.has('fraud_history')) {
      primary = REASON_CODE_CATALOG['DEN-201'];
    } else if (triggered.has('cross_account_ring')) {
      primary = REASON_CODE_CATALOG['DEN-204'];
    } else if (automatedAbuseDeny) {
      primary = REASON_CODE_CATALOG['DEN-206'];
    } else {
      primary = REASON_CODE_CATALOG['DEN-205'];
    }
  }

  let escalation: ReasonCode | null = null;
  if (recommendedRefundGate === 'block_and_escalate') {
    if (hasAnyGiftCardFraud) {
      escalation = REASON_CODE_CATALOG['ESC-307'];
    } else if (hasAnyMoneyOrderFraud) {
      escalation = REASON_CODE_CATALOG['ESC-308'];
    } else if (
      triggered.has('stolen_goods_return') ||
      triggered.has('receipt_fraud') ||
      triggered.has('item_swap_detected')
    ) {
      escalation = REASON_CODE_CATALOG['ESC-306'];
    } else if (triggered.has('friendly_fraud_chargeback')) {
      escalation = REASON_CODE_CATALOG['ESC-301'];
    } else if (triggered.has('ftid_carrier_anomaly') || triggered.has('empty_box_return')) {
      escalation = REASON_CODE_CATALOG['ESC-302'];
    } else if (triggered.has('cross_account_ring')) {
      escalation = REASON_CODE_CATALOG['ESC-303'];
    } else if (triggered.has('fraud_history')) {
      escalation = REASON_CODE_CATALOG['ESC-309'];
    } else if (totalValue >= highValueThreshold * 3 || riskScore >= 85) {
      escalation = REASON_CODE_CATALOG['ESC-304'];
    } else {
      escalation = REASON_CODE_CATALOG['ESC-304'];
    }
  }

  const reason_codes: ReasonCode[] = escalation ? [primary, escalation] : [primary];
  return { reason_code: primary, escalation_code: escalation, reason_codes };
}

export class ReturnsFraudAgent {
  public readonly config: RuleConfig;

  constructor(config: Partial<RuleConfig> = {}) {
    this.config = {
      ...DEFAULT_RULE_CONFIG,
      ...config,
      returnAbuseAutomation: {
        ...DEFAULT_RULE_CONFIG.returnAbuseAutomation,
        ...(config.returnAbuseAutomation ?? {}),
        autoDenySignals: config.returnAbuseAutomation?.autoDenySignals
          ? [...config.returnAbuseAutomation.autoDenySignals]
          : [...DEFAULT_RULE_CONFIG.returnAbuseAutomation.autoDenySignals],
      },
      abuseAlertRouting: {
        customerService: {
          ...DEFAULT_ABUSE_ALERT_ROUTING.customerService,
          ...(config.abuseAlertRouting?.customerService ?? {}),
          recipients: config.abuseAlertRouting?.customerService?.recipients
            ? [...config.abuseAlertRouting.customerService.recipients]
            : [...DEFAULT_ABUSE_ALERT_ROUTING.customerService.recipients],
          signals: config.abuseAlertRouting?.customerService?.signals
            ? [...config.abuseAlertRouting.customerService.signals]
            : [...DEFAULT_ABUSE_ALERT_ROUTING.customerService.signals],
        },
        fraudOperations: {
          ...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations,
          ...(config.abuseAlertRouting?.fraudOperations ?? {}),
          recipients: config.abuseAlertRouting?.fraudOperations?.recipients
            ? [...config.abuseAlertRouting.fraudOperations.recipients]
            : [...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations.recipients],
          signals: config.abuseAlertRouting?.fraudOperations?.signals
            ? [...config.abuseAlertRouting.fraudOperations.signals]
            : [...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations.signals],
        },
      },
      automatedMitigations: Array.isArray(config.automatedMitigations)
        ? config.automatedMitigations.map((r) => ({ ...r }))
        : DEFAULT_RULE_CONFIG.automatedMitigations.map((r) => ({ ...r })),
      weights: {
        ...DEFAULT_RULE_CONFIG.weights,
        ...(config.weights ?? {}),
      },
    };
  }

  public process(rawRequest: ReturnRequest): Decision {
    const securityScan = sanitizeAndScanReturnRequest(rawRequest);
    const request = securityScan.sanitizedRequest;
    const { customer, items, reason, opened, original_packaging } = request;
    const w = this.config.weights;
    const totalValue = calculateReturnValue(items);
    const orderDate = new Date(request.order_date);
    const returnDate = new Date(request.return_date);
    const accountCreated = new Date(customer.account_created);

    const evaluations: RuleEvaluation[] = [];
    const signals: Signal[] = [];
    const intakeNotes: string[] = [];

    const record = (
      name: RuleEvaluation['name'],
      points: number,
      maxPoints: number,
      detail: string
    ) => {
      const meta = SIGNAL_METADATA[name];
      const triggered = points > 0;
      evaluations.push({
        name,
        domain: meta.domain,
        label: meta.label,
        triggered,
        points,
        maxPoints,
        detail,
        triggerSummary: meta.triggerDescription,
      });
      if (triggered) {
        signals.push({ name, domain: meta.domain, points, detail });
      }
    };

    // =========================================================================
    // A. CORE 9 POLICY SIGNALS
    // =========================================================================

    // 1. fraud_history: 2+ prior flags -> 70 pts; 1 flag -> 10 pts
    const cond = resolveConditions(this.config);
    const flags = Math.max(0, Number(customer.prior_fraud_flags || 0));
    if (flags >= cond.fraudFlagsHighCount) {
      record(
        'fraud_history',
        w.fraudHistoryHigh,
        w.fraudHistoryHigh,
        `${flags} prior fraud flags on account (${cond.fraudFlagsHighCount}+ threshold)`
      );
    } else if (flags === 1) {
      record(
        'fraud_history',
        w.fraudHistorySingle,
        w.fraudHistoryHigh,
        `1 prior fraud flag on account`
      );
    } else {
      record('fraud_history', 0, w.fraudHistoryHigh, 'No prior fraud flags');
    }

    // 2. suspicious_reason: wardrobing, empty_box, counterfeit_swap -> 40 pts
    const normalizedReason = String(reason || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
    if (SUSPICIOUS_REASONS.has(normalizedReason)) {
      record(
        'suspicious_reason',
        w.suspiciousReason,
        w.suspiciousReason,
        `Reason "${normalizedReason}" matches known abuse pattern`
      );
    } else if (!(RETURN_REASONS as readonly string[]).includes(normalizedReason)) {
      // SCORE-10: a missing or unknown reason is NOT harmless; it counts as a mild risk (a quarter of the full points).
      record(
        'suspicious_reason',
        Math.round(w.suspiciousReason * 0.25),
        w.suspiciousReason,
        `Reason "${normalizedReason.slice(0, 40) || 'unspecified'}" is not a recognised reason (mild risk)`
      );
    } else {
      record(
        'suspicious_reason',
        0,
        w.suspiciousReason,
        `Reason "${normalizedReason}" is standard`
      );
    }

    // 3. frequent_returner: 50%+ return rate over 5+ orders -> 40 (80%+) or 20 (50-79%)
    const orders = Math.max(0, Number(customer.lifetime_orders || 0));
    const returnsCount = Math.max(0, Number(customer.lifetime_returns || 0));
    const returnRate = orders > 0 ? returnsCount / orders : 0;
    const ratePct = Math.round(returnRate * 100);
    if (orders >= cond.frequentReturnerMinOrders && returnRate >= cond.frequentReturnerHighRatePct / 100) {
      record(
        'frequent_returner',
        w.frequentReturnerHigh,
        w.frequentReturnerHigh,
        `${ratePct}% return rate (${returnsCount}/${orders} orders, ≥${cond.frequentReturnerHighRatePct}% tier)`
      );
    } else if (orders >= cond.frequentReturnerMinOrders && returnRate >= cond.frequentReturnerMediumRatePct / 100) {
      record(
        'frequent_returner',
        w.frequentReturnerMedium,
        w.frequentReturnerHigh,
        `${ratePct}% return rate (${returnsCount}/${orders} orders, ${cond.frequentReturnerMediumRatePct}–${cond.frequentReturnerHighRatePct - 1}% tier)`
      );
    } else {
      record(
        'frequent_returner',
        0,
        w.frequentReturnerHigh,
        orders < cond.frequentReturnerMinOrders
          ? `${orders} lifetime orders (minimum ${cond.frequentReturnerMinOrders} orders required)`
          : `${ratePct}% return rate (${returnsCount}/${orders} orders, below ${cond.frequentReturnerMediumRatePct}%)`
      );
    }

    // 4. high_value: >= $500 (10 pts), >= 3x ($1,500) (20 pts)
    const tripleThreshold = this.config.highValueThreshold * 3;
    if (totalValue >= tripleThreshold) {
      record(
        'high_value',
        w.highValueTriple,
        w.highValueTriple,
        `Return value ${formatCurrency(totalValue)} ≥ ${formatCurrency(tripleThreshold)} (3× threshold)`
      );
    } else if (totalValue >= this.config.highValueThreshold) {
      record(
        'high_value',
        w.highValueStandard,
        w.highValueTriple,
        `Return value ${formatCurrency(totalValue)} ≥ ${formatCurrency(this.config.highValueThreshold)}`
      );
    } else {
      record(
        'high_value',
        0,
        w.highValueTriple,
        `Return value ${formatCurrency(totalValue)} below ${formatCurrency(this.config.highValueThreshold)}`
      );
    }

    // 5. new_account: account < 7 days old with <= 2 orders -> 15 pts
    const accountAgeDays =
      Number.isFinite(returnDate.getTime()) && Number.isFinite(accountCreated.getTime())
        ? (returnDate.getTime() - accountCreated.getTime()) / MS_PER_DAY
        : 999;
    if (accountAgeDays < cond.newAccountMaxAgeDays && orders <= cond.newAccountMaxOrders) {
      const displayAge = Math.max(0, Math.round(accountAgeDays));
      record(
        'new_account',
        w.newAccount,
        w.newAccount,
        `Account ${displayAge}d old (<${cond.newAccountMaxAgeDays}d) with ${orders} lifetime order${orders === 1 ? '' : 's'}`
      );
    } else {
      const displayAge = Math.max(0, Math.round(accountAgeDays));
      record(
        'new_account',
        0,
        w.newAccount,
        `Account ${displayAge}d old with ${orders} lifetime orders`
      );
    }

    // 6. return_velocity: 3+ (12 pts) or 5+ (25 pts) returns in last 7 days
    const history = Array.isArray(request.history) ? request.history : [];
    const recentPrior = history.filter((entry) => {
      const entryDate = new Date(entry.return_date);
      if (!Number.isFinite(entryDate.getTime()) || !Number.isFinite(returnDate.getTime())) {
        return false;
      }
      const diffDays = (returnDate.getTime() - entryDate.getTime()) / MS_PER_DAY;
      return diffDays >= 0 && diffDays <= cond.velocityWindowDays;
    });
    const recentCount = recentPrior.length + 1;
    if (recentCount >= cond.velocityHighCount) {
      record(
        'return_velocity',
        w.returnVelocityHigh,
        w.returnVelocityHigh,
        `${recentCount} returns in ${cond.velocityWindowDays}-day window (${recentPrior.length} prior + current, ${cond.velocityHighCount}+ tier)`
      );
    } else if (recentCount >= cond.velocityMediumCount) {
      record(
        'return_velocity',
        w.returnVelocityMedium,
        w.returnVelocityHigh,
        `${recentCount} returns in ${cond.velocityWindowDays}-day window (${recentPrior.length} prior + current, ${cond.velocityMediumCount}+ tier)`
      );
    } else {
      record(
        'return_velocity',
        0,
        w.returnVelocityHigh,
        `${recentCount} return${recentCount === 1 ? '' : 's'} in last ${cond.velocityWindowDays} days (below ${cond.velocityMediumCount})`
      );
    }

    // 7. condition: missing packaging (10 pts) / opened defect claim (5 pts)
    if (!original_packaging) {
      record(
        'condition',
        w.conditionMissingPackaging,
        w.conditionMissingPackaging,
        'Missing original packaging'
      );
    } else if (opened && DEFECT_REASONS.has(normalizedReason)) {
      record(
        'condition',
        w.conditionOpenedDefect,
        w.conditionMissingPackaging,
        `Opened item returned with "${normalizedReason}" claim`
      );
    } else {
      record(
        'condition',
        0,
        w.conditionMissingPackaging,
        opened ? 'Opened with original packaging (non-defect reason)' : 'Unopened in original packaging'
      );
    }

    // 8. abuse_category: electronics, apparel, jewelry -> 5 pts
    const abuseCategorySet = new Set(cond.highAbuseCategories.map((c) => c.toLowerCase()));
    const matchedCategories = Array.from(
      new Set(
        items
          .map((item) => String(item.category || '').toLowerCase().trim())
          .filter((cat) => abuseCategorySet.has(cat))
      )
    );
    if (matchedCategories.length > 0) {
      record(
        'abuse_category',
        w.abuseCategory,
        w.abuseCategory,
        `High-abuse category: ${matchedCategories.join(', ')}`
      );
    } else {
      record('abuse_category', 0, w.abuseCategory, 'No high-abuse product categories');
    }

    // 9. serial_swap_risk: electronics >= $200 -> 5 pts + intake serial verification
    const serialRiskItems = items.filter(
      (item) =>
        String(item.category || '').toLowerCase().trim() === 'electronics' &&
        Number(item.unit_price || 0) >= this.config.serialSwapMinPrice
    );
    if (serialRiskItems.length > 0) {
      const skus = serialRiskItems.map((i) => i.sku).join(', ');
      record(
        'serial_swap_risk',
        w.serialSwapRisk,
        w.serialSwapRisk,
        `Electronics ≥ ${formatCurrency(this.config.serialSwapMinPrice)} (${skus}) — verify serial at intake`
      );
      intakeNotes.push(`Verify hardware serial number at intake for: ${skus}`);
    } else {
      record(
        'serial_swap_risk',
        0,
        w.serialSwapRisk,
        `No electronics items ≥ ${formatCurrency(this.config.serialSwapMinPrice)}`
      );
    }

    // =========================================================================
    // B. RETURN ABUSE DETECTION SIGNALS (4 SIGNALS)
    // =========================================================================

    // 10. wardrobing_pattern: tags removed or wear detected
    const tagsRemoved = Boolean(request.tags_removed);
    const wearDetected = Boolean(request.wear_detected);
    if (tagsRemoved || wearDetected) {
      const indicators = [
        tagsRemoved ? 'retail tags removed' : null,
        wearDetected ? 'signs of wear/usage detected' : null,
      ]
        .filter(Boolean)
        .join(' and ');
      record(
        'wardrobing_pattern',
        w.wardrobingPattern,
        w.wardrobingPattern,
        `Wardrobing indicator: ${indicators}`
      );
      intakeNotes.push('Inspect garment/item for wear, scent, or missing retail security tags.');
    } else {
      record('wardrobing_pattern', 0, w.wardrobingPattern, 'No wardrobing or wear indicators');
    }

    // 11. bracketing_abuse: 3+ size/color variants ordered together and returned
    const bracketCount = Math.max(0, Number(request.bracketing_variant_count || 0));
    if (bracketCount >= cond.bracketingMinVariants) {
      record(
        'bracketing_abuse',
        w.bracketingAbuse,
        w.bracketingAbuse,
        `${bracketCount} size/color variants returned from single order (bracketing ≥${cond.bracketingMinVariants})`
      );
    } else {
      record(
        'bracketing_abuse',
        0,
        w.bracketingAbuse,
        bracketCount > 0
          ? `${bracketCount} variant(s) on order (below ${cond.bracketingMinVariants}-variant threshold)`
          : 'No multi-variant bracketing detected'
      );
    }

    // 12. policy_window_gaming: return filed in final 3 days of policy window (while opened) or 2+ prior late returns
    const daysSinceOrder =
      Number.isFinite(returnDate.getTime()) && Number.isFinite(orderDate.getTime())
        ? Math.max(0, Math.round((returnDate.getTime() - orderDate.getTime()) / MS_PER_DAY))
        : 0;
    const policyWindow = Math.max(7, Number(request.policy_window_days || cond.defaultReturnWindowDays));
    const priorLate = Math.max(0, Number(customer.prior_late_returns || 0));
    const nearWindowEdge =
      (request.policy_window_days !== undefined || daysSinceOrder >= cond.defaultReturnWindowDays - cond.windowEdgeDays) &&
      opened &&
      daysSinceOrder >= policyWindow - cond.windowEdgeDays;

    if (nearWindowEdge || priorLate >= cond.lateReturnsCount) {
      record(
        'policy_window_gaming',
        w.policyWindowGaming,
        w.policyWindowGaming,
        priorLate >= cond.lateReturnsCount
          ? `${priorLate} prior policy-window edge/late returns on account`
          : `Opened item returned on day ${daysSinceOrder} of ${policyWindow}-day return window`
      );
    } else {
      record(
        'policy_window_gaming',
        0,
        w.policyWindowGaming,
        `Submitted ${daysSinceOrder}d after order (within normal policy window)`
      );
    }

    // 13. serial_returner_abuse: 6+ returns in 90 days or 3+ consecutive returned orders
    const returns90d = Math.max(0, Number(customer.returns_last_90_days || 0));
    const returnStreak = Math.max(0, Number(customer.serial_return_streak || 0));
    if (returns90d >= cond.serialReturns90dCount || returnStreak >= cond.serialStreakCount) {
      const parts = [
        returns90d >= cond.serialReturns90dCount ? `${returns90d} returns in last 90 days (≥${cond.serialReturns90dCount} threshold)` : null,
        returnStreak >= cond.serialStreakCount ? `${returnStreak} consecutive returned orders` : null,
      ]
        .filter(Boolean)
        .join('; ');
      record(
        'serial_returner_abuse',
        w.serialReturnerAbuse,
        w.serialReturnerAbuse,
        `Serial returner pattern: ${parts}`
      );
      intakeNotes.push('Flag account for serial-returner policy enforcement and restrict instant refunds.');
    } else {
      record(
        'serial_returner_abuse',
        0,
        w.serialReturnerAbuse,
        'No 90-day serial return cadence or streak detected'
      );
    }

    // 14. cross_account_ring: 2+ linked accounts OR cross-store abuse (3+ distinct stores in 30d / cross-store mismatch)
    const linkedAccounts = Math.max(0, Number(customer.linked_accounts_count || 0));
    const distinctStores30d = Math.max(0, Number(customer.distinct_stores_returned_30d || 0));
    const purchaseStore = String(request.purchase_store_id || '').trim();
    const returnStore = String(request.return_store_id || '').trim();
    const crossStoreFlag =
      Boolean(request.cross_store_mismatch) ||
      (purchaseStore && returnStore && purchaseStore.toLowerCase() !== returnStore.toLowerCase() && distinctStores30d >= 2);
    if (linkedAccounts >= cond.linkedAccountsCount || distinctStores30d >= cond.distinctStoresCount || crossStoreFlag) {
      const fpNote = customer.device_fingerprint ? ` (${customer.device_fingerprint})` : '';
      const storePair =
        purchaseStore && returnStore && purchaseStore !== returnStore
          ? ` (${purchaseStore} → ${returnStore})`
          : '';
      const parts = [
        linkedAccounts >= cond.linkedAccountsCount ? `${linkedAccounts} accounts linked via shared device/address${fpNote}` : null,
        distinctStores30d >= cond.distinctStoresCount ? `returns spread across ${distinctStores30d} distinct stores in 30d` : null,
        crossStoreFlag ? `cross-store return mismatch${storePair}` : null,
      ]
        .filter(Boolean)
        .join('; ');
      record(
        'cross_account_ring',
        w.crossAccountRing,
        w.crossAccountRing,
        parts
      );
      intakeNotes.push(
        `Cross-check linked accounts (${Math.max(linkedAccounts, 1)} profiles) and multi-store return activity before releasing credit.`
      );
    } else {
      record(
        'cross_account_ring',
        0,
        w.crossAccountRing,
        'No linked multi-account or cross-store abuse detected'
      );
    }

    // =========================================================================
    // C. RETAIL & REFUND FRAUD SIGNALS (9 SIGNALS)
    // =========================================================================

    // 15. stolen_goods_return: ORC theft alert, unmatched POS/order record without receipt, or stolen_merchandise reason
    const orcAlert = Boolean(request.orc_theft_alert);
    const unmatchedSale = Boolean(request.unmatched_purchase_record);
    const noReceipt = Boolean(request.no_receipt_return);
    const stolenReason = normalizedReason === 'stolen_merchandise';
    const stolenGoodsTriggered = orcAlert || (unmatchedSale && noReceipt) || stolenReason;
    if (stolenGoodsTriggered) {
      const parts = [
        orcAlert ? 'ORC / loss-prevention theft alert matched SKU/EPC' : null,
        unmatchedSale ? 'no matching POS or e-commerce purchase record found' : null,
        noReceipt ? 'no proof of purchase / receiptless return' : null,
        stolenReason ? 'flagged as suspected stolen merchandise' : null,
      ]
        .filter(Boolean)
        .join('; ');
      record(
        'stolen_goods_return',
        w.stolenGoodsReturn,
        w.stolenGoodsReturn,
        `Stolen goods indicator: ${parts}`
      );
      intakeNotes.push('Hold merchandise and escalate to Loss Prevention / ORC immediately; block cash or gift-card refund.');
    } else {
      record(
        'stolen_goods_return',
        0,
        w.stolenGoodsReturn,
        'Purchase record verified; no ORC or stolen-goods alert'
      );
    }

    // 16. receipt_fraud: tampered/forged receipt, duplicate receipt reuse (>=2), or high-risk receiptless payout
    const receiptTampered = Boolean(request.receipt_tampered);
    const dupReceiptCount = Math.max(0, Number(request.receipt_duplicate_count || 0));
    const origPay = String(request.original_payment_method || '').trim().toLowerCase();
    const reqRefund = String(request.refund_method || '').trim().toLowerCase();
    const forgedReason = normalizedReason === 'forged_receipt';
    const highRiskReceiptless =
      noReceipt &&
      (reqRefund === 'gift_card' || reqRefund === 'different_card' || totalValue >= 150);
    const receiptFraudTriggered =
      receiptTampered || dupReceiptCount >= 2 || highRiskReceiptless || forgedReason;
    if (receiptFraudTriggered) {
      const parts = [
        receiptTampered ? 'receipt barcode/price/store metadata tampering detected' : null,
        dupReceiptCount >= 2 ? `duplicate receipt reused ${dupReceiptCount} times` : null,
        highRiskReceiptless
          ? `receiptless return (${formatCurrency(totalValue)}) requesting ${reqRefund || 'unverified payout'}`
          : null,
        forgedReason ? 'flagged as forged receipt' : null,
      ]
        .filter(Boolean)
        .join('; ');
      record('receipt_fraud', w.receiptFraud, w.receiptFraud, `Receipt fraud: ${parts}`);
      intakeNotes.push('Verify original POS transaction ID and receipt barcode hash before approving tender.');
    } else {
      record('receipt_fraud', 0, w.receiptFraud, 'Receipt authenticity & uniqueness verified');
    }

    // 17. item_swap_detected: serial/IMEI mismatch or substituted/counterfeit/brick-in-box item
    const serialMismatch = Boolean(request.serial_mismatch);
    const counterfeitOrWrong = Boolean(request.counterfeit_or_wrong_item);
    const itemSwapTriggered = serialMismatch || counterfeitOrWrong;
    if (itemSwapTriggered) {
      const parts = [
        serialMismatch ? 'returned serial/IMEI does not match outbound fulfillment scan' : null,
        counterfeitOrWrong ? 'substituted, used, or counterfeit item detected at intake' : null,
      ]
        .filter(Boolean)
        .join('; ');
      record(
        'item_swap_detected',
        w.itemSwapDetected,
        w.itemSwapDetected,
        `Item swap confirmed: ${parts}`
      );
      intakeNotes.push('Quarantine returned unit for Loss Prevention inspection; retain unboxing photos and serial scan logs.');
    } else {
      record(
        'item_swap_detected',
        0,
        w.itemSwapDetected,
        'No item swap, serial mismatch, or counterfeit substitution detected'
      );
    }

    // 18. empty_box_return: confirmed empty box at dock/store or >=75% outbound-vs-return parcel weight loss
    const weightDelta = Math.max(0, Number(request.carrier_weight_discrepancy_pct || 0));
    const emptyBoxConfirmed = Boolean(request.empty_box_confirmed);
    const emptyBoxTriggered = emptyBoxConfirmed || weightDelta >= 75;
    if (emptyBoxTriggered) {
      const parts = [
        emptyBoxConfirmed ? 'empty box / missing contents confirmed at receiving inspection' : null,
        weightDelta >= 75 ? `${weightDelta}% outbound-vs-return parcel weight loss (empty-box signature)` : null,
      ]
        .filter(Boolean)
        .join('; ');
      record('empty_box_return', w.emptyBoxReturn, w.emptyBoxReturn, `Empty box return: ${parts}`);
      intakeNotes.push('Preserve carrier weight ticket and receiving dock photos; deny payout for missing merchandise.');
    } else {
      record('empty_box_return', 0, w.emptyBoxReturn, 'Return parcel contents & weight consistent with item');
    }

    // 19. refund_method_mismatch: refund requested to different instrument / gift card / alternate card
    if (origPay && reqRefund && origPay !== reqRefund) {
      record(
        'refund_method_mismatch',
        w.refundMethodMismatch,
        w.refundMethodMismatch,
        `Refund diversion: original "${origPay}" → requested "${reqRefund}"`
      );
      intakeNotes.push(`Restrict refund payout back to original payment rail (${origPay}).`);
    } else {
      record(
        'refund_method_mismatch',
        0,
        w.refundMethodMismatch,
        origPay
          ? `Refund matches original payment method (${origPay})`
          : 'Original payment rail verified'
      );
    }

    // 20. ftid_carrier_anomaly: Fake Tracking ID or >= 35% parcel weight discrepancy
    const ftidFlag = Boolean(request.ftid_scan_anomaly);
    if (ftidFlag || weightDelta >= 35) {
      const parts = [
        ftidFlag ? 'FTID carrier scan/address tampering detected' : null,
        weightDelta >= 35 ? `${weightDelta}% outbound-vs-return parcel weight discrepancy` : null,
      ]
        .filter(Boolean)
        .join('; ');
      record('ftid_carrier_anomaly', w.ftidCarrierAnomaly, w.ftidCarrierAnomaly, parts);
      intakeNotes.push('Hold refund for physical dock weighing and unboxing photo evidence (FTID alert).');
    } else {
      record(
        'ftid_carrier_anomaly',
        0,
        w.ftidCarrierAnomaly,
        weightDelta > 0
          ? `Carrier parcel weight variance ${weightDelta}% (within 35% tolerance)`
          : 'Carrier tracking & parcel weight nominal'
      );
    }

    // 16. friendly_fraud_chargeback: active bank chargeback overlapping RMA or prior chargebacks
    const activeDispute = Boolean(request.active_chargeback_dispute);
    const priorChargebacks = Math.max(0, Number(customer.prior_chargebacks || 0));
    if (activeDispute || priorChargebacks >= 1) {
      record(
        'friendly_fraud_chargeback',
        w.friendlyFraudChargeback,
        w.friendlyFraudChargeback,
        activeDispute
          ? `Active payment chargeback overlapping return request (double-dip risk)`
          : `${priorChargebacks} prior payment chargeback${priorChargebacks === 1 ? '' : 's'} on customer account`
      );
      intakeNotes.push('Freeze merchant refund immediately to prevent chargeback double-dip payout.');
    } else {
      record(
        'friendly_fraud_chargeback',
        0,
        w.friendlyFraudChargeback,
        'No active or prior chargeback disputes'
      );
    }

    // 17. instant_refund_abuse: instant scan refund requested without verified carrier drop or prior default
    const instantReq = Boolean(request.instant_refund_requested);
    const unverifiedDrop = request.carrier_verified_drop === false;
    const priorInstantDefaults = Math.max(0, Number(customer.prior_instant_refund_defaults || 0));
    if (instantReq && (unverifiedDrop || priorInstantDefaults >= 1)) {
      record(
        'instant_refund_abuse',
        w.instantRefundAbuse,
        w.instantRefundAbuse,
        priorInstantDefaults >= 1
          ? `Instant refund requested with ${priorInstantDefaults} prior unreturned instant-refund default(s)`
          : 'Instant scan-based refund requested without verified carrier drop-off scan'
      );
      intakeNotes.push('Disable instant refund; release funds only after warehouse receiving scan.');
    } else {
      record(
        'instant_refund_abuse',
        0,
        w.instantRefundAbuse,
        instantReq
          ? 'Instant refund requested with verified carrier handoff'
          : 'Standard post-inspection refund flow'
      );
    }

    // 18. promo_bundle_exploit: promo threshold or bundled free-item arbitrage
    if (request.promo_arbitrage_detected) {
      record(
        'promo_bundle_exploit',
        w.promoBundleExploit,
        w.promoBundleExploit,
        'Qualifying item returned while retaining promo discount, loyalty bonus, or free bundle item'
      );
      intakeNotes.push('Recalculate net refund after clawing back unreturned promotional discount/gift value.');
    } else {
      record('promo_bundle_exploit', 0, w.promoBundleExploit, 'No promotional or bundle arbitrage detected');
    }

    // 19. gift_card_unfunded_drain: card loaded -> no payment recorded -> card activated -> balance spent
    // Supports both flat gift_card_* flags and structured GiftcardLoad events
    const rawGcLoad = request.gift_card_load_event ?? request.GiftcardLoad;
    const rawGcLoadAmount = rawGcLoad
      ? Number(rawGcLoad.load_amount ?? rawGcLoad.load_amout ?? 0)
      : null;
    const gcEventLoadAmount =
      rawGcLoadAmount !== null && Number.isFinite(rawGcLoadAmount) && rawGcLoadAmount >= 0
        ? Number(rawGcLoadAmount.toFixed(2))
        : null;
    const rawGcTender = rawGcLoad ? Number(rawGcLoad.tender_amount ?? 0) : null;
    const gcEventTenderAmount =
      rawGcTender !== null && Number.isFinite(rawGcTender) && rawGcTender >= 0
        ? Number(rawGcTender.toFixed(2))
        : null;
    const gcActivationStatusStr =
      typeof rawGcLoad?.activation_status === 'string' && rawGcLoad.activation_status.trim()
        ? rawGcLoad.activation_status.trim()
        : null;
    const gcActivationLower = (gcActivationStatusStr ?? '').toLowerCase();

    const gcCardId =
      (typeof rawGcLoad?.card_number === 'string' && rawGcLoad.card_number.trim()
        ? rawGcLoad.card_number.trim()
        : null) ??
      (typeof request.gift_card_id === 'string' && request.gift_card_id.trim()
        ? request.gift_card_id.trim()
        : null);

    const gcLoaded =
      Boolean(request.gift_card_loaded) ||
      (gcEventLoadAmount !== null && gcEventLoadAmount > 0);
    const gcEventUnfunded =
      gcEventLoadAmount !== null &&
      gcEventLoadAmount > 0 &&
      gcEventTenderAmount !== null &&
      gcEventTenderAmount < gcEventLoadAmount;
    const gcEventFunded =
      gcEventLoadAmount !== null &&
      gcEventLoadAmount > 0 &&
      gcEventTenderAmount !== null &&
      gcEventTenderAmount >= gcEventLoadAmount;
    const gcNoPayment =
      request.gift_card_payment_recorded === false ||
      (request.gift_card_payment_recorded !== true && gcEventUnfunded);
    const gcPaymentRecorded =
      request.gift_card_payment_recorded === true ||
      (request.gift_card_payment_recorded !== false && gcEventFunded);
    const gcActivated =
      Boolean(request.gift_card_activated) ||
      ['activated', 'active', 'spent', 'drained', 'redeemed'].includes(gcActivationLower);
    const gcSpent =
      Boolean(request.gift_card_balance_spent) ||
      ['spent', 'drained', 'redeemed'].includes(gcActivationLower);

    const gcLoadedAmt =
      gcEventLoadAmount !== null && gcEventLoadAmount > 0
        ? gcEventLoadAmount
        : typeof request.gift_card_loaded_amount === 'number' &&
            Number.isFinite(request.gift_card_loaded_amount) &&
            request.gift_card_loaded_amount > 0
          ? Number(request.gift_card_loaded_amount.toFixed(2))
          : null;
    const gcSpentAmt =
      typeof request.gift_card_spent_amount === 'number' &&
      Number.isFinite(request.gift_card_spent_amount) &&
      request.gift_card_spent_amount > 0
        ? Number(request.gift_card_spent_amount.toFixed(2))
        : gcSpent && gcLoadedAmt !== null
          ? gcLoadedAmt
          : null;

    const gcReasonFlag = normalizedReason === 'gift_card_fraud';
    const gcUnfundedActivatedFlow = gcLoaded && gcNoPayment && gcActivated;
    const gcFullDrainFlow = gcUnfundedActivatedFlow && gcSpent;
    const giftCardFraudTriggered = gcUnfundedActivatedFlow || gcReasonFlag;

    let giftCardFraudAlert: GiftCardFraudAlert | null = null;
    if (giftCardFraudTriggered) {
      const cardTag = gcCardId ? `Card ${gcCardId}` : 'Gift card';
      const eventMetaParts = [
        rawGcLoad?.load_id ? `load=${rawGcLoad.load_id}` : null,
        rawGcLoad?.transaction_id ? `txn=${rawGcLoad.transaction_id}` : null,
        rawGcLoad?.employee_id ? `emp=${rawGcLoad.employee_id}` : null,
        rawGcLoad?.store_id ? `store=${rawGcLoad.store_id}` : null,
        gcEventTenderAmount !== null ? `tender=${formatCurrency(gcEventTenderAmount)}` : null,
        gcActivationStatusStr ? `status=${gcActivationStatusStr}` : null,
      ].filter(Boolean);
      const eventMetaTag = eventMetaParts.length > 0 ? ` [${eventMetaParts.join(', ')}]` : '';
      const amtTag =
        gcLoadedAmt !== null || gcSpentAmt !== null
          ? ` (${gcLoadedAmt !== null ? `loaded ${formatCurrency(gcLoadedAmt)}` : ''}${gcLoadedAmt !== null && gcSpentAmt !== null ? ', ' : ''}${gcSpentAmt !== null ? `spent ${formatCurrency(gcSpentAmt)}` : ''})`
          : '';
      const flowStages: string[] = [];
      if (gcLoaded || gcReasonFlag) flowStages.push('Card Loaded');
      if (gcNoPayment || gcReasonFlag) flowStages.push('No Payment Recorded');
      if (gcActivated || gcReasonFlag) flowStages.push('Card Activated');
      if (gcSpent) flowStages.push('Balance Spent');

      const chainText = flowStages.join(' → ');
      const detailText = gcFullDrainFlow
        ? `${cardTag}${amtTag}${eventMetaTag} followed unfunded drain flow: ${chainText}`
        : `${cardTag}${amtTag}${eventMetaTag} flagged for unfunded gift card fraud flow: ${chainText}`;

      record(
        'gift_card_unfunded_drain',
        w.giftCardUnfundedDrain,
        w.giftCardUnfundedDrain,
        detailText
      );

      giftCardFraudAlert = {
        alert_code: 'GC-ALERT-001',
        severity: gcSpent || gcReasonFlag ? 'critical' : 'high',
        card_id: gcCardId,
        card_loaded: gcLoaded || gcReasonFlag,
        payment_recorded: gcPaymentRecorded,
        card_activated: gcActivated || gcReasonFlag,
        balance_spent: gcSpent,
        loaded_amount: gcLoadedAmt,
        spent_amount: gcSpentAmt,
        flow_stages: flowStages,
        recommended_action:
          'Freeze gift card ledger immediately, void downstream redemption orders, block refund disbursement, and audit originating POS/API tender logs.',
        summary: `${detailText}. Escalate immediately to Fraud Operations [ESC-307].`,
      };

      intakeNotes.push(
        `CRITICAL GIFT CARD FRAUD ALERT [GC-ALERT-001 / ESC-307]: ${detailText}. Freeze card ledger, void downstream redemptions, and block payout.`
      );
    } else {
      record(
        'gift_card_unfunded_drain',
        0,
        w.giftCardUnfundedDrain,
        gcLoaded && gcPaymentRecorded
          ? `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} load matched recorded payment tender${gcEventTenderAmount !== null ? ` (${formatCurrency(gcEventTenderAmount)})` : ''}`
          : 'No unfunded gift card activation or balance drain detected'
      );
    }

    // 20. ml_feature_anomaly: 12-feature ML risk vector evaluation
    const mlFeatures = extractMachineLearningFeatures(request, totalValue);
    const mlAssessment = scoreMachineLearningFeatures(mlFeatures);
    const mlAnomalyTriggered =
      mlAssessment.ml_risk_score >= 65 && hasExplicitMlRiskSignal(mlFeatures);

    if (mlAnomalyTriggered) {
      const mlParts = [
        `ML score ${mlAssessment.ml_risk_score.toFixed(1)}/100 (p=${(mlAssessment.fraud_probability * 100).toFixed(1)}%)`,
        mlFeatures.payment_gap > 0 ? `payment_gap=${formatCurrency(mlFeatures.payment_gap)}` : null,
        mlFeatures.employee_override_flag ? 'employee_override' : null,
        mlFeatures.manager_override_flag ? 'manager_override' : null,
        mlFeatures.employee_risk_score >= 60 ? `emp_risk=${mlFeatures.employee_risk_score}` : null,
        mlFeatures.store_risk_score >= 60 ? `store_risk=${mlFeatures.store_risk_score}` : null,
        mlFeatures.redemption_delay <= 15 && mlFeatures.activation_flag
          ? `redemption_delay=${mlFeatures.redemption_delay}m`
          : null,
        `reg=${mlFeatures.register_id}`,
        `store=${mlFeatures.store_id}`,
      ]
        .filter(Boolean)
        .join(', ');
      record(
        'ml_feature_anomaly',
        w.mlFeatureAnomaly,
        w.mlFeatureAnomaly,
        `ML feature risk anomaly: ${mlParts}`
      );
      intakeNotes.push(
        `Rule-based estimate (${mlAssessment.model_version}, a fixed formula and not a trained model) flagged ${mlAssessment.risk_band.toUpperCase()} risk (${mlAssessment.ml_risk_score.toFixed(1)}/100) on register ${mlFeatures.register_id} / store ${mlFeatures.store_id}.`
      );
    } else {
      record(
        'ml_feature_anomaly',
        0,
        w.mlFeatureAnomaly,
        `ML risk score ${mlAssessment.ml_risk_score.toFixed(1)}/100 (payment_gap=${formatCurrency(mlFeatures.payment_gap)}, reg=${mlFeatures.register_id}, store=${mlFeatures.store_id})`
      );
    }

    // =========================================================================
    // D. POS & GIFT CARD OPERATIONAL / INSIDER FRAUD DETECTORS (8 SIGNALS)
    // =========================================================================
    const isGiftCardContext = Boolean(
      rawGcLoad ||
        gcLoaded ||
        gcActivated ||
        gcCardId ||
        normalizedReason === 'gift_card_fraud'
    );
    const gcOperationalStages: string[] = [];

    // 21. gc_activated_then_voided: Gift card activated but transaction voided afterward
    const gcActivatedThenVoided = Boolean(
      request.gift_card_activated_then_voided ||
        rawGcLoad?.transaction_voided_after_activation ||
        (isGiftCardContext &&
          gcActivated &&
          String(request.source_sale_status ?? rawGcLoad?.source_sale_status ?? '')
            .trim()
            .toLowerCase() === 'voided')
    );
    if (gcActivatedThenVoided) {
      gcOperationalStages.push('Activated Then Txn Voided');
      record(
        'gc_activated_then_voided',
        w.gcActivatedThenVoided,
        w.gcActivatedThenVoided,
        `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} activated at POS, then underlying load transaction was voided afterward`
      );
      intakeNotes.push(
        `CRITICAL POS VOID FRAUD: ${gcCardId ? `Card ${gcCardId}` : 'Gift card'} remained active after load transaction void — freeze card balance immediately.`
      );
    } else {
      record(
        'gc_activated_then_voided',
        0,
        w.gcActivatedThenVoided,
        'No post-activation transaction void detected'
      );
    }

    // 22. gc_pos_offline_load: Gift card loaded during POS offline mode
    const gcPosOfflineLoad = Boolean(
      (request.pos_offline_mode || rawGcLoad?.pos_offline_mode) &&
        (isGiftCardContext || mlFeatures.load_amount > 0)
    );
    if (gcPosOfflineLoad) {
      gcOperationalStages.push('Loaded in POS Offline Mode');
      record(
        'gc_pos_offline_load',
        w.gcPosOfflineLoad,
        w.gcPosOfflineLoad,
        `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} loaded (${formatCurrency(mlFeatures.load_amount)}) during POS offline mode on ${mlFeatures.register_id} (${mlFeatures.store_id})`
      );
      intakeNotes.push(
        `POS OFFLINE LOAD ALERT: Verify offline batch settlement & physical tender receipt for register ${mlFeatures.register_id} before honoring balance.`
      );
    } else {
      record(
        'gc_pos_offline_load',
        0,
        w.gcPosOfflineLoad,
        'POS terminal online during transaction'
      );
    }

    // 23. gc_rapid_load_redeem: Load-and-redeem within minutes (<= 15 min)
    const explicitDelayVal =
      request.redemption_delay ??
      request.ml_features?.redemption_delay ??
      rawGcLoad?.redemption_delay;
    const rapidDelayTriggered = Boolean(
      request.rapid_load_redeem ||
        (isGiftCardContext &&
          explicitDelayVal !== undefined &&
          Number.isFinite(Number(explicitDelayVal)) &&
          Number(explicitDelayVal) <= 15)
    );
    if (rapidDelayTriggered) {
      const delayMin = explicitDelayVal !== undefined ? Number(explicitDelayVal) : mlFeatures.redemption_delay;
      gcOperationalStages.push(`Rapid Load-to-Redeem (${delayMin}m)`);
      record(
        'gc_rapid_load_redeem',
        w.gcRapidLoadRedeem,
        w.gcRapidLoadRedeem,
        `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} loaded and redeemed within ${delayMin} min (≤15 min rapid-drain window)`
      );
      intakeNotes.push(
        `RAPID LOAD-AND-REDEEM ALERT: Card balance redeemed ${delayMin} min after load — audit POS & online redemption linkage.`
      );
    } else {
      record(
        'gc_rapid_load_redeem',
        0,
        w.gcRapidLoadRedeem,
        'No rapid load-and-redeem burst within 15 minutes'
      );
    }

    // 24. gc_excessive_manager_overrides: Excessive manager overrides (>= 3 in 24h)
    const mgrOverrideCount = Math.max(
      0,
      Math.round(
        Number(request.manager_override_count_24h ?? rawGcLoad?.manager_override_count_24h ?? 0)
      )
    );
    const excessiveMgrOverrides = Boolean(
      request.excessive_manager_overrides || mgrOverrideCount >= 3
    );
    if (excessiveMgrOverrides) {
      gcOperationalStages.push(
        mgrOverrideCount >= 3
          ? `Excessive Manager Overrides (${mgrOverrideCount} in 24h)`
          : 'Excessive Manager Overrides'
      );
      record(
        'gc_excessive_manager_overrides',
        w.gcExcessiveManagerOverrides,
        w.gcExcessiveManagerOverrides,
        mgrOverrideCount >= 3
          ? `${mgrOverrideCount} manager overrides recorded in 24h at ${mlFeatures.store_id} / ${mlFeatures.register_id} (≥3 threshold)`
          : `Excessive manager overrides flagged at ${mlFeatures.store_id} / ${mlFeatures.register_id}`
      );
      intakeNotes.push(
        `MANAGER OVERRIDE AUDIT: Review manager PIN/badge override logs for ${mlFeatures.store_id} (${mgrOverrideCount || 'multiple'} overrides in 24h).`
      );
    } else {
      record(
        'gc_excessive_manager_overrides',
        0,
        w.gcExcessiveManagerOverrides,
        mgrOverrideCount > 0
          ? `${mgrOverrideCount} manager override(s) in 24h (below 3-override threshold)`
          : 'No excessive manager overrides detected'
      );
    }

    // 25. gc_shift_end_load: Gift card loaded near shift end (<= 15 min before shift end)
    const minsBeforeShiftEndRaw =
      request.minutes_before_shift_end ?? rawGcLoad?.minutes_before_shift_end;
    const minsBeforeShiftEnd =
      minsBeforeShiftEndRaw !== undefined && Number.isFinite(Number(minsBeforeShiftEndRaw))
        ? Math.max(0, Number(minsBeforeShiftEndRaw))
        : null;
    const shiftEndLoadTriggered = Boolean(
      request.loaded_near_shift_end ||
        rawGcLoad?.loaded_near_shift_end ||
        (minsBeforeShiftEnd !== null && minsBeforeShiftEnd <= 15)
    );
    if (shiftEndLoadTriggered) {
      gcOperationalStages.push(
        minsBeforeShiftEnd !== null
          ? `Loaded ${minsBeforeShiftEnd}m Before Shift End`
          : 'Loaded Near Shift End'
      );
      record(
        'gc_shift_end_load',
        w.gcShiftEndLoad,
        w.gcShiftEndLoad,
        `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} loaded ${minsBeforeShiftEnd !== null ? `${minsBeforeShiftEnd} min before` : 'near'} cashier shift end (${rawGcLoad?.employee_id || 'POS cashier'} at ${mlFeatures.register_id})`
      );
      intakeNotes.push(
        `SHIFT-END LOAD FLAG: Cross-check closing drawer reconciliation and till variance for ${mlFeatures.register_id}.`
      );
    } else {
      record(
        'gc_shift_end_load',
        0,
        w.gcShiftEndLoad,
        'Load timestamp outside closing shift-end risk window'
      );
    }

    // 26. gc_threshold_structuring: Multiple cards loaded just below approval thresholds (>= 3 cards)
    const belowThresholdCount = Math.max(
      0,
      Math.round(
        Number(
          request.cards_loaded_below_threshold_count ??
            rawGcLoad?.cards_loaded_below_threshold_count ??
            0
        )
      )
    );
    const thresholdStructuringTriggered = Boolean(
      request.threshold_structuring_detected || belowThresholdCount >= 3
    );
    if (thresholdStructuringTriggered) {
      gcOperationalStages.push(
        belowThresholdCount >= 3
          ? `Threshold Structuring (${belowThresholdCount} Cards Below Limit)`
          : 'Threshold Structuring Detected'
      );
      record(
        'gc_threshold_structuring',
        w.gcThresholdStructuring,
        w.gcThresholdStructuring,
        belowThresholdCount >= 3
          ? `${belowThresholdCount} gift cards loaded just below manager approval threshold on ${mlFeatures.register_id} (${mlFeatures.store_id})`
          : `Multiple gift cards structured just below manager approval threshold at ${mlFeatures.store_id}`
      );
      intakeNotes.push(
        `STRUCTURING ALERT: Pull sequential gift card load ledger for ${mlFeatures.register_id} to aggregate split-tender/below-limit cards.`
      );
    } else {
      record(
        'gc_threshold_structuring',
        0,
        w.gcThresholdStructuring,
        belowThresholdCount > 0
          ? `${belowThresholdCount} card(s) below threshold (under 3-card structuring limit)`
          : 'No multi-card approval-threshold structuring detected'
      );
    }

    // 27. gc_same_employee_collusion: Same employee performing load, activation, redemption-related transactions
    const loadEmp = String(rawGcLoad?.employee_id ?? '').trim().toLowerCase();
    const actEmp = String(
      request.activation_employee_id ?? rawGcLoad?.activation_employee_id ?? ''
    )
      .trim()
      .toLowerCase();
    const redEmp = String(
      request.redemption_employee_id ?? rawGcLoad?.redemption_employee_id ?? ''
    )
      .trim()
      .toLowerCase();
    const matchedAllThreeEmp = Boolean(
      loadEmp && actEmp && redEmp && loadEmp === actEmp && loadEmp === redEmp
    );
    const matchedLoadAndRedeemEmp = Boolean(loadEmp && redEmp && loadEmp === redEmp);
    const sameEmployeeCollusionTriggered = Boolean(
      request.same_employee_full_lifecycle ||
        rawGcLoad?.same_employee_full_lifecycle ||
        matchedAllThreeEmp ||
        matchedLoadAndRedeemEmp
    );
    if (sameEmployeeCollusionTriggered) {
      const empLabel = rawGcLoad?.employee_id || request.redemption_employee_id || 'EMP-UNKNOWN';
      gcOperationalStages.push(`Same-Employee Lifecycle (${empLabel})`);
      record(
        'gc_same_employee_collusion',
        w.gcSameEmployeeCollusion,
        w.gcSameEmployeeCollusion,
        `Employee ${empLabel} performed load, activation, and redemption-related transactions on ${gcCardId ? `card ${gcCardId}` : 'gift card'} (segregation-of-duties breach)`
      );
      intakeNotes.push(
        `INSIDER SEGREGATION BREACH: Employee ${empLabel} executed full load → activation → redemption lifecycle; escalate to Asset Protection / HR.`
      );
    } else {
      record(
        'gc_same_employee_collusion',
        0,
        w.gcSameEmployeeCollusion,
        'No single-employee load/activation/redemption lifecycle overlap'
      );
    }

    // 28. gc_suspended_canceled_sale: Gift card balance created from suspended or canceled sales
    const saleStatusLower = String(
      request.source_sale_status ?? rawGcLoad?.source_sale_status ?? ''
    )
      .trim()
      .toLowerCase();
    const suspendedCanceledTriggered = Boolean(
      request.created_from_suspended_or_canceled_sale ||
        rawGcLoad?.created_from_suspended_or_canceled_sale ||
        saleStatusLower === 'suspended' ||
        saleStatusLower === 'canceled' ||
        saleStatusLower === 'cancelled'
    );
    if (suspendedCanceledTriggered) {
      const statusLabel =
        saleStatusLower === 'suspended'
          ? 'suspended sale'
          : saleStatusLower === 'canceled' || saleStatusLower === 'cancelled'
            ? 'canceled sale'
            : 'suspended/canceled sale';
      gcOperationalStages.push(`Balance From ${statusLabel}`);
      record(
        'gc_suspended_canceled_sale',
        w.gcSuspendedCanceledSale,
        w.gcSuspendedCanceledSale,
        `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} balance (${formatCurrency(mlFeatures.load_amount)}) materialized from a ${statusLabel} on ${mlFeatures.register_id}`
      );
      intakeNotes.push(
        `CRITICAL SUSPENDED/CANCELED SALE BALANCE: Freeze gift card created from ${statusLabel} and reconcile POS journal immediately.`
      );
    } else {
      record(
        'gc_suspended_canceled_sale',
        0,
        w.gcSuspendedCanceledSale,
        'Gift card balance backed by completed sale'
      );
    }

    const anyGcOperationalFraud = gcOperationalStages.length > 0;
    const criticalGcOperationalFraud =
      gcActivatedThenVoided ||
      suspendedCanceledTriggered ||
      sameEmployeeCollusionTriggered ||
      thresholdStructuringTriggered ||
      gcPosOfflineLoad;

    if (anyGcOperationalFraud) {
      if (giftCardFraudAlert) {
        giftCardFraudAlert = {
          ...giftCardFraudAlert,
          severity: 'critical',
          flow_stages: [...giftCardFraudAlert.flow_stages, ...gcOperationalStages],
          summary: `${giftCardFraudAlert.summary} POS indicators: ${gcOperationalStages.join(', ')}.`,
        };
      } else {
        giftCardFraudAlert = {
          alert_code: 'GC-ALERT-001',
          severity: criticalGcOperationalFraud ? 'critical' : 'high',
          card_id: gcCardId,
          card_loaded: gcLoaded || isGiftCardContext,
          payment_recorded: gcPaymentRecorded,
          card_activated: gcActivated,
          balance_spent: gcSpent,
          loaded_amount: gcLoadedAmt ?? (mlFeatures.load_amount > 0 ? mlFeatures.load_amount : null),
          spent_amount: gcSpentAmt,
          flow_stages: gcOperationalStages,
          recommended_action:
            'Freeze gift card balance, audit POS register void/offline/override journal, review employee CCTV & till reconciliation, and escalate to Asset Protection & Fraud Operations.',
          summary: `${gcCardId ? `Card ${gcCardId}` : 'Gift card'} triggered POS operational fraud detectors: ${gcOperationalStages.join(' → ')}. Escalate to Fraud Operations [ESC-307].`,
        };
      }
    }

    // 29. money_order_fraud: Counterfeit/altered instrument, duplicate serial double-cashing, voided/stopped, or unfunded issuance
    const rawMoEvent = request.money_order_event ?? request.MoneyOrderEvent ?? null;
    const moSerial =
      (rawMoEvent?.serial_number ?? request.money_order_serial)?.trim() || null;
    const moIssuer =
      (rawMoEvent?.issuer ?? request.money_order_issuer)?.trim() || null;
    const moFaceAmt =
      rawMoEvent && Number.isFinite(Number(rawMoEvent.face_amount))
        ? Math.max(0, Number(Number(rawMoEvent.face_amount).toFixed(2)))
        : request.money_order_amount !== undefined &&
            Number.isFinite(Number(request.money_order_amount))
          ? Math.max(0, Number(Number(request.money_order_amount).toFixed(2)))
          : null;
    const moTenderAmt =
      rawMoEvent && Number.isFinite(Number(rawMoEvent.tender_amount))
        ? Math.max(0, Number(Number(rawMoEvent.tender_amount).toFixed(2)))
        : request.money_order_tender_amount !== undefined &&
            Number.isFinite(Number(request.money_order_tender_amount))
          ? Math.max(0, Number(Number(request.money_order_tender_amount).toFixed(2)))
          : request.money_order_payment_recorded === false
            ? 0
            : moFaceAmt;
    const moPaymentGap =
      moFaceAmt !== null && moTenderAmt !== null
        ? Math.max(0, Number((moFaceAmt - moTenderAmt).toFixed(2)))
        : 0;
    const moStatusLower = String(rawMoEvent?.status ?? '')
      .trim()
      .toLowerCase();
    const moCounterfeit = Boolean(
      request.money_order_counterfeit_or_altered ||
        rawMoEvent?.counterfeit_or_altered ||
        rawMoEvent?.issuer_verified === false ||
        moStatusLower === 'counterfeit'
    );
    const moPresentmentCount = Math.max(
      Number(rawMoEvent?.presentment_count ?? 0),
      Number(request.money_order_presentment_count ?? 0)
    );
    const moDuplicateSerial = Boolean(
      request.money_order_duplicate_serial ||
        rawMoEvent?.duplicate_serial_detected ||
        moPresentmentCount >= 2
    );
    const moVoidedAfterIssuance = Boolean(
      request.money_order_voided_after_issuance ||
        rawMoEvent?.voided_after_issuance ||
        moStatusLower === 'voided' ||
        moStatusLower === 'stopped'
    );
    const moUnfunded = Boolean(
      moFaceAmt !== null &&
        moFaceAmt > 0 &&
        (request.money_order_payment_recorded === false || moPaymentGap > 0.01)
    );
    const moFraudReason = normalizedReason === 'money_order_fraud';
    const hasMoneyOrderContext = Boolean(
      rawMoEvent ||
        moSerial ||
        origPay === 'money_order' ||
        reqRefund === 'money_order' ||
        moFraudReason ||
        request.money_order_amount !== undefined
    );
    const moneyOrderFraudTriggered =
      moCounterfeit ||
      moDuplicateSerial ||
      moVoidedAfterIssuance ||
      moUnfunded ||
      moFraudReason;

    const moIndicators: string[] = [];
    const moFlowStages: string[] = [];

    if (moCounterfeit) {
      moIndicators.push('Counterfeit or altered instrument / failed issuer verification');
      moFlowStages.push('Counterfeit / Altered Instrument');
    }
    if (moDuplicateSerial) {
      moIndicators.push(
        moPresentmentCount >= 2
          ? `Duplicate serial presented ${moPresentmentCount}x (double-cashing)`
          : 'Duplicate money order serial detected across registers/stores'
      );
      moFlowStages.push(
        moPresentmentCount >= 2
          ? `Duplicate Serial (${moPresentmentCount}x)`
          : 'Duplicate Serial'
      );
    }
    if (moVoidedAfterIssuance) {
      moIndicators.push(
        moStatusLower === 'stopped'
          ? 'Stop-payment placed on money order instrument'
          : 'Money order voided after issuance while balance/merchandise claimed'
      );
      moFlowStages.push(
        moStatusLower === 'stopped' ? 'Stop-Payment Issued' : 'Voided After Issuance'
      );
    }
    if (moUnfunded) {
      moIndicators.push(
        `Unfunded issuance (face ${formatCurrency(moFaceAmt ?? 0)} vs tender ${formatCurrency(moTenderAmt ?? 0)}; gap ${formatCurrency(moPaymentGap)})`
      );
      moFlowStages.push(`Unfunded Issuance (-${formatCurrency(moPaymentGap)})`);
    }
    if (moFraudReason && moIndicators.length === 0) {
      moIndicators.push('Return explicitly flagged as money order fraud');
      moFlowStages.push('Money Order Fraud Flagged');
    }

    if (moneyOrderFraudTriggered) {
      record(
        'money_order_fraud',
        w.moneyOrderFraud,
        w.moneyOrderFraud,
        `MONEY ORDER FRAUD ALERT [MO-ALERT-001]: ${moSerial ? `Serial ${moSerial}` : 'Money order'}${moIssuer ? ` (${moIssuer})` : ''} — ${moIndicators.join('; ')}`
      );
      intakeNotes.push(
        `CRITICAL MONEY ORDER FRAUD ALERT [MO-ALERT-001]: ${moSerial ? `Serial ${moSerial}` : 'Instrument'} flagged (${moFlowStages.join(' → ')}). Refuse cash/merchandise release, verify directly with ${moIssuer ?? 'money order issuer'}, and escalate to Financial Crimes [ESC-308].`
      );
    } else {
      record(
        'money_order_fraud',
        0,
        w.moneyOrderFraud,
        hasMoneyOrderContext
          ? `${moSerial ? `Money order ${moSerial}` : 'Money order'} verified funded with unique serial and valid issuer status`
          : 'No counterfeit, duplicate, voided, or unfunded money order indicators'
      );
    }

    // 30. money_order_structuring: AML/BSA threshold structuring (3+ in 24h or >=2 totaling >=$2,500) or money-order-to-cash refund laundering
    const moStructuringCount24h = Math.max(
      Number(rawMoEvent?.structuring_count_24h ?? 0),
      Number(request.money_order_structuring_count_24h ?? 0)
    );
    const moCumulative24h = Math.max(
      Number(rawMoEvent?.cumulative_amount_24h ?? 0),
      Number(request.money_order_cumulative_24h ?? 0)
    );
    const moCashRefundDemanded = Boolean(
      request.money_order_cash_refund_demanded || rawMoEvent?.cash_refund_demanded
    );
    const moRedemptionDelay =
      rawMoEvent?.redemption_delay_minutes !== undefined
        ? Number(rawMoEvent.redemption_delay_minutes)
        : request.redemption_delay !== undefined && hasMoneyOrderContext
          ? Number(request.redemption_delay)
          : undefined;
    const moThresholdStructuring =
      moStructuringCount24h >= 3 ||
      (moStructuringCount24h >= 2 && moCumulative24h >= 2500);
    const moAlternateRailLaundering = Boolean(
      origPay === 'money_order' &&
        (reqRefund === 'bank_transfer' ||
          reqRefund === 'different_card' ||
          reqRefund === 'gift_card')
    );
    const moRapidCashOut = Boolean(
      hasMoneyOrderContext &&
        (moCashRefundDemanded ||
          moAlternateRailLaundering ||
          (moRedemptionDelay !== undefined &&
            moRedemptionDelay <= 15 &&
            (moFaceAmt ?? totalValue) >= 500))
    );
    const moneyOrderStructuringTriggered =
      moThresholdStructuring || moRapidCashOut;

    const moStructuringDetails: string[] = [];
    if (moThresholdStructuring) {
      const cumLabel =
        moCumulative24h > 0 ? ` totaling ${formatCurrency(moCumulative24h)}` : '';
      moStructuringDetails.push(
        `${moStructuringCount24h} money orders structured within 24h${cumLabel} below AML/BSA reporting threshold`
      );
      moIndicators.push(
        `AML/BSA structuring (${moStructuringCount24h} instruments in 24h${cumLabel})`
      );
      moFlowStages.push(`24h Structuring (${moStructuringCount24h}x)`);
    }
    if (moCashRefundDemanded) {
      moStructuringDetails.push(
        'cash refund demanded against money-order-funded purchase before clearinghouse settlement'
      );
      moIndicators.push('Cash refund demanded on money-order tender (cash-out laundering)');
      moFlowStages.push('Cash Refund Demanded');
    } else if (moAlternateRailLaundering) {
      moStructuringDetails.push(
        `money-order purchase diverted to alternate refund rail (${reqRefund})`
      );
      moIndicators.push(`Money-order refund diverted to ${reqRefund}`);
      moFlowStages.push(`Diverted to ${reqRefund}`);
    } else if (
      hasMoneyOrderContext &&
      moRedemptionDelay !== undefined &&
      moRedemptionDelay <= 15 &&
      (moFaceAmt ?? totalValue) >= 500
    ) {
      moStructuringDetails.push(
        `rapid money-order redemption/return within ${moRedemptionDelay} min (${formatCurrency(moFaceAmt ?? totalValue)})`
      );
      moIndicators.push(`Rapid money-order redemption (${moRedemptionDelay} min)`);
      moFlowStages.push(`Rapid Cash-Out (${moRedemptionDelay}m)`);
    }

    if (moneyOrderStructuringTriggered) {
      record(
        'money_order_structuring',
        w.moneyOrderStructuring,
        w.moneyOrderStructuring,
        `Money order structuring / laundering: ${moStructuringDetails.join('; ')}`
      );
      intakeNotes.push(
        `AML / MONEY ORDER STRUCTURING ALERT [MO-ALERT-001]: ${moStructuringDetails.join('; ')}. Block cash/alternate-rail payout and escalate to Financial Crimes / AML Compliance [ESC-308].`
      );
    } else {
      record(
        'money_order_structuring',
        0,
        w.moneyOrderStructuring,
        'No money order structuring or rapid cash-out laundering detected'
      );
    }

    let moneyOrderFraudAlert: MoneyOrderFraudAlert | null = null;
    if (moneyOrderFraudTriggered || moneyOrderStructuringTriggered) {
      moneyOrderFraudAlert = {
        alert_code: 'MO-ALERT-001',
        severity:
          moneyOrderFraudTriggered || moThresholdStructuring ? 'critical' : 'high',
        serial_number: moSerial,
        issuer: moIssuer,
        face_amount: moFaceAmt ?? (totalValue > 0 ? Number(totalValue.toFixed(2)) : null),
        tender_amount: moTenderAmt,
        payment_gap: moPaymentGap,
        indicators: moIndicators,
        flow_stages: moFlowStages,
        recommended_action:
          'Block cash/alternate-rail refund payout, quarantine physical money order instrument, verify serial & clearing status directly with issuer, aggregate 24h customer/terminal volume, and escalate to Financial Crimes / AML Compliance [ESC-308].',
        summary: `${moSerial ? `Money order ${moSerial}` : 'Money order'}${moIssuer ? ` (${moIssuer})` : ''} triggered fraud controls: ${moFlowStages.join(' → ')}. Escalate to Financial Crimes [ESC-308].`,
      };
    }

    if (!original_packaging) {
      intakeNotes.push('Inspect returned item completeness; original packaging not included.');
    }

    const domainScores: Record<SignalDomain, number> = {
      core: 0,
      return_abuse: 0,
      refund_fraud: 0,
    };
    for (const s of signals) {
      domainScores[s.domain] += s.points;
    }

    const rawScore = signals.reduce((sum, s) => sum + s.points, 0);
    const riskScore = Math.min(100, rawScore);

    let baseAction: DecisionAction = 'approve';
    if (riskScore >= this.config.denyThreshold) {
      baseAction = 'deny';
    } else if (riskScore >= this.config.manualReviewThreshold) {
      baseAction = 'manual_review';
    }

    let action: DecisionAction = baseAction;
    const autoCfg = this.config.returnAbuseAutomation;
    const triggeredAbuseSignals = signals
      .filter((s) => s.domain === 'return_abuse')
      .map((s) => s.name as ReturnAbuseSignalName);

    let automatedAbuseEnforcement: AutomatedAbuseEnforcement = {
      enabled: autoCfg.enabled,
      triggered: false,
      bypassed_manual_review: false,
      original_action: baseAction,
      enforced_action: action,
      matched_signals: triggeredAbuseSignals,
      summary: autoCfg.enabled
        ? 'No return abuse signals detected; standard policy applied.'
        : 'Automated return abuse enforcement is disabled.',
    };

    let automatedAbuseDeny = false;

    if (autoCfg.enabled && triggeredAbuseSignals.length > 0) {
      const instantDenySet = new Set(autoCfg.autoDenySignals);
      const hitInstantSignal = triggeredAbuseSignals.some((name) =>
        instantDenySet.has(name)
      );
      const meetsAbuseDenyThreshold =
        hitInstantSignal ||
        domainScores.return_abuse >= autoCfg.autoDenyMinAbusePoints ||
        riskScore >= autoCfg.autoDenyMinCompositeScore;

      if (meetsAbuseDenyThreshold) {
        // SCORE-01: automation never denies below the deny line. A return under the deny
        // threshold goes to a person (manual review); at or above it, it is denied.
        const reachesDenyLine = riskScore >= this.config.denyThreshold;
        if (reachesDenyLine) {
          action = 'deny';
          automatedAbuseDeny = true;
        } else if (action === 'approve') {
          action = 'manual_review';
        }
        automatedAbuseEnforcement = {
          enabled: true,
          triggered: true,
          bypassed_manual_review: false,
          original_action: baseAction,
          enforced_action: action,
          matched_signals: triggeredAbuseSignals,
          summary: reachesDenyLine
            ? `Confirmed automated return abuse denial (${triggeredAbuseSignals.join(', ')}); score ${riskScore} is at or above the deny line (${this.config.denyThreshold}).`
            : `Return abuse detected (${triggeredAbuseSignals.join(', ')}) but score ${riskScore} is below the deny line (${this.config.denyThreshold}); sent to manual review instead of auto-deny.`,
        };
        intakeNotes.push(
          reachesDenyLine
            ? `Automated return abuse enforcement: denied (${triggeredAbuseSignals.join(', ')}).`
            : `Automated return abuse enforcement: score below deny line, routed to manual review (${triggeredAbuseSignals.join(', ')}).`
        );
      } else if (baseAction === 'manual_review') {
        // SCORE-07: automation never approves a case that policy sent to manual review.
        automatedAbuseEnforcement = {
          enabled: true,
          triggered: true,
          bypassed_manual_review: false,
          original_action: baseAction,
          enforced_action: 'manual_review',
          matched_signals: triggeredAbuseSignals,
          summary: `Low-severity return abuse (${domainScores.return_abuse} pts) kept in manual review; automation does not approve review cases.`,
        };
      }
    }

    // Evaluate Automated Mitigation Actions (zero human intervention)
    const triggeredSignalSet = new Set(signals.map((s) => s.name));
    const automatedMitigations: TriggeredMitigationAction[] = [];
    let forceBlockGate = false;
    let forceQcHoldGate = false;

    const describeScenario = (rule: AutomatedMitigationRule): string => {
      if (rule.triggerType === 'signal' && rule.signal) {
        const meta = SIGNAL_METADATA[rule.signal];
        return `${meta ? meta.label : rule.signal} (risk ≥ ${rule.minRiskScore})`;
      }
      if (rule.triggerType === 'domain' && rule.domain) {
        return `${formatDomainLabel(rule.domain)} signals (risk ≥ ${rule.minRiskScore})`;
      }
      if (typeof rule.maxRiskScore === 'number') {
        return `Risk score ${rule.minRiskScore}–${rule.maxRiskScore}`;
      }
      return `Risk score ≥ ${rule.minRiskScore}`;
    };

    for (const rule of this.config.automatedMitigations) {
      if (!rule.enabled) continue;
      let matched = false;
      if (rule.triggerType === 'signal' && rule.signal) {
        matched = triggeredSignalSet.has(rule.signal) && riskScore >= rule.minRiskScore;
      } else if (rule.triggerType === 'domain' && rule.domain) {
        matched = domainScores[rule.domain] > 0 && riskScore >= rule.minRiskScore;
      } else if (rule.triggerType === 'risk_band') {
        const maxOk =
          typeof rule.maxRiskScore === 'number' ? riskScore <= rule.maxRiskScore : true;
        matched = riskScore >= rule.minRiskScore && maxOk;
      }
      if (!matched) continue;

      const meta = MITIGATION_ACTION_METADATA[rule.actionType];
      const bypassedManualReview = false;
      let executionDetail = meta.description;
      let restockingDelayDays: number | undefined;
      let partialRefundPct: number | undefined;
      let adjustedRefundAmount: number | undefined;

      if (rule.actionType === 'restocking_delay') {
        restockingDelayDays = Math.max(1, Math.min(60, Math.round(rule.restockingDelayDays ?? 5)));
        executionDetail = `Flagged automatically for ${restockingDelayDays}-day restocking & payout hold.`;
        forceQcHoldGate = true;
      } else if (rule.actionType === 'partial_refund') {
        partialRefundPct = Math.max(1, Math.min(99, Math.round(rule.partialRefundPct ?? 80)));
        adjustedRefundAmount = Number(((totalValue * partialRefundPct) / 100).toFixed(2));
        const feeAmount = Number((totalValue - adjustedRefundAmount).toFixed(2));
        executionDetail = `Applied ${partialRefundPct}% partial refund (${formatCurrency(adjustedRefundAmount)} payout; ${formatCurrency(feeAmount)} withheld).`;
        forceQcHoldGate = true;
      } else if (rule.actionType === 'store_credit_only') {
        executionDetail = `Converted ${formatCurrency(totalValue)} payout to non-transferable store credit.`;
        forceQcHoldGate = true;
      } else if (rule.actionType === 'require_warehouse_qc') {
        executionDetail = 'Enforced physical warehouse QC verification prior to refund release.';
        forceQcHoldGate = true;
      } else if (rule.actionType === 'restrict_original_rail') {
        const railLabel = origPay || 'original payment method';
        executionDetail = `Locked payout strictly to original payment rail (${railLabel}).`;
        forceQcHoldGate = true;
      } else if (rule.actionType === 'disable_instant_refund') {
        executionDetail = 'Revoked instant scan refund; payout deferred until warehouse receipt.';
        forceQcHoldGate = true;
      } else if (rule.actionType === 'block_and_auto_deny') {
        forceBlockGate = true;
        if (riskScore >= this.config.denyThreshold) {
          action = 'deny';
          executionDetail = 'Auto-denied return and blocked refund payout.';
        } else {
          // SCORE-01: below the deny line this goes to a person; payout stays blocked meanwhile.
          if (action === 'approve') action = 'manual_review';
          executionDetail = `Refund payout blocked; score ${riskScore} is below the deny line (${this.config.denyThreshold}), so the return goes to manual review instead of auto-deny.`;
        }
      }

      // SCORE-07: bypassManualReview no longer turns a manual-review case into an approval.

      automatedMitigations.push({
        rule_id: rule.id,
        rule_name: rule.name,
        action_type: rule.actionType,
        action_label: meta.label,
        scenario_summary: describeScenario(rule),
        execution_detail: executionDetail,
        bypassed_manual_review: bypassedManualReview,
        restocking_delay_days: restockingDelayDays,
        partial_refund_pct: partialRefundPct,
        adjusted_refund_amount: adjustedRefundAmount,
      });

      intakeNotes.push(`Automated mitigation [${rule.name}]: ${executionDetail}`);
    }

    if (securityScan.hasInjection) {
      const affectedFields = Array.from(new Set(securityScan.findings.map((f) => f.field))).join(', ');
      if (action === 'approve') {
        action = 'manual_review';
      }
      forceQcHoldGate = true;
      intakeNotes.push(
        `SECURITY ALERT [PROMPT-INJ]: Potential prompt-injection or invisible-text payload neutralized in field(s): ${affectedFields}. Treat return text strictly as untrusted data.`
      );
    }

    // SCORE-11: very large returns are never approved automatically (the ceiling is set per shop).
    const ceiling = this.config.alwaysReviewAbove;
    let amountCeilingHit = false;
    if (typeof ceiling === 'number' && ceiling > 0 && totalValue >= ceiling && action === 'approve') {
      action = 'manual_review';
      amountCeilingHit = true;
      forceQcHoldGate = true;
      intakeNotes.push(
        `Amount ceiling: return value ${formatCurrency(totalValue)} is at or above ${formatCurrency(ceiling)}, so it goes to manual review instead of automatic approval.`
      );
    }

    let recommendedRefundGate: RefundReleaseGate = 'release_instant';
    if (
      action === 'deny' ||
      activeDispute ||
      ftidFlag ||
      stolenGoodsTriggered ||
      receiptFraudTriggered ||
      itemSwapTriggered ||
      emptyBoxTriggered ||
      giftCardFraudTriggered ||
      criticalGcOperationalFraud ||
      moneyOrderFraudTriggered ||
      moneyOrderStructuringTriggered ||
      forceBlockGate ||
      (automatedAbuseDeny && autoCfg.autoBlockRefundPayout)
    ) {
      recommendedRefundGate = 'block_and_escalate';
    } else if (
      action === 'manual_review' ||
      forceQcHoldGate ||
      domainScores.refund_fraud > 0 ||
      domainScores.return_abuse > 0 ||
      serialRiskItems.length > 0
    ) {
      recommendedRefundGate = 'hold_until_warehouse_qc';
    }

    const { reason_code, escalation_code, reason_codes } = assignDecisionReasonCodes({
      action,
      riskScore,
      totalValue,
      recommendedRefundGate,
      signals,
      highValueThreshold: this.config.highValueThreshold,
      automatedAbuseDeny,
      amountCeilingHit,
    });

    // Route Abuse Alerts to Customer Service & Fraud Operations teams
    const abuseAlertRoutes: AbuseTeamAlertRoute[] = [];
    const routingCfg = this.config.abuseAlertRouting;
    const resolveSeverity = (): AbuseAlertSeverity => {
      if (
        action === 'deny' ||
        riskScore >= this.config.denyThreshold ||
        triggeredSignalSet.has('gift_card_unfunded_drain') ||
        triggeredSignalSet.has('gc_activated_then_voided') ||
        triggeredSignalSet.has('gc_suspended_canceled_sale') ||
        triggeredSignalSet.has('gc_same_employee_collusion') ||
        triggeredSignalSet.has('gc_threshold_structuring') ||
        triggeredSignalSet.has('gc_pos_offline_load') ||
        triggeredSignalSet.has('money_order_fraud') ||
        triggeredSignalSet.has('money_order_structuring') ||
        triggeredSignalSet.has('stolen_goods_return') ||
        triggeredSignalSet.has('receipt_fraud') ||
        triggeredSignalSet.has('item_swap_detected') ||
        triggeredSignalSet.has('empty_box_return') ||
        triggeredSignalSet.has('cross_account_ring') ||
        triggeredSignalSet.has('friendly_fraud_chargeback') ||
        triggeredSignalSet.has('ftid_carrier_anomaly')
      ) {
        return 'critical';
      }
      if (riskScore >= this.config.manualReviewThreshold || domainScores.return_abuse >= 20) {
        return 'high';
      }
      return 'medium';
    };

    const csCfg = routingCfg.customerService;
    if (csCfg.enabled && riskScore >= csCfg.minRiskScore) {
      const matchedCs = signals
        .map((s) => s.name)
        .filter((name) => csCfg.signals.includes(name));
      if (matchedCs.length > 0) {
        const severity = resolveSeverity();
        const labels = matchedCs.map((s) => SIGNAL_METADATA[s]?.label ?? s).join(', ');
        const guidance = triggeredSignalSet.has('gift_card_unfunded_drain')
          ? `GIFT CARD FRAUD ALERT [GC-ALERT-001]: Refuse replacement card or refund override (${reason_code.code}); card ${gcCardId ?? 'on file'} was loaded without payment, activated, and drained — escalate caller to Gift Card Fraud Desk.`
          : triggeredSignalSet.has('money_order_fraud') || triggeredSignalSet.has('money_order_structuring')
            ? `MONEY ORDER FRAUD ALERT [MO-ALERT-001]: Refuse cash refund or replacement tender (${reason_code.code}); money order ${moSerial ?? 'on file'} flagged for fraud/structuring — escalate caller to Financial Crimes Desk.`
            : action === 'deny'
              ? `Block manual goodwill refund override; use policy-enforcement response script (${reason_code.code}) if customer contacts support.`
              : `Flag support profile for return-policy coaching; verify condition and avoid issuing instant courtesy credit before warehouse QC.`;
        abuseAlertRoutes.push({
          team: 'customer_service',
          team_label: 'Customer Service',
          severity,
          channel: csCfg.channel,
          recipients: [...csCfg.recipients],
          matched_signals: matchedCs as SignalName[],
          playbook_guidance: guidance,
          summary: `Routed ${severity} abuse alert (${labels}) to Customer Service (${csCfg.channel}).`,
        });
      }
    }

    const foCfg = routingCfg.fraudOperations;
    if (foCfg.enabled && riskScore >= foCfg.minRiskScore) {
      const matchedFo = signals
        .map((s) => s.name)
        .filter((name) => foCfg.signals.includes(name));
      if (matchedFo.length > 0) {
        const severity = resolveSeverity();
        const labels = matchedFo.map((s) => SIGNAL_METADATA[s]?.label ?? s).join(', ');
        const guidance = triggeredSignalSet.has('gift_card_unfunded_drain')
          ? `CRITICAL GIFT CARD FRAUD ALERT [GC-ALERT-001 / ${escalation_code?.code ?? 'ESC-307'}]: Freeze gift card ${gcCardId ?? 'ledger'}, void redemption orders funded by unfunded load, block refund payout, and audit POS/API tender bypass.`
          : triggeredSignalSet.has('money_order_fraud') || triggeredSignalSet.has('money_order_structuring')
            ? `CRITICAL MONEY ORDER FRAUD ALERT [MO-ALERT-001 / ${escalation_code?.code ?? 'ESC-308'}]: Block cash/alternate-rail payout on ${moSerial ?? 'money order'}, verify instrument directly with ${moIssuer ?? 'issuer'}, audit 24h structuring activity, and refer to Financial Crimes / AML Compliance.`
            : triggeredSignalSet.has('stolen_goods_return') || triggeredSignalSet.has('receipt_fraud')
              ? `Escalate immediately to Loss Prevention / ORC (${escalation_code?.code ?? 'ESC-306'}); preserve POS logs, receipt hashes, and block cash/gift-card tender.`
              : triggeredSignalSet.has('item_swap_detected') || triggeredSignalSet.has('empty_box_return')
                ? `Quarantine returned parcel/unit, retain dock weight & serial scan evidence (${escalation_code?.code ?? 'ESC-302'}), and hold payout.`
                : triggeredSignalSet.has('cross_account_ring')
                  ? `Investigate linked accounts (${customer.linked_accounts_count ?? 1}+ profiles) and cross-store activity (${customer.distinct_stores_returned_30d ?? 1}+ stores) before releasing credit.`
                  : triggeredSignalSet.has('ftid_carrier_anomaly') || triggeredSignalSet.has('friendly_fraud_chargeback')
                    ? `Escalate to SIU/Disputes (${escalation_code?.code ?? 'ESC-304'}); preserve carrier weight logs and block merchant refund payout.`
                    : `Audit abuse telemetry (${labels}), confirm ${formatRefundGateLabel(recommendedRefundGate)}, and update account risk watchlist.`;
        abuseAlertRoutes.push({
          team: 'fraud_operations',
          team_label: 'Fraud Operations',
          severity,
          channel: foCfg.channel,
          recipients: [...foCfg.recipients],
          matched_signals: matchedFo as SignalName[],
          playbook_guidance: guidance,
          summary: `Routed ${severity} abuse alert (${labels}) to Fraud Operations (${foCfg.channel}).`,
        });
      }
    }

    if (abuseAlertRoutes.length > 0) {
      intakeNotes.push(
        `Abuse alerts routed to: ${abuseAlertRoutes.map((r) => `${r.team_label} (${r.channel})`).join(' & ')}.`
      );
    }

    // Determine suspicious return flagging status across all core, abuse, and retail/refund fraud detectors
    const CORE_SUSPICIOUS_SIGNALS = new Set<SignalName>([
      'fraud_history',
      'suspicious_reason',
      'frequent_returner',
      'return_velocity',
      'new_account',
    ]);
    const CRITICAL_FLAG_SIGNALS = new Set<SignalName>([
      'gift_card_unfunded_drain',
      'gc_activated_then_voided',
      'gc_pos_offline_load',
      'gc_rapid_load_redeem',
      'gc_excessive_manager_overrides',
      'gc_threshold_structuring',
      'gc_same_employee_collusion',
      'gc_suspended_canceled_sale',
      'money_order_fraud',
      'money_order_structuring',
      'stolen_goods_return',
      'receipt_fraud',
      'item_swap_detected',
      'empty_box_return',
      'friendly_fraud_chargeback',
      'ftid_carrier_anomaly',
      'cross_account_ring',
    ]);

    const suspiciousSignals = signals.filter(
      (s) =>
        s.domain === 'return_abuse' ||
        s.domain === 'refund_fraud' ||
        CORE_SUSPICIOUS_SIGNALS.has(s.name)
    );

    const flagged =
      action !== 'approve' ||
      riskScore >= this.config.manualReviewThreshold ||
      suspiciousSignals.length > 0 ||
      securityScan.hasInjection;

    let flagSeverity: SuspiciousFlagSeverity = 'none';
    if (flagged) {
      const hasCriticalSignal = signals.some((s) => CRITICAL_FLAG_SIGNALS.has(s.name));
      if (riskScore >= 80 || hasCriticalSignal) {
        flagSeverity = 'critical';
      } else if (action === 'deny' || riskScore >= this.config.denyThreshold) {
        flagSeverity = 'high_risk';
      } else {
        flagSeverity = 'suspicious';
      }
    }

    const flagSourceSignals = suspiciousSignals.length > 0 ? suspiciousSignals : signals;
    const flagReasons = flagged
      ? [
          ...(securityScan.hasInjection
            ? ['Adversarial prompt-injection payload neutralized']
            : []),
          ...[...flagSourceSignals]
            .sort((a, b) => b.points - a.points)
            .map((s) => `${SIGNAL_METADATA[s.name]?.label ?? s.name} (+${s.points})`),
        ]
      : [];

    const finalRiskScore = Number(riskScore.toFixed(1));
    const resolvedGiftcardLoad: GiftcardLoad | null =
      rawGcLoad || giftCardFraudTriggered || gcLoaded
        ? {
            load_id: rawGcLoad?.load_id?.trim() || `GCL-${request.request_id}`,
            card_number: gcCardId || 'GC-UNASSIGNED',
            transaction_id: rawGcLoad?.transaction_id?.trim() || `TXN-${request.request_id}`,
            employee_id: rawGcLoad?.employee_id?.trim() || 'EMP-UNKNOWN',
            store_id:
              rawGcLoad?.store_id?.trim() ||
              request.purchase_store_id?.trim() ||
              request.return_store_id?.trim() ||
              'STR-ONLINE',
            load_amount: gcLoadedAmt ?? Number(totalValue.toFixed(2)),
            load_timestamp:
              rawGcLoad?.load_timestamp?.trim() ||
              request.order_date ||
              request.return_date,
            tender_amount:
              gcEventTenderAmount !== null
                ? gcEventTenderAmount
                : gcPaymentRecorded
                  ? (gcLoadedAmt ?? Number(totalValue.toFixed(2)))
                  : 0,
            activation_status:
              gcActivationStatusStr ||
              (gcSpent ? 'spent' : gcActivated ? 'activated' : gcLoaded ? 'pending' : 'inactive'),
            risk_score: finalRiskScore,
            payment_gap: mlFeatures.payment_gap,
            activation_flag: mlFeatures.activation_flag,
            employee_override_flag: mlFeatures.employee_override_flag,
            manager_override_flag: mlFeatures.manager_override_flag,
            register_id: mlFeatures.register_id,
            redemption_delay: mlFeatures.redemption_delay,
            customer_id: mlFeatures.customer_id,
            employee_risk_score: mlFeatures.employee_risk_score,
            store_risk_score: mlFeatures.store_risk_score,
          }
        : null;

    if (giftCardFraudAlert && resolvedGiftcardLoad) {
      giftCardFraudAlert = {
        ...giftCardFraudAlert,
        gift_card_load: resolvedGiftcardLoad,
      };
    }

    const resolvedMoneyOrderEvent: MoneyOrderEvent | null =
      rawMoEvent || moneyOrderFraudTriggered || moneyOrderStructuringTriggered || moSerial !== null
        ? {
            order_event_id: rawMoEvent?.order_event_id?.trim() || `MOE-${request.request_id}`,
            serial_number: moSerial || 'MO-UNASSIGNED',
            issuer: moIssuer || 'Unspecified Issuer',
            transaction_id: rawMoEvent?.transaction_id?.trim() || `TXN-${request.request_id}`,
            employee_id: rawMoEvent?.employee_id?.trim() || 'EMP-UNKNOWN',
            store_id:
              rawMoEvent?.store_id?.trim() ||
              request.purchase_store_id?.trim() ||
              request.return_store_id?.trim() ||
              'STR-ONLINE',
            face_amount: moFaceAmt ?? Number(totalValue.toFixed(2)),
            tender_amount:
              moTenderAmt !== null ? moTenderAmt : Number(totalValue.toFixed(2)),
            issued_timestamp:
              rawMoEvent?.issued_timestamp?.trim() ||
              request.order_date ||
              request.return_date,
            status:
              rawMoEvent?.status ||
              (moCounterfeit
                ? 'counterfeit'
                : moVoidedAfterIssuance
                  ? 'voided'
                  : 'issued'),
            issuer_verified: rawMoEvent?.issuer_verified ?? !moCounterfeit,
            counterfeit_or_altered: moCounterfeit,
            duplicate_serial_detected: moDuplicateSerial,
            presentment_count: moPresentmentCount > 0 ? moPresentmentCount : 1,
            voided_after_issuance: moVoidedAfterIssuance,
            structuring_count_24h: moStructuringCount24h,
            cumulative_amount_24h: moCumulative24h,
            cash_refund_demanded: moCashRefundDemanded,
            ...(moRedemptionDelay !== undefined
              ? { redemption_delay_minutes: moRedemptionDelay }
              : {}),
            register_id: rawMoEvent?.register_id ?? request.register_id ?? 'REG-FIN-01',
            customer_id: rawMoEvent?.customer_id ?? request.customer.customer_id,
          }
        : null;

    if (moneyOrderFraudAlert && resolvedMoneyOrderEvent) {
      moneyOrderFraudAlert = {
        ...moneyOrderFraudAlert,
        money_order_event: resolvedMoneyOrderEvent,
      };
    }

    return {
      request_id: request.request_id,
      action,
      flagged,
      flag_severity: flagSeverity,
      flag_reasons: flagReasons,
      gift_card_fraud_alert: giftCardFraudAlert,
      gift_card_load_event: resolvedGiftcardLoad,
      money_order_fraud_alert: moneyOrderFraudAlert,
      money_order_event: resolvedMoneyOrderEvent,
      ml_features: mlFeatures,
      ml_assessment: mlAssessment,
      reason_code,
      escalation_code,
      reason_codes,
      automated_abuse_enforcement: automatedAbuseEnforcement,
      automated_mitigations: automatedMitigations,
      abuse_alert_routes: abuseAlertRoutes,
      risk_score: finalRiskScore,
      raw_score: rawScore,
      total_value: Number(totalValue.toFixed(2)),
      domain_scores: domainScores,
      recommended_refund_gate: recommendedRefundGate,
      signals,
      evaluations,
      intake_notes: intakeNotes,
    };
  }

  public processBatch(requests: ReturnRequest[]): {
    decisions: Decision[];
    summary: Record<DecisionAction, number>;
  } {
    const decisions = requests.map((req) => this.process(req));
    const summary: Record<DecisionAction, number> = {
      approve: 0,
      manual_review: 0,
      deny: 0,
    };
    for (const d of decisions) {
      summary[d.action] += 1;
    }
    return { decisions, summary };
  }
}

export function formatCliLine(decision: Decision): string {
  const actionTag = decision.action.toUpperCase().padEnd(13, ' ');
  const codeTag = decision.escalation_code
    ? `${decision.reason_code.code}/${decision.escalation_code.code}`
    : decision.reason_code.code;
  const scoreStr = decision.risk_score.toFixed(1).padStart(5, ' ');
  const valueStr = formatCurrency(decision.total_value);
  return `[${actionTag}] ${decision.request_id}  code=${codeTag}  risk=${scoreStr}  value=${valueStr}`;
}

export function formatCliBatch(
  decisions: Decision[],
  summary: Record<DecisionAction, number>
): string {
  const lines = decisions.map(formatCliLine);
  lines.push(
    `Summary: {'approve': ${summary.approve}, 'manual_review': ${summary.manual_review}, 'deny': ${summary.deny}}`
  );
  return lines.join('\n');
}
