import { sessionAuthHeader } from '../workspaceApi';
import type { ReturnRequest } from './models.ts';
import type { SourceSystemId } from './eventHub.ts';

export interface IncomingReturnEventSpec {
  event_id: string;
  request_id: string;
  source_system: SourceSystemId;
  event_type: string;
  label: string;
  payload: Record<string, unknown>;
}

function makeIsoOffset(base: Date, offsetDays: number, offsetMinutes = 0): string {
  const ts = base.getTime() + offsetDays * 86_400_000 + offsetMinutes * 60_000;
  return new Date(ts).toISOString();
}

function makeLiveId(prefix: string, seq: number, now: Date): string {
  const suffix = String((now.getTime() % 100_000) + seq * 137)
    .slice(-4)
    .padStart(4, '0');
  return `${prefix}-${suffix}${seq % 10}`;
}

/**
 * Generates realistic, varied incoming return events across retail channels
 * (Gift Card Ledger, Carrier Tracking, Returns Portal, Shopify OMS, Retail POS,
 * and Payment Gateway) for live queue ingestion and real-time testing.
 */
export function buildIncomingReturnEventPayload(
  seq: number,
  now: Date = new Date()
): IncomingReturnEventSpec {
  const slot = Math.abs(seq) % 6;
  const requestId = makeLiveId('RET-LIVE', seq, now);
  const eventId = `evt-live-${now.getTime()}-${seq}`;
  const orderIso = makeIsoOffset(now, -6);
  const returnIso = now.toISOString();

  if (slot === 0) {
    // Critical: Unfunded Gift Card Load + Offline POS + Rapid Load & Redeem
    const loadId = `GCL-LIVE-${requestId.slice(-5)}`;
    const cardNumber = `GC-9940-${String(1000 + ((seq * 73) % 8999))}`;
    return {
      event_id: eventId,
      request_id: requestId,
      source_system: 'gift_card_ledger',
      event_type: 'GiftcardLoad',
      label: 'Unfunded Gift Card Load & Rapid Drain',
      payload: {
        request_id: requestId,
        priority: 'high',
        region: 'Northeast',
        load_id: loadId,
        card_number: cardNumber,
        transaction_id: `TXN-POS-${requestId.slice(-5)}`,
        employee_id: 'EMP-714',
        activation_employee_id: 'EMP-714',
        redemption_employee_id: 'EMP-714',
        store_id: 'STORE-NYC-07',
        register_id: 'REG-11',
        load_amount: 495.0,
        tender_amount: 0.0,
        load_timestamp: makeIsoOffset(now, 0, -4),
        activation_status: 'activated',
        balance_spent: true,
        spent_amount: 495.0,
        redemption_delay: 2.4,
        pos_offline_mode: true,
        employee_override_flag: true,
        manager_override_flag: true,
        employee_risk_score: 89,
        store_risk_score: 78,
        customer_id: `C-LIVE-${seq + 800}`,
        customer: {
          customer_id: `C-LIVE-${seq + 800}`,
          email: `pos.alert.${seq + 1}@retail-ops.example`,
          account_created: makeIsoOffset(now, -12),
          lifetime_orders: 3,
          lifetime_returns: 2,
          prior_fraud_flags: 1,
          loyalty_tier: 'standard',
        },
      },
    };
  }

  if (slot === 1) {
    // High Risk: Carrier Empty-Box Weight Mismatch + Serial Swap on High-Value Electronics
    return {
      event_id: eventId,
      request_id: requestId,
      source_system: 'carrier_tracking',
      event_type: 'parcel.return_scanned',
      label: 'Carrier Weight Mismatch & Serial Swap',
      payload: {
        request_id: requestId,
        priority: 'high',
        region: 'Europe',
        customer: {
          customer_id: `C-LIVE-${seq + 810}`,
          email: `marcus.vance.${seq + 1}@fastmail.example`,
          account_created: makeIsoOffset(now, -21),
          lifetime_orders: 4,
          lifetime_returns: 3,
          prior_fraud_flags: 1,
          loyalty_tier: 'silver',
        },
        items: [
          {
            sku: 'EL-PRO-880',
            name: 'Pro Mirrorless Camera Body',
            category: 'electronics',
            unit_price: 1249.0,
            quantity: 1,
          },
        ],
        order_date: orderIso,
        return_date: returnIso,
        reason: 'counterfeit_swap',
        opened: true,
        original_packaging: false,
        shipped_weight_grams: 1420,
        returned_weight_grams: 195,
        serial_number_expected: 'SN-CAM-884192',
        serial_number_returned: 'SN-OLD-110044',
        carrier_scan_status: 'weight_anomaly',
      },
    };
  }

  if (slot === 2) {
    // Suspicious: Apparel Wardrobing & Bracketing via Loop Returns Portal
    return {
      event_id: eventId,
      request_id: requestId,
      source_system: 'loop',
      event_type: 'return.created',
      label: 'Apparel Wardrobing & Bracketing',
      payload: {
        request_id: requestId,
        priority: 'medium',
        region: 'West',
        customer: {
          customer_id: `C-LIVE-${seq + 820}`,
          email: `claire.hollis.${seq + 1}@shopper.example`,
          account_created: makeIsoOffset(now, -160),
          lifetime_orders: 14,
          lifetime_returns: 7,
          prior_fraud_flags: 0,
          loyalty_tier: 'silver',
        },
        items: [
          {
            sku: 'AP-LUX-312',
            name: 'Tailored Silk Evening Blazer',
            category: 'apparel',
            unit_price: 420.0,
            quantity: 1,
          },
        ],
        order_date: makeIsoOffset(now, -11),
        return_date: returnIso,
        reason: 'changed_mind',
        opened: true,
        original_packaging: false,
        tags_removed: true,
        wear_detected: true,
        bracketing_variant_count: 4,
      },
    };
  }

  if (slot === 3) {
    // Clear / Approve: Trusted Gold Customer Standard Return
    return {
      event_id: eventId,
      request_id: requestId,
      source_system: 'shopify',
      event_type: 'returns/request',
      label: 'Clean Loyalty Return (Approve)',
      payload: {
        request_id: requestId,
        priority: 'low',
        region: 'APAC',
        customer: {
          customer_id: `C-LIVE-${seq + 830}`,
          email: `elena.rostova.${seq + 1}@loyal-member.example`,
          account_created: makeIsoOffset(now, -640),
          lifetime_orders: 38,
          lifetime_returns: 2,
          prior_fraud_flags: 0,
          loyalty_tier: 'gold',
        },
        items: [
          {
            sku: 'HM-CER-104',
            name: 'Stoneware Pour-Over Carafe',
            category: 'home',
            unit_price: 88.0,
            quantity: 1,
          },
        ],
        order_date: makeIsoOffset(now, -5),
        return_date: returnIso,
        reason: 'changed_mind',
        opened: false,
        original_packaging: true,
        original_payment_method: 'credit_card',
        refund_method: 'credit_card',
      },
    };
  }

  if (slot === 4) {
    // Critical: POS Shift-End Gift Card Structuring + Activated Then Voided
    return {
      event_id: eventId,
      request_id: requestId,
      source_system: 'pos_store',
      event_type: 'pos.return_receipt',
      label: 'POS Shift-End Void & Structuring',
      payload: {
        request_id: requestId,
        priority: 'high',
        region: 'Midwest',
        customer: {
          customer_id: `C-LIVE-${seq + 840}`,
          email: `reg04.shiftend.${seq + 1}@store-pos.example`,
          account_created: makeIsoOffset(now, -35),
          lifetime_orders: 5,
          lifetime_returns: 3,
          prior_fraud_flags: 0,
          loyalty_tier: 'standard',
        },
        items: [
          {
            sku: 'GC-POS-490',
            name: 'Store Gift Card Load (Structured)',
            category: 'general',
            unit_price: 490.0,
            quantity: 1,
          },
        ],
        order_date: makeIsoOffset(now, 0, -15),
        return_date: returnIso,
        reason: 'gift_card_fraud',
        opened: false,
        original_packaging: true,
        purchase_store_id: 'STORE-CHI-04',
        return_store_id: 'STORE-CHI-04',
        register_id: 'REG-04',
        original_payment_method: 'gift_card',
        refund_method: 'gift_card',
        gift_card_loaded: true,
        gift_card_payment_recorded: false,
        gift_card_activated: true,
        gift_card_balance_spent: false,
        gift_card_loaded_amount: 490.0,
        gift_card_activated_then_voided: true,
        loaded_near_shift_end: true,
        minutes_before_shift_end: 5,
        cards_loaded_below_threshold_count: 5,
        threshold_structuring_detected: true,
        manager_override_flag: true,
        manager_override_count_24h: 7,
        excessive_manager_overrides: true,
        same_employee_full_lifecycle: true,
        employee_risk_score: 84,
        store_risk_score: 72,
      },
    };
  }

  // slot === 5: High Risk — Payment Gateway Chargeback Double-Dipping + Cross-Channel Cash Refund
  return {
    event_id: eventId,
    request_id: requestId,
    source_system: 'payment_gateway',
    event_type: 'chargeback.return_overlap',
    label: 'Chargeback Double-Dip & Cash Refund',
    payload: {
      request_id: requestId,
      priority: 'high',
      region: 'South',
      customer: {
        customer_id: `C-LIVE-${seq + 850}`,
        email: `derek.kline.${seq + 1}@payments-risk.example`,
        account_created: makeIsoOffset(now, -48),
        lifetime_orders: 6,
        lifetime_returns: 3,
        prior_fraud_flags: 1,
        loyalty_tier: 'platinum',
      },
      items: [
        {
          sku: 'EL-AUD-620',
          name: 'Studio Reference Headphones',
          category: 'electronics',
          unit_price: 680.0,
          quantity: 1,
        },
      ],
      order_date: makeIsoOffset(now, -9),
      return_date: returnIso,
      reason: 'not_as_described',
      opened: false,
      original_packaging: true,
      chargeback_filed: true,
      original_payment_method: 'credit_card',
      refund_method: 'cash',
      ip_velocity_accounts: 3,
    },
  };
}

