/**
 * The rules of a PostgreSQL result grid. Pure: the grid's controller and the cases use it. A cell
 * is the server's exact text, SQL NULL, or a cut value; nothing here converts a value to a
 * JavaScript number or date, so no digit is lost.
 */

import { SQL_RESULT_CAP, SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  isWriteResult,
  type SqlCategory,
  type SqlCell,
  type SqlColumn,
  type SqlResult,
  type TabularSource,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { sqlResultJson } from '@shared/providers/sql/sqlResultExport';

export type SortDirection = 'asc' | 'desc';

export interface GridSort {
  columnId: string;
  direction: SortDirection;
}

/**
 * The text a cell shows and a search reads: the exact text, a cut value's prefix, or bytes that
 * are not UTF-8 as `\x` and their hex, which the cell marks as bytes.
 */
export function cellText(cell: SqlCell): string | null {
  if (cell === null) return null;
  if (typeof cell === 'string') return cell;
  return cell.kind === 'bytes' ? `\\x${cell.hex}` : cell.prefix;
}

/** How a column sorts: exact numbers for integers and decimals, else text order. */
export type SortOrder = 'number' | 'float' | 'text';

export function sortOrderOf(category: SqlCategory): SortOrder {
  if (category === 'integer' || category === 'decimal') return 'number';
  if (category === 'float') return 'float';
  return 'text';
}

/** The label a header shows for its order: `Loaded rows` is the scope, this the rule. */
export const SORT_ORDER_LABEL: Record<SortOrder, string> = {
  number: 'Exact number order',
  float: 'Number order',
  text: 'Text order'
};

/** A decimal text split into its sign, its integer digits and its fraction digits; else null. */
function decimalParts(text: string): { negative: boolean; int: string; frac: string } | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) return null;
  return {
    negative: match[1] === '-',
    int: (match[2] ?? '').replace(/^0+(?=\d)/, '').replace(/^0$/, '') || '',
    frac: (match[3] ?? '').replace(/0+$/, '')
  };
}

/** The place of a special value: -Infinity below every number, Infinity above, NaN above all. */
function specialRank(text: string): number {
  if (text === '-Infinity') return -1;
  if (text === 'Infinity') return 1;
  if (text === 'NaN') return 2;
  return 0;
}

/**
 * The exact order of two decimal texts, as PostgreSQL orders `numeric`: `-Infinity`, the numbers,
 * `Infinity`, then `NaN`.
 */
export function compareDecimalText(a: string, b: string): number {
  const rankA = specialRank(a);
  const rankB = specialRank(b);
  if (rankA !== 0 || rankB !== 0) return rankA === rankB ? 0 : rankA < rankB ? -1 : 1;
  const x = decimalParts(a);
  const y = decimalParts(b);
  if (!x || !y) return a < b ? -1 : a > b ? 1 : 0;
  const zeroX = x.int === '' && x.frac === '';
  const zeroY = y.int === '' && y.frac === '';
  const signX = zeroX ? 0 : x.negative ? -1 : 1;
  const signY = zeroY ? 0 : y.negative ? -1 : 1;
  if (signX !== signY) return signX < signY ? -1 : 1;
  if (signX === 0) return 0;
  let magnitude: number;
  if (x.int.length !== y.int.length) magnitude = x.int.length < y.int.length ? -1 : 1;
  else if (x.int !== y.int) magnitude = x.int < y.int ? -1 : 1;
  else {
    const width = Math.max(x.frac.length, y.frac.length);
    const fx = x.frac.padEnd(width, '0');
    const fy = y.frac.padEnd(width, '0');
    magnitude = fx === fy ? 0 : fx < fy ? -1 : 1;
  }
  return signX * magnitude;
}

/** Two float texts: `-Infinity`, the numbers, `Infinity`, then `NaN`, as PostgreSQL sorts them. */
function compareFloatText(a: string, b: string): number {
  const rankA = specialRank(a);
  const rankB = specialRank(b);
  if (rankA !== 0 || rankB !== 0) return rankA === rankB ? 0 : rankA < rankB ? -1 : 1;
  const x = Number(a);
  const y = Number(b);
  if (Number.isNaN(x) || Number.isNaN(y)) return compareText(a, b);
  return x === y ? 0 : x < y ? -1 : 1;
}

/** Text order by UTF-16 code unit: the same order on every machine and locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The order of two cells for `direction`. NULL is last in both directions, and a cut numeric
 * value (an incomplete number) comes after every complete one, also in both directions.
 */
export function compareCells(
  a: SqlCell,
  b: SqlCell,
  order: SortOrder,
  direction: SortDirection
): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  const cutA = typeof a !== 'string';
  const cutB = typeof b !== 'string';
  if (order !== 'text' && cutA !== cutB) return cutA ? 1 : -1;
  const x = cellText(a) as string;
  const y = cellText(b) as string;
  const base =
    order === 'number'
      ? compareDecimalText(x, y)
      : order === 'float'
        ? compareFloatText(x, y)
        : compareText(x, y);
  return direction === 'asc' ? base : -base;
}

/** The row indexes in sort order; a stable sort, so equal cells keep the server's order. */
export function sortedRowIndexes(
  rows: readonly (readonly SqlCell[])[],
  columns: readonly SqlColumn[],
  sort: GridSort | null
): number[] {
  const indexes = rows.map((_, index) => index);
  if (!sort) return indexes;
  const ordinal = columns.findIndex((column) => column.id === sort.columnId);
  if (ordinal < 0) return indexes;
  const order = sortOrderOf(columns[ordinal]!.category);
  return indexes.sort(
    (i, j) => compareCells(rows[i]![ordinal]!, rows[j]![ordinal]!, order, sort.direction) || i - j
  );
}

