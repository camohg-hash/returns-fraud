import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, Check, FileDown, Lock, RotateCcw } from 'lucide-react';
import type {
  LoyaltyTier,
  ReturnRegion,
  RuleConfig,
} from '../engine/models';
import {
  BASELINE_REJECTION_POLICIES,
  LOYALTY_TIERS,
  LOYALTY_TIER_LABELS,
  RETURN_REGIONS,
  buildRiskOverviewMetrics,
} from '../engine/riskOverview';
import type {
  BaselinePolicyId,
  EvaluatedReturnRow,
  RiskOverTimePoint,
} from '../engine/riskOverview';
import { downloadRiskOverviewPdf } from '../engine/riskOverviewPdf';
import { hasPermission } from '../engine/rbac';
import type { UserRole } from '../engine/rbac';
import { useToast } from '../toast';

interface RiskOverviewViewProps {
  rows: EvaluatedReturnRow[];
  config: RuleConfig;
  userRole: UserRole;
  scopeLabel?: string;
  onInspectInQueue: (requestId: string) => void;
  onBackToQueue: () => void;
}

type StackingMode = 'decision' | 'risk_band';

const COLORS = {
  approve: '#10b981', // Emerald 500
  manualReview: '#f59e0b', // Amber 500
  deny: '#ef4444', // Red 500
  lowBand: '#10b981',
  mediumBand: '#f59e0b',
  highBand: '#f97316',
  criticalBand: '#dc2626',
  avgLine: '#ffffff',
  exposure: '#ef4444',
  clearedValue: '#3f3f46',
  tierStandard: '#ef4444',
  tierSilver: '#f59e0b',
  tierGold: '#a3a3a3',
  tierPlatinum: '#10b981',
  grid: '#262626',
  axis: '#737373',
} as const;

function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
  }).format(value);
}

function formatSignedUsd(value: number): string {
  if (value > 0) return `+${formatUsd(value)}`;
  if (value < 0) return `-${formatUsd(Math.abs(value))}`;
  return formatUsd(0);
}

interface TooltipPayloadItem {
  name?: string;
  value?: number;
  color?: string;
  dataKey?: string;
}

