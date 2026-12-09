import type { Decision, DecisionAction, ReturnRequest } from './models.ts';

export type WarehouseStockStatus =
  | 'restocked'
  | 'manual_override_restock'
  | 'no_stock_received'
  | 'qc_hold'
  | 'rejected_at_dock'
  | 'quantity_shortage';

export type GhostReturnBypassType =
  | 'denied_restocked_bypass'
  | 'approved_missing_stock'
  | 'unscored_warehouse_restock'
  | 'review_hold_bypassed'
  | 'quantity_mismatch';

export type GhostReturnSeverity = 'critical' | 'high' | 'medium';

export interface ProcessedReturnOutcome {
  request_id: string;
  source: 'review_queue' | 'event_hub';
  action: DecisionAction;
  risk_score: number;
  total_value: number;
  request: ReturnRequest;
  decision?: Decision;
}

export interface WarehouseStockUpdate {
  stock_event_id: string;
  warehouse_id: string;
  rma_id: string;
  sku: string;
  item_name: string;
  expected_qty: number;
  received_qty: number;
  unit_value: number;
  wms_status: WarehouseStockStatus;
  operator_id: string;
  refund_released: boolean;
  updated_at: string;
  notes: string;
}

export interface GhostReturnFinding {
  finding_id: string;
  stock_event_id: string;
  rma_id: string;
  bypass_type: GhostReturnBypassType;
  bypass_label: string;
  severity: GhostReturnSeverity;
  fraud_decision_action: DecisionAction | 'unscored';
  fraud_risk_score: number | null;
  wms_status: WarehouseStockStatus;
  warehouse_id: string;
  sku: string;
  item_name: string;
  expected_qty: number;
  received_qty: number;
  exposure_value: number;
  operator_id: string;
  refund_released: boolean;
  detected_at: string;
  summary: string;
  remediation_action: string;
  source_request?: ReturnRequest;
}

export interface ReconciliationRunReport {
  run_id: string;
  run_number: number;
  ran_at: string;
  processed_returns_checked: number;
  warehouse_updates_checked: number;
  matched_clean_count: number;
  ghost_findings: GhostReturnFinding[];
  total_ghost_exposure: number;
  by_type: Record<GhostReturnBypassType, number>;
  clean_stock_event_ids: string[];
}

export const GHOST_BYPASS_LABELS: Record<GhostReturnBypassType, string> = {
  denied_restocked_bypass: 'Denied Return Restocked',
  approved_missing_stock: 'Refunded Without Stock',
  unscored_warehouse_restock: 'Unscored Ghost Restock',
  review_hold_bypassed: 'Review Hold Bypassed',
  quantity_mismatch: 'Dock Quantity Shortage',
};

export const WMS_STATUS_LABELS: Record<WarehouseStockStatus, string> = {
  restocked: 'Restocked to Sellable',
  manual_override_restock: 'Manual Override Restock',
  no_stock_received: 'No Physical Stock Received',
  qc_hold: 'Held in Warehouse QC',
  rejected_at_dock: 'Rejected at Dock',
  quantity_shortage: 'Shortage / Partial Dock Receipt',
};

const SEVERITY_RANK: Record<GhostReturnSeverity, number> = {
  critical: 3,
  high: 2,
  medium: 1,
};

function normalizeId(id: string): string {
  return id.trim().toUpperCase();
}

