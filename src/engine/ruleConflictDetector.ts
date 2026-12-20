import {
  DEFAULT_RULE_CONFIG,
  MITIGATION_ACTION_METADATA,
  SIGNAL_METADATA,
  type AutomatedMitigationRule,
  type MitigationActionType,
  type RuleConfig,
  type SignalName,
} from './models.ts';

export type RuleConflictSeverity = 'error' | 'warning';

export type RuleConflictCategory =
  | 'threshold_overlap'
  | 'price_overlap'
  | 'weight_inversion'
  | 'review_bypass'
  | 'automation_conflict'
  | 'mitigation_conflict';

export type ThresholdFieldKey =
  | 'manualReviewThreshold'
  | 'denyThreshold'
  | 'highValueThreshold'
  | 'serialSwapMinPrice';

export interface RuleConflict {
  id: string;
  severity: RuleConflictSeverity;
  category: RuleConflictCategory;
  title: string;
  detail: string;
  affectedThresholds: ThresholdFieldKey[];
  affectedSignals: SignalName[];
  affectedMitigationIds: string[];
  fixLabel?: string;
  resolve?: (config: RuleConfig) => RuleConfig;
}

export interface RuleConflictReport {
  conflicts: RuleConflict[];
  errorCount: number;
  warningCount: number;
  status: 'clean' | 'warning' | 'error';
  thresholdConflictMap: Partial<Record<ThresholdFieldKey, RuleConflictSeverity>>;
  signalConflictMap: Partial<
    Record<SignalName, { severity: RuleConflictSeverity; summary: string }>
  >;
  mitigationConflictMap: Record<
    string,
    { severity: RuleConflictSeverity; summary: string }
  >;
}

const SOFT_MITIGATION_ACTIONS: ReadonlySet<MitigationActionType> = new Set([
  'restocking_delay',
  'partial_refund',
  'store_credit_only',
  'require_warehouse_qc',
  'restrict_original_rail',
  'disable_instant_refund',
]);