function isReturnRequestShape(value: unknown): value is ReturnRequest {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.request_id === 'string' &&
    candidate.request_id.length > 0 &&
    Boolean(candidate.customer) &&
    typeof candidate.customer === 'object' &&
    Array.isArray(candidate.items)
  );
}

/**
 * Polls the server-side decision ledger via the same-origin console proxy
 * and returns normalized ReturnRequest records ready for idempotent queue merge.
 */
export async function fetchServerDecisionRequests(
  limit = 50
): Promise<{ requests: ReturnRequest[]; total: number }> {
  const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
  const res = await fetch('/api/console/try', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole',
      ...sessionAuthHeader(),
    },
    body: JSON.stringify({
      method: 'GET',
      path: `/api/v1/decisions?limit=${safeLimit}`,
      sourceHeader: 'queue-live-poll',
    }),
  });

  if (!res.ok) {
    throw new Error(`Poll failed with HTTP ${res.status}`);
  }

  const envelope = (await res.json()) as {
    status?: number;
    body?: {
      total?: number;
      decisions?: Array<{ request?: unknown }>;
    };
  };

  if (envelope.status && envelope.status >= 400) {
    throw new Error(`Decision ledger returned HTTP ${envelope.status}`);
  }

  const decisions = Array.isArray(envelope.body?.decisions)
    ? envelope.body.decisions
    : [];
  const requests: ReturnRequest[] = [];
  for (const entry of decisions) {
    if (isReturnRequestShape(entry?.request)) {
      requests.push(entry.request);
    }
  }

  return {
    requests,
    total: typeof envelope.body?.total === 'number' ? envelope.body.total : requests.length,
  };
}

