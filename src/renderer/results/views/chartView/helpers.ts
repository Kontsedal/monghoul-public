import { CANONICAL_NUMBER } from '@shared/chart/chartProfileScan';
import {
  extractRawValue,
  getNumberAtPath,
  getValueAtPath,
  walkPath
} from '@shared/chart/chartValueRead';
import type { ChartAggregation, ChartConfig, DateAggregationConfig } from '@shared/types';
import {
  aggregateDateByInterval,
  bucketKeysBetween,
  formatDateByInterval,
  parseDate,
  sortDateKeys
} from './chartData/chartDates';
import type { AggregatedChartData, ChartFieldKinds, ChartNote } from './types';

/**
 * The chart reads values as the result profile does (`@shared/chart/chartValueRead`). `getValueAtPath`
 * unwraps Extended JSON; `getNumberAtPath` does not treat numeric text as a number.
 */
export { extractRawValue, getNumberAtPath, getValueAtPath };

/** With `kinds`, canonical numeric text also counts, so ' 12' and '012' give no number. */
export const numberAt = (doc: unknown, path: string, kinds: ChartFieldKinds | undefined) => {
  const number = getNumberAtPath(doc, path);
  if (number !== undefined || !kinds?.get(path)?.numericText) return number;
  const text = walkPath(doc, path);
  if (typeof text !== 'string' || !CANONICAL_NUMBER.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const EPOCH_FACTOR = { seconds: 1000, milliseconds: 1 } as const;

/** With `kinds`, an epoch field gives its date; a non-number value is parsed as text. */
export const dateAt = (doc: unknown, path: string, kinds: ChartFieldKinds | undefined) => {
  const unit = kinds?.get(path)?.epochUnit;
  const epoch = unit ? getNumberAtPath(doc, path) : undefined;
  if (epoch === undefined) return parseDate(getValueAtPath(doc, path));
  const date = new Date(epoch * EPOCH_FACTOR[unit!]);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const applyAggregation = (vals: number[], aggregation: ChartAggregation): number => {
  if (vals.length === 0) return 0;
  switch (aggregation) {
    case 'sum':
      return vals.reduce((a, b) => a + b, 0);
    case 'count':
      return vals.length;
    case 'avg':
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    case 'min':
      // A loop and not `Math.min(...vals)`: a spread passes every value as an argument, and a
      // bucket of over about 125,000 rows then throws a RangeError.
      return vals.reduce((a, b) => Math.min(a, b));
    case 'max':
      return vals.reduce((a, b) => Math.max(a, b));
    case 'none':
      return vals[0]!;
    default:
      return 0;
  }
};

/**
 * With no numbers, sum and count are 0, so a sparse line stays whole; other aggregations are a gap.
 */
export const bucketValue = (vals: number[], aggregation: ChartAggregation): number | null =>
  vals.length === 0 && aggregation !== 'sum' && aggregation !== 'count'
    ? null
    : applyAggregation(vals, aggregation);

/** Whether every label is a number, so that `"2"` comes before `"10"`. */
const allNumbers = (labels: string[]): boolean =>
  labels.length > 0 && labels.every((l) => l.trim() !== '' && Number.isFinite(Number(l)));

/** Number order; past 2^53 the digits decide, so a Long keeps its place. */
const compareNumberLabels = (a: string, b: string): number => {
  const diff = Number(a) - Number(b);
  if (diff !== 0 || a === b) return diff;
  if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
    const ba = BigInt(a);
    const bb = BigInt(b);
    return ba === bb ? 0 : ba < bb ? -1 : 1;
  }
  return a < b ? -1 : 1;
};

/** Labels in number order when every label is a number, else in text order. */
export const sortLabels = (labels: string[]): string[] =>
  allNumbers(labels) ? [...labels].sort(compareNumberLabels) : [...labels].sort();

/** An object or array as JSON, a date as ISO text, else `String`. */
export const categoryText = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v));
  }
  return String(value);
};

/** One value of a group: the kind of the value and its text, or `null` for a missing value. */
type GroupPart = [kind: 'number' | 'text' | 'other', text: string] | null;

/**
 * A row's group as a JSON array of typed parts, so 1 and "1" are two groups while a Long and a
 * number are one. Not joined into one string, which would merge different splits.
 */
