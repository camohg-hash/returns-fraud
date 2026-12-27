import { DEMO_DATA_ENABLED } from '../engine/sampleData';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from '../copyText';
import { subscribeConsoleEvents } from '../workspaceApi';
import {
  AlertTriangle,
  ArrowUpDown,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Flag,
  Flame,
  Info,
  Lock,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  Decision,
  DecisionAction,
  RETURN_PRIORITY_RANK,
  ReturnNoteCategory,
  ReturnPriority,
  ReturnRequest,
  ReturnRequestNote,
  RuleConfig,
  SIGNAL_METADATA,
  Signal,
  SignalDomain,
  SignalName,
  SuspiciousFlagSeverity,
  resolveReturnPriority,
} from '../engine/models';
import {
  ReturnsFraudAgent,
  formatCliLine,
  formatCurrency,
  formatDomainLabel,
  formatFlagSeverityLabel,
  formatReasonLabel,
  formatRefundGateLabel,
} from '../engine/agent';
import {
  buildIncomingReturnEventPayload,
  dispatchIncomingReturnEvent,
  fetchServerDecisionRequests,
} from '../engine/liveFeed';
import { buildQueueCsv } from '../engine/queueCsv';
import {
  getQueueRowHeatmapStyle,
  summarizeHeatmapDistribution,
} from '../engine/queueHeatmap';
import {
  AUTO_REFRESH_DEFAULT_INTERVAL_SEC,
  AUTO_REFRESH_INTERVAL_OPTIONS_SEC,
  type AutoRefreshIntervalSec,
  type QueueAutoRefreshState,
  createInitialAutoRefreshState,
  formatAutoRefreshCountdown,
  getAutoRefreshRemainingFraction,
  resetAutoRefreshCountdown,
  setAutoRefreshInterval,
  tickAutoRefreshCountdown,
  toggleAutoRefreshEnabled,
  toggleAutoRefreshPaused,
} from '../engine/queueAutoRefresh';
import {
  RETURN_ABUSE_TAG_METADATA,
  autoTagReturnRequest,
  getAbuseTagSignalBreakdown,
} from '../engine/queueTags';
import {
  type CustomerRiskTrend,
  buildCustomerRiskTrend,
} from '../engine/customerRiskTrend';
import { getSignalLearnMoreGuide } from '../engine/signalGlossary';
import { AddNoteDialog } from './AddNoteDialog';
import { EvidenceImagesStrip } from './EvidenceImagesStrip';
import { ResponseDraftDialog } from './ResponseDraftDialog';
import {
  getAdjacentQueueRowId,
  isEditableDomTarget,
  matchGlobalShortcut,
  resolveQueueShortcutTargetIds,
} from '../engine/keyboardShortcuts';
import {
  VELOCITY_ALERT_THRESHOLD_EXCLUSIVE,
  VELOCITY_ALERT_WINDOW_HOURS,
  detectQueueVelocityAlerts,
  extractReturnDeviceId,
  matchesVelocityAlert,
} from '../engine/velocityAlerts';
import { CustomerRiskSparkline } from './CustomerRiskSparkline';
import { DecisionLabel, RiskRuler } from './RiskRuler';
import {
  SignalLearnMoreDrawer,
  type SignalLearnMoreContext,
} from './SignalLearnMoreDrawer';
import { recordSearchInteraction } from '../hooks/useInteractionAnalytics';
import { toast, useToast } from '../toast';

interface QueueRow {
  request: ReturnRequest;
  decision: Decision;
}

function getFlagSeverityVisuals(
  flagged: boolean,
  severity: SuspiciousFlagSeverity
): {
  label: string;
  badgeClass: string;
  dotClass: string;
  iconClass: string;
  rowTintClass: string;
} {
  if (!flagged || severity === 'none') {
    return {
      label: 'Clear',
      badgeClass: 'bg-neutral-900/90 text-neutral-400 border-neutral-800',
      dotClass: 'bg-neutral-600',
      iconClass: 'text-neutral-700 hover:text-neutral-300',
      rowTintClass: 'hover:bg-neutral-900/60',
    };
  }
  if (severity === 'critical') {
    return {
      label: formatFlagSeverityLabel(severity),
      badgeClass: 'bg-red-500/15 text-red-300 border-red-500/40',
      dotClass: 'bg-red-500',
      iconClass: 'text-red-400 hover:text-red-300',
      rowTintClass: 'bg-red-950/20 hover:bg-neutral-900/75',
    };
  }
  if (severity === 'high_risk') {
    return {
      label: formatFlagSeverityLabel(severity),
      badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
      dotClass: 'bg-orange-500',
      iconClass: 'text-orange-400 hover:text-orange-300',
      rowTintClass: 'bg-orange-950/15 hover:bg-neutral-900/75',
    };
  }
  return {
    label: formatFlagSeverityLabel(severity),
    badgeClass: 'bg-yellow-500/15 text-yellow-200 border-yellow-500/40',
    dotClass: 'bg-yellow-400',
    iconClass: 'text-yellow-400 hover:text-yellow-300',
    rowTintClass: 'bg-yellow-950/10 hover:bg-neutral-900/75',
  };
}

function FlagSeverityBadge({
  flagged,
  severity,
}: {
  flagged: boolean;
  severity: SuspiciousFlagSeverity;
}) {
  const visuals = getFlagSeverityVisuals(flagged, severity);
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-md border whitespace-nowrap ${visuals.badgeClass}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${visuals.dotClass}`}
        aria-hidden="true"
      />
      <span>{visuals.label}</span>
    </span>
  );
}

function PriorityBadge({ priority }: { priority: ReturnPriority }) {
  const styles: Record<
    ReturnPriority,
    { label: string; badgeClass: string; dotClass: string }
  > = {
    high: {
      label: 'High',
      badgeClass: 'bg-red-500/15 text-red-300 border-red-500/40',
      dotClass: 'bg-red-500',
    },
    medium: {
      label: 'Medium',
      badgeClass: 'bg-amber-500/15 text-amber-200 border-amber-500/40',
      dotClass: 'bg-amber-400',
    },
    low: {
      label: 'Low',
      badgeClass: 'bg-neutral-900 text-neutral-400 border-neutral-800',
      dotClass: 'bg-neutral-500',
    },
  };
  const cfg = styles[priority];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-md border whitespace-nowrap ${cfg.badgeClass}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dotClass}`}
        aria-hidden="true"
      />
      <span>{cfg.label}</span>
    </span>
  );
}

interface QueueViewProps {
  rows: QueueRow[];
  config: RuleConfig;
  selectedId: string | null;
  manualOverrides: Record<string, 'approve' | 'deny'>;
  overrideMeta?: Record<string, { by: string; role: string; at: string }>;
  flagOverrides: Record<string, boolean>;
  onSelectId: (id: string) => void;
  onBulkDecision: (requestIds: string[], action: 'approve' | 'deny') => void;
  onBulkFlag: (requestIds: string[], flagged: boolean) => void;
  onFlagAllSuspicious: () => number;
  onClearOverrides: (requestIds: string[]) => void;
  onSimulateRequest: (req: ReturnRequest) => void;
  onRemoveRequest: (id: string) => void;
  onIngestIncomingRequests: (incoming: ReturnRequest[], sourceLabel?: string) => ReturnRequest[];
  onLoadPromptSamplesOnly: () => void;
  onResetExtendedSamples: () => void;
  onOpenEvaluator: () => void;
  isPromptOnly: boolean;
  authToken?: string | null;
  notes?: ReturnRequestNote[];
  onAddNote?: (params: {
    requestId: string;
    content: string;
    category: ReturnNoteCategory;
  }) => Promise<{ ok: true; note: ReturnRequestNote } | { ok: false; error: string }>;
  /** FUNC-01: the signed-in person can change or delete only notes they wrote. */
  currentUserUid?: string;
  onNoteUpdated?: (note: ReturnRequestNote) => void;
  onNoteDeleted?: (noteId: string) => void;
  shortcutsDisabled?: boolean;
  onShortcutFeedback?: (message: string) => void;
  permissions?: {
    canOverrideDecisions: boolean;
    canFlag: boolean;
    canRemove: boolean;
    canAddNote?: boolean;
    canExportCsv: boolean;
    canSimulateIncoming: boolean;
  };
}

type SortKey =
  | 'priority_desc'
  | 'priority_asc'
  | 'risk_desc'
  | 'risk_asc'
  | 'value_desc'
  | 'date_desc';
type StreamStatus = 'connecting' | 'connected' | 'polling_only' | 'paused';

function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

function accountAgeDays(createdIso: string, returnIso: string): number {
  const c = new Date(createdIso).getTime();
  const r = new Date(returnIso).getTime();
  if (!Number.isFinite(c) || !Number.isFinite(r)) return 0;
  return Math.max(0, Math.round((r - c) / (1000 * 60 * 60 * 24)));
}

const SIGNAL_CS_TRANSLATIONS: Record<
  SignalName,
  (signal: Signal, request: ReturnRequest, decision: Decision) => {
    headline: string;
    explanation: string;
  }
> = {
  fraud_history: (_sig, req) => {
    const flags = req.customer.prior_fraud_flags;
    return {
      headline: 'Prior account risk flags on file',
      explanation: `This account has ${flags} previous confirmed fraud flag${flags === 1 ? '' : 's'}, so returns from this account cannot be approved automatically.`,
    };
  },
  suspicious_reason: (_sig, req) => ({
    headline: 'High-risk return claim requires carrier verification',
    explanation: `The customer selected "${formatReasonLabel(req.reason)}" as the return reason, which requires carrier delivery verification before any refund can be considered.`,
  }),
  frequent_returner: (_sig, req) => {
    const orders = req.customer.lifetime_orders;
    const returns = req.customer.lifetime_returns;
    const rate = orders > 0 ? Math.round((returns / orders) * 100) : 0;
    return {
      headline: 'Unusually high historical return rate',
      explanation: `This customer has returned ${returns} of ${orders} lifetime orders (${rate}%), which exceeds our standard return-frequency limits.`,
    };
  },
  high_value: (_sig, _req, decision) => ({
    headline: 'High-value order protection limit',
    explanation: `The return total of ${formatCurrency(decision.total_value)} exceeds our automatic refund threshold and requires elevated verification.`,
  }),
  new_account: (_sig, req) => {
    const age = accountAgeDays(req.customer.account_created, req.return_date);
    return {
      headline: 'Recently created customer account',
      explanation: `This account is only ${age} day${age === 1 ? '' : 's'} old, so high-risk return requests cannot be auto-refunded.`,
    };
  },
  return_velocity: (_sig, req) => {
    const recentCount = (req.history?.length ?? 0) + 1;
    return {
      headline: 'Multiple return requests submitted in a short period',
      explanation: `This account submitted ${recentCount} return requests within a 7-day window, exceeding rapid-return limits.`,
    };
  },
  condition: (_sig, req) => ({
    headline: 'Item opened or missing original packaging',
    explanation:
      !req.original_packaging && req.opened
        ? 'The item was opened and is missing its original packaging, making it ineligible for standard automatic return.'
        : !req.original_packaging
          ? 'The item is missing its original packaging, making it ineligible for standard automatic return.'
          : 'The item was opened prior to return, triggering stricter return-condition rules.',
  }),
  abuse_category: (_sig, req) => {
    const categories = Array.from(new Set(req.items.map((i) => i.category))).join(', ');
    return {
      headline: 'Restricted high-risk merchandise category',
      explanation: `This return includes restricted merchandise (${categories}) that carries stricter return eligibility checks.`,
    };
  },
  serial_swap_risk: (_sig) => ({
    headline: 'Opened electronics require serial number inspection',
    explanation:
      'High-value opened electronics must be inspected at the warehouse to confirm the returned unit matches the original serial number.',
  }),
  wardrobing_pattern: (_sig, req) => {
    const cues: string[] = [];
    if (req.wear_detected) cues.push('visible signs of wear');
    if (req.tags_removed) cues.push('removed tags');
    const detail = cues.length > 0 ? cues.join(' and ') : 'post-use condition indicators';
    return {
      headline: 'Signs of prior wear or removed tags',
      explanation: `The returned merchandise shows ${detail}, which is outside our unworn return policy.`,
    };
  },
  bracketing_abuse: (_sig, req) => {
    const variants = req.bracketing_variant_count ?? 3;
    return {
      headline: 'Excessive multi-size or multi-variant ordering',
      explanation: `The order included ${variants} sizes or variants of the same item bought with the intent to return most of them, exceeding policy limits.`,
    };
  },
  policy_window_gaming: (_sig, req) => {
    const windowDays = req.policy_window_days ?? 30;
    return {
      headline: 'Repeated last-day return window timing',
      explanation: `The return was filed right at the end of the ${windowDays}-day return window, matching a repeated pattern of late-window returns on this account.`,
    };
  },
  cross_account_ring: (_sig, req) => {
    const linked = req.customer.linked_accounts_count ?? 0;
    const stores = req.customer.distinct_stores_returned_30d ?? 0;
    const storeHop =
      stores >= 3 ||
      Boolean(req.cross_store_mismatch) ||
      Boolean(
        req.purchase_store_id &&
          req.return_store_id &&
          req.purchase_store_id !== req.return_store_id &&
          stores >= 2
      );
    if (linked >= 2 && storeHop) {
      return {
        headline: 'Linked accounts and cross-store return abuse detected',
        explanation: `This return connects ${linked} linked accounts and shows cross-store return hopping across ${Math.max(stores, 2)} store locations to bypass return limits.`,
      };
    }
    if (storeHop) {
      return {
        headline: 'Cross-store return hopping detected',
        explanation:
          stores >= 3
            ? `Returns from this account have been spread across ${stores} different store locations within 30 days${req.purchase_store_id && req.return_store_id && req.purchase_store_id !== req.return_store_id ? ` (bought at ${req.purchase_store_id}, returned at ${req.return_store_id})` : ''}.`
            : `This item was purchased at ${req.purchase_store_id || 'one store'} and returned at ${req.return_store_id || 'a different store'} as part of a cross-store abuse pattern.`,
      };
    }
    return {
      headline: 'Multiple linked accounts detected',
      explanation: `This return is connected to ${Math.max(linked, 2)} separate accounts sharing the same device or household details to bypass return limits.`,
    };
  },
  serial_returner_abuse: (_sig, req) => {
    const r90 = req.customer.returns_last_90_days ?? 0;
    const streak = req.customer.serial_return_streak ?? 0;
    const details: string[] = [];
    if (r90 >= 6) details.push(`${r90} returns in the last 90 days`);
    if (streak >= 3) details.push(`${streak} consecutive returned orders in a row`);
    return {
      headline: 'Serial return pattern exceeds policy limits',
      explanation: `This account shows ${details.length > 0 ? details.join(' and ') : 'repeated consecutive returns'}, exceeding our standard serial-return threshold.`,
    };
  },
  refund_method_mismatch: (_sig, req) => ({
    headline: 'Refund requested to a different payment method',
    explanation: `The customer asked to receive the refund via ${formatReasonLabel(String(req.refund_method ?? 'alternate method'))} instead of the original ${formatReasonLabel(String(req.original_payment_method ?? 'payment method'))}.`,
  }),
  ftid_carrier_anomaly: (_sig, req) => {
    const weightPct = req.carrier_weight_discrepancy_pct ?? 0;
    return {
      headline: 'Return package weight or shipping label discrepancy',
      explanation:
        weightPct > 0
          ? `The return parcel weighed ${weightPct}% less than the original shipment or showed carrier scan tampering, indicating the merchandise may not be inside.`
          : 'Carrier tracking detected label tampering or an irregular delivery scan on the return shipment.',
    };
  },
  friendly_fraud_chargeback: (_sig) => ({
    headline: 'Active bank dispute (chargeback) already open',
    explanation:
      'The customer has an active payment dispute open with their card issuer, so a duplicate merchant refund cannot be issued.',
  }),
  instant_refund_abuse: (_sig) => ({
    headline: 'Account ineligible for instant scan refund',
    explanation:
      'An immediate refund was requested before carrier drop-off verification, and this account has prior unreturned instant-refund defaults.',
  }),
  promo_bundle_exploit: (_sig) => ({
    headline: 'Promotional bundle or free-gift mismatch',
    explanation:
      'The customer is returning the qualifying item from a promotional bundle while keeping the free gift or discount threshold.',
  }),
  stolen_goods_return: (_sig, req) => ({
    headline: 'Unverified purchase or suspected stolen merchandise',
    explanation: req.orc_theft_alert
      ? 'Loss Prevention flagged this merchandise under an active Organized Retail Crime (ORC) theft alert, so no refund can be issued.'
      : 'There is no matching original purchase record for this item and no valid receipt was provided, so the return is ineligible for a refund.',
  }),
  receipt_fraud: (_sig, req) => {
    const dup = req.receipt_duplicate_count ?? 0;
    return {
      headline: 'Invalid, altered, or reused receipt detected',
      explanation: req.receipt_tampered
        ? 'The receipt submitted with this return failed authenticity verification due to signs of alteration or forgery.'
        : dup >= 2
          ? `This receipt has already been used across ${dup} separate return attempts and cannot be refunded again.`
          : 'This high-value no-receipt return requested an alternate payout method and does not meet receipt verification requirements.',
    };
  },
  item_swap_detected: (_sig, req) => ({
    headline: 'Returned item does not match original merchandise',
    explanation:
      req.serial_mismatch && req.counterfeit_or_wrong_item
        ? 'Inspection found that the returned unit has a mismatched serial/IMEI number and does not match the authentic item originally shipped.'
        : req.serial_mismatch
          ? 'The serial number or IMEI on the returned unit does not match the device originally shipped on this order.'
          : 'Warehouse or store inspection confirmed that a different or counterfeit item was returned in place of the original merchandise.',
  }),
  empty_box_return: (_sig, req) => {
    const weightPct = req.carrier_weight_discrepancy_pct ?? 0;
    return {
      headline: 'Return package arrived empty',
      explanation: req.empty_box_confirmed
        ? 'Receiving intake confirmed that the returned box did not contain the merchandise from the order.'
        : `Carrier weigh-in recorded a ${weightPct}% weight drop compared to the outbound shipment, confirming an empty-box return.`,
    };
  },
  gift_card_unfunded_drain: (_sig, req, decision) => {
    const alert = decision.gift_card_fraud_alert;
    const cardLabel = req.gift_card_id ? `Gift card ${req.gift_card_id}` : 'This gift card';
    const amtText =
      alert?.loaded_amount != null && alert?.spent_amount != null
        ? ` ($${alert.loaded_amount.toFixed(2)} loaded, $${alert.spent_amount.toFixed(2)} spent)`
        : '';
    return {
      headline: 'Unfunded gift card activated and spent without payment',
      explanation: `${cardLabel}${amtText} was loaded with no payment recorded, yet activated and its balance was spent. The card ledger has been flagged for freeze and no refund or replacement can be issued.`,
    };
  },
  ml_feature_anomaly: (_sig, _req, decision) => {
    const f = decision.ml_features;
    const a = decision.ml_assessment;
    const factors: string[] = [];
    if (f.payment_gap > 0) factors.push(`a $${f.payment_gap.toFixed(2)} payment gap`);
    if (f.employee_override_flag) factors.push('a POS employee override');
    if (f.manager_override_flag) factors.push('a manager override');
    if (f.employee_risk_score >= 60) factors.push(`elevated employee risk (${f.employee_risk_score})`);
    if (f.store_risk_score >= 60) factors.push(`elevated store risk (${f.store_risk_score})`);
    return {
      headline: `Rule-based estimate flagged ${a.risk_band} fraud risk (${a.ml_risk_score.toFixed(1)}/100)`,
      explanation: `This is a formula with fixed weights, not a trained model. It estimated ${(a.fraud_probability * 100).toFixed(1)}% likelihood on register ${f.register_id} at store ${f.store_id}${factors.length > 0 ? ` due to ${factors.join(', ')}` : ''}.`,
    };
  },
  gc_activated_then_voided: (_sig, req) => {
    const cardLabel = req.gift_card_id ? `Gift card ${req.gift_card_id}` : 'This gift card';
    return {
      headline: 'Gift card activated, then POS transaction was voided',
      explanation: `${cardLabel} remained active after the originating point-of-sale purchase was voided, leaving an unfunded live balance. Fraud Operations must verify the void log and freeze the card before any refund is considered.`,
    };
  },
  gc_pos_offline_load: (_sig, req) => {
    const cardLabel = req.gift_card_id ? `Gift card ${req.gift_card_id}` : 'This gift card';
    const reg = req.register_id ?? req.gift_card_load_event?.register_id;
    return {
      headline: 'Gift card loaded while POS register was offline',
      explanation: `${cardLabel} was loaded during POS offline mode${reg ? ` on register ${reg}` : ''}, bypassing real-time payment authorization and tender verification.`,
    };
  },
  gc_rapid_load_redeem: (_sig, req, decision) => {
    const delay =
      req.redemption_delay ??
      req.gift_card_load_event?.redemption_delay ??
      decision.ml_features.redemption_delay;
    return {
      headline: 'Gift card loaded and redeemed within minutes',
      explanation: `The gift card balance was redeemed within ${delay.toFixed(1)} minutes of loading, a rapid load-and-drain pattern commonly used to liquidate unauthorized gift card value before store audits.`,
    };
  },
  gc_excessive_manager_overrides: (_sig, req) => {
    const count =
      req.manager_override_count_24h ??
      req.gift_card_load_event?.manager_override_count_24h;
    return {
      headline: 'Excessive manager overrides linked to gift card load',
      explanation: `${count != null ? `${count} manager overrides were recorded within 24 hours` : 'An unusually high number of manager overrides were recorded'} on this register/employee, indicating repeated bypassing of standard POS controls.`,
    };
  },
  gc_shift_end_load: (_sig, req) => {
    const mins =
      req.minutes_before_shift_end ??
      req.gift_card_load_event?.minutes_before_shift_end;
    return {
      headline: 'Gift card loaded right before cashier shift end',
      explanation: `This gift card load occurred ${mins != null ? `${mins} minutes before shift close` : 'near the end of the cashier shift'}, a high-risk window frequently associated with drawer reconciliation evasion.`,
    };
  },
  gc_threshold_structuring: (_sig, req) => {
    const count =
      req.cards_loaded_below_threshold_count ??
      req.gift_card_load_event?.cards_loaded_below_threshold_count;
    return {
      headline: 'Multiple gift cards loaded just below approval threshold',
      explanation: `${count != null ? `${count} gift cards were loaded in sequence just below the supervisor approval limit` : 'Multiple gift cards were structured just below the POS supervisor approval threshold'} to avoid triggering mandatory review.`,
    };
  },
  gc_same_employee_collusion: (_sig, req) => {
    const emp = req.gift_card_load_event?.employee_id ?? req.activation_employee_id;
    return {
      headline: 'Single employee performed load, activation, and redemption',
      explanation: `${emp ? `Employee ${emp}` : 'The same cashier ID'} executed the gift card load, activation, and redemption-related transactions without separation of duties, triggering an insider collusion hold.`,
    };
  },
  gc_suspended_canceled_sale: (_sig, req) => {
    const status =
      req.source_sale_status ?? req.gift_card_load_event?.source_sale_status ?? 'suspended/canceled';
    return {
      headline: 'Gift card balance created from a suspended or canceled sale',
      explanation: `The gift card balance originated from a ${status} POS transaction where payment was never finalized. The balance is invalid and the return cannot be refunded.`,
    };
  },
  money_order_fraud: (_sig, req) => {
    const serial = req.money_order_serial ?? req.money_order_event?.serial_number;
    const issuer = req.money_order_issuer ?? req.money_order_event?.issuer;
    return {
      headline: 'Money order failed authenticity, serial uniqueness, or funding verification',
      explanation: `${serial ? `Money order ${serial}` : 'This money order'}${issuer ? ` (${issuer})` : ''} was flagged as counterfeit/altered, double-presented, voided after issuance, or unfunded. Refuse cash or merchandise release and escalate to Financial Crimes [ESC-308].`,
    };
  },
  money_order_structuring: (_sig, req) => {
    const count =
      req.money_order_structuring_count_24h ?? req.money_order_event?.structuring_count_24h;
    return {
      headline: 'Money order AML structuring or rapid cash-out laundering pattern',
      explanation: `${count && count >= 2 ? `${count} money orders were structured within 24 hours` : 'A money-order purchase was rapidly converted toward a cash or alternate-rail refund'} in violation of AML/BSA controls. Hold payout until clearing settles and escalate to Financial Crimes [ESC-308].`,
    };
  },
};