/**
 * Dispatches an incoming return event through the real server-side /api/v1/events
 * ingestion endpoint so the backend scores it, records it in the ledger, and
 * broadcasts `return_event:scored` over SSE.
 */
export async function dispatchIncomingReturnEvent(
  spec: IncomingReturnEventSpec,
  authToken?: string | null
): Promise<{ ok: boolean; request: ReturnRequest | null; error?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'ReturnsFraudConsole',
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  const res = await fetch('/api/console/try', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      method: 'POST',
      path: '/api/v1/events',
      sourceHeader: 'queue-live-feed',
      body: {
        event_id: spec.event_id,
        source_system: spec.source_system,
        event_type: spec.event_type,
        payload: spec.payload,
      },
    }),
  });

  if (!res.ok) {
    // Show the server's own reason (e.g. a missing shop) rather than only the status code.
    const detail = await res
      .json()
      .then((j: { error?: unknown }) => (typeof j?.error === 'string' ? j.error.slice(0, 200) : ''))
      .catch(() => '');
    return { ok: false, request: null, error: detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}` };
  }

  const envelope = (await res.json()) as {
    status?: number;
    body?: {
      ok?: boolean;
      error?: { message?: string };
      event?: { normalized_request?: unknown };
    };
  };

  if (envelope.status && envelope.status >= 400) {
    return {
      ok: false,
      request: null,
      error: envelope.body?.error?.message ?? `HTTP ${envelope.status}`,
    };
  }

  const normalized = envelope.body?.event?.normalized_request;
  return {
    ok: true,
    request: isReturnRequestShape(normalized) ? normalized : null,
  };
}
