import type { CustomerRiskTrend } from '../engine/customerRiskTrend';

interface CustomerRiskSparklineProps {
  trend: CustomerRiskTrend;
  manualReviewThreshold: number;
  denyThreshold: number;
}

const WIDTH = 56;
const HEIGHT = 18;
const PAD_X = 3;
const PAD_Y = 2.5;

export function CustomerRiskSparkline({
  trend,
  manualReviewThreshold,
  denyThreshold,
}: CustomerRiskSparklineProps) {
  const { points, currentScore, summaryText, direction } = trend;
  const plotW = WIDTH - PAD_X * 2;
  const plotH = HEIGHT - PAD_Y * 2;

  const toY = (score: number) => {
    const clamped = Math.max(0, Math.min(100, score));
    return PAD_Y + (1 - clamped / 100) * plotH;
  };

  const coords =
    points.length === 1
      ? [
          {
            x: PAD_X,
            y: toY(points[0].score),
            isCurrent: false,
            score: points[0].score,
          },
          {
            x: WIDTH - PAD_X,
            y: toY(points[0].score),
            isCurrent: true,
            score: points[0].score,
          },
        ]
      : points.map((pt, idx) => ({
          x: PAD_X + (idx / Math.max(1, points.length - 1)) * plotW,
          y: toY(pt.score),
          isCurrent: pt.isCurrent,
          score: pt.score,
        }));

  const polylinePoints = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    coords.length >= 2
      ? `M ${coords[0].x.toFixed(1)} ${(HEIGHT - PAD_Y).toFixed(1)} ` +
        coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ') +
        ` L ${coords[coords.length - 1].x.toFixed(1)} ${(HEIGHT - PAD_Y).toFixed(1)} Z`
      : '';

  const strokeColor =
    currentScore >= denyThreshold
      ? '#ef4444' // Red 500
      : currentScore >= manualReviewThreshold
        ? '#f59e0b' // Amber 500
        : '#10b981'; // Emerald 500

  const denyLineY = toY(denyThreshold);
  const lastCoord = coords[coords.length - 1];

  return (
    <span
      className="inline-flex items-center shrink-0"
      title={summaryText}
      aria-label={summaryText}
      data-trend-direction={direction}
      data-trend-points={points.length}
    >
      <svg
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="overflow-visible block"
        role="img"
        aria-label={summaryText}
      >
        {/* Subtle policy deny-threshold reference line */}
        <line
          x1={PAD_X}
          y1={denyLineY.toFixed(1)}
          x2={WIDTH - PAD_X}
          y2={denyLineY.toFixed(1)}
          stroke="#3f3f46"
          strokeWidth="0.75"
          strokeDasharray="2 2"
        />

        {/* Soft area wash under sparkline */}
        {areaPath && (
          <path d={areaPath} fill={strokeColor} fillOpacity="0.14" />
        )}

        {/* Historical risk trend line */}
        <polyline
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polylinePoints}
        />

        {/* Subtle historical point markers (skip duplicated synthetic start for single-return baseline) */}
        {points.length > 1 &&
          coords.slice(0, -1).map((c, idx) => (
            <circle
              key={`pt-${idx}`}
              cx={c.x.toFixed(1)}
              cy={c.y.toFixed(1)}
              r="1.15"
              fill="#000000"
              stroke={strokeColor}
              strokeWidth="1"
            />
          ))}

        {/* Current return terminal dot */}
        {lastCoord && (
          <circle
            cx={lastCoord.x.toFixed(1)}
            cy={lastCoord.y.toFixed(1)}
            r="2.1"
            fill={strokeColor}
            stroke="#000000"
            strokeWidth="0.9"
          />
        )}
      </svg>
    </span>
  );
}
