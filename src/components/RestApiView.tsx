import { useToast } from '../toast';
import { copyText } from '../copyText';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  Gauge,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
} from 'lucide-react';
import {
  Decision,
  DecisionAction,
  ReturnRequest,
  RuleConfig,
} from '../engine/models';
import { formatCurrency, formatRefundGateLabel } from '../engine/agent';
import { DecisionLabel, RiskRuler } from './RiskRuler';

interface RestApiViewProps {
  config: RuleConfig;
  authToken?: string | null;
  onSyncPolicyFromServer?: (policy: RuleConfig) => void;
  onPushToQueue: (request: ReturnRequest) => void;
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
type ClientLang = 'curl' | 'typescript' | 'python' | 'go' | 'php';

interface EndpointSpec {
  id: string;
  group: 'Event Hub' | 'Scoring' | 'Decisions Ledger' | 'Policy & Signals' | 'Webhooks & Discovery';
  method: HttpMethod;
  path: string;
  summary: string;
  description: string;
  supportsBody: boolean;
  supportsIdempotency?: boolean;
  hasPathId?: boolean;
  hasLedgerQuery?: boolean;
  defaultBody?: unknown;
}

interface HealthResponse {
  status: string;
  service: string;
  version: string;
  base_url: string;
  openapi_url: string;
  auth_mode: 'open_sandbox' | 'restricted_sandbox' | 'api_key_required';
  mfa_enforced?: boolean;
  sandbox_rules_enforced?: boolean;
  webhook_signature_enforced: boolean;
  rate_limit: {
    enabled?: boolean;
    requests_per_minute: number;
    requests_per_window?: number;
    window_seconds?: number;
    burst_capacity?: number;
    key_scope?: RateLimitScope;
  };
  active_policy_summary: {
    manual_review_threshold: number;
    deny_threshold: number;
    total_signals: number;
  };
  ledger_count: number;
}

type RateLimitScope = 'ip_and_source' | 'rms_source' | 'ip';

interface RateLimitConfig {
  enabled: boolean;
  requests_per_window: number;
  window_seconds: number;
  burst_capacity: number;
  key_scope: RateLimitScope;
  exempt_health: boolean;
}

interface RateLimitBucketSnapshot {
  bucket_key: string;
  rms_source: string;
  masked_ip: string;
  remaining_tokens: number;
  burst_capacity: number;
  used_in_window: number;
  total_requests: number;
  throttled_requests: number;
  utilization_pct: number;
  refill_rate_per_sec: number;
  seconds_until_full: number;
  reset_at: string;
  last_seen_at: string;
}

interface RateLimitStatusResponse {
  config: RateLimitConfig;
  defaults: RateLimitConfig;
  current_bucket: RateLimitBucketSnapshot;
  totals: {
    active_buckets: number;
    used_in_window: number;
    total_requests: number;
    total_throttled: number;
  };
  buckets: RateLimitBucketSnapshot[];
}

interface DecisionLedgerRecord {
  decision_id: string;
  request_id: string;
  source: string;
  endpoint: string;
  scored_at: string;
  latency_ms: number;
  idempotency_key: string | null;
  routing_action: string;
  cli: string;
  decision: Decision;
  request: ReturnRequest;
}

interface LiveApiResponse {
  status: number;
  ok: boolean;
  latencyMs: number;
  requestId: string | null;
  rateLimitRemaining: string | null;
  rateLimitLimit: string | null;
  idempotencyReplayed: boolean;
  body: unknown;
}

const SCORE_PRESETS: Array<{ id: string; label: string; payload: Record<string, unknown> }> = [
  {
    id: 'clean',
    label: 'Clean Return (Approve)',
    payload: {
      request_id: 'RMA-API-1001',
      customer: {
        customer_id: 'C-501',
        email: 'alex.chen@example.com',
        account_created: '2023-06-12T00:00:00Z',
        lifetime_orders: 18,
        lifetime_returns: 1,
        prior_fraud_flags: 0,
        loyalty_tier: 'gold',
      },
      items: [
        {
          sku: 'HM-310',
          name: 'Ceramic Pour-Over Kettle',
          category: 'home',
          unit_price: 84.0,
          quantity: 1,
        },
      ],
      order_date: '2026-11-12T00:00:00Z',
      return_date: '2026-11-20T00:00:00Z',
      reason: 'changed_mind',
      opened: false,
      original_packaging: true,
    },
  },
  {
    id: 'abuse_ring',
    label: 'Wardrobing + Ring (Deny)',
    payload: {
      request_id: 'RMA-API-2044',
      customer: {
        customer_id: 'C-882',
        email: 'jordan.k@example.com',
        account_created: '2025-09-01T00:00:00Z',
        lifetime_orders: 9,
        lifetime_returns: 5,
        prior_fraud_flags: 0,
        linked_accounts_count: 3,
        prior_late_returns: 2,
      },
      items: [
        {
          sku: 'AP-990',
          name: 'Structured Wool Overcoat',
          category: 'apparel',
          unit_price: 680.0,
          quantity: 1,
        },
      ],
      order_date: '2026-10-25T00:00:00Z',
      return_date: '2026-11-23T00:00:00Z',
      reason: 'wrong_size',
      opened: true,
      original_packaging: false,
      tags_removed: true,
      wear_detected: true,
      bracketing_variant_count: 4,
      policy_window_days: 30,
    },
  },
  {
    id: 'refund_ftid',
    label: 'FTID + Rail Diversion (Deny)',
    payload: {
      request_id: 'RMA-API-3092',
      customer: {
        customer_id: 'C-919',
        email: 'm.rivera@example.com',
        account_created: '2026-08-14T00:00:00Z',
        lifetime_orders: 4,
        lifetime_returns: 1,
        prior_fraud_flags: 0,
      },
      items: [
        {
          sku: 'EL-740',
          name: 'Mirrorless Camera Body',
          category: 'electronics',
          unit_price: 1450.0,
          quantity: 1,
        },
      ],
      order_date: '2026-11-15T00:00:00Z',
      return_date: '2026-11-22T00:00:00Z',
      reason: 'defective',
      opened: true,
      original_packaging: true,
      original_payment_method: 'credit_card',
      refund_method: 'gift_card',
      carrier_weight_discrepancy_pct: 74,
      ftid_scan_anomaly: true,
      instant_refund_requested: true,
      carrier_verified_drop: false,
    },
  },
  {
    id: 'custom_mapped',
    label: 'Custom RMS Mapped Payload',
    payload: {
      source: 'acme-custom-rms',
      payload: {
        rmaNumber: 'ACME-77410',
        placedAt: '2026-11-14T10:00:00Z',
        submittedAt: '2026-11-22T15:30:00Z',
        reasonSlug: 'box_arrived_empty',
        flags: { boxOpened: true, hasPackaging: false },
        buyer: {
          id: 'USR-4410',
          email: 'ops-test@acme.example',
          signupDate: '2026-11-20T00:00:00Z',
          ordersCount: 1,
          returnsCount: 0,
          fraudStrikes: 0,
        },
        lineItems: [
          {
            code: 'GPU-4090',
            title: 'Workstation Graphics Card',
            dept: 'electronics',
            price: 1599.0,
            qty: 1,
          },
        ],
      },
      mapping: {
        request_id: 'rmaNumber',
        order_date: 'placedAt',
        return_date: 'submittedAt',
        reason: 'reasonSlug',
        opened: 'flags.boxOpened',
        original_packaging: 'flags.hasPackaging',
        customer_id: 'buyer.id',
        customer_email: 'buyer.email',
        account_created: 'buyer.signupDate',
        lifetime_orders: 'buyer.ordersCount',
        lifetime_returns: 'buyer.returnsCount',
        prior_fraud_flags: 'buyer.fraudStrikes',
        loyalty_tier: '',
        items_path: 'lineItems',
        item_sku: 'code',
        item_name: 'title',
        item_category: 'dept',
        item_unit_price: 'price',
        item_quantity: 'qty',
      },
      reasonAliases: {
        box_arrived_empty: 'empty_box',
      },
    },
  },
];

const BATCH_DEFAULT_BODY = {
  source: 'nightly-erp-sync',
  requests: [
    SCORE_PRESETS[0].payload,
    SCORE_PRESETS[1].payload,
    SCORE_PRESETS[2].payload,
  ],
};

const POLICY_DEFAULT_BODY = {
  manualReviewThreshold: 35,
  denyThreshold: 65,
  highValueThreshold: 500,
  serialSwapMinPrice: 200,
};

const ENDPOINTS: EndpointSpec[] = [
  {
    id: 'ingest_event',
    group: 'Event Hub',
    method: 'POST',
    path: '/api/v1/events',
    summary: 'Ingest any system event',
    description:
      'Unified intake endpoint for Shopify, Loop, Narvar, Returnly, ERP/WMS, Retail POS, Payment Gateways, Carrier Tracking, or custom systems with cross-system history correlation.',
    supportsBody: true,
    supportsIdempotency: true,
    defaultBody: {
      source_system: 'pos_store',
      event_type: 'pos.boris.return_initiated',
      payload: SCORE_PRESETS[1].payload,
    },
  },
  {
    id: 'list_events',
    group: 'Event Hub',
    method: 'GET',
    path: '/api/v1/events',
    summary: 'List unified event stream',
    description: 'Returns recent return events ingested from all connected systems plus per-system stats.',
    supportsBody: false,
  },
  {
    id: 'list_systems',
    group: 'Event Hub',
    method: 'GET',
    path: '/api/v1/systems',
    summary: 'List connected systems',
    description: 'Returns all 8 registered source systems, ingestion URLs, and live event counters.',
    supportsBody: false,
  },
  {
    id: 'score',
    group: 'Scoring',
    method: 'POST',
    path: '/api/v1/returns/score',
    summary: 'Score single return',
    description:
      'Synchronous return scoring for canonical ReturnRequest objects or custom RMS payloads with dot-path mapping. Supports Idempotency-Key for safe retries.',
    supportsBody: true,
    supportsIdempotency: true,
    defaultBody: SCORE_PRESETS[0].payload,
  },
  {
    id: 'batch',
    group: 'Scoring',
    method: 'POST',
    path: '/api/v1/returns/batch',
    summary: 'Score batch (up to 500)',
    description:
      'Evaluates up to 500 returns in one call. Accepts a canonical array, { requests, config }, or { payloads, mapping, reasonAliases } for custom RMS exports.',
    supportsBody: true,
    supportsIdempotency: true,
    defaultBody: BATCH_DEFAULT_BODY,
  },
  {
    id: 'list_decisions',
    group: 'Decisions Ledger',
    method: 'GET',
    path: '/api/v1/decisions',
    summary: 'List scored decisions',
    description:
      'Query recent decisions scored across REST API and webhook calls with optional action, signal domain, and limit filters.',
    supportsBody: false,
    hasLedgerQuery: true,
  },
  {
    id: 'get_decision',
    group: 'Decisions Ledger',
    method: 'GET',
    path: '/api/v1/decisions/:id',
    summary: 'Lookup decision by ID',
    description:
      'Fetch a specific scored decision and full signal trace by its decision_id (dec_...) or RMA request_id.',
    supportsBody: false,
    hasPathId: true,
  },
  {
    id: 'get_policy',
    group: 'Policy & Signals',
    method: 'GET',
    path: '/api/v1/policy',
    summary: 'Get active policy',
    description: 'Returns the active server-side thresholds and all 18 signal weights.',
    supportsBody: false,
  },
  {
    id: 'put_policy',
    group: 'Policy & Signals',
    method: 'PUT',
    path: '/api/v1/policy',
    summary: 'Update active policy',
    description:
      'Updates server-side default thresholds or individual signal weights applied to subsequent RMS API requests.',
    supportsBody: true,
    defaultBody: POLICY_DEFAULT_BODY,
  },
  {
    id: 'reset_policy',
    group: 'Policy & Signals',
    method: 'POST',
    path: '/api/v1/policy/reset',
    summary: 'Reset default policy',
    description: 'Restores server-side scoring thresholds and all 18 signal weights to defaults.',
    supportsBody: false,
  },
  {
    id: 'get_signals',
    group: 'Policy & Signals',
    method: 'GET',
    path: '/api/v1/signals',
    summary: 'List 18 fraud signals',
    description:
      'Returns the complete catalog of Core, Return Abuse, and Refund Fraud detectors so custom RMS UIs can render signal explanations dynamically.',
    supportsBody: false,
  },
  {
    id: 'get_rate_limit',
    group: 'Policy & Signals',
    method: 'GET',
    path: '/api/v1/rate-limit',
    summary: 'Inspect rate limit usage',
    description:
      'Returns live token-bucket utilization, remaining tokens, refill velocity, and active per-RMS integration buckets.',
    supportsBody: false,
  },
  {
    id: 'put_rate_limit',
    group: 'Policy & Signals',
    method: 'PUT',
    path: '/api/v1/rate-limit',
    summary: 'Update throttling limits',
    description:
      'Configures request throttling parameters (requests per window, window duration, burst capacity, and bucket scope) for external RMS integrations.',
    supportsBody: true,
    defaultBody: {
      enabled: true,
      requests_per_window: 120,
      window_seconds: 60,
      burst_capacity: 150,
      key_scope: 'ip_and_source',
      exempt_health: true,
    },
  },
  {
    id: 'webhook_rms',
    group: 'Webhooks & Discovery',
    method: 'POST',
    path: '/api/v1/webhooks/rms',
    summary: 'Ingest RMS webhook',
    description:
      'Event-driven receiver with optional HMAC-SHA256 signature verification via X-Webhook-Signature.',
    supportsBody: true,
    defaultBody: SCORE_PRESETS[3].payload,
  },
  {
    id: 'health',
    group: 'Webhooks & Discovery',
    method: 'GET',
    path: '/api/v1/health',
    summary: 'Health & capabilities',
    description:
      'Public service check: it answers only {"status":"ok"}. Auth mode, policy summary and limits are on /api/v1/health/details for the signed-in administrator.',
    supportsBody: false,
  },
  {
    id: 'openapi',
    group: 'Webhooks & Discovery',
    method: 'GET',
    path: '/api/v1/openapi.json',
    summary: 'OpenAPI 3.1 schema',
    description:
      'Machine-readable OpenAPI 3.1.0 specification ready for Postman, Swagger UI, Insomnia, or SDK code generators.',
    supportsBody: false,
  },
];

function methodColorClass(method: HttpMethod): string {
  switch (method) {
    case 'GET':
      return 'text-emerald-400';
    case 'POST':
      return 'text-sky-400';
    case 'PUT':
      return 'text-amber-400';
    case 'DELETE':
      return 'text-red-400';
  }
}

function generateIdempotencyKey(): string {
  return `idem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function RestApiView({
  config,
  authToken,
  onSyncPolicyFromServer,
  onPushToQueue,
}: RestApiViewProps) {
  const [selectedEndpointId, setSelectedEndpointId] = useState<string>('score');
  const [bodyText, setBodyText] = useState<string>(() =>
    JSON.stringify(SCORE_PRESETS[0].payload, null, 2)
  );
  const [pathId, setPathId] = useState<string>('RMA-API-1001');
  const [queryAction, setQueryAction] = useState<string>('');
  const [queryDomain, setQueryDomain] = useState<string>('');
  const [queryLimit, setQueryLimit] = useState<string>('25');
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');

  const [isSending, setIsSending] = useState(false);
  const [apiResponse, setApiResponse] = useState<LiveApiResponse | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  useToast(requestError, 'error');

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ledger, setLedger] = useState<DecisionLedgerRecord[]>([]);
  const [loadingLedger, setLoadingLedger] = useState(false);

  // Rate limiting live state & configuration form
  const [rateLimitStatus, setRateLimitStatus] = useState<RateLimitStatusResponse | null>(null);
  const [loadingRateLimit, setLoadingRateLimit] = useState(false);
  const [savingRateLimit, setSavingRateLimit] = useState(false);
  const [rateLimitError, setRateLimitError] = useState<string | null>(null);
  useToast(rateLimitError, 'error');
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);
  useToast(rateLimitNotice, 'success');
  const [rlDraft, setRlDraft] = useState<RateLimitConfig>({
    enabled: true,
    requests_per_window: 120,
    window_seconds: 60,
    burst_capacity: 150,
    key_scope: 'ip_and_source',
    exempt_health: true,
  });
  const [rlFormDirty, setRlFormDirty] = useState(false);

  const [clientLang, setClientLang] = useState<ClientLang>('curl');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  useToast(copiedKey ? 'Copied to clipboard' : null, 'success');
  const [pushedId, setPushedId] = useState<string | null>(null);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-fraud-agent-host.example.com';

  const activeEndpoint = useMemo(
    () => ENDPOINTS.find((ep) => ep.id === selectedEndpointId) ?? ENDPOINTS[0],
    [selectedEndpointId]
  );

  const resolvedPath = useMemo(() => {
    let p = activeEndpoint.path;
    if (activeEndpoint.hasPathId) {
      p = p.replace(':id', encodeURIComponent(pathId.trim() || 'RMA-API-1001'));
    }
    if (activeEndpoint.hasLedgerQuery) {
      const params = new URLSearchParams();
      if (queryAction) params.set('action', queryAction);
      if (queryDomain) params.set('domain', queryDomain);
      if (queryLimit) params.set('limit', queryLimit);
      const qs = params.toString();
      if (qs) p += `?${qs}`;
    }
    return p;
  }, [activeEndpoint, pathId, queryAction, queryDomain, queryLimit]);

  const buildConsoleHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole',
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  }, [authToken]);

  const fetchServerStatus = useCallback(async (syncRateLimitDraft = false) => {
    setLoadingLedger(true);
    setLoadingRateLimit(true);
    try {
      const consoleHeaders = buildConsoleHeaders();
      const [healthRes, ledgerRes, rlRes] = await Promise.all([
        // The details page is for the signed-in administrator only; the public page just says "ok".
        fetch('/api/console/try', {
          method: 'POST',
          headers: consoleHeaders,
          body: JSON.stringify({ method: 'GET', path: '/api/v1/health/details', sourceHeader: 'api-explorer' }),
        }),
        fetch('/api/console/try', {
          method: 'POST',
          headers: consoleHeaders,
          body: JSON.stringify({ method: 'GET', path: '/api/v1/decisions?limit=25' }),
        }),
        fetch('/api/console/try', {
          method: 'POST',
          headers: consoleHeaders,
          body: JSON.stringify({
            method: 'GET',
            path: '/api/v1/rate-limit',
            sourceHeader: 'api-explorer',
          }),
        }),
      ]);
      if (healthRes.ok) {
        const h = (await healthRes.json()) as HealthResponse;
        setHealth(h);
      }
      if (ledgerRes.ok) {
        const l = (await ledgerRes.json()) as { decisions?: DecisionLedgerRecord[] };
        setLedger(Array.isArray(l.decisions) ? l.decisions : []);
      }
      if (rlRes.ok) {
        const rl = (await rlRes.json()) as RateLimitStatusResponse;
        setRateLimitStatus(rl);
        if (syncRateLimitDraft || !rlFormDirty) {
          setRlDraft(rl.config);
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingLedger(false);
      setLoadingRateLimit(false);
    }
  }, [buildConsoleHeaders, rlFormDirty]);

  useEffect(() => {
    void fetchServerStatus(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveRateLimit = async (e: FormEvent) => {
    e.preventDefault();
    setRateLimitError(null);
    setRateLimitNotice(null);
    setSavingRateLimit(true);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: buildConsoleHeaders(),
        body: JSON.stringify({
          method: 'PUT',
          path: '/api/v1/rate-limit',
          body: rlDraft,
          sourceHeader: 'api-explorer',
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as RateLimitStatusResponse & {
        ok?: boolean;
        error?: { message?: string } | string;
      };
      if (!resp.ok) {
        const msg =
          typeof json.error === 'string'
            ? json.error
            : json.error?.message || 'Failed to save throttling parameters.';
        setRateLimitError(msg);
        return;
      }
      setRateLimitStatus(json);
      setRlDraft(json.config);
      setRlFormDirty(false);
      setRateLimitNotice(
        `Saved throttling policy: ${json.config.requests_per_window} req / ${json.config.window_seconds}s (burst ${json.config.burst_capacity}).`
      );
      await fetchServerStatus(true);
    } catch {
      setRateLimitError('Network error while updating rate limit settings.');
    } finally {
      setSavingRateLimit(false);
    }
  };

  const handleResetRateLimit = async (bucketsOnly: boolean) => {
    setRateLimitError(null);
    setRateLimitNotice(null);
    setSavingRateLimit(true);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: buildConsoleHeaders(),
        body: JSON.stringify({
          method: 'POST',
          path: '/api/v1/rate-limit/reset',
          body: { buckets_only: bucketsOnly },
          sourceHeader: 'api-explorer',
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as RateLimitStatusResponse;
      if (resp.ok) {
        setRateLimitStatus(json);
        if (!bucketsOnly) {
          setRlDraft(json.config);
          setRlFormDirty(false);
          setRateLimitNotice('Restored default rate limiting parameters and refilled all buckets.');
        } else {
          setRateLimitNotice('Refilled all active token buckets to full burst capacity.');
        }
        await fetchServerStatus(!bucketsOnly);
      } else {
        setRateLimitError('Unable to reset rate limiter.');
      }
    } catch {
      setRateLimitError('Network error while resetting rate limiter.');
    } finally {
      setSavingRateLimit(false);
    }
  };

  const applyRateLimitPreset = (
    requestsPerWindow: number,
    windowSeconds: number,
    burstCapacity: number
  ) => {
    setRlDraft((prev) => ({
      ...prev,
      requests_per_window: requestsPerWindow,
      window_seconds: windowSeconds,
      burst_capacity: burstCapacity,
    }));
    setRlFormDirty(true);
    setRateLimitError(null);
    setRateLimitNotice(null);
  };

  const handleSelectEndpoint = (ep: EndpointSpec) => {
    setSelectedEndpointId(ep.id);
    setRequestError(null);
    setApiResponse(null);
    if (ep.supportsBody) {
      if (ep.id === 'put_policy') {
        setBodyText(
          JSON.stringify(
            {
              manualReviewThreshold: config.manualReviewThreshold,
              denyThreshold: config.denyThreshold,
              highValueThreshold: config.highValueThreshold,
              serialSwapMinPrice: config.serialSwapMinPrice,
            },
            null,
            2
          )
        );
      } else {
        setBodyText(JSON.stringify(ep.defaultBody ?? {}, null, 2));
      }
    } else {
      setBodyText('');
    }
    if (ep.hasPathId && ledger.length > 0) {
      setPathId(ledger[0].decision_id);
    }
  };

  const handleSendRequest = async () => {
    setRequestError(null);
    let parsedBody: unknown = undefined;
    if (activeEndpoint.supportsBody) {
      try {
        parsedBody = JSON.parse(bodyText);
      } catch (err) {
        setRequestError(
          err instanceof Error ? `Invalid JSON body: ${err.message}` : 'Invalid JSON body.'
        );
        return;
      }
    }

    setIsSending(true);
    const start = performance.now();
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: buildConsoleHeaders(),
        body: JSON.stringify({
          method: activeEndpoint.method,
          path: resolvedPath,
          body: activeEndpoint.supportsBody ? parsedBody : undefined,
          idempotencyKey: activeEndpoint.supportsIdempotency
            ? idempotencyKey.trim() || generateIdempotencyKey()
            : undefined,
          sourceHeader: 'api-explorer',
        }),
      });

      const latencyMs = Number((performance.now() - start).toFixed(1));
      const jsonBody = await resp.json().catch(() => ({ error: 'Non-JSON response received.' }));

      setApiResponse({
        status: resp.status,
        ok: resp.ok,
        latencyMs,
        requestId: resp.headers.get('x-request-id'),
        rateLimitRemaining: resp.headers.get('x-ratelimit-remaining'),
        rateLimitLimit: resp.headers.get('x-ratelimit-limit'),
        idempotencyReplayed: resp.headers.get('x-idempotency-replayed') === 'true',
        body: jsonBody,
      });

      if (
        resp.ok &&
        (activeEndpoint.id === 'put_policy' || activeEndpoint.id === 'reset_policy') &&
        jsonBody?.policy &&
        onSyncPolicyFromServer
      ) {
        onSyncPolicyFromServer(jsonBody.policy as RuleConfig);
      }

      if (resp.ok && activeEndpoint.id === 'put_rate_limit') {
        setRlFormDirty(false);
      }

      await fetchServerStatus(activeEndpoint.id === 'put_rate_limit');
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Network request failed.');
    } finally {
      setIsSending(false);
    }
  };

  const handleClearLedger = async () => {
    try {
      await fetch('/api/console/try', {
        method: 'POST',
        headers: buildConsoleHeaders(),
        body: JSON.stringify({ method: 'DELETE', path: '/api/v1/decisions' }),
      });
      setLedger([]);
      await fetchServerStatus();
    } catch {
      // ignore
    }
  };

  const handleDownloadOpenApi = async () => {
    try {
      const res = await fetch('/api/v1/openapi.json');
      if (!res.ok) return;
      const spec = await res.json();
      const blob = new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'returns-fraud-agent-openapi-3.1.json';
      anchor.click();
      URL.revokeObjectURL(url);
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

  const clientSnippets = useMemo(() => {
    const fullUrl = `${origin}${resolvedPath}`;
    const hasBody = activeEndpoint.supportsBody;
    const cleanBody = hasBody ? bodyText.trim() || '{}' : '';
    const idemLine =
      activeEndpoint.supportsIdempotency && idempotencyKey.trim()
        ? idempotencyKey.trim()
        : 'rma-evt-2026-0001';

    const curlLines = [
      `curl -X ${activeEndpoint.method} "${fullUrl}" \\`,
      `  -H "Accept: application/json" \\`,
      `  -H "Authorization: Bearer \${FRAUD_AGENT_API_KEY}" \\`,
      `  -H "X-RMS-Source: custom-rms"`,
    ];
    if (activeEndpoint.supportsIdempotency) {
      curlLines[curlLines.length - 1] += ' \\';
      curlLines.push(`  -H "Idempotency-Key: ${idemLine}"`);
    }
    if (hasBody) {
      curlLines[curlLines.length - 1] += ' \\';
      curlLines.push(`  -H "Content-Type: application/json" \\`);
      curlLines.push(`  -d '${cleanBody.replace(/'/g, "'\\''")}'`);
    }
    const curl = curlLines.join('\n');

    const typescript = `// Server-to-server call from a custom RMS (Node.js 18+ / TypeScript)
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 3000);

try {
  const response = await fetch('${fullUrl}', {
    method: '${activeEndpoint.method}',
    headers: {
      Accept: 'application/json',
      'X-RMS-Source': 'custom-rms',${
        hasBody ? "\n      'Content-Type': 'application/json'," : ''
      }${
        activeEndpoint.supportsIdempotency ? `\n      'Idempotency-Key': '${idemLine}',` : ''
      }
      ...(process.env.FRAUD_AGENT_API_KEY
        ? { Authorization: \`Bearer \${process.env.FRAUD_AGENT_API_KEY}\` }
        : {}),
    },${
      hasBody
        ? `\n    body: JSON.stringify(${cleanBody.replace(/\n/g, '\n    ')}),`
        : ''
    }
    signal: controller.signal,
  });

  if (!response.ok) {
    const err = await response.json();
    throw new Error(\`Fraud API \${response.status}: \${err.error} (\${err.request_id})\`);
  }

  const data = await response.json();
  console.log(data);
} finally {
  clearTimeout(timeout);
}`;

    const python = `import os
import requests

url = "${fullUrl}"
headers = {
    "Accept": "application/json",
    "X-RMS-Source": "custom-rms",${
      activeEndpoint.supportsIdempotency ? `\n    "Idempotency-Key": "${idemLine}",` : ''
    }
}
api_key = os.getenv("FRAUD_AGENT_API_KEY")
if api_key:
    headers["Authorization"] = f"Bearer {api_key}"

${
  hasBody
    ? `payload = ${cleanBody
        .replace(/\btrue\b/g, 'True')
        .replace(/\bfalse\b/g, 'False')
        .replace(/\bnull\b/g, 'None')}\n\nresp = requests.${activeEndpoint.method.toLowerCase()}(url, json=payload, headers=headers, timeout=3.0)`
    : `resp = requests.${activeEndpoint.method.toLowerCase()}(url, headers=headers, timeout=3.0)`
}
resp.raise_for_status()
result = resp.json()
print(result)`;

    const go = `package main

import (
\t"bytes"
\t"fmt"
\t"io"
\t"net/http"
\t"os"
\t"time"
)

func main() {
\tclient := &http.Client{Timeout: 3 * time.Second}
${
  hasBody
    ? `\tbody := []byte(\`${cleanBody.replace(/`/g, "'")}\`)\n\treq, _ := http.NewRequest("${activeEndpoint.method}", "${fullUrl}", bytes.NewBuffer(body))\n\treq.Header.Set("Content-Type", "application/json")`
    : `\treq, _ := http.NewRequest("${activeEndpoint.method}", "${fullUrl}", nil)`
}
\treq.Header.Set("Accept", "application/json")
\treq.Header.Set("X-RMS-Source", "custom-rms")${
      activeEndpoint.supportsIdempotency
        ? `\n\treq.Header.Set("Idempotency-Key", "${idemLine}")`
        : ''
    }
