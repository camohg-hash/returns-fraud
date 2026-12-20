import { deleteWorkspaceMany, listWorkspace, putWorkspaceBulk } from '../workspaceApi';
import {
  DEFAULT_ABUSE_ALERT_ROUTING,
  DEFAULT_MITIGATION_RULES,
  DEFAULT_RULE_CONFIG,
  mergeConditions,
  resolveConditions,
  sanitizeReasonAliases,
  RuleConfig,
} from './models';

export interface FraudPolicyTemplate {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  savedAt: string;
  config: RuleConfig;
}


export function deepCloneRuleConfig(config: RuleConfig): RuleConfig {
  return {
    manualReviewThreshold: config.manualReviewThreshold,
    denyThreshold: config.denyThreshold,
    highValueThreshold: config.highValueThreshold,
    serialSwapMinPrice: config.serialSwapMinPrice,
    returnAbuseAutomation: {
      ...config.returnAbuseAutomation,
      autoDenySignals: [...config.returnAbuseAutomation.autoDenySignals],
    },
    abuseAlertRouting: {
      customerService: {
        ...config.abuseAlertRouting.customerService,
        recipients: [...config.abuseAlertRouting.customerService.recipients],
        signals: [...config.abuseAlertRouting.customerService.signals],
      },
      fraudOperations: {
        ...config.abuseAlertRouting.fraudOperations,
        recipients: [...config.abuseAlertRouting.fraudOperations.recipients],
        signals: [...config.abuseAlertRouting.fraudOperations.signals],
      },
    },
    automatedMitigations: config.automatedMitigations.map((rule) => ({ ...rule })),
    alwaysReviewAbove: config.alwaysReviewAbove ?? null,
    reasonAliases: { ...(config.reasonAliases ?? {}) },
    conditions: config.conditions ? { ...config.conditions, highAbuseCategories: [...config.conditions.highAbuseCategories] } : undefined,
    weights: { ...config.weights },
  };
}

export function normalizeStoredRuleConfig(raw: unknown): RuleConfig {
  const base = deepCloneRuleConfig(DEFAULT_RULE_CONFIG);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Partial<RuleConfig>;

  if (typeof obj.manualReviewThreshold === 'number' && Number.isFinite(obj.manualReviewThreshold)) {
    base.manualReviewThreshold = Math.max(1, Math.min(99, Math.round(obj.manualReviewThreshold)));
  }
  if (typeof obj.denyThreshold === 'number' && Number.isFinite(obj.denyThreshold)) {
    base.denyThreshold = Math.max(
      base.manualReviewThreshold + 1,
      Math.min(100, Math.round(obj.denyThreshold))
    );
  }
  if (typeof obj.highValueThreshold === 'number' && Number.isFinite(obj.highValueThreshold)) {
    base.highValueThreshold = Math.max(1, obj.highValueThreshold);
  }
  if (typeof obj.serialSwapMinPrice === 'number' && Number.isFinite(obj.serialSwapMinPrice)) {
    base.serialSwapMinPrice = Math.max(1, obj.serialSwapMinPrice);
  }

  if (typeof obj.alwaysReviewAbove === 'number' && Number.isFinite(obj.alwaysReviewAbove) && obj.alwaysReviewAbove > 0) {
    base.alwaysReviewAbove = obj.alwaysReviewAbove;
  }
  if (obj.reasonAliases) {
    const ra = sanitizeReasonAliases(obj.reasonAliases);
    if (ra.errors.length === 0) base.reasonAliases = ra.value;
  }
  if (obj.conditions) {
    const merged = mergeConditions(obj.conditions, resolveConditions(base));
    if (merged.errors.length === 0) base.conditions = merged.value;
  }

  if (obj.returnAbuseAutomation && typeof obj.returnAbuseAutomation === 'object') {
    base.returnAbuseAutomation = {
      ...base.returnAbuseAutomation,
      ...obj.returnAbuseAutomation,
      autoDenySignals: Array.isArray(obj.returnAbuseAutomation.autoDenySignals)
        ? [...obj.returnAbuseAutomation.autoDenySignals]
        : [...base.returnAbuseAutomation.autoDenySignals],
    };
  }

  if (obj.abuseAlertRouting && typeof obj.abuseAlertRouting === 'object') {
    const cs = obj.abuseAlertRouting.customerService;
    const fo = obj.abuseAlertRouting.fraudOperations;
    if (cs && typeof cs === 'object') {
      base.abuseAlertRouting.customerService = {
        ...base.abuseAlertRouting.customerService,
        ...cs,
        recipients: Array.isArray(cs.recipients)
          ? [...cs.recipients]
          : [...base.abuseAlertRouting.customerService.recipients],
        signals: Array.isArray(cs.signals)
          ? [...cs.signals]
          : [...base.abuseAlertRouting.customerService.signals],
      };
    }
    if (fo && typeof fo === 'object') {
      base.abuseAlertRouting.fraudOperations = {
        ...base.abuseAlertRouting.fraudOperations,
        ...fo,
        recipients: Array.isArray(fo.recipients)
          ? [...fo.recipients]
          : [...base.abuseAlertRouting.fraudOperations.recipients],
        signals: Array.isArray(fo.signals)
          ? [...fo.signals]
          : [...base.abuseAlertRouting.fraudOperations.signals],
      };
    }
  }

  if (Array.isArray(obj.automatedMitigations)) {
    base.automatedMitigations = obj.automatedMitigations
      .filter((r): r is RuleConfig['automatedMitigations'][number] => Boolean(r && typeof r === 'object'))
      .map((r) => ({ ...r }));
  }

  if (obj.weights && typeof obj.weights === 'object') {
    const mergedWeights = { ...base.weights };
    for (const key of Object.keys(DEFAULT_RULE_CONFIG.weights) as Array<keyof RuleConfig['weights']>) {
      const val = obj.weights[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        mergedWeights[key] = Math.max(0, Math.min(100, val));
      }
    }
    base.weights = mergedWeights;
  }

  return base;
}

