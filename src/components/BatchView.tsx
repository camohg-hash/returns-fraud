import { ChangeEvent, useMemo, useRef, useState } from 'react';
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
import { useToast } from '../toast';

interface BatchViewProps {
  config: RuleConfig;
  onImportToQueue: (requests: ReturnRequest[], replace: boolean) => void;
}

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

export function BatchView({ config, onImportToQueue }: BatchViewProps) {
  const [jsonInput, setJsonInput] = useState<string>(() =>
    DEMO_DATA_ENABLED ? JSON.stringify(PROMPT_SAMPLE_RETURNS, null, 2) : ''
  );
  const [copiedCli, setCopiedCli] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  useToast(importFeedback, 'success');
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
    try {
      await navigator.clipboard.writeText(batchEvaluation.cliText);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1600);
    } catch {
      setCopiedCli(false);
    }
  };

  const handleDownloadCsv = () => {
    if (!batchEvaluation) return;
    const header = ['request_id', 'action', 'risk_score', 'raw_score', 'total_value', 'signals'];
    const rows = batchEvaluation.decisions.map((d) => [
      d.request_id,
      d.action,
      d.risk_score.toFixed(1),
      String(d.raw_score),
      d.total_value.toFixed(2),
      `"${d.signals.map((s) => `${s.name}(+${s.points})`).join('; ')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'returns_fraud_decisions.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = (replace: boolean) => {
    if (!batchEvaluation) return;
    onImportToQueue(batchEvaluation.requests, replace);
    setImportFeedback(
      replace
        ? `Replaced queue with ${batchEvaluation.requests.length} requests`
        : `Merged ${batchEvaluation.requests.length} requests into queue`
    );
    window.setTimeout(() => setImportFeedback(null), 2400);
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
          {importFeedback && (
            <span className="text-xs font-medium text-emerald-400">{importFeedback}</span>
          )}
          <button
            type="button"
            disabled={!batchEvaluation}
            onClick={() => handleImport(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            <Import size={13} aria-hidden="true" />
            <span>Load into Queue</span>
          </button>
        </div>
      </div>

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