const getGroupKey = (doc: unknown, groupByFields: string[]): string =>
  JSON.stringify(
    groupByFields.map((field): GroupPart => {
      const rawValue = getValueAtPath(doc, field);
      if (rawValue === null || rawValue === undefined) return null;
      if (typeof rawValue === 'number' || getNumberAtPath(doc, field) !== undefined) {
        return ['number', String(rawValue)];
      }
      return [typeof rawValue === 'string' ? 'text' : 'other', categoryText(rawValue)];
    })
  );

/** The name a group shows: its values joined with ` | `, and `(null)` for a missing value. */
const groupLabel = (groupKey: string): string =>
  groupKey === '__default__'
    ? groupKey
    : (JSON.parse(groupKey) as GroupPart[]).map((part) => part?.[1] ?? '(null)').join(' | ');

/** By name, with a fixed order for equal names. */
const sortGroupKeys = (groupKeys: string[]): string[] => {
  const rank = new Map(sortLabels([...new Set(groupKeys.map(groupLabel))]).map((l, i) => [l, i]));
  return [...groupKeys].sort(
    (a, b) => rank.get(groupLabel(a))! - rank.get(groupLabel(b))! || (a < b ? -1 : 1)
  );
};

const collectYValues = (
  doc: unknown,
  yFields: string[],
  aggregation: ChartAggregation,
  target: number[][],
  fieldKinds: ChartFieldKinds | undefined
) => {
  yFields.forEach((yField, idx) => {
    const yNumber = numberAt(doc, yField, fieldKinds);
    if (yNumber !== undefined) {
      target[idx]!.push(yNumber);
    } else if (aggregation === 'count') {
      target[idx]!.push(1);
    }
  });
};

/** The series display name, from the group's name (`groupLabel`), the y-field and the count. */
const getSeriesName = (groupName: string, yField: string, yFieldCount: number): string => {
  if (groupName === '__default__') return yField;
  if (yFieldCount === 1) return groupName;
  return `${groupName} - ${yField}`;
};

/**
 * Distinct series names per (group, y-field). The name is the series' identity, so the same field
 * picked twice would merge; a duplicate gets a suffix rather than being dropped, which would desync
 * `rightAxisIndices`.
 */
const buildSeriesNames = (groupNames: string[], yFields: string[]): string[][] => {
  const taken = new Set<string>();
  return groupNames.map((groupName) =>
    yFields.map((yField) => {
      const base = getSeriesName(groupName, yField, yFields.length);
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
      taken.add(name);
      return name;
    })
  );
};

/**
 * The series that decides category order: a full series name, then a y-field by index (names may
 * carry a suffix), else the first series.
 */
const seriesToRankBy = (
  series: Map<string, (number | null)[]>,
  seriesNames: string[][],
  yFields: string[],
  field: string
): (number | null)[] | undefined => {
  const byName = series.get(field);
  if (byName) return byName;

  const yIndex = yFields.indexOf(field);
  if (yIndex >= 0) {
    // The first group's series for that field. With no grouping there is only one.
    const name = seriesNames[0]?.[yIndex];
    if (name) return series.get(name);
  }

  return series.values().next().value as (number | null)[] | undefined;
};

/**
 * Chart data for every axis and grouping combination. `fieldKinds` reads epochs and numeric text.
 */