export function configsMatch(a: RuleConfig, b: RuleConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const BUILT_IN_POLICY_TEMPLATES: FraudPolicyTemplate[] = [
  {
    id: 'preset-aggressive-electronics',
    name: 'Aggressive Electronics Policy',
    description:
      'Strict thresholds ($300 high-value, $100 serial check), boosted FTID & serial-swap weights, and 7-day restocking hold on unboxed hardware.',
    builtIn: true,
    savedAt: '2026-11-01T00:00:00.000Z',
    config: {
      manualReviewThreshold: 25,
      denyThreshold: 55,
      highValueThreshold: 300,
      serialSwapMinPrice: 100,
      returnAbuseAutomation: {
        enabled: true,
        autoDenyMinAbusePoints: 15,
        autoDenyMinCompositeScore: 25,
        autoDenySignals: ['wardrobing_pattern', 'cross_account_ring', 'policy_window_gaming'],
        autoBlockRefundPayout: true,
      },
      abuseAlertRouting: {
        customerService: {
          ...DEFAULT_ABUSE_ALERT_ROUTING.customerService,
          recipients: [...DEFAULT_ABUSE_ALERT_ROUTING.customerService.recipients],
          signals: [...DEFAULT_ABUSE_ALERT_ROUTING.customerService.signals],
        },
        fraudOperations: {
          ...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations,
          recipients: [...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations.recipients],
          signals: [...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations.signals],
        },
      },
      automatedMitigations: [
        {
          id: 'mit-elec-restock-7d',
          name: '7-Day Restocking & Serial Audit on Unboxed Hardware',
          enabled: true,
          triggerType: 'signal',
          signal: 'condition',
          minRiskScore: 10,
          actionType: 'restocking_delay',
          restockingDelayDays: 7,
          bypassManualReview: false,
        },
        {
          id: 'mit-elec-ftid-deny',
          name: 'Auto-Deny & Freeze on FTID / Weight Discrepancy',
          enabled: true,
          triggerType: 'signal',
          signal: 'ftid_carrier_anomaly',
          minRiskScore: 30,
          actionType: 'block_and_auto_deny',
          bypassManualReview: true,
        },
        {
          id: 'mit-elec-lock-rail',
          name: 'Lock Payout to Original Payment Rail',
          enabled: true,
          triggerType: 'signal',
          signal: 'refund_method_mismatch',
          minRiskScore: 20,
          actionType: 'restrict_original_rail',
          bypassManualReview: true,
        },
        {
          id: 'mit-elec-no-instant',
          name: 'Disable Instant Refund on Serial Swap Risk',
          enabled: true,
          triggerType: 'signal',
          signal: 'serial_swap_risk',
          minRiskScore: 15,
          actionType: 'disable_instant_refund',
          bypassManualReview: true,
        },
      ],
      weights: {
        ...DEFAULT_RULE_CONFIG.weights,
        highValueStandard: 20,
        highValueTriple: 35,
        newAccount: 25,
        conditionMissingPackaging: 20,
        conditionOpenedDefect: 12,
        serialSwapRisk: 20,
        ftidCarrierAnomaly: 45,
        instantRefundAbuse: 30,
      },
    },
  },
  {
    id: 'preset-lenient-apparel',
    name: 'Lenient Apparel Policy',
    description:
      'Higher review/deny thresholds (45 / 75) for fit & sizing returns, softer bracketing weights, and autonomous store-credit / partial-refund mitigations.',
    builtIn: true,
    savedAt: '2026-11-01T00:00:00.000Z',
    config: {
      manualReviewThreshold: 45,
      denyThreshold: 75,
      highValueThreshold: 750,
      serialSwapMinPrice: 300,
      returnAbuseAutomation: {
        enabled: true,
        autoDenyMinAbusePoints: 30,
        autoDenyMinCompositeScore: 50,
        autoDenySignals: ['cross_account_ring'],
        autoBlockRefundPayout: true,
      },
      abuseAlertRouting: {
        customerService: {
          ...DEFAULT_ABUSE_ALERT_ROUTING.customerService,
          recipients: [...DEFAULT_ABUSE_ALERT_ROUTING.customerService.recipients],
          signals: [...DEFAULT_ABUSE_ALERT_ROUTING.customerService.signals],
        },
        fraudOperations: {
          ...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations,
          recipients: [...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations.recipients],
          signals: [...DEFAULT_ABUSE_ALERT_ROUTING.fraudOperations.signals],
        },
      },
      automatedMitigations: [
        {
          id: 'mit-apparel-partial-promo',
          name: '85% Partial Refund on Promo / Bundle Arbitrage',
          enabled: true,
          triggerType: 'signal',
          signal: 'promo_bundle_exploit',
          minRiskScore: 15,
          actionType: 'partial_refund',
          partialRefundPct: 85,
          bypassManualReview: true,
        },
        {
          id: 'mit-apparel-restock-3d',
          name: '3-Day Restocking Delay on Missing Packaging',
          enabled: true,
          triggerType: 'signal',
          signal: 'condition',
          minRiskScore: 10,
          actionType: 'restocking_delay',
          restockingDelayDays: 3,
          bypassManualReview: true,
        },
        {
          id: 'mit-apparel-store-credit',
          name: 'Store Credit Only for Frequent Returners',
          enabled: true,
          triggerType: 'signal',
          signal: 'frequent_returner',
          minRiskScore: 25,
          actionType: 'store_credit_only',
          bypassManualReview: true,
        },
      ],
      weights: {
        ...DEFAULT_RULE_CONFIG.weights,
        frequentReturnerHigh: 30,
        frequentReturnerMedium: 12,
        conditionMissingPackaging: 6,
        conditionOpenedDefect: 2,
        abuseCategory: 2,
        bracketingAbuse: 8,
        policyWindowGaming: 6,
        wardrobingPattern: 18,
      },
    },
  },
  {
    id: 'preset-balanced-default',
    name: 'Balanced Standard Policy',
    description:
      'Baseline 35 / 65 scoring thresholds across all 24 signals with default return abuse automation and mitigation rules.',
    builtIn: true,
    savedAt: '2026-11-01T00:00:00.000Z',
    config: {
      ...deepCloneRuleConfig(DEFAULT_RULE_CONFIG),
      automatedMitigations: DEFAULT_MITIGATION_RULES.map((r) => ({ ...r })),
    },
  },
];

// Saved templates live on the server (PostgreSQL), not in the browser.
let knownTemplateIds = new Set<string>();

function normalizeStoredTemplate(item: unknown): FraudPolicyTemplate | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (typeof obj.name !== 'string' || !obj.name.trim()) return null;
  return {
    id: obj.id.trim().slice(0, 80),
    name: obj.name.trim().slice(0, 80),
    description:
      typeof obj.description === 'string' ? obj.description.trim().slice(0, 200) : '',
    builtIn: false,
    savedAt:
      typeof obj.savedAt === 'string' && obj.savedAt.trim()
        ? obj.savedAt
        : new Date().toISOString(),
    config: normalizeStoredRuleConfig(obj.config),
  };
}

