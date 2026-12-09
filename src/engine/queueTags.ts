import type { Decision, ReturnRequest, Signal, SignalName } from './models.ts';

export type ReturnAbuseTag = 'Wardrobing' | 'Serial Swapping' | 'Quantity Abuse';

export interface ReturnAbuseTagMeta {
  tag: ReturnAbuseTag;
  description: string;
  textClass: string;
  chipClass: string;
}

export interface AbuseTagContributingSignal {
  key: string;
  chipLabel: string;
  points: number | null;
  detail: string;
  kind: 'signal' | 'telemetry' | 'reason_code';
}

export interface AbuseTagSignalBreakdown {
  tag: ReturnAbuseTag;
  totalPoints: number;
  reasonCodes: string[];
  contributors: AbuseTagContributingSignal[];
}

export const RETURN_ABUSE_TAG_METADATA: Record<ReturnAbuseTag, ReturnAbuseTagMeta> = {
  Wardrobing: {
    tag: 'Wardrobing',
    description:
      'Flagged for suspected wear-and-return / wardrobing abuse (tags removed, wear detected, or wardrobing reason code).',
    textClass: 'text-amber-300',
    chipClass: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
  },
  'Serial Swapping': {
    tag: 'Serial Swapping',
    description:
      'Flagged for item swap, counterfeit substitution, serial/IMEI mismatch, or empty-box/FTID parcel swap risk.',
    textClass: 'text-red-300',
    chipClass: 'border-red-500/30 bg-red-500/10 text-red-200',
  },
  'Quantity Abuse': {
    tag: 'Quantity Abuse',
    description:
      'Flagged for bracketing, high-volume return velocity, serial returner frequency, promo-bundle abuse, or multi-unit structuring.',
    textClass: 'text-sky-300',
    chipClass: 'border-sky-500/30 bg-sky-500/10 text-sky-200',
  },
};

const SERIAL_SWAP_REASON_CODES = new Set(['DEN-209', 'DEN-203', 'ESC-302']);
const QUANTITY_ABUSE_REASON_CODES = new Set(['REV-105']);
const WARDROBING_FALLBACK_REASON_CODES = new Set(['REV-103', 'DEN-206']);

/**
 * Extracts all unique flagged reason codes (REV-*, DEN-*, ESC-*) from a Decision.
 * Approve codes (APR-*) are excluded.
 */
export function getFlaggedReasonCodes(
  decision: Pick<Decision, 'reason_code' | 'reason_codes' | 'escalation_code'>
): string[] {
  const codes = new Set<string>();
  const addIfFlagged = (code?: string) => {
    if (!code) return;
    const upper = code.trim().toUpperCase();
    if (
      upper.startsWith('REV-') ||
      upper.startsWith('DEN-') ||
      upper.startsWith('ESC-')
    ) {
      codes.add(upper);
    }
  };

  addIfFlagged(decision.reason_code?.code);
  if (Array.isArray(decision.reason_codes)) {
    for (const rc of decision.reason_codes) {
      addIfFlagged(rc?.code);
    }
  }
  addIfFlagged(decision.escalation_code?.code);

  return Array.from(codes);
}

/**
 * Automatically classifies a return request in the Review Queue into one or more
 * abuse tags ('Wardrobing', 'Serial Swapping', 'Quantity Abuse') based on its
 * flagged reason codes and supporting triggered signals / request telemetry.
 *
 * Unflagged / clean approved requests (APR-* only) always return an empty array.
 */
