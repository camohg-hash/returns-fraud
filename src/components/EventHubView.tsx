import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from '../copyText';
import { subscribeConsoleEvents, sessionAuthHeader } from '../workspaceApi';
import {
  ArrowRight,
  Check,
  Copy,
  Radio,
  Send,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  Decision,
  DecisionAction,
  ReturnRequest,
  RuleConfig,
} from '../engine/models';
import {
  formatCurrency,
  formatDomainLabel,
  formatRefundGateLabel,
} from '../engine/agent';
import {
  REGISTERED_SOURCE_SYSTEMS,
  ReturnEventEnvelope,
  SourceSystemId,
  SystemIngestionStats,
} from '../engine/eventHub';
import type { ProcessedReturnOutcome } from '../engine/ghostReturns';
import { GhostReturnMonitor } from './GhostReturnMonitor';
import { DecisionLabel, RiskRuler } from './RiskRuler';
import { useToast } from '../toast';

interface EventHubViewProps {
  config: RuleConfig;
  processedRows?: Array<{ request: ReturnRequest; decision: Decision }>;
  onPushToQueue: (request: ReturnRequest) => void;
  onInspectInQueue?: (requestId: string) => void;
}

function buildInitialSystemStats(): SystemIngestionStats[] {
  return REGISTERED_SOURCE_SYSTEMS.map((sys) => ({
    id: sys.id,
    name: sys.name,
    category: sys.category,
    event_type: sys.event_type,
    transport: sys.transport,
    description: sys.description,
    events_received: 0,
    approved: 0,
    manual_review: 0,
    denied: 0,
    total_value: 0,
    last_event_at: null,
  }));
}

