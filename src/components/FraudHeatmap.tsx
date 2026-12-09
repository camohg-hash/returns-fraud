import { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { Clock, Flame, Grid3X3, X } from 'lucide-react';
import type { AuditLogEntry } from '../engine/models';
import { formatCurrency } from '../engine/agent';
import {
  FraudHeatmapCell,
  FraudHeatmapSelection,
  HeatmapGranularity,
  HeatmapMetricMode,
  HeatmapTimeSource,
  buildFraudHeatmapMatrix,
  getCellMetricValue,
} from '../engine/fraudHeatmap';

interface FraudHeatmapProps {
  entries: AuditLogEntry[];
  selection: FraudHeatmapSelection | null;
  onSelectCell: (next: FraudHeatmapSelection | null) => void;
}

const SVG_WIDTH = 960;
const SVG_HEIGHT = 248;
const MARGIN = { top: 28, right: 94, bottom: 44, left: 92 };

function formatCellShortValue(
  cell: FraudHeatmapCell,
  metricMode: HeatmapMetricMode,
  isHourly: boolean
): string {
  if (cell.flaggedCount === 0) return '';
  if (metricMode === 'flag_rate') {
    return isHourly
      ? `${Math.round(cell.flagRatePct)}`
      : `${Math.round(cell.flagRatePct)}%`;
  }
  if (metricMode === 'flagged_value') {
    if (cell.flaggedValue >= 1000) {
      return `$${(cell.flaggedValue / 1000).toFixed(1)}k`;
    }
    return `$${Math.round(cell.flaggedValue)}`;
  }
  return String(cell.flaggedCount);
}

export function FraudHeatmap({
  entries,
  selection,
  onSelectCell,
}: FraudHeatmapProps) {
  const [granularity, setGranularity] = useState<HeatmapGranularity>('4h_blocks');
  const [timeSource, setTimeSource] = useState<HeatmapTimeSource>('return_time');
  const [metricMode, setMetricMode] = useState<HeatmapMetricMode>('flagged_count');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);

  const matrix = useMemo(
    () =>
      buildFraudHeatmapMatrix(entries, {
        granularity,
        timeSource,
        metricMode,
      }),
    [entries, granularity, timeSource, metricMode]
  );

  const activeCell: FraudHeatmapCell | null = useMemo(() => {
    if (hoveredKey) {
      const found = matrix.cells.find(
        (c) => `${c.tier}::${c.bucketId}` === hoveredKey
      );
      if (found) return found;
    }
    if (
      selection &&
      selection.granularity === granularity &&
      selection.timeSource === timeSource
    ) {
      const found = matrix.cells.find(
        (c) => c.tier === selection.tier && c.bucketId === selection.bucketId
      );
      if (found) return found;
    }
    return matrix.peakCell;
  }, [hoveredKey, selection, granularity, timeSource, matrix]);

  // Render D3 heatmap whenever matrix, selection, or hover state updates
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const innerW = SVG_WIDTH - MARGIN.left - MARGIN.right;
    const innerH = SVG_HEIGHT - MARGIN.top - MARGIN.bottom;
    const isHourly = matrix.granularity === 'hourly';

    const g = svg
      .append('g')
      .attr('transform', `translate(${MARGIN.left},${MARGIN.top})`);

    const xScale = d3
      .scaleBand<string>()
      .domain(matrix.buckets.map((b) => b.id))
      .range([0, innerW])
      .padding(isHourly ? 0.1 : 0.08);

    const yScale = d3
      .scaleBand<string>()
      .domain(matrix.tiers.map((t) => t.tier))
      .range([0, innerH])
      .padding(0.14);

    const domainMax = Math.max(1, matrix.maxMetricValue);
    const colorScale = d3
      .scaleSequential<string>()
      .domain([0, domainMax])
      .interpolator(
        d3.interpolateRgbBasis([
          '#270909',
          '#5b0e0e',
          '#991b1b',
          '#dc2626',
          '#ef4444',
          '#f87171',
        ])
      );

    // Column header ticks (Time-of-Day)
    const xAxisGroup = g
      .append('g')
      .attr('transform', `translate(0,${innerH + 8})`);

    xAxisGroup
      .selectAll('text.x-tick')
      .data(matrix.buckets)
      .join('text')
      .attr('class', 'x-tick')
      .attr('x', (b) => (xScale(b.id) ?? 0) + xScale.bandwidth() / 2)
      .attr('y', 10)
      .attr('text-anchor', 'middle')
      .attr('fill', (b) =>
        matrix.bucketTotals[b.id]?.flagged > 0 ? '#d4d4d4' : '#525252'
      )
      .attr('font-size', isHourly ? '9.5px' : '11px')
      .attr('font-weight', (b) =>
        matrix.bucketTotals[b.id]?.flagged > 0 ? '600' : '400'
      )
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((b) => (isHourly ? `${b.shortLabel}h` : b.rangeLabel));

    if (!isHourly) {
      xAxisGroup
        .selectAll('text.x-subtick')
        .data(matrix.buckets)
        .join('text')
        .attr('class', 'x-subtick')
        .attr('x', (b) => (xScale(b.id) ?? 0) + xScale.bandwidth() / 2)
        .attr('y', 25)
        .attr('text-anchor', 'middle')
        .attr('fill', '#737373')
        .attr('font-size', '10px')
        .text((b) => b.periodName);
    } else {
      const periods = [
        { label: 'Late Night (00–03)', centerIdx: 1.5 },
        { label: 'Early Morning (04–07)', centerIdx: 5.5 },
        { label: 'Morning (08–11)', centerIdx: 9.5 },
        { label: 'Afternoon (12–15)', centerIdx: 13.5 },
        { label: 'Evening (16–19)', centerIdx: 17.5 },
        { label: 'Shift Close (20–23)', centerIdx: 21.5 },
      ];
      xAxisGroup
        .selectAll('text.x-period')
        .data(periods)
        .join('text')
        .attr('class', 'x-period')
        .attr('x', (p) => ((p.centerIdx + 0.5) / 24) * innerW)
        .attr('y', 26)
        .attr('text-anchor', 'middle')
        .attr('fill', '#737373')
        .attr('font-size', '9.5px')
        .text((p) => p.label);
    }

    // Column totals along top axis
    g.append('g')
      .selectAll('text.col-total')
      .data(matrix.buckets)
      .join('text')
      .attr('class', 'col-total')
      .attr('x', (b) => (xScale(b.id) ?? 0) + xScale.bandwidth() / 2)
      .attr('y', -10)
      .attr('text-anchor', 'middle')
      .attr('fill', (b) =>
        matrix.bucketTotals[b.id]?.flagged > 0 ? '#a3a3a3' : '#404040'
      )
      .attr('font-size', isHourly ? '9px' : '10px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((b) => {
        const count = matrix.bucketTotals[b.id]?.flagged ?? 0;
        if (count === 0) return isHourly ? '' : '0';
        return isHourly ? String(count) : `${count} flagged`;
      });

    // Y-axis Loyalty Tier Labels (left)
    g.append('g')
      .selectAll('text.y-label')
      .data(matrix.tiers)
      .join('text')
      .attr('class', 'y-label')
      .attr('x', -14)
      .attr('y', (t) => (yScale(t.tier) ?? 0) + yScale.bandwidth() / 2 + 4)
      .attr('text-anchor', 'end')
      .attr('fill', (t) =>
        matrix.tierTotals[t.tier].flagged > 0 ? '#f5f5f5' : '#737373'
      )
      .attr('font-size', '12px')
      .attr('font-weight', (t) =>
        matrix.tierTotals[t.tier].flagged > 0 ? '600' : '400'
      )
      .text((t) => t.label);

    // Row Totals (right)
    g.append('g')
      .selectAll('text.row-total')
      .data(matrix.tiers)
      .join('text')
      .attr('class', 'row-total')
      .attr('x', innerW + 12)
      .attr('y', (t) => (yScale(t.tier) ?? 0) + yScale.bandwidth() / 2 + 4)
      .attr('text-anchor', 'start')
      .attr('fill', (t) =>
        matrix.tierTotals[t.tier].flagged > 0 ? '#f87171' : '#525252'
      )
      .attr('font-size', '11px')
      .attr('font-weight', '600')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((t) => {
        const tot = matrix.tierTotals[t.tier];
        return `${tot.flagged}/${tot.total} flag`;
      });

    // Heatmap Cells via D3 data join
    const cellGroups = g
      .selectAll<SVGGElement, FraudHeatmapCell>('g.heatmap-cell')
      .data(matrix.cells, (d) => `${d.tier}::${d.bucketId}`)
      .join('g')
      .attr('class', 'heatmap-cell')
      .attr('role', 'button')
      .attr('tabindex', 0)
      .attr(
        'aria-label',
        (d) =>
          `${d.tierLabel} tier, ${d.bucketRangeLabel}: ${d.flaggedCount} flagged of ${d.totalCount} returns (${d.flagRatePct}%)`
      )
      .style('cursor', (d) => (d.totalCount > 0 ? 'pointer' : 'default'))
      .on('mouseenter', (_event, d) => {
        setHoveredKey(`${d.tier}::${d.bucketId}`);
      })
      .on('mouseleave', () => {
        setHoveredKey(null);
      })
      .on('focus', (_event, d) => {
        setHoveredKey(`${d.tier}::${d.bucketId}`);
      })
      .on('click', (_event, d) => {
        if (d.totalCount === 0) return;
        const isAlreadySelected =
          selection?.tier === d.tier &&
          selection?.bucketId === d.bucketId &&
          selection?.granularity === matrix.granularity &&
          selection?.timeSource === matrix.timeSource;
        if (isAlreadySelected) {
          onSelectCell(null);
        } else {
          onSelectCell({
            tier: d.tier,
            tierLabel: d.tierLabel,
            bucketId: d.bucketId,
            bucketRangeLabel: d.bucketRangeLabel,
            granularity: matrix.granularity,
            timeSource: matrix.timeSource,
          });
        }
      })
      .on('keydown', (event: KeyboardEvent, d) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (d.totalCount === 0) return;
          const isAlreadySelected =
            selection?.tier === d.tier &&
            selection?.bucketId === d.bucketId &&
            selection?.granularity === matrix.granularity &&
            selection?.timeSource === matrix.timeSource;
          onSelectCell(
            isAlreadySelected
              ? null
              : {
                  tier: d.tier,
                  tierLabel: d.tierLabel,
                  bucketId: d.bucketId,
                  bucketRangeLabel: d.bucketRangeLabel,
                  granularity: matrix.granularity,
                  timeSource: matrix.timeSource,
                }
          );
        }
      });

    cellGroups
      .append('rect')
      .attr('x', (d) => xScale(d.bucketId) ?? 0)
      .attr('y', (d) => yScale(d.tier) ?? 0)
      .attr('width', xScale.bandwidth())
      .attr('height', yScale.bandwidth())
      .attr('rx', isHourly ? 3 : 5)
      .attr('fill', (d) => {
        const val = getCellMetricValue(d, matrix.metricMode);
        if (val <= 0) {
          return d.nonFlaggedCount > 0 ? '#18181b' : '#0d0d0d';
        }
        return colorScale(val);
      })
      .attr('stroke', (d) => {
        const key = `${d.tier}::${d.bucketId}`;
        const isSelected =
          selection?.tier === d.tier &&
          selection?.bucketId === d.bucketId &&
          selection?.granularity === matrix.granularity &&
          selection?.timeSource === matrix.timeSource;
        if (isSelected) return '#ffffff';
        if (hoveredKey === key) return '#d4d4d4';
        if (d.flaggedCount > 0) return 'rgba(248, 113, 113, 0.35)';
        return '#262626';
      })
      .attr('stroke-width', (d) => {
        const isSelected =
          selection?.tier === d.tier &&
          selection?.bucketId === d.bucketId &&
          selection?.granularity === matrix.granularity &&
          selection?.timeSource === matrix.timeSource;
        return isSelected ? 1.75 : 1;
      });

    // Cell value labels
    cellGroups
      .append('text')
      .attr('x', (d) => (xScale(d.bucketId) ?? 0) + xScale.bandwidth() / 2)
      .attr('y', (d) => (yScale(d.tier) ?? 0) + yScale.bandwidth() / 2 + 4)
      .attr('text-anchor', 'middle')
      .attr('pointer-events', 'none')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .attr('font-size', isHourly ? '10px' : '12px')
      .attr('font-weight', (d) => (d.flaggedCount > 0 ? '700' : '400'))
      .attr('fill', (d) => {
        if (d.flaggedCount === 0) {
          return d.nonFlaggedCount > 0 ? '#737373' : '#2e2e2e';
        }
        const ratio = getCellMetricValue(d, matrix.metricMode) / domainMax;
        return ratio >= 0.85 ? '#0a0a0a' : '#ffffff';
      })
      .text((d) => {
        if (d.flaggedCount > 0) {
          return formatCellShortValue(d, matrix.metricMode, isHourly);
        }
        if (!isHourly && d.nonFlaggedCount > 0) {
          return `0 / ${d.nonFlaggedCount}`;
        }
        return isHourly ? '' : '—';
      });

    // Subtle hotspot diamond indicator in top-right corner of the peak cell
    if (matrix.peakCell) {
      const peak = matrix.peakCell;
      const px = (xScale(peak.bucketId) ?? 0) + xScale.bandwidth() - (isHourly ? 6 : 10);
      const py = (yScale(peak.tier) ?? 0) + (isHourly ? 6 : 9);
      g.append('polygon')
        .attr(
          'points',
          `${px},${py - 4} ${px + 4},${py} ${px},${py + 4} ${px - 4},${py}`
        )
        .attr('fill', '#fbbf24')
        .attr('pointer-events', 'none');
    }
  }, [matrix, selection, hoveredKey, onSelectCell]);

  const handleGranularityChange = (next: HeatmapGranularity) => {
    setGranularity(next);
    if (selection) onSelectCell(null);
  };

  const handleTimeSourceChange = (next: HeatmapTimeSource) => {
    setTimeSource(next);
    if (selection) onSelectCell(null);
  };

  const handleJumpToHotspot = () => {
    if (!matrix.peakCell) return;
    const isAlready =
      selection?.tier === matrix.peakCell.tier &&
      selection?.bucketId === matrix.peakCell.bucketId &&
      selection?.granularity === matrix.granularity &&
      selection?.timeSource === matrix.timeSource;
    if (isAlready) {
      onSelectCell(null);
    } else {
      onSelectCell({
        tier: matrix.peakCell.tier,
        tierLabel: matrix.peakCell.tierLabel,
        bucketId: matrix.peakCell.bucketId,
        bucketRangeLabel: matrix.peakCell.bucketRangeLabel,
        granularity: matrix.granularity,
        timeSource: matrix.timeSource,
      });
    }
  };

  const maxLegendLabel =
    metricMode === 'flag_rate'
      ? `${Math.round(matrix.maxMetricValue)}%`
      : metricMode === 'flagged_value'
        ? formatCurrency(matrix.maxMetricValue)
        : String(matrix.maxMetricValue);

  return (
    <section
      aria-label="Fraud heatmap by time of day and customer loyalty tier"
      className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden"
    >
      {/* Header Row */}
      <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Grid3X3 size={15} className="text-neutral-300 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-white">
              Fraud Heatmap · Time-of-Day × Loyalty Tier
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
            {matrix.totalFlagged} flagged across {matrix.totalEvaluated} audited returns · Click any populated cell to filter audit log
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selection && (
            <button
              type="button"
              onClick={() => onSelectCell(null)}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-mono text-white bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
            >
              <Clock size={12} aria-hidden="true" />
              <span>
                {selection.tierLabel} · {selection.bucketRangeLabel}
              </span>
              <X size={12} className="text-neutral-400" aria-hidden="true" />
            </button>
          )}

          {/* Metric Intensity Segmented Control */}
          <div
            role="group"
            aria-label="Heatmap intensity metric"
            className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md"
          >
            {(
              [
                { id: 'flagged_count', label: 'Flag Count' },
                { id: 'flag_rate', label: 'Flag Rate' },
                { id: 'flagged_value', label: '$ Exposure' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMetricMode(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  metricMode === opt.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Time Granularity Toggle */}
          <div
            role="group"
            aria-label="Time-of-day granularity"
            className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md"
          >
            {(
              [
                { id: '4h_blocks', label: '4h Blocks' },
                { id: 'hourly', label: '24h Hourly' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleGranularityChange(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  granularity === opt.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Timestamp Source Toggle */}
          <div
            role="group"
            aria-label="Heatmap timestamp source"
            className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md"
          >
            {(
              [
                { id: 'return_time', label: 'Return Hour' },
                { id: 'scored_at', label: 'Scored Hour' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleTimeSourceChange(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  timeSource === opt.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Color Scale Legend & Active Cell Readout */}
      <div className="px-5 py-2.5 bg-black/50 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5 font-mono tabular-nums text-neutral-400">
          <span>0</span>
          <span
            className="inline-block w-28 h-2.5 rounded-xs border border-neutral-800"
            style={{
              background:
                'linear-gradient(90deg, #0d0d0d 0%, #450a0a 22%, #991b1b 50%, #dc2626 74%, #f87171 100%)',
            }}
            aria-hidden="true"
          />
          <span className="text-neutral-200">{maxLegendLabel}</span>
          <span className="text-neutral-700" aria-hidden="true">
            ·
          </span>
          <span className="inline-flex items-center gap-1 text-amber-400 font-sans">
            <span
              className="inline-block w-2 h-2 rotate-45 bg-amber-400"
              aria-hidden="true"
            />
            <span>Hotspot</span>
          </span>
        </div>

        {activeCell ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums text-xs">
            <span className="text-white font-semibold">
              {activeCell.tierLabel} · {activeCell.bucketRangeLabel}
            </span>
            <span className="text-neutral-500 font-sans">
              ({activeCell.periodName})
            </span>
            <span className="text-neutral-700" aria-hidden="true">
              ·
            </span>
            <span
              className={
                activeCell.flaggedCount > 0
                  ? 'text-red-400 font-semibold'
                  : 'text-neutral-400'
              }
            >
              {activeCell.flaggedCount} flagged / {activeCell.totalCount} total (
              {activeCell.flagRatePct}%)
            </span>
            {activeCell.flaggedCount > 0 && (
              <>
                <span className="text-neutral-700" aria-hidden="true">
                  ·
                </span>
                <span className="text-neutral-300">
                  Avg score {activeCell.avgRiskScore.toFixed(1)}
                </span>
                <span className="text-neutral-700" aria-hidden="true">
                  ·
                </span>
                <span className="text-neutral-200">
                  {formatCurrency(activeCell.flaggedValue)}
                </span>
              </>
            )}
          </div>
        ) : (
          <span className="text-neutral-500">
            Hover or click any matrix cell to inspect temporal fraud concentration
          </span>
        )}
      </div>

      {/* D3 SVG Matrix */}
      <div className="px-4 py-4">
        {matrix.totalEvaluated === 0 ? (
          <div className="py-10 text-center text-xs text-neutral-500">
            No audit decisions recorded yet. Evaluate returns to visualize temporal and loyalty-tier fraud density.
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              role="img"
              aria-label={`D3 fraud heatmap of ${matrix.totalFlagged} flagged returns distributed across time of day and customer loyalty tiers`}
              className="w-full min-w-[660px] h-auto select-none"
            />
          </div>
        )}
      </div>

      {/* Temporal Pattern Footer Insight Strip */}
      <div className="px-5 py-2.5 bg-black/30 flex flex-wrap items-center justify-between gap-3 text-xs">
        {matrix.peakCell ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-neutral-300">
              <Flame size={14} className="text-red-400 shrink-0" aria-hidden="true" />
              <span>
                Peak temporal concentration:{' '}
                <strong className="text-white">{matrix.peakCell.tierLabel}</strong> tier
                during{' '}
                <strong className="font-mono text-white">
                  {matrix.peakCell.bucketRangeLabel}
                </strong>{' '}
                ({matrix.peakCell.periodName}) —{' '}
                <span className="font-mono tabular-nums text-red-400 font-semibold">
                  {matrix.peakCell.flaggedCount} flagged
                </span>{' '}
                ({matrix.peakCell.flagRatePct}% flag rate ·{' '}
                <span className="font-mono tabular-nums">
                  {formatCurrency(matrix.peakCell.flaggedValue)}
                </span>{' '}
                at risk · avg score{' '}
                <span className="font-mono tabular-nums">
                  {matrix.peakCell.avgRiskScore.toFixed(1)}
                </span>
                )
              </span>
            </div>

            <button
              type="button"
              onClick={handleJumpToHotspot}
              className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selection?.tier === matrix.peakCell.tier &&
                selection?.bucketId === matrix.peakCell.bucketId
                  ? 'bg-white text-black border-white font-semibold'
                  : 'bg-neutral-900 text-neutral-200 border-neutral-800 hover:bg-neutral-800 hover:text-white'
              }`}
            >
              {selection?.tier === matrix.peakCell.tier &&
              selection?.bucketId === matrix.peakCell.bucketId
                ? 'Clear Hotspot Filter'
                : `Filter Hotspot (${matrix.peakCell.tierLabel} · ${matrix.peakCell.bucketShortLabel})`}
            </button>
          </>
        ) : (
          <span className="text-neutral-400">
            No flagged returns detected across loyalty tiers or time-of-day windows.
          </span>
        )}
      </div>
    </section>
  );
}
