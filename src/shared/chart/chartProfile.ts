/** The result profile, pure: per field its kinds, distinct count, ranges and chart role. */
import { type ChartExactnessConfig, inexactChartFields, type ResultMarks } from './chartExactness';
import {
  AMOUNT_WORDS,
  CANONICAL_NUMBER,
  type ColumnType,
  countPresent,
  type DateAcc,
  type FieldAcc,
  ID_WORDS,
  type NumberAcc,
  nameWords,
  PROFILE_LIMITS,
  percentile90,
  RATE_WORDS,
  sampleIndices,
  scanSample,
  TIME_WORDS,
  type ValueKind
} from './chartProfileScan';
import { envelopeToNumber, extractRawValue, walkPath } from './chartValueRead';

export type { ColumnType, ValueKind } from './chartProfileScan';

/** The kind group of at least 90% of present values; `mixed` otherwise, `empty` with none. */
export type FieldType =
  'number' | 'date' | 'boolean' | 'string' | 'array' | 'object' | 'mixed' | 'empty';

export type FieldRole = 'id' | 'time' | 'measure' | 'dimension' | 'freeText' | 'array' | 'other';

/** How a measure combines: an average for a rate, a sum for an amount. */
export type MeasureKind = 'rate' | 'amount';

interface NumberStats {
  min: number;
  max: number;
  hasNegative: boolean;
  /** Every value is a whole number. */
  whole: boolean;
  /** The mean of the absolute values: the field's magnitude. */
  meanAbs: number;
}

/** A date range, in epoch milliseconds. */
interface DateStats {
  min: number;
  max: number;
  /** Every date sits on a whole minute, as a time bucket of a grouped result does. */
  minuteAligned: boolean;
}

export interface FieldProfile {
  /** The dotted path, as the chart addresses the field. */
  path: string;
  /** Where the path first shows in the sample: the column order. */
  order: number;
  /** The share of the sampled rows per value kind. The shares sum to 1. */
  shares: Record<ValueKind, number>;
  type: FieldType;
  /** The type the SQL result declares, when it does. */
  declared?: ColumnType;
  nullShare: number;
  /** Distinct labels; the sample is at most 5,000 rows. */
  distinctCount: number;
  /** The distinct count over the scalar values. */
  distinctShare: number;
  numbers?: NumberStats;
  dates?: DateStats;
  /** A number field read as dates: the unit of its epoch values. */
  epochUnit?: 'seconds' | 'milliseconds';
  /** The 90th percentile of the label length, in characters (255 means 255 or more). */
  labelLengthP90: number;
  /** A value is one `chartExactness` says a chart rounds. */
  inexact: boolean;
  /** A grouped result's sorted distinct dates, so an interval is chosen that keeps each apart. */
  distinctDates?: number[];
  /** The share of adjacent ordered values that go one way, ties counted with it; 0 for none. */
  monotonicShare: number;
  /** A dense, strictly increasing run of whole numbers, as a row number or a sequence ID is. */
  sequence: boolean;
  /** The name or the values say the field identifies a row. */
  idLike: boolean;
  /** No kind group holds 98% of the present values. */
  mixed: boolean;
  role: FieldRole;
  /** For a measure: `rate` when the name says so, else `amount`. */
  measureKind?: MeasureKind;
  /** The name says what the measure is: a rate word or an amount word. */
  measureNamed: boolean;
}

/** The Pearson correlation of two measures over the sampled rows that hold both. */
interface MeasureCorrelation {
  x: string;
  y: string;
  r: number;
  n: number;
}

export interface ResultProfile {
  rowCount: number;
  sampleSize: number;
  sampled: boolean;
  /** The result has more paths than the limit; the later ones are not in `fields`. */
  pathsCapped: boolean;
  /** In column order. */
  fields: FieldProfile[];
  /**
   * A `$group` or `GROUP BY` output (unique small key, ≤ 1,000 rows, a measure); never
   * re-aggregate.
   */
  preAggregated: boolean;
  /** The unique key of a pre-aggregated result, in column order; empty otherwise. */
  groupKey: string[];
  /** A time field, a dimension with 2 to 8 values and a measure: rows of (time, series, value). */
  longForm: boolean;
  /** For each pair of the first measures, in column order. */
  correlations: MeasureCorrelation[];
}