/**
 * The text a column's cell draws in place of its own, or null for its own text: a `date` or
 * zone-free `timestamp` in the date display format. Find matches what the cell draws,
 * so a match is one the cell highlights.
 */
export type DrawnTextOf = (text: string) => string | null;

/** Whether a cell's shown text holds `needle` (already lower case); NULL matches nothing. */
export function cellMatches(cell: SqlCell, needle: string, drawn?: DrawnTextOf | null): boolean {
  const text = cellText(cell);
  if (text === null) return false;
  return (drawn?.(text) ?? text).toLowerCase().includes(needle);
}

/**
 * The row indexes whose shown text holds `term`, case-insensitive; NULL matches nothing.
 * `drawnOf` gives a column's drawn text by its ordinal (`cellMatches`).
 */
export function matchingRowIndexes(
  rows: readonly (readonly SqlCell[])[],
  indexes: readonly number[],
  term: string,
  drawnOf: (ordinal: number) => DrawnTextOf | null = () => null
): number[] {
  const needle = term.trim().toLowerCase();
  if (needle === '') return [...indexes];
  return indexes.filter((index) =>
    rows[index]!.some((cell, ordinal) => cellMatches(cell, needle, drawnOf(ordinal)))
  );
}

/** Each column's header: its name, and for a name that repeats, its 1-based ordinal. */
export function headerLabels(
  columns: readonly SqlColumn[]
): Array<{ id: string; name: string; type: string; ordinal: number | null }> {
  const counts = new Map<string, number>();
  for (const column of columns) counts.set(column.name, (counts.get(column.name) ?? 0) + 1);
  return columns.map((column) => ({
    id: column.id,
    name: column.name,
    type: column.typeName,
    ordinal: (counts.get(column.name) ?? 0) > 1 ? column.ordinal + 1 : null
  }));
}

/** The Rows per fetch choices of a window, within the route's maximum. */
export const ROWS_PER_FETCH = [1_000, 5_000, 10_000].filter((limit) => limit <= SQL_RESULT_CAP.max);

/**
 * A read's window: its first row, 0-based, its rows, and whether rows come
 * before or after it. A window that stopped at the cap or the byte budget has more after it.
 */
export interface SqlPager {
  rowOffset: number;
  rows: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** The next window's first row: after this one's last row, or past its row over the limit. */
  nextOffset: number;
  /** The previous window's first row: one Rows per fetch back, and never before the first row. */
  previousOffset: number;
  /**
   * The previous window's rows: the rows before this window, at most one Rows per fetch. So a
   * window at row 3,001 with 10,000 per fetch reads rows 1 to 3,000 before it.
   */
  previousLimit: number;
}

/**
 * The window of a read result, or null for a write or a result with no rows to page.
 * `rowsPerFetch` is the tab's Rows per fetch, which Previous rows reads back by; the result's
 * own size when absent.
 */
export function pagerOf(result: SqlResult, rowsPerFetch = result.resultLimit): SqlPager | null {
  const payload = tabularOf(result);
  if (!payload || isWriteResult(result)) return null;
  const rowOffset = result.rowOffset ?? 0;
  const rows = payload.rows.length;
  const reason = payload.completeness.reason;
  // A window the byte budget cut before its first row holds no row: that row alone is over the
  // budget, so Next rows starts one row later. Any other window with no row has no
  // Next rows, so a read never repeats itself.
  const oversized = reason === 'byte-limit' && rows === 0;
  return {
    rowOffset,
    rows,
    hasPrevious: rowOffset > 0,
    hasNext: oversized || ((reason === 'row-limit' || reason === 'byte-limit') && rows > 0),
    nextOffset: rowOffset + (oversized ? 1 : rows),
    previousOffset: Math.max(0, rowOffset - rowsPerFetch),
    previousLimit: Math.min(rowsPerFetch, rowOffset)
  };
}

/**
 * The rows a `Previous result` holds, 1-based, when it is a later window or a cut window; null for
 * a whole first window. A Previous result does not page, but its grid numbers its rows from the
 * window's first row, so the badge says which rows these are.
 */
export function heldRowsOf(result: SqlResult): { start: number; end: number } | null {
  const window = pagerOf(result);
  if (!window || !(window.hasPrevious || window.hasNext)) return null;
  return { start: window.rowOffset + 1, end: window.rowOffset + window.rows };
}

/** The result size limit in MiB, as the size limit badge and the Redis notes name it. */
const RESULT_LIMIT_MIB = SQL_RESULT_PAYLOAD_BYTES / (1024 * 1024);

/**
 * What a window with no row says when the byte budget cut it: its first row, 1-based,
 * is over the result size limit by itself.
 */
export function oversizedRowText(rowNumber: number): string {
  return `Row ${rowNumber.toLocaleString('en-US')} is over the ${RESULT_LIMIT_MIB} MiB result size limit, so this window cannot show it.`;
}

/** Whether a read's window is empty because its first row is over the result size limit. */
export function isOversizedWindow(result: SqlResult): boolean {
  const payload = tabularOf(result);
  if (!payload || isWriteResult(result)) return false;
  return payload.rows.length === 0 && payload.completeness.reason === 'byte-limit';
}

/**
 * The Raw view's text: the lossless `{columns, rows, completeness}`, the same text
 * a JSON export writes.
 */
export function rawText(result: TabularSource): string {
  return sqlResultJson(result);
}
