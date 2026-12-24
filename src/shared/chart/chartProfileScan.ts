/**
 * The pass over a result's sample for the result profile (`chartProfile.ts`). Pure.
 *
 * `scanSample` walks each sampled row once. It counts, per field path, the kinds of value, the
 * distinct labels, the number and date ranges, the label lengths and the order of the values.
 * `chartProfile.ts` turns the counts into a field's type and role.
 */
import { envelopeToNumber, extractRawValue, isExtendedJsonWrapper } from './chartValueRead';

export const PROFILE_LIMITS = {
  /** A result of up to this many rows is read whole. */
  wholeRows: 5_000,
  /** A larger result is read as its first rows, then an even stride over the rest. */
  headRows: 2_000,
  sampleRows: 5_000,
  /** The profile records at most this many field paths. */
  paths: 200,
  /** It records a path of at most this many segments; a deeper object is one `object` value. */
  depth: 6,
  /** A result of more rows than this is never read as pre-aggregated. */
  preAggregatedRows: 1_000
} as const;

/** The kinds a value can have. `null` covers a null and a missing value. */
export type ValueKind =
  'number' | 'numericText' | 'boolean' | 'date' | 'string' | 'object' | 'array' | 'null';

/** A column type a SQL result declares. The profile takes it as given. */
export type ColumnType = 'number' | 'date' | 'boolean' | 'string';

/**
 * An ISO 8601 date: `YYYY-MM-DD`, then optionally a time after `T` or a space, with seconds,
 * a fraction and a zone (`Z`, `+hh`, `+hhmm` or `+hh:mm`) each optional.
 */
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

/**
 * The epoch milliseconds of an ISO date, or `undefined`. A date or a time with no zone is local
 * time, because the chart's date buckets are local: "2026-01-01" is the local day in every zone.
 * The profile and the chart both read ISO text with this function (`parseDate` in the renderer).
 */
export function parseIsoDate(text: string): number | undefined {
  const m = ISO_DATE.exec(text);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4] ?? 0);
  const minute = Number(m[5] ?? 0);
  const second = Number(m[6] ?? 0);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  const millis = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3));
  const zone = m[8];
  if (!zone) {
    // `setFullYear` and not the constructor, which reads a year below 100 as 19xx.
    const local = new Date(2000, 0, 1);
    local.setFullYear(year, month - 1, day);
    // A date that rolled over, such as 31 February, is not a date.
    if (local.getDate() !== day) return undefined;
    local.setHours(hour, minute, second, millis);
    return local.getTime();
  }
  const utc = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  // `Date.UTC` rolls 31 February over to March; a date that rolled over is not a date.
  if (new Date(utc).getUTCDate() !== day) return undefined;
  if (zone === 'Z') return utc;
  const sign = zone.startsWith('-') ? -1 : 1;
  const digits = zone.slice(1).replace(':', '');
  const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0);
  return utc - sign * offset * 60_000;
}

/** A number as text with no leading zero, no plus and no space. A ZIP code `02134` fails. */
export const CANONICAL_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The epoch ranges a date can sit in, about 1999-10 to 2099-12. */
const EPOCH_SECONDS: readonly [number, number] = [9.4e8, 4.1e9];
const EPOCH_MILLIS: readonly [number, number] = [9.4e11, 4.1e12];

