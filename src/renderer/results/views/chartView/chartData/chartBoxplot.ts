/**
 * The data of a box plot: the spread of one value field per X category,
 * or of every row in one box when there is no X field.
 *
 * Each box holds the minimum, the quartiles and the maximum, by the type 7 interpolation of
 * `chartQuantiles.ts`. The whiskers end at the last value within 1.5 × IQR of the box, and a
 * value past them is an outlier, drawn as a point.
 */
import type { ChartConfig } from '@shared/types';
import { numberAt } from '../helpers';
import type { AggregatedChartData, ChartBox, ChartFieldKinds, ChartNote } from '../types';
import { largestLabels, xKeysOf } from './chartCategories';
import { sortedQuantile } from './chartQuantiles';

/** A box plot keeps at most this many boxes. */
export const MAX_BOXES = 50;
/** A box keeps at most this many outliers, the most extreme ones. */
export const MAX_OUTLIERS = 200;
/** A category with fewer values draws them as points and no box. */
export const MIN_BOX_VALUES = 5;

/** One box of sorted values. `outliersTotal` counts the outliers before the cut. */
export function boxOf(name: string, sorted: Float64Array): ChartBox & { outliersTotal: number } {
  const count = sorted.length;
  if (count < MIN_BOX_VALUES) {
    return { name, count, outliers: [], values: Array.from(sorted), outliersTotal: 0 };
  }
  const q1 = sortedQuantile(sorted, 0.25);
  const median = sortedQuantile(sorted, 0.5);
  const q3 = sortedQuantile(sorted, 0.75);
  const reach = 1.5 * (q3 - q1);
  const lowFence = q1 - reach;
  const highFence = q3 + reach;
  // The first value inside each fence: the values below `low` and above `high` are outliers.
  let low = 0;
  while ((sorted[low] as number) < lowFence) low++;
  let high = count - 1;
  while ((sorted[high] as number) > highFence) high--;

  // The most extreme outliers first, by their distance from the median, from both ends.
  const outliers: number[] = [];
  let i = 0;
  let j = count - 1;
  while (outliers.length < MAX_OUTLIERS && (i < low || j > high)) {
    const below = i < low ? median - (sorted[i] as number) : -1;
    const above = j > high ? (sorted[j] as number) - median : -1;
    if (below >= above) outliers.push(sorted[i++] as number);
    else outliers.push(sorted[j--] as number);
  }
  return {
    name,
    count,
    stats: {
      min: sorted[0] as number,
      q1,
      median,
      q3,
      max: sorted[count - 1] as number,
      lowWhisker: sorted[low] as number,
      highWhisker: sorted[high] as number
    },
    outliers: outliers.sort((a, b) => a - b),
    outliersTotal: low + (count - 1 - high)
  };
}

/**
 * The boxes of a configuration, one per X category in axis order, at most 50: those with the
 * most values, or the latest buckets of a date X, with a `categories-cut` note. With no X field
 * there is one box, named after the value field. Notes also name the categories too small for a
 * box (`few-values`) and a cut of the outliers (`outliers-cut`).
 */
export function boxplotChartData(
  rows: unknown[],
  config: Pick<ChartConfig, 'xAxisField' | 'dateAggregation'>,
  yFields: string[],
  fieldKinds?: ChartFieldKinds
): AggregatedChartData {
  const valueField = yFields[0];
  if (!valueField) return { labels: [], series: [] };
  const xKeys = config.xAxisField
    ? xKeysOf(config.xAxisField, config.dateAggregation, fieldKinds)
    : null;
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const value = numberAt(row, valueField, fieldKinds);
    if (value === undefined || !Number.isFinite(value)) continue;
    const key = xKeys ? xKeys.keyOf(row) : valueField;
    if (key === null) continue;
    let values = groups.get(key);
    if (!values) {
      values = [];
      groups.set(key, values);
    }
    values.push(value);
  }

  const notes: ChartNote[] = [];
  const all = xKeys ? xKeys.order(groups.keys()).filter((k) => groups.has(k)) : [...groups.keys()];
  const names = xKeys?.dates
    ? all.slice(-MAX_BOXES)
    : largestLabels(all, (k) => groups.get(k)?.length ?? 0, MAX_BOXES);
  if (names.length < all.length) {
    notes.push({
      code: 'categories-cut',
      facts: { axis: 'x', shown: names.length, total: all.length }
    });
  }

  const boxes: ChartBox[] = [];
  const few: string[] = [];
  let outliersShown = 0;
  let outliersTotal = 0;
  for (const name of names) {
    const sorted = Float64Array.from(groups.get(name) ?? []).sort();
    const { outliersTotal: total, ...box } = boxOf(name, sorted);
    if (!box.stats) few.push(name);
    outliersShown += box.outliers.length;
    outliersTotal += total;
    boxes.push(box);
  }
  if (few.length > 0) {
    notes.push({ code: 'few-values', facts: { categories: few, min: MIN_BOX_VALUES } });
  }
  if (outliersShown < outliersTotal) {
    notes.push({ code: 'outliers-cut', facts: { shown: outliersShown, total: outliersTotal } });
  }
  return { labels: names, series: [], boxes, ...(notes.length > 0 && { notes }) };
}
