/**
 * The condition click-to-filter writes for a cell: the cell's exact text as the engine's literal,
 * so no digit is lost. Pure. NULL gives `IS NULL` and `IS NOT NULL`; other values `=` and `<>`
 * (which drops NULL rows, as SQL does). A cut value, one over `FILTER_VALUE_MAX` characters, or a
 * lone surrogate cannot filter.
 * - PostgreSQL: integers and decimals bare; floats quoted (a bare `0.1` is numeric and would not
 *   equal a `real` 0.1); booleans `true` or `false`; everything else quoted, as an `E''` string
 *   when it holds a backslash so it reads the same under either `standard_conforming_strings`.
 *   `json`, `xml` and geometry compare `expr::text`.
 * - ClickHouse: 8 to 64-bit integers and finite Float64 bare; wider integers, Float32, Decimal,
 *   UUID, IPv4, IPv6, Enum and Time as `CAST('text' AS type)`; Date via `toDate`; DateTime and
 *   DateTime64 compared as text in the column's zone (`toString`), since a repeated clock hour
 *   makes one text two instants; strings with ClickHouse escapes. NaN, infinities, `\x` byte
 *   strings and complex types cannot filter.
 * - SQLite: plain numbers bare unless the column is TEXT; others string literals with `'` doubled;
 *   affinity converts. Parameters bind the cell's text by the same rule.
 */

import { sqliteLiteral } from '../sqlite/sqliteQuote';
import { isBytesCell, type SqlCell, type SqlColumn } from './sqlResult';

/** The longest value text a filter writes into a query. */
export const FILTER_VALUE_MAX = 8192;

export const CUT_FILTER_TEXT = 'This value is cut, so it cannot filter.';
export const LONG_FILTER_TEXT = 'This value is too long to write in the query.';
export const TYPE_FILTER_TEXT = 'A value of this type cannot be written as a filter yet.';
export const NAN_FILTER_TEXT = 'NaN and Infinity cannot be matched by a value.';
export const BYTES_FILTER_TEXT =
  'This value is shown as bytes, which may also be its text, so it cannot filter.';
/** A cell of bytes that are not UTF-8 text. */
export const RAW_BYTES_FILTER_TEXT =
  'This value is bytes that are not UTF-8 text, so it cannot filter.';

export type FilterOperator = 'filter' | 'exclude';

/** The engine whose rules a filter's literal and parameter follow. */
export type FilterEngine = 'postgresql' | 'clickhouse' | 'sqlite';

/** A number SQLite reads as it is written: `10`, `-2.5`, not `007` or `1e3`. */
const SQLITE_PLAIN_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

/**
 * A SQLite literal of `text`: a plain number as it is, else a string literal (`'` doubled, a
 * backslash as it is). The column's affinity converts the value, so `42` finds the text '42' in a
 * TEXT column and `'42'` the integer in an INTEGER column. Null for a text with a NUL.
 */
function sqliteValueLiteral(column: Pick<SqlColumn, 'category'>, text: string): string | null {
  if (column.category !== 'text' && SQLITE_PLAIN_NUMBER.test(text)) return text;
  return sqliteLiteral(text);
}

export type FilterCondition =
  { ok: true; condition: (expr: string) => string } | { ok: false; reason: string };

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function postgresqlStringLiteral(text: string): string {
  const quoted = text.replace(/'/g, "''");
  return text.includes('\\') ? `E'${quoted.replace(/\\/g, '\\\\')}'` : `'${quoted}'`;
}

const CLICKHOUSE_ESCAPES: Record<string, string> = {
  '\\': '\\\\',
  "'": "\\'",
  '\0': '\\0',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f'
};

/** A ClickHouse string literal of `text`, as the grid's statements write one. */
export function clickhouseStringLiteral(text: string): string {
  return `'${text.replace(/[\\'\0\n\r\t\b\f]/g, (char) => CLICKHOUSE_ESCAPES[char] ?? char)}'`;
}

/** A ClickHouse type without its Nullable and LowCardinality wrappers. */
export function clickhouseBaseType(type: string): string {
  let base = type.trim();
  for (;;) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(base);
    if (!match) return base;
    base = (match[1] as string).trim();
  }
}

