/**
 * The data of a heatmap. Two shapes:
 *
 * - X by `yCategoryField`: the X categories, or the date buckets of a date X, against the
 *   categories of a second field.
 * - `heatmapMode: 'weekday-hour'` on a date X: the hour of the day, 0 to 23, against the weekday,
 *   Monday to Sunday, in local time as the date buckets are.
 *
 * A cell holds the aggregation of the one value field over its rows. A count counts the rows,
 * which is how a "row count" chart names the X field as its value.
 */
import type { ChartAggregation, ChartConfig } from '@shared/types';
import { dateAt, mergedNote, numberAt } from '../helpers';
import type { AggregatedChartData, ChartFieldKinds, ChartNote } from '../types';
import { categoryOf, largestLabels, xKeysOf } from './chartCategories';

/** A heatmap keeps at most this many categories on each axis. */
export const MAX_HEATMAP_CATEGORIES = 50;

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

/** What a cell collects from its rows, so no cell holds a list of values. */
interface CellAcc {
  rows: number;
  numbers: number;
  sum: number;
  min: number;
  max: number;
  first: number | null;
}

const newAcc = (): CellAcc => ({
  rows: 0,
  numbers: 0,
  sum: 0,
  min: Number.POSITIVE_INFINITY,
  max: Number.NEGATIVE_INFINITY,
  first: null
});

function collect(acc: CellAcc, value: number | undefined): void {
  acc.rows++;
  if (value === undefined) return;
  acc.numbers++;
  acc.sum += value;
  if (value < acc.min) acc.min = value;
  if (value > acc.max) acc.max = value;
  if (acc.first === null) acc.first = value;
}

/** A cell's value: a count counts its rows; an average, a minimum or a maximum of none is `null`. */
function cellValue(acc: CellAcc | undefined, aggregation: ChartAggregation): number | null {
  if (aggregation === 'count') return acc?.rows ?? 0;
  if (aggregation === 'sum') return acc?.sum ?? 0;
  if (!acc || acc.numbers === 0) return null;
  switch (aggregation) {
    case 'avg':
      return acc.sum / acc.numbers;
    case 'min':
      return acc.min;
    case 'max':
      return acc.max;
    default:
      return acc.first;
  }
}

/**
 * The cells of the kept categories. A sum and a count give an empty cell a 0; any other
 * aggregation leaves it out, so the chart draws no cell there.
 */
function cellsOf(
  xLabels: readonly string[],
  yLabels: readonly string[],
  accOf: (x: string, y: string) => CellAcc | undefined,
  aggregation: ChartAggregation
): [number, number, number][] {
  const cells: [number, number, number][] = [];
  for (const [xi, x] of xLabels.entries()) {
    for (const [yi, y] of yLabels.entries()) {
      const value = cellValue(accOf(x, y), aggregation);
      if (value !== null) cells.push([xi, yi, value]);
    }
  }
  return cells;
}

/** The `values-merged` note of the cells where `none` met more than one value, or `null`. */
function mergedCells(
  accs: Iterable<CellAcc>,
  aggregation: ChartAggregation,
  dates: boolean
): ChartNote | null {
  if (aggregation !== 'none') return null;
  const merged = { buckets: 0, rows: 0 };
  for (const acc of accs) {
    if (acc.numbers < 2) continue;
    merged.buckets++;
    merged.rows = Math.max(merged.rows, acc.numbers);
  }
  return merged.buckets > 0 ? mergedNote(merged, dates) : null;
}

const valueNameOf = (aggregation: ChartAggregation, field: string) =>
  aggregation === 'count' ? 'Rows' : field;

/** The weekday against the hour of a date X, Monday first, in local time. */
function weekdayHourData(
  rows: unknown[],
  xField: string,
  valueField: string,
  aggregation: ChartAggregation,
  fieldKinds?: ChartFieldKinds
): AggregatedChartData {
  const accs: CellAcc[] = Array.from({ length: 7 * 24 }, newAcc);
  let dated = 0;
  for (const row of rows) {
    const date = dateAt(row, xField, fieldKinds);
    if (!date) continue;
    dated++;
    const weekday = (date.getDay() + 6) % 7;
    collect(accs[weekday * 24 + date.getHours()] as CellAcc, numberAt(row, valueField, fieldKinds));
  }
  const heatmap = {
    yLabels: WEEKDAYS,
    valueName: valueNameOf(aggregation, valueField),
    mode: 'weekday-hour' as const
  };
  if (dated === 0) {
    return {
      labels: HOURS,
      series: [],
      heatmap: { ...heatmap, cells: [] },
      notes: [{ code: 'no-dates', facts: { field: xField } }]
    };
  }
  const cells = cellsOf(
    HOURS,
    WEEKDAYS,
    (x, y) => accs[WEEKDAYS.indexOf(y) * 24 + HOURS.indexOf(x)],
    aggregation
  );
  const merged = mergedCells(accs, aggregation, false);
  return {
    labels: HOURS,
    series: [],
    heatmap: { ...heatmap, cells },
    ...(merged && { notes: [merged] })
  };
}