export interface ProfileOptions {
  /** The column types a SQL result declares, by field path. A declared field is not sniffed. */
  columnTypes?: Readonly<Record<string, ColumnType>>;
  /** The exact-type marks of the result, by the row's index in `rows`. */
  marks?: ResultMarks;
}

const MAJORITY = 0.9;
const NEAR_ALL = 0.98;
const UNIQUE = 0.95;
const MONOTONIC = 0.95;
/** A run shorter than this is not evidence of a sequence. */
const MIN_SEQUENCE = 20;

function numberStats(acc: NumberAcc): NumberStats | undefined {
  if (acc.count === 0) return undefined;
  return {
    min: acc.min,
    max: acc.max,
    hasNegative: acc.negative,
    whole: acc.whole,
    meanAbs: acc.sumAbs / acc.count
  };
}

function mergeNumbers(a: NumberAcc, b: NumberAcc): NumberAcc {
  return {
    count: a.count + b.count,
    min: Math.min(a.min, b.min),
    max: Math.max(a.max, b.max),
    negative: a.negative || b.negative,
    whole: a.whole && b.whole,
    sumAbs: a.sumAbs + b.sumAbs
  };
}

const dateStats = (acc: DateAcc): DateStats | undefined =>
  acc.count === 0
    ? undefined
    : { min: acc.min, max: acc.max, minuteAligned: acc.aligned === acc.count };

/** The field's type: the kind group of 90% of its present values. */
function typeOf(counts: Record<ValueKind, number>, present: number): FieldType {
  if (present === 0) return 'empty';
  const groups: [FieldType, number][] = [
    ['number', counts.number + counts.numericText],
    ['date', counts.date],
    ['boolean', counts.boolean],
    ['string', counts.string],
    ['array', counts.array],
    ['object', counts.object]
  ];
  for (const [type, count] of groups) if (count >= MAJORITY * present) return type;
  return 'mixed';
}

function isMixed(counts: Record<ValueKind, number>, present: number): boolean {
  const groups = [
    counts.number + counts.numericText,
    counts.date,
    counts.boolean,
    counts.string,
    counts.array,
    counts.object
  ];
  return present > 0 && Math.max(...groups) < NEAR_ALL * present;
}

/** Whole numbers with at most this many distinct values can be a dimension. */
const FEW_WHOLE_VALUES = 12;

/**
 * The role, first match wins: `id` (an ID name or ID-shaped values, unless named as a measure),
 * `time`, `dimension` for at most 12 whole numbers, `measure`, `dimension` for other text, booleans
 * and repeating ID-named numbers, `freeText` (distinct and long), then `array` and `other`.
 */
function roleOf(
  f: Omit<FieldProfile, 'role' | 'measureKind'>,
  idName: boolean,
  idShapedShare: number
): FieldRole {
  const uniqueEnough = f.distinctShare >= UNIQUE;
  const idSequence = f.sequence && uniqueEnough && !f.measureNamed;
  if ((idName && uniqueEnough) || idShapedShare >= MAJORITY || idSequence) return 'id';
  if (f.type === 'date') return 'time';
  const fewWhole = f.numbers?.whole === true && f.distinctCount <= FEW_WHOLE_VALUES;
  if (f.type === 'number' && fewWhole && !f.measureNamed) return 'dimension';
  if (f.type === 'number' && !idName && (f.distinctCount > 2 || f.measureNamed)) return 'measure';
  const freeText = f.type === 'string' && f.distinctShare > 0.5 && f.labelLengthP90 > 40;
  if (f.type === 'string' && !freeText) return 'dimension';
  if (f.type === 'boolean') return 'dimension';
  if (f.type === 'number' && (idName || fewWhole)) return 'dimension';
  if (freeText) return 'freeText';
  if (f.type === 'array') return 'array';
  return 'other';
}