export const aggregateChartData = (
  data: unknown[],
  xField: string,
  yFields: string[],
  aggregation: ChartAggregation,
  dateAggregation?: DateAggregationConfig,
  groupByFields?: string[],
  sortBy?: { field: string; direction: 'asc' | 'desc' },
  dataLimit?: number,
  fieldKinds?: ChartFieldKinds
): AggregatedChartData => {
  const validGroupBy = groupByFields?.filter(Boolean) || [];
  const hasGrouping = validGroupBy.length > 0;
  const hasDateAgg = dateAggregation && dateAggregation.field === xField;

  // Groups: xKey -> groupKey -> yFieldValues[][]
  const groups = new Map<string, Map<string, number[][]>>();
  // The first and the last date, for the buckets between them that hold no rows.
  let firstDate: Date | undefined;
  let lastDate: Date | undefined;

  for (const doc of data) {
    const xValue = getValueAtPath(doc, xField);
    if (xValue === null || xValue === undefined) continue;

    let xKey: string;
    if (hasDateAgg) {
      const date = dateAt(doc, xField, fieldKinds);
      if (!date) continue;
      if (!firstDate || date < firstDate) firstDate = date;
      if (!lastDate || date > lastDate) lastDate = date;
      const agg = aggregateDateByInterval(date, dateAggregation!.interval);
      xKey = formatDateByInterval(agg, dateAggregation!.interval);
    } else {
      const rawX = extractRawValue(xValue);
      if (rawX === null || rawX === undefined) continue;
      // The X key is the label the axis shows, so a number 1 and a text "1" are one category:
      // two ticks that both read "1" cannot be told apart. The profile warns of mixed types.
      xKey = categoryText(rawX);
    }

    const gKey = hasGrouping ? getGroupKey(doc, validGroupBy) : '__default__';

    if (!groups.has(xKey)) groups.set(xKey, new Map());
    const seriesMap = groups.get(xKey)!;
    if (!seriesMap.has(gKey))
      seriesMap.set(
        gKey,
        yFields.map(() => [])
      );

    collectYValues(doc, yFields, aggregation, seriesMap.get(gKey)!, fieldKinds);
  }

  // Sort labels. A date axis also gets the empty buckets between its first and last date, so
  // the time axis is even; an empty bucket is 0 for a sum or a count, and a gap otherwise.
  const filled =
    hasDateAgg && firstDate && lastDate
      ? bucketKeysBetween(firstDate, lastDate, dateAggregation!.interval)
      : null;
  let sortedLabels = hasDateAgg
    ? sortDateKeys([...new Set([...(filled ?? []), ...groups.keys()])])
    : sortLabels(Array.from(groups.keys()));

  // Collect all group keys
  const allGroupKeys = new Set<string>();
  for (const groupMap of groups.values()) {
    for (const key of groupMap.keys()) allGroupKeys.add(key);
  }
  const sortedGroupKeys = sortGroupKeys(Array.from(allGroupKeys));

  // Build series. The names are computed ONCE and read by both loops, so the fill can never
  // land in a different bucket than the one it created.
  const seriesResult = new Map<string, (number | null)[]>();
  const seriesNames = buildSeriesNames(sortedGroupKeys.map(groupLabel), yFields);

  for (const names of seriesNames) {
    for (const name of names) seriesResult.set(name, []);
  }

  // With `none`, a bucket shows its first value. Count the buckets that hold more than one, so a
  // note can say that the chart drops values there.
  const merged = { buckets: 0, rows: 0 };
  for (const label of sortedLabels) {
    const groupMap = groups.get(label);

    sortedGroupKeys.forEach((gKey, gIdx) => {
      if (aggregation === 'none') countMerged(merged, groupMap?.get(gKey));
      for (let yIdx = 0; yIdx < yFields.length; yIdx++) {
        const vals = groupMap?.get(gKey)?.[yIdx] || [];
        seriesResult.get(seriesNames[gIdx]![yIdx]!)!.push(bucketValue(vals, aggregation));
      }
    });
  }

  /*
   * Rank by `'value'` (default), `'label'`, or a y-field's series. A date axis keeps time order. A
   * data limit with no sort ranks by value, largest first.
   */
  const ranking: typeof sortBy =
    sortBy ?? (dataLimit && dataLimit > 0 ? { field: 'value', direction: 'desc' } : undefined);
  if (ranking && !hasDateAgg) {
    const indices = sortedLabels.map((_, i) => i);
    const descending = ranking.direction === 'desc';

    if (ranking.field === 'label') {
      const numbers = allNumbers(sortedLabels);
      indices.sort((a, b) => {
        const la = sortedLabels[a] as string;
        const lb = sortedLabels[b] as string;
        const compared = numbers ? compareNumberLabels(la, lb) : la.localeCompare(lb);
        return descending ? -compared : compared;
      });
    } else {
      const ranked = seriesToRankBy(seriesResult, seriesNames, yFields, ranking.field);
      if (ranked) {
        // A gap goes after every value in both directions, so a Top N never keeps one.
        indices.sort((a, b) => {
          const va = ranked[a] ?? null;
          const vb = ranked[b] ?? null;
          if (va === null || vb === null) return (va === null ? 1 : 0) - (vb === null ? 1 : 0);
          return descending ? vb - va : va - vb;
        });
      }
    }

    sortedLabels = indices.map((i) => sortedLabels[i]!);
    for (const [name, values] of seriesResult) {
      seriesResult.set(
        name,
        indices.map((i) => values[i]!)
      );
    }
  }

  // Apply data limit (Top N)
  if (dataLimit && dataLimit > 0 && sortedLabels.length > dataLimit) {
    sortedLabels = sortedLabels.slice(0, dataLimit);
    for (const [name, values] of seriesResult) {
      seriesResult.set(name, values.slice(0, dataLimit));
    }
  }

  // The map holds each group's series in y-field order, so the position gives the measure.
  return {
    labels: sortedLabels,
    series: Array.from(seriesResult.entries()).map(([name, values], idx) => ({
      name,
      values,
      measureIndex: idx % yFields.length
    })),
    ...(merged.buckets > 0 && { notes: [mergedNote(merged, !!hasDateAgg)] })
  };
};