/** The words of a name's last segment, lower case: `p95LatencyMs` is `p95`, `latency`, `ms`. */
export function nameWords(path: string): string[] {
  const last = path.slice(path.lastIndexOf('.') + 1);
  return last
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * The name reads as a time: its last word is `ts`, `time`, `date`, `datetime`, `timestamp` or
 * `at`. So `createdAt`, `signup_at`, `event_ts`, `startTime` and `timestamp` pass, and `format`,
 * `uptime` and `chat` do not. A name alone never makes a date: it only lets a number in the
 * epoch range read as one.
 */
export const TIME_WORDS: ReadonlySet<string> = new Set([
  'ts',
  'time',
  'date',
  'datetime',
  'timestamp',
  'at'
]);
/** The name reads as an identifier: its last word is `id`, `uuid` or `guid` (`_id`, `userId`). */
export const ID_WORDS: ReadonlySet<string> = new Set(['id', 'uuid', 'guid']);
/** A measure is a rate when a word of its name is one of these, or its last word is `ms`. */
export const RATE_WORDS: ReadonlySet<string> = new Set([
  'rate',
  'ratio',
  'pct',
  'percent',
  'percentage',
  'avg',
  'average',
  'mean',
  'score',
  'rating',
  'latency',
  'duration',
  'temp',
  'temperature'
]);
/**
 * The name says the field is an amount. `value` is here because a key and value table names its
 * number column so: a Redis `HGETALL` reply as `redisChart.ts` writes it, or a metrics table.
 */
export const AMOUNT_WORDS: ReadonlySet<string> = new Set([
  'total',
  'amount',
  'sum',
  'count',
  'revenue',
  'sales',
  'price',
  'cost',
  'qty',
  'quantity',
  'value'
]);

export interface NumberAcc {
  count: number;
  min: number;
  max: number;
  negative: boolean;
  whole: boolean;
  sumAbs: number;
}

const numberAcc = (): NumberAcc => ({
  count: 0,
  min: Number.POSITIVE_INFINITY,
  max: Number.NEGATIVE_INFINITY,
  negative: false,
  whole: true,
  sumAbs: 0
});

function addNumber(acc: NumberAcc, n: number): void {
  acc.count++;
  if (n < acc.min) acc.min = n;
  if (n > acc.max) acc.max = n;
  if (n < 0) acc.negative = true;
  if (!Number.isInteger(n)) acc.whole = false;
  acc.sumAbs += Math.abs(n);
}

export interface DateAcc {
  count: number;
  min: number;
  max: number;
  aligned: number;
  /**
   * The distinct dates, up to one more than a grouped result holds rows. The suggestion rules
   * check that no two of a grouped result's dates share a bucket.
   */
  values: Set<number>;
}

const dateAcc = (): DateAcc => ({
  count: 0,
  min: Number.POSITIVE_INFINITY,
  max: Number.NEGATIVE_INFINITY,
  aligned: 0,
  values: new Set()
});

function addDate(acc: DateAcc, ms: number): void {
  acc.count++;
  if (ms < acc.min) acc.min = ms;
  if (ms > acc.max) acc.max = ms;
  if (ms % 60_000 === 0) acc.aligned++;
  if (acc.values.size <= PROFILE_LIMITS.preAggregatedRows) acc.values.add(ms);
}

const LENGTH_BUCKETS = 256;

export interface FieldAcc {
  path: string;
  order: number;
  declared: ColumnType | undefined;
  /** Counts per kind; `null` and the nested objects are filled in at the end. */
  counts: Record<ValueKind, number>;
  numbers: NumberAcc;
  /** The strings that are canonical numbers: still `string` until the 98% test. */
  textNumbers: NumberAcc;
  dates: DateAcc;
  /** Number values in each epoch range, as dates. */
  epochSeconds: DateAcc;
  epochMillis: DateAcc;
  distinct: Set<string>;
  lengths: Uint32Array;
  labels: number;
  idShaped: number;
  previous: number | undefined;
  up: number;
  down: number;
  flat: number;
}

const newField = (path: string, order: number, declared: ColumnType | undefined): FieldAcc => ({
  path,
  order,
  declared,
  counts: {
    number: 0,
    numericText: 0,
    boolean: 0,
    date: 0,
    string: 0,
    object: 0,
    array: 0,
    null: 0
  },
  numbers: numberAcc(),
  textNumbers: numberAcc(),
  dates: dateAcc(),
  epochSeconds: dateAcc(),
  epochMillis: dateAcc(),
  distinct: new Set(),
  lengths: new Uint32Array(LENGTH_BUCKETS),
  labels: 0,
  idShaped: 0,
  previous: undefined,
  up: 0,
  down: 0,
  flat: 0
});

function addLabel(field: FieldAcc, label: string): void {
  field.labels++;
  field.lengths[Math.min(label.length, LENGTH_BUCKETS - 1)]! += 1;
  field.distinct.add(label);
}

/** One ordered value, for the monotonic share; a row with none leaves the run as it was. */
function addOrdered(field: FieldAcc, value: number): void {
  if (field.previous !== undefined) {
    if (value > field.previous) field.up++;
    else if (value < field.previous) field.down++;
    else field.flat++;
  }
  field.previous = value;
}

function addPlainNumber(field: FieldAcc, n: number): void {
  field.counts.number++;
  addNumber(field.numbers, n);
  if (n >= EPOCH_SECONDS[0] && n <= EPOCH_SECONDS[1]) addDate(field.epochSeconds, n * 1000);
  if (n >= EPOCH_MILLIS[0] && n <= EPOCH_MILLIS[1]) addDate(field.epochMillis, n);
  addOrdered(field, n);
}

function addDateValue(field: FieldAcc, ms: number | undefined, label: string): void {
  field.counts.date++;
  if (ms !== undefined) {
    addDate(field.dates, ms);
    addOrdered(field, ms);
  }
  addLabel(field, label);
}

function addString(field: FieldAcc, text: string, sniff: boolean): void {
  if (OBJECT_ID.test(text) || UUID.test(text)) field.idShaped++;
  if (sniff) {
    const ms = text.length >= 10 ? parseIsoDate(text) : undefined;
    if (ms !== undefined) {
      addDateValue(field, ms, text);
      return;
    }
    if (CANONICAL_NUMBER.test(text)) {
      const n = Number(text);
      if (Number.isFinite(n)) {
        addNumber(field.textNumbers, n);
        addOrdered(field, n);
      }
    }
  }
  field.counts.string++;
  addLabel(field, text);
}

/** The milliseconds of a `$date` value, or `undefined`. */
function wrappedDateMs(inner: unknown): number | undefined {
  if (typeof inner === 'string') return parseIsoDate(inner);
  if (isExtendedJsonWrapper(inner) && typeof inner['$numberLong'] === 'string') {
    const ms = Number(inner['$numberLong']);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

/** Record a wrapper (`{$…: …}`) by its key. A wrapper the chart cannot draw is an object. */
function observeWrapper(field: FieldAcc, value: Record<string, unknown>): void {
  const key = Object.keys(value)[0] as string;
  const inner = value[key];
  switch (key) {
    case '$date':
      addDateValue(field, wrappedDateMs(inner), String(extractRawValue(value)));
      return;
    case '$numberInt':
    case '$numberLong':
    case '$numberDouble':
    case '$numberDecimal': {
      const n = envelopeToNumber(value);
      // A non-finite double draws nothing, so it counts as no value.
      if (n === undefined) return;
      addPlainNumber(field, n);
      addLabel(field, String(extractRawValue(value)));
      return;
    }
    case '$oid':
    case '$uuid':
    case '$symbol':
      if (typeof inner === 'string') {
        addString(field, inner, false);
        return;
      }
      break;
    case '$binary':
      if ((inner as { subType?: unknown } | null)?.subType === '04') field.idShaped++;
      break;
    case '$undefined':
      return;
  }
  field.counts.object++;
}

/** Record a value of a field whose type the result declares: no sniffing. */
function observeDeclared(field: FieldAcc, value: unknown, declared: ColumnType): void {
  switch (declared) {
    case 'number': {
      const n = envelopeToNumber(value) ?? (typeof value === 'string' ? Number(value) : Number.NaN);
      if (!Number.isFinite(n)) return;
      addPlainNumber(field, n);
      addLabel(field, String(extractRawValue(value)));
      return;
    }
    case 'date': {
      const raw = extractRawValue(value);
      const ms =
        value instanceof Date
          ? value.getTime()
          : isExtendedJsonWrapper(value)
            ? wrappedDateMs(value['$date'])
            : typeof raw === 'string'
              ? parseIsoDate(raw)
              : undefined;
      addDateValue(field, ms, value instanceof Date ? value.toISOString() : String(raw));
      return;
    }
    case 'boolean':
      field.counts.boolean++;
      addLabel(field, String(extractRawValue(value)));
      return;
    case 'string':
      addString(field, String(extractRawValue(value)), false);
  }
}

/** Record one present value of a field. */
function observe(field: FieldAcc, value: unknown): void {
  if (value === null || value === undefined) return;
  if (field.declared) {
    observeDeclared(field, value, field.declared);
    return;
  }
  if (Array.isArray(value)) {
    field.counts.array++;
    return;
  }
  if (value instanceof Date) {
    addDateValue(field, value.getTime(), value.toISOString());
    return;
  }
  switch (typeof value) {
    case 'number':
      if (Number.isFinite(value)) {
        addPlainNumber(field, value);
        addLabel(field, String(value));
      }
      return;
    case 'boolean':
      field.counts.boolean++;
      addLabel(field, String(value));
      return;
    case 'string':
      addString(field, value, true);
      return;
    case 'object':
      if (isExtendedJsonWrapper(value)) observeWrapper(field, value);
      else field.counts.object++;
      return;
    default:
      field.counts.object++;
  }
}

/**
 * A key the chart can address as one path segment. The chart splits a path at a dot, and
 * `__proto__` is an object's prototype, not a field (`sqlChart.ts` keeps the same rule).
 */
const addressable = (key: string) => key !== '' && !key.includes('.') && key !== '__proto__';

/** An object the walk goes into: a plain object, not a wrapper, and not a `__type` record. */
const descends = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !isExtendedJsonWrapper(value) &&
  !('__type' in value);

/** The counts of a sample: one accumulator per field path, in column order. */
export interface Scan {
  fields: Map<string, FieldAcc>;
  /** How many rows hold an object that the walk went into, by path. */
  nested: Map<string, number>;
  /** The sample has more paths than the limit; the later ones have no accumulator. */
  capped: boolean;
}

interface Walk extends Scan {
  columnTypes: Readonly<Record<string, ColumnType>> | undefined;
}

function walkRow(walk: Walk, object: Record<string, unknown>, prefix: string, depth: number) {
  for (const key of Object.keys(object)) {
    if (!addressable(key)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const value = object[key];
    if (depth < PROFILE_LIMITS.depth && descends(value)) {
      walk.nested.set(path, (walk.nested.get(path) ?? 0) + 1);
      walkRow(walk, value, path, depth + 1);
      continue;
    }
    let field = walk.fields.get(path);
    if (!field) {
      if (walk.fields.size >= PROFILE_LIMITS.paths) {
        walk.capped = true;
        continue;
      }
      const declared =
        walk.columnTypes && Object.hasOwn(walk.columnTypes, path)
          ? walk.columnTypes[path]
          : undefined;
      field = newField(path, walk.fields.size, declared);
      walk.fields.set(path, field);
    }
    observe(field, value);
  }
}

/** The indices of the rows the profile reads: all of them, or the head and an even stride. */
export function sampleIndices(rowCount: number): number[] {
  if (rowCount <= PROFILE_LIMITS.wholeRows) return Array.from({ length: rowCount }, (_, i) => i);
  const head = PROFILE_LIMITS.headRows;
  const rest = PROFILE_LIMITS.sampleRows - head;
  const stride = (rowCount - head) / rest;
  const indices = Array.from({ length: head }, (_, i) => i);
  for (let i = 0; i < rest; i++) indices.push(head + Math.floor(i * stride));
  return indices;
}

/** The 90th percentile of the label lengths counted in `lengths`, `total` labels in all. */
export function percentile90(lengths: Uint32Array, total: number): number {
  if (total === 0) return 0;
  const target = Math.ceil(total * 0.9);
  let seen = 0;
  for (let length = 0; length < lengths.length - 1; length++) {
    seen += lengths[length] as number;
    if (seen >= target) return length;
  }
  // The last bucket holds every label of that length or longer.
  return lengths.length - 1;
}

/** The number of rows that hold a value: every kind but `null`. */
export function countPresent(counts: Record<ValueKind, number>): number {
  return (
    counts.number +
    counts.numericText +
    counts.boolean +
    counts.date +
    counts.string +
    counts.object +
    counts.array
  );
}

/** Walk each row of the sample once. A row that is not a plain object adds no field. */
export function scanSample(
  sample: readonly unknown[],
  columnTypes: Readonly<Record<string, ColumnType>> | undefined
): Scan {
  const walk: Walk = { fields: new Map(), nested: new Map(), capped: false, columnTypes };
  for (const row of sample) if (descends(row)) walkRow(walk, row, '', 1);
  return walk;
}
