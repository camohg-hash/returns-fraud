import { sessionAuthHeader } from '../workspaceApi';
import { ChangeEvent, useMemo, useRef, useState } from 'react';
import { copyText } from '../copyText';
import {
  Check,
  Copy,
  Download,
  FileUp,
  Import,
  Play,
  RotateCcw,
} from 'lucide-react';
import { ReturnRequest, RuleConfig } from '../engine/models';
import {
  ReturnsFraudAgent,
  formatCliBatch,
  formatCurrency,
} from '../engine/agent';
import { DEMO_DATA_ENABLED, EXTENDED_SAMPLE_RETURNS, PROMPT_SAMPLE_RETURNS } from '../engine/sampleData';
import { DecisionLabel } from './RiskRuler';
import { buildBatchCsv } from '../engine/queueCsv';

interface BatchViewProps {
  config: RuleConfig;
  shops: Array<{ id: string; name: string }>;
  /** Called after the server has scored and saved the batch (so the browser adds no second audit entries). */
  onImportToQueue: (requests: ReturnRequest[], replace: boolean, alreadyAudited?: boolean) => void;
}

// API-13: returns that come from the built-in sample files are test data, never live returns.
const SAMPLE_REQUEST_IDS = new Set(
  [...PROMPT_SAMPLE_RETURNS, ...EXTENDED_SAMPLE_RETURNS].map((r) => r.request_id)
);

function validateAndParseRequests(raw: string): {
  requests: ReturnRequest[] | null;
  error: string | null;
} {
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    if (list.length === 0) {
      return { requests: null, error: 'JSON array is empty. Provide at least one return request.' };
    }
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || typeof r !== 'object') {
        return { requests: null, error: `Entry #${i + 1} is not an object.` };
      }
      if (!r.request_id || !r.customer || !Array.isArray(r.items)) {
        return {
          requests: null,
          error: `Entry #${i + 1} must include "request_id", "customer", and an "items" array.`,
        };
      }
    }
    return { requests: list as ReturnRequest[], error: null };
  } catch (err) {
    return {
      requests: null,
      error: err instanceof Error ? err.message : 'Invalid JSON syntax.',
    };
  }
}