/** Count one bucket of one series into `merged` when a Y field holds more than one value there. */
function countMerged(merged: { buckets: number; rows: number }, values: number[][] | undefined) {
  const most = (values ?? []).reduce((max, v) => Math.max(max, v.length), 0);
  if (most < 2) return;
  merged.buckets++;
  merged.rows = Math.max(merged.rows, most);
}

/** Buckets where `none` met several values; `dates` means a finer interval could part them. */
export const mergedNote = (
  merged: { buckets: number; rows: number },
  dates: boolean
): ChartNote => ({
  code: 'values-merged',
  facts: { buckets: merged.buckets, rows: merged.rows, dates }
});

/**
 * Scatter points per row with numbers at X and Y, no aggregation. `null` when no row has a number
 * at X, and the scatter plots categories instead.
 */
export const scatterChartData = (
  data: unknown[],
  xField: string,
  yFields: string[],
  groupByFields?: string[],
  fieldKinds?: ChartFieldKinds
): AggregatedChartData | null => {
  const validGroupBy = groupByFields?.filter(Boolean) || [];
  // Group key -> one point list per y-field.
  const groups = new Map<string, [number, number][][]>();

  for (const doc of data) {
    const x = numberAt(doc, xField, fieldKinds);
    if (x === undefined) continue;
    const gKey = validGroupBy.length > 0 ? getGroupKey(doc, validGroupBy) : '__default__';
    let points = groups.get(gKey);
    if (!points) {
      points = yFields.map(() => []);
      groups.set(gKey, points);
    }
    for (const [idx, yField] of yFields.entries()) {
      const y = numberAt(doc, yField, fieldKinds);
      if (y !== undefined) points[idx]!.push([x, y]);
    }
  }
  if (groups.size === 0) return null;

  const groupKeys = sortGroupKeys(Array.from(groups.keys()));
  const seriesNames = buildSeriesNames(groupKeys.map(groupLabel), yFields);
  return {
    labels: [],
    series: groupKeys.flatMap((gKey, gIdx) =>
      yFields.map((_, yIdx) => ({
        name: seriesNames[gIdx]![yIdx]!,
        values: [],
        points: groups.get(gKey)![yIdx]!
      }))
    )
  };
};

export const formatNumber = (value: number): string => {
  if (Math.abs(value) >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  if (Number.isInteger(value)) return value.toLocaleString();
  return value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
};

/**
 * JSON-value equality: each execute push carries a new config object with an unchanged value.
 * Not `JSON.stringify`, since Zod may reorder keys.
 */
export const sameChartConfig = (a: ChartConfig | undefined, b: ChartConfig | undefined): boolean =>
  a === b || (!!a && !!b && sameJsonValue(a, b));

/** Return the previous argument while the next has the same JSON value, so readers do not rerun. */
export function keepEqualValue<T>(): (next: T) => T {
  let last: { value: T } | undefined;
  return (next) => {
    if (last && sameJsonValue(last.value, next)) return last.value;
    last = { value: next };
    return next;
  };
}

export const sameJsonValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameJsonValue(item, b[i]));
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  // Absent and `undefined` are the same: the sidecar stores JSON.
  for (const key of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (!sameJsonValue(ao[key], bo[key])) return false;
  }
  return true;
};
