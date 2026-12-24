/** What every chart suggestion template reads: chart rules, ranked fields, and axis helpers. */
import type {
  ChartAggregation,
  ChartConfig,
  ChartType,
  DateAggregationConfig,
  DateInterval
} from './chartConfig';
import { keepsDatesApart } from './chartDateKeys';
import { type FieldSlot, type RankedField, rankFields } from './chartFieldRank';
import type { FieldProfile, ResultProfile } from './chartProfile';

const DAY_MS = 86_400_000;

const INTERVAL_MS: readonly [DateInterval, number][] = [
  ['hour', 3_600_000],
  ['day', DAY_MS],
  ['week', 7 * DAY_MS],
  ['month', 30.436875 * DAY_MS],
  ['quarter', 91.310625 * DAY_MS],
  ['year', 365.2425 * DAY_MS]
];

/** How many buckets of one interval a date span makes. */
const bucketCount = (spanMs: number, intervalMs: number) => Math.round(spanMs / intervalMs) + 1;

/**
 * The interval whose bucket count is nearest 30 within 6 to 120, coarser on a tie. With
 * `minBuckets` it must make that many buckets, or there is none.
 */
export function dateIntervalFor(spanMs: number, minBuckets = 0): DateInterval | undefined {
  let best: DateInterval | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [interval, ms] of INTERVAL_MS) {
    const buckets = bucketCount(spanMs, ms);
    if (buckets < 6 || buckets > 120 || buckets < minBuckets) continue;
    const distance = Math.abs(buckets - 30);
    if (distance <= bestDistance) {
      best = interval;
      bestDistance = distance;
    }
  }
  if (best || minBuckets > 0) return best;
  return bucketCount(spanMs, INTERVAL_MS[0]![1]) < 6 ? 'hour' : 'year';
}

/** In a grouped result no two sampled dates may share a bucket, so a finer interval is taken. */
export function fieldIntervalFor(
  profile: ResultProfile,
  time: FieldProfile
): DateInterval | undefined {
  const span = time.dates ? time.dates.max - time.dates.min : 0;
  if (!profile.preAggregated) return dateIntervalFor(span);
  const picked = dateIntervalFor(span, time.distinctCount);
  const dates = time.distinctDates;
  if (!picked || !dates) return picked;
  for (let i = INTERVAL_MS.findIndex(([name]) => name === picked); i >= 0; i--) {
    const interval = INTERVAL_MS[i]![0];
    if (keepsDatesApart(dates, interval)) return interval;
  }
  return undefined;
}

/** A measure smaller than the largest by more than this goes on the right axis. */
const DUAL_AXIS_RATIO = 20;

/** The right-axis series when two measures differ by more than 20× in magnitude. */
export function dualAxisFor(measures: readonly FieldProfile[]): ChartConfig['dualAxis'] {
  if (measures.length < 2) return undefined;
  const sizes = measures.map((m) => m.numbers?.meanAbs ?? 0);
  const largest = Math.max(...sizes);
  const right = sizes.flatMap((size, i) => (size * DUAL_AXIS_RATIO < largest ? [i] : []));
  return right.length > 0 ? { rightAxisIndices: right } : undefined;
}

/** `hbar` for long labels or more than 12 categories; over 20 keep the top 10. */
export function categoryBars(
  x: FieldProfile,
  ranked: boolean
): Pick<ChartConfig, 'chartType' | 'sortBy' | 'dataLimit'> {
  const chartType: ChartType = x.labelLengthP90 > 14 || x.distinctCount > 12 ? 'hbar' : 'bar';
  const limit = x.distinctCount > 20 ? 10 : undefined;
  return {
    chartType,
    ...((ranked || limit !== undefined) && { sortBy: { field: 'value', direction: 'desc' } }),
    ...(limit !== undefined && { dataLimit: limit })
  };
}

type RecommendationCode =
  | 'time-by-group'
  | 'two-key-group'
  | 'time-trend'
  | 'category-rank'
  | 'several-measures'
  | 'share'
  | 'correlation'
  | 'single-number'
  | 'histogram'
  | 'bars-with-line'
  | 'heatmap'
  | 'weekday-hour'
  | 'spread';

export interface Recommendation {
  config: ChartConfig;
  /** Built from field names, such as "total per day" or "Rows by status". */
  title: string;
  reason: { code: RecommendationCode; facts: Record<string, string | number | boolean> };
  score: number;
}

/** A measure must score above this as a value to be drawn. */
const MIN_VALUE_SCORE = 20;