function getExpectedQty(req: ReturnRequest): number {
  const total = req.items.reduce((sum, item) => sum + Math.max(1, item.quantity ?? 1), 0);
  return Math.max(1, total);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Pure reconciliation engine that compares processed fraud return outcomes
 * against warehouse stock updates to detect Ghost Returns where fraud
 * decisions or payout controls were bypassed.
 */
export function reconcileGhostReturns(
  outcomes: ProcessedReturnOutcome[],
  stockUpdates: WarehouseStockUpdate[],
  runNumber = 1,
  ranAt: string = new Date().toISOString()
): ReconciliationRunReport {
  const outcomeMap = new Map<string, ProcessedReturnOutcome>();
  for (const outcome of outcomes) {
    const key = normalizeId(outcome.request_id);
    const existing = outcomeMap.get(key);
    // Prefer event_hub outcome if both exist with fresher state, else keep first
    if (!existing || outcome.source === 'event_hub') {
      outcomeMap.set(key, outcome);
    }
  }

  const byType: Record<GhostReturnBypassType, number> = {
    denied_restocked_bypass: 0,
    approved_missing_stock: 0,
    unscored_warehouse_restock: 0,
    review_hold_bypassed: 0,
    quantity_mismatch: 0,
  };

  const findings: GhostReturnFinding[] = [];
  const cleanIds: string[] = [];

  for (const stock of stockUpdates) {
    const key = normalizeId(stock.rma_id);
    const matched = outcomeMap.get(key);
    const stockValue = round2(
      Math.max(stock.expected_qty, stock.received_qty, 1) * Math.max(0, stock.unit_value)
    );

    // Case 1: Warehouse restocked or released a return that NEVER went through the fraud engine
    if (!matched) {
      const bypassedRestock =
        stock.wms_status === 'restocked' ||
        stock.wms_status === 'manual_override_restock' ||
        stock.refund_released ||
        stock.received_qty > 0;

      if (bypassedRestock) {
        byType.unscored_warehouse_restock += 1;
        findings.push({
          finding_id: `ghost_${stock.stock_event_id}`,
          stock_event_id: stock.stock_event_id,
          rma_id: stock.rma_id,
          bypass_type: 'unscored_warehouse_restock',
          bypass_label: GHOST_BYPASS_LABELS.unscored_warehouse_restock,
          severity: stock.refund_released || stockValue >= 400 ? 'critical' : 'high',
          fraud_decision_action: 'unscored',
          fraud_risk_score: null,
          wms_status: stock.wms_status,
          warehouse_id: stock.warehouse_id,
          sku: stock.sku,
          item_name: stock.item_name,
          expected_qty: stock.expected_qty,
          received_qty: stock.received_qty,
          exposure_value: stockValue,
          operator_id: stock.operator_id,
          refund_released: stock.refund_released,
          detected_at: ranAt,
          summary: `Warehouse ${stock.warehouse_id} logged ${WMS_STATUS_LABELS[stock.wms_status]} for ${stock.rma_id} (${stock.sku}) with no matching fraud evaluation record.`,
          remediation_action:
            'Freeze refund payout, quarantine SKU bin, and audit WMS operator override credentials.',
        });
      } else {
        cleanIds.push(stock.stock_event_id);
      }
      continue;
    }

    const expectedQty = Math.max(stock.expected_qty, getExpectedQty(matched.request));
    const exposure = round2(Math.max(matched.total_value, stockValue));

    // Case 2: Fraud engine DENIED the return, yet warehouse restocked it or released refund
    if (matched.action === 'deny') {
      const wasRestockedOrRefunded =
        stock.wms_status === 'restocked' ||
        stock.wms_status === 'manual_override_restock' ||
        stock.received_qty > 0 ||
        stock.refund_released;

      if (wasRestockedOrRefunded) {
        byType.denied_restocked_bypass += 1;
        findings.push({
          finding_id: `ghost_${stock.stock_event_id}`,
          stock_event_id: stock.stock_event_id,
          rma_id: matched.request_id,
          bypass_type: 'denied_restocked_bypass',
          bypass_label: GHOST_BYPASS_LABELS.denied_restocked_bypass,
          severity: 'critical',
          fraud_decision_action: 'deny',
          fraud_risk_score: matched.risk_score,
          wms_status: stock.wms_status,
          warehouse_id: stock.warehouse_id,
          sku: stock.sku,
          item_name: stock.item_name,
          expected_qty: expectedQty,
          received_qty: stock.received_qty,
          exposure_value: exposure,
          operator_id: stock.operator_id,
          refund_released: stock.refund_released,
          detected_at: ranAt,
          summary: `Fraud decision DENY (risk ${matched.risk_score.toFixed(1)}) was bypassed at ${stock.warehouse_id}: WMS recorded ${WMS_STATUS_LABELS[stock.wms_status]} (${stock.received_qty} unit${stock.received_qty === 1 ? '' : 's'})${stock.refund_released ? ' with refund released' : ''}.`,
          remediation_action:
            'Reverse ERP credit memo immediately, lock RMA override code, and escalate to Loss Prevention.',
          source_request: matched.request,
        });
        continue;
      }

      // Clean: denied and properly rejected at dock without refund
      cleanIds.push(stock.stock_event_id);
      continue;
    }

    // Case 3: Fraud engine placed return in MANUAL_REVIEW, yet dock restocked/released it
    if (matched.action === 'manual_review') {
      const bypassedHold =
        stock.wms_status === 'restocked' ||
        stock.wms_status === 'manual_override_restock' ||
        stock.refund_released;

      if (bypassedHold) {
        byType.review_hold_bypassed += 1;
        findings.push({
          finding_id: `ghost_${stock.stock_event_id}`,
          stock_event_id: stock.stock_event_id,
          rma_id: matched.request_id,
          bypass_type: 'review_hold_bypassed',
          bypass_label: GHOST_BYPASS_LABELS.review_hold_bypassed,
          severity: stock.refund_released ? 'critical' : 'high',
          fraud_decision_action: 'manual_review',
          fraud_risk_score: matched.risk_score,
          wms_status: stock.wms_status,
          warehouse_id: stock.warehouse_id,
          sku: stock.sku,
          item_name: stock.item_name,
          expected_qty: expectedQty,
          received_qty: stock.received_qty,
          exposure_value: exposure,
          operator_id: stock.operator_id,
          refund_released: stock.refund_released,
          detected_at: ranAt,
          summary: `Manual Review QC hold (risk ${matched.risk_score.toFixed(1)}) was bypassed at ${stock.warehouse_id} by ${stock.operator_id}: item restocked before analyst clearance.`,
          remediation_action:
            'Place retroactive QC hold on inventory lot and review operator override authorization.',
          source_request: matched.request,
        });
        continue;
      }

      cleanIds.push(stock.stock_event_id);
      continue;
    }

    // Case 4: Approved return, but zero stock ever arrived at the warehouse (Ghost Return)
    if (
      stock.wms_status === 'no_stock_received' ||
      (stock.received_qty === 0 && stock.refund_released)
    ) {
      byType.approved_missing_stock += 1;
      findings.push({
        finding_id: `ghost_${stock.stock_event_id}`,
        stock_event_id: stock.stock_event_id,
        rma_id: matched.request_id,
        bypass_type: 'approved_missing_stock',
        bypass_label: GHOST_BYPASS_LABELS.approved_missing_stock,
        severity: exposure >= 300 ? 'high' : 'medium',
        fraud_decision_action: 'approve',
        fraud_risk_score: matched.risk_score,
        wms_status: stock.wms_status,
        warehouse_id: stock.warehouse_id,
        sku: stock.sku,
        item_name: stock.item_name,
        expected_qty: expectedQty,
        received_qty: stock.received_qty,
        exposure_value: exposure,
        operator_id: stock.operator_id,
        refund_released: stock.refund_released,
        detected_at: ranAt,
        summary: `Return ${matched.request_id} was approved${stock.refund_released ? ' & refunded' : ''}, but ${stock.warehouse_id} recorded 0 units received (${WMS_STATUS_LABELS[stock.wms_status]}).`,
        remediation_action:
          'Open carrier FTID/empty-parcel claim and flag customer account for instant-refund revocation.',
        source_request: matched.request,
      });
      continue;
    }

    // Case 5: Quantity shortage / partial receipt mismatch on approved return
    if (stock.wms_status === 'quantity_shortage' || stock.received_qty < expectedQty) {
      const missingUnits = Math.max(1, expectedQty - stock.received_qty);
      const missingExposure = round2(missingUnits * Math.max(0, stock.unit_value));
      byType.quantity_mismatch += 1;
      findings.push({
        finding_id: `ghost_${stock.stock_event_id}`,
        stock_event_id: stock.stock_event_id,
        rma_id: matched.request_id,
        bypass_type: 'quantity_mismatch',
        bypass_label: GHOST_BYPASS_LABELS.quantity_mismatch,
        severity: missingExposure >= 250 ? 'high' : 'medium',
        fraud_decision_action: 'approve',
        fraud_risk_score: matched.risk_score,
        wms_status: stock.wms_status,
        warehouse_id: stock.warehouse_id,
        sku: stock.sku,
        item_name: stock.item_name,
        expected_qty: expectedQty,
        received_qty: stock.received_qty,
        exposure_value: missingExposure,
        operator_id: stock.operator_id,
        refund_released: stock.refund_released,
        detected_at: ranAt,
        summary: `Approved return ${matched.request_id} expected ${expectedQty} units at ${stock.warehouse_id} but only ${stock.received_qty} entered stock (${missingUnits} missing).`,
        remediation_action:
          'Verify pack-slip weight scan and debit missing SKU value from refund settlement.',
        source_request: matched.request,
      });
      continue;
    }

    cleanIds.push(stock.stock_event_id);
  }

  findings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.exposure_value - a.exposure_value;
  });

  const totalGhostExposure = round2(
    findings.reduce((sum, f) => sum + f.exposure_value, 0)
  );

  return {
    run_id: `rec_${String(runNumber).padStart(3, '0')}_${Date.now().toString(36)}`,
    run_number: runNumber,
    ran_at: ranAt,
    processed_returns_checked: outcomeMap.size,
    warehouse_updates_checked: stockUpdates.length,
    matched_clean_count: cleanIds.length,
    ghost_findings: findings,
    total_ghost_exposure: totalGhostExposure,
    by_type: byType,
    clean_stock_event_ids: cleanIds,
  };
}