export function autoTagReturnRequest(
  decision: Decision,
  request?: ReturnRequest
): ReturnAbuseTag[] {
  const flaggedCodes = getFlaggedReasonCodes(decision);
  if (flaggedCodes.length === 0 && !decision.flagged) {
    return [];
  }

  const codeSet = new Set(flaggedCodes);
  const signalSet = new Set<SignalName>(
    Array.isArray(decision.signals) ? decision.signals.map((s) => s.name) : []
  );

  const totalItemQuantity = request?.items
    ? request.items.reduce(
        (sum, item) => sum + (typeof item.quantity === 'number' && item.quantity > 0 ? item.quantity : 1),
        0
      )
    : 0;

  const tags: ReturnAbuseTag[] = [];

  // 1. Wardrobing
  const hasWardrobingSignal =
    signalSet.has('wardrobing_pattern') ||
    request?.reason === 'wardrobing' ||
    request?.tags_removed === true ||
    request?.wear_detected === true;

  // 2. Serial Swapping
  const hasDirectSwapCode = Array.from(codeSet).some((code) =>
    SERIAL_SWAP_REASON_CODES.has(code)
  );
  const hasSwapSignal =
    signalSet.has('item_swap_detected') ||
    signalSet.has('serial_swap_risk') ||
    signalSet.has('empty_box_return') ||
    signalSet.has('ftid_carrier_anomaly') ||
    request?.reason === 'counterfeit_swap' ||
    request?.reason === 'empty_box' ||
    request?.serial_mismatch === true ||
    request?.counterfeit_or_wrong_item === true ||
    request?.empty_box_confirmed === true;

  // 3. Quantity Abuse
  const hasDirectQuantityCode = Array.from(codeSet).some((code) =>
    QUANTITY_ABUSE_REASON_CODES.has(code)
  );
  const hasQuantitySignal =
    signalSet.has('bracketing_abuse') ||
    signalSet.has('serial_returner_abuse') ||
    signalSet.has('frequent_returner') ||
    signalSet.has('return_velocity') ||
    signalSet.has('promo_bundle_exploit') ||
    (request?.bracketing_variant_count ?? 0) >= 3 ||
    totalItemQuantity >= 3;

  // Fallback for reason-code-only evaluations without request/signal telemetry
  const hasWardrobingFallbackCode =
    !hasSwapSignal &&
    !hasQuantitySignal &&
    signalSet.size === 0 &&
    Array.from(codeSet).some((code) => WARDROBING_FALLBACK_REASON_CODES.has(code));

  if (hasWardrobingSignal || hasWardrobingFallbackCode) {
    tags.push('Wardrobing');
  }
  if (hasDirectSwapCode || hasSwapSignal) {
    tags.push('Serial Swapping');
  }
  if (hasDirectQuantityCode || hasQuantitySignal) {
    tags.push('Quantity Abuse');
  }

  return tags;
}

const WARDROBING_SIGNAL_CHIPS: Partial<Record<SignalName, string>> = {
  wardrobing_pattern: 'wardrobing-pattern',
  condition: 'opened-missing-packaging',
  abuse_category: 'high-abuse-category',
  policy_window_gaming: 'policy-window-gaming',
  return_velocity: 'high-velocity-return',
  new_account: 'new-account-risk',
  fraud_history: 'prior-fraud-flags',
};

const SERIAL_SWAPPING_SIGNAL_CHIPS: Partial<Record<SignalName, string>> = {
  item_swap_detected: 'item-swap-detected',
  serial_swap_risk: 'serial-swap-risk',
  empty_box_return: 'empty-box-return',
  ftid_carrier_anomaly: 'carrier-weight-anomaly',
  cross_account_ring: 'device-mismatch',
  return_velocity: 'high-velocity-return',
  high_value: 'high-value-target',
  condition: 'opened-missing-packaging',
  fraud_history: 'prior-fraud-flags',
};

const QUANTITY_ABUSE_SIGNAL_CHIPS: Partial<Record<SignalName, string>> = {
  bracketing_abuse: 'bracketing-abuse',
  serial_returner_abuse: 'serial-returner',
  frequent_returner: 'frequent-returner',
  return_velocity: 'high-velocity-return',
  promo_bundle_exploit: 'promo-bundle-exploit',
  cross_account_ring: 'device-mismatch',
};

