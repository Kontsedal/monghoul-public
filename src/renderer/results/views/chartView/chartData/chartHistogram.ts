/**
 * The data of a histogram: the count of rows per bin of one numeric
 * field. The X field is the measure; there is no Y field.
 *
 * A result can hold 500,000 rows, so the values go into one typed array, every step is a loop
 * over it, and no data-sized array is spread into the arguments of a function.
 */

import { getValueAtPath, numberAt } from '../helpers';
import type { AggregatedChartData, ChartFieldKinds, ChartHistogramBin, ChartNote } from '../types';
import { selectQuantile } from './chartQuantiles';

/** A stored bin count is held to this range. */
export const BIN_LIMITS = { min: 2, max: 200 } as const;
/** A bin count the chart picks is held to this range. */
const AUTO_BINS = { min: 5, max: 50 } as const;

/**
 * The bin count the chart picks for `n` values: the Freedman–Diaconis rule, a bin width of
 * 2 × IQR / ∛n over the range, or Sturges' rule, ⌈log₂ n⌉ + 1, when the IQR is 0. Held to 5–50.
 */
export function autoBinCount(n: number, iqr: number, range: number): number {
  const count =
    iqr > 0 && range > 0
      ? Math.ceil(range / ((2 * iqr) / Math.cbrt(n)))
      : Math.ceil(Math.log2(Math.max(1, n))) + 1;
  return Math.min(AUTO_BINS.max, Math.max(AUTO_BINS.min, count));
}

/** The digits after the point that the edges of a step need. */
export const stepDecimals = (step: number): number =>
  Math.max(0, Math.min(20, -Math.floor(Math.log10(step) + 1e-9)));

interface Edges {
  lo: number;
  step: number;
  count: number;
}

/**
 * The bins of a step: from the multiple of the step at or below the minimum, as many as reach
 * the maximum. The last bin holds its upper edge. A whole-number step over whole numbers gives
 * the maximum a bin of its own, so 1 to 5 stars make five bins and not four.
 */
function edgesFor(min: number, max: number, step: number, wholeValues: boolean): Edges {
  const lo = Math.floor(min / step) * step;
  let count = Math.max(1, Math.ceil((max - lo) / step - 1e-9));
  if (lo + count * step < max) count++;
  if (wholeValues && Number.isInteger(step) && lo + count * step === max) count++;
  return { lo, step, count };
}

/**
 * The "nice" edges for about `target` bins: a step of 1, 2 or 5 × 10^k. Of the steps whose bin
 * count is within `bounds`, the one closest to the target, the wider on a tie. Whole values get
 * a whole step, so no bin falls between two of them.
 */
export function niceEdges(
  min: number,
  max: number,
  target: number,
  bounds: { min: number; max: number },
  wholeValues: boolean
): Edges {
  const raw = (max - min) / target;
  // A range past the largest double, or of no width, has no step: three tries and no more.
  const power = Number.isFinite(raw) && raw > 0 ? Math.floor(Math.log10(raw)) : 0;
  let best: Edges | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let p = power - 1; p <= power + 1; p++) {
    for (const m of [1, 2, 5]) {
      const step = m * 10 ** p;
      if (!(Number.isFinite(step) && step > 0) || (wholeValues && step < 1)) continue;
      const edges = edgesFor(min, max, step, wholeValues);
      if (!Number.isFinite(edges.lo) || !Number.isFinite(edges.count)) continue;
      const outside = edges.count < bounds.min || edges.count > bounds.max;
      // A count outside the bounds is taken only when no step lands inside them.
      const score = Math.abs(edges.count - target) + (outside ? 1000 : 0);
      if (score < bestScore || (score === bestScore && best && step > best.step)) {
        best = edges;
        bestScore = score;
      }
    }
  }
  return best ?? edgesFor(min, max, wholeValues ? Math.max(1, raw) : raw, wholeValues);
}

/**
 * Edges the chart can draw: a finite step over 0, a bin count of 1 to `MAX_DRAWN_BINS`, and
 * finite edges at both ends. A range near the largest double gives none of these.
 */
const drawable = (edges: Edges): boolean =>
  Number.isFinite(edges.step) &&
  edges.step > 0 &&
  Number.isInteger(edges.count) &&
  edges.count >= 1 &&
  edges.count <= MAX_DRAWN_BINS &&
  Number.isFinite(edges.lo) &&
  Number.isFinite(edges.lo + edges.count * edges.step);

/** The most bins the chart draws: the stored maximum with room for the search's rounding. */
const MAX_DRAWN_BINS = BIN_LIMITS.max * 3;

const rangeNote = (field: string): ChartNote => ({ code: 'range-unsupported', facts: { field } });

/**
 * An edge, the `i`-th multiple of the step from the low edge, rounded so that 0.1 × 3 reads 0.3.
 * The rounding keeps 3 more significant digits than the edge has steps, so it is relative to the
 * step and never moves an edge of 1e-22 to 0. The edges classify the values, so they stay exact.
 */