/** The ranked fields of one profile, read by every template. */
export interface Context {
  profile: ResultProfile;
  byPath: ReadonlyMap<string, FieldProfile>;
  /** Time fields with two or more dates, best X first. In a grouped result, key fields only. */
  times: FieldProfile[];
  /** Dimensions with two or more values, best X first. In a grouped result, key fields only. */
  dimensions: FieldProfile[];
  /** Dimensions with 2 to 8 values, best split first. In a grouped result, key fields only. */
  series: FieldProfile[];
  /** Measures that score above `MIN_VALUE_SCORE`, best value first, outside the key. */
  measures: FieldProfile[];
}

export function contextOf(profile: ResultProfile): Context {
  const byPath = new Map(profile.fields.map((f) => [f.path, f]));
  const key = new Set(profile.groupKey);
  const allowed = (f: FieldProfile) => !profile.preAggregated || key.has(f.path);
  const pick = (slot: FieldSlot, keep: (f: FieldProfile, r: RankedField) => boolean) =>
    rankFields(profile, slot).flatMap((r) => {
      const f = byPath.get(r.path) as FieldProfile;
      return keep(f, r) ? [f] : [];
    });
  return {
    profile,
    byPath,
    times: pick('x', (f) => f.role === 'time' && allowed(f) && f.distinctCount >= 2),
    dimensions: pick('x', (f) => f.role === 'dimension' && allowed(f) && f.distinctCount >= 2),
    series: pick(
      'split',
      (f) => f.role === 'dimension' && allowed(f) && f.distinctCount >= 2 && f.distinctCount <= 8
    ),
    measures: pick(
      'value',
      (f, r) => f.role === 'measure' && !key.has(f.path) && r.score > MIN_VALUE_SCORE
    )
  };
}

/** What a chart draws on its value axis, and how it combines the rows of a bucket. */
export interface Values {
  fields: FieldProfile[];
  aggregation: ChartAggregation;
}

/** Up to `max` measures sharing the best one's kind, so one aggregation fits all. */
export function valuesOf(ctx: Context, max: number): Values {
  if (ctx.profile.preAggregated) return { fields: ctx.measures.slice(0, max), aggregation: 'none' };
  const best = ctx.measures[0];
  if (!best) return { fields: [], aggregation: 'count' };
  const fields = ctx.measures.filter((m) => m.measureKind === best.measureKind).slice(0, max);
  return { fields, aggregation: best.measureKind === 'rate' ? 'avg' : 'sum' };
}

/** A row count has no measure, so it counts the X field (`collectYValues`). */
export const yFieldsOf = (values: Values, x: FieldProfile) =>
  values.fields.length > 0 ? values.fields.map((f) => f.path) : [x.path];

/** In a grouped result, the chart's X and splits must cover the key, or a bucket mixes rows. */
export const coversKey = (ctx: Context, paths: readonly string[]) =>
  !ctx.profile.preAggregated || ctx.profile.groupKey.every((p) => paths.includes(p));

/** "a", "a and b", "a, b and c". */
export function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export const valueTitle = (values: Values) =>
  values.fields.length > 0 ? listOf(values.fields.map((f) => f.path)) : 'Rows';

export interface TimeAxis {
  dateAggregation?: DateAggregationConfig;
  /** The buckets the axis shows. */
  buckets: number;
  /** "per day", or "over ts" with no interval. */
  phrase: string;
  /** The span is under one hour, so even the finest interval would draw one bucket. */
  short?: true;
}

/** The finest date interval, the hour. A span under it has no interval that draws a line. */
export const HOUR_MS = 3_600_000;

/** A span under one hour gets no interval, which would draw one point. */
export function timeAxis(ctx: Context, time: FieldProfile): TimeAxis {
  const span = time.dates ? time.dates.max - time.dates.min : 0;
  if (span < HOUR_MS) {
    return { buckets: time.distinctCount, phrase: `over ${time.path}`, short: true };
  }
  const interval = fieldIntervalFor(ctx.profile, time);
  if (!interval) return { buckets: time.distinctCount, phrase: `over ${time.path}` };
  const ms = INTERVAL_MS.find(([name]) => name === interval)![1];
  return {
    dateAggregation: { field: time.path, interval },
    buckets: bucketCount(span, ms),
    phrase: `per ${interval}`
  };
}

export type Candidate = Omit<Recommendation, 'score'> & { base: number };

/** A template's candidate charts, best X first; the first not beaten is shown. */
export interface Template {
  build(ctx: Context): Candidate[];
}

/** At most this many dimensions are offered as X by one template. */
const X_OPTIONS = 3;

/** The dimensions a template can draw as X: in a grouped result, only one that covers the key. */
export const xOptions = (ctx: Context, fields: readonly FieldProfile[]) =>
  fields.filter((x) => coversKey(ctx, [x.path])).slice(0, X_OPTIONS);
