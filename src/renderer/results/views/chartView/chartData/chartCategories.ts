/**
 * The categories of the heatmap and the box plot: a row's X key, read
 * as `aggregateChartData` reads it, and the cut to the categories with the largest totals.
 */
import type { DateAggregationConfig } from '@shared/types';
import { categoryText, dateAt, extractRawValue, getValueAtPath, sortLabels } from '../helpers';
import type { ChartFieldKinds } from '../types';
import {
  aggregateDateByInterval,
  bucketKeysBetween,
  formatDateByInterval,
  sortDateKeys
} from './chartDates';

/** The label of a row's value at `field`, as a category axis shows it, or `null` for none. */
export function categoryOf(row: unknown, field: string): string | null {
  const value = extractRawValue(getValueAtPath(row, field));
  if (value === null || value === undefined) return null;
  return categoryText(value);
}

/** How a chart reads the X key of each row, and orders the keys it saw. */
export interface XKeys {
  /** The row's X key, or `null` when the row has no X value. */
  keyOf(row: unknown): string | null;
  /** The keys in axis order: date buckets in time order with the empty ones between, else sorted. */
  order(seen: Iterable<string>): string[];
  /** The keys are date buckets. */
  dates: boolean;
}

/**
 * The X keys of a chart: the date bucket of the row when the date aggregation groups the X
 * field, in local time as the other charts bucket, and else the X value as a category.
 */
export function xKeysOf(
  xField: string,
  dateAggregation: DateAggregationConfig | undefined,
  fieldKinds?: ChartFieldKinds
): XKeys {
  if (!dateAggregation || dateAggregation.field !== xField) {
    return {
      keyOf: (row) => categoryOf(row, xField),
      order: (seen) => sortLabels([...seen]),
      dates: false
    };
  }
  const { interval } = dateAggregation;
  let first: Date | undefined;
  let last: Date | undefined;
  return {
    keyOf: (row) => {
      if (getValueAtPath(row, xField) === null || getValueAtPath(row, xField) === undefined) {
        return null;
      }
      const date = dateAt(row, xField, fieldKinds);
      if (!date) return null;
      if (!first || date < first) first = date;
      if (!last || date > last) last = date;
      return formatDateByInterval(aggregateDateByInterval(date, interval), interval);
    },
    order: (seen) => {
      const filled = first && last ? bucketKeysBetween(first, last, interval) : null;
      return sortDateKeys([...new Set([...(filled ?? []), ...seen])]);
    },
    dates: true
  };
}

/**
 * The labels with the largest totals, at most `max` of them, in their given order. A tie keeps
 * the earlier label.
 */
export function largestLabels(
  labels: readonly string[],
  totalOf: (label: string) => number,
  max: number
): string[] {
  if (labels.length <= max) return [...labels];
  const kept = new Set(
    labels
      .map((label, index) => ({ label, index, total: totalOf(label) }))
      .sort((a, b) => b.total - a.total || a.index - b.index)
      .slice(0, max)
      .map((entry) => entry.label)
  );
  return labels.filter((label) => kept.has(label));
}
