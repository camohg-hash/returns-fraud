import type { Decision, ReturnRequest, SignalName } from './models.ts';

export type FraudResponseCategoryId =
  | 'wardrobing'
  | 'serial_swap'
  | 'empty_box_ftid'
  | 'quantity_velocity'
  | 'receipt_refund_abuse'
  | 'gift_card_money_order'
  | 'policy_hold_review'
  | 'approved_courtesy';

export type ResponseTone = 'firm_policy' | 'empathetic' | 'verification_request';

export interface FraudResponseCategoryMeta {
  id: FraudResponseCategoryId;
  label: string;
  shortLabel: string;
  description: string;
  defaultTone: ResponseTone;
}

export interface GeneratedFraudResponse {
  categoryId: FraudResponseCategoryId;
  categoryLabel: string;
  tone: ResponseTone;
  toEmail: string;
  subject: string;
  body: string;
  nextSteps: string[];
}

export const RESPONSE_TONE_LABELS: Record<ResponseTone, string> = {
  firm_policy: 'Firm Policy',
  empathetic: 'Empathetic',
  verification_request: 'Verification Request',
};

export const FRAUD_RESPONSE_CATEGORIES: ReadonlyArray<FraudResponseCategoryMeta> = [
  {
    id: 'wardrobing',
    label: 'Wardrobing / Used Item',
    shortLabel: 'Wardrobing',
    description: 'Returned merchandise shows signs of wear, missing tags, or post-event use.',
    defaultTone: 'firm_policy',
  },
  {
    id: 'serial_swap',
    label: 'Serial / Counterfeit Swap',
    shortLabel: 'Serial Swap',
    description: 'Returned item serial/IMEI or authenticity does not match the original shipment.',
    defaultTone: 'firm_policy',
  },
  {
    id: 'empty_box_ftid',
    label: 'Empty Box / Carrier Discrepancy',
    shortLabel: 'Empty Box / FTID',
    description: 'Parcel arrived empty or carrier scan/weight diverged significantly from outbound weight.',
    defaultTone: 'verification_request',
  },
  {
    id: 'quantity_velocity',
    label: 'Quantity / Velocity Abuse',
    shortLabel: 'Quantity Abuse',
    description: 'Repeated high-volume returns, bracketing, or promo-bundle exploitation outside normal policy.',
    defaultTone: 'firm_policy',
  },
  {
    id: 'receipt_refund_abuse',
    label: 'Receipt / Payment Rail Dispute',
    shortLabel: 'Receipt / Rail',
    description: 'Unverified receipt, duplicate claim, alternate payout rail request, or active bank dispute.',
    defaultTone: 'firm_policy',
  },
  {
    id: 'gift_card_money_order',
    label: 'Gift Card / Money Order Hold',
    shortLabel: 'GC / Money Order',
    description: 'Non-refundable or unverified gift card, stored value, or money order instrument.',
    defaultTone: 'firm_policy',
  },
  {
    id: 'policy_hold_review',
    label: 'Manual Review / Evidence Request',
    shortLabel: 'Review Hold',
    description: 'Refund paused pending warehouse QC inspection or supporting customer documentation.',
    defaultTone: 'verification_request',
  },
  {
    id: 'approved_courtesy',
    label: 'Approved / Refund Issued',
    shortLabel: 'Approved',
    description: 'Return approved and refund released to the original payment method.',
    defaultTone: 'empathetic',
  },
];