const SIGNAL_WEIGHT_ENTRIES: ReadonlyArray<{
  signal: SignalName;
  weightKey: keyof RuleConfig['weights'];
  label: string;
  intentionallyInstantDeny?: boolean;
}> = [
  { signal: 'fraud_history', weightKey: 'fraudHistoryHigh', label: 'Fraud History (2+ flags)', intentionallyInstantDeny: true },
  { signal: 'fraud_history', weightKey: 'fraudHistorySingle', label: 'Fraud History (1 flag)' },
  { signal: 'suspicious_reason', weightKey: 'suspiciousReason', label: 'Suspicious Reason' },
  { signal: 'frequent_returner', weightKey: 'frequentReturnerHigh', label: 'Frequent Returner (≥80%)' },
  { signal: 'frequent_returner', weightKey: 'frequentReturnerMedium', label: 'Frequent Returner (50–79%)' },
  { signal: 'high_value', weightKey: 'highValueStandard', label: 'High Value (≥1×)' },
  { signal: 'high_value', weightKey: 'highValueTriple', label: 'High Value (≥3×)' },
  { signal: 'new_account', weightKey: 'newAccount', label: 'New Account' },
  { signal: 'return_velocity', weightKey: 'returnVelocityMedium', label: 'Return Velocity (3–4/7d)' },
  { signal: 'return_velocity', weightKey: 'returnVelocityHigh', label: 'Return Velocity (5+/7d)' },
  { signal: 'condition', weightKey: 'conditionMissingPackaging', label: 'Missing Packaging' },
  { signal: 'condition', weightKey: 'conditionOpenedDefect', label: 'Opened Defect' },
  { signal: 'abuse_category', weightKey: 'abuseCategory', label: 'Abuse Category' },
  { signal: 'serial_swap_risk', weightKey: 'serialSwapRisk', label: 'Serial Swap Risk' },
  { signal: 'wardrobing_pattern', weightKey: 'wardrobingPattern', label: 'Wardrobing Pattern' },
  { signal: 'bracketing_abuse', weightKey: 'bracketingAbuse', label: 'Bracketing Abuse' },
  { signal: 'policy_window_gaming', weightKey: 'policyWindowGaming', label: 'Policy Window Gaming' },
  { signal: 'serial_returner_abuse', weightKey: 'serialReturnerAbuse', label: 'Serial Returner Abuse' },
  { signal: 'cross_account_ring', weightKey: 'crossAccountRing', label: 'Cross-Account Ring' },
  { signal: 'stolen_goods_return', weightKey: 'stolenGoodsReturn', label: 'Stolen Goods Return' },
  { signal: 'receipt_fraud', weightKey: 'receiptFraud', label: 'Receipt Fraud' },
  { signal: 'item_swap_detected', weightKey: 'itemSwapDetected', label: 'Item Swap Detected' },
  { signal: 'empty_box_return', weightKey: 'emptyBoxReturn', label: 'Empty Box Return' },
  { signal: 'gift_card_unfunded_drain', weightKey: 'giftCardUnfundedDrain', label: 'Gift Card Unfunded Drain' },
  { signal: 'gc_activated_then_voided', weightKey: 'gcActivatedThenVoided', label: 'GC Activated Then Voided' },
  { signal: 'gc_pos_offline_load', weightKey: 'gcPosOfflineLoad', label: 'GC POS Offline Load' },
  { signal: 'gc_rapid_load_redeem', weightKey: 'gcRapidLoadRedeem', label: 'GC Rapid Load-Redeem' },
  { signal: 'gc_excessive_manager_overrides', weightKey: 'gcExcessiveManagerOverrides', label: 'GC Excessive Overrides' },
  { signal: 'gc_shift_end_load', weightKey: 'gcShiftEndLoad', label: 'GC Shift-End Load' },
  { signal: 'gc_threshold_structuring', weightKey: 'gcThresholdStructuring', label: 'GC Threshold Structuring' },
  { signal: 'gc_same_employee_collusion', weightKey: 'gcSameEmployeeCollusion', label: 'GC Employee Collusion' },
  { signal: 'gc_suspended_canceled_sale', weightKey: 'gcSuspendedCanceledSale', label: 'GC Suspended/Canceled' },
  { signal: 'money_order_fraud', weightKey: 'moneyOrderFraud', label: 'Money Order Fraud' },
  { signal: 'money_order_structuring', weightKey: 'moneyOrderStructuring', label: 'Money Order Structuring' },
  { signal: 'ml_feature_anomaly', weightKey: 'mlFeatureAnomaly', label: 'ML Feature Anomaly' },
  { signal: 'refund_method_mismatch', weightKey: 'refundMethodMismatch', label: 'Refund Method Mismatch' },
  { signal: 'ftid_carrier_anomaly', weightKey: 'ftidCarrierAnomaly', label: 'FTID Carrier Anomaly' },
  { signal: 'friendly_fraud_chargeback', weightKey: 'friendlyFraudChargeback', label: 'Friendly Fraud Chargeback' },
  { signal: 'instant_refund_abuse', weightKey: 'instantRefundAbuse', label: 'Instant Refund Abuse' },
  { signal: 'promo_bundle_exploit', weightKey: 'promoBundleExploit', label: 'Promo Bundle Exploit' },
];

const PRIMARY_WEIGHT_FOR_SIGNAL: Partial<Record<SignalName, keyof RuleConfig['weights']>> =
  SIGNAL_WEIGHT_ENTRIES.reduce<Partial<Record<SignalName, keyof RuleConfig['weights']>>>(
    (acc, entry) => {
      if (!acc[entry.signal]) {
        acc[entry.signal] = entry.weightKey;
      }
      return acc;
    },
    {}
  );

function mergeSeverity(
  current: RuleConflictSeverity | undefined,
  incoming: RuleConflictSeverity
): RuleConflictSeverity {
  if (current === 'error' || incoming === 'error') return 'error';
  return 'warning';
}

function mitigationRangesOverlap(a: AutomatedMitigationRule, b: AutomatedMitigationRule): boolean {
  const aMin = a.minRiskScore;
  const aMax = a.triggerType === 'risk_band' ? (a.maxRiskScore ?? 100) : 100;
  const bMin = b.minRiskScore;
  const bMax = b.triggerType === 'risk_band' ? (b.maxRiskScore ?? 100) : 100;
  return aMin <= bMax && bMin <= aMax;
}

