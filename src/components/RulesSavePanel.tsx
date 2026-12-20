import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_RULE_CONDITIONS,
  RETURN_REASONS,
  sanitizeReasonAliases,
  RULE_CONDITION_FIELDS,
  resolveConditions,
  validateRuleConditions,
  type RuleConditions,
  type RuleConfig,
} from '../engine/models';
import { useToast } from '../toast';

interface HistoryItem {
  id: string;
  kind: 'save' | 'reset' | 'restore';
  at: string;
  by: { userId: string; name: string; role: string };
  note: string;
  changes: Array<{ field: string; from: unknown; to: unknown }>;
}

interface Props {
  config: RuleConfig;
  scope: string; // "global" or a shop id
  scopeLabel: string;
  authToken: string | null | undefined;
  canEdit: boolean;
  onChangeConfig: (next: RuleConfig) => void;
  onLoadSaved: (next: RuleConfig) => void;
}

const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') || '(none)' : v === undefined ? '(not set)' : String(v));

export function RulesSavePanel({ config, scope, scopeLabel, authToken, canEdit, onChangeConfig, onLoadSaved }: Props) {
  const [saved, setSaved] = useState<RuleConfig | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useToast(error, 'error');
  useToast(notice, 'success');

  const headers = useMemo(
    () => ({ 'Content-Type': 'application/json', 'X-Requested-With': 'ReturnsFraudConsole', ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) }),
    [authToken]
  );
  const q = `scope=${encodeURIComponent(scope)}`;

  const loadHistory = useCallback(async () => {
    const r = await fetch(`/api/policy/history?${q}&limit=20`, { headers });
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      setHistory(d.items ?? []);
      setTotal(d.total ?? 0);
    }
  }, [headers, q]);

  const loadSaved = useCallback(async () => {
    const r = await fetch(`/api/policy?${q}`, { headers });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.policy) {
      setSaved(d.policy as RuleConfig);
      onLoadSaved(d.policy as RuleConfig);
    }
    await loadHistory();
  }, [headers, q, loadHistory, onLoadSaved]);

  useEffect(() => {
    if (authToken) void loadSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, authToken]);

  const dirty = useMemo(() => {
    if (!saved) return false;
    const a = { ...config, conditions: resolveConditions(config) };
    const b = { ...saved, conditions: resolveConditions(saved) };
    return JSON.stringify(a) !== JSON.stringify(b);
  }, [config, saved]);

  const cond = resolveConditions(config);
  const problems = validateRuleConditions(cond);

  const [aliasText, setAliasText] = useState('');
  const [aliasTouched, setAliasTouched] = useState(false);
  // Show the saved words as text whenever the scope or the saved rules change (unless the user is typing).
  useEffect(() => {
    if (aliasTouched) return;
    setAliasText(Object.entries(config.reasonAliases ?? {}).map(([k, v]) => `${k} = ${v}`).join('\n'));
  }, [config.reasonAliases, aliasTouched]);
  useEffect(() => setAliasTouched(false), [scope, saved]);
  const parseAliases = (text: string) => {
    const map: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const [k, ...rest] = t.split('=');
      map[(k ?? '').trim()] = rest.join('=').trim();
    }
    return sanitizeReasonAliases(map);
  };
  const aliasCheck = parseAliases(aliasText);
  const allProblems = [...problems, ...aliasCheck.errors];

  const setCond = (patch: Partial<RuleConditions>) => onChangeConfig({ ...config, conditions: { ...cond, ...patch } });

  const call = async (path: string, method: string, body: unknown, okMsg: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(path, { method, headers, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError([d.error, ...(d.problems ?? [])].filter(Boolean).join(' ') || 'Could not save.');
        return;
      }
      if (d.policy) {
        setSaved(d.policy);
        onLoadSaved(d.policy);
      }
      setNote('');
      setNotice(d.changed === false ? 'Nothing changed.' : okMsg);
      await loadHistory();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden" aria-label="Save rules and history">
      <div className="px-5 py-4 border-b border-neutral-800">
        <h2 className="text-sm font-semibold text-white">Rules for: {scopeLabel}</h2>
        <p className="mt-0.5 text-xs text-neutral-400">
          Changes you make below are a draft. Test them in the simulator, then press Save. Only saved rules are used to score real returns.
        </p>
      </div>

      <div className={`px-5 py-3 flex flex-wrap items-center gap-3 border-b border-neutral-800 ${dirty ? 'bg-amber-950/30' : ''}`}>
        <span className="text-xs text-neutral-200">{dirty ? 'You have unsaved changes (draft).' : 'Draft matches the saved rules.'}</span>
        {canEdit && (
          <>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              placeholder="Why are you changing this? (optional)"
              className="flex-1 min-w-[200px] bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-white"
              aria-label="Reason for change"
            />
            <button
              type="button"
              disabled={!dirty || busy || allProblems.length > 0}
              onClick={() => void call('/api/policy', 'PUT', { scope, policy: config, note }, 'Rules saved.')}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-white text-black disabled:opacity-40 cursor-pointer"
            >
              Save rules
            </button>
            <button
              type="button"
              disabled={!dirty || busy || !saved}
              onClick={() => saved && onLoadSaved(saved)}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-neutral-900 border border-neutral-700 text-neutral-200 disabled:opacity-40 cursor-pointer"
            >
              Discard draft
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Reset the saved rules for this scope to the defaults?')) void call('/api/policy/reset', 'POST', { scope, note }, 'Rules reset to defaults.');
              }}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-neutral-900 border border-neutral-700 text-neutral-200 disabled:opacity-40 cursor-pointer"
            >
              Reset to defaults
            </button>
          </>
        )}
      </div>

      <div className="px-5 py-4 border-b border-neutral-800">
        <h3 className="text-sm font-semibold text-white">When does a signal fire?</h3>
        <p className="text-xs text-neutral-400 mb-3">These numbers decide when each warning sign counts. Defaults are shown in grey.</p>
        <div className="grid gap-3 md:grid-cols-2">
          {RULE_CONDITION_FIELDS.map((f) => (
            <label key={f.key} className="block">
              <span className="block text-xs font-medium text-neutral-200">{f.label}</span>
              <span className="block text-[11px] text-neutral-400 mb-1">{f.help}</span>
              <input
                type="number"
                min={f.min}
                max={f.max}
                step={1}
                disabled={!canEdit}
                value={Number.isFinite(cond[f.key]) ? cond[f.key] : ''}
                onChange={(e) => setCond({ [f.key]: e.target.value === '' ? NaN : Number(e.target.value) } as Partial<RuleConditions>)}
                className="w-28 bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-white"
              />
              <span className="ml-2 text-[11px] text-neutral-500">default {DEFAULT_RULE_CONDITIONS[f.key]} · allowed {f.min}–{f.max}</span>
            </label>
          ))}
          <label className="block md:col-span-2">
            <span className="block text-xs font-medium text-neutral-200">Product categories that carry high abuse risk</span>
            <span className="block text-[11px] text-neutral-400 mb-1">Comma separated, lower case (for example: electronics, apparel, jewelry).</span>
            <input
              disabled={!canEdit}
              value={cond.highAbuseCategories.join(', ')}
              onChange={(e) => setCond({ highAbuseCategories: e.target.value.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean) })}
              className="w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-white"
            />
          </label>
        </div>
        {allProblems.length > 0 && (
          <ul className="mt-3 text-xs text-red-400 list-disc pl-5" role="alert">
            {allProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="px-5 py-4 border-b border-neutral-800 grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className="block text-xs font-medium text-neutral-200">Always send to review at or above (USD)</span>
          <span className="block text-[11px] text-neutral-400 mb-1">A return worth this much or more is never approved automatically. Leave empty to switch this off. Ask the client which amount to use.</span>
          <input
            type="number"
            min={1}
            disabled={!canEdit}
            value={config.alwaysReviewAbove ?? ''}
            onChange={(e) => onChangeConfig({ ...config, alwaysReviewAbove: e.target.value === '' ? null : Number(e.target.value) })}
            className="w-40 bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-white"
            placeholder="off"
          />
        </label>
        <label className="block">
          <span className="block text-xs font-medium text-neutral-200">This shop's own words for a return reason</span>
          <span className="block text-[11px] text-neutral-400 mb-1">One per line: their word = our reason. Our reasons: {RETURN_REASONS.join(', ')}.</span>
          <textarea
            rows={4}
            disabled={!canEdit}
            value={aliasText}
            onChange={(e) => {
              setAliasTouched(true);
              setAliasText(e.target.value);
              const parsed = parseAliases(e.target.value);
              if (parsed.errors.length === 0) onChangeConfig({ ...config, reasonAliases: parsed.value });
            }}
            placeholder={'too small = wrong_size\nnot what i wanted = changed_mind'}
            className="w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-white font-mono"
          />
        </label>
      </div>

      <div className="px-5 py-4">
        <h3 className="text-sm font-semibold text-white">Change history ({total})</h3>
        {history.length === 0 ? (
          <p className="text-xs text-neutral-400 mt-1">No saved changes yet.</p>
        ) : (
          <ul className="mt-2 space-y-3">
            {history.map((h) => (
              <li key={h.id} className="text-xs text-neutral-300 border border-neutral-800 rounded-md p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong className="text-white">{h.by.name}</strong> ({h.by.role}) ·{' '}
                    {h.kind === 'reset' ? 'reset to defaults' : h.kind === 'restore' ? 'went back to an earlier version' : 'saved changes'} ·{' '}
                    {new Date(h.at).toLocaleString()}
                  </span>
                  {canEdit && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm('Go back to the rules as they were before this change?')) void call(`/api/policy/history/${h.id}/restore`, 'POST', { scope }, 'Earlier rules restored.');
                      }}
                      className="px-2 py-1 rounded-md bg-neutral-900 border border-neutral-700 cursor-pointer disabled:opacity-40"
                    >
                      Undo this change
                    </button>
                  )}
                </div>
                {h.note && <p className="mt-1 text-neutral-400">Reason: {h.note}</p>}
                <ul className="mt-1 font-mono text-[11px] text-neutral-400">
                  {h.changes.slice(0, 12).map((c) => (
                    <li key={c.field}>
                      {c.field}: {show(c.from)} → {show(c.to)}
                    </li>
                  ))}
                  {h.changes.length > 12 && <li>…and {h.changes.length - 12} more</li>}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
