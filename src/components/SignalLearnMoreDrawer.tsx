import { useEffect } from 'react';
import { BookOpen, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';
import { formatDomainLabel } from '../engine/agent';
import type { SignalLearnMoreGuide } from '../engine/signalGlossary';

export interface SignalLearnMoreContext {
  guide: SignalLearnMoreGuide;
  requestId: string;
  observedDetail?: string;
  observedPoints?: number | null;
  relatedSignals: Array<{
    key: string;
    label: string;
    points?: number | null;
    detail?: string;
  }>;
}

interface SignalLearnMoreDrawerProps {
  context: SignalLearnMoreContext | null;
  onClose: () => void;
  onSelectRelated: (key: string, detail?: string, points?: number | null) => void;
}

export function SignalLearnMoreDrawer({
  context,
  onClose,
  onSelectRelated,
}: SignalLearnMoreDrawerProps) {
  useEffect(() => {
    if (!context) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [context, onClose]);

  if (!context) return null;

  const { guide, requestId, observedDetail, observedPoints, relatedSignals } = context;

  const domainAccent =
    guide.domain === 'refund_fraud'
      ? 'text-red-400'
      : guide.domain === 'return_abuse'
        ? 'text-amber-400'
        : 'text-neutral-300';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Learn more about ${guide.title}`}
    >
      {/* Click-away scrim */}
      <button
        type="button"
        aria-label="Close signal reference panel"
        onClick={onClose}
        className="fixed inset-0 bg-black/50 backdrop-blur-[1px] cursor-default"
      />

      {/* Side-panel */}
      <aside
        data-testid="signal-learn-more-panel"
        className="relative z-10 w-full max-w-md h-full bg-neutral-950 border-l border-neutral-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-400">
              <BookOpen size={12} className="text-neutral-400 shrink-0" aria-hidden="true" />
              <span>Analyst Signal Guide</span>
              <span aria-hidden="true" className="text-neutral-600">
                ·
              </span>
              <span className={domainAccent}>{formatDomainLabel(guide.domain)}</span>
            </div>
            <h3 className="font-display text-base font-semibold text-white leading-snug">
              {guide.title}
            </h3>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-neutral-400 tabular-nums">
              <span className="text-neutral-200">{guide.slug}</span>
              {guide.signalName && guide.signalName !== guide.slug && (
                <>
                  <span aria-hidden="true" className="text-neutral-600">
                    ·
                  </span>
                  <span>{guide.signalName}</span>
                </>
              )}
              <span aria-hidden="true" className="text-neutral-600">
                ·
              </span>
              <span>Default {guide.defaultPointsLabel}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Learn More panel"
            className="p-1.5 rounded-md text-neutral-400 hover:text-white hover:bg-neutral-900 border border-transparent hover:border-neutral-800 transition-colors cursor-pointer shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs leading-relaxed">
          {/* Live case context */}
          {observedDetail && (
            <section className="p-3.5 rounded-md border border-neutral-800 bg-black/70 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-neutral-300">
                  Observed on <span className="font-mono text-white">{requestId}</span>
                </span>
                {typeof observedPoints === 'number' && (
                  <span className="font-mono font-semibold text-white tabular-nums">
                    +{observedPoints} pts
                  </span>
                )}
              </div>
              <p className="text-neutral-200">{observedDetail}</p>
            </section>
          )}

          {/* Plain-language summary */}
          <section className="space-y-1.5">
            <h4 className="font-semibold text-white">What This Signal Means</h4>
            <p className="text-neutral-300">{guide.summary}</p>
            <p className="text-[11px] text-neutral-400 font-mono">
              Trigger rule: {guide.triggerRule}
            </p>
          </section>

          {/* Fraud relevance */}
          <section className="space-y-1.5 pt-3 border-t border-neutral-800/80">
            <div className="flex items-center gap-1.5 font-semibold text-white">
              <ShieldAlert size={13} className="text-amber-400 shrink-0" aria-hidden="true" />
              <h4>Why Fraud Teams Flag It</h4>
            </div>
            <p className="text-neutral-300">{guide.whyItMatters}</p>
          </section>

          {/* Analyst verification checklist */}
          <section className="space-y-2 pt-3 border-t border-neutral-800/80">
            <div className="flex items-center gap-1.5 font-semibold text-white">
              <CheckCircle2 size={13} className="text-emerald-400 shrink-0" aria-hidden="true" />
              <h4>What to Verify Before Overriding</h4>
            </div>
            <ul className="space-y-1.5 text-neutral-300">
              {guide.whatToCheck.map((step, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="font-mono text-[11px] text-neutral-500 tabular-nums mt-0.5 shrink-0"
                  >
                    {idx + 1}.
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ul>
          </section>

          {/* False positives */}
          <section className="space-y-1.5 pt-3 border-t border-neutral-800/80">
            <div className="flex items-center gap-1.5 font-semibold text-white">
              <Info size={13} className="text-sky-400 shrink-0" aria-hidden="true" />
              <h4>Common Benign False Positives</h4>
            </div>
            <p className="text-neutral-400">{guide.benignFalsePositives}</p>
          </section>
        </div>

        {/* Footer quick-switcher for other signals on the same return */}
        {relatedSignals.length > 1 && (
          <div className="px-5 py-3.5 border-t border-neutral-800 bg-black/60 space-y-2">
            <div className="text-[11px] font-medium text-neutral-400">
              Other signals on <span className="font-mono text-neutral-200">{requestId}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {relatedSignals.map((item) => {
                const isActive =
                  item.key === guide.id ||
                  item.key === guide.slug ||
                  item.key === guide.signalName;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => onSelectRelated(item.key, item.detail, item.points)}
                    className={`px-2 py-1 rounded-sm border font-mono text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-white text-black border-white font-semibold'
                        : 'bg-neutral-900 text-neutral-300 border-neutral-800 hover:border-neutral-600 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