/**
 * Generates an initial realistic batch of WMS warehouse stock updates anchored
 * to current processed returns (mixing clean dock reconciliations with active
 * Ghost Return bypass scenarios).
 */
export function buildInitialWarehouseStockFeed(
  outcomes: ProcessedReturnOutcome[],
  now: Date = new Date()
): WarehouseStockUpdate[] {
  const isoMinus = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();
  const updates: WarehouseStockUpdate[] = [];

  const denied = outcomes.filter((o) => o.action === 'deny');
  const review = outcomes.filter((o) => o.action === 'manual_review');
  const approved = outcomes.filter((o) => o.action === 'approve');

  // 1. Critical Ghost Return: Denied high-value return manually restocked at dock
  if (denied[0]) {
    const item = denied[0].request.items[0];
    updates.push({
      stock_event_id: 'WMS-STK-8801',
      warehouse_id: 'WH-EWR-02',
      rma_id: denied[0].request_id,
      sku: item?.sku ?? 'LAP-9',
      item_name: item?.name ?? 'Returned High-Value Item',
      expected_qty: getExpectedQty(denied[0].request),
      received_qty: getExpectedQty(denied[0].request),
      unit_value: item?.unit_price ?? denied[0].total_value,
      wms_status: 'manual_override_restock',
      operator_id: 'WMS-OP-214',
      refund_released: true,
      updated_at: isoMinus(14),
      notes: 'Dock supervisor overrode RMA block and pushed SKU back into sellable bin A-14.',
    });
  }

  // 2. Clean Match: Denied return properly rejected at receiving dock
  if (denied[1]) {
    const item = denied[1].request.items[0];
    updates.push({
      stock_event_id: 'WMS-STK-8802',
      warehouse_id: 'WH-DAL-01',
      rma_id: denied[1].request_id,
      sku: item?.sku ?? 'JWL-09',
      item_name: item?.name ?? 'Flagged Return Item',
      expected_qty: getExpectedQty(denied[1].request),
      received_qty: 0,
      unit_value: item?.unit_price ?? denied[1].total_value,
      wms_status: 'rejected_at_dock',
      operator_id: 'WMS-OP-108',
      refund_released: false,
      updated_at: isoMinus(11),
      notes: 'RMA denial honored at dock intake; parcel routed to Loss Prevention cage.',
    });
  }

  // 3. High-Risk Ghost Return: Manual Review QC hold bypassed & restocked
  if (review[0]) {
    const item = review[0].request.items[0];
    updates.push({
      stock_event_id: 'WMS-STK-8803',
      warehouse_id: 'WH-LAX-03',
      rma_id: review[0].request_id,
      sku: item?.sku ?? 'DRS-2',
      item_name: item?.name ?? 'Apparel Return Item',
      expected_qty: getExpectedQty(review[0].request),
      received_qty: getExpectedQty(review[0].request),
      unit_value: item?.unit_price ?? review[0].total_value,
      wms_status: 'restocked',
      operator_id: 'WMS-OP-309',
      refund_released: true,
      updated_at: isoMinus(8),
      notes: 'Stock returned to active pick bin before fraud analyst cleared manual_review hold.',
    });
  }

  // 4. Clean Match: Approved return received and restocked with matching quantity
  if (approved[0]) {
    const item = approved[0].request.items[0];
    updates.push({
      stock_event_id: 'WMS-STK-8804',
      warehouse_id: 'WH-SEA-01',
      rma_id: approved[0].request_id,
      sku: item?.sku ?? 'KB-100',
      item_name: item?.name ?? 'Approved Return Item',
      expected_qty: getExpectedQty(approved[0].request),
      received_qty: getExpectedQty(approved[0].request),
      unit_value: item?.unit_price ?? approved[0].total_value,
      wms_status: 'restocked',
      operator_id: 'WMS-OP-112',
      refund_released: true,
      updated_at: isoMinus(5),
      notes: 'Barcode verified and restocked cleanly into primary inventory.',
    });
  }

  // 5. Critical Unscored Ghost Return: Warehouse restock + credit with ZERO fraud decision
  updates.push({
    stock_event_id: 'WMS-STK-8805',
    warehouse_id: 'WH-CHI-04',
    rma_id: 'RMA-GHOST-4410',
    sku: 'EL-CAM-905',
    item_name: 'Cinema 4K Camera Kit',
    expected_qty: 1,
    received_qty: 1,
    unit_value: 1450.0,
    wms_status: 'manual_override_restock',
    operator_id: 'WMS-OP-774',
    refund_released: true,
    updated_at: isoMinus(2),
    notes: 'Direct ERP stock credit logged with no corresponding fraud agent scoring event.',
  });

  return updates;
}