export function EventHubView({
  config,
  processedRows = [],
  onPushToQueue,
  onInspectInQueue,
}: EventHubViewProps) {
  const [events, setEvents] = useState<ReturnEventEnvelope[]>([]);
  const [systems, setSystems] = useState<SystemIngestionStats[]>(buildInitialSystemStats);
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting'
  );

  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'decision' | 'payload' | 'connect'>('decision');

  const [dispatchingSystem, setDispatchingSystem] = useState<string | null>(null);
  const [dispatchingAll, setDispatchingAll] = useState(false);
  const [dispatchingVelocity, setDispatchingVelocity] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  useToast(errorMsg, 'error');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  useToast(copiedKey ? 'Copied to clipboard' : null, 'success');
  const [pushedId, setPushedId] = useState<string | null>(null);

  const eventSeqRef = useRef(1);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-fraud-agent-host.example.com';

  // Idempotent merge prevents duplicate rows across SSE reconnects or retries
  const mergeIncomingEvent = useCallback((incoming: ReturnEventEnvelope) => {
    setEvents((prev) => {
      if (prev.some((e) => e.event_id === incoming.event_id)) {
        return prev;
      }
      return [incoming, ...prev].slice(0, 250);
    });
    setSelectedEventId((curr) => curr ?? incoming.event_id);
  }, []);

  const callConsoleV1 = useCallback(
    async (
      method: 'GET' | 'POST' | 'DELETE',
      path: string,
      body?: unknown,
      sourceHeader?: string
    ) => {
      return fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
        },
        body: JSON.stringify({ method, path, body, sourceHeader }),
      });
    },
    []
  );

  const syncFromServer = useCallback(async () => {
    try {
      const res = await callConsoleV1('GET', '/api/v1/events?limit=100');
      if (!res.ok) return;
      const data = (await res.json()) as {
        events?: ReturnEventEnvelope[];
        systems?: SystemIngestionStats[];
      };
      if (Array.isArray(data.events)) {
        setEvents(data.events);
        setSelectedEventId((curr) => curr ?? data.events?.[0]?.event_id ?? null);
      }
      if (Array.isArray(data.systems)) {
        setSystems(data.systems);
      }
    } catch {
      // keep existing state on transient error
    }
  }, [callConsoleV1]);

  // Live Server-Sent Events (SSE) subscription with auto-reconnect state sync
  useEffect(() => {
    let closed = false;
    const onInit = (ev: MessageEvent) => {
      if (closed) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          events?: ReturnEventEnvelope[];
          systems?: SystemIngestionStats[];
        };
        if (Array.isArray(parsed.events)) {
          setEvents(parsed.events);
          setSelectedEventId((curr) => curr ?? parsed.events?.[0]?.event_id ?? null);
        }
        if (Array.isArray(parsed.systems)) {
          setSystems(parsed.systems);
        }
        setStreamStatus('live');
      } catch {
        // ignore malformed frame
      }
    };

    const onScored = (ev: MessageEvent) => {
      if (closed) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          event?: ReturnEventEnvelope;
          systems?: SystemIngestionStats[];
        };
        if (parsed.event) {
          mergeIncomingEvent(parsed.event);
        }
        if (Array.isArray(parsed.systems)) {
          setSystems(parsed.systems);
        }
      } catch {
        // ignore malformed frame
      }
    };

    const onCleared = (ev: MessageEvent) => {
      if (closed) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          systems?: SystemIngestionStats[];
        };
        setEvents([]);
        setSelectedEventId(null);
        if (Array.isArray(parsed.systems)) {
          setSystems(parsed.systems);
        }
      } catch {
        setEvents([]);
        setSelectedEventId(null);
      }
    };

    const unsubscribe = subscribeConsoleEvents({
      listeners: {
        init: onInit,
        'return_event:scored': onScored,
        'events:cleared': onCleared,
      },
      onOpen: () => {
        if (!closed) setStreamStatus('live');
      },
      onError: () => {
        if (!closed) setStreamStatus('reconnecting');
      },
    });

    return () => {
      closed = true;
      unsubscribe();
    };
  }, [mergeIncomingEvent]);

  const makeUniquePayload = (systemId: SourceSystemId): Record<string, unknown> => {
    const sys = REGISTERED_SOURCE_SYSTEMS.find((s) => s.id === systemId)!;
    const seq = eventSeqRef.current++;
    const cloned = JSON.parse(JSON.stringify(sys.sampleEventPayload)) as Record<string, unknown>;
    const suffix = `-${String(seq).padStart(2, '0')}`;

    if (systemId === 'shopify' && cloned.return && typeof cloned.return === 'object') {
      (cloned.return as Record<string, unknown>).name = `SHP-9042${suffix}`;
    } else if (systemId === 'loop') {
      cloned.rma_id = `LOOP-7721${suffix}`;
    } else if (systemId === 'narvar') {
      cloned.rma_number = `NRV-5109${suffix}`;
    } else if (systemId === 'returnly') {
      cloned.rma_code = `AFT-3190${suffix}`;
    } else if (systemId === 'erp_wms') {
      cloned.request_id = `ERP-8801${suffix}`;
    } else if (systemId === 'pos_store') {
      cloned.pos_txn_id = `POS-NYC-4492${suffix}`;
    } else if (systemId === 'payment_gateway') {
      cloned.rma_reference = `PAY-DSP-6104${suffix}`;
    } else if (systemId === 'carrier_tracking') {
      cloned.rma_id = `TRK-FTID-9920${suffix}`;
    } else if (systemId === 'gift_card_ledger') {
      const gc = cloned.GiftcardLoad as Record<string, unknown> | undefined;
      if (gc) {
        gc.load_id = `GCL-90412${suffix}`;
        gc.transaction_id = `TXN-774920${suffix}`;
        gc.card_number = `GC-8841-${String(1000 + (seq % 8999))}`;
        gc.load_timestamp = new Date().toISOString();
      }
    }
    return cloned;
  };

  const handleSendSingleSystemEvent = async (systemId: SourceSystemId) => {
    const sys = REGISTERED_SOURCE_SYSTEMS.find((s) => s.id === systemId);
    if (!sys) return;
    setDispatchingSystem(systemId);
    setErrorMsg(null);
    try {
      const payload = makeUniquePayload(systemId);
      const res = await callConsoleV1(
        'POST',
        '/api/v1/events',
        {
          source_system: sys.id,
          event_type: sys.event_type,
          payload,
          config,
        },
        sys.id
      );
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data?.error || `Failed to ingest ${sys.name} event.`);
        return;
      }
      if (data?.event) {
        mergeIncomingEvent(data.event as ReturnEventEnvelope);
        setSelectedEventId((data.event as ReturnEventEnvelope).event_id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error sending event.');
    } finally {
      setDispatchingSystem(null);
    }
  };

  const handleDispatchAllSystems = async () => {
    setDispatchingAll(true);
    setErrorMsg(null);
    try {
      const batchEvents = REGISTERED_SOURCE_SYSTEMS.map((sys) => ({
        source_system: sys.id,
        event_type: sys.event_type,
        payload: makeUniquePayload(sys.id),
      }));

      const res = await callConsoleV1(
        'POST',
        '/api/v1/events/batch',
        {
          events: batchEvents,
          config,
        },
        'event-hub-batch'
      );
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data?.error || 'Failed to dispatch multi-system event batch.');
        return;
      }
      if (Array.isArray(data.events) && data.events.length > 0) {
        const last = data.events[data.events.length - 1] as ReturnEventEnvelope;
        setSelectedEventId(last.event_id);
      }
      await syncFromServer();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch event dispatch failed.');
    } finally {
      setDispatchingAll(false);
    }
  };

  const handleCrossSystemVelocityBurst = async () => {
    setDispatchingVelocity(true);
    setErrorMsg(null);
    try {
      const now = new Date();
      const orderDate = new Date(now.getTime() - 4 * 86_400_000).toISOString();
      const returnDate = now.toISOString();
      const seq = eventSeqRef.current++;
      const sharedEmail = `omni.shopper.${seq}@example.com`;
      const sharedCustId = `OMNI-${100 + seq}`;

      const omniEvents = [
        {
          source_system: 'shopify',
          event_type: 'returns/request',
          payload: {
            request_id: `OMNI-SHP-${seq}A`,
            customer: {
              customer_id: sharedCustId,
              email: sharedEmail,
              account_created: '2025-02-01T00:00:00Z',
              lifetime_orders: 14,
              lifetime_returns: 2,
              prior_fraud_flags: 0,
            },
            items: [{ sku: 'EL-101', name: 'Wireless Mechanical Keyboard', category: 'electronics', unit_price: 210 }],
            order_date: orderDate,
            return_date: returnDate,
            reason: 'changed_mind',
            opened: false,
            original_packaging: true,
          },
        },
        {
          source_system: 'pos_store',
          event_type: 'pos.boris.return_initiated',
          payload: {
            request_id: `OMNI-POS-${seq}B`,
            customer: {
              customer_id: sharedCustId,
              email: sharedEmail,
              account_created: '2025-02-01T00:00:00Z',
              lifetime_orders: 14,
              lifetime_returns: 3,
              prior_fraud_flags: 0,
            },
            items: [{ sku: 'AP-210', name: 'Merino Knit Jacket', category: 'apparel', unit_price: 295 }],
            order_date: orderDate,
            return_date: returnDate,
            reason: 'wrong_size',
            opened: true,
            original_packaging: true,
          },
        },
        {
          source_system: 'loop',
          event_type: 'return.created',
          payload: {
            request_id: `OMNI-LOOP-${seq}C`,
            customer: {
              customer_id: sharedCustId,
              email: sharedEmail,
              account_created: '2025-02-01T00:00:00Z',
              lifetime_orders: 14,
              lifetime_returns: 4,
              prior_fraud_flags: 0,
            },
            items: [{ sku: 'EL-404', name: 'Studio Reference Headphones', category: 'electronics', unit_price: 380 }],
            order_date: orderDate,
            return_date: returnDate,
            reason: 'defective',
            opened: true,
            original_packaging: false,
          },
        },
        {
          source_system: 'carrier_tracking',
          event_type: 'carrier.return_parcel.scan',
          payload: {
            request_id: `OMNI-TRK-${seq}D`,
            customer: {
              customer_id: sharedCustId,
              email: sharedEmail,
              account_created: '2025-02-01T00:00:00Z',
              lifetime_orders: 14,
              lifetime_returns: 5,
              prior_fraud_flags: 0,
            },
            items: [{ sku: 'EL-510', name: 'Portable SSD 4TB', category: 'electronics', unit_price: 420 }],
            order_date: orderDate,
            return_date: returnDate,
            reason: 'defective',
            opened: true,
            original_packaging: true,
            carrier_weight_discrepancy_pct: 68,
            ftid_scan_anomaly: true,
          },
        },
      ];

      let lastEventId: string | null = null;
      for (const ev of omniEvents) {
        const res = await callConsoleV1(
          'POST',
          '/api/v1/events',
          { ...ev, config },
          ev.source_system
        );
        if (res.ok) {
          const data = await res.json();
          if (data?.event) {
            mergeIncomingEvent(data.event as ReturnEventEnvelope);
            lastEventId = (data.event as ReturnEventEnvelope).event_id;
          }
        }
      }
      if (lastEventId) setSelectedEventId(lastEventId);
      await syncFromServer();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Cross-system velocity test failed.');
    } finally {
      setDispatchingVelocity(false);
    }
  };

  const handleClearEvents = async () => {
    try {
      await callConsoleV1('DELETE', '/api/v1/events');
      setEvents([]);
      setSelectedEventId(null);
      setSystems(buildInitialSystemStats());
    } catch {
      // ignore
    }
  };

  const handleCopy = async (key: string, text: string) => {
    if (await copyText(text, { silent: true })) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } else {
      setCopiedKey(null);
    }
  };

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (sourceFilter !== 'all' && ev.source_system !== sourceFilter) return false;
      if (actionFilter !== 'all' && ev.decision.action !== actionFilter) return false;
      return true;
    });
  }, [events, sourceFilter, actionFilter]);

  const selectedEvent = useMemo(() => {
    if (!filteredEvents.length) return null;
    return (
      filteredEvents.find((e) => e.event_id === selectedEventId) ??
      events.find((e) => e.event_id === selectedEventId) ??
      filteredEvents[0]
    );
  }, [filteredEvents, events, selectedEventId]);

  const reconciliationOutcomes = useMemo<ProcessedReturnOutcome[]>(() => {
    const combined: ProcessedReturnOutcome[] = [];
    for (const row of processedRows) {
      combined.push({
        request_id: row.request.request_id,
        source: 'review_queue',
        action: row.decision.action,
        risk_score: row.decision.risk_score,
        total_value: row.decision.total_value,
        request: row.request,
        decision: row.decision,
      });
    }
    for (const ev of events) {
      combined.push({
        request_id: ev.request_id,
        source: 'event_hub',
        action: ev.decision.action,
        risk_score: ev.decision.risk_score,
        total_value: ev.decision.total_value,
        request: ev.normalized_request,
        decision: ev.decision,
      });
    }
    return combined;
  }, [processedRows, events]);

  const aggregateStats = useMemo(() => {
    const activeSystems = systems.filter((s) => s.events_received > 0).length;
    const totalEvents = events.length;
    const deniedCount = events.filter((e) => e.decision.action === 'deny').length;
    const blockedValue = events
      .filter((e) => e.decision.action !== 'approve')
      .reduce((acc, e) => acc + e.decision.total_value, 0);
    return { activeSystems, totalEvents, deniedCount, blockedValue };
  }, [systems, events]);

  const producerSnippet = useMemo(() => {
    const targetSysId = selectedEvent?.source_system ?? 'shopify';
    const sys =
      REGISTERED_SOURCE_SYSTEMS.find((s) => s.id === targetSysId) ??
      REGISTERED_SOURCE_SYSTEMS[0];
    const body = JSON.stringify(
      {
        source_system: sys.id,
        event_type: sys.event_type,
        event_id: `evt_${sys.id}_2026_001`,
        payload: sys.sampleEventPayload,
      },
      null,
      2
    );
    return `curl -X POST "${origin}/api/v1/events" \\
  -H "Content-Type: application/json" \\
  -H "X-Source-System: ${sys.id}" \\
  -H "Authorization: Bearer \${FRAUD_AGENT_API_KEY}" \\
  -d '${body.replace(/'/g, "'\\''")}'`;
  }, [origin, selectedEvent]);

  return (
    <div className="space-y-6">
      {/* Top Unified Event Ingestion Hub Header */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
        <div className="p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white">
              Unified Multi-System Return Event Hub
            </h2>
            <p className="mt-1 text-xs text-neutral-400 max-w-2xl">
              Every storefront, returns portal, ERP/WMS, retail POS, payment gateway, and carrier feed streams return events into one ingestion endpoint for cross-system correlation and real-time scoring.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleCopy('ingest_url', `${origin}/api/v1/events`)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap cursor-pointer"
            >
              {copiedKey === 'ingest_url' ? (
                <>
                  <Check size={13} className="text-emerald-400" aria-hidden="true" />
                  <span>Copied Endpoint</span>
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  <span className="font-mono">POST /api/v1/events</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={dispatchingVelocity || dispatchingAll}
              onClick={() => void handleCrossSystemVelocityBurst()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
            >
              <Zap size={13} aria-hidden="true" />
              <span>{dispatchingVelocity ? 'Correlating...' : 'Test Cross-System Velocity'}</span>
            </button>

            <button
              type="button"
              disabled={dispatchingAll || dispatchingVelocity}
              onClick={() => void handleDispatchAllSystems()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap cursor-pointer"
            >
              <Send size={13} aria-hidden="true" />
              <span>
                {dispatchingAll
                  ? `Streaming ${systems.length} Systems...`
                  : `Stream All ${systems.length} Systems`}
              </span>
            </button>
          </div>
        </div>

        {/* 4-Column Live Hub KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-neutral-800 text-xs">
          <div className="p-4">
            <div className="text-neutral-400">Connected Source Systems</div>
            <div className="mt-1 font-mono font-semibold text-white tabular-nums">
              {aggregateStats.activeSystems} active / {systems.length} registered
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              OMS · Portals · ERP · POS · Payments · Carriers
            </div>
          </div>

          <div className="p-4">
            <div className="text-neutral-400">Return Events Processed</div>
            <div className="mt-1 font-mono font-semibold text-white tabular-nums">
              {aggregateStats.totalEvents} events
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              SSE Stream: {streamStatus === 'live' ? 'Connected' : streamStatus === 'connecting' ? 'Connecting' : 'Reconnecting'}
            </div>
          </div>

          <div className="p-4">
            <div className="text-neutral-400">Blocked / Denied Events</div>
            <div className="mt-1 font-mono font-semibold text-red-400 tabular-nums">
              {aggregateStats.deniedCount} denied
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              Cross-system velocity linked automatically
            </div>
          </div>

          <div className="p-4">
            <div className="text-neutral-400">Flagged Refund Exposure</div>
            <div className="mt-1 font-mono font-semibold text-white tabular-nums">
              {formatCurrency(aggregateStats.blockedValue)}
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              Held for QC or blocked across all systems
            </div>
          </div>
        </div>
      </section>

      {errorMsg && (
        <div className="px-4 py-3 bg-red-950/60 border border-red-900 rounded-md text-xs font-mono text-red-200">
          {errorMsg}
        </div>
      )}

      {/* Periodic Ghost Return Reconciliation Service */}
      <GhostReturnMonitor
        outcomes={reconciliationOutcomes}
        onPushToQueue={onPushToQueue}
        onInspectInQueue={onInspectInQueue}
      />

      {/* 8 Connected Source Systems Matrix */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-white">
              Source System Connectors ({systems.length})
            </h3>
            <p className="mt-0.5 text-xs text-neutral-400">
              Send a live native return event from any system below to verify normalization, scoring, and SSE broadcast.
            </p>
          </div>
          <span className="text-[11px] font-mono text-neutral-500">
            GET /api/v1/systems · GET /api/v1/events/stream
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 divide-y md:divide-y-0 md:gap-px bg-neutral-800">
          {systems.map((sys) => {
            const isSelectedFilter = sourceFilter === sys.id;
            const isSendingThis = dispatchingSystem === sys.id;
            return (
              <div
                key={sys.id}
                className={`p-4 flex flex-col justify-between gap-3 transition-colors ${
                  isSelectedFilter ? 'bg-neutral-900' : 'bg-neutral-950 hover:bg-neutral-900/50'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSourceFilter((curr) => (curr === sys.id ? 'all' : sys.id))
                      }
                      className="text-left text-xs font-semibold text-white hover:underline cursor-pointer"
                    >
                      {sys.name}
                    </button>
                    <span className="font-mono text-xs font-semibold text-neutral-300 tabular-nums shrink-0">
                      {sys.events_received}
                    </span>
                  </div>
                  <div className="text-[11px] text-neutral-400">
                    {sys.category} · {sys.transport}
                  </div>
                  <div className="font-mono text-[11px] text-neutral-500 truncate">
                    {sys.event_type}
                  </div>
                </div>

                <div className="pt-2 border-t border-neutral-800/80 flex items-center justify-between gap-2">
                  <div className="font-mono text-[11px] text-neutral-400 tabular-nums">
                    <span className="text-emerald-400">{sys.approved}</span>
                    <span className="text-neutral-600"> / </span>
                    <span className="text-amber-400">{sys.manual_review}</span>
                    <span className="text-neutral-600"> / </span>
                    <span className="text-red-400">{sys.denied}</span>
                  </div>

                  <button
                    type="button"
                    disabled={isSendingThis || dispatchingAll}
                    onClick={() => void handleSendSingleSystemEvent(sys.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-neutral-200 bg-black border border-neutral-800 rounded-sm hover:bg-white hover:text-black disabled:opacity-40 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Radio size={11} aria-hidden="true" />
                    <span>{isSendingThis ? 'Sending...' : 'Send Event'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Live Unified Event Stream + Selected Event Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Live Event Feed */}
        <section className="xl:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-white">
                Live Return Event Stream ({filteredEvents.length})
              </h3>
              {sourceFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSourceFilter('all')}
                  className="text-[11px] font-mono text-neutral-400 hover:text-white underline cursor-pointer"
                >
                  Clear system filter ({sourceFilter})
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-0.5 bg-black border border-neutral-800 rounded-md">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'approve', label: 'Approve' },
                    { id: 'manual_review', label: 'Review' },
                    { id: 'deny', label: 'Deny' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActionFilter(tab.id)}
                    className={`px-2 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                      actionFilter === tab.id
                        ? 'bg-white text-black'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {events.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearEvents()}
                  aria-label="Clear event stream"
                  className="p-1.5 text-neutral-400 hover:text-red-400 border border-neutral-800 rounded-md cursor-pointer"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>

          {filteredEvents.length === 0 ? (
            <div className="px-6 py-14 text-center space-y-3">
              <p className="text-xs text-neutral-400">
                Listening on <span className="font-mono text-neutral-200">POST /api/v1/events</span> and <span className="font-mono text-neutral-200">GET /api/v1/events/stream</span>.
              </p>
              <p className="text-xs text-neutral-500 max-w-md mx-auto">
                Click <span className="text-white font-medium">Stream All {systems.length} Systems</span> above or send a live event from any individual system connector to watch return and GiftcardLoad events flow into the Returns Fraud AI Agent in real time.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[540px]">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-black border-b border-neutral-800 text-[11px] font-medium text-neutral-400">
                  <tr>
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Source System</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Request / Event</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Decision</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Risk</th>
                    <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {filteredEvents.map((ev) => {
                    const isSelected = selectedEvent?.event_id === ev.event_id;
                    return (
                      <tr
                        key={ev.event_id}
                        onClick={() => setSelectedEventId(ev.event_id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-neutral-900' : 'hover:bg-neutral-900/50'
                        }`}
                      >
                        <td className="py-2.5 pl-5 pr-3">
                          <div className="font-medium text-white whitespace-nowrap">
                            {ev.source_name}
                          </div>
                          <div className="text-[11px] font-mono text-neutral-500 whitespace-nowrap">
                            {ev.event_type} · {ev.received_at.slice(11, 19)} UTC
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono">
                          <div className="text-neutral-100">{ev.request_id}</div>
                          <div className="text-[11px] text-neutral-500">
                            {ev.normalized_request.customer.email}
                            {ev.cross_system_history_count > 0 && (
                              <span className="text-amber-400">
                                {' '}· +{ev.cross_system_history_count} linked
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <DecisionLabel action={ev.decision.action as DecisionAction} size="sm" />
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                          {ev.decision.risk_score.toFixed(1)}
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-right font-mono text-neutral-300 tabular-nums whitespace-nowrap">
                          {formatCurrency(ev.decision.total_value)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Right: Event Decision & Integration Inspector */}
        <aside className="xl:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-0.5 bg-black border border-neutral-800 rounded-md">
              {(
                [
                  { id: 'decision', label: 'Decision Trace' },
                  { id: 'payload', label: 'Normalized JSON' },
                  { id: 'connect', label: 'System cURL' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInspectorTab(tab.id)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    inspectorTab === tab.id
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {selectedEvent && (
              <button
                type="button"
                onClick={() => {
                  onPushToQueue(selectedEvent.normalized_request);
                  setPushedId(selectedEvent.event_id);
                  window.setTimeout(() => setPushedId(null), 1800);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                {pushedId === selectedEvent.event_id ? (
                  <>
                    <Check size={12} className="text-emerald-400" aria-hidden="true" />
                    <span>Pushed</span>
                  </>
                ) : (
                  <>
                    <span>Push to Queue</span>
                    <ArrowRight size={12} aria-hidden="true" />
                  </>
                )}
              </button>
            )}
          </div>

          {inspectorTab === 'connect' ? (
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">
                  Producer Event Ingestion Snippet
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('producer_curl', producerSnippet)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-neutral-300 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 cursor-pointer"
                >
                  {copiedKey === 'producer_curl' ? (
                    <>
                      <Check size={12} className="text-emerald-400" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} aria-hidden="true" />
                      <span>Copy cURL</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="p-3 bg-black border border-neutral-800 rounded-md font-mono text-[11px] text-neutral-200 leading-relaxed overflow-x-auto max-h-[440px]">
                {producerSnippet}
              </pre>
            </div>
          ) : !selectedEvent ? (
            <div className="p-8 text-center text-xs text-neutral-500">
              Select an ingested return event to inspect its normalized payload, cross-system signals, and refund payout gate.
            </div>
          ) : inspectorTab === 'payload' ? (
            <div className="p-4 space-y-2">
              <div className="text-xs font-mono text-neutral-400">
                {selectedEvent.event_id} · {selectedEvent.source_system}
              </div>
              <pre className="p-3 bg-black border border-neutral-800 rounded-md font-mono text-[11px] text-neutral-200 leading-relaxed overflow-x-auto max-h-[440px]">
                {JSON.stringify(selectedEvent.normalized_request, null, 2)}
              </pre>
            </div>
          ) : (
            <div className="p-4 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-mono text-neutral-500 truncate">
                    {selectedEvent.source_name} · {selectedEvent.latency_ms} ms
                  </div>
                  <div className="mt-1 flex items-center gap-2.5">
                    <span className="font-mono text-sm font-semibold text-white">
                      {selectedEvent.request_id}
                    </span>
                    <DecisionLabel action={selectedEvent.decision.action} size="md" />
                  </div>
                </div>
                <div className="text-right font-mono text-xs text-neutral-300 tabular-nums shrink-0">
                  {formatCurrency(selectedEvent.decision.total_value)}
                </div>
              </div>

              <RiskRuler
                score={selectedEvent.decision.risk_score}
                manualReviewThreshold={config.manualReviewThreshold}
                denyThreshold={config.denyThreshold}
              />

              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                <div className="p-2.5 bg-black border border-neutral-800 rounded-md">
                  <div className="text-[11px] text-neutral-500">Core</div>
                  <div className="mt-0.5 text-white font-semibold">
                    +{selectedEvent.decision.domain_scores.core}
                  </div>
                </div>
                <div className="p-2.5 bg-black border border-neutral-800 rounded-md">
                  <div className="text-[11px] text-neutral-500">Return Abuse</div>
                  <div className="mt-0.5 text-white font-semibold">
                    +{selectedEvent.decision.domain_scores.return_abuse}
                  </div>
                </div>
                <div className="p-2.5 bg-black border border-neutral-800 rounded-md">
                  <div className="text-[11px] text-neutral-500">Refund Fraud</div>
                  <div className="mt-0.5 text-white font-semibold">
                    +{selectedEvent.decision.domain_scores.refund_fraud}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-neutral-400">Refund Payout Gate</span>
                  <span className="font-mono font-medium text-white">
                    {formatRefundGateLabel(selectedEvent.decision.recommended_refund_gate)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-neutral-400">Cross-System Prior Returns</span>
                  <span className="font-mono font-medium text-white tabular-nums">
                    {selectedEvent.cross_system_history_count} correlated
                  </span>
                </div>
              </div>

              <div className="p-3 bg-black border border-neutral-800 rounded-md text-xs">
                <span className="font-semibold text-white">Routing Action: </span>
                <span className="text-neutral-300">{selectedEvent.routing_action}</span>
              </div>

              {(selectedEvent.gift_card_load || selectedEvent.decision.gift_card_load_event) && (() => {
                const gc = selectedEvent.gift_card_load ?? selectedEvent.decision.gift_card_load_event!;
                return (
                  <div className="p-3 bg-black border border-red-500/40 rounded-md space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-white">
                        GiftcardLoad Event
                      </span>
                      {selectedEvent.decision.gift_card_fraud_alert ? (
                        <span className="font-mono text-[11px] font-semibold text-red-400">
                          {selectedEvent.decision.gift_card_fraud_alert.alert_code} ·{' '}
                          {selectedEvent.decision.gift_card_fraud_alert.severity.toUpperCase()}
                        </span>
                      ) : (
                        <span className="font-mono text-[11px] text-neutral-400">
                          risk_score {gc.risk_score.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono text-[11px] tabular-nums">
                      <div>
                        <span className="text-neutral-500">load_id: </span>
                        <span className="text-neutral-100">{gc.load_id}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">card_number: </span>
                        <span className="text-neutral-100">{gc.card_number}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">transaction_id: </span>
                        <span className="text-neutral-100">{gc.transaction_id}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">employee_id: </span>
                        <span className="text-neutral-100">{gc.employee_id}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">store_id: </span>
                        <span className="text-neutral-100">{gc.store_id}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">activation_status: </span>
                        <span className="text-red-400">{gc.activation_status}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">load_amount: </span>
                        <span className="text-neutral-100">{formatCurrency(gc.load_amount)}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">tender_amount: </span>
                        <span className={gc.tender_amount < gc.load_amount ? 'text-red-400 font-semibold' : 'text-emerald-400'}>
                          {formatCurrency(gc.tender_amount)}
                        </span>
                      </div>
                      <div className="col-span-2">
                        <span className="text-neutral-500">load_timestamp: </span>
                        <span className="text-neutral-300">{gc.load_timestamp}</span>
                      </div>
                      <div className="col-span-2">
                        <span className="text-neutral-500">risk_score: </span>
                        <span className="text-white font-semibold">{gc.risk_score.toFixed(1)}</span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {(selectedEvent.money_order_event || selectedEvent.decision.money_order_event) && (() => {
                const mo = selectedEvent.money_order_event ?? selectedEvent.decision.money_order_event!;
                return (
                  <div className="p-3 bg-black border border-red-500/40 rounded-md space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-white">
                        MoneyOrderEvent
                      </span>
                      {selectedEvent.decision.money_order_fraud_alert ? (
                        <span className="font-mono text-[11px] font-semibold text-red-400">
                          {selectedEvent.decision.money_order_fraud_alert.alert_code} ·{' '}
                          {selectedEvent.decision.money_order_fraud_alert.severity.toUpperCase()}
                        </span>
                      ) : (
                        <span className="font-mono text-[11px] text-neutral-400">
                          {mo.status}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono text-[11px] tabular-nums">
                      <div>
                        <span className="text-neutral-500">serial_number: </span>
                        <span className="text-neutral-100">{mo.serial_number}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">issuer: </span>
                        <span className="text-neutral-100">{mo.issuer}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">store_id: </span>
                        <span className="text-neutral-100">{mo.store_id}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">status: </span>
                        <span className="text-red-400">{mo.status}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">face_amount: </span>
                        <span className="text-neutral-100">{formatCurrency(mo.face_amount)}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500">tender_amount: </span>
                        <span
                          className={
                            mo.tender_amount < mo.face_amount
                              ? 'text-red-400 font-semibold'
                              : 'text-emerald-400'
                          }
                        >
                          {formatCurrency(mo.tender_amount)}
                        </span>
                      </div>
                      {(mo.structuring_count_24h ?? 0) > 0 && (
                        <div className="col-span-2 text-amber-400">
                          24h structuring: {mo.structuring_count_24h} instruments (
                          {formatCurrency(mo.cumulative_amount_24h ?? 0)})
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {(selectedEvent.ml_features || selectedEvent.decision.ml_features) && (() => {
                const f = selectedEvent.ml_features ?? selectedEvent.decision.ml_features;
                const a = selectedEvent.ml_assessment ?? selectedEvent.decision.ml_assessment;
                return (
                  <div className="p-3 bg-black border border-neutral-800 rounded-md space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-white">
                        Rule-based estimate ({a.model_version})
                      </span>
                      <span
                        className={`font-mono text-[11px] font-semibold tabular-nums ${
                          a.ml_risk_score >= 65
                            ? 'text-red-400'
                            : a.ml_risk_score >= 35
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                        }`}
                      >
                        {a.ml_risk_score.toFixed(1)} / 100 ({a.risk_band})
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-neutral-200">
                      <div>
                        <span className="text-neutral-500">load_amount: </span>
                        {formatCurrency(f.load_amount)}
                      </div>
                      <div>
                        <span className="text-neutral-500">tender_amount: </span>
                        {formatCurrency(f.tender_amount)}
                      </div>
                      <div>
                        <span className="text-neutral-500">payment_gap: </span>
                        <span className={f.payment_gap > 0 ? 'text-red-400 font-semibold' : 'text-emerald-400'}>
                          {formatCurrency(f.payment_gap)}
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500">activation_flag: </span>
                        {String(f.activation_flag)}
                      </div>
                      <div>
                        <span className="text-neutral-500">employee_override_flag: </span>
                        <span className={f.employee_override_flag ? 'text-red-400' : 'text-neutral-400'}>
                          {String(f.employee_override_flag)}
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500">manager_override_flag: </span>
                        <span className={f.manager_override_flag ? 'text-red-400' : 'text-neutral-400'}>
                          {String(f.manager_override_flag)}
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500">register_id: </span>
                        {f.register_id}
                      </div>
                      <div>
                        <span className="text-neutral-500">store_id: </span>
                        {f.store_id}
                      </div>
                      <div>
                        <span className="text-neutral-500">redemption_delay: </span>
                        {f.redemption_delay} min
                      </div>
                      <div>
                        <span className="text-neutral-500">customer_id: </span>
                        {f.customer_id}
                      </div>
                      <div>
                        <span className="text-neutral-500">employee_risk_score: </span>
                        <span className={f.employee_risk_score >= 60 ? 'text-red-400' : ''}>
                          {f.employee_risk_score}
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500">store_risk_score: </span>
                        <span className={f.store_risk_score >= 60 ? 'text-red-400' : ''}>
                          {f.store_risk_score}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div>
                <div className="text-xs font-semibold text-white mb-2">
                  Triggered Signals ({selectedEvent.decision.signals.length})
                </div>
                {selectedEvent.decision.signals.length === 0 ? (
                  <p className="text-xs text-neutral-500">
                    No risk signals triggered — clean return approved immediately.
                  </p>
                ) : (
                  <ul className="divide-y divide-neutral-800/80 border border-neutral-800 rounded-md bg-black">
                    {selectedEvent.decision.signals.map((sig) => (
                      <li key={sig.name} className="px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-white">
                            {sig.name}
                            <span className="text-neutral-500 font-sans font-normal">
                              {' '}· {formatDomainLabel(sig.domain)}
                            </span>
                          </span>
                          <span className="font-mono font-semibold text-amber-400 tabular-nums">
                            +{sig.points}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-neutral-400">{sig.detail}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