function DarkChartTooltip({
  active,
  label,
  payload,
  currencyKeys,
}: {
  active?: boolean;
  label?: string;
  payload?: TooltipPayloadItem[];
  currencyKeys?: Set<string>;
}) {
  if (!active || !payload || payload.length === 0) return null;

  return (
    <div className="bg-black border border-neutral-700 rounded-md px-3 py-2.5 text-xs shadow-lg min-w-[168px]">
      <div className="font-semibold text-white pb-1.5 mb-1.5 border-b border-neutral-800">
        {label}
      </div>
      <div className="space-y-1">
        {payload.map((entry) => {
          const key = String(entry.dataKey ?? entry.name ?? '');
          const rawVal = typeof entry.value === 'number' ? entry.value : 0;
          const formatted = currencyKeys?.has(key)
            ? formatUsd(rawVal)
            : key === 'avgRiskScore'
              ? `${rawVal.toFixed(1)} / 100`
              : String(rawVal);

          return (
            <div
              key={key}
              className="flex items-center justify-between gap-4 font-mono tabular-nums"
            >
              <span className="flex items-center gap-1.5 text-neutral-300 font-sans">
                <span
                  className="inline-block w-2 h-2 rounded-xs shrink-0"
                  style={{ backgroundColor: entry.color ?? '#ffffff' }}
                  aria-hidden="true"
                />
                <span>{entry.name}</span>
              </span>
              <span className="text-white font-medium">{formatted}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface RiskOverTimeTooltipPayloadItem {
  name?: string;
  value?: number;
  color?: string;
  dataKey?: string;
  payload?: RiskOverTimePoint;
}

function RiskOverTimeTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: RiskOverTimeTooltipPayloadItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="bg-black border border-neutral-700 rounded-md px-3 py-2.5 text-xs shadow-lg min-w-[200px]">
      <div className="flex items-baseline justify-between gap-3 pb-1.5 mb-1.5 border-b border-neutral-800">
        <span className="font-semibold text-white">{point.shortLabel}</span>
        <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
          {point.date}
        </span>
      </div>
      <div className="space-y-1 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-neutral-300 font-sans">
            <span
              className="inline-block w-2.5 h-0.5 bg-neutral-200 shrink-0"
              aria-hidden="true"
            />
            <span>Total Processed</span>
          </span>
          <span className="text-white font-medium">{point.totalProcessed}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-neutral-300 font-sans">
            <span
              className="inline-block w-2.5 h-0.5 bg-red-500 shrink-0"
              aria-hidden="true"
            />
            <span>Flagged High-Risk</span>
          </span>
          <span className="text-red-400 font-semibold">{point.flaggedHighRisk}</span>
        </div>
        <div className="flex items-center justify-between gap-4 pt-1 mt-1 border-t border-neutral-800/80">
          <span className="text-neutral-400 font-sans">High-Risk Share</span>
          <span className="text-neutral-200">{point.highRiskRatePct.toFixed(1)}%</span>
        </div>
        {point.exposureValue > 0 && (
          <div className="flex items-center justify-between gap-4">
            <span className="text-neutral-400 font-sans">High-Risk Exposure</span>
            <span className="text-neutral-200">{formatUsd(point.exposureValue)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function RiskOverviewView({
  rows,
  config,
  userRole,
  scopeLabel,
  onInspectInQueue,
  onBackToQueue,
}: RiskOverviewViewProps) {
  const [selectedRegion, setSelectedRegion] = useState<ReturnRegion | 'all'>('all');
  const [selectedTier, setSelectedTier] = useState<LoyaltyTier | 'all'>('all');
  const [stackMode, setStackMode] = useState<StackingMode>('decision');
  const [baselinePolicy, setBaselinePolicy] = useState<BaselinePolicyId>('legacy_static');
  const [pdfFeedback, setPdfFeedback] = useState<{
    status: 'idle' | 'generating' | 'downloaded' | 'error';
    message?: string;
  }>({ status: 'idle' });
  useToast(pdfFeedback.status === 'downloaded' ? 'PDF downloaded' : pdfFeedback.status === 'error' ? (pdfFeedback.message ?? 'Could not create the PDF') : null, pdfFeedback.status === 'error' ? 'error' : 'success');

  const isAuthorized = hasPermission(userRole, 'risk_overview:view');

  const dataset = useMemo(
    () =>
      buildRiskOverviewMetrics(
        rows,
        config,
        {
          region: selectedRegion,
          loyaltyTier: selectedTier,
        },
        { baselinePolicyId: baselinePolicy }
      ),
    [rows, config, selectedRegion, selectedTier, baselinePolicy]
  );

  const exposureCurrencyKeys = useMemo(
    () => new Set(['exposureValue', 'clearedValue']),
    []
  );

  const regionalExposureData = useMemo(
    () =>
      dataset.byRegion.map((item) => ({
        region: item.region,
        exposureValue: item.exposureValue,
        clearedValue: Math.max(0, Math.round((item.totalValue - item.exposureValue) * 100) / 100),
        totalValue: item.totalValue,
        avgRiskScore: item.avgRiskScore,
      })),
    [dataset.byRegion]
  );

  if (!isAuthorized) {
    return (
      <section className="border border-neutral-800 bg-neutral-950 rounded-md p-8 max-w-xl mx-auto my-8 space-y-4">
        <div className="flex items-center gap-2.5 text-white">
          <Lock size={18} className="text-neutral-400 shrink-0" aria-hidden="true" />
          <h2 className="font-display text-lg font-semibold">
            Risk Overview Access Required
          </h2>
        </div>
        <p className="text-sm text-neutral-400 leading-relaxed">
          Risk Overview analytics require an active workspace role with permission to view
          risk distributions.
        </p>
        <div className="pt-2">
          <button
            type="button"
            onClick={onBackToQueue}
            className="px-4 py-2 text-xs font-semibold bg-white text-black rounded-md hover:bg-neutral-200 transition-colors cursor-pointer"
          >
            Return to Review Queue
          </button>
        </div>
      </section>
    );
  }

  const hasActiveFilters = selectedRegion !== 'all' || selectedTier !== 'all';

  const resetFilters = () => {
    setSelectedRegion('all');
    setSelectedTier('all');
  };

  const toggleRegionFilter = (region: ReturnRegion) => {
    setSelectedRegion((prev) => (prev === region ? 'all' : region));
  };

  const toggleTierFilter = (tier: LoyaltyTier) => {
    setSelectedTier((prev) => (prev === tier ? 'all' : tier));
  };

  const handleRegionChartClick = (state: { activeLabel?: string | number } | null) => {
    const label = state?.activeLabel;
    if (typeof label === 'string' && (RETURN_REGIONS as readonly string[]).includes(label)) {
      toggleRegionFilter(label as ReturnRegion);
    }
  };

  const handleTierChartClick = (state: { activeLabel?: string | number } | null) => {
    const label = state?.activeLabel;
    if (typeof label !== 'string') return;
    const match = LOYALTY_TIERS.find(
      (tier) => LOYALTY_TIER_LABELS[tier].toLowerCase() === label.toLowerCase()
    );
    if (match) toggleTierFilter(match);
  };

  const handleDownloadPdfReport = () => {
    if (!isAuthorized || pdfFeedback.status === 'generating') return;
    setPdfFeedback({ status: 'generating' });
    try {
      const { flaggedCount } = downloadRiskOverviewPdf({
        dataset,
        config,
        filters: {
          region: selectedRegion,
          loyaltyTier: selectedTier,
        },
        scopeLabel: scopeLabel ?? 'All Merchants',
      });
      setPdfFeedback({
        status: 'downloaded',
        message: `PDF Saved (${flaggedCount} flagged)`,
      });
      window.setTimeout(() => {
        setPdfFeedback({ status: 'idle' });
      }, 2600);
    } catch (err) {
      setPdfFeedback({
        status: 'error',
        message: err instanceof Error ? err.message : 'PDF export failed',
      });
      window.setTimeout(() => {
        setPdfFeedback({ status: 'idle' });
      }, 3500);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Interactive Controls */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between border-b border-neutral-800 pb-5">
        <div className="space-y-1.5">
          <h2 className="font-display text-2xl font-semibold tracking-tight text-white">
            Risk Overview
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
            <span className="font-mono tabular-nums text-neutral-200">
              {dataset.summary.filteredReturns} of {dataset.summary.totalReturns} returns
            </span>
            <span aria-hidden="true">·</span>
            <span>Regions &amp; loyalty tier distributions</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Policy thresholds {config.manualReviewThreshold} / {config.denyThreshold}
            </span>
          </div>
        </div>

        {/* Interactive Filter & Series Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex items-center p-0.5 rounded-md bg-neutral-950 border border-neutral-800"
            role="group"
            aria-label="Chart breakdown mode"
          >
            <button
              type="button"
              onClick={() => setStackMode('decision')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                stackMode === 'decision'
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              Decision Split
            </button>
            <button
              type="button"
              onClick={() => setStackMode('risk_band')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                stackMode === 'risk_band'
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              Risk Bands
            </button>
          </div>

          <label className="sr-only" htmlFor="risk-region-filter">
            Filter by region
          </label>
          <select
            id="risk-region-filter"
            value={selectedRegion}
            onChange={(e) => setSelectedRegion(e.target.value as ReturnRegion | 'all')}
            className="h-8 px-2.5 text-xs bg-neutral-950 border border-neutral-800 rounded-md text-neutral-100 focus:outline-none focus:border-neutral-500 cursor-pointer"
          >
            <option value="all">All Regions</option>
            {RETURN_REGIONS.map((region) => (
              <option key={region} value={region}>
                {region}
              </option>
            ))}
          </select>

          <label className="sr-only" htmlFor="risk-tier-filter">
            Filter by loyalty tier
          </label>
          <select
            id="risk-tier-filter"
            value={selectedTier}
            onChange={(e) => setSelectedTier(e.target.value as LoyaltyTier | 'all')}
            className="h-8 px-2.5 text-xs bg-neutral-950 border border-neutral-800 rounded-md text-neutral-100 focus:outline-none focus:border-neutral-500 cursor-pointer"
          >
            <option value="all">All Loyalty Tiers</option>
            {LOYALTY_TIERS.map((tier) => (
              <option key={tier} value={tier}>
                {LOYALTY_TIER_LABELS[tier]}
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset Filters</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadPdfReport}
            disabled={pdfFeedback.status === 'generating'}
            aria-label="Download 30-day flagged return activity PDF summary report"
            title="Generate and download a PDF executive summary of the last 30 days of flagged return activity"
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold bg-white text-black rounded-md hover:bg-neutral-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
          >
            {pdfFeedback.status === 'downloaded' ? (
              <>
                <Check size={13} className="text-emerald-700 shrink-0" aria-hidden="true" />
                <span className="font-mono tabular-nums">
                  {pdfFeedback.message ?? 'PDF Saved'}
                </span>
              </>
            ) : (
              <>
                <FileDown size={13} className="shrink-0" aria-hidden="true" />
                <span>
                  {pdfFeedback.status === 'generating'
                    ? 'Building PDF...'
                    : pdfFeedback.status === 'error'
                      ? 'Retry PDF Report'
                      : 'Download 30d PDF'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Estimated Fraud Savings vs. Baseline Rejection Policy */}
      {(() => {
        const savings = dataset.fraudSavings;
        const maxComparisonValue = Math.max(
          savings.deniedValueUsd,
          savings.baselineDeniedValueUsd,
          1
        );
        const activeBarPct = Math.min(
          100,
          Math.round((savings.deniedValueUsd / maxComparisonValue) * 100)
        );
        const baselineBarPct = Math.min(
          100,
          Math.round((savings.baselineDeniedValueUsd / maxComparisonValue) * 100)
        );
        const isPositiveDelta = savings.incrementalSavingsUsd > 0;
        const isNegativeDelta = savings.incrementalSavingsUsd < 0;
        const deltaTextClass = isPositiveDelta
          ? 'text-emerald-400'
          : isNegativeDelta
            ? 'text-amber-400'
            : 'text-neutral-300';
        const formattedLift =
          savings.savingsLiftPct > 0
            ? `+${savings.savingsLiftPct.toFixed(1)}%`
            : `${savings.savingsLiftPct.toFixed(1)}%`;
        const formattedCountDelta =
          savings.additionalDeniedCount > 0
            ? `+${savings.additionalDeniedCount} additional ${
                savings.additionalDeniedCount === 1 ? 'denial' : 'denials'
              } blocked`
            : savings.additionalDeniedCount < 0
              ? `${savings.additionalDeniedCount} fewer ${
                  Math.abs(savings.additionalDeniedCount) === 1 ? 'denial' : 'denials'
                } vs. baseline`
              : 'Matches baseline denial volume';

        return (
          <section
            aria-label="Estimated Fraud Savings"
            className="border border-neutral-800 bg-neutral-950 rounded-md overflow-hidden"
          >
            {/* Panel Header Bar with Baseline Rejection Policy Selector */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between px-4 py-3 border-b border-neutral-800">
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Estimated Fraud Savings
                  </h3>
                  <span className="text-xs text-neutral-400">
                    Denied return value (USD) vs. baseline rejection policy
                  </span>
                </div>
                <p className="text-[11px] text-neutral-500">
                  {savings.baselineDescription}
                </p>
              </div>

              <div
                className="inline-flex items-center p-0.5 rounded-md bg-black border border-neutral-800 shrink-0 self-start sm:self-center"
                role="group"
                aria-label="Baseline rejection policy comparison"
              >
                {(['legacy_static', 'default_policy'] as const).map((policyId) => {
                  const option = BASELINE_REJECTION_POLICIES[policyId];
                  const active = baselinePolicy === policyId;
                  return (
                    <button
                      key={policyId}
                      type="button"
                      onClick={() => setBaselinePolicy(policyId)}
                      title={option.description}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      {option.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3-Column Single-Elevation Financial Comparison Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-neutral-800">
              {/* Column 1: Active Policy Total Denied Value */}
              <div className="p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs text-neutral-400">
                  <span>Active Policy Denied Value</span>
                  <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                    Deny ≥ {savings.activeDenyThreshold}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-mono text-3xl font-semibold text-white tabular-nums tracking-tight">
                    {formatUsd(savings.deniedValueUsd)}
                  </span>
                  <span className="font-mono text-xs text-emerald-400 tabular-nums whitespace-nowrap">
                    {savings.deniedShareOfTotalPct.toFixed(1)}% of value
                  </span>
                </div>
                <div className="text-xs text-neutral-500 font-mono tabular-nums">
                  {savings.deniedCount} denied {savings.deniedCount === 1 ? 'return' : 'returns'} of{' '}
                  {formatUsd(savings.totalEvaluatedValueUsd)} evaluated
                </div>
              </div>

              {/* Column 2: Baseline Rejection Policy Benchmark */}
              <div className="p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-neutral-400">
                  <span>Baseline Rejection Policy</span>
                  <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                    Deny ≥ {savings.baselineDenyThreshold}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-mono text-2xl font-semibold text-neutral-200 tabular-nums">
                    {formatUsd(savings.baselineDeniedValueUsd)}
                  </span>
                  <span className="font-mono text-xs text-neutral-400 tabular-nums whitespace-nowrap">
                    {savings.baselineDeniedCount} denied
                  </span>
                </div>
                {/* Relative Volume Comparison Bars */}
                <div className="space-y-1.5 pt-0.5" aria-hidden="true">
                  <div className="flex items-center gap-2 text-[10px] font-mono text-neutral-400 tabular-nums">
                    <span className="w-14 shrink-0 text-neutral-300">Active</span>
                    <div className="flex-1 h-1.5 bg-neutral-900 rounded-xs overflow-hidden">
                      <div
                        className="h-full bg-white transition-all duration-300"
                        style={{ width: `${savings.deniedValueUsd > 0 ? Math.max(activeBarPct, 2) : 0}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] font-mono text-neutral-500 tabular-nums">
                    <span className="w-14 shrink-0">Baseline</span>
                    <div className="flex-1 h-1.5 bg-neutral-900 rounded-xs overflow-hidden">
                      <div
                        className="h-full bg-neutral-600 transition-all duration-300"
                        style={{
                          width: `${
                            savings.baselineDeniedValueUsd > 0 ? Math.max(baselineBarPct, 2) : 0
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Column 3: Incremental Fraud Savings vs. Baseline */}
              <div className="p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs text-neutral-400">
                  <span>Incremental Savings vs. Baseline</span>
                  <span className={`font-mono text-xs font-medium tabular-nums ${deltaTextClass}`}>
                    {formattedLift}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <span
                    className={`font-mono text-2xl font-semibold tabular-nums ${deltaTextClass}`}
                  >
                    {formatSignedUsd(savings.incrementalSavingsUsd)}
                  </span>
                  <span className="font-mono text-[11px] text-neutral-400 tabular-nums whitespace-nowrap">
                    {savings.newlyBlockedReturns.length > 0
                      ? `${savings.newlyBlockedReturns.length} newly blocked`
                      : savings.releasedReturns.length > 0
                        ? `${savings.releasedReturns.length} released`
                        : '0 delta cases'}
                  </span>
                </div>
                <div className="text-xs text-neutral-500 font-mono tabular-nums">
                  {formattedCountDelta}
                </div>
              </div>
            </div>

            {/* Incremental Blocked / Released Return Attribution Strip */}
            {(savings.newlyBlockedReturns.length > 0 || savings.releasedReturns.length > 0) && (
              <div className="px-4 py-2.5 border-t border-neutral-800 bg-black/50 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                <span className="text-neutral-400 shrink-0">
                  {savings.newlyBlockedReturns.length > 0
                    ? 'Top newly blocked vs. baseline:'
                    : 'Released vs. baseline:'}
                </span>
                {(savings.newlyBlockedReturns.length > 0
                  ? savings.newlyBlockedReturns
                  : savings.releasedReturns
                )
                  .slice(0, 4)
                  .map((item) => (
                    <button
                      key={item.requestId}
                      type="button"
                      onClick={() => onInspectInQueue(item.requestId)}
                      title={`Baseline: ${item.baselineAction.replace('_', ' ')} (${item.baselineRiskScore}) · Active score: ${item.activeRiskScore}`}
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-neutral-200 hover:text-white transition-colors cursor-pointer tabular-nums"
                    >
                      <span className="underline decoration-neutral-700 underline-offset-2 hover:decoration-white">
                        {item.requestId}
                      </span>
                      <span
                        className={
                          savings.newlyBlockedReturns.length > 0
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }
                      >
                        {formatUsd(item.valueUsd)}
                      </span>
                      <ArrowUpRight size={11} className="text-neutral-500" aria-hidden="true" />
                    </button>
                  ))}
                {(savings.newlyBlockedReturns.length > 4 || savings.releasedReturns.length > 4) && (
                  <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                    +
                    {(savings.newlyBlockedReturns.length > 0
                      ? savings.newlyBlockedReturns.length
                      : savings.releasedReturns.length) - 4}{' '}
                    more
                  </span>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {/* 4-Column Flat KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-neutral-800 bg-neutral-950 rounded-md divide-y sm:divide-y-0 sm:divide-x divide-neutral-800">
        <div className="p-4 space-y-1">
          <div className="text-xs text-neutral-400">Mean Fraud Risk Score</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold text-white tabular-nums">
              {dataset.summary.avgRiskScore.toFixed(1)}
            </span>
            <span className="font-mono text-xs text-neutral-400 tabular-nums">
              {dataset.summary.flagRatePct.toFixed(1)}% flagged
            </span>
          </div>
          <div className="text-xs text-neutral-500 font-mono tabular-nums">
            {dataset.summary.deniedCount} deny · {dataset.summary.manualReviewCount} review ·{' '}
            {dataset.summary.approvedCount} approve
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-xs text-neutral-400">Flagged Return Exposure</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold text-white tabular-nums">
              {formatUsd(dataset.summary.exposureValue)}
            </span>
            <span className="font-mono text-xs text-red-400 tabular-nums">
              {dataset.summary.flaggedCount} cases
            </span>
          </div>
          <div className="text-xs text-neutral-500 font-mono tabular-nums">
            of {formatUsd(dataset.summary.totalValue)} total queue value
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-xs text-neutral-400">Highest-Risk Region</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-display text-2xl font-semibold text-white truncate">
              {dataset.summary.highestRiskRegion?.region ?? '—'}
            </span>
            {dataset.summary.highestRiskRegion && (
              <span className="font-mono text-xs text-red-400 tabular-nums shrink-0">
                {dataset.summary.highestRiskRegion.avgRiskScore.toFixed(1)} avg
              </span>
            )}
          </div>
          <div className="text-xs text-neutral-500 font-mono tabular-nums">
            {dataset.summary.highestRiskRegion
              ? `${dataset.summary.highestRiskRegion.count} evaluated returns`
              : 'No matching returns'}
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-xs text-neutral-400">Highest-Risk Loyalty Tier</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-display text-2xl font-semibold text-white truncate">
              {dataset.summary.highestRiskTier?.label ?? '—'}
            </span>
            {dataset.summary.highestRiskTier && (
              <span className="font-mono text-xs text-amber-400 tabular-nums shrink-0">
                {dataset.summary.highestRiskTier.avgRiskScore.toFixed(1)} avg
              </span>
            )}
          </div>
          <div className="text-xs text-neutral-500 font-mono tabular-nums">
            {dataset.summary.highestRiskTier
              ? `${dataset.summary.highestRiskTier.count} evaluated returns`
              : 'No matching returns'}
          </div>
        </div>
      </div>

      {/* Empty Filter State */}
      {dataset.summary.filteredReturns === 0 ? (
        <div className="border border-neutral-800 bg-neutral-950 rounded-md p-10 text-center space-y-3">
          <h3 className="font-display text-base font-semibold text-white">
            No returns match the current filter slice
          </h3>
          <p className="text-xs text-neutral-400 max-w-md mx-auto">
            There are no evaluated return requests in{' '}
            <span className="text-neutral-200">{selectedRegion === 'all' ? 'any region' : selectedRegion}</span>{' '}
            for{' '}
            <span className="text-neutral-200">
              {selectedTier === 'all' ? 'all loyalty tiers' : `${LOYALTY_TIER_LABELS[selectedTier]} tier`}
            </span>
            .
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={resetFilters}
              className="px-4 py-2 text-xs font-semibold bg-white text-black rounded-md hover:bg-neutral-200 transition-colors cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Temporal Trend: Risk-over-Time (Last 30 Days) */}
          <section
            aria-label="Risk-over-Time 30-day line chart"
            className="border border-neutral-800 bg-neutral-950 rounded-md p-5 space-y-4"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <h3 className="font-display text-sm font-semibold text-white">
                  Risk-over-Time
                </h3>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-neutral-400">
                  <span>Daily flagged high-risk returns vs. total processed (last 30 days)</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-neutral-300">
                    {dataset.riskOverTime.startDate} to {dataset.riskOverTime.endDate}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-red-400">
                    {dataset.riskOverTime.totalFlaggedHighRisk30d} high-risk
                  </span>
                  <span aria-hidden="true">/</span>
                  <span className="font-mono tabular-nums text-neutral-200">
                    {dataset.riskOverTime.totalProcessed30d} processed
                  </span>
                  <span className="font-mono tabular-nums text-neutral-400">
                    ({dataset.riskOverTime.highRiskRatePct.toFixed(1)}%)
                  </span>
                  {dataset.riskOverTime.peakHighRiskDay && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-neutral-300">
                        Peak {dataset.riskOverTime.peakHighRiskDay.shortLabel} (
                        {dataset.riskOverTime.peakHighRiskDay.flaggedHighRisk})
                      </span>
                    </>
                  )}
                  {dataset.riskOverTime.outOfWindowCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-neutral-500">
                        {dataset.riskOverTime.outOfWindowCount} outside 30d window
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-4 text-[11px] text-neutral-300 shrink-0">
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className="inline-block w-3 h-0.5 bg-neutral-200"
                    aria-hidden="true"
                  />
                  <span>Total Processed</span>
                </span>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className="inline-block w-3 h-0.5 bg-red-500"
                    aria-hidden="true"
                  />
                  <span>Flagged High-Risk</span>
                </span>
              </div>
            </div>

            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={dataset.riskOverTime.days}
                  margin={{ top: 10, right: 16, left: -12, bottom: 4 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke={COLORS.grid}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="shortLabel"
                    interval={4}
                    tick={{ fill: COLORS.axis, fontSize: 11 }}
                    axisLine={{ stroke: COLORS.grid }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: COLORS.axis, fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ stroke: '#404040', strokeDasharray: '3 3' }}
                    content={<RiskOverTimeTooltip />}
                  />
                  <Line
                    type="monotone"
                    dataKey="totalProcessed"
                    name="Total Processed Returns"
                    stroke="#e5e5e5"
                    strokeWidth={2}
                    dot={(props) => {
                      const { cx, cy, payload, index } = props;
                      if (
                        typeof cx !== 'number' ||
                        typeof cy !== 'number' ||
                        !payload ||
                        payload.totalProcessed === 0
                      ) {
                        return <g key={`total-dot-empty-${index}`} />;
                      }
                      return (
                        <circle
                          key={`total-dot-${payload.date}`}
                          cx={cx}
                          cy={cy}
                          r={3}
                          fill="#000000"
                          stroke="#e5e5e5"
                          strokeWidth={1.5}
                        />
                      );
                    }}
                    activeDot={{ r: 5, fill: '#ffffff', stroke: '#000000', strokeWidth: 1.5 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="flaggedHighRisk"
                    name="Flagged High-Risk Returns"
                    stroke={COLORS.deny}
                    strokeWidth={2.25}
                    dot={(props) => {
                      const { cx, cy, payload, index } = props;
                      if (
                        typeof cx !== 'number' ||
                        typeof cy !== 'number' ||
                        !payload ||
                        payload.flaggedHighRisk === 0
                      ) {
                        return <g key={`risk-dot-empty-${index}`} />;
                      }
                      return (
                        <circle
                          key={`risk-dot-${payload.date}`}
                          cx={cx}
                          cy={cy}
                          r={3.25}
                          fill="#000000"
                          stroke={COLORS.deny}
                          strokeWidth={1.75}
                        />
                      );
                    }}
                    activeDot={{ r: 5, fill: COLORS.deny, stroke: '#000000', strokeWidth: 1.5 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Primary Charts: Regions & Loyalty Tiers */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {/* Chart 1: Regional Fraud Risk Distribution */}
            <section className="border border-neutral-800 bg-neutral-950 rounded-md p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Risk Distribution by Region
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Click any region bar to cross-filter · White line plots mean risk score
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-neutral-400">
                  {stackMode === 'decision' ? (
                    <>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-emerald-500" aria-hidden="true" />
                        Approve
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-amber-500" aria-hidden="true" />
                        Review
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-red-500" aria-hidden="true" />
                        Deny
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-emerald-500" aria-hidden="true" />
                        Low
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-amber-500" aria-hidden="true" />
                        Med
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-orange-500" aria-hidden="true" />
                        High
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-red-600" aria-hidden="true" />
                        Crit
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={dataset.byRegion}
                    margin={{ top: 10, right: 12, left: -12, bottom: 4 }}
                    onClick={handleRegionChartClick}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke={COLORS.grid}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="region"
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={{ stroke: COLORS.grid }}
                      tickLine={false}
                    />
                    <YAxis
                      yAxisId="count"
                      allowDecimals={false}
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      yAxisId="risk"
                      orientation="right"
                      domain={[0, 100]}
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                      content={<DarkChartTooltip />}
                    />
                    <ReferenceLine
                      yAxisId="risk"
                      y={config.denyThreshold}
                      stroke="#525252"
                      strokeDasharray="4 4"
                    />
                    {stackMode === 'decision' ? (
                      <>
                        <Bar
                          yAxisId="count"
                          dataKey="approve"
                          name="Approve"
                          stackId="regionStack"
                          fill={COLORS.approve}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="manual_review"
                          name="Manual Review"
                          stackId="regionStack"
                          fill={COLORS.manualReview}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="deny"
                          name="Deny"
                          stackId="regionStack"
                          fill={COLORS.deny}
                          radius={[3, 3, 0, 0]}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                      </>
                    ) : (
                      <>
                        <Bar
                          yAxisId="count"
                          dataKey="lowBand"
                          name="Low Risk"
                          stackId="regionBand"
                          fill={COLORS.lowBand}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="mediumBand"
                          name="Medium Risk"
                          stackId="regionBand"
                          fill={COLORS.mediumBand}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="highBand"
                          name="High Risk"
                          stackId="regionBand"
                          fill={COLORS.highBand}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="criticalBand"
                          name="Critical Risk"
                          stackId="regionBand"
                          fill={COLORS.criticalBand}
                          radius={[3, 3, 0, 0]}
                          maxBarSize={38}
                          className="cursor-pointer"
                        />
                      </>
                    )}
                    <Line
                      yAxisId="risk"
                      type="monotone"
                      dataKey="avgRiskScore"
                      name="Mean Risk Score"
                      stroke={COLORS.avgLine}
                      strokeWidth={2}
                      dot={{ r: 3.5, fill: '#000000', stroke: '#ffffff', strokeWidth: 1.5 }}
                      activeDot={{ r: 5, fill: '#ffffff', stroke: '#000000', strokeWidth: 1.5 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Chart 2: Loyalty Tier Fraud Risk Distribution */}
            <section className="border border-neutral-800 bg-neutral-950 rounded-md p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Risk Distribution by Loyalty Tier
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Click any tier bar to isolate customer segment · Dashed line marks deny threshold
                  </p>
                </div>
                <div className="text-[11px] font-mono text-neutral-400 tabular-nums">
                  Deny ≥ {config.denyThreshold}
                </div>
              </div>

              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={dataset.byLoyaltyTier}
                    margin={{ top: 10, right: 12, left: -12, bottom: 4 }}
                    onClick={handleTierChartClick}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke={COLORS.grid}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={{ stroke: COLORS.grid }}
                      tickLine={false}
                    />
                    <YAxis
                      yAxisId="count"
                      allowDecimals={false}
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      yAxisId="risk"
                      orientation="right"
                      domain={[0, 100]}
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                      content={<DarkChartTooltip />}
                    />
                    <ReferenceLine
                      yAxisId="risk"
                      y={config.denyThreshold}
                      stroke="#525252"
                      strokeDasharray="4 4"
                    />
                    {stackMode === 'decision' ? (
                      <>
                        <Bar
                          yAxisId="count"
                          dataKey="approve"
                          name="Approve"
                          stackId="tierStack"
                          fill={COLORS.approve}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="manual_review"
                          name="Manual Review"
                          stackId="tierStack"
                          fill={COLORS.manualReview}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="deny"
                          name="Deny"
                          stackId="tierStack"
                          fill={COLORS.deny}
                          radius={[3, 3, 0, 0]}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                      </>
                    ) : (
                      <>
                        <Bar
                          yAxisId="count"
                          dataKey="lowBand"
                          name="Low Risk"
                          stackId="tierBand"
                          fill={COLORS.lowBand}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="mediumBand"
                          name="Medium Risk"
                          stackId="tierBand"
                          fill={COLORS.mediumBand}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="highBand"
                          name="High Risk"
                          stackId="tierBand"
                          fill={COLORS.highBand}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                        <Bar
                          yAxisId="count"
                          dataKey="criticalBand"
                          name="Critical Risk"
                          stackId="tierBand"
                          fill={COLORS.criticalBand}
                          radius={[3, 3, 0, 0]}
                          maxBarSize={48}
                          className="cursor-pointer"
                        />
                      </>
                    )}
                    <Line
                      yAxisId="risk"
                      type="monotone"
                      dataKey="avgRiskScore"
                      name="Mean Risk Score"
                      stroke={COLORS.avgLine}
                      strokeWidth={2}
                      dot={{ r: 3.5, fill: '#000000', stroke: '#ffffff', strokeWidth: 1.5 }}
                      activeDot={{ r: 5, fill: '#ffffff', stroke: '#000000', strokeWidth: 1.5 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Secondary Charts: Score Histogram & Financial Exposure */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {/* Chart 3: Score Continuum Histogram by Loyalty Tier */}
            <section className="border border-neutral-800 bg-neutral-950 rounded-md p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Score Spectrum by Loyalty Tier
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Return counts across 0–100 score buckets segmented by loyalty tier
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-neutral-400">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-red-500" aria-hidden="true" />
                    Standard
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-amber-500" aria-hidden="true" />
                    Silver
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-neutral-400" aria-hidden="true" />
                    Gold
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-emerald-500" aria-hidden="true" />
                    Platinum
                  </span>
                </div>
              </div>

              <div className="h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={dataset.scoreDistribution}
                    margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke={COLORS.grid}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="bucket"
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={{ stroke: COLORS.grid }}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                      content={<DarkChartTooltip />}
                    />
                    <Bar
                      dataKey="platinum"
                      name="Platinum"
                      stackId="scoreTier"
                      fill={COLORS.tierPlatinum}
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="gold"
                      name="Gold"
                      stackId="scoreTier"
                      fill={COLORS.tierGold}
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="silver"
                      name="Silver"
                      stackId="scoreTier"
                      fill={COLORS.tierSilver}
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="standard"
                      name="Standard"
                      stackId="scoreTier"
                      fill={COLORS.tierStandard}
                      radius={[3, 3, 0, 0]}
                      maxBarSize={44}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Chart 4: Dollar Exposure by Region */}
            <section className="border border-neutral-800 bg-neutral-950 rounded-md p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Return Value Exposure by Region
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Flagged or denied return dollars compared against cleared return volume
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-neutral-400">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-red-500" aria-hidden="true" />
                    Flagged Exposure
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-neutral-700" aria-hidden="true" />
                    Cleared Value
                  </span>
                </div>
              </div>

              <div className="h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={regionalExposureData}
                    layout="vertical"
                    margin={{ top: 4, right: 16, left: 10, bottom: 4 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke={COLORS.grid}
                      horizontal={false}
                    />
                    <XAxis
                      type="number"
                      tick={{ fill: COLORS.axis, fontSize: 11 }}
                      axisLine={{ stroke: COLORS.grid }}
                      tickLine={false}
                      tickFormatter={(val: number) => `$${val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val}`}
                    />
                    <YAxis
                      type="category"
                      dataKey="region"
                      width={74}
                      tick={{ fill: '#d4d4d4', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                      content={<DarkChartTooltip currencyKeys={exposureCurrencyKeys} />}
                    />
                    <Bar
                      dataKey="exposureValue"
                      name="Flagged Exposure"
                      stackId="dollarStack"
                      fill={COLORS.exposure}
                      barSize={18}
                    />
                    <Bar
                      dataKey="clearedValue"
                      name="Cleared Value"
                      stackId="dollarStack"
                      fill={COLORS.clearedValue}
                      radius={[0, 3, 3, 0]}
                      barSize={18}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Region x Loyalty Tier Cross-Breakdown & Drill-Down */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <section className="xl:col-span-7 border border-neutral-800 bg-neutral-950 rounded-md overflow-hidden">
              <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-white">
                    Region × Loyalty Tier Segments
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Ranked by mean fraud risk score · Select any segment to focus the view
                  </p>
                </div>
                <span className="font-mono text-xs text-neutral-500 tabular-nums">
                  {dataset.crossMatrix.length} active
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-neutral-800 text-neutral-400">
                      <th className="text-left font-medium px-4 py-2.5">Region</th>
                      <th className="text-left font-medium px-3 py-2.5">Loyalty Tier</th>
                      <th className="text-right font-medium px-3 py-2.5">Returns</th>
                      <th className="text-right font-medium px-3 py-2.5">Deny / Rev</th>
                      <th className="text-right font-medium px-3 py-2.5">Mean Risk</th>
                      <th className="text-right font-medium px-4 py-2.5">Exposure</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800/80">
                    {dataset.crossMatrix.map((seg) => {
                      const isSelected =
                        selectedRegion === seg.region && selectedTier === seg.tier;
                      const riskTone =
                        seg.avgRiskScore >= config.denyThreshold
                          ? 'text-red-400'
                          : seg.avgRiskScore >= config.manualReviewThreshold
                            ? 'text-amber-400'
                            : 'text-emerald-400';

                      return (
                        <tr
                          key={seg.key}
                          onClick={() => {
                            if (isSelected) {
                              resetFilters();
                            } else {
                              setSelectedRegion(seg.region);
                              setSelectedTier(seg.tier);
                            }
                          }}
                          className={`transition-colors cursor-pointer ${
                            isSelected ? 'bg-neutral-900' : 'hover:bg-neutral-900/60'
                          }`}
                        >
                          <td className="px-4 py-2.5 font-medium text-white">
                            {seg.region}
                          </td>
                          <td className="px-3 py-2.5 text-neutral-300">
                            {seg.tierLabel}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-neutral-200">
                            {seg.total}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-neutral-400">
                            {seg.deny} / {seg.manual_review}
                          </td>
                          <td
                            className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${riskTone}`}
                          >
                            {seg.avgRiskScore.toFixed(1)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-neutral-200">
                            {formatUsd(seg.exposureValue)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Highest-Risk Returns in Current Slice */}
            <section className="xl:col-span-5 border border-neutral-800 bg-neutral-950 rounded-md overflow-hidden">
              <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-white">
                    Top Risk Returns in Slice
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Jump directly to the Review Queue inspector
                  </p>
                </div>
                <span className="font-mono text-xs text-neutral-500 tabular-nums">
                  Top {Math.min(8, dataset.matchingRows.length)}
                </span>
              </div>
              <div className="divide-y divide-neutral-800/80">
                {dataset.matchingRows.slice(0, 8).map((row) => {
                  const actionLabel =
                    row.decision.action === 'deny'
                      ? 'Deny'
                      : row.decision.action === 'manual_review'
                        ? 'Review'
                        : 'Approve';
                  const actionColor =
                    row.decision.action === 'deny'
                      ? 'text-red-400'
                      : row.decision.action === 'manual_review'
                        ? 'text-amber-400'
                        : 'text-emerald-400';

                  return (
                    <div
                      key={row.request.request_id}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-neutral-900/50 transition-colors"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-white">
                            {row.request.request_id}
                          </span>
                          <span className="text-neutral-600" aria-hidden="true">
                            ·
                          </span>
                          <span className={`font-medium ${actionColor}`}>
                            {actionLabel}
                          </span>
                          <span className="text-neutral-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono text-neutral-300 tabular-nums">
                            {row.decision.risk_score.toFixed(0)}
                          </span>
                        </div>
                        <div className="text-[11px] text-neutral-400 truncate">
                          {row.resolvedRegion} · {LOYALTY_TIER_LABELS[row.resolvedTier]} ·{' '}
                          <span className="font-mono tabular-nums text-neutral-300">
                            {formatUsd(row.decision.total_value)}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onInspectInQueue(row.request.request_id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-neutral-200 hover:text-white bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Inspect</span>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