/**
 * Generates an incremental warehouse stock update on each periodic sweep cycle,
 * reacting to live outcomes in the Event Hub / Queue to surface newly bypassed
 * Ghost Returns or clean dock reconciliations.
 */
export function generatePeriodicWarehouseStockUpdate(
  outcomes: ProcessedReturnOutcome[],
  cycleNumber: number,
  existingRmaIds: Set<string>,
  now: Date = new Date()
): WarehouseStockUpdate {
  const idSuffix = `${String(cycleNumber).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  const stockEventId = `WMS-STK-${9000 + cycleNumber}`;
  const slot = cycleNumber % 5;

  // Prefer newly ingested outcomes that do not yet have a stock update
  const unseen = outcomes.filter((o) => !existingRmaIds.has(normalizeId(o.request_id)));
  const pool = unseen.length > 0 ? unseen : outcomes;

  if (slot === 1) {
    // Denied return silently restocked at dock
    const target = pool.find((o) => o.action === 'deny') ?? pool[0];
    if (target) {
      const item = target.request.items[0];
      return {
        stock_event_id: stockEventId,
        warehouse_id: 'WH-EWR-02',
        rma_id: target.request_id,
        sku: item?.sku ?? 'SKU-DENY',
        item_name: item?.name ?? 'Denied Return SKU',
        expected_qty: getExpectedQty(target.request),
        received_qty: getExpectedQty(target.request),
        unit_value: item?.unit_price ?? target.total_value,
        wms_status: 'manual_override_restock',
        operator_id: 'WMS-OP-418',
        refund_released: true,
        updated_at: now.toISOString(),
        notes: 'Periodic WMS sync detected manual restock override on denied RMA.',
      };
    }
  }

  if (slot === 2) {
    // Approved return with zero physical stock received (Ghost Return)
    const target = pool.find((o) => o.action === 'approve') ?? pool[0];
    if (target) {
      const item = target.request.items[0];
      return {
        stock_event_id: stockEventId,
        warehouse_id: 'WH-ATL-05',
        rma_id: target.request_id,
        sku: item?.sku ?? 'SKU-APR',
        item_name: item?.name ?? 'Approved Return SKU',
        expected_qty: getExpectedQty(target.request),
        received_qty: 0,
        unit_value: item?.unit_price ?? target.total_value,
        wms_status: 'no_stock_received',
        operator_id: 'WMS-AUTO-SYNC',
        refund_released: true,
        updated_at: now.toISOString(),
        notes: 'Instant refund settled, but receiving window closed with zero warehouse stock delta.',
      };
    }
  }

  if (slot === 3) {
    // Unscored Ghost Return that bypassed the fraud engine entirely
    return {
      stock_event_id: stockEventId,
      warehouse_id: 'WH-DAL-01',
      rma_id: `RMA-GHOST-${idSuffix}`,
      sku: 'EL-GPU-790',
      item_name: 'Workstation Graphics Accelerator',
      expected_qty: 1,
      received_qty: 1,
      unit_value: 899.0,
      wms_status: 'manual_override_restock',
      operator_id: 'WMS-OP-502',
      refund_released: true,
      updated_at: now.toISOString(),
      notes: 'Warehouse restock & ERP refund posted without any Return Fraud Agent decision ID.',
    };
  }

  if (slot === 4) {
    // Clean QC hold or rejection at dock (no bypass)
    const target = pool.find((o) => o.action === 'manual_review' || o.action === 'deny') ?? pool[0];
    if (target) {
      const item = target.request.items[0];
      const isDeny = target.action === 'deny';
      return {
        stock_event_id: stockEventId,
        warehouse_id: 'WH-ORD-02',
        rma_id: target.request_id,
        sku: item?.sku ?? 'SKU-HOLD',
        item_name: item?.name ?? 'Held Return SKU',
        expected_qty: getExpectedQty(target.request),
        received_qty: 0,
        unit_value: item?.unit_price ?? target.total_value,
        wms_status: isDeny ? 'rejected_at_dock' : 'qc_hold',
        operator_id: 'WMS-OP-119',
        refund_released: false,
        updated_at: now.toISOString(),
        notes: isDeny
          ? 'Dock rejected denied RMA as instructed by fraud decision gate.'
          : 'Parcel held in QC quarantine pending fraud analyst sign-off.',
      };
    }
  }

  // slot === 0: Manual review hold bypassed at warehouse dock
  const reviewTarget = pool.find((o) => o.action === 'manual_review') ?? pool[0];
  if (reviewTarget) {
    const item = reviewTarget.request.items[0];
    return {
      stock_event_id: stockEventId,
      warehouse_id: 'WH-LAX-03',
      rma_id: reviewTarget.request_id,
      sku: item?.sku ?? 'SKU-REV',
      item_name: item?.name ?? 'Review-Held Return SKU',
      expected_qty: getExpectedQty(reviewTarget.request),
      received_qty: getExpectedQty(reviewTarget.request),
      unit_value: item?.unit_price ?? reviewTarget.total_value,
      wms_status: 'restocked',
      operator_id: 'WMS-OP-621',
      refund_released: true,
      updated_at: now.toISOString(),
      notes: 'Warehouse putaway cleared review-held SKU and triggered automated refund.',
    };
  }

  return {
    stock_event_id: stockEventId,
    warehouse_id: 'WH-CHI-04',
    rma_id: `RMA-GHOST-${idSuffix}`,
    sku: 'JWL-410',
    item_name: 'Luxury Chrono Watch',
    expected_qty: 1,
    received_qty: 1,
    unit_value: 1120.0,
    wms_status: 'manual_override_restock',
    operator_id: 'WMS-OP-774',
    refund_released: true,
    updated_at: now.toISOString(),
    notes: 'Unscored warehouse stock credit bypassing fraud evaluation pipeline.',
  };
}

/**
 * Converts a Ghost Return finding into a canonical ReturnRequest so an operator
 * can escalate even an unscored warehouse bypass directly into the Review Queue.
 */
export function buildGhostReturnRequestForQueue(finding: GhostReturnFinding): ReturnRequest {
  if (finding.source_request) {
    return {
      ...finding.source_request,
      priority: 'high',
      employee_override_flag: true,
      unmatched_purchase_record:
        finding.source_request.unmatched_purchase_record ||
        finding.bypass_type === 'unscored_warehouse_restock',
      empty_box_confirmed:
        finding.source_request.empty_box_confirmed ||
        finding.bypass_type === 'approved_missing_stock',
    };
  }

  const nowIso = finding.detected_at;
  const orderIso = new Date(Date.now() - 5 * 86_400_000).toISOString();

  return {
    request_id: finding.rma_id,
    priority: 'high',
    region: finding.warehouse_id.includes('DAL')
      ? 'South'
      : finding.warehouse_id.includes('CHI')
        ? 'Midwest'
        : finding.warehouse_id.includes('LAX')
          ? 'West'
          : 'Northeast',
    customer: {
      customer_id: `GHOST-${finding.operator_id}`,
      email: `${finding.operator_id.toLowerCase()}@wms-bypass.internal`,
      account_created: orderIso,
      lifetime_orders: 1,
      lifetime_returns: 1,
      prior_fraud_flags: 1,
      loyalty_tier: 'standard',
    },
    items: [
      {
        sku: finding.sku,
        name: finding.item_name,
        category: 'electronics',
        unit_price: round2(finding.exposure_value / Math.max(1, finding.expected_qty)),
        quantity: Math.max(1, finding.expected_qty),
      },
    ],
    order_date: orderIso,
    return_date: nowIso,
    reason:
      finding.bypass_type === 'approved_missing_stock' ? 'empty_box' : 'forged_receipt',
    opened: true,
    original_packaging: false,
    return_store_id: finding.warehouse_id,
    unmatched_purchase_record: finding.bypass_type === 'unscored_warehouse_restock',
    empty_box_confirmed: finding.bypass_type === 'approved_missing_stock',
    employee_override_flag: true,
    manager_override_flag: finding.wms_status === 'manual_override_restock',
  };
}
