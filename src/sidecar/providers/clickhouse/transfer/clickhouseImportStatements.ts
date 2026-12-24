/**
 * ClickHouse's statements and body of an Import into Table batch. Pure, so the unit tests need no
 * server.
 *
 * - The review plans one row of NULLs, `INSERT INTO `db`.`t` (cols) VALUES (NULL, ...)`, or the
 *   TRUNCATE of Clear table, then insert. The classifier refuses `INSERT ... FORMAT`, so a batch's
 *   own statement, `INSERT INTO `db`.`t` (cols) FORMAT TabSeparated`, is built from the same parts
 *   and goes in the URL with the rows as the body (`clickhouseHttp.ts`).
 * - Each value is checked by its column's type text before anything is sent, so a bad row is
 *   refused with its line and nothing changes. A value the server would store changed with no
 *   error is refused too: a time out of its range, a float that overflows or underflows. An
 *   Array, Map, Tuple, Variant, Dynamic or geo column is refused: the server reads such a field
 *   with its own quoted-text rules, so a backslash in it is doubled.
 * - The body is TabSeparated: the escapes ClickHouse reads, `\N` for NULL, one `\n` a row.
 */

import { isIPv6 } from 'node:net';
import type { WriteStrategy } from '@shared/dataTransfer';
import { clickhouseUnescape } from '@shared/providers/clickhouse/clickhouseEnum';
import { quoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import { SQL_IMPORT_MAX_CELL_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  CLICKHOUSE_UPSERT_TEXT,
  plainCell,
  type SqlImportCell,
  type SqlImportColumn
} from '@shared/providers/sql/sqlTableImport';
import { timeRangeRefusal, zoneOfType } from '../writes/clickhouseTimeRange';

/** One column as `system.columns` gives it. */
export interface ChImportColumn {
  name: string;
  /** The full type text, such as `LowCardinality(Nullable(String))`. */
  type: string;
  /** `DEFAULT`, `MATERIALIZED`, `ALIAS`, `EPHEMERAL` or empty. */
  defaultKind: string;
  /** A column of the sorting key. */
  inKey: boolean;
}

/** The table an import writes, as the writer read it. */
export interface ChImportEngine {
  database: string;
  name: string;
  engine: string;
  /** The sorting key's column names, in key order. */
  sortingKey: string[];
  columns: ChImportColumn[];
  fingerprint: string;
  /** The session's time zone, `timezone()`: the zone of a DateTime type with none. */
  timezone: string;
  /** The materialized views that read the table: each adds to the server's row count. */
  views: number;
  /** The table has a TTL: the server can drop rows past it at the insert. */
  ttl?: true;
}

/** The engines an import writes: they keep their own data and answer after it is stored. */
export const IMPORT_ENGINES = /MergeTree$|^(?:Memory|Log|TinyLog|StripeLog)$/;

/** `inner` of `Wrapper(inner)`, or null. */
function inner(type: string, wrapper: string): string | null {
  return type.startsWith(`${wrapper}(`) && type.endsWith(')')
    ? type.slice(wrapper.length + 1, -1).trim()
    : null;
}

/** The place of the first comma at the top level of a type's arguments, or -1. */
function topComma(text: string): number {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '\\') i++;
      else if (char === "'") quoted = false;
    } else if (char === "'") quoted = true;
    else if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === ',' && depth === 0) return i;
  }
  return -1;
}

/** The value type under `Nullable`, `LowCardinality` and `SimpleAggregateFunction(fn, T)`. */
export function unwrapType(type: string): string {
  let text = type.trim();
  for (;;) {
    const next = inner(text, 'LowCardinality') ?? inner(text, 'Nullable');
    if (next !== null) {
      text = next;
      continue;
    }
    const simple = inner(text, 'SimpleAggregateFunction');
    const comma = simple === null ? -1 : topComma(simple);
    if (simple !== null && comma >= 0) {
      text = simple.slice(comma + 1).trim();
      continue;
    }
    return text;
  }
}

