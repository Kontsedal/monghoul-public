import { formatUptime } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import { timeAgo } from '@renderer/utils/formatters';
import { useCallback, useMemo, useRef, useState } from 'react';

interface SparklineProps {
  data: number[];
  timestamps?: number[];
  width?: number;
  height?: number;
  /**
   * Alarm only; the default is the neutral tier. The alarm colours carry real severity on the same
   * screen, so using them to tell series apart would draw red lines on a healthy cluster
   * (`guides/ui-guide.md` principle 2); the row's label separates series. No caller passes it yet:
   * thresholds live on `ThresholdBar`.
   */
  color?: string;
}

function formatTooltipValue(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  if (Number.isInteger(n)) return n.toLocaleString();
  return n.toFixed(1);
}

/**
 * The x of each point, from 0 to 1, by its TIME when the timestamps match the data, so a pause
 * or a change of interval does not squeeze elapsed time and a 10-minute gap does not draw as one
 * 5-second step. Without usable timestamps, by index.
 */
export function sparkPositions(data: readonly number[], timestamps?: readonly number[]): number[] {
  const n = data.length;
  if (n < 2) return n === 1 ? [0] : [];
  if (timestamps && timestamps.length === n) {
    const t0 = timestamps[0]!;
    const span = timestamps[n - 1]! - t0;
    if (span > 0) return timestamps.map((t) => (t - t0) / span);
  }
  return data.map((_, i) => i / (n - 1));
}

/**
 * The indexes where the line breaks: a step more than 2.5 times the longer of the steps beside
 * it (a pause, a failed poll, a tab in the background). The line starts again there rather than
 * drawing a slope through time it has no sample for.
 *
 * The steps beside it, not one median of all: a change of interval from 1 s to 60 s is a run of
 * 60 s steps, each with a 60 s neighbour, so it is not a gap; a pause is one long step between
 * short ones. One case stays open: the first step after a change to a longer interval has no
 * long neighbour yet, so it breaks until the next sample joins it.
 */
export function sparkBreaks(timestamps?: readonly number[]): Set<number> {
  const breaks = new Set<number>();
  if (!timestamps || timestamps.length < 3) return breaks;
  const steps = timestamps.slice(1).map((t, i) => t - timestamps[i]!);
  steps.forEach((step, i) => {
    const expected = Math.max(steps[i - 1] ?? 0, steps[i + 1] ?? 0);
    if (expected > 0 && step > expected * 2.5) breaks.add(i + 1);
  });
  return breaks;
}

/**
 * What a screen reader hears: the latest value, and the low and the high over the time
 * the line covers. The hover readout is pointer-only, and thirty trends on one screen cannot each
 * take a tab stop, so the label carries the shape in words.
 */
export function sparkLabel(data: readonly number[], timestamps?: readonly number[]): string {
  const latest = formatTooltipValue(data[data.length - 1]!);
  const low = formatTooltipValue(Math.min(...data));
  const high = formatTooltipValue(Math.max(...data));
  const span =
    timestamps && timestamps.length === data.length
      ? Math.round((timestamps[timestamps.length - 1]! - timestamps[0]!) / 1000)
      : 0;
  // "over 2m 30s of samples", not "over the last": a paused tab keeps old samples.
  const over = span > 0 ? ` over ${formatUptime(span)} of samples` : '';
  return `Trend${over}: latest ${latest}, low ${low}, high ${high}`;
}

export const Sparkline = ({
  data,
  timestamps,
  width = 80,
  height = 24,
  color = 'var(--color-foreground-tertiary)'
}: SparklineProps) => {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  /*
   * A line and no area under it.
   *
   * The scale runs from the series minimum to its maximum, so the shape fills the box at any
   * baseline: a series at 4000-4010 draws the same curve as one at 0-4010. A line is read for its
   * shape, and that scale is right for it. An area is read as a quantity, and a fill closed down
   * to the box's floor would stand for the minimum and not for zero, so the wedge would show an
   * amount that does not exist. Scaling from zero instead would flatten every series with a high
   * baseline into a straight line at the top, so there is no fill and the scale stays.
   */
  const { linePath, points } = useMemo(() => {
    if (data.length < 2) return { linePath: '', points: [] as { x: number; y: number }[] };

    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;
    const padding = 1;

    const xs = sparkPositions(data, timestamps);
    const breaks = sparkBreaks(timestamps);
    const pts = data.map((value, i) => ({
      x: padding + xs[i]! * (width - padding * 2),
      y: padding + (1 - (value - min) / range) * (height - padding * 2)
    }));

    const line = pts
      .map((p, i) => (i === 0 || breaks.has(i) ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`))
      .join(' ');

    return { linePath: line, points: pts };
  }, [data, timestamps, width, height]);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      if (!svgRef.current || points.length === 0) return;
      const rect = svgRef.current.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      let nearest = 0;
      let minDist = Infinity;
      for (let i = 0; i < points.length; i++) {
        const dist = Math.abs(points[i]!.x - mouseX);
        if (dist < minDist) {
          minDist = dist;
          nearest = i;
        }
      }
      setHoveredIndex(nearest);
    },
    [points]
  );

  const handleMouseLeave = useCallback(() => {
    setHoveredIndex(null);
  }, []);

  if (!linePath || data.length < 2) {
    return <div style={{ width, height }} />;
  }

  const hoveredPoint = hoveredIndex !== null ? points[hoveredIndex] : null;
  const hoveredValue = hoveredIndex !== null ? data[hoveredIndex] : null;
  const hoveredTimestamp =
    hoveredIndex !== null && timestamps && timestamps.length > hoveredIndex
      ? timestamps[hoveredIndex]
      : null;

  // Clamp tooltip X so it doesn't overflow the sparkline edges
  const tooltipLeft = hoveredPoint ? Math.max(20, Math.min(width - 20, hoveredPoint.x)) : 0;

  return (
    <div className="relative shrink-0" style={{ width, height }}>
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: the mouse handlers drive a hover readout over the chart. The svg's aria-label gives the latest value, the low and the high in words, so a keyboard user gets the shape without a tab stop per trend. */}
      <svg
        ref={svgRef}
        width={width}
        height={height}
        role="img"
        aria-label={sparkLabel(data, timestamps)}
        className="cursor-crosshair"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        <path
          d={linePath}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {hoveredPoint && (
          <>
            <line
              x1={hoveredPoint.x}
              y1={0}
              x2={hoveredPoint.x}
              y2={height}
              stroke={color}
              strokeWidth={0.5}
              opacity={0.4}
            />
            <circle cx={hoveredPoint.x} cy={hoveredPoint.y} r={2.5} fill={color} />
          </>
        )}
      </svg>
      {hoveredIndex !== null && hoveredValue !== null && (
        <div
          className="absolute z-50 px-1.5 py-1 rounded shadow-md text-10 font-mono leading-tight whitespace-nowrap pointer-events-none"
          style={{
            backgroundColor: 'var(--color-background)',
            border: '1px solid var(--color-border)',
            color: 'var(--color-foreground)',
            bottom: '100%',
            left: tooltipLeft,
            transform: 'translateX(-50%)',
            marginBottom: 4
          }}
        >
          <div style={{ color }}>{formatTooltipValue(hoveredValue!)}</div>
          {hoveredTimestamp && (
            <div style={{ color: 'var(--color-foreground-tertiary)' }}>
              {timeAgo(hoveredTimestamp, 'fine')}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
