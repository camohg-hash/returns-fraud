import { useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, Calendar, X } from 'lucide-react';
import type { AuditLogEntry } from '../engine/models';
import { formatCurrency } from '../engine/agent';
import {
  AuditDateAxis,
  DailyFlagTrendPoint,
  build30DayFlagTrend,
} from '../engine/auditTrend';

interface AuditFlagTrendChartProps {
  entries: AuditLogEntry[];
  dateAxis: AuditDateAxis;
  onChangeDateAxis: (axis: AuditDateAxis) => void;
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}

type ChartLayoutMode = 'stacked' | 'grouped';

const CHART_WIDTH = 960;
const CHART_HEIGHT = 216;
const PAD_LEFT = 40;
const PAD_RIGHT = 16;
const PAD_TOP = 22;
const PAD_BOTTOM = 30;

export function AuditFlagTrendChart({
  entries,
  dateAxis,
  onChangeDateAxis,
  selectedDate,
  onSelectDate,
}: AuditFlagTrendChartProps) {
  const [layoutMode, setLayoutMode] = useState<ChartLayoutMode>('stacked');
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const trend = useMemo(
    () => build30DayFlagTrend(entries, { dateAxis }),
    [entries, dateAxis]
  );

  const activeDay: DailyFlagTrendPoint | null = useMemo(() => {
    if (hoveredDate) {
      return trend.days.find((d) => d.date === hoveredDate) ?? null;
    }
    if (selectedDate) {
      return trend.days.find((d) => d.date === selectedDate) ?? null;
    }
    return trend.peakDay ?? trend.days[trend.days.length - 1] ?? null;
  }, [hoveredDate, selectedDate, trend]);

  const plotWidth = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const rawMax =
    layoutMode === 'stacked' ? trend.maxDailyTotal : trend.maxDailySeries;
  const yMax = Math.max(4, rawMax, trend.spikeThreshold);
  // Choose crisp integer Y ticks (0, mid, top)
  const yTicks = useMemo(() => {
    const mid = Math.ceil(yMax / 2);
    if (mid === yMax) return [0, yMax];
    return [0, mid, yMax];
  }, [yMax]);

  const scaleY = (val: number): number => {
    if (yMax <= 0) return PAD_TOP + plotHeight;
    return PAD_TOP + plotHeight - (val / yMax) * plotHeight;
  };

  const slotWidth = plotWidth / trend.days.length;
  const spikeLineY = scaleY(trend.spikeThreshold);

  const handleBarClick = (date: string) => {
    onSelectDate(selectedDate === date ? null : date);
  };

  return (
    <section
      aria-label="30-day flagged versus non-flagged returns summary"
      className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden"
    >
      {/* Header Row */}
      <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BarChart3 size={15} className="text-neutral-300 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-white">
              30-Day Flagged vs. Non-Flagged Returns
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
            {trend.startDate} to {trend.endDate} · {trend.totalFlagged} flagged ({trend.overallFlagRatePct}%) · {trend.totalNonFlagged} non-flagged · {trend.spikeDays.length}{' '}
            {trend.spikeDays.length === 1 ? 'spike' : 'spikes'} detected
            {trend.outOfWindowCount > 0
              ? ` · ${trend.outOfWindowCount} older than 30d`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectedDate && (
            <button
              type="button"
              onClick={() => onSelectDate(null)}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-mono text-white bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
            >
              <Calendar size={12} aria-hidden="true" />
              <span>Date: {selectedDate}</span>
              <X size={12} className="text-neutral-400" aria-hidden="true" />
            </button>
          )}

          {/* Axis Mode Segmented Control */}
          <div
            role="group"
            aria-label="Trend date axis"
            className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md"
          >
            {(
              [
                { id: 'return_date', label: 'Return Date' },
                { id: 'scored_at', label: 'Scored Date' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeDateAxis(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  dateAxis === opt.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Chart Mode Segmented Control */}
          <div
            role="group"
            aria-label="Chart bar layout"
            className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md"
          >
            {(
              [
                { id: 'stacked', label: 'Stacked' },
                { id: 'grouped', label: 'Grouped' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLayoutMode(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  layoutMode === opt.id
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

      {/* Live Legend & Active Day Readout */}
      <div className="px-5 py-2.5 bg-black/50 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4 text-neutral-400">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="inline-block w-2.5 h-2.5 rounded-[2px] bg-red-500"
              aria-hidden="true"
            />
            <span className="text-neutral-200">Flagged</span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="inline-block w-2.5 h-2.5 rounded-[2px] bg-neutral-600"
              aria-hidden="true"
            />
            <span className="text-neutral-300">Non-Flagged</span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-mono tabular-nums">
            <span
              className="inline-block w-3.5 border-t border-dashed border-amber-400"
              aria-hidden="true"
            />
            <span>Spike threshold ≥ {trend.spikeThreshold}</span>
          </span>
        </div>

        {activeDay ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-xs">
            <span className="text-white font-semibold">{activeDay.date}</span>
            <span className="text-neutral-600" aria-hidden="true">
              ·
            </span>
            <span className="text-red-400 font-semibold">
              {activeDay.flagged} flagged
            </span>
            <span className="text-neutral-400">
              {activeDay.nonFlagged} non-flagged
            </span>
            <span className="text-neutral-600" aria-hidden="true">
              ·
            </span>
            <span className="text-neutral-300">{activeDay.flagRatePct}% rate</span>
            {activeDay.flaggedValue > 0 && (
              <>
                <span className="text-neutral-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-neutral-300">
                  {formatCurrency(activeDay.flaggedValue)} at risk
                </span>
              </>
            )}
            {activeDay.isSpike && (
              <>
                <span className="text-neutral-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-amber-400 font-semibold">
                  Spike ({activeDay.spikeMultiple}x avg)
                </span>
              </>
            )}
          </div>
        ) : (
          <span className="text-neutral-500">
            Hover or click any day bar to inspect daily counts
          </span>
        )}
      </div>

      {/* Responsive 30-Day SVG Chart */}
      <div className="px-4 py-4">
        {trend.totalReturns === 0 ? (
          <div className="py-10 text-center space-y-1.5">
            <p className="text-xs font-medium text-neutral-300">
              No return decisions fall inside the last 30 days for{' '}
              {dateAxis === 'return_date' ? 'Return Date' : 'Scored Date'}.
            </p>
            <p className="text-xs text-neutral-500">
              Switch date axis or evaluate a new return to populate the 30-day activity timeline.
            </p>
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
              role="img"
              aria-label={`30-day bar chart showing ${trend.totalFlagged} flagged returns and ${trend.totalNonFlagged} non-flagged returns from ${trend.startDate} to ${trend.endDate}`}
              className="w-full min-w-[640px] h-auto select-none"
              onMouseLeave={() => setHoveredDate(null)}
            >
              {/* Horizontal Y Gridlines & Labels */}
              {yTicks.map((tick) => {
                const y = scaleY(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={PAD_LEFT}
                      y1={y}
                      x2={CHART_WIDTH - PAD_RIGHT}
                      y2={y}
                      stroke={tick === 0 ? '#262626' : '#1a1a1a'}
                      strokeWidth={1}
                    />
                    <text
                      x={PAD_LEFT - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      fill="#737373"
                      fontSize="10"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {tick}
                    </text>
                  </g>
                );
              })}

              {/* Statistical Spike Threshold Line */}
              {trend.totalFlagged > 0 && (
                <g>
                  <line
                    x1={PAD_LEFT}
                    y1={spikeLineY}
                    x2={CHART_WIDTH - PAD_RIGHT}
                    y2={spikeLineY}
                    stroke="#f59e0b"
                    strokeOpacity={0.55}
                    strokeWidth={1}
                    strokeDasharray="4 4"
                  />
                  <text
                    x={CHART_WIDTH - PAD_RIGHT}
                    y={Math.max(12, spikeLineY - 5)}
                    textAnchor="end"
                    fill="#f59e0b"
                    fontSize="9.5"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    Spike ≥ {trend.spikeThreshold}
                  </text>
                </g>
              )}

              {/* 30 Daily Columns */}
              {trend.days.map((day, idx) => {
                const xSlot = PAD_LEFT + idx * slotWidth;
                const isSelected = selectedDate === day.date;
                const isHovered = hoveredDate === day.date;
                const isEmphasized = isSelected || isHovered;
                const baseY = PAD_TOP + plotHeight;

                const showXTick =
                  idx === 0 ||
                  idx === trend.days.length - 1 ||
                  idx % 5 === 0 ||
                  day.isSpike;

                if (layoutMode === 'stacked') {
                  const barW = Math.max(8, Math.min(18, slotWidth * 0.58));
                  const barX = xSlot + (slotWidth - barW) / 2;

                  const flaggedH =
                    day.flagged > 0
                      ? Math.max(3, baseY - scaleY(day.flagged))
                      : 0;
                  const nonFlaggedH =
                    day.nonFlagged > 0
                      ? Math.max(3, baseY - scaleY(day.nonFlagged))
                      : 0;

                  const flaggedY = baseY - flaggedH;
                  const nonFlaggedY = flaggedY - nonFlaggedH;
                  const topY =
                    day.total > 0 ? Math.min(flaggedY, nonFlaggedY) : baseY;

                  return (
                    <g
                      key={day.date}
                      role="button"
                      tabIndex={0}
                      aria-label={`${day.date}: ${day.flagged} flagged, ${day.nonFlagged} non-flagged${day.isSpike ? ', suspicious spike' : ''}`}
                      className="cursor-pointer focus:outline-none"
                      onMouseEnter={() => setHoveredDate(day.date)}
                      onFocus={() => setHoveredDate(day.date)}
                      onClick={() => handleBarClick(day.date)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleBarClick(day.date);
                        }
                      }}
                    >
                      {/* Full-height interactive hover column */}
                      <rect
                        x={xSlot + 1}
                        y={PAD_TOP}
                        width={Math.max(4, slotWidth - 2)}
                        height={plotHeight}
                        rx={3}
                        fill={
                          isSelected
                            ? 'rgba(255,255,255,0.09)'
                            : isHovered
                              ? 'rgba(255,255,255,0.05)'
                              : 'transparent'
                        }
                      />

                      {/* Subtle zero-baseline tick for quiet days */}
                      {day.total === 0 && (
                        <rect
                          x={barX}
                          y={baseY - 1.5}
                          width={barW}
                          height={1.5}
                          fill="#262626"
                        />
                      )}

                      {/* Flagged Segment (bottom, crimson) */}
                      {flaggedH > 0 && (
                        <rect
                          x={barX}
                          y={flaggedY}
                          width={barW}
                          height={flaggedH}
                          rx={nonFlaggedH === 0 ? 2 : 0}
                          fill={
                            day.isSpike
                              ? isEmphasized
                                ? '#f87171'
                                : '#ef4444'
                              : isEmphasized
                                ? '#ef4444'
                                : '#dc2626'
                          }
                        />
                      )}

                      {/* Non-Flagged Segment (top, neutral slate) */}
                      {nonFlaggedH > 0 && (
                        <rect
                          x={barX}
                          y={nonFlaggedY}
                          width={barW}
                          height={nonFlaggedH}
                          rx={2}
                          fill={isEmphasized ? '#a3a3a3' : '#525252'}
                        />
                      )}

                      {/* Selected Day Outline */}
                      {isSelected && (
                        <rect
                          x={barX - 1.5}
                          y={Math.min(topY, baseY - 4) - 1.5}
                          width={barW + 3}
                          height={Math.max(5, baseY - topY) + 3}
                          rx={3}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={1.25}
                        />
                      )}

                      {/* Spike Diamond Marker */}
                      {day.isSpike && (
                        <polygon
                          points={`${xSlot + slotWidth / 2},${Math.max(6, topY - 11)} ${xSlot + slotWidth / 2 + 4},${Math.max(10, topY - 7)} ${xSlot + slotWidth / 2},${Math.max(14, topY - 3)} ${xSlot + slotWidth / 2 - 4},${Math.max(10, topY - 7)}`}
                          fill="#f59e0b"
                        />
                      )}

                      {/* X-Axis Tick Label */}
                      {showXTick && (
                        <text
                          x={xSlot + slotWidth / 2}
                          y={CHART_HEIGHT - 8}
                          textAnchor="middle"
                          fill={
                            isSelected || day.isSpike
                              ? '#e5e5e5'
                              : '#737373'
                          }
                          fontSize="9.5"
                          fontWeight={day.isSpike || isSelected ? 600 : 400}
                          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        >
                          {day.shortLabel}
                        </text>
                      )}
                    </g>
                  );
                }

                // Grouped Bar Mode (Flagged left, Non-Flagged right)
                const pairGap = 2;
                const singleW = Math.max(4, Math.min(9, (slotWidth * 0.72 - pairGap) / 2));
                const pairStart = xSlot + (slotWidth - (singleW * 2 + pairGap)) / 2;
                const flaggedH =
                  day.flagged > 0 ? Math.max(3, baseY - scaleY(day.flagged)) : 0;
                const nonFlaggedH =
                  day.nonFlagged > 0
                    ? Math.max(3, baseY - scaleY(day.nonFlagged))
                    : 0;
                const topY = Math.min(baseY - flaggedH, baseY - nonFlaggedH);

                return (
                  <g
                    key={day.date}
                    role="button"
                    tabIndex={0}
                    aria-label={`${day.date}: ${day.flagged} flagged, ${day.nonFlagged} non-flagged${day.isSpike ? ', suspicious spike' : ''}`}
                    className="cursor-pointer focus:outline-none"
                    onMouseEnter={() => setHoveredDate(day.date)}
                    onFocus={() => setHoveredDate(day.date)}
                    onClick={() => handleBarClick(day.date)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleBarClick(day.date);
                      }
                    }}
                  >
                    <rect
                      x={xSlot + 1}
                      y={PAD_TOP}
                      width={Math.max(4, slotWidth - 2)}
                      height={plotHeight}
                      rx={3}
                      fill={
                        isSelected
                          ? 'rgba(255,255,255,0.09)'
                          : isHovered
                            ? 'rgba(255,255,255,0.05)'
                            : 'transparent'
                      }
                    />

                    {day.total === 0 && (
                      <rect
                        x={pairStart}
                        y={baseY - 1.5}
                        width={singleW * 2 + pairGap}
                        height={1.5}
                        fill="#262626"
                      />
                    )}

                    {flaggedH > 0 && (
                      <rect
                        x={pairStart}
                        y={baseY - flaggedH}
                        width={singleW}
                        height={flaggedH}
                        rx={1.5}
                        fill={
                          day.isSpike
                            ? isEmphasized
                              ? '#f87171'
                              : '#ef4444'
                            : isEmphasized
                              ? '#ef4444'
                              : '#dc2626'
                        }
                      />
                    )}

                    {nonFlaggedH > 0 && (
                      <rect
                        x={pairStart + singleW + pairGap}
                        y={baseY - nonFlaggedH}
                        width={singleW}
                        height={nonFlaggedH}
                        rx={1.5}
                        fill={isEmphasized ? '#a3a3a3' : '#525252'}
                      />
                    )}

                    {day.isSpike && (
                      <polygon
                        points={`${pairStart + singleW / 2},${Math.max(6, topY - 11)} ${pairStart + singleW / 2 + 4},${Math.max(10, topY - 7)} ${pairStart + singleW / 2},${Math.max(14, topY - 3)} ${pairStart + singleW / 2 - 4},${Math.max(10, topY - 7)}`}
                        fill="#f59e0b"
                      />
                    )}

                    {showXTick && (
                      <text
                        x={xSlot + slotWidth / 2}
                        y={CHART_HEIGHT - 8}
                        textAnchor="middle"
                        fill={isSelected || day.isSpike ? '#e5e5e5' : '#737373'}
                        fontSize="9.5"
                        fontWeight={day.isSpike || isSelected ? 600 : 400}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {day.shortLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </div>

      {/* Spike Detection Summary Strip */}
      <div className="px-5 py-2.5 bg-black/30 flex flex-wrap items-center justify-between gap-3 text-xs">
        {trend.spikeDays.length > 0 && trend.peakDay ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-neutral-300">
              <AlertTriangle
                size={14}
                className="text-amber-400 shrink-0"
                aria-hidden="true"
              />
              <span>
                Suspicious activity spike on{' '}
                <strong className="font-mono text-white">{trend.peakDay.date}</strong>:{' '}
                <span className="font-mono tabular-nums text-red-400 font-semibold">
                  {trend.peakDay.flagged} flagged
                </span>{' '}
                vs.{' '}
                <span className="font-mono tabular-nums text-neutral-300">
                  {trend.peakDay.nonFlagged} non-flagged
                </span>{' '}
                ({trend.peakDay.flagRatePct}% flag rate ·{' '}
                <span className="font-mono tabular-nums">
                  {formatCurrency(trend.peakDay.flaggedValue)}
                </span>{' '}
                at risk · {trend.peakDay.spikeMultiple}x 30-day daily average)
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {trend.spikeDays.slice(0, 3).map((spike) => {
                const isActive = selectedDate === spike.date;
                return (
                  <button
                    key={spike.date}
                    type="button"
                    onClick={() => handleBarClick(spike.date)}
                    className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-white text-black border-white font-semibold'
                        : 'bg-neutral-900 text-neutral-200 border-neutral-800 hover:bg-neutral-800 hover:text-white'
                    }`}
                  >
                    {isActive
                      ? `Showing ${spike.date} (Clear)`
                      : `Inspect ${spike.date} (${spike.flagged})`}
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <div className="flex items-center justify-between w-full text-neutral-400">
            <span>
              No suspicious activity spikes above the 30-day threshold (≥ {trend.spikeThreshold}{' '}
              flagged/day). Baseline average: {trend.avgDailyFlagged.toFixed(2)} flagged/day.
            </span>
            <span className="font-mono text-neutral-500 whitespace-nowrap">
              {trend.activeDaysCount} active {trend.activeDaysCount === 1 ? 'day' : 'days'}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
