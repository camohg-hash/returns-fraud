import { sessionAuthHeader } from '../workspaceApi';
import { toast } from '../toast';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import type { ReturnRequest } from '../engine/models';
import { formatCurrency } from '../engine/agent';
import { DEMO_DATA_ENABLED } from '../engine/sampleData';
import {
  GHOST_BYPASS_LABELS,
  WMS_STATUS_LABELS,
  buildGhostReturnRequestForQueue,
  buildInitialWarehouseStockFeed,
  reconcileGhostReturns,
} from '../engine/ghostReturns';
import type {
  GhostReturnBypassType,
  GhostReturnFinding,
  ProcessedReturnOutcome,
  WarehouseStockUpdate,
} from '../engine/ghostReturns';

interface GhostReturnMonitorProps {
  outcomes: ProcessedReturnOutcome[];
  onPushToQueue: (request: ReturnRequest) => void;
  onInspectInQueue?: (requestId: string) => void;
}

const INTERVAL_OPTIONS_SEC = [5, 15, 30, 60] as const;

export function GhostReturnMonitor({
  outcomes,
  onPushToQueue,
  onInspectInQueue,
}: GhostReturnMonitorProps) {
  const outcomesRef = useRef<ProcessedReturnOutcome[]>(outcomes);
  outcomesRef.current = outcomes;

  // GHOST-01: stock updates come only from the client's warehouse system (POST /api/v1/warehouse/stock-updates).
  // Nothing is invented. If nothing has arrived and demo data is on, a fixed demo set is shown with a clear label.
  const [realUpdates, setRealUpdates] = useState<WarehouseStockUpdate[]>([]);
  const [feedState, setFeedState] = useState<'loading' | 'ready' | 'error'>('loading');
  const demoUpdates = useMemo(
    () => (DEMO_DATA_ENABLED ? buildInitialWarehouseStockFeed(outcomes) : []),
    // The demo set is built once from the first outcomes and then stays fixed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const usingDemo = realUpdates.length === 0 && demoUpdates.length > 0;
  const stockUpdates = usingDemo ? demoUpdates : realUpdates;
  const [serviceRunning, setServiceRunning] = useState(true);
  const [intervalSec, setIntervalSec] = useState<number>(15);
  const [secondsToNextSweep, setSecondsToNextSweep] = useState<number>(15);
  const [sweepCount, setSweepCount] = useState<number>(1);
  const [lastSweepAt, setLastSweepAt] = useState<string>(() => new Date().toISOString());

  const [activeTab, setActiveTab] = useState<'alerts' | 'stock_feed'>('alerts');
  const [bypassFilter, setBypassFilter] = useState<GhostReturnBypassType | 'all'>('all');
  const [acknowledgedIds, setAcknowledgedIds] = useState<Record<string, boolean>>({});
  const [escalatedIds, setEscalatedIds] = useState<Record<string, boolean>>({});
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);

  const loadWarehouseUpdates = useCallback(async () => {
    try {
      const res = await fetch('/api/console/try', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader() },
        body: JSON.stringify({ method: 'GET', path: '/api/v1/warehouse/stock-updates?limit=500', sourceHeader: 'ghost-monitor' }),
      });
      const json = (await res.json().catch(() => ({}))) as { updates?: WarehouseStockUpdate[] };
      if (!res.ok) {
        setFeedState('error');
        return;
      }
      setRealUpdates(Array.isArray(json.updates) ? json.updates : []);
      setFeedState('ready');
    } catch {
      setFeedState('error');
    }
  }, []);

  useEffect(() => {
    void loadWarehouseUpdates();
  }, [loadWarehouseUpdates]);

  const runReconciliationSweep = useCallback(
    (refetch: boolean) => {
      const now = new Date();
      if (refetch) void loadWarehouseUpdates();
      setSweepCount((c) => c + 1);
      setLastSweepAt(now.toISOString());
      setSecondsToNextSweep(intervalSec);
    },
    [intervalSec, loadWarehouseUpdates]
  );

  // Periodic background reconciliation ticker
  useEffect(() => {
    if (!serviceRunning) return;
    setSecondsToNextSweep(intervalSec);

    const timer = window.setInterval(() => {
      setSecondsToNextSweep((prev) => {
        if (prev <= 1) {
          runReconciliationSweep(true);
          return intervalSec;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [serviceRunning, intervalSec, runReconciliationSweep]);

  const report = useMemo(
    () => reconcileGhostReturns(outcomes, stockUpdates, sweepCount, lastSweepAt),
    [outcomes, stockUpdates, sweepCount, lastSweepAt]
  );

  const cleanStockIdSet = useMemo(
    () => new Set(report.clean_stock_event_ids),
    [report.clean_stock_event_ids]
  );

  const filteredFindings = useMemo(() => {
    if (bypassFilter === 'all') return report.ghost_findings;
    return report.ghost_findings.filter((f) => f.bypass_type === bypassFilter);
  }, [report.ghost_findings, bypassFilter]);

  const activeFindingsCount = useMemo(
    () => report.ghost_findings.filter((f) => !acknowledgedIds[f.finding_id]).length,
    [report.ghost_findings, acknowledgedIds]
  );

  const criticalFindingsCount = useMemo(
    () =>
      report.ghost_findings.filter(
        (f) => f.severity === 'critical' && !acknowledgedIds[f.finding_id]
      ).length,
    [report.ghost_findings, acknowledgedIds]
  );

  const activeExposure = useMemo(
    () =>
      report.ghost_findings
        .filter((f) => !acknowledgedIds[f.finding_id])
        .reduce((sum, f) => sum + f.exposure_value, 0),
    [report.ghost_findings, acknowledgedIds]
  );

  const selectedFinding = useMemo(() => {
    if (filteredFindings.length === 0) return null;
    return (
      filteredFindings.find((f) => f.finding_id === selectedFindingId) ??
      filteredFindings[0]
    );
  }, [filteredFindings, selectedFindingId]);

  const handleEscalate = (finding: GhostReturnFinding) => {
    toast.success('Sent to the review queue');
    if (finding.source_request && onInspectInQueue) {
      onPushToQueue(buildGhostReturnRequestForQueue(finding));
      setEscalatedIds((prev) => ({ ...prev, [finding.finding_id]: true }));
      onInspectInQueue(finding.rma_id);
      return;
    }
    const req = buildGhostReturnRequestForQueue(finding);
    onPushToQueue(req);
    setEscalatedIds((prev) => ({ ...prev, [finding.finding_id]: true }));
  };

  const handleReset = () => {
    toast.info('Acknowledgements cleared');
    setAcknowledgedIds({});
    setEscalatedIds({});
    setBypassFilter('all');
    setSelectedFindingId(null);
    setSweepCount(1);
    setLastSweepAt(new Date().toISOString());
    setSecondsToNextSweep(intervalSec);
  };

  const severityTone = (severity: GhostReturnFinding['severity']) => {
    if (severity === 'critical') return 'text-red-400';
    if (severity === 'high') return 'text-amber-400';
    return 'text-neutral-300';
  };

  return (
    <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
      {/* Service Header & Controls */}
      <div className="px-5 py-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-white">
              Ghost Return Reconciliation Service
            </h3>
            <span className="text-neutral-700" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-neutral-300">
              {serviceRunning && (
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400"
                  aria-hidden="true"
                />
              )}
              <span>
                {serviceRunning
                  ? `Active · Next sweep in ${secondsToNextSweep}s`
                  : 'Paused'}
              </span>
            </span>
          </div>
          <p className="text-xs text-neutral-400 max-w-3xl">
            Periodically compares processed fraud decisions from the Event Hub and Review Queue against Warehouse Management System (WMS) stock updates to flag Ghost Returns where fraud controls were bypassed.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="sr-only" htmlFor="ghost-sweep-interval">
            Reconciliation interval
          </label>
          <select
            id="ghost-sweep-interval"
            value={intervalSec}
            onChange={(e) => {
              const next = Number(e.target.value);
              setIntervalSec(next);
              setSecondsToNextSweep(next);
            }}
            className="h-8 px-2.5 text-xs font-mono bg-black border border-neutral-800 rounded-md text-neutral-200 focus:outline-none focus:border-neutral-600 cursor-pointer"
          >
            {INTERVAL_OPTIONS_SEC.map((sec) => (
              <option key={sec} value={sec}>
                Every {sec}s
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setServiceRunning((prev) => !prev)}
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {serviceRunning ? (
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

          <button
            type="button"
            onClick={() => runReconciliationSweep(true)}
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Plus size={12} aria-hidden="true" />
            <span>Fetch from warehouse</span>
          </button>

          <button
            type="button"
            onClick={() => runReconciliationSweep(false)}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>Run Sweep Now</span>
          </button>

          <button
            type="button"
            onClick={handleReset}
            title="Clear acknowledgements"
            aria-label="Clear acknowledgements"
            className="h-8 px-2 text-neutral-400 hover:text-white bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 cursor-pointer transition-colors"
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {usingDemo && (
        <div role="note" className="px-5 py-2.5 text-xs bg-amber-500/10 text-amber-300 border-y border-amber-500/30">
          DEMONSTRATION DATA. No warehouse system is connected. The stock lines below are a fixed sample, not real warehouse activity.
          Connect your warehouse by sending updates to <span className="font-mono">POST /api/v1/warehouse/stock-updates</span>.
        </div>
      )}
      {!usingDemo && realUpdates.length === 0 && (
        <div role="note" className="px-5 py-2.5 text-xs bg-neutral-900 text-neutral-300 border-y border-neutral-800">
          {feedState === 'error'
            ? 'Could not load warehouse updates from the server.'
            : feedState === 'loading'
              ? 'Loading warehouse updates…'
              : 'No warehouse updates received yet. Send stock updates from your warehouse system to POST /api/v1/warehouse/stock-updates and they will be checked here.'}
        </div>
      )}

      {/* 4-Column Flat KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-neutral-800 text-xs">
        <div className="p-4">
          <div className="text-neutral-400">Open Ghost Returns</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={`font-mono text-base font-semibold tabular-nums ${
                activeFindingsCount > 0 ? 'text-red-400' : 'text-emerald-400'
              }`}
            >
              {activeFindingsCount} detected
            </span>
            {criticalFindingsCount > 0 && (
              <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                ({criticalFindingsCount} critical)
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
            {report.by_type.denied_restocked_bypass} denied bypass ·{' '}
            {report.by_type.unscored_warehouse_restock} unscored
          </div>
        </div>

        <div className="p-4">
          <div className="text-neutral-400">Bypassed Exposure</div>
          <div className="mt-1 font-mono text-base font-semibold text-white tabular-nums">
            {formatCurrency(activeExposure)}
          </div>
          <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
            {formatCurrency(report.total_ghost_exposure)} total ledger discrepancy
          </div>
        </div>

        <div className="p-4">
          <div className="text-neutral-400">Clean WMS Matches</div>
          <div className="mt-1 font-mono text-base font-semibold text-emerald-400 tabular-nums">
            {report.matched_clean_count} / {report.warehouse_updates_checked}
          </div>
          <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
            Against {report.processed_returns_checked} processed return outcomes
          </div>
        </div>

        <div className="p-4">
          <div className="text-neutral-400">Reconciliation Sweeps</div>
          <div className="mt-1 font-mono text-base font-semibold text-white tabular-nums">
            Cycle #{report.run_number}
          </div>
          <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
            Last run {report.ran_at.slice(11, 19)} UTC
          </div>
        </div>
      </div>

      {/* Sub-Navigation Tabs & Bypass Filters */}
      <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-0.5 bg-black border border-neutral-800 rounded-md">
          <button
            type="button"
            onClick={() => setActiveTab('alerts')}
            className={`px-3 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'alerts'
                ? 'bg-white text-black'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            Ghost Return Alerts ({report.ghost_findings.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('stock_feed')}
            className={`px-3 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'stock_feed'
                ? 'bg-white text-black'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            Warehouse Stock Updates ({stockUpdates.length})
          </button>
        </div>

        {activeTab === 'alerts' && (
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'denied_restocked_bypass', label: 'Denied Bypass' },
                { id: 'unscored_warehouse_restock', label: 'Unscored' },
                { id: 'review_hold_bypassed', label: 'Review Bypass' },
                { id: 'approved_missing_stock', label: 'Missing Stock' },
                { id: 'quantity_mismatch', label: 'Qty Shortage' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setBypassFilter(opt.id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  bypassFilter === opt.id
                    ? 'bg-neutral-800 text-white'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Tab 1: Ghost Return Alerts Table + Selected Remediation Panel */}
      {activeTab === 'alerts' ? (
        filteredFindings.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-2">
            <p className="text-xs text-neutral-300 font-medium">
              No Ghost Return bypasses detected in this filter view.
            </p>
            <p className="text-xs text-neutral-500">
              All matching warehouse stock updates align with processed fraud decisions. Click{' '}
              <span className="text-neutral-200">Sync WMS Update</span> to test the next warehouse feed cycle.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-neutral-800">
            <div className="overflow-x-auto max-h-[340px]">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-black border-b border-neutral-800 text-[11px] font-medium text-neutral-400">
                  <tr>
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">RMA / SKU</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Bypass Detected</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Fraud Decision vs. WMS Stock</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Warehouse / Operator</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Exposure</th>
                    <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {filteredFindings.map((finding) => {
                    const isAck = Boolean(acknowledgedIds[finding.finding_id]);
                    const isEscalated = Boolean(escalatedIds[finding.finding_id]);
                    const isSelected = selectedFinding?.finding_id === finding.finding_id;

                    return (
                      <tr
                        key={finding.finding_id}
                        onClick={() => setSelectedFindingId(finding.finding_id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-neutral-900'
                            : 'hover:bg-neutral-900/50'
                        } ${isAck ? 'opacity-55' : ''}`}
                      >
                        <td className="py-2.5 pl-5 pr-3 font-mono">
                          <div className="text-white font-semibold whitespace-nowrap">
                            {finding.rma_id}
                          </div>
                          <div className="text-[11px] text-neutral-500 whitespace-nowrap">
                            {finding.sku} · qty {finding.received_qty}/{finding.expected_qty}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className={`font-medium whitespace-nowrap ${severityTone(finding.severity)}`}>
                            {finding.bypass_label}
                          </div>
                          <div className="text-[11px] text-neutral-500 font-mono">
                            {finding.severity} · {finding.refund_released ? 'refund released' : 'no payout yet'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-neutral-200 whitespace-nowrap font-mono text-[11px]">
                            <span
                              className={
                                finding.fraud_decision_action === 'deny' ||
                                finding.fraud_decision_action === 'unscored'
                                  ? 'text-red-400 font-semibold'
                                  : finding.fraud_decision_action === 'manual_review'
                                    ? 'text-amber-400 font-semibold'
                                    : 'text-emerald-400 font-semibold'
                              }
                            >
                              {finding.fraud_decision_action === 'unscored'
                                ? 'NO FRAUD DECISION'
                                : finding.fraud_decision_action.toUpperCase()}
                            </span>
                            <span className="text-neutral-600 mx-1.5">→</span>
                            <span className="text-neutral-200">
                              {WMS_STATUS_LABELS[finding.wms_status]}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-neutral-300 whitespace-nowrap">
                          <div>{finding.warehouse_id}</div>
                          <div className="text-neutral-500">{finding.operator_id}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                          {formatCurrency(finding.exposure_value)}
                        </td>
                        <td
                          className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setAcknowledgedIds((prev) => ({
                                  ...prev,
                                  [finding.finding_id]: !prev[finding.finding_id],
                                }))
                              }
                              className="px-2 py-1 text-[11px] font-medium text-neutral-300 bg-black border border-neutral-800 rounded-sm hover:text-white hover:border-neutral-600 cursor-pointer transition-colors"
                            >
                              {isAck ? 'Reopen' : 'Ack'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEscalate(finding)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-black bg-white rounded-sm hover:bg-neutral-200 cursor-pointer transition-colors"
                            >
                              {isEscalated ? (
                                <>
                                  <Check size={11} aria-hidden="true" />
                                  <span>In Queue</span>
                                </>
                              ) : (
                                <>
                                  <span>Escalate</span>
                                  <ArrowUpRight size={11} aria-hidden="true" />
                                </>
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Selected Finding Detail & Remediation Bar */}
            {selectedFinding && (
              <div className="px-5 py-3.5 bg-black flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between text-xs">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-white">
                      {selectedFinding.rma_id}
                    </span>
                    <span className="text-neutral-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-neutral-300">{selectedFinding.summary}</span>
                  </div>
                  <div className="text-[11px] text-neutral-400">
                    <span className="text-neutral-200 font-medium">Recommended Remediation: </span>
                    {selectedFinding.remediation_action}
                  </div>
                </div>
                <span className="font-mono text-[11px] text-neutral-500 whitespace-nowrap shrink-0">
                  {selectedFinding.stock_event_id}
                </span>
              </div>
            )}
          </div>
        )
      ) : (
        /* Tab 2: Raw Periodic Warehouse Stock Updates Feed */
        <div className="overflow-x-auto max-h-[380px]">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-black border-b border-neutral-800 text-[11px] font-medium text-neutral-400">
              <tr>
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">WMS Event / Time</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Warehouse</th>
                <th className="py-2.5 px-3 whitespace-nowrap">RMA / SKU</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Qty (Rec/Exp)</th>
                <th className="py-2.5 px-3 whitespace-nowrap">WMS Status</th>
                <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Reconciliation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {stockUpdates.map((stk) => {
                const isClean = cleanStockIdSet.has(stk.stock_event_id);
                return (
                  <tr key={stk.stock_event_id} className="hover:bg-neutral-900/50 transition-colors">
                    <td className="py-2.5 pl-5 pr-3 font-mono whitespace-nowrap">
                      <div className="text-neutral-200">{stk.stock_event_id}</div>
                      <div className="text-[11px] text-neutral-500">
                        {stk.updated_at.slice(11, 19)} UTC
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-neutral-300 whitespace-nowrap">
                      <div>{stk.warehouse_id}</div>
                      <div className="text-neutral-500">{stk.operator_id}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                      <div className="text-white">{stk.rma_id}</div>
                      <div className="text-[11px] text-neutral-500">
                        {stk.sku} · {formatCurrency(stk.unit_value)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-neutral-200 tabular-nums whitespace-nowrap">
                      {stk.received_qty} / {stk.expected_qty}
                    </td>
                    <td className="py-2.5 px-3 text-neutral-300 whitespace-nowrap">
                      <div>{WMS_STATUS_LABELS[stk.wms_status]}</div>
                      <div className="text-[11px] text-neutral-500 truncate max-w-[260px]">
                        {stk.notes}
                      </div>
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[11px] font-semibold whitespace-nowrap">
                      {isClean ? (
                        <span className="text-emerald-400">Clean Match</span>
                      ) : (
                        <span className="text-red-400">Ghost Bypass</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
