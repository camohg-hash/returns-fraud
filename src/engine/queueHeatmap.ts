import type { Decision, RuleConfig } from './models.ts';

export type QueueHeatTier = 'low' | 'guarded' | 'elevated' | 'high' | 'critical';

export interface QueueRowHeatmapStyle {
  tier: QueueHeatTier;
  label: string;
  rangeLabel: string;
  rowBgClass: string;
  selectedRowBgClass: string;
  scoreTextClass: string;
  swatchClass: string;
}

export interface HeatmapBandSummary {
  tier: QueueHeatTier;
  label: string;
  rangeLabel: string;
  swatchClass: string;
  count: number;
}

/**
 * Resolves a risk score (0–100) into a 5-band visual heatmap tier aligned
 * to the active scoring policy's manualReviewThreshold and denyThreshold.
 */
export function resolveQueueHeatTier(
  riskScore: number,
  config: Pick<RuleConfig, 'manualReviewThreshold' | 'denyThreshold'>
): QueueHeatTier {
  const score = Math.max(0, Math.min(100, Number.isFinite(riskScore) ? riskScore : 0));
  const reviewT = Math.max(10, Math.min(90, config.manualReviewThreshold));
  const denyT = Math.max(reviewT + 5, Math.min(99, config.denyThreshold));
  const criticalT = Math.max(denyT + 10, Math.min(95, 85));
  const guardedT = Math.max(5, Math.floor(reviewT * 0.55));

  if (score >= criticalT) return 'critical';
  if (score >= denyT) return 'high';
  if (score >= reviewT) return 'elevated';
  if (score >= guardedT) return 'guarded';
  return 'low';
}

export function getQueueRowHeatmapStyle(
  riskScore: number,
  config: Pick<RuleConfig, 'manualReviewThreshold' | 'denyThreshold'>
): QueueRowHeatmapStyle {
  const reviewT = Math.max(10, Math.min(90, config.manualReviewThreshold));
  const denyT = Math.max(reviewT + 5, Math.min(99, config.denyThreshold));
  const criticalT = Math.max(denyT + 10, Math.min(95, 85));
  const guardedT = Math.max(5, Math.floor(reviewT * 0.55));
  const tier = resolveQueueHeatTier(riskScore, config);

  switch (tier) {
    case 'critical':
      return {
        tier,
        label: 'Critical',
        rangeLabel: `${criticalT}–100`,
        rowBgClass: 'bg-red-950/75 hover:bg-red-950/90',
        selectedRowBgClass: 'bg-red-950/95 ring-1 ring-inset ring-red-400/70',
        scoreTextClass: 'text-red-300',
        swatchClass: 'bg-red-600/80 border border-red-400/60',
      };
    case 'high':
      return {
        tier,
        label: 'High',
        rangeLabel: `${denyT}–${criticalT - 1}`,
        rowBgClass: 'bg-orange-950/60 hover:bg-orange-950/80',
        selectedRowBgClass: 'bg-orange-950/90 ring-1 ring-inset ring-orange-400/70',
        scoreTextClass: 'text-orange-300',
        swatchClass: 'bg-orange-500/75 border border-orange-400/60',
      };
    case 'elevated':
      return {
        tier,
        label: 'Elevated',
        rangeLabel: `${reviewT}–${denyT - 1}`,
        rowBgClass: 'bg-amber-950/45 hover:bg-amber-950/65',
        selectedRowBgClass: 'bg-amber-950/75 ring-1 ring-inset ring-amber-400/70',
        scoreTextClass: 'text-amber-300',
        swatchClass: 'bg-amber-500/70 border border-amber-400/60',
      };
    case 'guarded':
      return {
        tier,
        label: 'Guarded',
        rangeLabel: `${guardedT}–${reviewT - 1}`,
        rowBgClass: 'bg-teal-950/40 hover:bg-teal-950/60',
        selectedRowBgClass: 'bg-teal-950/70 ring-1 ring-inset ring-teal-400/60',
        scoreTextClass: 'text-teal-300',
        swatchClass: 'bg-teal-600/70 border border-teal-400/50',
      };
    case 'low':
    default:
      return {
        tier: 'low',
        label: 'Low',
        rangeLabel: `0–${guardedT - 1}`,
        rowBgClass: 'bg-emerald-950/35 hover:bg-emerald-950/55',
        selectedRowBgClass: 'bg-emerald-950/65 ring-1 ring-inset ring-emerald-400/60',
        scoreTextClass: 'text-emerald-300',
        swatchClass: 'bg-emerald-600/70 border border-emerald-400/50',
      };
  }
}

export function summarizeHeatmapDistribution(
  decisions: Array<Pick<Decision, 'risk_score'>>,
  config: Pick<RuleConfig, 'manualReviewThreshold' | 'denyThreshold'>
): HeatmapBandSummary[] {
  const reviewT = Math.max(10, Math.min(90, config.manualReviewThreshold));
  const denyT = Math.max(reviewT + 5, Math.min(99, config.denyThreshold));
  const criticalT = Math.max(denyT + 10, Math.min(95, 85));
  const guardedT = Math.max(5, Math.floor(reviewT * 0.55));

  const sampleScores: Array<{ tier: QueueHeatTier; sample: number }> = [
    { tier: 'low', sample: 0 },
    { tier: 'guarded', sample: guardedT },
    { tier: 'elevated', sample: reviewT },
    { tier: 'high', sample: denyT },
    { tier: 'critical', sample: criticalT },
  ];

  const counts: Record<QueueHeatTier, number> = {
    low: 0,
    guarded: 0,
    elevated: 0,
    high: 0,
    critical: 0,
  };

  for (const d of decisions) {
    const tier = resolveQueueHeatTier(d.risk_score, config);
    counts[tier] += 1;
  }

  return sampleScores.map(({ tier, sample }) => {
    const style = getQueueRowHeatmapStyle(sample, config);
    return {
      tier,
      label: style.label,
      rangeLabel: style.rangeLabel,
      swatchClass: style.swatchClass,
      count: counts[tier],
    };
  });
}