function addUniqueContributor(
  map: Map<string, AbuseTagContributingSignal>,
  entry: AbuseTagContributingSignal
) {
  const existing = map.get(entry.key);
  if (!existing) {
    map.set(entry.key, entry);
    return;
  }
  // Prefer a scored signal over a telemetry/reason-code entry with the same chip slug
  if (existing.points === null && entry.points !== null) {
    map.set(entry.key, entry);
  }
}

/**
 * Returns a detailed per-tag breakdown of the specific risk signals, telemetry
 * indicators, and flagged reason codes that contributed to each auto-detected
 * abuse tag ('Wardrobing', 'Serial Swapping', 'Quantity Abuse').
 */
export function getAbuseTagSignalBreakdown(
  decision: Decision,
  request?: ReturnRequest
): AbuseTagSignalBreakdown[] {
  const tags = autoTagReturnRequest(decision, request);
  if (tags.length === 0) return [];

  const flaggedCodes = getFlaggedReasonCodes(decision);
  const signals: Signal[] = Array.isArray(decision.signals) ? decision.signals : [];
  const totalItemQuantity = request?.items
    ? request.items.reduce(
        (sum, item) => sum + (typeof item.quantity === 'number' && item.quantity > 0 ? item.quantity : 1),
        0
      )
    : 0;

  return tags.map((tag) => {
    const contributorsMap = new Map<string, AbuseTagContributingSignal>();

    if (tag === 'Wardrobing') {
      for (const sig of signals) {
        const mappedLabel = WARDROBING_SIGNAL_CHIPS[sig.name];
        if (mappedLabel) {
          addUniqueContributor(contributorsMap, {
            key: mappedLabel,
            chipLabel: mappedLabel,
            points: sig.points,
            detail: sig.detail,
            kind: 'signal',
          });
        } else if (
          sig.name === 'suspicious_reason' &&
          (request?.reason === 'wardrobing' || sig.detail.toLowerCase().includes('wardrob'))
        ) {
          addUniqueContributor(contributorsMap, {
            key: 'wardrobing-reason',
            chipLabel: 'wardrobing-reason',
            points: sig.points,
            detail: sig.detail,
            kind: 'signal',
          });
        }
      }

      if (request?.tags_removed === true) {
        addUniqueContributor(contributorsMap, {
          key: 'tags-removed',
          chipLabel: 'tags-removed',
          points: null,
          detail: 'Garment or retail security tags removed prior to return.',
          kind: 'telemetry',
        });
      }
      if (request?.wear_detected === true) {
        addUniqueContributor(contributorsMap, {
          key: 'wear-detected',
          chipLabel: 'wear-detected',
          points: null,
          detail: 'Inspection detected visible signs of wear or use.',
          kind: 'telemetry',
        });
      }
      if (
        request?.reason === 'wardrobing' &&
        !contributorsMap.has('wardrobing-reason') &&
        !contributorsMap.has('wardrobing-pattern')
      ) {
        addUniqueContributor(contributorsMap, {
          key: 'wardrobing-reason',
          chipLabel: 'wardrobing-reason',
          points: null,
          detail: 'Return reason explicitly classified as wardrobing.',
          kind: 'telemetry',
        });
      }
    } else if (tag === 'Serial Swapping') {
      for (const sig of signals) {
        const mappedLabel = SERIAL_SWAPPING_SIGNAL_CHIPS[sig.name];
        if (mappedLabel) {
          addUniqueContributor(contributorsMap, {
            key: mappedLabel,
            chipLabel: mappedLabel,
            points: sig.points,
            detail: sig.detail,
            kind: 'signal',
          });
        } else if (
          sig.name === 'suspicious_reason' &&
          (request?.reason === 'counterfeit_swap' ||
            request?.reason === 'empty_box' ||
            request?.reason === 'wrong_item')
        ) {
          addUniqueContributor(contributorsMap, {
            key: 'swap-return-reason',
            chipLabel: 'swap-return-reason',
            points: sig.points,
            detail: sig.detail,
            kind: 'signal',
          });
        }
      }

      const rawReq = request as (ReturnRequest & {
        serial_number_expected?: string;
        serial_number_returned?: string;
      }) | undefined;
      const serialChanged =
        request?.serial_mismatch === true ||
        (Boolean(rawReq?.serial_number_expected) &&
          Boolean(rawReq?.serial_number_returned) &&
          rawReq?.serial_number_expected !== rawReq?.serial_number_returned);

      if (serialChanged) {
        addUniqueContributor(contributorsMap, {
          key: 'serial-mismatch',
          chipLabel: 'serial-mismatch',
          points: null,
          detail: 'Returned unit serial/IMEI does not match the fulfilled item.',
          kind: 'telemetry',
        });
      }
      if (request?.counterfeit_or_wrong_item === true) {
        addUniqueContributor(contributorsMap, {
          key: 'counterfeit-item',
          chipLabel: 'counterfeit-item',
          points: null,
          detail: 'Inspection flagged counterfeit or substituted merchandise.',
          kind: 'telemetry',
        });
      }
      if (request?.empty_box_confirmed === true) {
        addUniqueContributor(contributorsMap, {
          key: 'empty-box-confirmed',
          chipLabel: 'empty-box-confirmed',
          points: null,
          detail: 'Warehouse confirmed empty or weighted decoy return parcel.',
          kind: 'telemetry',
        });
      }
      if (
        (request?.customer?.linked_accounts_count ?? 0) >= 2 &&
        !contributorsMap.has('device-mismatch')
      ) {
        addUniqueContributor(contributorsMap, {
          key: 'device-mismatch',
          chipLabel: 'device-mismatch',
          points: null,
          detail: `Device/account cluster linked across ${request?.customer?.linked_accounts_count} customer accounts.`,
          kind: 'telemetry',
        });
      }
    } else if (tag === 'Quantity Abuse') {
      for (const sig of signals) {
        const mappedLabel = QUANTITY_ABUSE_SIGNAL_CHIPS[sig.name];
        if (mappedLabel) {
          addUniqueContributor(contributorsMap, {
            key: mappedLabel,
            chipLabel: mappedLabel,
            points: sig.points,
            detail: sig.detail,
            kind: 'signal',
          });
        }
      }

      if ((request?.bracketing_variant_count ?? 0) >= 3 && !contributorsMap.has('bracketing-abuse')) {
        addUniqueContributor(contributorsMap, {
          key: 'multi-variant-bracketing',
          chipLabel: 'multi-variant-bracketing',
          points: null,
          detail: `${request?.bracketing_variant_count} size/color variants returned from a single order.`,
          kind: 'telemetry',
        });
      }
      if (totalItemQuantity >= 3) {
        addUniqueContributor(contributorsMap, {
          key: 'multi-unit-quantity',
          chipLabel: 'multi-unit-quantity',
          points: null,
          detail: `${totalItemQuantity} total units included in this return request.`,
          kind: 'telemetry',
        });
      }
    }

    // Fallback to flagged reason codes if no granular signal/telemetry was present
    if (contributorsMap.size === 0) {
      for (const code of flaggedCodes) {
        addUniqueContributor(contributorsMap, {
          key: `reason-code-${code.toLowerCase()}`,
          chipLabel: `reason-code:${code}`,
          points: null,
          detail: `Flagged directly via policy reason code ${code}.`,
          kind: 'reason_code',
        });
      }
    }

    const contributors = Array.from(contributorsMap.values()).sort((a, b) => {
      const ptsA = a.points ?? -1;
      const ptsB = b.points ?? -1;
      if (ptsB !== ptsA) return ptsB - ptsA;
      return a.chipLabel.localeCompare(b.chipLabel);
    });

    const totalPoints = contributors.reduce(
      (sum, item) => sum + (item.points !== null ? item.points : 0),
      0
    );

    return {
      tag,
      totalPoints,
      reasonCodes: flaggedCodes,
      contributors,
    };
  });
}