/**
 * The heatmap of a configuration. The first value field fills the cells. At most 50 categories
 * stay on each axis: of a category axis the ones with the largest totals, and of a date axis
 * the latest buckets, so the time stays in one piece. A `categories-cut` note names each cut.
 */
export function heatmapChartData(
  rows: unknown[],
  config: Pick<
    ChartConfig,
    'xAxisField' | 'aggregation' | 'dateAggregation' | 'yCategoryField' | 'heatmapMode'
  >,
  yFields: string[],
  fieldKinds?: ChartFieldKinds
): AggregatedChartData {
  const valueField = yFields[0] ?? config.xAxisField;
  const { aggregation } = config;
  if (config.heatmapMode === 'weekday-hour') {
    return weekdayHourData(rows, config.xAxisField, valueField, aggregation, fieldKinds);
  }
  const yField = config.yCategoryField;
  if (!yField) return { labels: [], series: [] };

  const xKeys = xKeysOf(config.xAxisField, config.dateAggregation, fieldKinds);
  const grid = new Map<string, Map<string, CellAcc>>();
  const ySeen = new Set<string>();
  for (const row of rows) {
    const x = xKeys.keyOf(row);
    const y = x === null ? null : categoryOf(row, yField);
    if (x === null || y === null) continue;
    let column = grid.get(x);
    if (!column) {
      column = new Map();
      grid.set(x, column);
    }
    let acc = column.get(y);
    if (!acc) {
      acc = newAcc();
      column.set(y, acc);
    }
    ySeen.add(y);
    collect(acc, numberAt(row, valueField, fieldKinds));
  }

  // A sum and a count rank a category by the sum of its cells; the other aggregations, whose
  // values do not add up, by its row count.
  const additive = aggregation === 'sum' || aggregation === 'count';
  const totalOf = (acc: CellAcc) => (additive ? (cellValue(acc, aggregation) ?? 0) : acc.rows);
  const xTotals = new Map<string, number>();
  const yTotals = new Map<string, number>();
  for (const [x, column] of grid) {
    for (const [y, acc] of column) {
      xTotals.set(x, (xTotals.get(x) ?? 0) + totalOf(acc));
      yTotals.set(y, (yTotals.get(y) ?? 0) + totalOf(acc));
    }
  }

  const notes: ChartNote[] = [];
  const merged = mergedCells(
    [...grid.values()].flatMap((column) => [...column.values()]),
    aggregation,
    xKeys.dates
  );
  if (merged) notes.push(merged);
  const allX = xKeys.order(grid.keys());
  const xLabels = xKeys.dates
    ? allX.slice(-MAX_HEATMAP_CATEGORIES)
    : largestLabels(allX, (x) => xTotals.get(x) ?? 0, MAX_HEATMAP_CATEGORIES);
  if (xLabels.length < allX.length) {
    notes.push({
      code: 'categories-cut',
      facts: { axis: 'x', shown: xLabels.length, total: allX.length }
    });
  }
  const allY = xKeysOf(yField, undefined).order(ySeen);
  const yLabels = largestLabels(allY, (y) => yTotals.get(y) ?? 0, MAX_HEATMAP_CATEGORIES);
  if (yLabels.length < allY.length) {
    notes.push({
      code: 'categories-cut',
      facts: { axis: 'y', shown: yLabels.length, total: allY.length }
    });
  }

  const cells = cellsOf(xLabels, yLabels, (x, y) => grid.get(x)?.get(y), aggregation);
  return {
    labels: xLabels,
    series: [],
    heatmap: { yLabels, cells, valueName: valueNameOf(aggregation, valueField) },
    ...(notes.length > 0 && { notes })
  };
}