/** The name says the measure is a rate: a rate word, or `ms` as the last word. */
function isRateName(path: string): boolean {
  const words = nameWords(path);
  return words.some((w) => RATE_WORDS.has(w)) || words.at(-1) === 'ms';
}

function finishField(acc: FieldAcc, sampleSize: number, nested: number): FieldProfile {
  const counts = { ...acc.counts };
  counts.object += nested;
  const words = nameWords(acc.path);
  const lastWord = words.at(-1) ?? '';

  // 98% canonical numbers; a leading zero keeps a ZIP code as text.
  let numbers = acc.numbers;
  const presentBefore = countPresent(counts);
  const allNumbers = counts.number + acc.textNumbers.count;
  if (acc.textNumbers.count > 0 && allNumbers >= NEAR_ALL * presentBefore) {
    counts.string -= acc.textNumbers.count;
    counts.numericText = acc.textNumbers.count;
    numbers = mergeNumbers(numbers, acc.textNumbers);
  }

  // An epoch number: 98% of the present values in one epoch range, and a time name.
  let dates = acc.dates;
  let epochUnit: FieldProfile['epochUnit'];
  if (!acc.declared && TIME_WORDS.has(lastWord)) {
    for (const [unit, range] of [
      ['milliseconds', acc.epochMillis],
      ['seconds', acc.epochSeconds]
    ] as const) {
      if (range.count > 0 && range.count >= NEAR_ALL * presentBefore) {
        epochUnit = unit;
        counts.number -= range.count;
        counts.date += range.count;
        dates = range;
        break;
      }
    }
  }

  const present = countPresent(counts);
  counts.null = sampleSize - present;
  const shares = {} as Record<ValueKind, number>;
  for (const kind of Object.keys(counts) as ValueKind[]) {
    shares[kind] = sampleSize === 0 ? 0 : counts[kind] / sampleSize;
  }

  const pairs = acc.up + acc.down + acc.flat;
  const monotonicShare = pairs === 0 ? 0 : (Math.max(acc.up, acc.down) + acc.flat) / pairs;
  const stats = numberStats(numbers);
  // At least 20 whole numbers, 95% rising, mean step at most 2.
  const ordered = pairs + 1;
  const sequence =
    !epochUnit &&
    stats !== undefined &&
    stats.whole &&
    ordered >= MIN_SEQUENCE &&
    acc.up / pairs >= MONOTONIC &&
    (stats.max - stats.min) / (ordered - 1) <= 2;

  const idName = ID_WORDS.has(lastWord);
  const idShapedShare = present === 0 ? 0 : acc.idShaped / present;
  const range = dateStats(dates);
  const rate = isRateName(acc.path);
  const base = {
    path: acc.path,
    order: acc.order,
    shares,
    type: typeOf(counts, present),
    ...(acc.declared && { declared: acc.declared }),
    nullShare: shares.null,
    distinctCount: acc.distinct.size,
    distinctShare: acc.labels === 0 ? 0 : acc.distinct.size / acc.labels,
    ...(stats && !epochUnit && { numbers: stats }),
    ...(range && { dates: range }),
    ...(epochUnit && { epochUnit }),
    labelLengthP90: percentile90(acc.lengths, acc.labels),
    inexact: false,
    monotonicShare,
    sequence,
    idLike: false,
    mixed: isMixed(counts, present),
    measureNamed: rate || words.some((w) => AMOUNT_WORDS.has(w))
  };
  const role = roleOf(base, idName, idShapedShare);
  return {
    ...base,
    idLike: role === 'id' || idName,
    role,
    ...(role === 'measure' && { measureKind: rate ? 'rate' : 'amount' })
  };
}

const isGroupIdPath = (path: string) => path === '_id' || path.startsWith('_id.');

