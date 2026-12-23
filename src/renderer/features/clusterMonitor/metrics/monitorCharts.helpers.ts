/**
 * The overview charts' maths: which points a window holds, the y axis, and the
 * line of each series with its breaks. Pure, so the view only draws.
 */

import type { MonitorChartPoint, MonitorChartSpec } from '../monitorModel';

/** A round number at or above `value`: 1, 2, 2.5 or 5 times a power of ten. */
export function niceCeil(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= value) return step * power;
  }
  return 10 * power;
}

/**
 * A round number of BYTES at or above `value`: 1, 2, 4 or 8 times a power of 1024 (a KB, an MB, a
 * GB). `formatBytes` divides by 1024, so a decimal top read `4.8 MB/s` and `977 KB/s` on the axis;
 * this one reads `4 MB` and `2 MB`.
 */
export function niceCeilBytes(value: number): number {
  if (!(value > 0)) return 1024;
  const unit = 1024 ** Math.max(0, Math.floor(Math.log(value) / Math.log(1024)));
  for (const step of [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024]) {
    if (step * unit >= value) return step * unit;
  }
  return 1024 * unit;
}

/** The points inside the window that ends at the last point, oldest first. */
export function windowPoints(
  points: readonly MonitorChartPoint[],
  windowMs: number
): MonitorChartPoint[] {
  if (points.length === 0) return [];
  const end = points[points.length - 1]!.t;
  return points.filter((p) => p.t >= end - windowMs);
}

/** The y axis of one chart over the window: its low and its high. */
export function chartRange(
  spec: MonitorChartSpec,
  points: readonly MonitorChartPoint[]
): { low: number; high: number } {
  if (spec.range === 'percent') return { low: 0, high: 100 };
  const values: number[] = [];
  for (const point of points) {
    for (const series of spec.series) {
      const value = point.values[series.key];
      if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
    }
  }
  const limit = points[points.length - 1]?.limits?.[spec.key]?.value;
  if (spec.range === 'fit') {
    /*
     * A `fit` axis keeps a span of at least `minSpan` and stops at `ceiling`, and takes in the
     * limit line. A hit ratio that moved from 99.8% to 99.1% drew as a fall over the whole height;
     * on a span of at least one point, with the 99% line on it, it reads as the small move it is.
     */
    const all = limit !== undefined ? [...values, limit] : values;
    if (all.length === 0) return { low: 0, high: 1 };
    const minSpan = spec.minSpan ?? 0;
    let low = Math.min(...all);
    let high = Math.max(...all);
    const pad = high > low ? (high - low) * 0.1 : Math.max(Math.abs(high) * 0.01, 0.1);
    low -= pad;
    high += pad;
    if (high - low < minSpan) {
      const middle = (high + low) / 2;
      low = middle - minSpan / 2;
      high = middle + minSpan / 2;
    }
    if (spec.ceiling !== undefined && high > spec.ceiling) {
      low -= high - spec.ceiling;
      high = spec.ceiling;
    }
    return { low, high };
  }
  // `zero`: from 0, to a round number above the highest value and the limit line.
  const top = Math.max(0, ...values, limit ?? 0);
  return { low: 0, high: spec.bytes ? niceCeilBytes(top) : niceCeil(top) };
}

/**
 * The steps where the line breaks, by the index of the point after the step. A step is a gap
 * when it is more than 2.5 times the longest of: the poll interval of the points on either side,
 * and the steps beside it. The steps beside it are the real cadence, which is the interval PLUS
 * the time the sample took: at 1 s with a 1.6 s sample every step was 2.6 s, every step read as
 * a gap, and the charts drew nothing. The interval keeps a change of interval
 * from reading as a gap.
 */
function gapsOf(points: readonly MonitorChartPoint[]): Set<number> {
  const steps = points.slice(1).map((p, i) => p.t - points[i]!.t);
  const gaps = new Set<number>();
  steps.forEach((step, i) => {
    const expected = Math.max(
      points[i]!.interval ?? 0,
      points[i + 1]!.interval ?? 0,
      steps[i - 1] ?? 0,
      steps[i + 1] ?? 0
    );
    if (expected > 0 && step > expected * 2.5) gaps.add(i + 1);
  });
  return gaps;
}

/**
 * The SVG path of one series, in a box `width` by `height`, with x by time over the window. A
 * `null` value or a gap starts a new run with `M`, so the line never crosses time it has no
 * sample for. A run of one point is drawn as a dot (a zero-length segment with a round cap): a
 * lone `M` draws nothing, so a point between two gaps would vanish.
 */
export function seriesPath(
  points: readonly MonitorChartPoint[],
  key: string,
  windowMs: number,
  range: { low: number; high: number },
  width: number,
  height: number
): string {
  if (points.length === 0) return '';
  const end = points[points.length - 1]!.t;
  const start = end - windowMs;
  const span = range.high - range.low || 1;
  const gaps = gapsOf(points);
  const runs: Array<Array<{ x: number; y: number }>> = [];
  let run: Array<{ x: number; y: number }> | null = null;
  points.forEach((point, i) => {
    const value = point.values[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      run = null;
      return;
    }
    const x = ((point.t - start) / windowMs) * width;
    const clamped = Math.min(range.high, Math.max(range.low, value));
    const y = height - ((clamped - range.low) / span) * height;
    if (run === null || gaps.has(i)) {
      run = [];
      runs.push(run);
    }
    run.push({ x, y });
  });
  return runs
    .map((r) => {
      const [first, ...rest] = r;
      const head = `M${first!.x.toFixed(1)} ${first!.y.toFixed(1)}`;
      if (rest.length === 0) return `${head} l0.01 0`;
      return `${head} ${rest.map((p) => `L${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')}`;
    })
    .join(' ');
}

/** The index of the point nearest to the fraction `at` (0 to 1) of the window. */
export function nearestPoint(
  points: readonly MonitorChartPoint[],
  windowMs: number,
  at: number
): number {
  if (points.length === 0) return -1;
  const end = points[points.length - 1]!.t;
  const target = end - windowMs + at * windowMs;
  let best = 0;
  for (let i = 1; i < points.length; i++) {
    if (Math.abs(points[i]!.t - target) < Math.abs(points[best]!.t - target)) best = i;
  }
  return best;
}