/** Whether the column takes NULL: `Nullable(...)`, also inside `LowCardinality(...)`. */
export function isNullableType(type: string): boolean {
  const text = type.trim();
  return (inner(text, 'LowCardinality') ?? text).startsWith('Nullable(');
}

/** Why the import cannot write a column, or null. */
function columnRefusal(column: ChImportColumn): string | null {
  const kind = column.defaultKind.toUpperCase();
  if (kind === 'MATERIALIZED' || kind === 'ALIAS' || kind === 'EPHEMERAL') {
    return `${column.name} is a ${kind} column: the server computes it.`;
  }
  const type = unwrapType(column.type);
  if (type.startsWith('AggregateFunction(')) {
    return `${column.name} holds aggregate states, which a file cannot give.`;
  }
  if (NESTED_TYPE.test(type)) {
    return `${column.name} has the type ${type.replace(/\(.*$/s, '')}, which the import cannot write exactly.`;
  }
  return null;
}

/**
 * The types whose field the server reads with its own rules, not as a TabSeparated field: in an
 * Array, a Map or a Tuple a backslash is doubled and an integer wraps; a JSON value loses a null
 * member, splits a dotted key and casts a typed path with no error. The import refuses their
 * columns.
 */
const NESTED_TYPE =
  /^(?:Array|Map|Tuple|Nested|Variant|JSON|Object)\(|^(?:Dynamic|JSON|Point|Ring|LineString|MultiLineString|Polygon|MultiPolygon)(?:\(|$)/;

/** A type (unwrapped) whose field the server reads with its own rules: no exact write. */
export const isNestedType = (type: string) => NESTED_TYPE.test(type);

/** The columns as the window's map offers them. */
export function importColumnsOf(engine: ChImportEngine): SqlImportColumn[] {
  return engine.columns.map((column) => ({
    name: column.name,
    type: column.type,
    nullable: isNullableType(column.type),
    hasDefault: column.defaultKind.toUpperCase() === 'DEFAULT',
    inKey: column.inKey,
    refusal: columnRefusal(column)
  }));
}

const tableOf = (engine: Pick<ChImportEngine, 'database' | 'name'>) =>
  `${quoteClickhouseIdentifier(engine.database)}.${quoteClickhouseIdentifier(engine.name)}`;

const namesOf = (columns: readonly string[]) => columns.map(quoteClickhouseIdentifier).join(', ');

/** Clear table, then insert's first request. */
export function clearStatementOf(engine: Pick<ChImportEngine, 'database' | 'name'>): string {
  return `TRUNCATE TABLE ${tableOf(engine)}`;
}

/** The statement a batch sends in the URL; the rows are the body. */
export function insertStatementOf(
  engine: Pick<ChImportEngine, 'database' | 'name'>,
  columns: readonly string[]
): string {
  return `INSERT INTO ${tableOf(engine)} (${namesOf(columns)}) FORMAT TabSeparated`;
}

/**
 * The statement the review plans: one row of NULLs into the mapped columns, or the TRUNCATE. An
 * upsert is refused: ClickHouse has none.
 */
export function reviewStatementOf(
  engine: Pick<ChImportEngine, 'database' | 'name'>,
  columns: readonly string[],
  strategy: WriteStrategy
): string {
  if (strategy === 'upsert') throw new Error(CLICKHOUSE_UPSERT_TEXT);
  if (strategy === 'drop-insert') return clearStatementOf(engine);
  const nulls = columns.map(() => 'NULL').join(', ');
  return `INSERT INTO ${tableOf(engine)} (${namesOf(columns)}) VALUES (${nulls})`;
}

const ESCAPES: Record<string, string> = {
  '\\': '\\\\',
  '\t': '\\t',
  '\n': '\\n',
  '\r': '\\r',
  '\0': '\\0',
  '\b': '\\b',
  '\f': '\\f'
};

/** One TabSeparated field: the escapes ClickHouse reads, so the text stays one value. */
export function tsvField(text: string): string {
  return text.replace(/[\\\t\n\r\0\b\f]/g, (char) => ESCAPES[char] ?? char);
}

/** A lone UTF-16 surrogate: the encoder would change it to U+FFFD with no word. */
export const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const INTEGER_TYPE = /^(U?)Int(8|16|32|64|128|256)$/;
const FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const FLOAT_SPECIAL = /^(?:[+-]?(?:inf|infinity)|nan)$/i;
const DECIMAL_TEXT = /^[+-]?(\d+)(?:\.(\d+))?$/;
const DECIMAL_SIZES: Record<string, number> = {
  Decimal32: 9,
  Decimal64: 18,
  Decimal128: 38,
  Decimal256: 76
};
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** An IPv4 address. The server refuses a part with a leading zero (`010`), so this does too. */
const IPV4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;
/** A whole number with no leading zero: the server refuses `007`. */
const WHOLE = /^-?(?:0|[1-9]\d*)$/;
const BFLOAT16_MAX = 3.3895313892515355e38;
/** A Time: up to 999 hours either way, with `precision` digits after the second. */
const TIME = /^-?(\d{1,3}):([0-5]\d):([0-5]\d)(?:\.(\d+))?$/;

/** Whether `y-m-d` is a day of the calendar. */
function realDay(y: number, m: number, d: number): boolean {
  const day = new Date(Date.UTC(y, m - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
}

/** Why `text` is not a date in `[from, to]`, or null. */
function dateRefusal(name: string, text: string, from: string, to: string): string | null {
  const match = DATE.exec(text);
  if (!match || !realDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
    return `${name} needs a date, as 2026-10-25.`;
  }
  return text < from || text > to ? `${name} needs a date from ${from} to ${to}.` : null;
}

/**
 * Why `text` is not a DateTime (`precision` digits after the second at most), or null. With a
 * `zone`, a time out of the type's range in that zone is refused too; `wide` is a DateTime64.
 */
function dateTimeRefusal(
  name: string,
  text: string,
  precision: number,
  zone: string | null,
  wide: boolean
): string | null {
  const shape =
    precision === 0
      ? `${name} needs a date and time, as 2026-10-25 14:30:00.`
      : `${name} needs a date and time, as 2026-10-25 14:30:00.${'1'.repeat(precision)}.`;
  const match = DATE_TIME.exec(text);
  if (!match) return shape;
  const [, y, mo, d, h, mi, s, fraction] = match;
  if (!realDay(Number(y), Number(mo), Number(d))) return shape;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return shape;
  if (fraction !== undefined && fraction.length > precision) return shape;
  if (zone === null) return null;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  return timeRangeRefusal(name, wall, zone, wide ? precision : null);
}

/** A float's text whose number is not 0: a digit other than 0 before the exponent. */
const NON_ZERO = /^[^eE]*[1-9]/;

/** Why a float text is stored changed: over the type's range, or a non-zero value that is 0. */
function floatRefusal(name: string, type: string, text: string): string | null {
  if (FLOAT_SPECIAL.test(text)) return null;
  if (!FLOAT.test(text)) return `${name} needs a number.`;
  const value = Number(text);
  const stored = type === 'Float64' ? value : Math.fround(value);
  // Float32 keeps what rounds to a finite float, `3.4028235e38` (the server's own text of its
  // maximum) too.
  if (!Number.isFinite(stored) || (type === 'BFloat16' && Math.abs(value) > BFLOAT16_MAX)) {
    return `${name} is too large for ${type}.`;
  }
  if (stored === 0 && NON_ZERO.test(text)) {
    return `${name} is too small for ${type}: it would be stored as 0.`;
  }
  return null;
}

/** The names and values of an `Enum8('a' = 1, ...)` type, or null when its text does not parse. */
function enumMembers(type: string): { names: Set<string>; values: Set<string> } | null {
  const body = inner(type, 'Enum8') ?? inner(type, 'Enum16') ?? inner(type, 'Enum');
  if (body === null) return null;
  const names = new Set<string>();
  const values = new Set<string>();
  for (const match of body.matchAll(/'((?:[^'\\]|\\.)*)'\s*=\s*(-?\d+)/gs)) {
    // The label as the server reads it: `\n` is a line break.
    names.add(clickhouseUnescape(match[1] ?? ''));
    values.add(String(Number(match[2])));
  }
  return names.size === 0 ? null : { names, values };
}

/**
 * Why `text` cannot be a value of `type` (unwrapped), or null; null for a type left to the server.
 * With `sessionZone`, a time is checked against its type's range in its zone: the type's own, or
 * the session's.
 */
export function textRefusal(
  name: string,
  type: string,
  text: string,
  sessionZone?: string
): string | null {
  const integer = INTEGER_TYPE.exec(type);
  if (integer) {
    const unsigned = integer[1] === 'U';
    const bits = BigInt(integer[2] as string);
    if (!/^-?\d+$/.test(text) || (unsigned && text.startsWith('-'))) {
      return `${name} needs a whole number${unsigned ? ' of 0 or more' : ''}.`;
    }
    if (!WHOLE.test(text)) return `${name} needs a whole number with no leading zero.`;
    const value = BigInt(text);
    const min = unsigned ? 0n : -(2n ** (bits - 1n));
    const max = unsigned ? 2n ** bits - 1n : 2n ** (bits - 1n) - 1n;
    return value < min || value > max
      ? `${name} needs a whole number from ${min} to ${max}.`
      : null;
  }
  if (type === 'Float32' || type === 'Float64' || type === 'BFloat16') {
    return floatRefusal(name, type, text);
  }
  const decimal = /^Decimal(\d*)\((\d+)(?:,\s*(\d+))?\)$/.exec(type);
  if (decimal) {
    const sized = decimal[1] ? `Decimal${decimal[1]}` : null;
    const precision = sized ? (DECIMAL_SIZES[sized] ?? 76) : Number(decimal[2]);
    const scale = sized ? Number(decimal[2]) : Number(decimal[3] ?? 0);
    const match = DECIMAL_TEXT.exec(text);
    if (!match) return `${name} needs a number, as 12.50.`;
    const whole = (match[1] ?? '').replace(/^0+(?=\d)/, '');
    const fraction = match[2] ?? '';
    // The server cuts extra fraction digits with no error, so the import refuses them.
    if (fraction.length > scale) return `${name} takes ${scale} digits after the point.`;
    if (whole !== '0' && whole.length > precision - scale) {
      return `${name} takes ${precision - scale} digits before the point.`;
    }
    return null;
  }
  if (type === 'Bool')
    return /^(?:true|false|0|1)$/i.test(text) ? null : `${name} needs true or false.`;
  const fixed = /^FixedString\((\d+)\)$/.exec(type);
  if (fixed) {
    const size = Number(fixed[1]);
    return Buffer.byteLength(text, 'utf8') > size ? `${name} takes ${size} bytes at most.` : null;
  }
  if (type === 'Date') return dateRefusal(name, text, '1970-01-01', '2149-06-06');
  if (type === 'Date32') return dateRefusal(name, text, '1900-01-01', '2299-12-31');
  const zone = sessionZone === undefined ? null : (zoneOfType(type) ?? sessionZone);
  if (type === 'DateTime' || /^DateTime\('/.test(type)) {
    return dateTimeRefusal(name, text, 0, zone, false);
  }
  const dateTime64 = /^DateTime64\((\d+)/.exec(type);
  if (dateTime64) return dateTimeRefusal(name, text, Number(dateTime64[1]), zone, true);
  const time = /^Time(?:64\((\d+)\))?$/.exec(type);
  if (time) {
    const precision = Number(time[1] ?? 0);
    const fraction = TIME.exec(text)?.[4];
    return TIME.test(text) && (fraction === undefined || fraction.length <= precision)
      ? null
      : `${name} needs a time of day, as 14:30:00${precision > 0 ? `.${'1'.repeat(precision)}` : ''}.`;
  }
  if (type === 'UUID') return UUID.test(text) ? null : `${name} needs a UUID.`;
  if (type === 'IPv4') {
    const parts = IPV4.exec(text);
    return parts?.slice(1).every((part) => Number(part) <= 255)
      ? null
      : `${name} needs an IPv4 address.`;
  }
  // Node takes a zone (`fe80::1%eth0`); the server does not.
  if (type === 'IPv6') {
    return isIPv6(text) && !text.includes('%') ? null : `${name} needs an IPv6 address.`;
  }
  if (type.startsWith('Enum')) {
    const members = enumMembers(type);
    if (members === null) return null;
    return members.names.has(text) || members.values.has(text)
      ? null
      : `${name} needs one of its names: ${[...members.names].join(', ')}.`;
  }
  return null;
}

/** Why `cell` cannot be `column`'s value, or null; a time is read in `sessionZone`. */
export function cellRefusal(
  column: ChImportColumn,
  value: SqlImportCell,
  sessionZone?: string
): string | null {
  const { name } = column;
  // A JSON file's string is text here: ClickHouse imports no JSON column.
  const cell = plainCell(value);
  if (cell === null) {
    // The server's default would store 0 or '' with no word (input_format_null_as_default).
    return isNullableType(column.type) ? null : `${name} is not Nullable, so it cannot be empty.`;
  }
  const type = unwrapType(column.type);
  if (typeof cell === 'object') return `${name} needs one value, not an object or a list.`;
  if (Buffer.byteLength(cell, 'utf8') > SQL_IMPORT_MAX_CELL_BYTES) {
    return `${name} has a value over 1 MiB.`;
  }
  if (LONE_SURROGATE.test(cell)) return `${name} has text that is not valid Unicode.`;
  return textRefusal(name, type, cell, sessionZone);
}

/**
 * The batch's TabSeparated body in UTF-8, or the first row a value check refuses. Every value is
 * checked before any byte is built, so a refused batch sends nothing.
 */
export function tsvBody(
  columns: readonly ChImportColumn[],
  rows: readonly (readonly SqlImportCell[])[],
  sessionZone?: string
): { ok: true; body: Uint8Array } | { ok: false; rowIndex: number; message: string } {
  const lines: string[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? [];
    const fields: string[] = [];
    for (let at = 0; at < columns.length; at++) {
      const column = columns[at] as ChImportColumn;
      const cell = plainCell(row[at] ?? null);
      const refusal = cellRefusal(column, cell, sessionZone);
      if (refusal !== null) return { ok: false, rowIndex, message: refusal };
      fields.push(cell === null || typeof cell === 'object' ? '\\N' : tsvField(cell));
    }
    lines.push(`${fields.join('\t')}\n`);
  }
  return { ok: true, body: new TextEncoder().encode(lines.join('')) };
}

/** The import columns of `names`, in their order. */
export function columnsOf(engine: ChImportEngine, names: readonly string[]): ChImportColumn[] {
  const byName = new Map(engine.columns.map((column) => [column.name, column]));
  return names.map((name) => {
    const column = byName.get(name);
    if (!column) throw new Error(`The table has no column ${name}.`);
    return column;
  });
}

/** The 0-based row a ClickHouse parse error names (`(at row N)`), within the batch, or undefined. */
export function rowOfServerError(message: string, rows: number): number | undefined {
  const match = /\(at row (\d+)\)/.exec(message);
  if (!match) return undefined;
  const row = Number(match[1]);
  return row >= 1 && row <= rows ? row - 1 : undefined;
}