/** The label a key field has in one row, as the chart groups it. */
function keyLabel(row: unknown, path: string): string {
  const value = extractRawValue(walkPath(row, path));
  if (value === null || value === undefined) return '\u0000null';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function unique(rows: readonly unknown[], key: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    const label = key.map((path) => keyLabel(row, path)).join('\u0001');
    if (seen.has(label)) return false;
    seen.add(label);
  }
  return true;
}

/** At most this many single keys are paired, so the pair test stays small. */
const MAX_KEY_CANDIDATES = 20;

/** The unique key of a pre-aggregated result, or `[]`; beside it only aggregates. */
function findGroupKey(
  fields: readonly FieldProfile[],
  rows: readonly unknown[],
  idShaped: ReadonlySet<string>
): string[] {
  if (rows.length === 0 || rows.length > PROFILE_LIMITS.preAggregatedRows) return [];
  const options: string[][] = [];
  const groupId = fields.filter((f) => isGroupIdPath(f.path) && !idShaped.has(f.path));
  if (groupId.length > 0) options.push(groupId.map((f) => f.path));
  const singles = fields
    .filter(
      (f) =>
        !isGroupIdPath(f.path) &&
        (f.role === 'dimension' || (f.role === 'time' && f.dates?.minuteAligned === true))
    )
    .slice(0, MAX_KEY_CANDIDATES)
    .map((f) => f.path);
  for (const path of singles) options.push([path]);
  // A pair is a key only when neither field is unique alone.
  const pairable = singles.filter((path) => !unique(rows, [path]));
  for (let i = 0; i < pairable.length; i++) {
    for (let j = i + 1; j < pairable.length; j++) {
      options.push([pairable[i] as string, pairable[j] as string]);
    }
  }
  for (const key of options) {
    const inKey = new Set(key);
    const outside = fields.filter((f) => !inKey.has(f.path));
    if (!holdsAggregates(outside)) continue;
    if (outside.some((f) => f.role === 'id')) continue;
    if (unique(rows, key)) return key;
  }
  return [];
}

/** At least one number, and only numbers, arrays and empty fields. */
const holdsAggregates = (outside: readonly FieldProfile[]) =>
  outside.some((f) => f.type === 'number') &&
  outside.every((f) => f.type === 'number' || f.type === 'array' || f.type === 'empty');

/** A number beside a grouped key is an aggregate, so a measure. `preAggregated` is unchanged. */
function asAggregateField(f: FieldProfile): FieldProfile {
  return { ...f, role: 'measure', measureKind: isRateName(f.path) ? 'rate' : 'amount' };
}

function asGroupKeyField(f: FieldProfile): FieldProfile {
  const { measureKind: _dropped, ...rest } = f;
  return {
    ...rest,
    role: f.type === 'date' ? 'time' : 'dimension',
    idLike: false
  };
}

/** At most this many measures are correlated, so the pairs stay few. */
const MAX_CORRELATED = 6;

function correlate(
  fields: readonly FieldProfile[],
  rows: readonly unknown[]
): MeasureCorrelation[] {
  const measures = fields.filter((f) => f.role === 'measure').slice(0, MAX_CORRELATED);
  const columns = measures.map((f) =>
    Float64Array.from(rows, (row) => {
      const value = walkPath(row, f.path);
      const n =
        envelopeToNumber(value) ??
        (typeof value === 'string' && CANONICAL_NUMBER.test(value) ? Number(value) : Number.NaN);
      return n;
    })
  );
  const found: MeasureCorrelation[] = [];
  for (let i = 0; i < measures.length; i++) {
    for (let j = i + 1; j < measures.length; j++) {
      const r = pearson(columns[i] as Float64Array, columns[j] as Float64Array);
      if (r) found.push({ x: measures[i]!.path, y: measures[j]!.path, ...r });
    }
  }
  return found;
}

