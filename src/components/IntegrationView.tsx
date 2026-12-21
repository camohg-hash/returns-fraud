import { sessionAuthHeader } from '../workspaceApi';
import { useToast } from '../toast';
import { copyText } from '../copyText';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import {
  Decision,
  DecisionAction,
  ReturnRequest,
  RuleConfig,
} from '../engine/models';
import { formatCurrency } from '../engine/agent';
import {
  DEFAULT_ROUTING_POLICY,
  RMS_CONNECTOR_PRESETS,
  RmsFieldMapping,
  RmsPlatformId,
  RmsRoutingPolicy,
  normalizeRmsPayload,
} from '../engine/rmsAdapter';
import { DecisionLabel, RiskRuler } from './RiskRuler';

interface IntegrationViewProps {
  config: RuleConfig;
  onPushToQueue: (request: ReturnRequest) => void;
}

interface WebhookLogItem {
  id: string;
  received_at: string;
  source: string;
  request_id: string;
  action: DecisionAction;
  risk_score: number;
  total_value: number;
  routing_action: string;
  latency_ms: number;
  signals: string[];
  normalized_request: ReturnRequest;
}

interface LiveTestResult {
  delivery_id: string;
  source: string;
  received_at: string;
  latency_ms: number;
  normalized_request: ReturnRequest;
  decision: Decision;
  routing_action: string;
  cli: string;
}

type IntegrationStep = 'map' | 'routing' | 'test' | 'deploy';
type SnippetLang = 'curl' | 'typescript' | 'python';

const MAPPING_FIELD_ROWS: Array<{
  key: keyof RmsFieldMapping;
  label: string;
  group: 'request' | 'customer' | 'item';
}> = [
  { key: 'request_id', label: 'Request / RMA ID', group: 'request' },
  { key: 'order_date', label: 'Order Date', group: 'request' },
  { key: 'return_date', label: 'Return Request Date', group: 'request' },
  { key: 'reason', label: 'Return Reason Code', group: 'request' },
  { key: 'opened', label: 'Item Opened Flag', group: 'request' },
  { key: 'original_packaging', label: 'Original Packaging Flag', group: 'request' },
  { key: 'customer_id', label: 'Customer ID', group: 'customer' },
  { key: 'customer_email', label: 'Customer Email', group: 'customer' },
  { key: 'account_created', label: 'Account Created Date', group: 'customer' },
  { key: 'lifetime_orders', label: 'Lifetime Orders', group: 'customer' },
  { key: 'lifetime_returns', label: 'Lifetime Returns', group: 'customer' },
  { key: 'prior_fraud_flags', label: 'Prior Fraud Flags', group: 'customer' },
  { key: 'loyalty_tier', label: 'Loyalty Tier', group: 'customer' },
  { key: 'items_path', label: 'Line Items Array Path', group: 'item' },
  { key: 'item_sku', label: 'Item SKU (relative)', group: 'item' },
  { key: 'item_name', label: 'Item Name (relative)', group: 'item' },
  { key: 'item_category', label: 'Item Category (relative)', group: 'item' },
  { key: 'item_unit_price', label: 'Item Unit Price (relative)', group: 'item' },
  { key: 'item_quantity', label: 'Item Quantity (relative)', group: 'item' },
];