export async function loadCustomPolicyTemplates(): Promise<FraudPolicyTemplate[]> {
  const records = await listWorkspace<unknown>('policy_template');
  const results: FraudPolicyTemplate[] = [];
  for (const rec of records) {
    const tpl = normalizeStoredTemplate(rec.data);
    if (tpl) results.push(tpl);
  }
  results.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  knownTemplateIds = new Set(results.map((t) => t.id));
  return results;
}

/** Make the server's saved templates match `templates` (saves new/changed, removes deleted). */
export async function saveCustomPolicyTemplates(templates: FraudPolicyTemplate[]): Promise<boolean> {
  const customOnly = templates.filter((t) => !t.builtIn);
  const items = customOnly.map((t) => ({
    id: t.id,
    data: {
      id: t.id,
      name: t.name,
      description: t.description,
      builtIn: false,
      savedAt: t.savedAt,
      config: deepCloneRuleConfig(t.config),
    },
  }));
  const saved = await putWorkspaceBulk('policy_template', items);
  const keep = new Set(customOnly.map((t) => t.id));
  const removed = [...knownTemplateIds].filter((id) => !keep.has(id));
  const deleted = removed.length === 0 ? true : await deleteWorkspaceMany('policy_template', removed);
  if (saved.ok && deleted) knownTemplateIds = keep;
  return saved.ok && deleted;
}