const edgeAt = (edges: Edges, i: number): number => {
  const value = edges.lo + i * edges.step;
  if (value === 0) return 0;
  const steps = Math.abs(value) / edges.step;
  const digits = Math.min(17, Math.max(1, Math.ceil(Math.log10(Math.max(1, steps))) + 3));
  return Number(value.toPrecision(digits));
};

/** Past this range of a step, a label writes its edges in scientific notation. */
const PLAIN_STEPS = { min: 1e-6, max: 1e15 } as const;

/**
 * An edge as a label shows it. A step from 1e-6 to 1e15 gives the digits of the step and group
 * separators; a smaller or a larger step gives scientific notation, "1e-22". `step` is 0 for a
 * bin of one value, and then the value's own size decides.
 */
export function edgeLabel(value: number, step: number): string {
  const scale = step > 0 ? step : Math.abs(value);
  if (scale !== 0 && (scale < PLAIN_STEPS.min || scale > PLAIN_STEPS.max)) {
    return value === 0 ? '0' : value.toExponential();
  }
  return value.toLocaleString(undefined, {
    maximumFractionDigits: step > 0 ? stepDecimals(step) : 20
  });
}

/**
 * The bins of the numbers at `field`: every bin is `[lo, hi)`, and the last also holds `hi`. A
 * field of one value makes one bin. A row whose value is not a number is left out, and a
 * `values-skipped` note counts it. `bins` sets the count, 2 to 200; the edges stay nice, so the
 * count drawn is near it.
 */
export function histogramChartData(
  rows: unknown[],
  field: string,
  bins: number | undefined,
  fieldKinds?: ChartFieldKinds
): AggregatedChartData {
  const values = new Float64Array(rows.length);
  let n = 0;
  let skipped = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let wholeValues = true;
  for (const row of rows) {
    const value = numberAt(row, field, fieldKinds);
    if (value === undefined || !Number.isFinite(value)) {
      const raw = getValueAtPath(row, field);
      if (raw !== null && raw !== undefined) skipped++;
      continue;
    }
    values[n++] = value;
    if (value < min) min = value;
    if (value > max) max = value;
    if (wholeValues && !Number.isInteger(value)) wholeValues = false;
  }
  const notes: ChartNote[] =
    skipped > 0 ? [{ code: 'values-skipped', facts: { field, skipped } }] : [];
  const withNotes = notes.length > 0 ? { notes } : {};
  if (n === 0) return { labels: [], series: [], bins: [], ...withNotes };

  // A range wider than the largest double cannot be divided into bins.
  const tooWide = { labels: [], series: [], bins: [], notes: [...notes, rangeNote(field)] };
  if (!Number.isFinite(max - min)) return tooWide;

  if (min === max) {
    const label = edgeLabel(min, 0);
    return {
      labels: [label],
      series: [{ name: field, values: [n], measureIndex: 0 }],
      bins: [{ lo: min, hi: max, count: n }],
      ...withNotes
    };
  }

  const asked = bins !== undefined && Number.isFinite(bins);
  let target: number;
  if (asked) {
    target = Math.min(BIN_LIMITS.max, Math.max(BIN_LIMITS.min, Math.round(bins)));
  } else {
    const q1 = selectQuantile(values, n, 0.25);
    const q3 = selectQuantile(values, n, 0.75);
    target = autoBinCount(n, q3 - q1, max - min);
  }
  const edges = niceEdges(min, max, target, asked ? BIN_LIMITS : AUTO_BINS, wholeValues);
  if (!drawable(edges)) return tooWide;
  const edgeValues = new Float64Array(edges.count + 1);
  for (let i = 0; i <= edges.count; i++) edgeValues[i] = edgeAt(edges, i);

  const counts = new Float64Array(edges.count);
  const last = edges.count - 1;
  for (let i = 0; i < n; i++) {
    const value = values[i] as number;
    let bin = Math.floor((value - edges.lo) / edges.step);
    if (bin > last) bin = last;
    else if (bin < 0) bin = 0;
    // The division can land one bin off for a value on an edge, such as 0.3 with a step of 0.1.
    if (bin < last && value >= (edgeValues[bin + 1] as number)) bin++;
    else if (bin > 0 && value < (edgeValues[bin] as number)) bin--;
    counts[bin] = (counts[bin] as number) + 1;
  }

  const binList: ChartHistogramBin[] = [];
  const labels: string[] = [];
  for (let i = 0; i < edges.count; i++) {
    const lo = edgeValues[i] as number;
    const hi = edgeValues[i + 1] as number;
    binList.push({ lo, hi, count: counts[i] as number });
    labels.push(`${edgeLabel(lo, edges.step)} – ${edgeLabel(hi, edges.step)}`);
  }
  return {
    labels,
    series: [{ name: field, values: binList.map((b) => b.count), measureIndex: 0 }],
    bins: binList,
    ...withNotes
  };
}