export function IntegrationView({ config, onPushToQueue }: IntegrationViewProps) {
  const [step, setStep] = useState<IntegrationStep>('map');
  const [platformId, setPlatformId] = useState<RmsPlatformId>('shopify');

  const activePreset = useMemo(
    () => RMS_CONNECTOR_PRESETS.find((p) => p.id === platformId) ?? RMS_CONNECTOR_PRESETS[0],
    [platformId]
  );

  const [mapping, setMapping] = useState<RmsFieldMapping>(() => ({
    ...RMS_CONNECTOR_PRESETS[0].mapping,
  }));
  const [reasonAliasesText, setReasonAliasesText] = useState<string>(() =>
    JSON.stringify(RMS_CONNECTOR_PRESETS[0].reasonAliases, null, 2)
  );
  const [rawPayloadText, setRawPayloadText] = useState<string>(() =>
    JSON.stringify(RMS_CONNECTOR_PRESETS[0].samplePayload, null, 2)
  );
  const [routingPolicy, setRoutingPolicy] = useState<RmsRoutingPolicy>(
    DEFAULT_ROUTING_POLICY
  );

  const [isSending, setIsSending] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  useToast(testError, 'error');
  const [liveResult, setLiveResult] = useState<LiveTestResult | null>(null);
  const [pushedId, setPushedId] = useState<string | null>(null);

  const [logs, setLogs] = useState<WebhookLogItem[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const [snippetLang, setSnippetLang] = useState<SnippetLang>('curl');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  useToast(copiedKey ? 'Copied to clipboard' : null, 'success');

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-fraud-agent-host.example.com';

  const handleSelectPlatform = (id: RmsPlatformId) => {
    const preset = RMS_CONNECTOR_PRESETS.find((p) => p.id === id) ?? RMS_CONNECTOR_PRESETS[0];
    setPlatformId(id);
    setMapping({ ...preset.mapping });
    setReasonAliasesText(JSON.stringify(preset.reasonAliases, null, 2));
    setRawPayloadText(JSON.stringify(preset.samplePayload, null, 2));
    setLiveResult(null);
    setTestError(null);
  };

  const parsedPreview = useMemo(() => {
    try {
      const parsedPayload = JSON.parse(rawPayloadText);
      if (!parsedPayload || typeof parsedPayload !== 'object' || Array.isArray(parsedPayload)) {
        return { error: 'RMS payload must be a JSON object.', normalized: null, aliases: {} };
      }
      let aliases: Record<string, string> = {};
      if (reasonAliasesText.trim()) {
        const parsedAliases = JSON.parse(reasonAliasesText);
        if (parsedAliases && typeof parsedAliases === 'object' && !Array.isArray(parsedAliases)) {
          aliases = parsedAliases as Record<string, string>;
        }
      }
      const normalized = normalizeRmsPayload(
        parsedPayload as Record<string, unknown>,
        mapping,
        aliases
      );
      return { error: null, normalized, aliases, payload: parsedPayload };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Invalid JSON in payload or reason aliases.',
        normalized: null,
        aliases: {},
      };
    }
  }, [rawPayloadText, mapping, reasonAliasesText]);

  const fetchLogs = async () => {
    setLoadingLogs(true);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
        },
        body: JSON.stringify({ method: 'GET', path: '/api/v1/webhooks/logs' }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { logs?: WebhookLogItem[] };
        setLogs(Array.isArray(data.logs) ? data.logs : []);
      }
    } catch {
      // ignore transient poll errors
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    void fetchLogs();
  }, []);

  const handleSendLiveWebhook = async () => {
    if (parsedPreview.error || !parsedPreview.payload) {
      setTestError(parsedPreview.error || 'Fix payload JSON errors before testing.');
      return;
    }
    setIsSending(true);
    setTestError(null);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
        },
        body: JSON.stringify({
          method: 'POST',
          path: '/api/v1/webhooks/rms',
          sourceHeader: activePreset.id,
          body: {
            source: activePreset.name,
            payload: parsedPreview.payload,
            mapping,
            reasonAliases: parsedPreview.aliases,
            config,
            routingPolicy,
          },
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setTestError(data?.error || `Server responded with HTTP ${resp.status}`);
        return;
      }
      setLiveResult(data as LiveTestResult);
      await fetchLogs();
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Network request failed.');
    } finally {
      setIsSending(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      await fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
        },
        body: JSON.stringify({ method: 'DELETE', path: '/api/v1/webhooks/logs' }),
      });
      setLogs([]);
    } catch {
      // ignore
    }
  };

  const codeSnippets = useMemo(() => {
    const endpoint = `${origin}/api/v1/webhooks/rms`;
    const sampleBody = JSON.stringify(
      {
        source: activePreset.name,
        payload: parsedPreview.payload ?? activePreset.samplePayload,
        mapping,
        reasonAliases: parsedPreview.aliases,
        routingPolicy,
      },
      null,
      2
    );

    const curl = `curl -X POST "${endpoint}" \\
  -H "Content-Type: application/json" \\
  -H "X-RMS-Source: ${activePreset.id}" \\
  -d '${sampleBody.replace(/'/g, "'\\''")}'`;

    const typescript = `import crypto from 'node:crypto';

const FRAUD_AGENT_URL = '${endpoint}';

const FIELD_MAPPING = ${JSON.stringify(mapping, null, 2)};
const REASON_ALIASES = ${JSON.stringify(parsedPreview.aliases, null, 2)};

export async function scoreRmsReturn(rawRmsPayload: Record<string, unknown>) {
  const body = JSON.stringify({
    source: '${activePreset.name}',
    payload: rawRmsPayload,
    mapping: FIELD_MAPPING,
    reasonAliases: REASON_ALIASES,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-RMS-Source': '${activePreset.id}',
  };

  // Optional HMAC-SHA256 signing when RMS_WEBHOOK_SECRET is configured
  if (process.env.RMS_WEBHOOK_SECRET) {
    headers['X-Webhook-Signature'] =
      'sha256=' +
      crypto
        .createHmac('sha256', process.env.RMS_WEBHOOK_SECRET)
        .update(body)
        .digest('hex');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

  try {
    const res = await fetch(FRAUD_AGENT_URL, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
    return await res.json();
  } catch {
    // Fail-safe fallback so RMA intake never blocks on network timeouts
    return {
      decision: { action: '${routingPolicy.timeoutFallback}', risk_score: null, signals: [] },
      routing_action: 'Fallback triggered: route to ${routingPolicy.timeoutFallback}',
    };
  } finally {
    clearTimeout(timer);
  }
}`;

    const python = `import hashlib
import hmac
import json
import os
import requests

FRAUD_AGENT_URL = "${endpoint}"
FIELD_MAPPING = ${JSON.stringify(mapping, null, 2)}
REASON_ALIASES = ${JSON.stringify(parsedPreview.aliases, null, 2)}


def evaluate_rms_return(raw_payload: dict) -> dict:
    body_dict = {
        "source": "${activePreset.name}",
        "payload": raw_payload,
        "mapping": FIELD_MAPPING,
        "reasonAliases": REASON_ALIASES,
    }
    raw_bytes = json.dumps(body_dict).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "X-RMS-Source": "${activePreset.id}",
    }

    secret = os.getenv("RMS_WEBHOOK_SECRET")
    if secret:
        sig = hmac.new(secret.encode("utf-8"), raw_bytes, hashlib.sha256).hexdigest()
        headers["X-Webhook-Signature"] = f"sha256={sig}"

    try:
        resp = requests.post(FRAUD_AGENT_URL, data=raw_bytes, headers=headers, timeout=3.0)
        resp.raise_for_status()
        return resp.json()
    except requests.RequestException:
        return {
            "decision": {"action": "${routingPolicy.timeoutFallback}", "risk_score": None},
            "routing_action": "Fail-safe fallback applied due to timeout",
        }`;

    return { curl, typescript, python };
  }, [origin, activePreset, mapping, parsedPreview, routingPolicy]);

  const handleCopy = async (key: string, text: string) => {
    if (await copyText(text, { silent: true })) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } else {
      setCopiedKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* 4-Step Integration Pipeline Bar */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Universal Returns Management System Integration
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Connect Shopify, Loop, Narvar, Returnly, or any custom ERP/WMS in four deterministic steps.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
            {(
              [
                { id: 'map', label: '01. Schema Mapper' },
                { id: 'routing', label: '02. Decision Routing' },
                { id: 'test', label: '03. Live Webhook Test' },
                { id: 'deploy', label: '04. SDK & Deploy' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  step === item.id
                    ? 'bg-white text-black'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {/* Connector Selector Strip */}
        <div className="mt-4 pt-4 border-t border-neutral-800/80 flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-neutral-400 mr-1">Target RMS:</span>
          {RMS_CONNECTOR_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => handleSelectPlatform(preset.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                platformId === preset.id
                  ? 'bg-white text-black border-white'
                  : 'bg-black text-neutral-300 border-neutral-800 hover:bg-neutral-900 hover:text-white'
              }`}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </section>

      {/* STEP 1: SCHEMA MAPPER */}
      {step === 'map' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Raw RMS Payload + Reason Aliases */}
          <section className="xl:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
            <div className="p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-white">
                  Incoming {activePreset.name} Payload
                </h3>
                <span className="text-xs font-mono text-neutral-400">
                  {activePreset.webhookEvent}
                </span>
              </div>
              <p className="mt-1 text-xs text-neutral-400">{activePreset.description}</p>
              <textarea
                value={rawPayloadText}
                onChange={(e) => setRawPayloadText(e.target.value)}
                spellCheck={false}
                aria-label="Raw RMS JSON payload"
                className="mt-3 w-full h-72 p-3 font-mono text-xs leading-relaxed bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none resize-y"
              />
            </div>

            <div className="p-4">
              <h3 className="text-xs font-semibold text-white">
                Reason Code Normalization Map
              </h3>
              <p className="mt-0.5 text-xs text-neutral-400">
                Map RMS-specific reason slugs to fraud agent tokens (wardrobing, empty_box, counterfeit_swap, defective, not_as_described).
              </p>
              <textarea
                value={reasonAliasesText}
                onChange={(e) => setReasonAliasesText(e.target.value)}
                spellCheck={false}
                aria-label="Reason code alias map JSON"
                className="mt-2.5 w-full h-28 p-3 font-mono text-xs leading-relaxed bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none resize-y"
              />
            </div>

            {parsedPreview.error && (
              <div className="px-4 py-3 bg-red-950/60 text-xs font-mono text-red-200">
                {parsedPreview.error}
              </div>
            )}
          </section>

          {/* Right: Dot-Path Mapping Matrix + Live Canonical Output */}
          <section className="xl:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
            <div className="px-5 py-4 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-white">
                  Field Path Mapping Matrix
                </h3>
                <p className="mt-0.5 text-xs text-neutral-400">
                  Dot-notation paths resolved safely from the incoming RMS JSON into canonical ReturnRequest fields.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep('routing')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
              >
                <span>Next: Decision Routing</span>
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-x-auto max-h-[380px]">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-neutral-950 border-b border-neutral-800 text-xs font-medium text-neutral-400">
                  <tr>
                    <th className="py-2 pl-5 pr-3 whitespace-nowrap">Canonical Field</th>
                    <th className="py-2 px-3 whitespace-nowrap">RMS JSON Path</th>
                    <th className="py-2 pl-3 pr-5 whitespace-nowrap">Resolved Preview</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {MAPPING_FIELD_ROWS.map((row) => {
                    const norm = parsedPreview.normalized;
                    let resolvedDisplay = '—';
                    if (norm) {
                      if (row.key === 'request_id') resolvedDisplay = norm.request_id;
                      else if (row.key === 'order_date') resolvedDisplay = norm.order_date.slice(0, 10);
                      else if (row.key === 'return_date') resolvedDisplay = norm.return_date.slice(0, 10);
                      else if (row.key === 'reason') resolvedDisplay = norm.reason;
                      else if (row.key === 'opened') resolvedDisplay = String(norm.opened);
                      else if (row.key === 'original_packaging') resolvedDisplay = String(norm.original_packaging);
                      else if (row.key === 'customer_id') resolvedDisplay = norm.customer.customer_id;
                      else if (row.key === 'customer_email') resolvedDisplay = norm.customer.email;
                      else if (row.key === 'account_created') resolvedDisplay = norm.customer.account_created.slice(0, 10);
                      else if (row.key === 'lifetime_orders') resolvedDisplay = String(norm.customer.lifetime_orders);
                      else if (row.key === 'lifetime_returns') resolvedDisplay = String(norm.customer.lifetime_returns);
                      else if (row.key === 'prior_fraud_flags') resolvedDisplay = String(norm.customer.prior_fraud_flags);
                      else if (row.key === 'loyalty_tier') resolvedDisplay = String(norm.customer.loyalty_tier ?? 'standard');
                      else if (row.key === 'items_path') resolvedDisplay = `${norm.items.length} item(s)`;
                      else if (row.key === 'item_sku') resolvedDisplay = norm.items[0]?.sku ?? '—';
                      else if (row.key === 'item_name') resolvedDisplay = norm.items[0]?.name ?? '—';
                      else if (row.key === 'item_category') resolvedDisplay = norm.items[0]?.category ?? '—';
                      else if (row.key === 'item_unit_price') resolvedDisplay = formatCurrency(norm.items[0]?.unit_price ?? 0);
                      else if (row.key === 'item_quantity') resolvedDisplay = String(norm.items[0]?.quantity ?? 1);
                    }

                    return (
                      <tr key={row.key} className="hover:bg-neutral-900/60">
                        <td className="py-2 pl-5 pr-3 font-medium text-neutral-200 whitespace-nowrap">
                          {row.label}
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={mapping[row.key]}
                            onChange={(e) =>
                              setMapping({ ...mapping, [row.key]: e.target.value })
                            }
                            className="w-full h-7 px-2 font-mono text-xs bg-black text-neutral-100 border border-neutral-800 rounded-sm focus:border-neutral-400 focus:outline-none"
                          />
                        </td>
                        <td className="py-2 pl-3 pr-5 font-mono text-neutral-400 truncate max-w-[180px]">
                          {resolvedDisplay}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="p-4 bg-black/50">
              <p className="text-xs font-medium text-neutral-400 mb-1.5">
                Normalized Canonical Request Preview
              </p>
              <pre className="p-3 bg-black border border-neutral-800 text-neutral-100 rounded-md font-mono text-xs overflow-x-auto max-h-44">
                {parsedPreview.normalized
                  ? JSON.stringify(parsedPreview.normalized, null, 2)
                  : 'Resolve payload JSON errors to inspect normalized output.'}
              </pre>
            </div>
          </section>
        </div>
      )}

      {/* STEP 2: DECISION ROUTING & FAIL-SAFE */}
      {step === 'routing' && (
        <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
          <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white">
                RMS Workflow Routing &amp; Fail-Safe Policy
              </h3>
              <p className="mt-0.5 text-xs text-neutral-400">
                Define how your returns portal and warehouse management system act on each decision returned by the scoring API.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStep('test')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
            >
              <span>Next: Test Live Pipeline</span>
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="p-5 grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <DecisionLabel action="approve" size="md" />
                <span className="text-xs font-mono text-neutral-400 tabular-nums">
                  &lt; {config.manualReviewThreshold} pts
                </span>
              </div>
              <textarea
                rows={3}
                value={routingPolicy.approveAction}
                onChange={(e) =>
                  setRoutingPolicy({ ...routingPolicy, approveAction: e.target.value })
                }
                aria-label="Approve routing action"
                className="w-full p-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <DecisionLabel action="manual_review" size="md" />
                <span className="text-xs font-mono text-neutral-400 tabular-nums">
                  {config.manualReviewThreshold}–{config.denyThreshold - 1} pts
                </span>
              </div>
              <textarea
                rows={3}
                value={routingPolicy.manualReviewAction}
                onChange={(e) =>
                  setRoutingPolicy({ ...routingPolicy, manualReviewAction: e.target.value })
                }
                aria-label="Manual review routing action"
                className="w-full p-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <DecisionLabel action="deny" size="md" />
                <span className="text-xs font-mono text-neutral-400 tabular-nums">
                  ≥ {config.denyThreshold} pts
                </span>
              </div>
              <textarea
                rows={3}
                value={routingPolicy.denyAction}
                onChange={(e) =>
                  setRoutingPolicy({ ...routingPolicy, denyAction: e.target.value })
                }
                aria-label="Deny routing action"
                className="w-full p-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-6 bg-black/50">
            <div>
              <label
                htmlFor="timeout-fallback"
                className="block text-xs font-semibold text-white"
              >
                API Timeout / Network Fail-Safe Decision
              </label>
              <p className="mt-0.5 text-xs text-neutral-400">
                Action taken by the RMS middleware if the scoring endpoint exceeds its 3-second SLA.
              </p>
              <select
                id="timeout-fallback"
                value={routingPolicy.timeoutFallback}
                onChange={(e) =>
                  setRoutingPolicy({
                    ...routingPolicy,
                    timeoutFallback: e.target.value as DecisionAction,
                  })
                }
                className="mt-2 h-9 px-3 text-xs font-medium bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              >
                <option value="manual_review">Route to Manual Review (recommended fail-safe)</option>
                <option value="approve">Fail-open to Approve (zero customer friction)</option>
                <option value="deny">Fail-closed to Deny (maximum loss prevention)</option>
              </select>
            </div>

            <div>
              <span className="block text-xs font-semibold text-white">
                Warehouse Intake Gate
              </span>
              <p className="mt-0.5 text-xs text-neutral-400">
                Attach mandatory serial-number verification instructions whenever the serial_swap_risk signal fires.
              </p>
              <label className="mt-2.5 inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={routingPolicy.enforceSerialGate}
                  onChange={(e) =>
                    setRoutingPolicy({
                      ...routingPolicy,
                      enforceSerialGate: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Require intake serial scan for electronics ≥ {formatCurrency(config.serialSwapMinPrice)}</span>
              </label>
            </div>
          </div>
        </section>
      )}

      {/* STEP 3: LIVE WEBHOOK & API TESTER */}
      {step === 'test' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Dispatch & Response */}
          <section className="xl:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Live Webhook Test Runner
                </h3>
                <p className="mt-0.5 text-xs text-neutral-400 font-mono">
                  POST {origin}/api/v1/webhooks/rms
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isSending || Boolean(parsedPreview.error)}
                  onClick={handleSendLiveWebhook}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  <Send size={13} aria-hidden="true" />
                  <span>{isSending ? 'Dispatching...' : `Send ${activePreset.name} Event`}</span>
                </button>
              </div>
            </div>

            {testError && (
              <div className="px-5 py-3 bg-red-950/60 text-xs font-mono text-red-200">
                {testError}
              </div>
            )}

            {liveResult ? (
              <div className="p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="text-xs text-neutral-400 font-mono">
                      HTTP 200 OK · {liveResult.latency_ms} ms · {liveResult.delivery_id}
                    </div>
                    <div className="mt-1.5 flex items-center gap-3">
                      <span className="font-mono text-base font-semibold text-white">
                        {liveResult.decision.request_id}
                      </span>
                      <DecisionLabel action={liveResult.decision.action} size="md" />
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onPushToQueue(liveResult.normalized_request);
                        setPushedId(liveResult.delivery_id);
                        window.setTimeout(() => setPushedId(null), 2000);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                    >
                      {pushedId === liveResult.delivery_id ? (
                        <>
                          <Check size={13} className="text-emerald-400" aria-hidden="true" />
                          <span>Pushed to Queue</span>
                        </>
                      ) : (
                        <>
                          <span>Push to Review Queue</span>
                          <ArrowRight size={13} aria-hidden="true" />
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <RiskRuler
                  score={liveResult.decision.risk_score}
                  manualReviewThreshold={config.manualReviewThreshold}
                  denyThreshold={config.denyThreshold}
                />

                <div className="p-3 bg-black border border-neutral-800 rounded-md text-xs">
                  <span className="font-semibold text-white">RMS Routing Instruction: </span>
                  <span className="text-neutral-300">{liveResult.routing_action}</span>
                </div>

                <div>
                  <p className="text-xs font-medium text-neutral-400 mb-1.5">
                    Server API JSON Response
                  </p>
                  <pre className="p-3 bg-black border border-neutral-800 text-neutral-100 rounded-md font-mono text-xs overflow-x-auto max-h-64">
                    {JSON.stringify(liveResult, null, 2)}
                  </pre>
                </div>
              </div>
            ) : (
              <div className="px-5 py-12 text-center text-xs text-neutral-400">
                Click <span className="font-medium text-white">Send {activePreset.name} Event</span> to execute an end-to-end HTTP POST against the live Express scoring server and inspect the normalized decision response.
              </div>
            )}
          </section>

          {/* Recent Webhook Delivery Log */}
          <aside className="xl:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
            <div className="px-4 py-3.5 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-white">
                  Recent Webhook Deliveries ({logs.length})
                </h3>
                <p className="text-xs text-neutral-400">Live in-memory log from GET /api/v1/webhooks/logs</p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void fetchLogs()}
                  aria-label="Refresh webhook logs"
                  className="p-1.5 text-neutral-400 hover:text-white border border-neutral-800 rounded-md cursor-pointer"
                >
                  <RefreshCw size={13} className={loadingLogs ? 'animate-spin' : ''} />
                </button>
                {logs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearLogs()}
                    aria-label="Clear webhook logs"
                    className="p-1.5 text-neutral-400 hover:text-red-400 border border-neutral-800 rounded-md cursor-pointer"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>

            {logs.length === 0 ? (
              <div className="p-6 text-center text-xs text-neutral-400">
                No webhook deliveries recorded yet. Send a test event to verify your live endpoint.
              </div>
            ) : (
              <ul className="divide-y divide-neutral-800/70 max-h-[460px] overflow-y-auto">
                {logs.map((entry) => (
                  <li key={entry.id} className="p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-white">
                          {entry.request_id}
                        </span>
                        <span className="text-neutral-600">·</span>
                        <span className="text-neutral-300">{entry.source}</span>
                      </div>
                      <DecisionLabel action={entry.action} size="sm" />
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono text-neutral-400 tabular-nums">
                      <span>
                        risk={entry.risk_score.toFixed(1)} · {formatCurrency(entry.total_value)}
                      </span>
                      <span>{entry.latency_ms} ms</span>
                    </div>
                    <p className="text-xs text-neutral-400">{entry.routing_action}</p>
                    <div className="pt-1 flex items-center justify-between">
                      <span className="text-[11px] font-mono text-neutral-500">
                        {entry.received_at.slice(11, 19)} UTC
                      </span>
                      <button
                        type="button"
                        onClick={() => onPushToQueue(entry.normalized_request)}
                        className="text-xs font-medium text-white hover:text-neutral-300 cursor-pointer"
                      >
                        Add to Queue
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}

      {/* STEP 4: DEPLOY SDK & PRODUCTION SNIPPETS */}
      {step === 'deploy' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-8 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
                {(
                  [
                    { id: 'curl', label: 'cURL' },
                    { id: 'typescript', label: 'TypeScript / Node' },
                    { id: 'python', label: 'Python' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSnippetLang(tab.id)}
                    className={`px-3 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                      snippetLang === tab.id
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
                onClick={() => handleCopy(snippetLang, codeSnippets[snippetLang])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                {copiedKey === snippetLang ? (
                  <>
                    <Check size={13} className="text-emerald-400" aria-hidden="true" />
                    <span>Copied Snippet</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} aria-hidden="true" />
                    <span>Copy Code</span>
                  </>
                )}
              </button>
            </div>

            <pre className="p-5 bg-black text-neutral-100 font-mono text-xs leading-relaxed overflow-x-auto max-h-[520px]">
              {codeSnippets[snippetLang]}
            </pre>
          </section>

          <aside className="lg:col-span-4 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
            <div className="p-5">
              <h3 className="text-xs font-semibold text-white">
                Production Rollout Checklist
              </h3>
              <ol className="mt-3 space-y-3 text-xs text-neutral-400 list-decimal pl-4">
                <li>
                  <span className="font-medium text-white">Shadow mode first:</span> Mirror live RMA webhooks to <span className="font-mono text-neutral-200">/api/v1/webhooks/rms</span> for 7 days and compare against historical chargebacks.
                </li>
                <li>
                  <span className="font-medium text-white">Enable HMAC signing:</span> Set <span className="font-mono text-neutral-200">RMS_WEBHOOK_SECRET</span> in server secrets and pass <span className="font-mono text-neutral-200">X-Webhook-Signature</span> on every call.
                </li>
                <li>
                  <span className="font-medium text-white">Enforce 3s timeout fallback:</span> Keep <span className="font-mono text-neutral-200">{routingPolicy.timeoutFallback}</span> as fallback so customer RMA creation never stalls.
                </li>
                <li>
                  <span className="font-medium text-white">Gate warehouse intake:</span> Print serial verification flags from <span className="font-mono text-neutral-200">decision.intake_notes</span> onto receiving dock slips.
                </li>
              </ol>
            </div>

            <div className="p-5 space-y-2 text-xs">
              <h3 className="font-semibold text-white">Active REST Endpoints</h3>
              <div className="space-y-1.5 font-mono text-[11px] text-neutral-400">
                <div>POST /api/v1/returns/score</div>
                <div>POST /api/v1/returns/batch</div>
                <div>GET  /api/v1/decisions</div>
                <div>GET  /api/v1/decisions/:id</div>
                <div>GET  /api/v1/signals</div>
                <div>GET  /api/v1/policy · PUT /api/v1/policy</div>
                <div>POST /api/v1/webhooks/rms</div>
                <div>GET  /api/v1/openapi.json</div>
                <div>GET  /api/v1/health</div>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