/** Pearson's r over the rows where both hold a number; `undefined` under 3 rows or no spread. */
function pearson(xs: Float64Array, ys: Float64Array): { r: number; n: number } | undefined {
  let n = 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] as number;
    const y = ys[i] as number;
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    n++;
    sumX += x;
    sumY += y;
  }
  if (n < 3) return undefined;
  const meanX = sumX / n;
  const meanY = sumY / n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] as number;
    const y = ys[i] as number;
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    cov += (x - meanX) * (y - meanY);
    varX += (x - meanX) ** 2;
    varY += (y - meanY) ** 2;
  }
  if (varX === 0 || varY === 0) return undefined;
  return { r: cov / Math.sqrt(varX * varY), n };
}

/** The paths of the fields that are mostly ObjectIds or UUIDs. */
function idShapedPaths(accs: Iterable<FieldAcc>): Set<string> {
  const paths = new Set<string>();
  for (const acc of accs) {
    const present = countPresent(acc.counts);
    if (present > 0 && acc.idShaped >= MAJORITY * present) paths.add(acc.path);
  }
  return paths;
}

/** A profile of the rows a chart receives. */
export function profileResult(
  rows: readonly unknown[],
  options: ProfileOptions = {}
): ResultProfile {
  const indices = sampleIndices(rows.length);
  const sample = indices.map((i) => rows[i]);
  const walk = scanSample(sample, options.columnTypes);

  let fields = [...walk.fields.values()].map((acc) =>
    finishField(acc, sample.length, walk.nested.get(acc.path) ?? 0)
  );

  const numeric = fields
    .filter((f) => f.shares.number > 0 || f.shares.numericText > 0)
    .map((f) => f.path);
  if (numeric.length > 0) {
    const { marks } = options;
    const sampleMarks: ResultMarks | undefined = marks && {
      markOf: (doc, index, path) => marks.markOf(doc, indices[index] as number, path),
      ...(marks.truncated !== undefined && { truncated: marks.truncated })
    };
    // Every number field as a Y, so the rule reads each as a number.
    const config: ChartExactnessConfig = {
      chartType: 'bar',
      xAxisField: '',
      yAxisFields: numeric,
      aggregation: 'sum'
    };
    const textNumbers = new Set(fields.filter((f) => f.shares.numericText > 0).map((f) => f.path));
    const inexact = new Set(
      inexactChartFields(sample, config, sampleMarks, textNumbers).map((f) => f.field)
    );
    fields = fields.map((f) => (inexact.has(f.path) ? { ...f, inexact: true } : f));
  }

  const groupKey = findGroupKey(fields, sample, idShapedPaths(walk.fields.values()));
  if (groupKey.length > 0) {
    const inKey = new Set(groupKey);
    fields = fields.map((f) => {
      if (inKey.has(f.path)) return isGroupIdPath(f.path) ? asGroupKeyField(f) : f;
      return f.type === 'number' && f.role !== 'measure' ? asAggregateField(f) : f;
    });
  }

  // A grouped result's dates, so an interval can be checked against the values themselves.
  if (groupKey.length > 0) {
    fields = fields.map((f) => {
      const acc = walk.fields.get(f.path);
      if (f.role !== 'time' || !acc) return f;
      const range =
        f.epochUnit === 'seconds'
          ? acc.epochSeconds
          : f.epochUnit === 'milliseconds'
            ? acc.epochMillis
            : acc.dates;
      if (range.values.size > PROFILE_LIMITS.preAggregatedRows) return f;
      return { ...f, distinctDates: [...range.values].sort((a, b) => a - b) };
    });
  }

  const hasTime = fields.some((f) => f.role === 'time' && f.distinctCount >= 2);
  const hasSeries = fields.some(
    (f) => f.role === 'dimension' && f.distinctCount >= 2 && f.distinctCount <= 8
  );
  const hasMeasure = fields.some((f) => f.role === 'measure');

  return {
    rowCount: rows.length,
    sampleSize: sample.length,
    sampled: sample.length < rows.length,
    pathsCapped: walk.capped,
    fields,
    preAggregated: groupKey.length > 0,
    groupKey,
    longForm: hasTime && hasSeries && hasMeasure,
    correlations: correlate(fields, sample)
  };
}