function buildDeniedSummaryForAgent(
  request: ReturnRequest,
  decision: Decision,
  config: RuleConfig,
  isManualDeny: boolean
): {
  lead: string;
  reasons: Array<{ signalName: SignalName; headline: string; explanation: string }>;
  guidance: string;
  copyText: string;
} {
  const sorted = [...decision.signals].sort((a, b) => b.points - a.points);
  const reasons = sorted.map((sig) => {
    const translator = SIGNAL_CS_TRANSLATIONS[sig.name];
    const translated = translator
      ? translator(sig, request, decision)
      : {
          headline: SIGNAL_METADATA[sig.name]?.label ?? sig.name,
          explanation: sig.detail,
        };
    return {
      signalName: sig.name,
      headline: translated.headline,
      explanation: translated.explanation,
    };
  });

  const hasAutoDenyMitigation = (decision.automated_mitigations ?? []).some(
    (m) => m.action_type === 'block_and_auto_deny'
  );

  let lead: string;
  if (isManualDeny) {
    lead =
      'This return was manually denied by an operations reviewer and automated refund disbursement has been blocked.';
  } else if (decision.automated_abuse_enforcement?.triggered) {
    lead = `This return was automatically denied because return-abuse patterns triggered our policy rules (risk score ${decision.risk_score.toFixed(1)}/100).`;
  } else if (hasAutoDenyMitigation) {
    lead = `This return was automatically denied by an active fraud prevention rule and the refund payout is blocked (risk score ${decision.risk_score.toFixed(1)}/100).`;
  } else {
    lead = `This return exceeded our automatic denial threshold (${config.denyThreshold} points) with a risk score of ${decision.risk_score.toFixed(1)}/100, so the refund has been blocked.`;
  }

  const csRoute = (decision.abuse_alert_routes ?? []).find(
    (r) => r.team === 'customer_service'
  );
  const guidance = csRoute
    ? csRoute.playbook_guidance
    : 'Let the customer know this return is ineligible for automatic refund under our returns policy. Do not issue a courtesy refund without Fraud Operations approval.';

  const copyLines = [
    `Case ${request.request_id} (${request.customer.email}) — Denied (${decision.reason_code?.code ?? 'DEN'})`,
    lead,
    ...reasons.map((r) => `- ${r.headline}: ${r.explanation}`),
    `Agent guidance: ${guidance}`,
  ];

  return {
    lead,
    reasons,
    guidance,
    copyText: copyLines.join('\n'),
  };
}