function mitigationsShareTrigger(a: AutomatedMitigationRule, b: AutomatedMitigationRule): boolean {
  if (!mitigationRangesOverlap(a, b)) return false;
  if (a.triggerType === 'signal' && b.triggerType === 'signal') {
    return Boolean(a.signal && a.signal === b.signal);
  }
  if (a.triggerType === 'domain' && b.triggerType === 'domain') {
    return Boolean(a.domain && a.domain === b.domain);
  }
  if (a.triggerType === 'risk_band' && b.triggerType === 'risk_band') {
    return true;
  }
  if (a.triggerType === 'signal' && b.triggerType === 'domain' && a.signal && b.domain) {
    return SIGNAL_METADATA[a.signal]?.domain === b.domain;
  }
  if (b.triggerType === 'signal' && a.triggerType === 'domain' && b.signal && a.domain) {
    return SIGNAL_METADATA[b.signal]?.domain === a.domain;
  }
  return false;
}

function describeMitigationContradiction(
  a: AutomatedMitigationRule,
  b: AutomatedMitigationRule
): string | null {
  if (
    (a.actionType === 'block_and_auto_deny' && SOFT_MITIGATION_ACTIONS.has(b.actionType)) ||
    (b.actionType === 'block_and_auto_deny' && SOFT_MITIGATION_ACTIONS.has(a.actionType))
  ) {
    return `"${a.name}" (${MITIGATION_ACTION_METADATA[a.actionType].shortLabel}) contradicts "${b.name}" (${MITIGATION_ACTION_METADATA[b.actionType].shortLabel}) on the same trigger.`;
  }
  if (
    a.actionType === 'partial_refund' &&
    b.actionType === 'partial_refund' &&
    (a.partialRefundPct ?? 80) !== (b.partialRefundPct ?? 80)
  ) {
    return `Both "${a.name}" (${a.partialRefundPct ?? 80}%) and "${b.name}" (${b.partialRefundPct ?? 80}%) set conflicting partial refund percentages on the same trigger.`;
  }
  if (
    a.actionType === 'restocking_delay' &&
    b.actionType === 'restocking_delay' &&
    (a.restockingDelayDays ?? 5) !== (b.restockingDelayDays ?? 5)
  ) {
    return `Both "${a.name}" (${a.restockingDelayDays ?? 5}d) and "${b.name}" (${b.restockingDelayDays ?? 5}d) specify different restocking delay windows on the same trigger.`;
  }
  if (
    (a.actionType === 'store_credit_only' && b.actionType === 'restrict_original_rail') ||
    (b.actionType === 'store_credit_only' && a.actionType === 'restrict_original_rail')
  ) {
    return `"${a.name}" forces one payout rail while "${b.name}" forces an incompatible payout rail on the same trigger.`;
  }
  return null;
}

/**
 * Inspects active scoring thresholds, tiered signal weights, return abuse
 * automation settings, and automated mitigation rules for overlapping or
 * contradictory policy configurations.
 */
