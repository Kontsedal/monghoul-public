/**
 * The export texts of a SQL result. Pure. Every value is the server's exact text, so int8 and
 * numeric keep every digit; nothing passes through a JavaScript number but an Excel cell that a
 * double holds exactly.
 *
 * CSV and TSV have one header row of the column names in ordinal order, so two columns of one
 * name stay two; NULL is an empty field, and a field that holds the delimiter, a line break or a
 * quote is quoted with its quotes doubled. JSON is `{columns, rows, completeness}`. A cut value
 * is its start with a label in CSV, TSV and Excel, and its marker in JSON.
 */
import { escapeFormula } from '../../dataTransfer';
import {
  asTabular,
  isBytesCell,
  isCutCell,
  type SqlCell,
  type SqlColumn,
  type TabularSource
} from './sqlResult';

export type SqlExportFormat = 'csv' | 'tsv' | 'json' | 'xlsx';

/** The label after a cut value's start in a file, with the full value's size. */
function cutLabel(originalBytes: number): string {
  return ` [cut: the full value is ${originalBytes} bytes]`;
}

/**
 * A cell's text: the exact text, a cut value's start with its label, bytes that are not UTF-8 as
 * `\x` and their hex, or `null` for NULL. A flat file cannot tell those bytes from the text
 * `\x...`, so an export with any says how many (`sqlResultBytesCount`); JSON keeps the typed cell.
 */
export function sqlCellText(cell: SqlCell | undefined): string | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === 'string') return cell;
  const start = cell.kind === 'bytes' ? `\\x${cell.hex}` : cell.prefix;
  return isCutCell(cell) ? start + cutLabel(cell.originalBytes) : start;
}

/** How many cells of a result are bytes that are not UTF-8. */
export function sqlResultBytesCount(result: TabularSource): number {
  let count = 0;
  for (const row of asTabular(result)?.rows ?? []) {
    for (const cell of row) if (isBytesCell(cell)) count++;
  }
  return count;
}

/** Whether a result holds a cut value: its export then holds the start only. */
export function sqlResultHasCut(result: TabularSource): boolean {
  return (asTabular(result)?.rows ?? []).some((row) => row.some((cell) => isCutCell(cell)));
}

/** One delimited field; a table export's delimiter can also be `;` or `|`. */
export function delimitedField(
  cell: SqlCell | undefined,
  delimiter: string,
  escapeFormulas = false
): string {
  const plain = sqlCellText(cell);
  if (plain === null) return '';
  const text = escapeFormulas ? escapeFormula(plain) : plain;
  const quote = text.includes(delimiter) || /[\n\r"]/.test(text);
  return quote ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The result as CSV or TSV: the header row, then the rows, each line ended with LF. */
export function sqlResultDelimited(result: TabularSource, delimiter: ',' | '\t'): string {
  const columns = asTabular(result)?.columns ?? [];
  const rows = asTabular(result)?.rows ?? [];
  const header = columns.map((column) => delimitedField(column.name, delimiter)).join(delimiter);
  const lines = rows.map((row) =>
    columns.map((column) => delimitedField(row[column.ordinal], delimiter)).join(delimiter)
  );
  return `${[header, ...lines].join('\n')}\n`;
}

/** The result as JSON: `{columns, rows, completeness}`, as the JSON view and Copy write it. */
export function sqlResultJson(result: TabularSource): string {
  const payload = asTabular(result);
  return JSON.stringify(
    {
      columns: payload?.columns ?? [],
      rows: payload?.rows ?? [],
      completeness: payload?.completeness ?? null
    },
    null,
    2
  );
}

const INTEGER = /^-?\d+$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** Excel keeps 15 significant digits of a number; a longer one it rounds. */
const EXCEL_DIGITS = 15;

/** The significant digits of an integer or decimal text: no sign, no point, no leading zeros. */
export function significantDigits(text: string): number {
  const digits = text.replace(/^-/, '').replace('.', '').replace(/^0+/, '');
  return Math.max(digits.length, 1);
}

/** An Excel cell: its value, and the number format that shows a decimal's own scale. */
export interface ExcelCell {
  value: unknown;
  numFmt?: string;
}

/**
 * An Excel cell: an integer or a decimal is a number only when Excel keeps
 * every digit of its text, 15 significant digits, else it is text. A decimal number keeps its
 * scale as the number format, so `12.50` shows as `12.50`. A float is a number when a double
 * holds its text, because a float is approximate already; `NaN` and `Infinity` stay text. A
 * boolean is `t` or `f` (PostgreSQL) or `true` or `false` (ClickHouse); every other value is text;
 * NULL is `null`.
 */
export function excelCell(cell: SqlCell | undefined, column: SqlColumn): ExcelCell {
  const text = sqlCellText(cell);
  if (text === null) return { value: null };
  if (typeof cell !== 'string') return { value: text };
  switch (column.category) {
    case 'boolean':
      // PostgreSQL writes `t` and `f`, ClickHouse `true` and `false`.
      return {
        value:
          text === 't' || text === 'true' ? true : text === 'f' || text === 'false' ? false : text
      };
    case 'integer':
      return INTEGER.test(text) && significantDigits(text) <= EXCEL_DIGITS
        ? { value: Number(text) }
        : { value: text };
    case 'decimal': {
      const scale = text.split('.')[1]?.length ?? 0;
      // A long scale is text too: a double rounds a tiny value to 0, and Excel takes a number
      // format of at most 255 characters.
      if (!DECIMAL.test(text) || significantDigits(text) > EXCEL_DIGITS || scale > EXCEL_DIGITS) {
        return { value: text };
      }
      return scale > 0
        ? { value: Number(text), numFmt: `0.${'0'.repeat(scale)}` }
        : { value: Number(text) };
    }
    case 'float': {
      const value = Number(text);
      return { value: Number.isFinite(value) && String(value) === text ? value : text };
    }
    default:
      return { value: text };
  }
}