export function BatchView({ config, shops, onImportToQueue }: BatchViewProps) {
  const [jsonInput, setJsonInput] = useState<string>(() =>
    DEMO_DATA_ENABLED ? JSON.stringify(PROMPT_SAMPLE_RETURNS, null, 2) : ''
  );
  const [copiedCli, setCopiedCli] = useState(false);
  // The result message stays on screen until the person closes it.
  const [importFeedback, setImportFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [shopId, setShopId] = useState('');
  const [saving, setSaving] = useState(false);
  const batchKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const parsedResult = useMemo(() => validateAndParseRequests(jsonInput), [jsonInput]);

  const batchEvaluation = useMemo(() => {
    if (!parsedResult.requests) return null;
    const agent = new ReturnsFraudAgent(config);
    const { decisions, summary } = agent.processBatch(parsedResult.requests);
    const cliText = formatCliBatch(decisions, summary);
    return {
      requests: parsedResult.requests,
      decisions,
      summary,
      cliText,
    };
  }, [parsedResult, config]);

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setJsonInput(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleCopyCli = async () => {
    if (!batchEvaluation) return;
    if (await copyText(batchEvaluation.cliText)) {
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1600);
    } else {
      setCopiedCli(false);
    }
  };

  const handleDownloadCsv = () => {
    if (!batchEvaluation) return;
    const csv = buildBatchCsv(batchEvaluation.decisions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'returns_fraud_decisions.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const isTestData =
    !!batchEvaluation &&
    batchEvaluation.requests.length > 0 &&
    batchEvaluation.requests.every((r) => SAMPLE_REQUEST_IDS.has(r.request_id));

  // Score on the server with the chosen shop's saved rules, so every return gets a real, saved audit entry.
  const handleImport = async () => {
    if (!batchEvaluation || saving) return;
    if (!shopId) {
      setImportFeedback({ ok: false, text: 'Choose a shop first. Every return must belong to a shop.' });
      return;
    }
    const requests = batchEvaluation.requests.map((r) => ({ ...r, merchant_id: shopId }));
    // The same input reuses the same key, so pressing the button twice never scores a return twice.
    const fingerprint = `${shopId}|${requests.map((r) => r.request_id).join(',')}`;
    if (batchKeyRef.current?.fingerprint !== fingerprint) {
      batchKeyRef.current = {
        fingerprint,
        key: `console-batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      };
    }
    setSaving(true);
    setImportFeedback(null);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader() },
        body: JSON.stringify({
          method: 'POST',
          path: '/api/v1/returns/batch',
          idempotencyKey: batchKeyRef.current.key,
          sourceHeader: isTestData ? 'batch-test-data' : 'batch-console',
          body: { requests, source: isTestData ? 'batch-test-data' : 'batch-console' },
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        count?: number;
        error?: { message?: string } | string;
        message?: string;
      };
      if (!resp.ok) {
        const msg =
          typeof json.error === 'string'
            ? json.error
            : json.error?.message || json.message || 'The server could not score this batch.';
        setImportFeedback({ ok: false, text: `Nothing was saved. ${msg}` });
        return;
      }
      onImportToQueue(requests, false, true);
      const shopName = shops.find((s) => s.id === shopId)?.name ?? shopId;
      setImportFeedback({
        ok: true,
        text: `${json.count ?? requests.length} returns scored and saved for ${shopName}${isTestData ? ' (marked as test data)' : ''}. Each one has an audit entry.`,
      });
    } catch {
      setImportFeedback({ ok: false, text: 'Nothing was saved. Could not reach the server.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Utility Bar */}
      <div className="bg-neutral-950 border border-neutral-800 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setJsonInput(JSON.stringify(PROMPT_SAMPLE_RETURNS, null, 2))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Load sample_returns.json (3)</span>
          </button>

          <button
            type="button"
            onClick={() => setJsonInput(JSON.stringify(EXTENDED_SAMPLE_RETURNS, null, 2))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
          >
            <Play size={13} aria-hidden="true" />
            <span>Load Extended Dataset (8)</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap cursor-pointer"
          >
            <FileUp size={13} aria-hidden="true" />
            <span>Upload JSON File</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isTestData && (
            <span className="px-2 py-1 text-[11px] font-semibold text-amber-300 bg-amber-950/60 border border-amber-900 rounded-md">
              Test data
            </span>
          )}
          <label htmlFor="batch-shop" className="sr-only">Shop</label>
          <select
            id="batch-shop"
            value={shopId}
            onChange={(e) => setShopId(e.target.value)}
            className="h-8 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-200 focus:border-neutral-500 focus:outline-none"
          >
            <option value="">Choose a shop…</option>
            {shops.map((sh) => (
              <option key={sh.id} value={sh.id}>{sh.name}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={!batchEvaluation || saving}
            onClick={() => void handleImport()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            <Import size={13} aria-hidden="true" />
            <span>{saving ? 'Scoring…' : 'Score and save to Queue'}</span>
          </button>
        </div>
      </div>

      {importFeedback && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 px-4 py-2.5 text-xs rounded-lg border ${
            importFeedback.ok
              ? 'text-emerald-300 bg-emerald-950/40 border-emerald-900'
              : 'text-red-200 bg-red-950/60 border-red-900'
          }`}
        >
          <span>{importFeedback.text}</span>
          <button type="button" onClick={() => setImportFeedback(null)} className="font-semibold underline cursor-pointer">
            Close
          </button>
        </div>
      )}

      <p className="text-[11px] text-neutral-500">
        The output below is a preview in your browser only. It is saved only when you press "Score and save to Queue",
        which scores each return on the server with the chosen shop's rules.
      </p>

      {/* Two-Column Batch Editor & Output */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* JSON Input */}
        <section className="lg:col-span-6 bg-neutral-950 border border-neutral-800 rounded-lg flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-800 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-white">Batch Input JSON</h2>
            <span className="text-xs text-neutral-400 font-mono tabular-nums">
              {parsedResult.requests
                ? `${parsedResult.requests.length} request${parsedResult.requests.length === 1 ? '' : 's'} parsed`
                : 'Parse error'}
            </span>
          </div>

          <textarea
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            spellCheck={false}
            aria-label="Batch JSON input"
            className="w-full flex-1 min-h-[460px] p-4 font-mono text-xs leading-relaxed text-neutral-200 bg-black focus:outline-none resize-y"
          />

          {parsedResult.error && (
            <div className="px-4 py-3 bg-red-950/60 border-t border-red-900/80 text-xs text-red-200 font-mono">
              {parsedResult.error}
            </div>
          )}
        </section>

        {/* CLI Output & Structured Table */}
        <section className="lg:col-span-6 bg-neutral-950 border border-neutral-800 rounded-lg flex flex-col overflow-hidden divide-y divide-neutral-800">
          {/* CLI Output Block */}
          <div className="p-4">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h2 className="text-xs font-semibold text-white">CLI Batch Output</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!batchEvaluation}
                  onClick={handleCopyCli}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  {copiedCli ? (
                    <>
                      <Check size={12} className="text-emerald-400" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} aria-hidden="true" />
                      <span>Copy Output</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={!batchEvaluation}
                  onClick={handleDownloadCsv}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  <Download size={12} aria-hidden="true" />
                  <span>Download CSV</span>
                </button>
              </div>
            </div>

            <pre className="p-4 bg-black border border-neutral-800 text-neutral-100 rounded-md font-mono text-xs leading-6 overflow-x-auto tabular-nums min-h-[130px]">
              {batchEvaluation
                ? batchEvaluation.cliText
                : 'Fix JSON syntax errors to run the batch scoring engine.'}
            </pre>
          </div>

          {/* Structured Results Table */}
          <div className="flex-1 overflow-x-auto">
            {batchEvaluation ? (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                    <th className="py-2.5 pl-4 pr-3 whitespace-nowrap">Request</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Decision</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Risk</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Value</th>
                    <th className="py-2.5 pl-3 pr-4 whitespace-nowrap">Signals</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {batchEvaluation.decisions.map((d) => (
                    <tr key={d.request_id} className="hover:bg-neutral-900/60">
                      <td className="py-2.5 pl-4 pr-3 font-mono font-semibold text-white whitespace-nowrap">
                        {d.request_id}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <DecisionLabel action={d.action} size="sm" />
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                        {d.risk_score.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-neutral-300 tabular-nums whitespace-nowrap">
                        {formatCurrency(d.total_value)}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 font-mono text-neutral-400">
                        {d.signals.length === 0
                          ? 'None'
                          : d.signals.map((s) => `${s.name}(+${s.points})`).join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-6 text-xs text-neutral-400">
                No valid batch results available.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
