/**
 * Routing text and basic request-shape checks used by every scoring route.
 * Split out of server.ts (CODE-01). No state, no network: easy to test.
 */
import type { Decision, ReturnRequest } from '../engine/models.ts';
import { DEFAULT_ROUTING_POLICY } from '../engine/rmsAdapter.ts';
import type { RmsRoutingPolicy } from '../engine/rmsAdapter.ts';
import { analyzePromptInjection, sanitizeSingleLineText } from '../engine/promptSecurity.ts';

export function resolveSafeRoutingString(candidate: unknown, fallback: string): string {
  if (typeof candidate !== 'string') return fallback;
  const cleaned = sanitizeSingleLineText(candidate, 180);
  if (!cleaned) return fallback;
  if (analyzePromptInjection(cleaned).blocked) {
    return fallback;
  }
  return cleaned;
}

export function resolveRoutingInstruction(
  decision: Decision,
  policy: Partial<RmsRoutingPolicy> | undefined
): string {
  const merged: RmsRoutingPolicy = {
    approveAction: resolveSafeRoutingString(policy?.approveAction, DEFAULT_ROUTING_POLICY.approveAction),
    manualReviewAction: resolveSafeRoutingString(
      policy?.manualReviewAction,
      DEFAULT_ROUTING_POLICY.manualReviewAction
    ),
    denyAction: resolveSafeRoutingString(policy?.denyAction, DEFAULT_ROUTING_POLICY.denyAction),
    timeoutFallback:
      policy?.timeoutFallback === 'approve' ||
      policy?.timeoutFallback === 'manual_review' ||
      policy?.timeoutFallback === 'deny'
        ? policy.timeoutFallback
        : DEFAULT_ROUTING_POLICY.timeoutFallback,
    enforceSerialGate:
      typeof policy?.enforceSerialGate === 'boolean'
        ? policy.enforceSerialGate
        : DEFAULT_ROUTING_POLICY.enforceSerialGate,
  };
  let base =
    decision.action === 'approve'
      ? merged.approveAction
      : decision.action === 'manual_review'
        ? merged.manualReviewAction
        : merged.denyAction;

  const hasSerialRisk = decision.signals.some((s) => s.name === 'serial_swap_risk');
  if (merged.enforceSerialGate && hasSerialRisk) {
    base += ' [Intake Gate: Verify hardware serial number before releasing refund]';
  }
  if (decision.recommended_refund_gate === 'block_and_escalate') {
    base += ' [Refund Gate: Block payout & escalate]';
  } else if (decision.recommended_refund_gate === 'hold_until_warehouse_qc') {
    base += ' [Refund Gate: Hold payout until warehouse QC]';
  }
  if (Array.isArray(decision.automated_mitigations) && decision.automated_mitigations.length > 0) {
    const tags = decision.automated_mitigations.map((m) => {
      if (m.action_type === 'restocking_delay' && m.restocking_delay_days) {
        return `Restocking Delay (${m.restocking_delay_days}d)`;
      }
      if (m.action_type === 'partial_refund' && m.partial_refund_pct) {
        return `Partial Refund (${m.partial_refund_pct}%)`;
      }
      return m.action_label;
    });
    base += ` [Auto-Mitigation: ${tags.join('; ')}]`;
  }
  if (Array.isArray(decision.abuse_alert_routes) && decision.abuse_alert_routes.length > 0) {
    base += ` [Team Alerts: ${decision.abuse_alert_routes.map((r) => r.team_label).join(' & ')}]`;
  }
  return base;
}

export function isCanonicalReturnRequest(obj: unknown): obj is ReturnRequest {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const candidate = obj as Record<string, unknown>;
  return (
    typeof candidate.request_id === 'string' &&
    candidate.request_id.trim().length > 0 &&
    candidate.customer !== null &&
    typeof candidate.customer === 'object' &&
    !Array.isArray(candidate.customer) &&
    Array.isArray(candidate.items) &&
    candidate.items.length > 0
  );
}

export function validateCanonicalRequest(reqObj: ReturnRequest): string[] {
  const errors: string[] = [];
  if (!reqObj.request_id || reqObj.request_id.length > 120) {
    errors.push('request_id must be a non-empty string up to 120 characters.');
  }
  if (!reqObj.customer?.customer_id || typeof reqObj.customer.customer_id !== 'string') {
    errors.push('customer.customer_id is required.');
  }
  if (!Array.isArray(reqObj.items) || reqObj.items.length === 0) {
    errors.push('items must contain at least one item.');
  } else if (reqObj.items.length > 100) {
    errors.push('items cannot exceed 100 line items per return request.');
  } else {
    reqObj.items.forEach((item, idx) => {
      if (!item || typeof item !== 'object') {
        errors.push(`items[${idx}] must be an object.`);
      } else if (typeof item.unit_price !== 'number' || !Number.isFinite(item.unit_price) || item.unit_price < 0) {
        errors.push(`items[${idx}].unit_price must be a non-negative number.`);
      }
    });
  }
  return errors;
}