function formatUsd(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `$${safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 10) || 'recent order';
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function summarizeItems(request: ReturnRequest): string {
  if (!request.items || request.items.length === 0) {
    return 'returned merchandise';
  }
  const parts = request.items.slice(0, 3).map((item) => {
    const qty = typeof item.quantity === 'number' && item.quantity > 1 ? ` (×${item.quantity})` : '';
    return `${item.name}${qty}`;
  });
  const extra = request.items.length > 3 ? ` and ${request.items.length - 3} additional item(s)` : '';
  return `${parts.join(', ')}${extra}`;
}

function resolveGreeting(email: string): string {
  const local = email.split('@')[0] ?? '';
  const cleaned = local
    .replace(/[._-]+/g, ' ')
    .replace(/\d+/g, '')
    .trim();
  const firstToken = cleaned.split(/\s+/)[0];
  if (firstToken && firstToken.length >= 2 && firstToken.length <= 20) {
    const capitalized = firstToken.charAt(0).toUpperCase() + firstToken.slice(1).toLowerCase();
    return `Hello ${capitalized},`;
  }
  return 'Hello,';
}

/**
 * Automatically selects the most relevant customer-facing fraud response
 * template category based on the evaluated return request and decision.
 */
export function detectRecommendedFraudResponseCategory(
  request: ReturnRequest,
  decision: Decision
): FraudResponseCategoryId {
  if (decision.action === 'approve' && !decision.flagged) {
    return 'approved_courtesy';
  }

  const signalSet = new Set<SignalName>(decision.signals.map((s) => s.name));
  const reason = request.reason;

  if (
    decision.money_order_fraud_alert ||
    decision.gift_card_fraud_alert ||
    reason === 'money_order_fraud' ||
    reason === 'gift_card_fraud' ||
    signalSet.has('money_order_fraud') ||
    signalSet.has('money_order_structuring') ||
    signalSet.has('gift_card_unfunded_drain') ||
    signalSet.has('gc_activated_then_voided') ||
    signalSet.has('gc_pos_offline_load') ||
    signalSet.has('gc_rapid_load_redeem') ||
    signalSet.has('gc_suspended_canceled_sale')
  ) {
    return 'gift_card_money_order';
  }

  if (
    reason === 'counterfeit_swap' ||
    request.serial_mismatch === true ||
    signalSet.has('item_swap_detected') ||
    signalSet.has('serial_swap_risk')
  ) {
    return 'serial_swap';
  }

  if (
    reason === 'empty_box' ||
    signalSet.has('empty_box_return') ||
    signalSet.has('ftid_carrier_anomaly')
  ) {
    return 'empty_box_ftid';
  }

  if (
    reason === 'wardrobing' ||
    request.tags_removed === true ||
    request.wear_detected === true ||
    signalSet.has('wardrobing_pattern')
  ) {
    return 'wardrobing';
  }

  if (
    reason === 'forged_receipt' ||
    reason === 'stolen_merchandise' ||
    signalSet.has('receipt_fraud') ||
    signalSet.has('stolen_goods_return') ||
    signalSet.has('friendly_fraud_chargeback') ||
    signalSet.has('refund_method_mismatch')
  ) {
    return 'receipt_refund_abuse';
  }

  if (
    signalSet.has('bracketing_abuse') ||
    signalSet.has('serial_returner_abuse') ||
    signalSet.has('return_velocity') ||
    signalSet.has('frequent_returner') ||
    signalSet.has('promo_bundle_exploit') ||
    signalSet.has('policy_window_gaming')
  ) {
    return 'quantity_velocity';
  }

  if (decision.action === 'manual_review') {
    return 'policy_hold_review';
  }

  return 'policy_hold_review';
}

/**
 * Generates a customer-safe templated response for a specific return fraud
 * category and tone. Never exposes internal risk scores, device IDs, or
 * fraud detection rules in the customer-facing text.
 */
export function generateTemplatedFraudResponse(params: {
  request: ReturnRequest;
  decision: Decision;
  categoryId: FraudResponseCategoryId;
  tone?: ResponseTone;
  analystName?: string;
}): GeneratedFraudResponse {
  const { request, decision, categoryId } = params;
  const meta =
    FRAUD_RESPONSE_CATEGORIES.find((c) => c.id === categoryId) ??
    FRAUD_RESPONSE_CATEGORIES[0];
  const tone: ResponseTone = params.tone ?? meta.defaultTone;

  const greeting = resolveGreeting(request.customer.email);
  const reqId = request.request_id;
  const orderDate = formatShortDate(request.order_date);
  const itemsLabel = summarizeItems(request);
  const totalUsd = formatUsd(decision.total_value);
  const refCode = decision.reason_code?.code ?? 'RET-POLICY';
  const signOffName = params.analystName?.trim() || 'Returns & Resolution Team';

  const toneLead =
    tone === 'empathetic'
      ? `Thank you for reaching out regarding return request ${reqId} (order placed ${orderDate}) for ${itemsLabel} totaling ${totalUsd}. We understand how important a smooth resolution is and carefully reviewed your return.`
      : tone === 'verification_request'
        ? `Thank you for submitting return request ${reqId} (order placed ${orderDate}) for ${itemsLabel} (${totalUsd}). Before we can finalize your refund, our Returns Verification Team requires a few additional details.`
        : `We have completed our inspection and policy review for return request ${reqId} (order placed ${orderDate}) covering ${itemsLabel} (${totalUsd}).`;

  let subject = '';
  let middleParagraphs: string[] = [];
  let nextSteps: string[] = [];

  switch (categoryId) {
    case 'wardrobing': {
      subject =
        tone === 'verification_request'
          ? `Additional Inspection Details Needed — Return ${reqId}`
          : `Update on Your Return Request ${reqId} — Item Condition Policy`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'During receiving inspection, our warehouse noted that original tags or packaging appear altered and signs of prior wear were present. Under our Return Condition Policy, returned merchandise must be unworn, unused, and accompanied by all original tags and packaging.',
              'If you believe the item arrived in this condition when delivered, please reply within 5 business days with photos of the item and outer shipping carton taken upon delivery so we can re-evaluate your claim.',
            ]
          : [
              'During receiving inspection, our quality control team confirmed that the returned merchandise showed signs of wear and/or missing original tags and packaging. Under our Return Condition Policy, items must be returned in unused, original condition with all tags attached to qualify for a refund.',
              'Because the returned merchandise does not meet our eligibility criteria, we are unable to issue a refund for this request. If you would like the item shipped back to your address on file, please confirm your preferred shipping address within 7 business days.',
            ];
      nextSteps = [
        'Attach warehouse QC condition photos to the case record if requested.',
        'Hold refund payout; offer return-to-sender shipping if customer requests the item back.',
      ];
      break;
    }

    case 'serial_swap': {
      subject =
        tone === 'verification_request'
          ? `Verification Required for Returned Item — Request ${reqId}`
          : `Return Request ${reqId} Declined — Product Verification Mismatch`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'Our fulfillment inspection team identified a discrepancy between the item received at our return facility and the serialized product originally fulfilled on your order.',
              'To help us resolve this promptly, please reply within 5 business days with a clear photo of the original product box label showing the serial/IMEI number and confirm whether another item from your household may have been packed in error.',
            ]
          : [
              'Our receiving quality control team completed a physical and serial verification of the parcel received under return request ' +
                `${reqId}. The item returned does not match the authentic serialized unit originally shipped with your order.`,
              'As a result, we cannot approve a refund or replacement for this return. Your refund remains closed under reference ' +
                `${refCode}. If you believe the wrong item was accidentally placed in the return package, please reply with supporting documentation so our resolution team can review next steps.`,
            ];
      nextSteps = [
        'Preserve receiving serial/IMEI scan log and unboxing photos in case of chargeback representment.',
        'Do not release refund or issue replacement shipment.',
      ];
      break;
    }

    case 'empty_box_ftid': {
      subject =
        tone === 'verification_request'
          ? `Carrier Weight & Package Verification Needed — Return ${reqId}`
          : `Update on Return Request ${reqId} — Parcel Discrepancy`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'Our return receiving facility and carrier weight records indicate that the returned package arrived without the expected merchandise or with a significant parcel weight discrepancy compared to the outbound shipment.',
              'To assist with our carrier investigation, please reply within 5 business days with your carrier drop-off receipt (showing the recorded drop-off weight and tracking number) and confirm the packaging used when handing off the parcel.',
            ]
          : [
              'Following our receiving audit and carrier scan review for return request ' +
                `${reqId}, we confirmed that the expected merchandise was not present in the delivered return parcel and carrier weight records do not substantiate shipment of the returned item(s).`,
              'Because the returned merchandise was not received, we are unable to process a refund at this time (reference ' +
                `${refCode}). If you have an official carrier drop-off weight receipt or carrier claim number, please reply directly to this message for further review.`,
            ];
      nextSteps = [
        'Archive carrier intake weight receipt and dock receiving weight scan.',
        'Keep refund gate locked until carrier investigation or valid drop-off weight proof is verified.',
      ];
      break;
    }

    case 'quantity_velocity': {
      subject =
        tone === 'empathetic'
          ? `Important Update on Return Request ${reqId} & Account Return Policy`
          : `Return Request ${reqId} — Return Policy Limit Notice`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'Our Returns Team is reviewing recent high-volume return activity associated with your account, including multi-unit or promotional bundle return adjustments under request ' +
                `${reqId}.`,
              'Please confirm the exact quantities and item conditions returned in this shipment so we can complete verification and advise on any applicable restocking or promotional adjustments.',
            ]
          : [
              'Recent return activity on your account exceeds the normal usage thresholds outlined in our Terms of Service and Return Policy, including frequent high-volume returns or partial promotional bundle returns.',
              'For return request ' +
                `${reqId}, standard automated refund processing is not available (reference ${refCode}). Any eligible items may be subject to physical inspection, promotional discount recalculation, or store-credit-only resolution upon verification.`,
            ];
      nextSteps = [
        'Confirm whether partial-refund promo clawback or store-credit-only mitigation applies.',
        'Document customer policy notice in case notes for future repeat-return audits.',
      ];
      break;
    }

    case 'receipt_refund_abuse': {
      subject =
        tone === 'verification_request'
          ? `Proof of Purchase & Payment Verification Needed — Return ${reqId}`
          : `Return Request ${reqId} — Unable to Process Refund`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'Before releasing a refund for return request ' +
                `${reqId}, we need to confirm the original proof of purchase and verify that the refund is routed strictly back to the original payment method used at checkout.`,
              'Please reply within 5 business days with a clear image of your original order confirmation or receipt. Please note that refunds cannot be diverted to alternate payment rails or processed while an active bank dispute is open.',
            ]
          : [
              'We are unable to process a refund for return request ' +
                `${reqId} (reference ${refCode}). Our records indicate that the proof of purchase could not be validated, the requested refund method does not match the original payment instrument, or an active payment dispute already exists for this transaction.`,
              'Per our Refund Policy, verified refunds may only be returned to the original payment method, and any active cardholder dispute must be resolved directly through your financial institution.',
            ];
      nextSteps = [
        'Lock refund rail to original payment method; never issue cash or gift card disbursement.',
        'If chargeback is active, export case dossier for representment.',
      ];
      break;
    }

    case 'gift_card_money_order': {
      subject =
        tone === 'verification_request'
          ? `Payment Instrument Verification Required — Request ${reqId}`
          : `Request ${reqId} Declined — Gift Card / Money Order Policy`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'Your request ' +
                `${reqId} involves a stored-value gift card or money order instrument that requires additional issuer and point-of-sale settlement verification before any action can be taken.`,
              'Please retain your original purchase receipt and instrument stub; our Loss Prevention & Compliance team will follow up once verification with the issuing store/provider is complete.',
            ]
          : [
              'Under our Gift Card, Stored Value, and Money Order Policy, gift cards and money orders are non-refundable and cannot be redeemed or exchanged for cash once issued, voided, or flagged for settlement discrepancy.',
              'We are unable to approve a refund or cash payout for request ' +
                `${reqId} (reference ${refCode}). For money order inquiries, please contact the original money order issuer directly with your purchaser receipt.`,
            ];
      nextSteps = [
        'Ensure POS/issuer settlement hold remains active and escalate to Loss Prevention if required.',
        'Do not authorize cash refund or replacement gift card issuance.',
      ];
      break;
    }

    case 'policy_hold_review': {
      subject = `Return Request ${reqId} — Under Verification Review`;
      middleParagraphs =
        tone === 'verification_request'
          ? [
              'Your return is currently undergoing a standard quality control and account verification review. To help expedite processing, please reply with any supporting photos of the item, packaging, or carrier drop-off receipt if you have not already provided them.',
              'Once our warehouse completes physical receiving verification, we will send you an immediate status update regarding your refund.',
            ]
          : [
              'Your return request ' +
                `${reqId} has been placed on a temporary verification hold while our warehouse receiving and resolution teams complete inspection (reference ${refCode}).`,
              'No further action is required at this moment. We will notify you by email within 2–3 business days once the review concludes.',
            ];
      nextSteps = [
        'Track warehouse QC receiving scan before releasing payout.',
        'Update case note once customer documentation is received.',
      ];
      break;
    }

    case 'approved_courtesy': {
      subject = `Return Request ${reqId} Approved — Refund Confirmation`;
      middleParagraphs = [
        `Good news — your return request ${reqId} for ${itemsLabel} has been approved, and a refund of ${totalUsd} has been initiated back to your original payment method.`,
        'Depending on your bank or card issuer, please allow 3–5 business days for the credit to appear on your statement.',
      ];
      nextSteps = [
        'Confirm refund transaction settlement on original payment rail.',
      ];
      break;
    }
  }

  const closingLine =
    tone === 'empathetic'
      ? 'We appreciate your patience and understanding. Please reply directly to this message if you have any questions.'
      : tone === 'verification_request'
        ? 'Thank you for your prompt cooperation. Simply reply to this email with the requested information and reference number above.'
        : 'If you have additional documentation you would like us to consider, please reply to this message referencing your return ID.';

  const body = [
    greeting,
    '',
    toneLead,
    '',
    ...middleParagraphs.flatMap((p) => [p, '']),
    closingLine,
    '',
    `Reference: ${reqId} (${refCode})`,
    'Sincerely,',
    signOffName,
  ].join('\n');

  return {
    categoryId,
    categoryLabel: meta.label,
    tone,
    toEmail: request.customer.email,
    subject,
    body,
    nextSteps,
  };
}