export function QueueView({
  rows,
  config,
  selectedId,
  manualOverrides,
  overrideMeta,
  flagOverrides,
  onSelectId,
  onBulkDecision,
  onBulkFlag,
  onFlagAllSuspicious,
  onClearOverrides,
  onSimulateRequest,
  onRemoveRequest,
  onIngestIncomingRequests,
  onLoadPromptSamplesOnly,
  onResetExtendedSamples,
  onOpenEvaluator,
  isPromptOnly,
  authToken = null,
  notes = [],
  onAddNote,
  currentUserUid,
  onNoteUpdated,
  onNoteDeleted,
  shortcutsDisabled = false,
  onShortcutFeedback,
  permissions = {
    canOverrideDecisions: false,
    canFlag: false,
    canRemove: false,
    canAddNote: false,
    canExportCsv: false,
    canSimulateIncoming: false,
  },
}: QueueViewProps) {
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState<'all' | 'flagged' | DecisionAction>('all');
  const [domainFilter, setDomainFilter] = useState<'all' | 'return_abuse' | 'refund_fraud'>('all');
  const [sortBy, setSortBy] = useState<SortKey>('priority_desc');
  const [heatmapMode, setHeatmapMode] = useState<boolean>(false);
  const toggleHeatmapMode = useCallback(() => {
    setHeatmapMode((prev) => !prev);
  }, []);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  useToast(copiedId ? 'Copied to clipboard' : null, 'success');
  const [copiedSummaryId, setCopiedSummaryId] = useState<string | null>(null);
  useToast(copiedSummaryId ? 'Summary copied' : null, 'success');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [activeVelocityAlertId, setActiveVelocityAlertId] = useState<string | null>(null);
  const [dismissedVelocitySignature, setDismissedVelocitySignature] = useState<string | null>(null);
  const [tooltipState, setTooltipState] = useState<{
    requestId: string;
    top: number;
    left: number;
    placement: 'above' | 'below';
  } | null>(null);
  const [learnMoreContext, setLearnMoreContext] =
    useState<SignalLearnMoreContext | null>(null);
  const [exportedCount, setExportedCount] = useState<number | null>(null);
  const [responseDraftOpen, setResponseDraftOpen] = useState(false);
  const [noteComposerOpen, setNoteComposerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteCategory, setNoteCategory] = useState<ReturnNoteCategory>('general');
  const [applyOverrideWithNote, setApplyOverrideWithNote] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  useToast(noteError, 'error');
  const [noteSavedFlash, setNoteSavedFlash] = useState<string | null>(null);
  useToast(noteSavedFlash ? 'Note saved' : null, 'success');
  const [bulkFeedback, setBulkFeedback] = useState<{
    action: 'approve' | 'deny' | 'revert' | 'flag' | 'unflag' | 'flag_all';
    count: number;
    requestIds: string[];
  } | null>(null);
  useToast(bulkFeedback ? `${bulkFeedback.count} return${bulkFeedback.count === 1 ? '' : 's'}: ${bulkFeedback.action.replace('_', ' ')} done` : null, 'success');

  // Auto-refresh & live incoming return feed state (default 30s polling + SSE)
  const [autoRefresh, setAutoRefresh] = useState<QueueAutoRefreshState>(() =>
    createInitialAutoRefreshState(AUTO_REFRESH_DEFAULT_INTERVAL_SEC, true)
  );
  const autoRefreshRef = useRef<QueueAutoRefreshState>(autoRefresh);
  autoRefreshRef.current = autoRefresh;

  const liveFeedEnabled = autoRefresh.enabled && !autoRefresh.paused;
  const pollIntervalMs = autoRefresh.intervalSec * 1000;

  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [isPolling, setIsPolling] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [liveArrivedCount, setLiveArrivedCount] = useState(0);
  const [recentArrivalIds, setRecentArrivalIds] = useState<Set<string>>(() => new Set());
  const [latestArrival, setLatestArrival] = useState<{
    requestId: string;
    channel: string;
  } | null>(null);
  const [isSimulatingIncoming, setIsSimulatingIncoming] = useState(false);
  const [autoStreamDemo, setAutoStreamDemo] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  useToast(feedError, 'error');

  const pollInFlightRef = useRef(false);
  const simSeqRef = useRef(0);
  const arrivalTimersRef = useRef<Map<string, number>>(new Map());

  const recordFreshArrivals = useCallback(
    (incoming: ReturnRequest[], sourceLabel: string) => {
      const added = onIngestIncomingRequests(incoming, sourceLabel);
      if (added.length === 0) return;

      setLiveArrivedCount((count) => count + added.length);
      setLatestArrival({
        requestId: added[0].request_id,
        channel: sourceLabel === 'live-sse-stream' ? 'SSE' : 'Poll',
      });
      setRecentArrivalIds((prev) => {
        const next = new Set(prev);
        for (const item of added) {
          next.add(item.request_id);
        }
        return next;
      });

      for (const item of added) {
        const existingTimer = arrivalTimersRef.current.get(item.request_id);
        if (existingTimer) {
          window.clearTimeout(existingTimer);
        }
        const timer = window.setTimeout(() => {
          arrivalTimersRef.current.delete(item.request_id);
          setRecentArrivalIds((prev) => {
            if (!prev.has(item.request_id)) return prev;
            const next = new Set(prev);
            next.delete(item.request_id);
            return next;
          });
        }, 15000);
        arrivalTimersRef.current.set(item.request_id, timer);
      }
    },
    [onIngestIncomingRequests]
  );

  useEffect(() => {
    const timers = arrivalTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const pollServerQueue = useCallback(async () => {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    setIsPolling(true);
    try {
      const { requests: serverRequests } = await fetchServerDecisionRequests(50);
      setFeedError(null);
      setLastSyncAt(new Date().toISOString());
      if (serverRequests.length > 0) {
        recordFreshArrivals(serverRequests, 'live-queue-poll');
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Poll failed');
    } finally {
      pollInFlightRef.current = false;
      setIsPolling(false);
    }
  }, [recordFreshArrivals]);

  // Real-time Server-Sent Events listener on /api/console/events/stream
  useEffect(() => {
    if (!liveFeedEnabled) {
      setStreamStatus('paused');
      return;
    }

    setStreamStatus('connecting');
    const handleInit = (evt: MessageEvent) => {
      try {
        const parsed = JSON.parse(evt.data) as {
          events?: Array<{ normalized_request?: ReturnRequest }>;
        };
        const reqs = (parsed.events ?? [])
          .map((e) => e.normalized_request)
          .filter((r): r is ReturnRequest => Boolean(r && r.request_id));
        setLastSyncAt(new Date().toISOString());
        if (reqs.length > 0) {
          recordFreshArrivals(reqs, 'live-sse-init');
        }
      } catch {
        // Ignore malformed SSE init frames
      }
    };

    const handleScored = (evt: MessageEvent) => {
      try {
        const parsed = JSON.parse(evt.data) as {
          event?: { normalized_request?: ReturnRequest };
        };
        const req = parsed.event?.normalized_request;
        setLastSyncAt(new Date().toISOString());
        if (req && req.request_id) {
          recordFreshArrivals([req], 'live-sse-stream');
        }
      } catch {
        // Ignore malformed SSE event frames
      }
    };

    return subscribeConsoleEvents({
      listeners: { init: handleInit, 'return_event:scored': handleScored },
      onOpen: () => {
        setStreamStatus('connected');
        setFeedError(null);
      },
      onError: () => setStreamStatus('polling_only'),
    });
  }, [liveFeedEnabled, recordFreshArrivals]);

  const handleToggleAutoRefresh = useCallback(() => {
    const next = toggleAutoRefreshEnabled(autoRefreshRef.current);
    autoRefreshRef.current = next;
    setAutoRefresh(next);
    if (!next.enabled) {
      setAutoStreamDemo(false);
    }
  }, []);

  const handleToggleAutoRefreshPause = useCallback(() => {
    const current = autoRefreshRef.current;
    if (!current.enabled) {
      const enabledState = toggleAutoRefreshEnabled(current);
      autoRefreshRef.current = enabledState;
      setAutoRefresh(enabledState);
      return;
    }
    const next = toggleAutoRefreshPaused(current);
    autoRefreshRef.current = next;
    setAutoRefresh(next);
    if (next.paused) {
      setAutoStreamDemo(false);
    }
  }, []);

  const handleChangePollInterval = useCallback((intervalSec: AutoRefreshIntervalSec) => {
    const next = setAutoRefreshInterval(autoRefreshRef.current, intervalSec);
    autoRefreshRef.current = next;
    setAutoRefresh(next);
  }, []);

  const handleManualPollNow = useCallback(() => {
    const next = resetAutoRefreshCountdown(autoRefreshRef.current);
    autoRefreshRef.current = next;
    setAutoRefresh(next);
    void pollServerQueue();
  }, [pollServerQueue]);

  // Initial sync whenever Auto-Refresh is enabled (unpaused)
  useEffect(() => {
    if (!autoRefresh.enabled || autoRefresh.paused) return;
    void pollServerQueue();
  }, [autoRefresh.enabled, pollServerQueue]);

  // 1-second visual countdown loop that polls automatically every intervalSec (default 30s)
  useEffect(() => {
    if (!autoRefresh.enabled || autoRefresh.paused) return;
    const timer = window.setInterval(() => {
      const { nextState, shouldPoll } = tickAutoRefreshCountdown(autoRefreshRef.current);
      autoRefreshRef.current = nextState;
      setAutoRefresh(nextState);
      if (shouldPoll) {
        void pollServerQueue();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [autoRefresh.enabled, autoRefresh.paused, pollServerQueue]);

  const handleSimulateIncoming = useCallback(async () => {
    if (!permissions.canSimulateIncoming || isSimulatingIncoming) return;
    setIsSimulatingIncoming(true);
    setFeedError(null);
    try {
      const seq = simSeqRef.current++;
      const spec = buildIncomingReturnEventPayload(seq);
      const result = await dispatchIncomingReturnEvent(spec, authToken);
      if (!result.ok) {
        setFeedError(result.error ?? 'Failed to dispatch incoming return');
        return;
      }
      setLastSyncAt(new Date().toISOString());
      // SSE normally appends this immediately; fallback-ingest idempotently if SSE is paused/unavailable
      if (result.request) {
        recordFreshArrivals([result.request], 'live-queue-dispatch');
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Incoming dispatch failed');
    } finally {
      setIsSimulatingIncoming(false);
    }
  }, [authToken, isSimulatingIncoming, permissions.canSimulateIncoming, recordFreshArrivals]);

  // Optional continuous Auto-Feed mode that emits real incoming returns on the active interval
  useEffect(() => {
    if (!liveFeedEnabled || !autoStreamDemo) return;
    const timer = window.setInterval(() => {
      void handleSimulateIncoming();
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [liveFeedEnabled, autoStreamDemo, pollIntervalMs, handleSimulateIncoming]);

  useEffect(() => {
    if (!bulkFeedback) return;
    const timer = window.setTimeout(() => setBulkFeedback(null), 6000);
    return () => window.clearTimeout(timer);
  }, [bulkFeedback]);

  useEffect(() => {
    if (!tooltipState) return;
    const clear = () => setTooltipState(null);
    window.addEventListener('scroll', clear, { passive: true, capture: true });
    window.addEventListener('resize', clear, { passive: true });
    return () => {
      window.removeEventListener('scroll', clear, { capture: true });
      window.removeEventListener('resize', clear);
    };
  }, [tooltipState]);

  const summary = useMemo(() => {
    let approve = 0;
    let manual_review = 0;
    let deny = 0;
    let flagged = 0;
    let criticalFlagged = 0;
    let totalValue = 0;
    let flaggedValue = 0;
    let deniedValue = 0;

    for (const row of rows) {
      totalValue += row.decision.total_value;
      if (row.decision.flagged) {
        flagged += 1;
        flaggedValue += row.decision.total_value;
        if (row.decision.flag_severity === 'critical') {
          criticalFlagged += 1;
        }
      }
      if (row.decision.action === 'approve') {
        approve += 1;
      } else if (row.decision.action === 'manual_review') {
        manual_review += 1;
      } else {
        deny += 1;
        deniedValue += row.decision.total_value;
      }
    }

    return {
      total: rows.length,
      approve,
      manual_review,
      deny,
      flagged,
      criticalFlagged,
      totalValue,
      flaggedValue,
      deniedValue,
    };
  }, [rows]);

  const velocityAlerts = useMemo(
    () => detectQueueVelocityAlerts(rows),
    [rows]
  );

  const velocitySignature = useMemo(
    () =>
      velocityAlerts
        .map((a) => `${a.id}:${a.requestCount}:${a.windowEndIso}`)
        .join('|'),
    [velocityAlerts]
  );

  const activeVelocityAlert = useMemo(
    () =>
      activeVelocityAlertId
        ? velocityAlerts.find((a) => a.id === activeVelocityAlertId) ?? null
        : null,
    [velocityAlerts, activeVelocityAlertId]
  );

  useEffect(() => {
    if (activeVelocityAlertId && !activeVelocityAlert) {
      setActiveVelocityAlertId(null);
    }
  }, [activeVelocityAlertId, activeVelocityAlert]);

  const showVelocityBanner =
    velocityAlerts.length > 0 && dismissedVelocitySignature !== velocitySignature;

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter(({ request, decision }) => {
      if (activeVelocityAlert && !matchesVelocityAlert({ request, decision }, activeVelocityAlert)) {
        return false;
      }
      if (actionFilter === 'flagged') {
        if (!decision.flagged) return false;
      } else if (actionFilter !== 'all' && decision.action !== actionFilter) {
        return false;
      }
      if (domainFilter === 'return_abuse' && decision.domain_scores.return_abuse === 0) {
        return false;
      }
      if (domainFilter === 'refund_fraud' && decision.domain_scores.refund_fraud === 0) {
        return false;
      }
      if (!q) return true;
      const resolvedPriority = resolveReturnPriority(request, decision);
      const haystack = [
        request.request_id,
        resolvedPriority,
        `priority:${resolvedPriority}`,
        request.customer.customer_id,
        request.customer.email,
        extractReturnDeviceId(request) ?? '',
        request.reason,
        decision.flagged ? `flagged ${decision.flag_severity}` : 'unflagged',
        decision.reason_code?.code ?? '',
        decision.reason_code?.label ?? '',
        decision.escalation_code?.code ?? '',
        ...request.items.map((i) => `${i.sku} ${i.name} ${i.category}`),
        ...decision.signals.map((s) => s.name),
        ...autoTagReturnRequest(decision, request),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'priority_desc') {
        const diff =
          RETURN_PRIORITY_RANK[resolveReturnPriority(b.request, b.decision)] -
          RETURN_PRIORITY_RANK[resolveReturnPriority(a.request, a.decision)];
        if (diff !== 0) return diff;
        return b.decision.risk_score - a.decision.risk_score;
      }
      if (sortBy === 'priority_asc') {
        const diff =
          RETURN_PRIORITY_RANK[resolveReturnPriority(a.request, a.decision)] -
          RETURN_PRIORITY_RANK[resolveReturnPriority(b.request, b.decision)];
        if (diff !== 0) return diff;
        return a.decision.risk_score - b.decision.risk_score;
      }
      if (sortBy === 'risk_desc') return b.decision.risk_score - a.decision.risk_score;
      if (sortBy === 'risk_asc') return a.decision.risk_score - b.decision.risk_score;
      if (sortBy === 'value_desc') return b.decision.total_value - a.decision.total_value;
      return (
        new Date(b.request.return_date).getTime() - new Date(a.request.return_date).getTime()
      );
    });
  }, [rows, search, actionFilter, domainFilter, sortBy, activeVelocityAlert]);

  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed.length < 2) return;
    const timer = window.setTimeout(() => {
      recordSearchInteraction({
        query: trimmed,
        view: 'queue',
        resultCount: filteredRows.length,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [search, filteredRows.length]);

  const activeRow = useMemo(() => {
    if (selectedId) {
      const found = rows.find((r) => r.request.request_id === selectedId);
      if (found) return found;
    }
    return filteredRows[0] ?? rows[0] ?? null;
  }, [rows, filteredRows, selectedId]);

  const heatmapBands = useMemo(
    () =>
      summarizeHeatmapDistribution(
        filteredRows.map((r) => r.decision),
        config
      ),
    [filteredRows, config]
  );

  const customerTrendByRequestId = useMemo(() => {
    const scorer = new ReturnsFraudAgent(config);
    const map = new Map<string, CustomerRiskTrend>();
    for (const row of rows) {
      map.set(
        row.request.request_id,
        buildCustomerRiskTrend(row, rows, config, scorer)
      );
    }
    return map;
  }, [rows, config]);

  const notesByRequestId = useMemo(() => {
    const map = new Map<string, ReturnRequestNote[]>();
    for (const note of notes) {
      const existing = map.get(note.requestId);
      if (existing) {
        existing.push(note);
      } else {
        map.set(note.requestId, [note]);
      }
    }
    return map;
  }, [notes]);

  const activeNotes = useMemo(() => {
    if (!activeRow) return [];
    return notesByRequestId.get(activeRow.request.request_id) ?? [];
  }, [activeRow, notesByRequestId]);

  const openNoteComposer = (
    requestId: string,
    presetCategory: ReturnNoteCategory = 'general',
    shouldApplyOverride = false
  ) => {
    onSelectId(requestId);
    setNoteCategory(presetCategory);
    setApplyOverrideWithNote(shouldApplyOverride);
    setNoteError(null);
    setNoteComposerOpen(true);
  };

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const [noteActionError, setNoteActionError] = useState<string | null>(null);
  const noteHeaders = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'ReturnsFraudConsole',
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
  });

  const handleSaveNoteEdit = async (note: ReturnRequestNote) => {
    setNoteActionError(null);
    const res = await fetch(`/api/notes/${encodeURIComponent(note.noteId)}`, {
      method: 'PATCH',
      headers: noteHeaders(),
      body: JSON.stringify({ content: editingNoteText }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; note?: ReturnRequestNote; error?: string };
    if (!res.ok || !data.ok || !data.note) {
      setNoteActionError(data.error ?? 'Could not save the note.');
      return;
    }
    onNoteUpdated?.(data.note);
    setEditingNoteId(null);
  };

  const handleDeleteNote = async (note: ReturnRequestNote) => {
    if (!window.confirm('Delete this note? The deletion is recorded in the audit trail.')) return;
    setNoteActionError(null);
    const res = await fetch(`/api/notes/${encodeURIComponent(note.noteId)}`, { method: 'DELETE', headers: noteHeaders() });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      setNoteActionError(data.error ?? 'Could not delete the note.');
      return;
    }
    onNoteDeleted?.(note.noteId);
  };

  const handleSubmitNote = async () => {
    if (!activeRow || !onAddNote || !permissions.canAddNote || savingNote) return;
    const trimmed = noteDraft.trim();
    if (trimmed.length < 2) {
      setNoteError('Please enter at least 2 characters explaining your review or override reasoning.');
      return;
    }
    setSavingNote(true);
    setNoteError(null);
    try {
      const res = await onAddNote({
        requestId: activeRow.request.request_id,
        content: trimmed,
        category: noteCategory,
      });
      if (!res.ok) {
        setNoteError(res.error);
        return;
      }
      if (
        applyOverrideWithNote &&
        permissions.canOverrideDecisions &&
        (noteCategory === 'override_approve' || noteCategory === 'override_deny')
      ) {
        const overrideAction = noteCategory === 'override_approve' ? 'approve' : 'deny';
        onBulkDecision([activeRow.request.request_id], overrideAction);
      }
      setNoteDraft('');
      setApplyOverrideWithNote(false);
      setNoteComposerOpen(false);
      setNoteSavedFlash(activeRow.request.request_id);
      window.setTimeout(() => setNoteSavedFlash(null), 2400);
    } finally {
      setSavingNote(false);
    }
  };

  const selectedExportRows = useMemo(() => {
    if (checkedIds.size === 0) return [];
    // Preserve current sort order for selected rows; include any checked row still in queue
    const inFiltered = filteredRows.filter((r) => checkedIds.has(r.request.request_id));
    const filteredSet = new Set(inFiltered.map((r) => r.request.request_id));
    const extras = rows.filter(
      (r) => checkedIds.has(r.request.request_id) && !filteredSet.has(r.request.request_id)
    );
    return [...inFiltered, ...extras];
  }, [checkedIds, filteredRows, rows]);

  const activeFilterSummary = useMemo(() => {
    const parts: string[] = [];
    if (activeVelocityAlert) {
      parts.push(
        `Velocity: ${
          activeVelocityAlert.identifierType === 'device_id' ? 'Device' : 'Email'
        } ${activeVelocityAlert.identifierValue}`
      );
    }
    if (actionFilter === 'flagged') parts.push('Flagged');
    else if (actionFilter === 'approve') parts.push('Approved');
    else if (actionFilter === 'manual_review') parts.push('Manual Review');
    else if (actionFilter === 'deny') parts.push('Denied');
    if (domainFilter === 'return_abuse') parts.push('Return Abuse');
    else if (domainFilter === 'refund_fraud') parts.push('Refund Fraud');
    if (search.trim()) parts.push(`Search "${search.trim()}"`);
    return parts.join(' · ');
  }, [activeVelocityAlert, actionFilter, domainFilter, search]);

  const selectedTotalValue = useMemo(
    () => selectedExportRows.reduce((acc, r) => acc + r.decision.total_value, 0),
    [selectedExportRows]
  );

  const selectedOverrideIds = useMemo(
    () =>
      selectedExportRows
        .map((r) => r.request.request_id)
        .filter((id) => Boolean(manualOverrides[id])),
    [selectedExportRows, manualOverrides]
  );

  const handleBulkAction = (action: 'approve' | 'deny') => {
    const ids = selectedExportRows.map((r) => r.request.request_id);
    if (ids.length === 0) return;
    onBulkDecision(ids, action);
    setCheckedIds(new Set());
    setBulkFeedback({ action, count: ids.length, requestIds: ids });
  };

  const handleBulkFlagAction = (flagged: boolean) => {
    const ids = selectedExportRows.map((r) => r.request.request_id);
    if (ids.length === 0) return;
    onBulkFlag(ids, flagged);
    setCheckedIds(new Set());
    setBulkFeedback({
      action: flagged ? 'flag' : 'unflag',
      count: ids.length,
      requestIds: ids,
    });
  };

  const handleFlagAllSuspiciousClick = () => {
    const count = onFlagAllSuspicious();
    setActionFilter('flagged');
    setBulkFeedback({ action: 'flag_all', count, requestIds: [] });
  };

  const handleBulkRevert = (ids: string[]) => {
    if (ids.length === 0) return;
    onClearOverrides(ids);
    setCheckedIds(new Set());
    setBulkFeedback({ action: 'revert', count: ids.length, requestIds: ids });
  };

  const allFilteredChecked =
    filteredRows.length > 0 &&
    filteredRows.every((r) => checkedIds.has(r.request.request_id));

  const toggleRowChecked = (requestId: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(requestId)) {
        next.delete(requestId);
      } else {
        next.add(requestId);
      }
      return next;
    });
  };

  const toggleAllFiltered = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredChecked) {
        for (const r of filteredRows) {
          next.delete(r.request.request_id);
        }
      } else {
        for (const r of filteredRows) {
          next.add(r.request.request_id);
        }
      }
      return next;
    });
  };

  const allFilteredExpanded =
    filteredRows.length > 0 &&
    filteredRows.every((r) => expandedIds.has(r.request.request_id));

  const toggleRowExpanded = (requestId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(requestId)) {
        next.delete(requestId);
      } else {
        next.add(requestId);
      }
      return next;
    });
  };

  const toggleAllExpanded = () => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredExpanded) {
        for (const r of filteredRows) {
          next.delete(r.request.request_id);
        }
      } else {
        for (const r of filteredRows) {
          next.add(r.request.request_id);
        }
      }
      return next;
    });
  };

  // Keyboard shortcut handler for Review Queue rapid triage (J/K, X, Enter, A, D, F, Esc)
  const shortcutStateRef = useRef({
    filteredRows,
    activeRow,
    selectedExportRows,
    checkedIds,
    permissions,
    shortcutsDisabled: shortcutsDisabled || noteComposerOpen,
    onSelectId,
    onBulkDecision,
    onBulkFlag,
    onShortcutFeedback,
  });
  shortcutStateRef.current = {
    filteredRows,
    activeRow,
    selectedExportRows,
    checkedIds,
    permissions,
    shortcutsDisabled: shortcutsDisabled || noteComposerOpen,
    onSelectId,
    onBulkDecision,
    onBulkFlag,
    onShortcutFeedback,
  };

  useEffect(() => {
    const handleQueueKeyDown = (event: KeyboardEvent) => {
      const state = shortcutStateRef.current;
      if (state.shortcutsDisabled) return;

      const action = matchGlobalShortcut(event, {
        activeView: 'queue',
        isEditableTarget: isEditableDomTarget(event.target),
        isHelpModalOpen: false,
      });
      if (!action) return;

      if (action.type === 'queue_next' || action.type === 'queue_prev') {
        const orderedIds = state.filteredRows.map((r) => r.request.request_id);
        const nextId = getAdjacentQueueRowId(
          orderedIds,
          state.activeRow?.request.request_id ?? null,
          action.type === 'queue_next' ? 'next' : 'prev'
        );
        if (!nextId) return;
        event.preventDefault();
        state.onSelectId(nextId);
        const rowEl = document.querySelector(`[data-queue-row-id="${CSS.escape(nextId)}"]`);
        if (rowEl && typeof rowEl.scrollIntoView === 'function') {
          rowEl.scrollIntoView({ block: 'nearest' });
        }
        return;
      }

      if (action.type === 'queue_clear_selection') {
        if (state.checkedIds.size > 0) {
          event.preventDefault();
          setCheckedIds(new Set());
          state.onShortcutFeedback?.('Cleared row selection (Esc)');
        }
        return;
      }

      if (action.type === 'queue_toggle_check') {
        const currentId = state.activeRow?.request.request_id;
        if (!currentId) return;
        event.preventDefault();
        const wasChecked = state.checkedIds.has(currentId);
        setCheckedIds((prev) => {
          const next = new Set(prev);
          if (next.has(currentId)) next.delete(currentId);
          else next.add(currentId);
          return next;
        });
        state.onShortcutFeedback?.(
          wasChecked ? `Unchecked ${currentId} (X)` : `Selected ${currentId} (X)`
        );
        return;
      }

      if (action.type === 'queue_toggle_expand') {
        if (
          event.target instanceof HTMLElement &&
          event.target.closest('button, a, [role="button"], summary')
        ) {
          return;
        }
        const currentId = state.activeRow?.request.request_id;
        if (!currentId) return;
        event.preventDefault();
        setExpandedIds((prev) => {
          const next = new Set(prev);
          if (next.has(currentId)) next.delete(currentId);
          else next.add(currentId);
          return next;
        });
        return;
      }

      if (action.type === 'queue_approve' || action.type === 'queue_deny') {
        const decisionAction = action.type === 'queue_approve' ? 'approve' : 'deny';
        const keyLabel = decisionAction === 'approve' ? 'A' : 'D';
        event.preventDefault();
        if (!state.permissions.canOverrideDecisions) {
          state.onShortcutFeedback?.(
            `${decisionAction === 'approve' ? 'Approve' : 'Deny'} shortcut (${keyLabel}) requires Fraud Analyst or Store Manager role`
          );
          return;
        }
        const checkedList = state.selectedExportRows.map((r) => r.request.request_id);
        const { targetIds, mode } = resolveQueueShortcutTargetIds(
          checkedList,
          state.activeRow?.request.request_id ?? null
        );
        if (targetIds.length === 0) return;

        state.onBulkDecision(targetIds, decisionAction);
        if (mode === 'checked') {
          setCheckedIds(new Set());
        }
        setBulkFeedback({
          action: decisionAction,
          count: targetIds.length,
          requestIds: targetIds,
        });
        const verb = decisionAction === 'approve' ? 'Approved' : 'Denied';
        const targetText =
          targetIds.length === 1 ? targetIds[0] : `${targetIds.length} returns`;
        state.onShortcutFeedback?.(`${verb} ${targetText} (${keyLabel})`);
        return;
      }

      if (action.type === 'queue_flag') {
        event.preventDefault();
        if (!state.permissions.canFlag) {
          state.onShortcutFeedback?.(
            'Flag shortcut (F) requires Fraud Analyst or Store Manager role'
          );
          return;
        }
        const checkedList = state.selectedExportRows.map((r) => r.request.request_id);
        const { targetIds, mode } = resolveQueueShortcutTargetIds(
          checkedList,
          state.activeRow?.request.request_id ?? null
        );
        if (targetIds.length === 0) return;

        const nextFlagged =
          mode === 'active' && state.activeRow ? !state.activeRow.decision.flagged : true;
        state.onBulkFlag(targetIds, nextFlagged);
        if (mode === 'checked') {
          setCheckedIds(new Set());
        }
        setBulkFeedback({
          action: nextFlagged ? 'flag' : 'unflag',
          count: targetIds.length,
          requestIds: targetIds,
        });
        const targetText =
          targetIds.length === 1 ? targetIds[0] : `${targetIds.length} returns`;
        state.onShortcutFeedback?.(
          `${nextFlagged ? 'Flagged' : 'Cleared flag on'} ${targetText} (F)`
        );
      }
    };

    window.addEventListener('keydown', handleQueueKeyDown);
    return () => window.removeEventListener('keydown', handleQueueKeyDown);
  }, []);

  const showRiskTooltip = (requestId: string, anchorEl: HTMLElement) => {
    const rect = anchorEl.getBoundingClientRect();
    const tooltipWidth = 288;
    const margin = 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placement: 'above' | 'below' = spaceBelow < 240 && rect.top > 240 ? 'above' : 'below';
    const rawLeft = rect.right - tooltipWidth;
    const left = Math.max(
      margin,
      Math.min(rawLeft, window.innerWidth - tooltipWidth - margin)
    );
    const top = placement === 'below' ? rect.bottom + 8 : rect.top - 8;
    setTooltipState({ requestId, top, left, placement });
  };

  const tooltipRow = useMemo(() => {
    if (!tooltipState) return null;
    return rows.find((r) => r.request.request_id === tooltipState.requestId) ?? null;
  }, [rows, tooltipState]);

  const openSignalLearnMore = useCallback(
    (
      request: ReturnRequest,
      decision: Decision,
      signalKey: string,
      observedDetail?: string,
      observedPoints?: number | null
    ) => {
      const guide = getSignalLearnMoreGuide(signalKey, observedDetail);
      const relatedMap = new Map<
        string,
        { key: string; label: string; points?: number | null; detail?: string }
      >();

      const sorted = [...decision.signals].sort((a, b) => b.points - a.points);
      for (const sig of sorted) {
        const sigGuide = getSignalLearnMoreGuide(sig.name, sig.detail);
        relatedMap.set(sig.name, {
          key: sig.name,
          label: sigGuide.slug,
          points: sig.points,
          detail: sig.detail,
        });
      }

      const breakdowns = getAbuseTagSignalBreakdown(decision, request);
      for (const group of breakdowns) {
        for (const chip of group.contributors) {
          const chipGuide = getSignalLearnMoreGuide(chip.chipLabel, chip.detail);
          const dedupeKey = chipGuide.signalName ?? chip.chipLabel;
          if (!relatedMap.has(dedupeKey)) {
            relatedMap.set(dedupeKey, {
              key: chip.chipLabel,
              label: chip.chipLabel,
              points: chip.points,
              detail: chip.detail,
            });
          }
        }
      }

      setLearnMoreContext({
        guide,
        requestId: request.request_id,
        observedDetail,
        observedPoints,
        relatedSignals: Array.from(relatedMap.values()),
      });
    },
    []
  );

  const triggerCsvDownload = (itemsToExport: QueueRow[], scopeSlug: string) => {
    if (!permissions.canExportCsv || itemsToExport.length === 0) return;
    const csvContent = buildQueueCsv(itemsToExport, config);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `returns-review-queue-${scopeSlug}-${dateStamp}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);

    setExportedCount(itemsToExport.length);
    window.setTimeout(() => setExportedCount(null), 1800);
  };

  const handleExportFilteredCsv = () => {
    toast.success('CSV export downloaded');
    const scopeSlug =
      actionFilter !== 'all' || domainFilter !== 'all' || search.trim()
        ? 'filtered'
        : 'all';
    triggerCsvDownload(filteredRows, scopeSlug);
  };

  const handleExportSelectedCsv = () => {
    toast.success('Selected returns exported as CSV');
    triggerCsvDownload(selectedExportRows, 'selected');
  };

  const handleCopyCli = async (decision: Decision) => {
    if (await copyText(formatCliLine(decision), { silent: true })) {
      setCopiedId(decision.request_id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } else {
      setCopiedId(null);
    }
  };

  const handleCopyDeniedSummary = async (requestId: string, text: string) => {
    if (await copyText(text, { silent: true })) {
      setCopiedSummaryId(requestId);
      window.setTimeout(() => setCopiedSummaryId(null), 1600);
    } else {
      setCopiedSummaryId(null);
    }
  };

  return (
    <div className={`space-y-6 ${selectedExportRows.length > 0 ? 'pb-20' : ''}`}>
      {/* Review Queue Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold text-white tracking-tight">
            Review Queue
          </h2>
          <p className="text-xs text-neutral-400 mt-0.5 font-mono tabular-nums">
            Showing {filteredRows.length} of {summary.total} return request
            {summary.total === 1 ? '' : 's'}
            {activeFilterSummary ? ` · ${activeFilterSummary}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {/* Auto-Refresh (30s) Toggle + Visual Countdown Indicator + Manual Pause Button */}
          <div
            className="inline-flex items-center h-9 rounded-md border border-neutral-800 bg-neutral-950 divide-x divide-neutral-800 shrink-0"
            role="group"
            aria-label="Queue auto-refresh controls"
          >
            <button
              type="button"
              role="switch"
              aria-checked={autoRefresh.enabled}
              aria-label={`Toggle Review Queue auto-refresh every ${autoRefresh.intervalSec} seconds`}
              onClick={handleToggleAutoRefresh}
              className={`inline-flex items-center gap-2 h-full px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white ${
                autoRefresh.enabled
                  ? 'rounded-l-md text-white bg-neutral-900/70'
                  : 'rounded-md text-neutral-400 hover:text-white'
              }`}
              title={`Automatically poll for new return requests every ${autoRefresh.intervalSec}s`}
            >
              <RefreshCw
                size={12}
                className={
                  isPolling
                    ? 'animate-spin text-white shrink-0'
                    : autoRefresh.enabled && !autoRefresh.paused
                      ? 'text-emerald-400 shrink-0'
                      : 'text-neutral-500 shrink-0'
                }
                aria-hidden="true"
              />
              <span>Auto-Refresh</span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                  autoRefresh.enabled ? 'bg-white' : 'bg-neutral-800'
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 rounded-full transition-transform ${
                    autoRefresh.enabled
                      ? 'translate-x-3.5 bg-black'
                      : 'translate-x-0.5 bg-neutral-400'
                  }`}
                />
              </span>
            </button>

            {autoRefresh.enabled && (() => {
              const radius = 6.5;
              const circumference = 2 * Math.PI * radius;
              const fraction = getAutoRefreshRemainingFraction(autoRefresh);
              const dashOffset = circumference * (1 - fraction);
              const countdownText = formatAutoRefreshCountdown(autoRefresh, isPolling);
              return (
                <>
                  <div
                    className="inline-flex items-center gap-1.5 h-full px-2.5 text-xs font-mono tabular-nums whitespace-nowrap shrink-0"
                    title={
                      autoRefresh.paused
                        ? `Auto-refresh paused with ${autoRefresh.secondsRemaining}s remaining`
                        : `Next automatic queue poll in ${autoRefresh.secondsRemaining}s (${autoRefresh.intervalSec}s interval)`
                    }
                    data-countdown-seconds={autoRefresh.secondsRemaining}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 18 18"
                      className="-rotate-90 shrink-0"
                      aria-hidden="true"
                    >
                      <circle
                        cx="9"
                        cy="9"
                        r={radius}
                        fill="none"
                        stroke="#262626"
                        strokeWidth="2"
                      />
                      <circle
                        cx="9"
                        cy="9"
                        r={radius}
                        fill="none"
                        stroke={autoRefresh.paused ? '#f59e0b' : '#ffffff'}
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeDasharray={circumference}
                        strokeDashoffset={dashOffset}
                        className="transition-[stroke-dashoffset] duration-300 ease-linear"
                      />
                    </svg>
                    <span
                      className={
                        autoRefresh.paused
                          ? 'text-amber-400 font-medium'
                          : 'text-neutral-200 font-medium'
                      }
                    >
                      {countdownText}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleToggleAutoRefreshPause}
                    aria-pressed={autoRefresh.paused}
                    aria-label={
                      autoRefresh.paused
                        ? 'Resume automatic queue refresh countdown'
                        : 'Pause automatic queue refresh countdown'
                    }
                    className={`inline-flex items-center gap-1.5 h-full px-2.5 text-xs font-medium rounded-r-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white ${
                      autoRefresh.paused
                        ? 'bg-white text-black hover:bg-neutral-200'
                        : 'text-neutral-300 hover:text-white hover:bg-neutral-900'
                    }`}
                    title={
                      autoRefresh.paused
                        ? 'Resume 30s auto-refresh polling'
                        : 'Temporarily pause auto-refresh countdown'
                    }
                  >
                    {autoRefresh.paused ? (
                      <>
                        <Play size={11} aria-hidden="true" />
                        <span>Resume</span>
                      </>
                    ) : (
                      <>
                        <Pause size={11} aria-hidden="true" />
                        <span>Pause</span>
                      </>
                    )}
                  </button>
                </>
              );
            })()}
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={heatmapMode}
            aria-label="Toggle Review Queue risk heatmap mode"
            onClick={toggleHeatmapMode}
            className={`inline-flex items-center gap-2.5 h-9 px-3 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white ${
              heatmapMode
                ? 'bg-neutral-900 border-neutral-600 text-white'
                : 'bg-neutral-950 border-neutral-800 text-neutral-300 hover:border-neutral-600 hover:text-white'
            }`}
            title="Color-code queue rows by aggregate risk score"
          >
            <Flame
              size={13}
              className={heatmapMode ? 'text-amber-400 shrink-0' : 'text-neutral-500 shrink-0'}
              aria-hidden="true"
            />
            <span>Heatmap</span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                heatmapMode ? 'bg-white' : 'bg-neutral-800'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 rounded-full transition-transform ${
                  heatmapMode
                    ? 'translate-x-3.5 bg-black'
                    : 'translate-x-0.5 bg-neutral-400'
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            disabled={!permissions.canExportCsv || filteredRows.length === 0}
            aria-disabled={!permissions.canExportCsv || filteredRows.length === 0}
            onClick={handleExportFilteredCsv}
            className={
              permissions.canExportCsv
                ? 'inline-flex items-center gap-2 h-9 px-3.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer transition-colors'
                : 'inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-neutral-400 bg-neutral-900 border border-neutral-800 rounded-md cursor-not-allowed whitespace-nowrap shrink-0'
            }
            title={
              permissions.canExportCsv
                ? `Export ${filteredRows.length} currently filtered return request${filteredRows.length === 1 ? '' : 's'} to CSV`
                : 'Requires queue:export_csv permission (Fraud Analyst or Store Manager)'
            }
          >
            {!permissions.canExportCsv ? (
              <>
                <Lock size={13} className="text-neutral-500" aria-hidden="true" />
                <span>Export to CSV</span>
                <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                  ({filteredRows.length})
                </span>
              </>
            ) : exportedCount !== null ? (
              <>
                <Check size={14} className="text-emerald-700" aria-hidden="true" />
                <span className="font-mono tabular-nums">
                  Exported {exportedCount} {exportedCount === 1 ? 'row' : 'rows'}
                </span>
              </>
            ) : (
              <>
                <Download size={14} aria-hidden="true" />
                <span>Export to CSV</span>
                <span className="font-mono text-[11px] opacity-70 tabular-nums">
                  ({filteredRows.length})
                </span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Velocity Alert Banner — notifies when any customer device ID or email exceeds 3 returns within 24 hours */}
      {showVelocityBanner ? (
        <section
          role="alert"
          aria-label="Velocity Alert"
          data-velocity-alert-count={velocityAlerts.length}
          className="bg-neutral-950 border border-red-500/40 rounded-lg overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-neutral-800 bg-red-950/20 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle
                size={15}
                className="text-red-400 shrink-0"
                aria-hidden="true"
              />
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                <h3 className="font-display text-sm font-semibold text-white">
                  Velocity Alert
                </h3>
                <span className="font-mono text-xs text-red-300 tabular-nums">
                  {velocityAlerts.length}{' '}
                  {velocityAlerts.length === 1 ? 'identifier' : 'identifiers'} exceeded{' '}
                  {VELOCITY_ALERT_THRESHOLD_EXCLUSIVE} returns in {VELOCITY_ALERT_WINDOW_HOURS}h
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {activeVelocityAlert && (
                <button
                  type="button"
                  onClick={() => setActiveVelocityAlertId(null)}
                  className="px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Show All Returns
                </button>
              )}
              <button
                type="button"
                onClick={() => setDismissedVelocitySignature(velocitySignature)}
                aria-label="Dismiss velocity alert banner"
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-neutral-400 hover:text-white rounded-md hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <X size={13} aria-hidden="true" />
                <span>Dismiss</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-neutral-800/80">
            {velocityAlerts.map((alert) => {
              const isFiltering = activeVelocityAlert?.id === alert.id;
              const typeLabel = alert.identifierType === 'device_id' ? 'Device ID' : 'Email';
              return (
                <div
                  key={alert.id}
                  className="px-4 py-3 flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-xs">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-neutral-400">
                        {typeLabel}
                      </span>
                      <span className="font-mono text-sm font-semibold text-white break-all">
                        {alert.identifierValue}
                      </span>
                      <span className="font-mono text-xs font-semibold text-red-400 tabular-nums">
                        {alert.requestCount} returns in {alert.spanLabel}
                      </span>
                      <span className="text-neutral-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-xs text-neutral-200 tabular-nums">
                        {formatCurrency(alert.totalValueUsd)} exposure
                      </span>
                      {alert.identifierType === 'device_id' && alert.customerIds.length > 1 && (
                        <>
                          <span className="text-neutral-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono text-xs text-amber-300 tabular-nums">
                            {alert.customerIds.length} linked accounts
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-400">
                      <span>Matching requests:</span>
                      {alert.requestIds.map((reqId) => (
                        <button
                          key={reqId}
                          type="button"
                          onClick={() => {
                            onSelectId(reqId);
                            setExpandedIds((prev) => new Set(prev).add(reqId));
                          }}
                          className="font-mono text-neutral-200 hover:text-white underline decoration-neutral-700 underline-offset-2 hover:decoration-white transition-colors cursor-pointer tabular-nums"
                        >
                          {reqId}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setCheckedIds(new Set(alert.requestIds));
                        if (alert.requestIds[0]) {
                          onSelectId(alert.requestIds[0]);
                        }
                        onShortcutFeedback?.(
                          `Selected ${alert.requestIds.length} velocity-flagged returns`
                        );
                      }}
                      className="h-8 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Select {alert.requestCount}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (isFiltering) {
                          setActiveVelocityAlertId(null);
                        } else {
                          setActiveVelocityAlertId(alert.id);
                          setActionFilter('all');
                          setDomainFilter('all');
                          setSearch('');
                          if (alert.requestIds[0]) {
                            onSelectId(alert.requestIds[0]);
                          }
                        }
                      }}
                      className={`h-8 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isFiltering
                          ? 'bg-neutral-800 text-white border border-neutral-600 hover:bg-neutral-700'
                          : 'bg-white text-black hover:bg-neutral-200'
                      }`}
                    >
                      {isFiltering ? 'Clear Filter' : 'Filter Queue'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : velocityAlerts.length > 0 ? (
        <div className="px-4 py-2 rounded-md bg-neutral-950 border border-neutral-800 flex items-center justify-between gap-3 text-xs text-neutral-400">
          <span className="flex items-center gap-2 font-mono tabular-nums">
            <AlertTriangle size={13} className="text-red-400 shrink-0" aria-hidden="true" />
            <span>
              {velocityAlerts.length} 24h velocity{' '}
              {velocityAlerts.length === 1 ? 'alert' : 'alerts'} dismissed
            </span>
          </span>
          <button
            type="button"
            onClick={() => setDismissedVelocitySignature(null)}
            className="text-neutral-200 hover:text-white underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Show Velocity Alert
          </button>
        </div>
      ) : null}

      {/* KPI Metric Strip — flat single-elevation obsidian surface with hairline dividers */}
      <section
        aria-label="Queue summary metrics"
        className="bg-neutral-950 border border-neutral-800 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-neutral-800"
      >
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Requests Evaluated</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-white font-mono tabular-nums">
              {summary.total}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {summary.approve} approved · {formatCurrency(summary.totalValue)}
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Flagged Suspicious</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-amber-400 font-mono tabular-nums">
              {summary.flagged}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {summary.criticalFlagged} critical · {formatCurrency(summary.flaggedValue)}
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Manual Review</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-white font-mono tabular-nums">
              {summary.manual_review}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {config.manualReviewThreshold}–{config.denyThreshold - 1} pts
            </span>
          </div>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-neutral-400">Denied / Blocked Value</p>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold text-red-400 font-mono tabular-nums">
              {summary.deny}
            </span>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {formatCurrency(summary.deniedValue)} blocked
            </span>
          </div>
        </div>
      </section>

      {/* Main Split Workspace: Table (Left) + Decision Inspector (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Queue Table Panel */}
        <section className="xl:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
          {/* Toolbar */}
          <div className="px-4 py-3.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[180px]">
              <Search
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, email, SKU, or signal..."
                aria-label="Search return requests"
                className="w-full h-9 pl-9 pr-3 text-sm bg-black border border-neutral-800 rounded-md text-neutral-100 placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none transition-colors"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
                {(
                  [
                    { id: 'all', label: `All (${summary.total})` },
                    { id: 'flagged', label: `Flagged (${summary.flagged})` },
                    { id: 'approve', label: `Approve (${summary.approve})` },
                    { id: 'manual_review', label: `Review (${summary.manual_review})` },
                    { id: 'deny', label: `Deny (${summary.deny})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActionFilter(tab.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      actionFilter === tab.id
                        ? 'bg-white text-black'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Secondary Utility Row */}
          <div className="px-4 py-2.5 border-b border-neutral-800/80 bg-black/50 flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-400">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <ArrowUpDown size={13} className="text-neutral-500" aria-hidden="true" />
                <label htmlFor="queue-sort" className="text-neutral-500">
                  Sort
                </label>
                <select
                  id="queue-sort"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="bg-black font-medium text-neutral-200 focus:outline-none cursor-pointer"
                >
                  <option value="priority_desc">Priority (high to low)</option>
                  <option value="priority_asc">Priority (low to high)</option>
                  <option value="risk_desc">Risk score (high to low)</option>
                  <option value="risk_asc">Risk score (low to high)</option>
                  <option value="value_desc">Return value (high to low)</option>
                  <option value="date_desc">Return date (newest)</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="domain-filter" className="text-neutral-500">
                  Module
                </label>
                <select
                  id="domain-filter"
                  value={domainFilter}
                  onChange={(e) =>
                    setDomainFilter(e.target.value as 'all' | 'return_abuse' | 'refund_fraud')
                  }
                  className="bg-black font-medium text-neutral-200 focus:outline-none cursor-pointer"
                >
                  <option value="all">All Signals</option>
                  <option value="return_abuse">Return Abuse Flagged</option>
                  <option value="refund_fraud">Refund Fraud Flagged</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {bulkFeedback && (
                <div
                  role="status"
                  className="inline-flex items-center gap-2 text-xs text-neutral-200"
                >
                  <span
                    className={
                      bulkFeedback.action === 'deny'
                        ? 'text-red-400 font-medium'
                        : bulkFeedback.action === 'approve'
                          ? 'text-emerald-400 font-medium'
                          : bulkFeedback.action === 'flag' || bulkFeedback.action === 'flag_all'
                            ? 'text-amber-400 font-medium'
                            : 'text-neutral-300 font-medium'
                    }
                  >
                    {bulkFeedback.action === 'approve'
                      ? `Approved ${bulkFeedback.count} selected`
                      : bulkFeedback.action === 'deny'
                        ? `Denied ${bulkFeedback.count} selected`
                        : bulkFeedback.action === 'flag_all'
                          ? `Flagged ${bulkFeedback.count} suspicious return${bulkFeedback.count === 1 ? '' : 's'}`
                          : bulkFeedback.action === 'flag'
                            ? `Flagged ${bulkFeedback.count} selected`
                            : bulkFeedback.action === 'unflag'
                              ? `Cleared flags on ${bulkFeedback.count} selected`
                              : `Reverted ${bulkFeedback.count} to engine`}
                  </span>
                  {(bulkFeedback.action === 'approve' || bulkFeedback.action === 'deny') && (
                    <button
                      type="button"
                      onClick={() => handleBulkRevert(bulkFeedback.requestIds)}
                      className="text-neutral-400 hover:text-white underline underline-offset-2 cursor-pointer"
                    >
                      Undo
                    </button>
                  )}
                </div>
              )}

              {rows.length > 0 && permissions.canFlag && (
                <button
                  type="button"
                  onClick={handleFlagAllSuspiciousClick}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 hover:text-amber-300 whitespace-nowrap cursor-pointer"
                  title="Flag every return with suspicious fraud, abuse, or review signals and filter the queue"
                >
                  <Flag size={12} aria-hidden="true" />
                  <span>Flag All Suspicious</span>
                </button>
              )}

              {filteredRows.length > 0 && (
                <button
                  type="button"
                  onClick={toggleAllExpanded}
                  className="inline-flex items-center gap-1 text-xs font-medium text-neutral-300 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  {allFilteredExpanded ? (
                    <ChevronDown size={13} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={13} aria-hidden="true" />
                  )}
                  <span>{allFilteredExpanded ? 'Collapse Signals' : 'Expand Signals'}</span>
                </button>
              )}

              {selectedExportRows.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCheckedIds(new Set())}
                  className="text-xs text-neutral-300 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  Clear selection ({selectedExportRows.length})
                </button>
              )}

              {/* Demo builds only: these replace the whole queue (and the saved copy on the server) with samples. */}
              {!DEMO_DATA_ENABLED ? null : isPromptOnly ? (
                <button
                  type="button"
                  onClick={onResetExtendedSamples}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-white hover:text-neutral-300 whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Load Full 13-Case Queue</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onLoadPromptSamplesOnly}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-300 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <span>Show 3 Benchmark Samples Only</span>
                </button>
              )}
            </div>
          </div>

          {/* Live Incoming Queue Stream & Polling Controls */}
          <div className="px-4 py-2 border-b border-neutral-800/80 bg-neutral-950 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <span className="inline-flex items-center gap-1.5 font-medium text-neutral-200 whitespace-nowrap">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    !liveFeedEnabled
                      ? 'bg-neutral-600'
                      : streamStatus === 'connected'
                        ? 'bg-emerald-400 animate-pulse'
                        : 'bg-amber-400'
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {!autoRefresh.enabled
                    ? 'Auto-Refresh Off'
                    : autoRefresh.paused
                      ? 'Auto-Refresh Paused'
                      : streamStatus === 'connected'
                        ? 'Live Feed · SSE + Poll'
                        : streamStatus === 'polling_only'
                          ? 'Live Feed · Polling'
                          : 'Connecting...'}
                </span>
              </span>

              {autoRefresh.enabled && (
                <span
                  className={`font-mono tabular-nums whitespace-nowrap ${
                    autoRefresh.paused ? 'text-amber-400' : 'text-neutral-400'
                  }`}
                >
                  {autoRefresh.paused
                    ? `Paused at ${autoRefresh.secondsRemaining}s`
                    : isPolling
                      ? 'Polling...'
                      : `Next poll in ${autoRefresh.secondsRemaining}s`}
                </span>
              )}

              {lastSyncAt && (
                <span className="text-neutral-500 font-mono tabular-nums whitespace-nowrap">
                  Synced {formatClockTime(lastSyncAt)}
                </span>
              )}

              {liveArrivedCount > 0 && (
                <span className="text-emerald-400 font-mono tabular-nums whitespace-nowrap">
                  +{liveArrivedCount} arrived
                </span>
              )}

              {latestArrival && (
                <button
                  type="button"
                  onClick={() => {
                    setActionFilter('all');
                    setDomainFilter('all');
                    setSearch('');
                    onSelectId(latestArrival.requestId);
                    setRecentArrivalIds((prev) => {
                      if (!prev.has(latestArrival.requestId)) return prev;
                      const next = new Set(prev);
                      next.delete(latestArrival.requestId);
                      return next;
                    });
                  }}
                  className="text-neutral-300 hover:text-white underline underline-offset-2 font-mono tabular-nums whitespace-nowrap cursor-pointer"
                  title="Inspect most recently arrived return request"
                >
                  Latest: {latestArrival.requestId}
                </button>
              )}

              {feedError && (
                <span className="text-red-400 truncate max-w-[200px]" title={feedError}>
                  {feedError}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <select
                aria-label="Live polling interval"
                value={autoRefresh.intervalSec}
                onChange={(e) =>
                  handleChangePollInterval(Number(e.target.value) as AutoRefreshIntervalSec)
                }
                className="h-7 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-200 font-mono focus:border-neutral-500 focus:outline-none cursor-pointer"
              >
                {AUTO_REFRESH_INTERVAL_OPTIONS_SEC.map((sec) => (
                  <option key={sec} value={sec}>
                    {sec}s poll
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleManualPollNow}
                disabled={isPolling}
                className="inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                title="Fetch new incoming return requests from server now and reset countdown"
              >
                <RefreshCw
                  size={12}
                  className={isPolling ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
                <span>Poll Now</span>
              </button>

              <button
                type="button"
                onClick={handleToggleAutoRefreshPause}
                className="inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white whitespace-nowrap cursor-pointer transition-colors"
                title={
                  liveFeedEnabled
                    ? 'Pause live SSE listener and 30s polling countdown'
                    : 'Resume live SSE listener and polling countdown'
                }
              >
                {liveFeedEnabled ? (
                  <>
                    <Pause size={12} aria-hidden="true" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play size={12} aria-hidden="true" />
                    <span>Resume</span>
                  </>
                )}
              </button>

              {permissions.canSimulateIncoming && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (!liveFeedEnabled) handleToggleAutoRefreshPause();
                      setAutoStreamDemo((prev) => {
                        const next = !prev;
                        if (next) {
                          void handleSimulateIncoming();
                        }
                        return next;
                      });
                    }}
                    aria-pressed={autoStreamDemo}
                    className={`inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium rounded-md border whitespace-nowrap cursor-pointer transition-colors ${
                      autoStreamDemo
                        ? 'bg-white text-black border-white'
                        : 'text-neutral-300 bg-neutral-900 border-neutral-800 hover:border-neutral-600 hover:text-white'
                    }`}
                    title="Automatically emit realistic incoming return requests every polling interval"
                  >
                    <Radio size={12} aria-hidden="true" />
                    <span>{autoStreamDemo ? 'Auto-Feed On' : 'Auto-Feed'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSimulateIncoming()}
                    disabled={isSimulatingIncoming}
                    className="inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium text-white bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                    title="Dispatch a realistic incoming return event through /api/v1/events"
                  >
                    <Zap size={12} aria-hidden="true" />
                    <span>{isSimulatingIncoming ? 'Receiving...' : 'Simulate Incoming'}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Table or Empty State */}
          {filteredRows.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <p className="text-sm font-medium text-white">
                {rows.length === 0
                  ? 'No return requests in the queue'
                  : 'No requests match your current search or filter'}
              </p>
              <p className="mt-1 text-xs text-neutral-400">
                {rows.length === 0
                  ? 'Returns sent by your returns platform appear here as soon as the server scores them. Nothing to review right now.'
                  : 'Clear the active filter or adjust your search query.'}
              </p>
              <div className="mt-4 flex items-center justify-center gap-3">
                {rows.length === 0 ? (
                  <>
                    {DEMO_DATA_ENABLED && (
                      <button
                        type="button"
                        onClick={onResetExtendedSamples}
                        className="px-4 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                      >
                        Reload Samples
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onOpenEvaluator}
                      className="px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                    >
                      Evaluate Return
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setActionFilter('all');
                      setDomainFilter('all');
                    }}
                    className="px-4 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                  >
                    Reset Filters
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {heatmapMode && (
                <div
                  aria-label="Risk heatmap score scale"
                  className="px-4 py-2 border-b border-neutral-800 bg-black/70 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11px]"
                >
                  <span className="font-medium text-neutral-300 whitespace-nowrap">
                    Risk Heatmap Scale
                  </span>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
                    {heatmapBands.map((band) => (
                      <span
                        key={band.tier}
                        className="inline-flex items-center gap-1.5 text-neutral-300 whitespace-nowrap"
                      >
                        <span
                          aria-hidden="true"
                          className={`inline-block h-2.5 w-2.5 rounded-xs ${band.swatchClass}`}
                        />
                        <span>{band.label}</span>
                        <span className="text-neutral-500">{band.rangeLabel}</span>
                        <span className="text-neutral-400">({band.count})</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                    <th className="py-2.5 pl-4 pr-2 w-8">
                      <input
                        type="checkbox"
                        checked={allFilteredChecked}
                        onChange={toggleAllFiltered}
                        aria-label="Select all visible return requests for CSV export"
                        className="h-3.5 w-3.5 rounded-xs border-neutral-700 accent-white cursor-pointer align-middle"
                      />
                    </th>
                    <th className="py-2.5 px-2 whitespace-nowrap">Request</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Priority</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Customer &amp; Item</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Value</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Risk</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Flag Severity</th>
                    <th className="py-2.5 pl-3 pr-4 whitespace-nowrap">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-sm">
                  {filteredRows.map(({ request, decision }) => {
                    const isSelected = activeRow?.request.request_id === request.request_id;
                    const isChecked = checkedIds.has(request.request_id);
                    const isExpanded = expandedIds.has(request.request_id);
                    const primaryItem = request.items[0];
                    const extraItems = request.items.length - 1;
                    const sortedSignals = [...decision.signals].sort((a, b) => b.points - a.points);
                    const severityVisuals = getFlagSeverityVisuals(
                      decision.flagged,
                      decision.flag_severity
                    );
                    const priority = resolveReturnPriority(request, decision);
                    const isNewArrival = recentArrivalIds.has(request.request_id);
                    const heatmapStyle = heatmapMode
                      ? getQueueRowHeatmapStyle(decision.risk_score, config)
                      : null;
                    const abuseTags = autoTagReturnRequest(decision, request);
                    return (
                      <Fragment key={request.request_id}>
                        <tr
                          data-queue-row-id={request.request_id}
                          data-heatmap-tier={heatmapStyle?.tier}
                          data-abuse-tags={abuseTags.length > 0 ? abuseTags.join(',') : undefined}
                          onClick={() => {
                            onSelectId(request.request_id);
                            if (isNewArrival) {
                              setRecentArrivalIds((prev) => {
                                const next = new Set(prev);
                                next.delete(request.request_id);
                                return next;
                              });
                            }
                          }}
                          className={`cursor-pointer transition-colors ${
                            heatmapStyle
                              ? isSelected
                                ? heatmapStyle.selectedRowBgClass
                                : heatmapStyle.rowBgClass
                              : isSelected
                                ? 'bg-neutral-900'
                                : severityVisuals.rowTintClass
                          }`}
                        >
                          <td
                            className="py-3 pl-4 pr-2 align-top"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleRowChecked(request.request_id)}
                              aria-label={`Select ${request.request_id} for export`}
                              className="mt-0.5 h-3.5 w-3.5 rounded-xs border-neutral-700 accent-white cursor-pointer"
                            />
                          </td>
                          <td className="py-3 px-2 align-top">
                            <div className="flex items-start gap-1.5">
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                aria-controls={`signals-row-${request.request_id}`}
                                aria-label={
                                  isExpanded
                                    ? `Collapse signal breakdown for ${request.request_id}`
                                    : `Expand signal breakdown for ${request.request_id}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleRowExpanded(request.request_id);
                                }}
                                className="mt-0.5 -ml-1 p-0.5 rounded-xs text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer shrink-0"
                                title={
                                  isExpanded
                                    ? 'Hide signal point breakdown'
                                    : 'Expand signal point breakdown'
                                }
                              >
                                {isExpanded ? (
                                  <ChevronDown size={13} aria-hidden="true" />
                                ) : (
                                  <ChevronRight size={13} aria-hidden="true" />
                                )}
                              </button>
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-xs font-semibold text-white tabular-nums whitespace-nowrap">
                                    {request.request_id}
                                  </span>
                                  {isNewArrival && (
                                    <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold uppercase tracking-wider bg-white text-black rounded-xs whitespace-nowrap">
                                      New
                                    </span>
                                  )}
                                  {permissions.canFlag && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onBulkFlag([request.request_id], !decision.flagged);
                                      }}
                                      aria-label={
                                        decision.flagged
                                          ? `Clear suspicious flag on ${request.request_id}`
                                          : `Flag ${request.request_id} as suspicious`
                                      }
                                      title={
                                        decision.flagged
                                          ? `Flagged (${formatFlagSeverityLabel(decision.flag_severity)}) — click to clear flag`
                                          : 'Flag as suspicious return'
                                      }
                                      className={`p-0.5 rounded-xs transition-colors cursor-pointer shrink-0 ${severityVisuals.iconClass}`}
                                    >
                                      <Flag size={11} aria-hidden="true" />
                                    </button>
                                  )}
                                  {(() => {
                                    const rowNoteCount =
                                      notesByRequestId.get(request.request_id)?.length ?? 0;
                                    return (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (permissions.canAddNote) {
                                            openNoteComposer(request.request_id, 'general', false);
                                          } else {
                                            onSelectId(request.request_id);
                                          }
                                        }}
                                        aria-label={
                                          permissions.canAddNote
                                            ? `Add note to ${request.request_id} (${rowNoteCount} existing)`
                                            : `View ${rowNoteCount} notes for ${request.request_id}`
                                        }
                                        title={
                                          permissions.canAddNote
                                            ? rowNoteCount > 0
                                              ? `${rowNoteCount} analyst note${rowNoteCount === 1 ? '' : 's'} — click to add note`
                                              : 'Add analyst note'
                                            : `${rowNoteCount} analyst note${rowNoteCount === 1 ? '' : 's'}`
                                        }
                                        className={`inline-flex items-center gap-0.5 px-1 py-0.5 rounded-xs text-[10px] font-mono transition-colors cursor-pointer shrink-0 ${
                                          rowNoteCount > 0
                                            ? 'text-sky-300 bg-sky-500/10 hover:bg-sky-500/20'
                                            : 'text-neutral-600 hover:text-neutral-200 hover:bg-neutral-800'
                                        }`}
                                      >
                                        {rowNoteCount > 0 ? (
                                          <>
                                            <MessageSquare size={10} aria-hidden="true" />
                                            <span>{rowNoteCount}</span>
                                          </>
                                        ) : (
                                          <MessageSquarePlus size={11} aria-hidden="true" />
                                        )}
                                      </button>
                                    );
                                  })()}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectId(request.request_id);
                                      setResponseDraftOpen(true);
                                    }}
                                    aria-label={`Draft templated customer response for ${request.request_id}`}
                                    title="Draft templated customer response"
                                    className="p-0.5 rounded-xs text-neutral-600 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer shrink-0"
                                  >
                                    <Mail size={11} aria-hidden="true" />
                                  </button>
                                </div>
                                <div className="mt-0.5 text-xs text-neutral-500 font-mono tabular-nums whitespace-nowrap">
                                  {formatShortDate(request.return_date)}
                                </div>
                                {decision.gift_card_fraud_alert && (
                                  <div className="mt-0.5 text-[11px] font-mono font-semibold text-red-400 whitespace-nowrap">
                                    GC-ALERT-001 · Unfunded Drain
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <PriorityBadge priority={priority} />
                          </td>

                          <td className="py-3 px-3 align-top min-w-[190px]">
                            <div className="text-xs font-medium text-neutral-100 truncate max-w-[230px]">
                              {request.customer.email}
                            </div>
                            <div className="mt-0.5 text-xs text-neutral-400 truncate max-w-[230px]">
                              {primaryItem ? primaryItem.name : 'No items'}
                              {extraItems > 0 ? ` +${extraItems} more` : ''}
                              {' · '}
                              {formatReasonLabel(request.reason)}
                            </div>
                            {abuseTags.length > 0 && (
                              <div
                                aria-label={`Auto-detected abuse tags: ${abuseTags.join(', ')}`}
                                className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] font-medium"
                              >
                                {abuseTags.map((tag, idx) => {
                                  const meta = RETURN_ABUSE_TAG_METADATA[tag];
                                  return (
                                    <Fragment key={tag}>
                                      {idx > 0 && (
                                        <span
                                          aria-hidden="true"
                                          className="text-neutral-600 select-none"
                                        >
                                          ·
                                        </span>
                                      )}
                                      <span
                                        title={meta.description}
                                        className={`${meta.textClass} whitespace-nowrap`}
                                      >
                                        {tag}
                                      </span>
                                    </Fragment>
                                  );
                                })}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 align-top text-right font-mono text-xs font-medium text-neutral-200 tabular-nums whitespace-nowrap">
                            {formatCurrency(decision.total_value)}
                          </td>

                          <td className="py-3 px-3 align-top text-right whitespace-nowrap">
                            <button
                              type="button"
                              aria-label={`View score breakdown for ${request.request_id} (${decision.risk_score.toFixed(1)} points)`}
                              onMouseEnter={(e) =>
                                showRiskTooltip(request.request_id, e.currentTarget)
                              }
                              onMouseLeave={() => setTooltipState(null)}
                              onFocus={(e) =>
                                showRiskTooltip(request.request_id, e.currentTarget)
                              }
                              onBlur={() => setTooltipState(null)}
                              onClick={(e) => {
                                e.stopPropagation();
                                setTooltipState(null);
                                toggleRowExpanded(request.request_id);
                              }}
                              className="inline-flex flex-col items-end gap-1 rounded-xs px-1 -mx-1 py-0.5 hover:bg-neutral-800/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-neutral-400 transition-colors cursor-pointer"
                            >
                              <div className="flex items-center justify-end gap-2">
                                {(() => {
                                  const customerTrend = customerTrendByRequestId.get(
                                    request.request_id
                                  );
                                  return customerTrend ? (
                                    <CustomerRiskSparkline
                                      trend={customerTrend}
                                      manualReviewThreshold={config.manualReviewThreshold}
                                      denyThreshold={config.denyThreshold}
                                    />
                                  ) : null;
                                })()}
                                <div className="flex items-baseline gap-1.5">
                                  {heatmapStyle && (
                                    <span
                                      className={`font-mono text-[10px] font-medium ${heatmapStyle.scoreTextClass}`}
                                    >
                                      {heatmapStyle.label}
                                    </span>
                                  )}
                                  <span
                                    className={`font-mono text-xs font-semibold tabular-nums underline decoration-neutral-700 decoration-dotted underline-offset-4 ${
                                      heatmapStyle ? heatmapStyle.scoreTextClass : 'text-white'
                                    }`}
                                  >
                                    {decision.risk_score.toFixed(1)}
                                  </span>
                                </div>
                              </div>
                              <RiskRuler
                                score={decision.risk_score}
                                manualReviewThreshold={config.manualReviewThreshold}
                                denyThreshold={config.denyThreshold}
                                compact
                              />
                            </button>
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <FlagSeverityBadge
                              flagged={decision.flagged}
                              severity={decision.flag_severity}
                            />
                          </td>

                          <td className="py-3 pl-3 pr-4 align-top whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <DecisionLabel action={decision.action} size="sm" />
                              {manualOverrides[request.request_id] && (
                                <span className="text-[11px] font-medium text-neutral-400">
                                  · Override
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
                              {decision.reason_code?.code}
                              {decision.escalation_code && (
                                <span className="text-red-400">
                                  {' '}· {decision.escalation_code.code}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleRowExpanded(request.request_id);
                                }}
                                className="hover:text-neutral-200 underline decoration-neutral-700 underline-offset-2 transition-colors cursor-pointer"
                              >
                                {decision.signals.length} signal
                                {decision.signals.length === 1 ? '' : 's'}
                              </button>
                              {decision.automated_mitigations && decision.automated_mitigations.length > 0 && (
                                <span className="text-emerald-400">
                                  {' '}· {decision.automated_mitigations.length} auto-mitigation
                                  {decision.automated_mitigations.length === 1 ? '' : 's'}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr
                            id={`signals-row-${request.request_id}`}
                            className="bg-black/70"
                          >
                            <td colSpan={8} className="px-5 py-3.5">
                              {decision.gift_card_fraud_alert && (
                                <div className="mb-3.5 p-3 rounded-md border border-red-500/35 bg-red-950/20 space-y-1.5 text-xs">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono font-semibold text-red-400">
                                        {decision.gift_card_fraud_alert.alert_code}
                                      </span>
                                      <span aria-hidden="true" className="text-neutral-600">·</span>
                                      <span className="font-semibold text-white">
                                        Gift Card Fraud Flow Alert
                                      </span>
                                      {decision.gift_card_fraud_alert.card_id && (
                                        <>
                                          <span aria-hidden="true" className="text-neutral-600">·</span>
                                          <span className="font-mono text-neutral-300">
                                            {decision.gift_card_fraud_alert.card_id}
                                          </span>
                                        </>
                                      )}
                                    </div>
                                    <span className="font-mono text-[11px] uppercase font-semibold text-red-400">
                                      {decision.gift_card_fraud_alert.severity}
                                    </span>
                                  </div>
                                  <div className="font-mono text-[11px] text-neutral-200">
                                    Flow: {decision.gift_card_fraud_alert.flow_stages.join(' → ')}
                                    {decision.gift_card_fraud_alert.loaded_amount !== null &&
                                      ` · Loaded ${formatCurrency(decision.gift_card_fraud_alert.loaded_amount)}`}
                                    {decision.gift_card_fraud_alert.spent_amount !== null &&
                                      ` · Spent ${formatCurrency(decision.gift_card_fraud_alert.spent_amount)}`}
                                  </div>
                                  <p className="text-neutral-300 leading-relaxed">
                                    {decision.gift_card_fraud_alert.recommended_action}
                                  </p>
                                </div>
                              )}
                              {decision.money_order_fraud_alert && (
                                <div className="mb-3.5 p-3 rounded-md border border-red-500/35 bg-red-950/20 space-y-1.5 text-xs">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono font-semibold text-red-400">
                                        {decision.money_order_fraud_alert.alert_code}
                                      </span>
                                      <span aria-hidden="true" className="text-neutral-600">·</span>
                                      <span className="font-semibold text-white">
                                        Money Order Fraud Alert
                                      </span>
                                      {decision.money_order_fraud_alert.serial_number && (
                                        <>
                                          <span aria-hidden="true" className="text-neutral-600">·</span>
                                          <span className="font-mono text-neutral-300">
                                            {decision.money_order_fraud_alert.serial_number}
                                          </span>
                                        </>
                                      )}
                                      {decision.money_order_fraud_alert.issuer && (
                                        <>
                                          <span aria-hidden="true" className="text-neutral-600">·</span>
                                          <span className="text-neutral-300">
                                            {decision.money_order_fraud_alert.issuer}
                                          </span>
                                        </>
                                      )}
                                    </div>
                                    <span className="font-mono text-[11px] uppercase font-semibold text-red-400">
                                      {decision.money_order_fraud_alert.severity}
                                    </span>
                                  </div>
                                  <div className="font-mono text-[11px] text-neutral-200 tabular-nums">
                                    Flow: {decision.money_order_fraud_alert.flow_stages.join(' → ')}
                                    {decision.money_order_fraud_alert.face_amount !== null &&
                                      ` · Face ${formatCurrency(decision.money_order_fraud_alert.face_amount)}`}
                                    {decision.money_order_fraud_alert.payment_gap > 0 &&
                                      ` · Gap ${formatCurrency(decision.money_order_fraud_alert.payment_gap)}`}
                                  </div>
                                  <p className="text-neutral-300 leading-relaxed">
                                    {decision.money_order_fraud_alert.recommended_action}
                                  </p>
                                </div>
                              )}
                              {decision.action === 'deny' && (() => {
                                const deniedSummary = buildDeniedSummaryForAgent(
                                  request,
                                  decision,
                                  config,
                                  manualOverrides[request.request_id] === 'deny'
                                );
                                return (
                                  <div className="pb-3.5 mb-3.5 border-b border-neutral-800/80 space-y-2.5 text-xs">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-semibold text-red-400">
                                          Why this was denied
                                        </span>
                                        <span aria-hidden="true" className="text-neutral-700">
                                          ·
                                        </span>
                                        <span className="text-neutral-400">
                                          Plain-language summary for Customer Service
                                        </span>
                                      </div>

                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleCopyDeniedSummary(
                                            request.request_id,
                                            deniedSummary.copyText
                                          )
                                        }
                                        className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-300 hover:text-white whitespace-nowrap cursor-pointer"
                                      >
                                        {copiedSummaryId === request.request_id ? (
                                          <>
                                            <Check
                                              size={12}
                                              className="text-emerald-400"
                                              aria-hidden="true"
                                            />
                                            <span>Copied CS Summary</span>
                                          </>
                                        ) : (
                                          <>
                                            <Copy size={12} aria-hidden="true" />
                                            <span>Copy CS Summary</span>
                                          </>
                                        )}
                                      </button>
                                    </div>

                                    <p className="text-neutral-200 leading-relaxed">
                                      {deniedSummary.lead}
                                    </p>

                                    {deniedSummary.reasons.length > 0 && (
                                      <ul className="space-y-1.5 text-neutral-300">
                                        {deniedSummary.reasons.map((item) => (
                                          <li
                                            key={item.signalName}
                                            className="flex items-start gap-2 leading-relaxed"
                                          >
                                            <span
                                              aria-hidden="true"
                                              className="text-neutral-600 select-none"
                                            >
                                              –
                                            </span>
                                            <span>
                                              <span className="font-medium text-white">
                                                {item.headline}:
                                              </span>{' '}
                                              <span className="text-neutral-300">
                                                {item.explanation}
                                              </span>
                                            </span>
                                          </li>
                                        ))}
                                      </ul>
                                    )}

                                    <p className="pt-1 text-neutral-400 leading-relaxed">
                                      <span className="font-medium text-neutral-200">
                                        Agent guidance:
                                      </span>{' '}
                                      {deniedSummary.guidance}
                                    </p>
                                  </div>
                                );
                              })()}

                              {(() => {
                                const tagBreakdowns = getAbuseTagSignalBreakdown(decision, request);
                                if (tagBreakdowns.length === 0) return null;
                                const totalChipCount = tagBreakdowns.reduce(
                                  (sum, entry) => sum + entry.contributors.length,
                                  0
                                );
                                return (
                                  <div
                                    aria-label="Contributing risk signals by abuse tag"
                                    data-testid={`tag-signal-breakdown-${request.request_id}`}
                                    className="pb-3.5 mb-3.5 border-b border-neutral-800/80 space-y-2.5 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-semibold text-neutral-200">
                                          Tag Signal Breakdown
                                        </span>
                                        <span aria-hidden="true" className="text-neutral-700">
                                          ·
                                        </span>
                                        <span className="text-neutral-400">
                                          Specific signals contributing to auto-assigned abuse tags
                                        </span>
                                      </div>
                                      <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                                        {tagBreakdowns.length}{' '}
                                        {tagBreakdowns.length === 1 ? 'tag' : 'tags'} ·{' '}
                                        {totalChipCount}{' '}
                                        {totalChipCount === 1 ? 'signal' : 'signals'}
                                      </span>
                                    </div>

                                    <div className="space-y-2">
                                      {tagBreakdowns.map((group) => {
                                        const meta = RETURN_ABUSE_TAG_METADATA[group.tag];
                                        return (
                                          <div
                                            key={group.tag}
                                            className="flex flex-col sm:flex-row sm:items-center gap-2"
                                          >
                                            <div className="flex items-center gap-2 sm:w-44 shrink-0">
                                              <span
                                                className={`font-mono text-xs font-semibold whitespace-nowrap ${meta.textClass}`}
                                              >
                                                {group.tag}
                                              </span>
                                              {group.totalPoints > 0 && (
                                                <span className="font-mono text-[11px] text-neutral-400 tabular-nums whitespace-nowrap">
                                                  +{group.totalPoints} pts
                                                </span>
                                              )}
                                            </div>

                                            <ul
                                              aria-label={`Risk signals contributing to ${group.tag}`}
                                              className="flex flex-wrap items-center gap-1.5"
                                            >
                                              {group.contributors.map((chip) => (
                                                <li key={`${group.tag}-${chip.key}`}>
                                                  <button
                                                    type="button"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      openSignalLearnMore(
                                                        request,
                                                        decision,
                                                        chip.chipLabel,
                                                        chip.detail,
                                                        chip.points
                                                      );
                                                    }}
                                                    title={`${chip.detail} — Click to learn more`}
                                                    aria-label={`Learn more about ${chip.chipLabel}`}
                                                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm border font-mono text-[11px] leading-tight whitespace-nowrap cursor-pointer hover:brightness-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white transition-all ${meta.chipClass}`}
                                                  >
                                                    <span>{chip.chipLabel}</span>
                                                    {chip.points !== null && (
                                                      <span className="opacity-75 tabular-nums">
                                                        +{chip.points}
                                                      </span>
                                                    )}
                                                    <Info
                                                      size={10}
                                                      className="opacity-65 shrink-0"
                                                      aria-hidden="true"
                                                    />
                                                  </button>
                                                </li>
                                              ))}
                                            </ul>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })()}

                              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-neutral-800/80 text-xs">
                                <div className="flex flex-wrap items-center gap-2 text-neutral-400">
                                  <span className="font-semibold text-neutral-200">
                                    Signal Point Breakdown
                                  </span>
                                  <span aria-hidden="true" className="text-neutral-700">·</span>
                                  <span className="font-mono tabular-nums">
                                    Core {decision.domain_scores.core}
                                  </span>
                                  <span aria-hidden="true" className="text-neutral-700">/</span>
                                  <span
                                    className={`font-mono tabular-nums ${
                                      decision.domain_scores.return_abuse > 0
                                        ? 'text-amber-400'
                                        : 'text-neutral-400'
                                    }`}
                                  >
                                    Abuse {decision.domain_scores.return_abuse}
                                  </span>
                                  <span aria-hidden="true" className="text-neutral-700">/</span>
                                  <span
                                    className={`font-mono tabular-nums ${
                                      decision.domain_scores.refund_fraud > 0
                                        ? 'text-red-400'
                                        : 'text-neutral-400'
                                    }`}
                                  >
                                    Refund {decision.domain_scores.refund_fraud}
                                  </span>
                                </div>

                                <div className="flex items-center gap-2 font-mono tabular-nums text-neutral-400">
                                  <span>
                                    Raw {decision.raw_score} pts
                                    {decision.raw_score > 100 ? ' (capped at 100.0)' : ''}
                                  </span>
                                  <span aria-hidden="true" className="text-neutral-700">·</span>
                                  <span className="font-semibold text-white">
                                    Score {decision.risk_score.toFixed(1)}
                                  </span>
                                </div>
                              </div>

                              {sortedSignals.length === 0 ? (
                                <p className="py-3 text-xs text-neutral-400">
                                  No risk signals triggered — all active scoring rules evaluated at 0 points.
                                </p>
                              ) : (
                                <ul className="divide-y divide-neutral-800/60">
                                  {sortedSignals.map((sig) => {
                                    const meta = SIGNAL_METADATA[sig.name];
                                    const sharePct =
                                      decision.raw_score > 0
                                        ? Math.round((sig.points / decision.raw_score) * 100)
                                        : 0;
                                    const barWidth = Math.min(
                                      100,
                                      Math.round(
                                        (sig.points / Math.max(decision.raw_score, 100)) * 100
                                      )
                                    );
                                    const domainColor =
                                      (sig.domain as SignalDomain) === 'refund_fraud'
                                        ? 'text-red-400'
                                        : (sig.domain as SignalDomain) === 'return_abuse'
                                          ? 'text-amber-400'
                                          : 'text-neutral-500';
                                    const barColor =
                                      (sig.domain as SignalDomain) === 'refund_fraud'
                                        ? 'bg-red-400'
                                        : (sig.domain as SignalDomain) === 'return_abuse'
                                          ? 'bg-amber-400'
                                          : 'bg-neutral-300';

                                    return (
                                      <li
                                        key={sig.name}
                                        className="py-2 flex items-start justify-between gap-4 text-xs"
                                      >
                                        <div className="min-w-0">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-medium text-neutral-100">
                                              {meta ? meta.label : sig.name}
                                            </span>
                                            <span
                                              aria-hidden="true"
                                              className="text-neutral-700"
                                            >
                                              ·
                                            </span>
                                            <span className="font-mono text-[11px] text-neutral-400">
                                              {sig.name}
                                            </span>
                                            <span
                                              aria-hidden="true"
                                              className="text-neutral-700"
                                            >
                                              ·
                                            </span>
                                            <span className={domainColor}>
                                              {formatDomainLabel(sig.domain)}
                                            </span>
                                            <span
                                              aria-hidden="true"
                                              className="text-neutral-700"
                                            >
                                              ·
                                            </span>
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                openSignalLearnMore(
                                                  request,
                                                  decision,
                                                  sig.name,
                                                  sig.detail,
                                                  sig.points
                                                );
                                              }}
                                              aria-label={`Learn more about ${meta ? meta.label : sig.name}`}
                                              className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-400 hover:text-white underline decoration-neutral-700 hover:decoration-neutral-400 underline-offset-2 transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white rounded-xs"
                                            >
                                              <Info size={11} aria-hidden="true" />
                                              <span>Learn more</span>
                                            </button>
                                          </div>
                                          <p className="mt-0.5 text-neutral-400 leading-relaxed">
                                            {sig.detail}
                                          </p>
                                        </div>

                                        <div className="flex items-center gap-3 shrink-0 pt-0.5">
                                          <div
                                            className="hidden sm:block w-16 h-1 bg-neutral-800 rounded-full overflow-hidden"
                                            aria-hidden="true"
                                          >
                                            <div
                                              className={`h-full ${barColor}`}
                                              style={{ width: `${Math.max(8, barWidth)}%` }}
                                            />
                                          </div>
                                          <span className="font-mono text-[11px] text-neutral-500 tabular-nums w-8 text-right">
                                            {sharePct}%
                                          </span>
                                          <span className="font-mono font-semibold text-white tabular-nums w-14 text-right">
                                            +{sig.points} pts
                                          </span>
                                        </div>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}

                              <div className="pt-2.5 border-t border-neutral-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
                                <span className="font-mono tabular-nums">
                                  Policy bands: &lt;{config.manualReviewThreshold} Approve ·{' '}
                                  {config.manualReviewThreshold}–{config.denyThreshold - 1} Review ·{' '}
                                  ≥{config.denyThreshold} Deny
                                </span>
                                <button
                                  type="button"
                                  onClick={() => toggleRowExpanded(request.request_id)}
                                  className="text-neutral-400 hover:text-white font-medium cursor-pointer"
                                >
                                  Collapse
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </section>

        {/* Right Panel: Decision Inspector */}
        <aside className="xl:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
          {!activeRow ? (
            <div className="p-8 text-center text-sm text-neutral-400">
              Select a return request from the queue to inspect its signal breakdown.
            </div>
          ) : (
            <div className="divide-y divide-neutral-800">
              {/* Header */}
              <div className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                      <span className="font-mono font-medium text-neutral-200">
                        {activeRow.request.request_id}
                      </span>
                      <PriorityBadge
                        priority={resolveReturnPriority(
                          activeRow.request,
                          activeRow.decision
                        )}
                      />
                      <span aria-hidden="true">·</span>
                      <span>{activeRow.request.customer.customer_id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">
                        {activeRow.request.customer.loyalty_tier || 'standard'} tier
                      </span>
                    </div>
                    <h2 className="mt-1 text-lg font-semibold text-white">
                      {activeRow.request.customer.email}
                    </h2>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-mono text-2xl font-semibold text-white tabular-nums leading-none">
                      {activeRow.decision.risk_score.toFixed(1)}
                      <span className="text-xs font-normal text-neutral-500"> / 100</span>
                    </div>
                    <div className="mt-1.5 flex justify-end">
                      <DecisionLabel action={activeRow.decision.action} size="sm" />
                    </div>
                  </div>
                </div>

                <div className="mt-4">
                  <RiskRuler
                    score={activeRow.decision.risk_score}
                    manualReviewThreshold={config.manualReviewThreshold}
                    denyThreshold={config.denyThreshold}
                  />
                </div>

                {activeRow.decision.raw_score > 100 && (
                  <p className="mt-2 text-xs text-neutral-400 font-mono tabular-nums">
                    Additive raw total {activeRow.decision.raw_score} pts capped at 100.0
                  </p>
                )}

                {/* Suspicious Return Flag Status */}
                <div className="mt-4 pt-3.5 border-t border-neutral-800/80 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <span className="text-neutral-500">Suspicious Flag Status</span>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <FlagSeverityBadge
                        flagged={activeRow.decision.flagged}
                        severity={activeRow.decision.flag_severity}
                      />
                      {flagOverrides[activeRow.request.request_id] !== undefined && (
                        <span className="text-neutral-500">· Operator</span>
                      )}
                    </div>
                    {activeRow.decision.flagged && activeRow.decision.flag_reasons.length > 0 && (
                      <p className="mt-0.5 text-neutral-400">
                        {activeRow.decision.flag_reasons.slice(0, 3).join(' · ')}
                        {activeRow.decision.flag_reasons.length > 3
                          ? ` +${activeRow.decision.flag_reasons.length - 3} more`
                          : ''}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onBulkFlag([activeRow.request.request_id], !activeRow.decision.flagged)
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Flag size={11} aria-hidden="true" />
                    <span>{activeRow.decision.flagged ? 'Clear Flag' : 'Flag Suspicious'}</span>
                  </button>
                </div>

                {/* Gift Card Fraud Flow Alert Callout */}
                {activeRow.decision.gift_card_fraud_alert && (
                  <div className="mt-4 p-3.5 rounded-md border border-red-500/40 bg-red-950/20 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-red-400">
                          {activeRow.decision.gift_card_fraud_alert.alert_code}
                        </span>
                        <span aria-hidden="true" className="text-neutral-600">·</span>
                        <span className="font-semibold text-white">Gift Card Fraud Alert</span>
                      </div>
                      <span className="font-mono text-[11px] uppercase font-semibold text-red-400">
                        {activeRow.decision.gift_card_fraud_alert.severity}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums text-neutral-200">
                      <div>
                        <span className="text-neutral-500">Card ID: </span>
                        {activeRow.decision.gift_card_fraud_alert.card_id ?? 'Unspecified'}
                      </div>
                      <div className="text-right">
                        {activeRow.decision.gift_card_fraud_alert.loaded_amount !== null && (
                          <span>
                            Loaded {formatCurrency(activeRow.decision.gift_card_fraud_alert.loaded_amount)}
                          </span>
                        )}
                        {activeRow.decision.gift_card_fraud_alert.spent_amount !== null && (
                          <span className="text-red-400">
                            {' '}· Spent {formatCurrency(activeRow.decision.gift_card_fraud_alert.spent_amount)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="pt-1.5 border-t border-red-500/20 font-mono text-[11px] text-neutral-100">
                      {activeRow.decision.gift_card_fraud_alert.flow_stages.join(' → ')}
                    </div>

                    {activeRow.decision.gift_card_load_event && (
                      <div className="pt-2 border-t border-red-500/20 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-neutral-200">
                        <div>
                          <span className="text-neutral-500">load_id: </span>
                          {activeRow.decision.gift_card_load_event.load_id}
                        </div>
                        <div>
                          <span className="text-neutral-500">card_number: </span>
                          {activeRow.decision.gift_card_load_event.card_number}
                        </div>
                        <div>
                          <span className="text-neutral-500">transaction_id: </span>
                          {activeRow.decision.gift_card_load_event.transaction_id}
                        </div>
                        <div>
                          <span className="text-neutral-500">employee_id: </span>
                          {activeRow.decision.gift_card_load_event.employee_id}
                        </div>
                        <div>
                          <span className="text-neutral-500">store_id: </span>
                          {activeRow.decision.gift_card_load_event.store_id}
                        </div>
                        <div>
                          <span className="text-neutral-500">activation_status: </span>
                          <span className="text-red-400">
                            {activeRow.decision.gift_card_load_event.activation_status}
                          </span>
                        </div>
                        <div>
                          <span className="text-neutral-500">load_amount: </span>
                          {formatCurrency(activeRow.decision.gift_card_load_event.load_amount)}
                        </div>
                        <div>
                          <span className="text-neutral-500">tender_amount: </span>
                          <span
                            className={
                              activeRow.decision.gift_card_load_event.tender_amount <
                              activeRow.decision.gift_card_load_event.load_amount
                                ? 'text-red-400 font-semibold'
                                : 'text-emerald-400'
                            }
                          >
                            {formatCurrency(activeRow.decision.gift_card_load_event.tender_amount)}
                          </span>
                        </div>
                        <div className="col-span-2 truncate">
                          <span className="text-neutral-500">load_timestamp: </span>
                          {activeRow.decision.gift_card_load_event.load_timestamp}
                        </div>
                        <div className="col-span-2">
                          <span className="text-neutral-500">risk_score: </span>
                          <span className="text-white font-semibold">
                            {activeRow.decision.gift_card_load_event.risk_score.toFixed(1)}
                          </span>
                        </div>
                      </div>
                    )}

                    <p className="text-neutral-300 leading-relaxed">
                      {activeRow.decision.gift_card_fraud_alert.recommended_action}
                    </p>
                  </div>
                )}

                {/* Money Order Fraud Alert Callout */}
                {activeRow.decision.money_order_fraud_alert && (
                  <div className="mt-4 p-3.5 rounded-md border border-red-500/40 bg-red-950/20 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-red-400">
                          {activeRow.decision.money_order_fraud_alert.alert_code}
                        </span>
                        <span aria-hidden="true" className="text-neutral-600">·</span>
                        <span className="font-semibold text-white">Money Order Fraud Alert</span>
                      </div>
                      <span className="font-mono text-[11px] uppercase font-semibold text-red-400">
                        {activeRow.decision.money_order_fraud_alert.severity}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums text-neutral-200">
                      <div>
                        <span className="text-neutral-500">Serial: </span>
                        {activeRow.decision.money_order_fraud_alert.serial_number ?? 'Unspecified'}
                      </div>
                      <div className="text-right">
                        {activeRow.decision.money_order_fraud_alert.face_amount !== null && (
                          <span>
                            Face {formatCurrency(activeRow.decision.money_order_fraud_alert.face_amount)}
                          </span>
                        )}
                        {activeRow.decision.money_order_fraud_alert.payment_gap > 0 && (
                          <span className="text-red-400">
                            {' '}· Gap {formatCurrency(activeRow.decision.money_order_fraud_alert.payment_gap)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="pt-1.5 border-t border-red-500/20 font-mono text-[11px] text-neutral-100">
                      {activeRow.decision.money_order_fraud_alert.flow_stages.join(' → ')}
                    </div>

                    {activeRow.decision.money_order_event && (
                      <div className="pt-2 border-t border-red-500/20 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-neutral-200">
                        <div>
                          <span className="text-neutral-500">issuer: </span>
                          {activeRow.decision.money_order_event.issuer}
                        </div>
                        <div>
                          <span className="text-neutral-500">status: </span>
                          <span className="text-red-400">
                            {activeRow.decision.money_order_event.status}
                          </span>
                        </div>
                        <div>
                          <span className="text-neutral-500">store_id: </span>
                          {activeRow.decision.money_order_event.store_id}
                        </div>
                        <div>
                          <span className="text-neutral-500">presentments: </span>
                          {activeRow.decision.money_order_event.presentment_count ?? 1}x
                        </div>
                        <div>
                          <span className="text-neutral-500">face_amount: </span>
                          {formatCurrency(activeRow.decision.money_order_event.face_amount)}
                        </div>
                        <div>
                          <span className="text-neutral-500">tender_amount: </span>
                          <span
                            className={
                              activeRow.decision.money_order_event.tender_amount <
                              activeRow.decision.money_order_event.face_amount
                                ? 'text-red-400 font-semibold'
                                : 'text-emerald-400'
                            }
                          >
                            {formatCurrency(activeRow.decision.money_order_event.tender_amount)}
                          </span>
                        </div>
                        {(activeRow.decision.money_order_event.structuring_count_24h ?? 0) > 0 && (
                          <div className="col-span-2 text-amber-400">
                            24h structuring: {activeRow.decision.money_order_event.structuring_count_24h} instruments
                            {(activeRow.decision.money_order_event.cumulative_amount_24h ?? 0) > 0
                              ? ` (${formatCurrency(activeRow.decision.money_order_event.cumulative_amount_24h ?? 0)})`
                              : ''}
                          </div>
                        )}
                      </div>
                    )}

                    <p className="text-neutral-300 leading-relaxed">
                      {activeRow.decision.money_order_fraud_alert.recommended_action}
                    </p>
                  </div>
                )}

                {/* Assigned Reason & Escalation Codes */}
                {activeRow.decision.reason_code && (
                  <div className="mt-4 pt-3.5 border-t border-neutral-800/80 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-neutral-500">Decision Reason Code</span>
                          {manualOverrides[activeRow.request.request_id] && (
                            <button
                              type="button"
                              onClick={() =>
                                handleBulkRevert([activeRow.request.request_id])
                              }
                              className="text-[11px] font-medium text-neutral-300 hover:text-white underline underline-offset-2 cursor-pointer"
                            >
                              Revert manual override
                            </button>
                          )}
                          {manualOverrides[activeRow.request.request_id] &&
                            overrideMeta?.[activeRow.request.request_id] && (
                              <span className="text-[11px] text-neutral-500">
                                Overridden to {manualOverrides[activeRow.request.request_id]} by{' '}
                                {overrideMeta[activeRow.request.request_id].by} on{' '}
                                {new Date(overrideMeta[activeRow.request.request_id].at).toLocaleString()}
                              </span>
                            )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-white">
                            {activeRow.decision.reason_code.code}
                          </span>
                          <span className="text-neutral-600" aria-hidden="true">·</span>
                          <span className="font-medium text-neutral-200">
                            {activeRow.decision.reason_code.label}
                          </span>
                        </div>
                        <p className="mt-0.5 text-neutral-400">
                          {activeRow.decision.reason_code.description}
                        </p>
                      </div>
                    </div>

                    {activeRow.decision.escalation_code && (
                      <div className="pt-2 border-t border-neutral-800/60">
                        <span className="text-neutral-500">Escalation Reason Code</span>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-amber-400">
                            {activeRow.decision.escalation_code.code}
                          </span>
                          <span className="text-neutral-600" aria-hidden="true">·</span>
                          <span className="font-medium text-neutral-200">
                            {activeRow.decision.escalation_code.label}
                          </span>
                        </div>
                        <p className="mt-0.5 text-neutral-400">
                          {activeRow.decision.escalation_code.description}
                        </p>
                      </div>
                    )}

                    {activeRow.decision.automated_abuse_enforcement?.triggered && (
                      <div className="pt-2 border-t border-neutral-800/60">
                        <span className="text-emerald-400 font-medium">
                          Automated Return Abuse Enforcement · No Manual Review
                        </span>
                        <p className="mt-0.5 text-neutral-400">
                          {activeRow.decision.automated_abuse_enforcement.summary}
                        </p>
                      </div>
                    )}

                    {activeRow.decision.automated_mitigations &&
                      activeRow.decision.automated_mitigations.length > 0 && (
                        <div className="pt-2 border-t border-neutral-800/60 space-y-1.5">
                          <span className="text-amber-400 font-medium">
                            Automated Mitigation Actions ({activeRow.decision.automated_mitigations.length}) · Zero Human Intervention
                          </span>
                          <ul className="space-y-1.5">
                            {activeRow.decision.automated_mitigations.map((mit) => (
                              <li key={mit.rule_id} className="text-xs">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-white">
                                    {mit.action_label}
                                  </span>
                                  <span className="text-neutral-600" aria-hidden="true">·</span>
                                  <span className="text-neutral-400">{mit.rule_name}</span>
                                  {mit.bypassed_manual_review && (
                                    <>
                                      <span className="text-neutral-600" aria-hidden="true">·</span>
                                      <span className="text-emerald-400">Bypassed review</span>
                                    </>
                                  )}
                                </div>
                                <p className="mt-0.5 text-neutral-400">{mit.execution_detail}</p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                    {activeRow.decision.abuse_alert_routes &&
                      activeRow.decision.abuse_alert_routes.length > 0 && (
                        <div className="pt-2 border-t border-neutral-800/60 space-y-1.5">
                          <span className="text-neutral-200 font-medium">
                            Abuse Alerts Routed ({activeRow.decision.abuse_alert_routes.length} Team
                            {activeRow.decision.abuse_alert_routes.length === 1 ? '' : 's'})
                          </span>
                          <ul className="space-y-2">
                            {activeRow.decision.abuse_alert_routes.map((route) => (
                              <li key={route.team} className="text-xs">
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
                                  <span className="text-neutral-600" aria-hidden="true">·</span>
                                  <span className="font-mono text-[11px] uppercase text-neutral-400">
                                    {route.severity}
                                  </span>
                                </div>
                                <div className="mt-0.5 font-mono text-[11px] text-neutral-500">
                                  {route.recipients.join(' · ')}
                                </div>
                                <p className="mt-0.5 text-neutral-400">{route.playbook_guidance}</p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                  </div>
                )}

                {/* Domain Breakdown & Refund Release Gate */}
                <div className="mt-4 pt-3.5 border-t border-neutral-800/80 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-neutral-500">Domain Points</span>
                    <div className="mt-0.5 font-mono text-neutral-200 tabular-nums">
                      Core {activeRow.decision.domain_scores.core} · Abuse{' '}
                      <span className={activeRow.decision.domain_scores.return_abuse > 0 ? 'text-amber-400 font-semibold' : ''}>
                        {activeRow.decision.domain_scores.return_abuse}
                      </span>{' '}
                      · Refund{' '}
                      <span className={activeRow.decision.domain_scores.refund_fraud > 0 ? 'text-red-400 font-semibold' : ''}>
                        {activeRow.decision.domain_scores.refund_fraud}
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-neutral-500">Refund Gate</span>
                    <div
                      className={`mt-0.5 font-semibold ${
                        activeRow.decision.recommended_refund_gate === 'block_and_escalate'
                          ? 'text-red-400'
                          : activeRow.decision.recommended_refund_gate === 'hold_until_warehouse_qc'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                      }`}
                    >
                      {formatRefundGateLabel(activeRow.decision.recommended_refund_gate)}
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSimulateRequest(activeRow.request)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <SlidersHorizontal size={13} aria-hidden="true" />
                    <span>Open in Simulator</span>
                  </button>

                  {permissions.canAddNote && (
                    <button
                      type="button"
                      onClick={() => openNoteComposer(activeRow.request.request_id, 'general', false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <MessageSquarePlus size={13} aria-hidden="true" />
                      <span>Add Note</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setResponseDraftOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                    title="Generate a customer-safe templated response for this return fraud category"
                  >
                    <Mail size={13} aria-hidden="true" />
                    <span>Draft Response</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCopyCli(activeRow.decision)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedId === activeRow.decision.request_id ? (
                      <>
                        <Check size={13} className="text-emerald-400" aria-hidden="true" />
                        <span>Copied CLI Line</span>
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" />
                        <span>Copy CLI Line</span>
                      </>
                    )}
                  </button>

                  {permissions.canRemove && (
                    <button
                      type="button"
                      onClick={() => onRemoveRequest(activeRow.request.request_id)}
                      className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-neutral-400 hover:text-red-400 transition-colors whitespace-nowrap cursor-pointer"
                      title="Remove request from queue"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Evidence Studio images attached to this return */}
              <EvidenceImagesStrip requestId={activeRow.request.request_id} authToken={authToken} />

              {/* Analyst Notes & Decision Override Reasoning */}
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MessageSquare size={14} className="text-neutral-400" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-white">
                      Analyst Notes &amp; Override Reasoning ({activeNotes.length})
                    </h3>
                    {noteSavedFlash === activeRow.request.request_id && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                        <Check size={11} aria-hidden="true" />
                        Saved
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {permissions.canOverrideDecisions && permissions.canAddNote && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            openNoteComposer(
                              activeRow.request.request_id,
                              'override_approve',
                              true
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-md hover:bg-emerald-500/20 transition-colors whitespace-nowrap cursor-pointer"
                          title="Override decision to Approve and document your reasoning"
                        >
                          <CheckCircle2 size={11} aria-hidden="true" />
                          <span>Override Approve</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openNoteComposer(
                              activeRow.request.request_id,
                              'override_deny',
                              true
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-300 bg-red-500/10 border border-red-500/30 rounded-md hover:bg-red-500/20 transition-colors whitespace-nowrap cursor-pointer"
                          title="Override decision to Deny and document your reasoning"
                        >
                          <Ban size={11} aria-hidden="true" />
                          <span>Override Deny</span>
                        </button>
                      </>
                    )}

                    {permissions.canAddNote && (
                      <button
                        type="button"
                        onClick={() =>
                          openNoteComposer(activeRow.request.request_id, 'general', false)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <MessageSquarePlus size={11} aria-hidden="true" />
                        <span>Add Note</span>
                      </button>
                    )}
                  </div>
                </div>

                {!permissions.canAddNote && (
                  <p className="text-[11px] text-neutral-500">
                    Read-only account — viewing shared analyst notes. Adding notes requires an operational role.
                  </p>
                )}

                {activeNotes.length === 0 ? (
                  <p className="text-xs text-neutral-500">
                    No analyst notes recorded for {activeRow.request.request_id} yet.
                    {permissions.canAddNote
                      ? ' Click Add Note to document investigation findings or override reasoning.'
                      : ''}
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {activeNotes.map((note) => {
                      const catBadge =
                        note.category === 'override_approve'
                          ? {
                              label: 'Override · Approve',
                              cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
                            }
                          : note.category === 'override_deny'
                            ? {
                                label: 'Override · Deny',
                                cls: 'bg-red-500/15 text-red-300 border-red-500/35',
                              }
                            : note.category === 'escalation'
                              ? {
                                  label: 'Escalation',
                                  cls: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
                                }
                              : {
                                  label: 'Review Note',
                                  cls: 'bg-neutral-900 text-neutral-300 border-neutral-700',
                                };
                      const roleLabel =
                        note.authorRole === 'fraud_analyst'
                          ? 'Analyst'
                          : note.authorRole === 'store_manager'
                            ? 'Store Mgr'
                            : note.authorRole === 'support_agent'
                              ? 'Support'
                              : 'Operator';
                      return (
                        <li
                          key={note.noteId}
                          className="p-3 bg-black border border-neutral-800/90 rounded-md space-y-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-white">
                                {note.authorName}
                              </span>
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-xs bg-neutral-900 border border-neutral-800 text-neutral-400">
                                {roleLabel}
                              </span>
                              <span
                                className={`text-[10px] font-medium px-1.5 py-0.5 rounded-xs border ${catBadge.cls}`}
                              >
                                {catBadge.label}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                              {formatShortDate(note.createdAt)} · {formatClockTime(note.createdAt)}
                            </span>
                          </div>
                          {editingNoteId === note.noteId ? (
                            <div className="space-y-1.5">
                              <textarea
                                value={editingNoteText}
                                onChange={(e) => setEditingNoteText(e.target.value)}
                                rows={3}
                                maxLength={600}
                                aria-label="Edit note"
                                className="w-full p-2 text-xs bg-neutral-950 border border-neutral-700 rounded-md text-neutral-100 focus:outline-none focus:border-neutral-500"
                              />
                              <div className="flex gap-2">
                                <button type="button" onClick={() => void handleSaveNoteEdit(note)} className="px-2 py-1 text-[11px] font-semibold text-black bg-white rounded-md cursor-pointer">Save</button>
                                <button type="button" onClick={() => setEditingNoteId(null)} className="px-2 py-1 text-[11px] text-neutral-300 border border-neutral-700 rounded-md cursor-pointer">Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <p className="text-neutral-200 leading-relaxed whitespace-pre-wrap break-words">
                              {note.content}
                              {note.editedAt && <span className="ml-1 text-[10px] text-neutral-500">(edited)</span>}
                            </p>
                          )}
                          {currentUserUid && note.authorUid === currentUserUid && editingNoteId !== note.noteId && (
                            <div className="flex gap-3 text-[11px]">
                              <button type="button" onClick={() => { setEditingNoteId(note.noteId); setEditingNoteText(note.content); }} className="text-neutral-400 hover:text-white underline cursor-pointer">Edit</button>
                              <button type="button" onClick={() => void handleDeleteNote(note)} className="text-red-400 hover:text-red-300 underline cursor-pointer">Delete</button>
                            </div>
                          )}
                          {noteActionError && editingNoteId === note.noteId && (
                            <p className="text-[11px] text-red-300">{noteActionError}</p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Machine Learning Features (12-Feature Risk Vector) */}
              {activeRow.decision.ml_features && activeRow.decision.ml_assessment && (
                <div className="p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-white">
                        Rule-based risk estimate (12 factors)
                      </h3>
                      <p className="text-[11px] font-mono text-neutral-500">
                        {activeRow.decision.ml_assessment.model_version} · estimate 
                        {(activeRow.decision.ml_assessment.fraud_probability * 100).toFixed(1)}%
                      </p>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <span
                        className={`text-sm font-semibold ${
                          activeRow.decision.ml_assessment.risk_band === 'critical' ||
                          activeRow.decision.ml_assessment.risk_band === 'high'
                            ? 'text-red-400'
                            : activeRow.decision.ml_assessment.risk_band === 'elevated'
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                        }`}
                      >
                        {activeRow.decision.ml_assessment.ml_risk_score.toFixed(1)}
                      </span>
                      <span className="text-[11px] text-neutral-500"> / 100 ML</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 p-3 bg-black border border-neutral-800 rounded-md font-mono text-[11px] tabular-nums">
                    <div>
                      <span className="text-neutral-500">load_amount: </span>
                      <span className="text-neutral-100">
                        {formatCurrency(activeRow.decision.ml_features.load_amount)}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">tender_amount: </span>
                      <span className="text-neutral-100">
                        {formatCurrency(activeRow.decision.ml_features.tender_amount)}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">payment_gap: </span>
                      <span
                        className={
                          activeRow.decision.ml_features.payment_gap > 0
                            ? 'text-red-400 font-semibold'
                            : 'text-emerald-400'
                        }
                      >
                        {formatCurrency(activeRow.decision.ml_features.payment_gap)}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">activation_flag: </span>
                      <span
                        className={
                          activeRow.decision.ml_features.activation_flag
                            ? 'text-amber-400'
                            : 'text-neutral-400'
                        }
                      >
                        {String(activeRow.decision.ml_features.activation_flag)}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">employee_override_flag: </span>
                      <span
                        className={
                          activeRow.decision.ml_features.employee_override_flag
                            ? 'text-red-400 font-semibold'
                            : 'text-neutral-400'
                        }
                      >
                        {String(activeRow.decision.ml_features.employee_override_flag)}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">manager_override_flag: </span>
                      <span
                        className={
                          activeRow.decision.ml_features.manager_override_flag
                            ? 'text-red-400 font-semibold'
                            : 'text-neutral-400'
                        }
                      >
                        {String(activeRow.decision.ml_features.manager_override_flag)}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">register_id: </span>
                      <span className="text-neutral-100">
                        {activeRow.decision.ml_features.register_id}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">store_id: </span>
                      <span className="text-neutral-100">
                        {activeRow.decision.ml_features.store_id}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">redemption_delay: </span>
                      <span className="text-neutral-100">
                        {activeRow.decision.ml_features.redemption_delay} min
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">customer_id: </span>
                      <span className="text-neutral-100">
                        {activeRow.decision.ml_features.customer_id}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">employee_risk_score: </span>
                      <span
                        className={
                          activeRow.decision.ml_features.employee_risk_score >= 60
                            ? 'text-red-400 font-semibold'
                            : 'text-neutral-100'
                        }
                      >
                        {activeRow.decision.ml_features.employee_risk_score}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">store_risk_score: </span>
                      <span
                        className={
                          activeRow.decision.ml_features.store_risk_score >= 60
                            ? 'text-red-400 font-semibold'
                            : 'text-neutral-100'
                        }
                      >
                        {activeRow.decision.ml_features.store_risk_score}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Triggered Signals Breakdown */}
              <div className="p-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white">
                    Triggered Fraud Signals ({activeRow.decision.signals.length})
                  </h3>
                  <span className="text-xs text-neutral-400 font-mono tabular-nums">
                    Raw sum: {activeRow.decision.raw_score} pts
                  </span>
                </div>

                {activeRow.decision.signals.length === 0 ? (
                  <p className="mt-3 text-xs text-neutral-400">
                    No fraud signals triggered. All 33 scoring rules evaluated at 0 points.
                  </p>
                ) : (
                  <ul className="mt-3 divide-y divide-neutral-800/70">
                    {activeRow.decision.signals.map((sig) => (
                      <li
                        key={sig.name}
                        className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-mono font-medium text-white">
                              {sig.name}
                            </span>
                            <span className="text-neutral-600" aria-hidden="true">·</span>
                            <span
                              className={
                                (sig.domain as SignalDomain) === 'refund_fraud'
                                  ? 'text-red-400'
                                  : (sig.domain as SignalDomain) === 'return_abuse'
                                    ? 'text-amber-400'
                                    : 'text-neutral-500'
                              }
                            >
                              {formatDomainLabel(sig.domain)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-neutral-400">{sig.detail}</p>
                        </div>
                        <span className="font-mono text-xs font-semibold text-white tabular-nums whitespace-nowrap shrink-0">
                          +{sig.points} pts
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Intake Requirements (if any) */}
              {activeRow.decision.intake_notes.length > 0 && (
                <div className="px-5 py-4 bg-amber-950/35">
                  <h3 className="text-xs font-semibold text-amber-300">
                    Warehouse Intake Verification
                  </h3>
                  <ul className="mt-1.5 space-y-1 text-xs text-amber-200/90 list-disc pl-4">
                    {activeRow.decision.intake_notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Customer & Return Metadata */}
              <div className="p-5 space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-white">Customer Profile</h3>
                  <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                    <div>
                      <dt className="text-neutral-400">Account Age</dt>
                      <dd className="mt-0.5 font-mono text-neutral-100 tabular-nums">
                        {accountAgeDays(
                          activeRow.request.customer.account_created,
                          activeRow.request.return_date
                        )}{' '}
                        days ({formatShortDate(activeRow.request.customer.account_created)})
                      </dd>
                    </div>
                    <div>
                      <dt className="text-neutral-400">Return Rate</dt>
                      <dd className="mt-0.5 font-mono text-neutral-100 tabular-nums">
                        {activeRow.request.customer.lifetime_orders > 0
                          ? `${Math.round(
                              (activeRow.request.customer.lifetime_returns /
                                activeRow.request.customer.lifetime_orders) *
                                100
                            )}%`
                          : '0%'}{' '}
                        ({activeRow.request.customer.lifetime_returns}/
                        {activeRow.request.customer.lifetime_orders} orders)
                      </dd>
                    </div>
                    <div>
                      <dt className="text-neutral-400">Prior Fraud Flags</dt>
                      <dd className="mt-0.5 font-mono text-neutral-100 tabular-nums">
                        {activeRow.request.customer.prior_fraud_flags}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-neutral-400">7-Day History Attached</dt>
                      <dd className="mt-0.5 font-mono text-neutral-100 tabular-nums">
                        {activeRow.request.history?.length ?? 0} prior return
                        {(activeRow.request.history?.length ?? 0) === 1 ? '' : 's'}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="pt-4 border-t border-neutral-800/80">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-white">
                      Returned Items ({activeRow.request.items.length})
                    </h3>
                    <span className="text-xs text-neutral-400">
                      {activeRow.request.opened ? 'Opened' : 'Unopened'} ·{' '}
                      {activeRow.request.original_packaging
                        ? 'Original packaging'
                        : 'Missing packaging'}
                    </span>
                  </div>

                  <div className="mt-2.5 divide-y divide-neutral-800/70">
                    {activeRow.request.items.map((item, idx) => (
                      <div
                        key={`${item.sku}-${idx}`}
                        className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-neutral-100">{item.name}</span>
                          <span className="text-neutral-600"> · </span>
                          <span className="font-mono text-neutral-400">{item.sku}</span>
                          <span className="text-neutral-600"> · </span>
                          <span className="text-neutral-400 capitalize">{item.category}</span>
                        </div>
                        <span className="font-mono font-medium text-white tabular-nums whitespace-nowrap">
                          {formatCurrency(item.unit_price * (item.quantity ?? 1))}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* CLI Line Output */}
                <div className="pt-4 border-t border-neutral-800/80">
                  <p className="text-xs font-medium text-neutral-400">CLI Format Preview</p>
                  <pre className="mt-1.5 px-3 py-2 bg-black border border-neutral-800 text-neutral-100 rounded-md font-mono text-xs overflow-x-auto tabular-nums">
                    {formatCliLine(activeRow.decision)}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Hover / Focus Risk Score Signal Breakdown Tooltip */}
      {tooltipState && tooltipRow && (
        <div
          role="tooltip"
          style={{
            top: tooltipState.top,
            left: tooltipState.left,
            transform: tooltipState.placement === 'above' ? 'translateY(-100%)' : undefined,
          }}
          className="fixed z-50 w-72 pointer-events-none bg-neutral-950 border border-neutral-700 rounded-md shadow-2xl px-3.5 py-3 text-xs"
        >
          <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-neutral-800">
            <span className="font-mono font-semibold text-white">
              {tooltipRow.request.request_id}
            </span>
            <span className="font-mono font-semibold text-white tabular-nums">
              {tooltipRow.decision.risk_score.toFixed(1)}
              <span className="font-normal text-neutral-500"> / 100</span>
            </span>
          </div>

          {tooltipRow.decision.signals.length === 0 ? (
            <p className="py-2 text-neutral-400">
              No signals triggered (0.0 pts).
            </p>
          ) : (
            <ul className="py-2 space-y-1.5">
              {[...tooltipRow.decision.signals]
                .sort((a, b) => b.points - a.points)
                .map((sig) => {
                  const meta = SIGNAL_METADATA[sig.name];
                  const domainDotColor =
                    (sig.domain as SignalDomain) === 'refund_fraud'
                      ? 'text-red-400'
                      : (sig.domain as SignalDomain) === 'return_abuse'
                        ? 'text-amber-400'
                        : 'text-neutral-300';
                  return (
                    <li
                      key={sig.name}
                      className="flex items-start justify-between gap-2.5 leading-snug"
                    >
                      <span className={`truncate ${domainDotColor}`}>
                        {meta ? meta.label : sig.name}
                      </span>
                      <span className="font-mono font-semibold text-white tabular-nums whitespace-nowrap shrink-0">
                        +{sig.points} pts
                      </span>
                    </li>
                  );
                })}
            </ul>
          )}

          <div className="pt-2 border-t border-neutral-800 flex items-center justify-between gap-2 text-[11px] text-neutral-400 font-mono tabular-nums">
            <span>
              Raw {tooltipRow.decision.raw_score} pts
              {tooltipRow.decision.raw_score > 100 ? ' (cap 100)' : ''}
            </span>
            <span className="font-sans text-neutral-500">Click to expand</span>
          </div>
        </div>
      )}

      {/* Floating Bulk Action Toolbar (appears when >= 1 row selected and role permits mutations or export) */}
      {selectedExportRows.length > 0 &&
        (permissions.canOverrideDecisions || permissions.canFlag || permissions.canExportCsv) && (
        <div
          role="region"
          aria-label="Bulk return decision actions"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 lg:left-[calc(50%+120px)] z-40 max-w-[calc(100vw-1.5rem)] bg-neutral-950 border border-neutral-700 rounded-lg shadow-2xl px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center gap-3"
        >
          <div className="flex items-center gap-2 text-xs whitespace-nowrap">
            <span className="font-mono font-semibold text-white tabular-nums">
              {selectedExportRows.length} selected
            </span>
            <span className="text-neutral-600" aria-hidden="true">·</span>
            <span className="font-mono text-neutral-400 tabular-nums">
              {formatCurrency(selectedTotalValue)}
            </span>
          </div>

          <div className="hidden sm:block h-5 w-px bg-neutral-800 shrink-0" aria-hidden="true" />

          <div className="flex items-center gap-2">
            {permissions.canOverrideDecisions && (
              <>
                <button
                  type="button"
                  onClick={() => handleBulkAction('approve')}
                  title="Approve all selected returns (Shortcut: A)"
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <CheckCircle2 size={13} className="text-emerald-700" aria-hidden="true" />
                  <span>Approve All Selected</span>
                  <kbd className="hidden sm:inline-block ml-0.5 px-1 font-mono text-[10px] font-medium text-neutral-600 border border-neutral-300 rounded-xs">
                    A
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() => handleBulkAction('deny')}
                  title="Deny all selected returns (Shortcut: D)"
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-semibold text-red-200 bg-red-500/15 border border-red-500/40 rounded-md hover:bg-red-500/25 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Ban size={13} className="text-red-400" aria-hidden="true" />
                  <span>Deny All Selected</span>
                  <kbd className="hidden sm:inline-block ml-0.5 px-1 font-mono text-[10px] font-medium text-red-300 border border-red-500/40 rounded-xs">
                    D
                  </kbd>
                </button>
              </>
            )}

            {permissions.canFlag && (
              <button
                type="button"
                onClick={() => handleBulkFlagAction(true)}
                title="Flag all selected returns as suspicious (Shortcut: F)"
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-amber-300 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 hover:text-amber-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Flag size={12} aria-hidden="true" />
                <span>Flag Selected</span>
                <kbd className="hidden sm:inline-block ml-0.5 px-1 font-mono text-[10px] text-neutral-400 border border-neutral-700 rounded-xs">
                  F
                </kbd>
              </button>
            )}

            {permissions.canExportCsv && (
              <button
                type="button"
                onClick={handleExportSelectedCsv}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title={`Export ${selectedExportRows.length} selected return requests to CSV`}
              >
                <Download size={12} aria-hidden="true" />
                <span>Export Selected</span>
              </button>
            )}

            {permissions.canOverrideDecisions && selectedOverrideIds.length > 0 && (
              <button
                type="button"
                onClick={() => handleBulkRevert(selectedOverrideIds)}
                className="inline-flex items-center gap-1 h-8 px-2.5 text-xs font-medium text-neutral-300 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                title="Revert manual overrides on selected rows back to engine decisions"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>Revert ({selectedOverrideIds.length})</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setCheckedIds(new Set())}
            aria-label="Clear selected rows"
            title="Clear selection"
            className="ml-auto sm:ml-0 p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-md transition-colors shrink-0 cursor-pointer"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      <SignalLearnMoreDrawer
        context={learnMoreContext}
        onClose={() => setLearnMoreContext(null)}
        onSelectRelated={(key, detail, points) => {
          setLearnMoreContext((prev) => {
            if (!prev) return null;
            return {
              ...prev,
              guide: getSignalLearnMoreGuide(key, detail),
              observedDetail: detail,
              observedPoints: points,
            };
          });
        }}
      />
      {permissions.canAddNote && activeRow && (
        <AddNoteDialog
          open={noteComposerOpen}
          request={activeRow.request}
          decision={activeRow.decision}
          noteDraft={noteDraft}
          onChangeDraft={setNoteDraft}
          noteCategory={noteCategory}
          onChangeCategory={setNoteCategory}
          applyOverrideWithNote={applyOverrideWithNote}
          onChangeApplyOverride={setApplyOverrideWithNote}
          canOverrideDecisions={permissions.canOverrideDecisions}
          savingNote={savingNote}
          noteError={noteError}
          onClearError={() => setNoteError(null)}
          authToken={authToken}
          onSubmit={() => {
            void handleSubmitNote();
          }}
          onClose={() => {
            setNoteComposerOpen(false);
            setNoteError(null);
          }}
        />
      )}
      {activeRow && (
        <ResponseDraftDialog
          open={responseDraftOpen}
          request={activeRow.request}
          decision={activeRow.decision}
          canAddNote={Boolean(permissions.canAddNote)}
          authToken={authToken}
          onLogDraftInNotes={(summaryText) => {
            setResponseDraftOpen(false);
            if (!permissions.canAddNote) return;
            setNoteCategory('general');
            setApplyOverrideWithNote(false);
            setNoteError(null);
            setNoteDraft(summaryText);
            setNoteComposerOpen(true);
          }}
          onClose={() => setResponseDraftOpen(false)}
        />
      )}
    </div>
  );
}
