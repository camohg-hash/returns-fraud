import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { DecisionAction } from '../engine/models';
import { formatActionLabel } from '../engine/agent';

interface DecisionLabelProps {
  action: DecisionAction;
  size?: 'sm' | 'md' | 'lg';
}

export function DecisionLabel({ action, size = 'sm' }: DecisionLabelProps) {
  const iconSize = size === 'lg' ? 18 : size === 'md' ? 15 : 14;
  const textClass =
    size === 'lg'
      ? 'text-base font-semibold'
      : size === 'md'
        ? 'text-sm font-semibold'
        : 'text-xs font-semibold';

  if (action === 'approve') {
    return (
      <span className={`inline-flex items-center gap-1.5 text-emerald-400 whitespace-nowrap ${textClass}`}>
        <CheckCircle2 size={iconSize} className="shrink-0" aria-hidden="true" />
        <span>{formatActionLabel(action)}</span>
      </span>
    );
  }

  if (action === 'manual_review') {
    return (
      <span className={`inline-flex items-center gap-1.5 text-amber-400 whitespace-nowrap ${textClass}`}>
        <AlertTriangle size={iconSize} className="shrink-0" aria-hidden="true" />
        <span>{formatActionLabel(action)}</span>
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center gap-1.5 text-red-400 whitespace-nowrap ${textClass}`}>
      <XCircle size={iconSize} className="shrink-0" aria-hidden="true" />
      <span>{formatActionLabel(action)}</span>
    </span>
  );
}

interface RiskRulerProps {
  score: number;
  manualReviewThreshold: number;
  denyThreshold: number;
  compact?: boolean;
}

export function RiskRuler({
  score,
  manualReviewThreshold,
  denyThreshold,
  compact = false,
}: RiskRulerProps) {
  const clamped = Math.max(0, Math.min(100, score));
  const fillColor =
    clamped >= denyThreshold
      ? 'bg-red-500'
      : clamped >= manualReviewThreshold
        ? 'bg-amber-400'
        : 'bg-emerald-500';

  if (compact) {
    return (
      <div className="relative h-1.5 w-20 bg-neutral-800 overflow-hidden rounded-xs" aria-hidden="true">
        <div
          className={`h-full transition-transform duration-150 origin-left ${fillColor}`}
          style={{ width: `${clamped}%` }}
        />
        <div
          className="absolute top-0 bottom-0 w-px bg-neutral-500/80"
          style={{ left: `${manualReviewThreshold}%` }}
        />
        <div
          className="absolute top-0 bottom-0 w-px bg-neutral-300/80"
          style={{ left: `${denyThreshold}%` }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative h-2.5 w-full bg-neutral-900 border border-neutral-800 rounded-xs overflow-hidden">
        {/* Subtle zone background tint */}
        <div
          className="absolute inset-y-0 left-0 bg-emerald-950/50"
          style={{ width: `${manualReviewThreshold}%` }}
        />
        <div
          className="absolute inset-y-0 bg-amber-950/50"
          style={{
            left: `${manualReviewThreshold}%`,
            width: `${Math.max(0, denyThreshold - manualReviewThreshold)}%`,
          }}
        />
        <div
          className="absolute inset-y-0 right-0 bg-red-950/50"
          style={{ left: `${denyThreshold}%` }}
        />

        {/* Score fill bar */}
        <div
          className={`relative h-full ${fillColor} transition-all duration-150`}
          style={{ width: `${clamped}%` }}
        />

        {/* Threshold markers */}
        <div
          className="absolute inset-y-0 w-px bg-white/40"
          style={{ left: `${manualReviewThreshold}%` }}
          title={`Manual review threshold: ${manualReviewThreshold}`}
        />
        <div
          className="absolute inset-y-0 w-px bg-white/70"
          style={{ left: `${denyThreshold}%` }}
          title={`Deny threshold: ${denyThreshold}`}
        />
      </div>

      <div className="flex items-center justify-between text-xs text-neutral-500 font-mono tabular-nums">
        <span>0</span>
        <span className="text-neutral-400">
          Review {manualReviewThreshold} · Deny {denyThreshold}
        </span>
        <span>100</span>
      </div>
    </div>
  );
}