/** The literal of a PostgreSQL value, and the left side's form (`expr` or `expr::text`). */
function postgresqlLiteral(column: Pick<SqlColumn, 'category' | 'typeName'>, text: string) {
  const type = column.typeName.toLowerCase();
  if (column.category === 'integer' || column.category === 'decimal') {
    return /^-?\d+(?:\.\d+)?$/.test(text)
      ? { left: (e: string) => e, literal: text }
      : { left: (e: string) => e, literal: postgresqlStringLiteral(text) };
  }
  if (column.category === 'boolean') {
    return { left: (e: string) => e, literal: text === 't' || text === 'true' ? 'true' : 'false' };
  }
  if (/^(json|xml|point|line|lseg|box|path|polygon|circle)$/.test(type)) {
    return { left: (e: string) => `${e}::text`, literal: postgresqlStringLiteral(text) };
  }
  // An array of such a type has no equality either.
  if (/^_(json|xml|point|line|lseg|box|path|polygon|circle)$/.test(type)) return null;
  return { left: (e: string) => e, literal: postgresqlStringLiteral(text) };
}

/** The literal of a ClickHouse value of type `type`, or a refusal. */
function clickhouseLiteral(
  column: Pick<SqlColumn, 'typeName' | 'timeZone'>,
  text: string
): { literal: string; left?: (expr: string) => string } | { reason: string } {
  const type = clickhouseBaseType(column.typeName);
  const cast = () => `CAST(${clickhouseStringLiteral(text)} AS ${type})`;
  if (/^U?Int(?:8|16|32|64)$/.test(type)) return { literal: text };
  if (/^U?Int(?:128|256)$/.test(type)) return { literal: cast() };
  if (/^Float(?:32|64)$/.test(type)) {
    if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return { reason: NAN_FILTER_TEXT };
    return { literal: type === 'Float64' ? text : cast() };
  }
  if (type === 'Bool') return { literal: text === 'true' || text === '1' ? 'true' : 'false' };
  if (type === 'String' || /^FixedString\(\d+\)$/.test(type)) {
    // Bytes that are not UTF-8 show as `\x` hex, which a text may also be (clickhouseCellText).
    if (/^\\x(?:[0-9a-f]{2})+$/.test(text)) return { reason: BYTES_FILTER_TEXT };
    return { literal: clickhouseStringLiteral(text) };
  }
  if (type === 'Date') return { literal: `toDate(${clickhouseStringLiteral(text)})` };
  if (type === 'Date32') return { literal: `toDate32(${clickhouseStringLiteral(text)})` };
  // A time compares as its text in the column's zone: in the hour a clock repeats, one text is two
  // instants, and the result shows both rows with that text.
  if (/^DateTime(?:\(.*\))?$/s.test(type) || /^DateTime64\(/.test(type)) {
    return { literal: clickhouseStringLiteral(text), left: (e: string) => `toString(${e})` };
  }
  if (/^(?:Decimal\d*\(.*\)|UUID|IPv4|IPv6|Enum(?:8|16)?\(.*\)|Time|Time64\(.*\))$/s.test(type)) {
    return { literal: cast() };
  }
  return { reason: TYPE_FILTER_TEXT };
}

/**
 * A condition with a query parameter in place of the literal: the left side and the comparison as
 * `filterCondition` writes them, the cell's text as the value, and on ClickHouse the placeholder's
 * type. None where the literal rules refuse, for NULL (IS NULL takes no value), and for a value the
 * strip cannot hold (a line break): the filter then writes the literal.
 */
export interface FilterParameter {
  condition(expr: string, placeholder: string): string;
  /** The value the strip holds: the cell's text, a boolean as `true` or `false`. */
  value: string;
  /** ClickHouse: the type of `{name:Type}`. */
  type: string;
}

export function filterParameter(
  cell: SqlCell,
  column: Pick<SqlColumn, 'category' | 'typeName' | 'timeZone'>,
  operator: FilterOperator,
  dialect: FilterEngine
): FilterParameter | null {
  if (typeof cell !== 'string' || /[\r\n]/.test(cell)) return null;
  if (cell.length > FILTER_VALUE_MAX || LONE_SURROGATE.test(cell)) return null;
  const compare = operator === 'filter' ? '=' : '<>';
  if (dialect === 'sqlite') {
    // SQLite binds a plain number as a number and other text as TEXT (`sqliteBoundValue`), and
    // the column's affinity converts it, as in the literal.
    if (cell.includes('\u0000')) return null;
    return {
      condition: (expr, placeholder) => `${expr} ${compare} ${placeholder}`,
      value: cell,
      type: ''
    };
  }
  if (dialect === 'postgresql') {
    const written = postgresqlLiteral(column, cell);
    if (!written) return null;
    const value =
      column.category === 'boolean' ? (cell === 't' || cell === 'true' ? 'true' : 'false') : cell;
    // PostgreSQL infers the type of `$n` from the left side.
    return {
      condition: (expr, placeholder) => `${written.left(expr)} ${compare} ${placeholder}`,
      value,
      type: ''
    };
  }
  const written = clickhouseLiteral(column, cell);
  if ('reason' in written) return null;
  const base = clickhouseBaseType(column.typeName);
  const asText = written.left !== undefined;
  const left = written.left ?? ((expr: string) => expr);
  return {
    condition: (expr, placeholder) => `${left(expr)} ${compare} ${placeholder}`,
    value: base === 'Bool' ? (cell === 'true' || cell === '1' ? 'true' : 'false') : cell,
    // A time compares as its text (`toString`), so its value is a String.
    type: asText ? 'String' : base
  };
}

/** The condition that keeps (or leaves out) the rows whose column holds `cell`. */
export function filterCondition(
  cell: SqlCell,
  column: Pick<SqlColumn, 'category' | 'typeName' | 'timeZone'>,
  operator: FilterOperator,
  dialect: FilterEngine
): FilterCondition {
  if (cell === null) {
    const test = operator === 'filter' ? 'IS NULL' : 'IS NOT NULL';
    return { ok: true, condition: (expr) => `${expr} ${test}` };
  }
  if (isBytesCell(cell)) return { ok: false, reason: RAW_BYTES_FILTER_TEXT };
  if (typeof cell !== 'string') return { ok: false, reason: CUT_FILTER_TEXT };
  if (cell.length > FILTER_VALUE_MAX) return { ok: false, reason: LONG_FILTER_TEXT };
  if (LONE_SURROGATE.test(cell)) return { ok: false, reason: TYPE_FILTER_TEXT };
  const compare = operator === 'filter' ? '=' : '<>';
  if (dialect === 'sqlite') {
    const literal = sqliteValueLiteral(column, cell);
    if (literal === null) return { ok: false, reason: TYPE_FILTER_TEXT };
    return { ok: true, condition: (expr) => `${expr} ${compare} ${literal}` };
  }
  if (dialect === 'postgresql') {
    const written = postgresqlLiteral(column, cell);
    if (!written) return { ok: false, reason: TYPE_FILTER_TEXT };
    const { left, literal } = written;
    return { ok: true, condition: (expr) => `${left(expr)} ${compare} ${literal}` };
  }
  const written = clickhouseLiteral(column, cell);
  if ('reason' in written) return { ok: false, reason: written.reason };
  const left = written.left ?? ((expr: string) => expr);
  return { ok: true, condition: (expr) => `${left(expr)} ${compare} ${written.literal}` };
}