export function detectRuleConflicts(config: RuleConfig): RuleConflictReport {
  const conflicts: RuleConflict[] = [];

  // 1. Decision Threshold Overlap / Inversion / Narrow Review Band
  const reviewGap = config.denyThreshold - config.manualReviewThreshold;
  if (config.manualReviewThreshold >= config.denyThreshold) {
    conflicts.push({
      id: 'threshold-inversion',
      severity: 'error',
      category: 'threshold_overlap',
      title: 'Manual Review threshold overlaps or exceeds Deny threshold',
      detail: `Manual Review (${config.manualReviewThreshold}) ≥ Deny (${config.denyThreshold}). Because Deny is evaluated first, the Manual Review tier is completely unreachable and returns jump straight from Approve to Deny.`,
      affectedThresholds: ['manualReviewThreshold', 'denyThreshold'],
      affectedSignals: [],
      affectedMitigationIds: [],
      fixLabel: 'Restore Review Band',
      resolve: (curr) => {
        const nextDeny = Math.max(30, Math.min(90, curr.denyThreshold));
        const nextReview = Math.max(10, Math.min(nextDeny - 20, DEFAULT_RULE_CONFIG.manualReviewThreshold));
        return {
          ...curr,
          manualReviewThreshold: nextReview,
          denyThreshold: nextDeny,
        };
      },
    });
  } else if (reviewGap < 10) {
    conflicts.push({
      id: 'threshold-narrow-band',
      severity: 'warning',
      category: 'threshold_overlap',
      title: `Compressed Manual Review band (${reviewGap} pt spread)`,
      detail: `Manual Review (${config.manualReviewThreshold}) and Deny (${config.denyThreshold}) are only ${reviewGap} pts apart. A single minor signal (+10 pts) can skip analyst review and jump directly from Approve to Deny.`,
      affectedThresholds: ['manualReviewThreshold', 'denyThreshold'],
      affectedSignals: [],
      affectedMitigationIds: [],
      fixLabel: 'Widen Band to 20 pts',
      resolve: (curr) => {
        const nextDeny = Math.min(90, Math.max(curr.denyThreshold, curr.manualReviewThreshold + 20));
        const nextReview = Math.max(10, nextDeny - 20);
        return {
          ...curr,
          manualReviewThreshold: nextReview,
          denyThreshold: nextDeny,
        };
      },
    });
  }

  // 2. Extreme Boundary Thresholds
  if (config.manualReviewThreshold <= 5) {
    conflicts.push({
      id: 'threshold-approve-collapsed',
      severity: 'warning',
      category: 'threshold_overlap',
      title: 'Approve band collapsed (Manual Review ≤ 5 pts)',
      detail: `Setting Manual Review to ${config.manualReviewThreshold} pts causes nearly every 5-pt informational signal (such as category risk or opened defect) to divert routine returns out of auto-Approve.`,
      affectedThresholds: ['manualReviewThreshold'],
      affectedSignals: [],
      affectedMitigationIds: [],
      fixLabel: 'Set Review to 25',
      resolve: (curr) => ({
        ...curr,
        manualReviewThreshold: Math.min(25, Math.max(15, curr.denyThreshold - 15)),
      }),
    });
  }

  if (config.denyThreshold >= 95) {
    conflicts.push({
      id: 'threshold-deny-near-cap',
      severity: 'warning',
      category: 'threshold_overlap',
      title: 'Deny threshold near 100-pt score ceiling',
      detail: `Deny threshold (${config.denyThreshold}) is within ${100 - config.denyThreshold} pts of the hard 100-pt cap, preventing high-risk multi-signal fraud combinations from auto-denying.`,
      affectedThresholds: ['denyThreshold'],
      affectedSignals: [],
      affectedMitigationIds: [],
      fixLabel: 'Set Deny to 80',
      resolve: (curr) => ({
        ...curr,
        denyThreshold: Math.max(80, curr.manualReviewThreshold + 15),
      }),
    });
  }

  // 3. Monetary Threshold Overlap (Serial Swap Min Price vs High Value Threshold)
  if (config.serialSwapMinPrice >= config.highValueThreshold) {
    conflicts.push({
      id: 'price-threshold-inversion',
      severity: 'error',
      category: 'price_overlap',
      title: 'Serial Swap min price overlaps High Value threshold',
      detail: `Serial Swap Min Price ($${config.serialSwapMinPrice}) ≥ High Value Threshold ($${config.highValueThreshold}). Every electronics item qualifying for serial_swap_risk already unconditionally triggers high_value, causing redundant double-scoring.`,
      affectedThresholds: ['serialSwapMinPrice', 'highValueThreshold'],
      affectedSignals: ['serial_swap_risk', 'high_value'],
      affectedMitigationIds: [],
      fixLabel: 'Set Serial Min Below High Value',
      resolve: (curr) => ({
        ...curr,
        serialSwapMinPrice: Math.max(25, Math.round(curr.highValueThreshold * 0.4)),
      }),
    });
  }

  // 4. Tiered Signal Weight Inversions
  const tierPairs: Array<{
    id: string;
    signal: SignalName;
    lowKey: keyof RuleConfig['weights'];
    lowLabel: string;
    highKey: keyof RuleConfig['weights'];
    highLabel: string;
    severity: RuleConflictSeverity;
    strictGreaterOnly?: boolean;
  }> = [
    {
      id: 'tier-inversion-fraud-history',
      signal: 'fraud_history',
      lowKey: 'fraudHistorySingle',
      lowLabel: '1 prior flag',
      highKey: 'fraudHistoryHigh',
      highLabel: '2+ prior flags',
      severity: 'error',
    },
    {
      id: 'tier-inversion-frequent-returner',
      signal: 'frequent_returner',
      lowKey: 'frequentReturnerMedium',
      lowLabel: '50–79% return rate',
      highKey: 'frequentReturnerHigh',
      highLabel: '≥80% return rate',
      severity: 'error',
    },
    {
      id: 'tier-inversion-high-value',
      signal: 'high_value',
      lowKey: 'highValueStandard',
      lowLabel: '≥1× high-value',
      highKey: 'highValueTriple',
      highLabel: '≥3× high-value',
      severity: 'error',
    },
    {
      id: 'tier-inversion-return-velocity',
      signal: 'return_velocity',
      lowKey: 'returnVelocityMedium',
      lowLabel: '3–4 returns / 7d',
      highKey: 'returnVelocityHigh',
      highLabel: '5+ returns / 7d',
      severity: 'error',
    },
    {
      id: 'tier-inversion-condition',
      signal: 'condition',
      lowKey: 'conditionOpenedDefect',
      lowLabel: 'Opened defect',
      highKey: 'conditionMissingPackaging',
      highLabel: 'Missing packaging',
      severity: 'warning',
      strictGreaterOnly: true,
    },
  ];

  for (const pair of tierPairs) {
    const lowVal = config.weights[pair.lowKey];
    const highVal = config.weights[pair.highKey];
    if (lowVal === 0 && highVal === 0) continue;
    const isInverted = pair.strictGreaterOnly ? lowVal > highVal : lowVal >= highVal;
    if (isInverted) {
      conflicts.push({
        id: pair.id,
        severity: pair.severity,
        category: 'weight_inversion',
        title: `Inverted tier weights on ${SIGNAL_METADATA[pair.signal].label}`,
        detail: `${pair.lowLabel} (${lowVal} pts) is ${lowVal === highVal ? 'equal to' : 'higher than'} ${pair.highLabel} (${highVal} pts), contradicting progressive severity scoring.`,
        affectedThresholds: [],
        affectedSignals: [pair.signal],
        affectedMitigationIds: [],
        fixLabel: 'Restore Tier Order',
        resolve: (curr) => ({
          ...curr,
          weights: {
            ...curr.weights,
            [pair.lowKey]: DEFAULT_RULE_CONFIG.weights[pair.lowKey],
            [pair.highKey]: Math.max(
              DEFAULT_RULE_CONFIG.weights[pair.highKey],
              DEFAULT_RULE_CONFIG.weights[pair.lowKey] + 5
            ),
          },
        }),
      });
    }
  }

  // 5. Single Signal Weight >= Deny Threshold (Bypasses Manual Review)
  const bypassingSignals = SIGNAL_WEIGHT_ENTRIES.filter((entry) => {
    const pts = config.weights[entry.weightKey];
    if (pts <= 0) return false;
    if (entry.intentionallyInstantDeny && config.denyThreshold >= 50) return false;
    return pts >= config.denyThreshold;
  });

  if (bypassingSignals.length > 0) {
    const uniqueSignalNames = Array.from(new Set(bypassingSignals.map((s) => s.signal)));
    const sampleLabels = bypassingSignals
      .slice(0, 4)
      .map((s) => `${s.label} (${config.weights[s.weightKey]} pts)`)
      .join(', ');
    const extraCount = bypassingSignals.length > 4 ? ` +${bypassingSignals.length - 4} more` : '';
    const severity: RuleConflictSeverity = bypassingSignals.length >= 4 ? 'error' : 'warning';
    const maxNonExemptWeight = Math.max(
      ...bypassingSignals.map((s) => config.weights[s.weightKey])
    );

    conflicts.push({
      id: 'single-signal-bypasses-review',
      severity,
      category: 'review_bypass',
      title: `${bypassingSignals.length} standalone signal${bypassingSignals.length === 1 ? '' : 's'} bypass Manual Review`,
      detail: `${sampleLabels}${extraCount} each meet or exceed the Deny threshold (${config.denyThreshold} pts), triggering instant auto-Deny without analyst review.`,
      affectedThresholds: ['denyThreshold'],
      affectedSignals: uniqueSignalNames,
      affectedMitigationIds: [],
      fixLabel:
        maxNonExemptWeight <= 80
          ? `Raise Deny to ${Math.min(90, maxNonExemptWeight + 5)}`
          : 'Cap Signal Weights',
      resolve: (curr) => {
        if (maxNonExemptWeight <= 80) {
          const nextDeny = Math.min(90, maxNonExemptWeight + 5);
          return {
            ...curr,
            denyThreshold: nextDeny,
            manualReviewThreshold: Math.min(curr.manualReviewThreshold, nextDeny - 15),
          };
        }
        const cappedWeights = { ...curr.weights };
        const cap = Math.max(10, curr.denyThreshold - 5);
        for (const item of bypassingSignals) {
          cappedWeights[item.weightKey] = Math.min(cappedWeights[item.weightKey], cap);
        }
        return {
          ...curr,
          weights: cappedWeights,
        };
      },
    });
  }

  // 6. Automated Return Abuse Enforcement vs. Decision Thresholds
  if (config.returnAbuseAutomation.enabled) {
    const autoFloor = config.returnAbuseAutomation.autoDenyMinCompositeScore;
    if (autoFloor < config.manualReviewThreshold) {
      conflicts.push({
        id: 'abuse-auto-below-review',
        severity: 'error',
        category: 'automation_conflict',
        title: 'Return Abuse floor sits inside the Approve band',
        detail: `Automated Return Abuse composite floor (${autoFloor} pts) is lower than Manual Review (${config.manualReviewThreshold} pts), so returns that fall inside the Approve band are pulled into manual review whenever an abuse signal fires (they are never auto-denied below the Deny threshold).`,
        affectedThresholds: ['manualReviewThreshold'],
        affectedSignals: [...config.returnAbuseAutomation.autoDenySignals],
        affectedMitigationIds: [],
        fixLabel: 'Align Floor to Review',
        resolve: (curr) => ({
          ...curr,
          returnAbuseAutomation: {
            ...curr.returnAbuseAutomation,
            autoDenyMinCompositeScore: curr.manualReviewThreshold,
          },
        }),
      });
    } else if (autoFloor > config.denyThreshold) {
      conflicts.push({
        id: 'abuse-auto-above-deny',
        severity: 'warning',
        category: 'automation_conflict',
        title: 'Return Abuse composite floor exceeds Deny threshold',
        detail: `Automated Return Abuse composite floor (${autoFloor} pts) is above standard Deny (${config.denyThreshold} pts), making the abuse composite threshold redundant.`,
        affectedThresholds: ['denyThreshold'],
        affectedSignals: [...config.returnAbuseAutomation.autoDenySignals],
        affectedMitigationIds: [],
        fixLabel: 'Align Floor to Review',
        resolve: (curr) => ({
          ...curr,
          returnAbuseAutomation: {
            ...curr.returnAbuseAutomation,
            autoDenyMinCompositeScore: Math.min(curr.manualReviewThreshold, curr.denyThreshold),
          },
        }),
      });
    }

    const zeroWeightAutoSignals = config.returnAbuseAutomation.autoDenySignals.filter((sig) => {
      const key = PRIMARY_WEIGHT_FOR_SIGNAL[sig];
      return key ? config.weights[key] === 0 : false;
    });

    if (zeroWeightAutoSignals.length > 0) {
      conflicts.push({
        id: 'abuse-auto-zero-weight-signal',
        severity: 'warning',
        category: 'automation_conflict',
        title: 'Instant-deny abuse signal has 0-pt weight',
        detail: `${zeroWeightAutoSignals.map((s) => SIGNAL_METADATA[s].label).join(', ')} is listed in Return Abuse auto-deny signals while its scoring weight is disabled (0 pts).`,
        affectedThresholds: [],
        affectedSignals: zeroWeightAutoSignals,
        affectedMitigationIds: [],
        fixLabel: 'Restore Signal Weights',
        resolve: (curr) => {
          const nextWeights = { ...curr.weights };
          for (const sig of zeroWeightAutoSignals) {
            const key = PRIMARY_WEIGHT_FOR_SIGNAL[sig];
            if (key) {
              nextWeights[key] = DEFAULT_RULE_CONFIG.weights[key];
            }
          }
          return { ...curr, weights: nextWeights };
        },
      });
    }
  }

  // 7. Automated Mitigation Rules vs. Thresholds & Pairwise Overlaps
  const enabledMitigations = config.automatedMitigations.filter((r) => r.enabled);

  for (const rule of enabledMitigations) {
    if (
      rule.triggerType === 'risk_band' &&
      rule.maxRiskScore !== undefined &&
      rule.maxRiskScore < rule.minRiskScore
    ) {
      conflicts.push({
        id: `mitigation-inverted-band-${rule.id}`,
        severity: 'error',
        category: 'mitigation_conflict',
        title: `Inverted risk band on "${rule.name}"`,
        detail: `Min risk score (${rule.minRiskScore}) exceeds Max risk score (${rule.maxRiskScore}), so this mitigation rule can never fire.`,
        affectedThresholds: [],
        affectedSignals: [],
        affectedMitigationIds: [rule.id],
        fixLabel: 'Swap Min/Max',
        resolve: (curr) => ({
          ...curr,
          automatedMitigations: curr.automatedMitigations.map((m) =>
            m.id === rule.id
              ? {
                  ...m,
                  minRiskScore: Math.min(m.minRiskScore, m.maxRiskScore ?? 100),
                  maxRiskScore: Math.max(m.minRiskScore, m.maxRiskScore ?? 100),
                }
              : m
          ),
        }),
      });
    }

    if (SOFT_MITIGATION_ACTIONS.has(rule.actionType) && rule.minRiskScore >= config.denyThreshold) {
      conflicts.push({
        id: `mitigation-above-deny-${rule.id}`,
        severity: 'error',
        category: 'mitigation_conflict',
        title: `Payout mitigation "${rule.name}" triggers at or above Deny threshold`,
        detail: `Rule activates at risk ≥ ${rule.minRiskScore}, which is already at or above the Deny threshold (${config.denyThreshold}). Applying ${MITIGATION_ACTION_METADATA[rule.actionType].shortLabel} contradicts an auto-Deny decision.`,
        affectedThresholds: ['denyThreshold'],
        affectedSignals: rule.triggerType === 'signal' && rule.signal ? [rule.signal] : [],
        affectedMitigationIds: [rule.id],
        fixLabel: 'Lower Min Risk',
        resolve: (curr) => ({
          ...curr,
          automatedMitigations: curr.automatedMitigations.map((m) =>
            m.id === rule.id
              ? {
                  ...m,
                  minRiskScore: Math.max(10, Math.min(curr.manualReviewThreshold, curr.denyThreshold - 15)),
                }
              : m
          ),
        }),
      });
    }

    if (rule.triggerType === 'signal' && rule.signal) {
      const weightKey = PRIMARY_WEIGHT_FOR_SIGNAL[rule.signal];
      if (weightKey && config.weights[weightKey] === 0) {
        conflicts.push({
          id: `mitigation-zero-weight-${rule.id}`,
          severity: 'warning',
          category: 'mitigation_conflict',
          title: `Mitigation "${rule.name}" targets a 0-pt signal`,
          detail: `Target signal ${SIGNAL_METADATA[rule.signal].label} currently has a 0-pt weight, so this mitigation rule may not accumulate enough score to trigger.`,
          affectedThresholds: [],
          affectedSignals: [rule.signal],
          affectedMitigationIds: [rule.id],
          fixLabel: 'Restore Signal Weight',
          resolve: (curr) => ({
            ...curr,
            weights: {
              ...curr.weights,
              [weightKey]: DEFAULT_RULE_CONFIG.weights[weightKey],
            },
          }),
        });
      }
    }
  }

  for (let i = 0; i < enabledMitigations.length; i += 1) {
    for (let j = i + 1; j < enabledMitigations.length; j += 1) {
      const a = enabledMitigations[i];
      const b = enabledMitigations[j];
      if (!mitigationsShareTrigger(a, b)) continue;
      const contradiction = describeMitigationContradiction(a, b);
      if (!contradiction) continue;

      const sharedSignals: SignalName[] = [];
      if (a.triggerType === 'signal' && a.signal) sharedSignals.push(a.signal);
      if (b.triggerType === 'signal' && b.signal && !sharedSignals.includes(b.signal)) {
        sharedSignals.push(b.signal);
      }

      conflicts.push({
        id: `mitigation-overlap-${a.id}-${b.id}`,
        severity: 'error',
        category: 'mitigation_conflict',
        title: 'Contradictory automated mitigation rules overlap',
        detail: contradiction,
        affectedThresholds: [],
        affectedSignals: sharedSignals,
        affectedMitigationIds: [a.id, b.id],
        fixLabel: `Pause "${b.name}"`,
        resolve: (curr) => ({
          ...curr,
          automatedMitigations: curr.automatedMitigations.map((m) =>
            m.id === b.id ? { ...m, enabled: false } : m
          ),
        }),
      });
    }
  }

  // Sort errors before warnings for crisp visual hierarchy
  conflicts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    return 0;
  });

  const thresholdConflictMap: Partial<Record<ThresholdFieldKey, RuleConflictSeverity>> = {};
  const signalConflictMap: Partial<
    Record<SignalName, { severity: RuleConflictSeverity; summary: string }>
  > = {};
  const mitigationConflictMap: Record<
    string,
    { severity: RuleConflictSeverity; summary: string }
  > = {};

  for (const conflict of conflicts) {
    for (const key of conflict.affectedThresholds) {
      thresholdConflictMap[key] = mergeSeverity(thresholdConflictMap[key], conflict.severity);
    }
    for (const sig of conflict.affectedSignals) {
      const existing = signalConflictMap[sig];
      if (!existing || (existing.severity !== 'error' && conflict.severity === 'error')) {
        signalConflictMap[sig] = {
          severity: mergeSeverity(existing?.severity, conflict.severity),
          summary: conflict.title,
        };
      }
    }
    for (const mitId of conflict.affectedMitigationIds) {
      const existing = mitigationConflictMap[mitId];
      if (!existing || (existing.severity !== 'error' && conflict.severity === 'error')) {
        mitigationConflictMap[mitId] = {
          severity: mergeSeverity(existing?.severity, conflict.severity),
          summary: conflict.title,
        };
      }
    }
  }

  const errorCount = conflicts.filter((c) => c.severity === 'error').length;
  const warningCount = conflicts.filter((c) => c.severity === 'warning').length;
  const status: RuleConflictReport['status'] =
    errorCount > 0 ? 'error' : warningCount > 0 ? 'warning' : 'clean';

  return {
    conflicts,
    errorCount,
    warningCount,
    status,
    thresholdConflictMap,
    signalConflictMap,
    mitigationConflictMap,
  };
}

/**
 * Applies all available conflict resolvers iteratively (up to 4 passes) to
 * reconcile overlapping or contradictory rules safely.
 */
export function resolveAllRuleConflicts(config: RuleConfig): RuleConfig {
  let current = config;
  for (let pass = 0; pass < 4; pass += 1) {
    const report = detectRuleConflicts(current);
    const fixable = report.conflicts.filter((c) => typeof c.resolve === 'function');
    if (fixable.length === 0) break;
    let next = current;
    for (const conflict of fixable) {
      if (conflict.resolve) {
        next = conflict.resolve(next);
      }
    }
    if (JSON.stringify(next) === JSON.stringify(current)) break;
    current = next;
  }
  return current;
}
