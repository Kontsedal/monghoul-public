import { CHART_WINDOWS } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import {
  chartRange,
  nearestPoint,
  seriesPath,
  windowPoints
} from '@renderer/features/clusterMonitor/metrics/monitorCharts.helpers';
import type {
  MonitorChartPoint,
  MonitorChartSpec,
  MonitorChartsSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { memo, useCallback, useId, useMemo, useState } from 'react';

/**
 * The overview charts: two to four of an engine's numbers over the last 1, 5 or 15 minutes, above
 * the cards.
 *
 * Lines in one plot need telling apart, so categorical colour is allowed here
 * (`guides/ui-guide.md`, principle 2), from the theme's solved `--color-chart-N`, never the alarm
 * tokens; the one alarm colour is the limit line. x is time over the window ending at the last
 * sample: a short history starts part way across, and a pause or failed poll breaks the line
 * (`monitorCharts.helpers.ts`).
 *
 * Each chart is one tab stop, a slider over time: Left and Right move the readout, Home and End
 * jump, Escape hides it, and `aria-valuetext` reads the time and values. The chart's name includes
 * its latest values.
 */

const W = 600;
/* 96 px: four charts in a row read as a band above the cards, not a second page. */
const H = 96;

/* The theme's categorical palette, and a neutral line for a theme that defines too few colours:
   a missing variable would draw an invisible line. */
const seriesColour = (index: number) =>
  `var(--color-chart-${index + 1}, var(--color-foreground-secondary))`;

function formatClock(t: number): string {
  return new Date(t).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

/**
 * The value of the LAST sample, or `null` when it has none. It does not look back to an earlier
 * sample: after a statistics reset the legend would show an old rate as the latest. A dash is the
 * true answer until the next valid rate.
 */
function latestValue(points: readonly MonitorChartPoint[], key: string): number | null {
  const value = points[points.length - 1]?.values[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const Chart = memo(function Chart({
  spec,
  points,
  windowMs,
  windowLabel
}: {
  spec: MonitorChartSpec;
  points: readonly MonitorChartPoint[];
  windowMs: number;
  windowLabel: string;
}) {
  /*
   * The readout holds a sample's TIME, not its index: with a full window every poll shifts the
   * indexes, so an index would slide to another sample under a still pointer, and a window
   * change would lose it. A time that leaves the window clears it.
   */
  const [activeT, setActiveT] = useState<number | null>(null);
  const activeIndex = activeT === null ? -1 : points.findIndex((p) => p.t === activeT);
  const active = activeIndex >= 0 ? activeIndex : null;
  const setActive = (index: number | null) =>
    setActiveT(index === null ? null : (points[index]?.t ?? null));
  const latestId = useId();
  const range = useMemo(() => chartRange(spec, points), [spec, points]);
  const limit = points[points.length - 1]?.limits?.[spec.key] ?? null;
  const unit = points[points.length - 1]?.units?.[spec.key] ?? spec.unit;
  const span = range.high - range.low || 1;
  const yOf = (value: number) => H - ((value - range.low) / span) * H;
  const enough = points.length >= 2;

  const latest = spec.series.map((series) => ({
    ...series,
    value: latestValue(points, series.key)
  }));
  /*
   * The name stays the same from poll to poll and the latest values go in the description: a
   * focused control whose name or value changed on every poll would be spoken again each time.
   */
  const name = `${spec.title}, ${unit}, last ${windowLabel}`;
  const latestText = `Latest: ${latest
    .map((s) => `${s.label} ${s.value === null ? 'no value' : spec.format(s.value)}`)
    .join(', ')}`;

  const point = active !== null ? points[active] : undefined;
  const xOf = (t: number) => {
    const end = points[points.length - 1]?.t ?? t;
    return ((t - (end - windowMs)) / windowMs) * 100;
  };

  const onMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      if (box.width <= 0) return;
      const index = nearestPoint(points, windowMs, (event.clientX - box.left) / box.width);
      setActiveT(index >= 0 ? (points[index]?.t ?? null) : null);
    },
    [points, windowMs]
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!enough) return;
    const last = points.length - 1;
    const from = active ?? last;
    const next =
      event.key === 'ArrowLeft'
        ? Math.max(0, from - 1)
        : event.key === 'ArrowRight'
          ? Math.min(last, from + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (event.key === 'Escape' && active !== null) {
      event.stopPropagation();
      setActive(null);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    setActive(next);
  };

  const readout = point
    ? `${formatClock(point.t)}: ${spec.series
        .map((s) => {
          const value = point.values[s.key];
          return `${s.label} ${typeof value === 'number' ? spec.format(value) : 'no value'}`;
        })
        .join(', ')}`
    : '';

  return (
    <section
      className="rounded-lg border p-3 min-w-0 flex flex-col gap-2"
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        borderColor: 'var(--color-border)'
      }}
      data-testid={`monitor-chart-${spec.key}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--color-foreground)' }}>
          {spec.title}
        </h3>
        <span className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {unit}
        </span>
      </div>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        {/* The y axis: the high, the middle and the low, as text beside the plot. */}
        <div
          className="flex flex-col justify-between text-right text-10 font-mono tabular-nums"
          style={{ height: H, color: 'var(--color-foreground-tertiary)' }}
          aria-hidden="true"
        >
          <span>{spec.format(range.high)}</span>
          <span>{spec.format((range.high + range.low) / 2)}</span>
          <span>{spec.format(range.low)}</span>
        </div>

        {/*
          A slider over time: one tab stop, the arrow keys move the readout from sample to
          sample, and `aria-valuetext` reads that sample's time and values. Its name carries the
          latest values, so a reader who never moves it still hears the number.
        */}
        <div
          /* One focus ring: the app's own focus outline. */
          className="relative min-w-0 rounded"
          style={{ height: H }}
          role="slider"
          aria-label={name}
          aria-describedby={latestId}
          /* The position in the window as a percent, which stays put while no sample is chosen:
             a count of points grew with every poll. */
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={point ? Math.round(xOf(point.t)) : 100}
          aria-valuetext={readout || 'The last sample'}
          tabIndex={0}
          onMouseMove={onMove}
          onMouseLeave={() => setActive(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
        >
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full overflow-visible"
            aria-hidden="true"
          >
            {[0, H / 2, H].map((y) => (
              <line
                key={y}
                x1={0}
                x2={W}
                y1={y}
                y2={y}
                stroke="var(--color-border)"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {limit && limit.value >= range.low && limit.value <= range.high && (
              <line
                x1={0}
                x2={W}
                y1={yOf(limit.value)}
                y2={yOf(limit.value)}
                stroke="var(--color-warning)"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {spec.series.map((series, index) => (
              <path
                key={series.key}
                d={seriesPath(points, series.key, windowMs, range, W, H)}
                fill="none"
                stroke={seriesColour(index)}
                strokeWidth={1.5}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>

          {limit && limit.value >= range.low && limit.value <= range.high && (
            <span
              className="absolute right-0 text-10 font-mono -translate-y-full pointer-events-none"
              style={{ top: `${(yOf(limit.value) / H) * 100}%`, color: 'var(--color-warning)' }}
              aria-hidden="true"
            >
              {limit.label}
            </span>
          )}

          {!enough && (
            <span
              className="absolute inset-0 flex items-center justify-center text-xs"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              Collecting samples…
            </span>
          )}

          {point && (
            <>
              <span
                className="absolute top-0 bottom-0 w-px pointer-events-none"
                style={{ left: `${xOf(point.t)}%`, backgroundColor: 'var(--color-border-hover)' }}
                aria-hidden="true"
              />
              <div
                className="absolute top-1 z-10 px-2 py-1 rounded border text-10 font-mono leading-tight whitespace-nowrap pointer-events-none"
                style={{
                  backgroundColor: 'var(--color-background)',
                  borderColor: 'var(--color-border)',
                  color: 'var(--color-foreground)',
                  ...(xOf(point.t) > 60
                    ? { right: `${100 - xOf(point.t) + 1}%` }
                    : { left: `${xOf(point.t) + 1}%` })
                }}
                aria-hidden="true"
              >
                <div style={{ color: 'var(--color-foreground-tertiary)' }}>
                  {formatClock(point.t)}
                </div>
                {spec.series.map((series, index) => {
                  const value = point.values[series.key];
                  return (
                    <div key={series.key} className="flex items-center gap-1.5">
                      <span
                        className="inline-block w-2 h-0.5"
                        style={{ backgroundColor: seriesColour(index) }}
                      />
                      {series.label} {typeof value === 'number' ? spec.format(value) : '—'}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <span />
        <div
          className="flex justify-between text-10 font-mono pt-1"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          aria-hidden="true"
        >
          <span>−{windowLabel}</span>
          <span>last sample</span>
        </div>
      </div>

      <span id={latestId} className="sr-only">
        {latestText}
      </span>
      {/* The legend: each line's colour, name and latest value. */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {latest.map((series, index) => (
          <span key={series.key} className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="inline-block w-2.5 h-0.5 rounded-full"
              style={{ backgroundColor: seriesColour(index) }}
              aria-hidden="true"
            />
            <span style={{ color: 'var(--color-foreground-secondary)' }}>{series.label}</span>
            <span className="font-mono tabular-nums" style={{ color: 'var(--color-foreground)' }}>
              {series.value === null ? '—' : spec.format(series.value)}
            </span>
          </span>
        ))}
      </div>
    </section>
  );
});

export const MonitorCharts = memo(function MonitorCharts({
  charts,
  history,
  windowMs,
  onWindowChange
}: {
  charts: MonitorChartsSpec<object> | undefined;
  history: readonly MonitorChartPoint[];
  windowMs: number;
  onWindowChange: (ms: number) => void;
}) {
  const points = useMemo(() => windowPoints(history, windowMs), [history, windowMs]);
  /*
   * A chart none of whose lines has a value in the history is left out, as the cards leave out a
   * section the server does not report: a standalone with no WiredTiger has no cache chart. It
   * takes two samples to know, because a rate has no value on the first one; until then every
   * chart shows, with "Collecting samples".
   */
  const shown = (charts?.specs ?? []).filter(
    (spec) =>
      history.length < 2 ||
      history.some((point) =>
        spec.series.some((series) => typeof point.values[series.key] === 'number')
      )
  );
  if (shown.length === 0) return null;
  const windowLabel = CHART_WINDOWS.find((w) => w.value === windowMs)?.label ?? '5m';
  return (
    <section className="mb-4" aria-label="Trends">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2
          className="text-10 font-mono uppercase"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Trends
        </h2>
        <SegmentedGroup
          options={CHART_WINDOWS.map((w) => ({
            key: w.value,
            label: w.label,
            testId: `monitor-chart-window-${w.label}`
          }))}
          value={windowMs}
          onChange={onWindowChange}
          ariaLabel="Trend window"
        />
      </div>
      <div className="grid grid-cols-1 @min-[700px]:grid-cols-2 @min-[1200px]:grid-cols-4 gap-4">
        {shown.map((spec) => (
          <Chart
            key={spec.key}
            spec={spec}
            points={points}
            windowMs={windowMs}
            windowLabel={windowLabel}
          />
        ))}
      </div>
    </section>
  );
});