\tif key := os.Getenv("FRAUD_AGENT_API_KEY"); key != "" {
\t\treq.Header.Set("Authorization", "Bearer "+key)
\t}

\tresp, err := client.Do(req)
\tif err != nil {
\t\tpanic(err)
\t}
\tdefer resp.Body.Close()
\toutput, _ := io.ReadAll(resp.Body)
\tfmt.Println(resp.StatusCode, string(output))
}`;

    const php = `<?php
$ch = curl_init('${fullUrl}');
$headers = [
    'Accept: application/json',
    'X-RMS-Source: custom-rms',${
      hasBody ? "\n    'Content-Type: application/json'," : ''
    }${
      activeEndpoint.supportsIdempotency ? `\n    'Idempotency-Key: ${idemLine}',` : ''
    }
];
if ($apiKey = getenv('FRAUD_AGENT_API_KEY')) {
    $headers[] = 'Authorization: Bearer ' . $apiKey;
}

curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST => '${activeEndpoint.method}',
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 3,
    CURLOPT_HTTPHEADER => $headers,${
      hasBody
        ? `\n    CURLOPT_POSTFIELDS => '${cleanBody.replace(/'/g, "\\'")}',`
        : ''
    }
]);

$response = curl_exec($ch);
$httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

echo $httpCode . PHP_EOL . $response . PHP_EOL;`;

    return { curl, typescript, python, go, php };
  }, [origin, resolvedPath, activeEndpoint, bodyText, idempotencyKey]);

  const scoredDecision: Decision | null = useMemo(() => {
    if (!apiResponse?.ok || !apiResponse.body || typeof apiResponse.body !== 'object') {
      return null;
    }
    const obj = apiResponse.body as Record<string, unknown>;
    if (obj.decision && typeof obj.decision === 'object') {
      return obj.decision as Decision;
    }
    return null;
  }, [apiResponse]);

  const scoredNormalizedRequest: ReturnRequest | null = useMemo(() => {
    if (!apiResponse?.ok || !apiResponse.body || typeof apiResponse.body !== 'object') {
      return null;
    }
    const obj = apiResponse.body as Record<string, unknown>;
    if (obj.request && typeof obj.request === 'object') {
      return obj.request as ReturnRequest;
    }
    if (obj.normalized_request && typeof obj.normalized_request === 'object') {
      return obj.normalized_request as ReturnRequest;
    }
    return null;
  }, [apiResponse]);

  const endpointGroups = [
    'Event Hub',
    'Scoring',
    'Decisions Ledger',
    'Policy & Signals',
    'Webhooks & Discovery',
  ] as const;

  return (
    <div className="space-y-6">
      {/* Top REST API Overview & Base URL Bar */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
        <div className="p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white">
              Returns Fraud Agent REST API
            </h2>
            <p className="mt-1 text-xs text-neutral-400 max-w-2xl">
              Call the deterministic 18-signal fraud, return abuse, and refund fraud engine synchronously from any custom RMS, ERP, or warehouse backend.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleCopy('base_url', `${origin}/api/v1`)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap cursor-pointer"
            >
              {copiedKey === 'base_url' ? (
                <>
                  <Check size={13} className="text-emerald-400" aria-hidden="true" />
                  <span>Copied Base URL</span>
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  <span className="font-mono">{origin}/api/v1</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleDownloadOpenApi()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
            >
              <Download size={13} aria-hidden="true" />
              <span>Download OpenAPI 3.1</span>
            </button>
          </div>
        </div>

        {/* 4-Metric Runtime Contract Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-neutral-800 text-xs">
          <div className="p-4">
            <div className="text-neutral-400">Authentication Mode</div>
            <div className="mt-1 font-mono font-semibold text-white">
              {health?.auth_mode === 'api_key_required'
                ? 'Bearer / X-API-Key Enforced'
                : health?.auth_mode === 'restricted_sandbox'
                  ? 'Restricted Sandbox (MFA + Rules)'
                  : 'Open Sandbox (No Key Set)'}
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              {health?.auth_mode === 'restricted_sandbox'
                ? 'MFA required for mutations · Sandbox limits active'
                : 'Set FRAUD_AGENT_API_KEY in Secrets to lock'}
            </div>
          </div>

          <div className="p-4">
            <div className="text-neutral-400">Active Scoring Rules</div>
            <div className="mt-1 font-mono font-semibold text-white tabular-nums">
              {health?.active_policy_summary.total_signals ?? 18} Signals ·{' '}
              {health?.active_policy_summary.manual_review_threshold ?? config.manualReviewThreshold}
              /{health?.active_policy_summary.deny_threshold ?? config.denyThreshold}
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              Core · Return Abuse · Refund Fraud
            </div>
          </div>

          <div className="p-4">
            <div className="text-neutral-400">Rate Limit &amp; Tokens</div>
            <div className="mt-1 font-mono font-semibold text-white tabular-nums">
              {rateLimitStatus
                ? `${rateLimitStatus.current_bucket.remaining_tokens}/${rateLimitStatus.config.burst_capacity} tokens`
                : `${health?.rate_limit.requests_per_minute ?? 120} req / min`}
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
              {rateLimitStatus
                ? `${rateLimitStatus.config.requests_per_window} req / ${rateLimitStatus.config.window_seconds}s · ${rateLimitStatus.config.enabled ? 'Enforcing' : 'Monitor Only'}`
                : 'Idempotency-Key · X-Request-Id'}
            </div>
          </div>

          <div className="p-4">
            <div className="text-neutral-400">API Decisions Recorded</div>
            <div className="mt-1 font-mono font-semibold text-white tabular-nums">
              {ledger.length} stored
            </div>
            <div className="mt-0.5 text-[11px] text-neutral-500">
              Queryable via GET /api/v1/decisions
            </div>
          </div>
        </div>
      </section>

      {/* Rate Limiting & External RMS Throttling Section */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Gauge size={14} className="text-neutral-300 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-white">
                Rate Limiting &amp; Request Throttling
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              Monitor live token-bucket usage and configure request throttling parameters for external RMS integrations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savingRateLimit}
              onClick={() => void handleResetRateLimit(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>Refill Tokens</span>
            </button>

            <button
              type="button"
              disabled={savingRateLimit}
              onClick={() => void handleResetRateLimit(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset Defaults</span>
            </button>

            <button
              type="button"
              disabled={loadingRateLimit}
              onClick={() => void fetchServerStatus(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw
                size={12}
                className={loadingRateLimit ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Live Token-Bucket Telemetry & Meter */}
        {(() => {
          const bucket = rateLimitStatus?.current_bucket;
          const cfg = rateLimitStatus?.config ?? rlDraft;
          const totals = rateLimitStatus?.totals;
          const remaining = bucket?.remaining_tokens ?? cfg.burst_capacity;
          const capacity = bucket?.burst_capacity ?? cfg.burst_capacity;
          const availablePct =
            capacity > 0 ? Math.max(0, Math.min(100, Math.round((remaining / capacity) * 100))) : 100;
          const tokenColorClass =
            availablePct <= 15
              ? 'text-red-400'
              : availablePct <= 40
                ? 'text-amber-400'
                : 'text-emerald-400';
          const barColorClass =
            availablePct <= 15
              ? 'bg-red-400'
              : availablePct <= 40
                ? 'bg-amber-400'
                : 'bg-emerald-400';

          return (
            <div className="p-5 bg-black/50 space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-neutral-400">Remaining Tokens</div>
                  <div className={`mt-1 font-mono text-xl font-semibold tabular-nums ${tokenColorClass}`}>
                    {remaining}
                    <span className="text-xs font-normal text-neutral-500"> / {capacity}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-neutral-500">
                    {availablePct}% burst headroom available
                  </div>
                </div>

                <div>
                  <div className="text-xs text-neutral-400">Current Usage (Window)</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-white tabular-nums">
                    {bucket?.used_in_window ?? 0}
                    <span className="text-xs font-normal text-neutral-500"> req</span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-neutral-500">
                    {totals?.used_in_window ?? 0} across {totals?.active_buckets ?? 1} active bucket
                    {(totals?.active_buckets ?? 1) === 1 ? '' : 's'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-neutral-400">Steady Refill Rate</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-white tabular-nums">
                    {(bucket?.refill_rate_per_sec ?? cfg.requests_per_window / cfg.window_seconds).toFixed(2)}
                    <span className="text-xs font-normal text-neutral-500"> tok/s</span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-neutral-500">
                    {bucket && bucket.seconds_until_full > 0
                      ? `Full refill in ${bucket.seconds_until_full}s`
                      : 'Bucket at full capacity'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-neutral-400">Throttled Requests (429)</div>
                  <div
                    className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                      (totals?.total_throttled ?? 0) > 0 ? 'text-red-400' : 'text-white'
                    }`}
                  >
                    {totals?.total_throttled ?? 0}
                  </div>
                  <div className="mt-0.5 text-[11px] text-neutral-500">
                    {cfg.enabled ? 'Enforcement: Active (HTTP 429)' : 'Enforcement: Monitor Only'}
                  </div>
                </div>
              </div>

              {/* Token Capacity Bar */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-neutral-400">
                  <span>
                    Active Bucket: <span className="text-neutral-200">{bucket?.bucket_key ?? 'api-explorer'}</span>
                  </span>
                  <span>
                    Policy Header:{' '}
                    <span className="text-neutral-200">
                      {cfg.requests_per_window};w={cfg.window_seconds};burst={cfg.burst_capacity}
                    </span>
                  </span>
                </div>
                <div
                  className="h-2 w-full bg-neutral-900 border border-neutral-800 rounded-xs overflow-hidden"
                  role="progressbar"
                  aria-label="Remaining API rate limit tokens"
                  aria-valuenow={remaining}
                  aria-valuemin={0}
                  aria-valuemax={capacity}
                >
                  <div
                    className={`h-full transition-all duration-200 ${barColorClass}`}
                    style={{ width: `${availablePct}%` }}
                  />
                </div>
              </div>
            </div>
          );
        })()}

        {/* External RMS Throttling Parameters Configuration Form */}
        <form onSubmit={handleSaveRateLimit} className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-white">
                External RMS Throttling Parameters
              </div>
              <div className="text-[11px] text-neutral-500">
                Changes take effect immediately across all /api/v1/* endpoints and emit standard X-RateLimit-* and Retry-After headers.
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-neutral-500 mr-0.5">Presets:</span>
              {(
                [
                  { label: 'Strict (30/min)', req: 30, win: 60, burst: 40 },
                  { label: 'Standard (120/min)', req: 120, win: 60, burst: 150 },
                  { label: 'High Volume (600/min)', req: 600, win: 60, burst: 900 },
                  { label: 'Enterprise (2400/min)', req: 2400, win: 60, burst: 3600 },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyRateLimitPreset(preset.req, preset.win, preset.burst)}
                  className="px-2.5 py-1 text-[11px] font-medium text-neutral-300 bg-black border border-neutral-800 rounded-sm hover:bg-neutral-900 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div>
              <label
                htmlFor="rl-requests-per-window"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Requests per Window
              </label>
              <input
                id="rl-requests-per-window"
                type="number"
                min={5}
                max={10000}
                value={rlDraft.requests_per_window}
                onChange={(e) => {
                  const val = Math.max(1, Number(e.target.value) || 5);
                  setRlDraft((prev) => ({
                    ...prev,
                    requests_per_window: val,
                    burst_capacity:
                      prev.burst_capacity < val
                        ? val
                        : Math.min(prev.burst_capacity, Math.min(20000, val * 2)),
                  }));
                  setRlFormDirty(true);
                }}
                className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
              <span className="mt-1 block text-[11px] text-neutral-500">
                Bounds: 5 – 10,000 req
              </span>
            </div>

            <div>
              <label
                htmlFor="rl-window-seconds"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Window Duration (sec)
              </label>
              <input
                id="rl-window-seconds"
                type="number"
                min={10}
                max={3600}
                value={rlDraft.window_seconds}
                onChange={(e) => {
                  setRlDraft((prev) => ({
                    ...prev,
                    window_seconds: Math.max(1, Number(e.target.value) || 60),
                  }));
                  setRlFormDirty(true);
                }}
                className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
              <span className="mt-1 block text-[11px] text-neutral-500">
                Bounds: 10s – 3,600s
              </span>
            </div>

            <div>
              <label
                htmlFor="rl-burst-capacity"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Burst Capacity (tokens)
              </label>
              <input
                id="rl-burst-capacity"
                type="number"
                min={rlDraft.requests_per_window}
                max={Math.min(20000, rlDraft.requests_per_window * 2)}
                value={rlDraft.burst_capacity}
                onChange={(e) => {
                  setRlDraft((prev) => ({
                    ...prev,
                    burst_capacity: Math.max(1, Number(e.target.value) || prev.requests_per_window),
                  }));
                  setRlFormDirty(true);
                }}
                className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
              <span className="mt-1 block text-[11px] text-neutral-500 font-mono tabular-nums">
                Range: {rlDraft.requests_per_window} – {Math.min(20000, rlDraft.requests_per_window * 2)}
              </span>
            </div>

            <div>
              <label
                htmlFor="rl-key-scope"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Throttling Scope Key
              </label>
              <select
                id="rl-key-scope"
                value={rlDraft.key_scope}
                onChange={(e) => {
                  setRlDraft((prev) => ({
                    ...prev,
                    key_scope: e.target.value as RateLimitScope,
                  }));
                  setRlFormDirty(true);
                }}
                className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              >
                <option value="ip_and_source">IP + X-RMS-Source (Per Client)</option>
                <option value="rms_source">X-RMS-Source Only (Per Platform)</option>
                <option value="ip">Client IP Address Only</option>
              </select>
              <span className="mt-1 block text-[11px] text-neutral-500">
                Isolates external RMS traffic
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <label className="inline-flex items-center gap-2 text-xs text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rlDraft.enabled}
                  onChange={(e) => {
                    setRlDraft((prev) => ({ ...prev, enabled: e.target.checked }));
                    setRlFormDirty(true);
                  }}
                  className="h-3.5 w-3.5 accent-white bg-black border-neutral-700 rounded-sm cursor-pointer"
                />
                <span>Enforce HTTP 429 throttling when tokens reach 0</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rlDraft.exempt_health}
                  onChange={(e) => {
                    setRlDraft((prev) => ({ ...prev, exempt_health: e.target.checked }));
                    setRlFormDirty(true);
                  }}
                  className="h-3.5 w-3.5 accent-white bg-black border-neutral-700 rounded-sm cursor-pointer"
                />
                <span>Exempt /api/v1/health probes</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={savingRateLimit}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>{savingRateLimit ? 'Applying...' : 'Apply Throttling Policy'}</span>
            </button>
          </div>

          {rateLimitError && (
            <div className="text-xs text-red-400" role="alert">
              {rateLimitError}
            </div>
          )}
          {rateLimitNotice && !rateLimitError && (
            <div className="text-xs text-emerald-400" role="status">
              {rateLimitNotice}
            </div>
          )}
        </form>

        {/* Active Integration Buckets Table */}
        {rateLimitStatus && rateLimitStatus.buckets.length > 0 && (
          <div className="overflow-x-auto">
            <div className="px-5 py-2.5 bg-black/40 border-b border-neutral-800 text-xs font-semibold text-neutral-300 font-mono tabular-nums">
              Active Integration Buckets ({rateLimitStatus.buckets.length})
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-800 text-[11px] font-medium text-neutral-500">
                  <th className="py-2 pl-5 pr-3 whitespace-nowrap">RMS Integration / Bucket</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Window Usage</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Remaining Tokens</th>
                  <th className="py-2 px-3 text-right whitespace-nowrap">Throttled (429)</th>
                  <th className="py-2 pl-3 pr-5 text-right whitespace-nowrap">Last Activity (UTC)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-800/60 text-xs font-mono tabular-nums">
                {rateLimitStatus.buckets.map((b) => (
                  <tr key={b.bucket_key} className="hover:bg-neutral-900/50">
                    <td className="py-2.5 pl-5 pr-3 text-neutral-100 whitespace-nowrap">
                      {b.bucket_key}
                    </td>
                    <td className="py-2.5 px-3 text-right text-neutral-300 whitespace-nowrap">
                      {b.used_in_window} req
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <span
                        className={
                          b.remaining_tokens === 0
                            ? 'text-red-400 font-semibold'
                            : b.remaining_tokens < b.burst_capacity * 0.25
                              ? 'text-amber-400 font-semibold'
                              : 'text-emerald-400 font-semibold'
                        }
                      >
                        {b.remaining_tokens}
                      </span>
                      <span className="text-neutral-500"> / {b.burst_capacity}</span>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <span className={b.throttled_requests > 0 ? 'text-red-400 font-semibold' : 'text-neutral-500'}>
                        {b.throttled_requests}
                      </span>
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-right text-neutral-400 whitespace-nowrap">
                      {b.last_seen_at.slice(11, 19)}Z
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Main 2-Column Interactive API Explorer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Endpoint Directory */}
        <aside className="xl:col-span-4 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
          <div className="px-4 py-3.5 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-white">Endpoints ({ENDPOINTS.length})</h3>
            <span className="text-[11px] font-mono text-neutral-500">v{health?.version ?? '1.1.0'}</span>
          </div>

          {endpointGroups.map((group) => {
            const items = ENDPOINTS.filter((ep) => ep.group === group);
            return (
              <div key={group} className="p-2.5 space-y-1">
                <div className="px-2 py-1 text-[11px] font-medium text-neutral-500">
                  {group}
                </div>
                {items.map((ep) => {
                  const isActive = ep.id === selectedEndpointId;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => handleSelectEndpoint(ep)}
                      className={`w-full text-left px-2.5 py-2 rounded-md transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-neutral-900 text-white'
                          : 'text-neutral-400 hover:bg-neutral-900/50 hover:text-neutral-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span
                          className={`w-10 shrink-0 font-semibold ${methodColorClass(ep.method)}`}
                        >
                          {ep.method}
                        </span>
                        <span className="truncate text-neutral-100">
                          {ep.path.replace('/api/v1', '')}
                        </span>
                      </div>
                      <div className="mt-0.5 pl-12 text-[11px] text-neutral-500 truncate">
                        {ep.summary}
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>

        {/* Right: Interactive Request Runner & Response Inspector */}
        <section className="xl:col-span-8 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
          <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-mono text-sm">
                <span className={`font-semibold ${methodColorClass(activeEndpoint.method)}`}>
                  {activeEndpoint.method}
                </span>
                <span className="text-white truncate">{resolvedPath}</span>
              </div>
              <p className="mt-1 text-xs text-neutral-400">{activeEndpoint.description}</p>
            </div>

            <button
              type="button"
              disabled={isSending}
              onClick={() => void handleSendRequest()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send size={13} aria-hidden="true" />
              <span>{isSending ? 'Calling API...' : 'Send Request'}</span>
            </button>
          </div>

          {/* Optional Path / Query / Idempotency Controls */}
          {(activeEndpoint.hasPathId ||
            activeEndpoint.hasLedgerQuery ||
            activeEndpoint.supportsIdempotency) && (
            <div className="px-5 py-3.5 bg-black/50 flex flex-wrap items-end gap-4">
              {activeEndpoint.hasPathId && (
                <div className="min-w-[240px] flex-1">
                  <label
                    htmlFor="api-path-id"
                    className="block text-[11px] font-medium text-neutral-400 mb-1"
                  >
                    Path Parameter :id (decision_id or request_id)
                  </label>
                  <input
                    id="api-path-id"
                    type="text"
                    value={pathId}
                    onChange={(e) => setPathId(e.target.value)}
                    placeholder="dec_... or RMA-API-1001"
                    className="w-full h-8 px-2.5 font-mono text-xs bg-black text-white border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
              )}

              {activeEndpoint.hasLedgerQuery && (
                <>
                  <div>
                    <label
                      htmlFor="api-query-action"
                      className="block text-[11px] font-medium text-neutral-400 mb-1"
                    >
                      action
                    </label>
                    <select
                      id="api-query-action"
                      value={queryAction}
                      onChange={(e) => setQueryAction(e.target.value)}
                      className="h-8 px-2.5 text-xs bg-black text-white border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                    >
                      <option value="">All actions</option>
                      <option value="approve">approve</option>
                      <option value="manual_review">manual_review</option>
                      <option value="deny">deny</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="api-query-domain"
                      className="block text-[11px] font-medium text-neutral-400 mb-1"
                    >
                      domain
                    </label>
                    <select
                      id="api-query-domain"
                      value={queryDomain}
                      onChange={(e) => setQueryDomain(e.target.value)}
                      className="h-8 px-2.5 text-xs bg-black text-white border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                    >
                      <option value="">All domains</option>
                      <option value="core">core</option>
                      <option value="return_abuse">return_abuse</option>
                      <option value="refund_fraud">refund_fraud</option>
                    </select>
                  </div>

                  <div className="w-24">
                    <label
                      htmlFor="api-query-limit"
                      className="block text-[11px] font-medium text-neutral-400 mb-1"
                    >
                      limit
                    </label>
                    <input
                      id="api-query-limit"
                      type="number"
                      min={1}
                      max={250}
                      value={queryLimit}
                      onChange={(e) => setQueryLimit(e.target.value)}
                      className="w-full h-8 px-2.5 font-mono text-xs bg-black text-white border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none tabular-nums"
                    />
                  </div>
                </>
              )}

              {activeEndpoint.supportsIdempotency && (
                <div className="min-w-[260px] flex-1">
                  <label
                    htmlFor="api-idempotency-key"
                    className="block text-[11px] font-medium text-neutral-400 mb-1"
                  >
                    Idempotency-Key Header (required; one per return)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="api-idempotency-key"
                      type="text"
                      value={idempotencyKey}
                      onChange={(e) => setIdempotencyKey(e.target.value)}
                      placeholder="Leave blank to auto-generate; reuse a key to test replay"
                      className="flex-1 h-8 px-2.5 font-mono text-xs bg-black text-white border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setIdempotencyKey(generateIdempotencyKey())}
                      className="h-8 px-2.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                    >
                      Generate
                    </button>
                    {idempotencyKey && (
                      <button
                        type="button"
                        onClick={() => setIdempotencyKey('')}
                        className="h-8 px-2 text-xs text-neutral-400 hover:text-white cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Request JSON Body Editor */}
          {activeEndpoint.supportsBody && (
            <div className="p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">Request Body (JSON)</span>

                {activeEndpoint.id === 'score' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {SCORE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setBodyText(JSON.stringify(preset.payload, null, 2))}
                        className="px-2.5 py-1 text-[11px] font-medium text-neutral-300 bg-black border border-neutral-800 rounded-sm hover:bg-neutral-900 hover:text-white whitespace-nowrap cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <textarea
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                spellCheck={false}
                aria-label="REST API request JSON body"
                className="w-full h-60 p-3 font-mono text-xs leading-relaxed bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none resize-y"
              />
            </div>
          )}

          {requestError && (
            <div className="px-5 py-3 bg-red-950/60 text-xs font-mono text-red-200">
              {requestError}
            </div>
          )}

          {/* Live Response Output */}
          <div className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span className="font-semibold text-white">Response</span>
                {apiResponse && (
                  <>
                    <span className="text-neutral-600">·</span>
                    <span
                      className={
                        apiResponse.ok
                          ? 'text-emerald-400 font-semibold'
                          : 'text-red-400 font-semibold'
                      }
                    >
                      HTTP {apiResponse.status}
                    </span>
                    <span className="text-neutral-600">·</span>
                    <span className="text-neutral-400 tabular-nums">
                      {apiResponse.latencyMs} ms
                    </span>
                    {apiResponse.requestId && (
                      <>
                        <span className="text-neutral-600">·</span>
                        <span className="text-neutral-400">{apiResponse.requestId}</span>
                      </>
                    )}
                    {apiResponse.rateLimitRemaining !== null && (
                      <>
                        <span className="text-neutral-600">·</span>
                        <span className="text-neutral-500 tabular-nums">
                          quota {apiResponse.rateLimitRemaining}/{apiResponse.rateLimitLimit}
                        </span>
                      </>
                    )}
                    {apiResponse.idempotencyReplayed && (
                      <>
                        <span className="text-neutral-600">·</span>
                        <span className="text-amber-400 font-semibold">Replayed (Idempotent)</span>
                      </>
                    )}
                  </>
                )}
              </div>

              {apiResponse && (
                <div className="flex items-center gap-2">
                  {scoredNormalizedRequest && (
                    <button
                      type="button"
                      onClick={() => {
                        onPushToQueue(scoredNormalizedRequest);
                        setPushedId(scoredNormalizedRequest.request_id);
                        window.setTimeout(() => setPushedId(null), 1800);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                    >
                      {pushedId === scoredNormalizedRequest.request_id ? (
                        <>
                          <Check size={12} className="text-emerald-400" aria-hidden="true" />
                          <span>Pushed to Queue</span>
                        </>
                      ) : (
                        <>
                          <span>Push to Review Queue</span>
                          <ArrowRight size={12} aria-hidden="true" />
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('resp', JSON.stringify(apiResponse.body, null, 2))
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-300 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap cursor-pointer"
                  >
                    {copiedKey === 'resp' ? (
                      <>
                        <Check size={12} className="text-emerald-400" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={12} aria-hidden="true" />
                        <span>Copy JSON</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {scoredDecision && (
              <div className="p-4 bg-black border border-neutral-800 rounded-md space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-semibold text-white">
                      {scoredDecision.request_id}
                    </span>
                    <DecisionLabel action={scoredDecision.action} size="md" />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-neutral-400 tabular-nums">
                    <span>Core {scoredDecision.domain_scores.core}</span>
                    <span>·</span>
                    <span>Abuse {scoredDecision.domain_scores.return_abuse}</span>
                    <span>·</span>
                    <span>Refund {scoredDecision.domain_scores.refund_fraud}</span>
                    <span>·</span>
                    <span className="text-neutral-200">
                      {formatRefundGateLabel(scoredDecision.recommended_refund_gate)}
                    </span>
                  </div>
                </div>
                <RiskRuler
                  score={scoredDecision.risk_score}
                  manualReviewThreshold={config.manualReviewThreshold}
                  denyThreshold={config.denyThreshold}
                />
              </div>
            )}

            {apiResponse ? (
              <pre className="p-4 bg-black border border-neutral-800 text-neutral-100 rounded-md font-mono text-xs leading-relaxed overflow-x-auto max-h-80">
                {JSON.stringify(apiResponse.body, null, 2)}
              </pre>
            ) : (
              <div className="py-10 text-center text-xs text-neutral-500 border border-dashed border-neutral-800 rounded-md">
                Click <span className="font-medium text-neutral-200">Send Request</span> to execute a live HTTP {activeEndpoint.method} request against <span className="font-mono text-neutral-300">{resolvedPath}</span>.
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Multi-Language Custom RMS Client Snippets */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-semibold text-white">
              Custom RMS Client Code ({activeEndpoint.method} {activeEndpoint.path})
            </h3>
            <p className="mt-0.5 text-xs text-neutral-400">
              Production-ready HTTP client snippet with Bearer API key auth, timeout guard, and idempotency header.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md">
              {(
                [
                  { id: 'curl', label: 'cURL' },
                  { id: 'typescript', label: 'Node / TS' },
                  { id: 'python', label: 'Python' },
                  { id: 'go', label: 'Go' },
                  { id: 'php', label: 'PHP' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setClientLang(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    clientLang === tab.id
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => handleCopy(`sdk_${clientLang}`, clientSnippets[clientLang])}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap cursor-pointer"
            >
              {copiedKey === `sdk_${clientLang}` ? (
                <>
                  <Check size={13} className="text-emerald-400" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  <span>Copy Code</span>
                </>
              )}
            </button>
          </div>
        </div>

        <pre className="p-5 bg-black text-neutral-100 font-mono text-xs leading-relaxed overflow-x-auto max-h-96">
          {clientSnippets[clientLang]}
        </pre>
      </section>

      {/* Live API Decisions Audit Ledger */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">
              API Decision Audit Ledger ({ledger.length})
            </h3>
            <p className="mt-0.5 text-xs text-neutral-400">
              Every decision scored via REST API or webhooks is indexed here for retrieval via GET /api/v1/decisions/:id.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchServerStatus()}
              aria-label="Refresh API decision ledger"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-300 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 hover:text-white whitespace-nowrap cursor-pointer"
            >
              <RefreshCw size={13} className={loadingLedger ? 'animate-spin' : ''} aria-hidden="true" />
              <span>Refresh</span>
            </button>

            {ledger.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearLedger()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-400 bg-black border border-neutral-800 rounded-md hover:text-red-400 hover:border-red-900 whitespace-nowrap cursor-pointer"
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Clear Ledger</span>
              </button>
            )}
          </div>
        </div>

        {ledger.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-neutral-500">
            No REST API decisions recorded yet. Run <span className="font-mono text-neutral-300">POST /api/v1/returns/score</span> or <span className="font-mono text-neutral-300">POST /api/v1/returns/batch</span> above to populate the live audit ledger.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-black border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <tr>
                  <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Decision ID / Request</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Source</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Decision</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Risk</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Value</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Refund Gate</th>
                  <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-800/70 text-xs">
                {ledger.map((row) => (
                  <tr key={row.decision_id} className="hover:bg-neutral-900/50">
                    <td className="py-2.5 pl-5 pr-3 font-mono">
                      <div className="text-white font-medium">{row.request_id}</div>
                      <div className="text-[11px] text-neutral-500">{row.decision_id}</div>
                    </td>
                    <td className="py-2.5 px-3 text-neutral-300 whitespace-nowrap">
                      <div>{row.source}</div>
                      <div className="text-[11px] font-mono text-neutral-500 tabular-nums">
                        {row.scored_at.slice(11, 19)} UTC · {row.latency_ms} ms
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <DecisionLabel action={row.decision.action as DecisionAction} size="sm" />
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                      {row.decision.risk_score.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-neutral-300 tabular-nums whitespace-nowrap">
                      {formatCurrency(row.decision.total_value)}
                    </td>
                    <td className="py-2.5 px-3 text-neutral-300 whitespace-nowrap">
                      {formatRefundGateLabel(row.decision.recommended_refund_gate)}
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedEndpointId('get_decision');
                            setPathId(row.decision_id);
                            setBodyText('');
                          }}
                          className="text-neutral-400 hover:text-white cursor-pointer"
                        >
                          Lookup ID
                        </button>
                        <button
                          type="button"
                          onClick={() => onPushToQueue(row.request)}
                          className="font-medium text-white hover:text-neutral-300 cursor-pointer"
                        >
                          Add to Queue
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
