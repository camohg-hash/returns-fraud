import { useEffect, useMemo, useState } from 'react';
import { copyText } from '../copyText';
import {
  Check,
  Copy,
  Download,
  Mail,
  MessageSquarePlus,
  RotateCcw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Decision, ReturnRequest } from '../engine/models';
import {
  FRAUD_RESPONSE_CATEGORIES,
  FraudResponseCategoryId,
  RESPONSE_TONE_LABELS,
  ResponseTone,
  detectRecommendedFraudResponseCategory,
  generateTemplatedFraudResponse,
} from '../engine/fraudResponseTemplates';
import { toast, useToast } from '../toast';

interface ResponseDraftDialogProps {
  open: boolean;
  request: ReturnRequest;
  decision: Decision;
  canAddNote: boolean;
  /** Signed-in session, to email the reply to the customer. */
  authToken?: string | null;
  onLogDraftInNotes?: (summaryText: string) => void;
  onClose: () => void;
}

const TONE_OPTIONS: ReadonlyArray<ResponseTone> = [
  'firm_policy',
  'empathetic',
  'verification_request',
];

export function ResponseDraftDialog({
  open,
  request,
  decision,
  canAddNote,
  authToken = null,
  onLogDraftInNotes,
  onClose,
}: ResponseDraftDialogProps) {
  const recommendedCategory = useMemo(
    () => detectRecommendedFraudResponseCategory(request, decision),
    [request, decision]
  );

  const [categoryId, setCategoryId] = useState<FraudResponseCategoryId>(recommendedCategory);
  const [tone, setTone] = useState<ResponseTone>('firm_policy');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [isCustomized, setIsCustomized] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'full' | 'body' | null>(null);
  useToast(copiedMode ? 'Copied to clipboard' : null, 'success');

  const activeCategoryMeta = useMemo(
    () =>
      FRAUD_RESPONSE_CATEGORIES.find((c) => c.id === categoryId) ??
      FRAUD_RESPONSE_CATEGORIES[0],
    [categoryId]
  );

  const generated = useMemo(
    () =>
      generateTemplatedFraudResponse({
        request,
        decision,
        categoryId,
        tone,
      }),
    [request, decision, categoryId, tone]
  );

  // Reset to auto-detected category and fresh template whenever opened for a case
  useEffect(() => {
    if (!open) return;
    const recMeta =
      FRAUD_RESPONSE_CATEGORIES.find((c) => c.id === recommendedCategory) ??
      FRAUD_RESPONSE_CATEGORIES[0];
    setCategoryId(recMeta.id);
    setTone(recMeta.defaultTone);
    const initial = generateTemplatedFraudResponse({
      request,
      decision,
      categoryId: recMeta.id,
      tone: recMeta.defaultTone,
    });
    setSubject(initial.subject);
    setBody(initial.body);
    setIsCustomized(false);
    setCopiedMode(null);
  }, [open, request, decision, recommendedCategory]);

  // Escape closes the modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const applyTemplate = (nextCategory: FraudResponseCategoryId, nextTone: ResponseTone) => {
    setCategoryId(nextCategory);
    setTone(nextTone);
    const draft = generateTemplatedFraudResponse({
      request,
      decision,
      categoryId: nextCategory,
      tone: nextTone,
    });
    setSubject(draft.subject);
    setBody(draft.body);
    setIsCustomized(false);
    setCopiedMode(null);
  };

  const handleSelectCategory = (nextCategory: FraudResponseCategoryId) => {
    const meta = FRAUD_RESPONSE_CATEGORIES.find((c) => c.id === nextCategory);
    applyTemplate(nextCategory, meta?.defaultTone ?? tone);
  };

  const handleSelectTone = (nextTone: ResponseTone) => {
    applyTemplate(categoryId, nextTone);
  };

  const handleResetTemplate = () => {
    setSubject(generated.subject);
    setBody(generated.body);
    setIsCustomized(false);
  };

  const handleCopy = (mode: 'full' | 'body') => {
    const text =
      mode === 'full'
        ? `To: ${request.customer.email}\nSubject: ${subject}\n\n${body}`
        : body;
    void copyText(text, { silent: true }).then((ok) => {
      if (!ok) return;
      setCopiedMode(mode);
      window.setTimeout(() => {
        setCopiedMode((prev) => (prev === mode ? null : prev));
      }, 2000);
    });
  };

  const handleDownloadTxt = () => {
    const content = `To: ${request.customer.email}\nSubject: ${subject}\nCategory: ${activeCategoryMeta.label} (${RESPONSE_TONE_LABELS[tone]})\n\n${body}\n`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `response-${request.request_id.toLowerCase()}-${categoryId}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Email the reply to the customer (the server uses the address saved with the return).
  const [mailReady, setMailReady] = useState<boolean | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (!open || !authToken) return;
    let cancelled = false;
    void fetch('/api/customer-replies/config', { headers: { Authorization: `Bearer ${authToken}` } })
      .then((r) => r.json())
      .then((j: { mail_configured?: boolean }) => {
        if (!cancelled) setMailReady(Boolean(j?.mail_configured));
      })
      .catch(() => {
        if (!cancelled) setMailReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, authToken]);

  const handleSend = async () => {
    if (!authToken || sending || !subject.trim() || !body.trim()) return;
    if (!window.confirm(`Email this reply to ${request.customer.email} now? It cannot be unsent.`)) return;
    setSending(true);
    try {
      const res = await fetch('/api/customer-replies/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ requestId: request.request_id, subject: subject.trim(), message: body }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; sent_to?: string; reply_to?: string | null; error?: string };
      if (!res.ok || !j.ok) {
        toast.error(j.error ?? 'The reply could not be sent.');
        return;
      }
      toast.success(
        `Reply emailed to ${j.sent_to ?? request.customer.email}` +
          (j.reply_to ? `. Their answer will go to ${j.reply_to}.` : '. The shop has no owner email yet, so answers go to the sending Gmail.')
      );
      if (canAddNote && onLogDraftInNotes) {
        onLogDraftInNotes(
          `Emailed customer response (${activeCategoryMeta.label} · ${RESPONSE_TONE_LABELS[tone]}) to ${request.customer.email}. Subject: "${subject.trim()}".`
        );
      } else {
        onClose();
      }
    } finally {
      setSending(false);
    }
  };

  const handleLogInNotes = () => {
    if (!onLogDraftInNotes) return;
    const summary = `Drafted customer response (${activeCategoryMeta.label} · ${RESPONSE_TONE_LABELS[tone]}) for ${request.customer.email} — Subject: "${subject.trim()}".`;
    onLogDraftInNotes(summary);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="response-draft-dialog-title"
        className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-neutral-950 border border-neutral-800 rounded-lg shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-neutral-800 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Mail size={15} className="text-neutral-200 shrink-0" aria-hidden="true" />
              <h2 id="response-draft-dialog-title" className="text-sm font-semibold text-white">
                Draft Customer Response
              </h2>
              <span className="font-mono text-xs text-neutral-300 px-1.5 py-0.5 bg-neutral-900 border border-neutral-800 rounded-sm">
                {request.request_id}
              </span>
              <span className="font-mono text-xs tabular-nums text-neutral-400">
                ${decision.total_value.toFixed(2)}
              </span>
            </div>
            <p className="mt-1 text-xs text-neutral-400 truncate">
              To: <span className="font-mono text-neutral-200">{request.customer.email}</span> ·{' '}
              Customer {request.customer.customer_id}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Draft Customer Response dialog"
            className="p-1 text-neutral-400 hover:text-white rounded-md hover:bg-neutral-900 transition-colors cursor-pointer shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Fraud Category Picker */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider">
                Return Fraud Category Template
              </span>
              <span className="font-mono text-[10px] text-neutral-500">
                Auto-matched to case signals
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {FRAUD_RESPONSE_CATEGORIES.map((cat) => {
                const isSelected = categoryId === cat.id;
                const isRecommended = recommendedCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => handleSelectCategory(cat.id)}
                    title={cat.description}
                    className={`px-2.5 py-2 text-left rounded-md border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-white text-black border-white'
                        : isRecommended
                          ? 'bg-neutral-900 text-white border-neutral-500 hover:border-neutral-300'
                          : 'bg-black text-neutral-300 border-neutral-800 hover:text-white hover:border-neutral-700'
                    }`}
                  >
                    <div className="text-xs font-semibold truncate">{cat.shortLabel}</div>
                    <div
                      className={`mt-0.5 font-mono text-[10px] truncate ${
                        isSelected
                          ? 'text-neutral-700'
                          : isRecommended
                            ? 'text-emerald-400'
                            : 'text-neutral-500'
                      }`}
                    >
                      {isRecommended ? 'Recommended' : RESPONSE_TONE_LABELS[cat.defaultTone]}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-neutral-400">{activeCategoryMeta.description}</p>
          </div>

          {/* Tone Selector + Reset */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium text-neutral-400 uppercase tracking-wider">
                Tone
              </span>
              <div
                className="inline-flex items-center p-0.5 bg-black border border-neutral-800 rounded-md"
                role="group"
                aria-label="Response tone"
              >
                {TONE_OPTIONS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleSelectTone(t)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-xs transition-colors whitespace-nowrap cursor-pointer ${
                      tone === t
                        ? 'bg-neutral-800 text-white'
                        : 'text-neutral-500 hover:text-neutral-200'
                    }`}
                  >
                    {RESPONSE_TONE_LABELS[t]}
                  </button>
                ))}
              </div>
            </div>

            {isCustomized && (
              <button
                type="button"
                onClick={handleResetTemplate}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-400 hover:text-white cursor-pointer"
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>Reset to Template</span>
              </button>
            )}
          </div>

          {/* Editable Subject & Body */}
          <div className="space-y-3">
            <div>
              <label
                htmlFor="response-draft-subject"
                className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1"
              >
                Subject Line
              </label>
              <input
                id="response-draft-subject"
                type="text"
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setIsCustomized(true);
                }}
                className="w-full h-9 px-3 text-xs font-medium bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="response-draft-body"
                className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1"
              >
                Response Body
              </label>
              <textarea
                id="response-draft-body"
                rows={11}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setIsCustomized(true);
                }}
                className="w-full px-3.5 py-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none leading-relaxed resize-y font-sans"
              />
            </div>
          </div>

          {/* Customer-Safety Guardrail & Analyst Next Steps */}
          <div className="px-3 py-2.5 bg-black border border-neutral-800 rounded-md space-y-1.5 text-[11px]">
            <div className="flex items-center gap-1.5 text-emerald-400 font-medium">
              <ShieldCheck size={13} className="shrink-0" aria-hidden="true" />
              <span>
                Customer-safe draft — internal risk scores, device IDs, and fraud heuristics are excluded
              </span>
            </div>
            {generated.nextSteps.length > 0 && (
              <ul className="pl-5 list-disc space-y-0.5 text-neutral-400">
                {generated.nextSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-neutral-800 bg-neutral-950 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadTxt}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download size={12} aria-hidden="true" />
              <span>Download .txt</span>
            </button>

            {canAddNote && onLogDraftInNotes && (
              <button
                type="button"
                onClick={handleLogInNotes}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                title="Open Add Note dialog pre-filled with a summary of this drafted response"
              >
                <MessageSquarePlus size={12} aria-hidden="true" />
                <span>Log in Notes</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopy('body')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              {copiedMode === 'body' ? (
                <>
                  <Check size={12} className="text-emerald-400" aria-hidden="true" />
                  <span>Copied Body</span>
                </>
              ) : (
                <>
                  <Copy size={12} aria-hidden="true" />
                  <span>Copy Body</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleCopy('full')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
            >
              {copiedMode === 'full' ? (
                <>
                  <Check size={12} className="text-emerald-700" aria-hidden="true" />
                  <span>Copied Full Email</span>
                </>
              ) : (
                <>
                  <Copy size={12} aria-hidden="true" />
                  <span>Copy Full Email</span>
                </>
              )}
            </button>

            {authToken && (
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={sending || mailReady !== true || !subject.trim() || !body.trim()}
                title={
                  mailReady === false
                    ? 'Email is not set up on the server yet. Copy the reply instead.'
                    : `Email this reply to ${request.customer.email}`
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-pink-600 rounded-md hover:bg-pink-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
              >
                <Send size={12} aria-hidden="true" />
                <span>{sending ? 'Sending...' : 'Send to customer'}</span>
              </button>
            )}
          </div>
          {mailReady === false && authToken && (
            <p className="w-full text-[11px] text-neutral-500">Send to customer needs email set up on the server. Until then, copy the reply.</p>
          )}
        </div>
      </div>
    </div>
  );
}
