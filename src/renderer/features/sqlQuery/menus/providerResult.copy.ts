/**
 * The copy texts of a PostgreSQL result. Pure. Every value is the
 * server's exact text; nothing goes through a JavaScript number, so int8 and numeric keep every
 * digit.
 */
import {
  asTabular,
  isBytesCell,
  isCutCell,
  type SqlCell,
  type SqlColumn,
  type TabularSource
} from '@shared/providers/sql/sqlResult';
import { cellText } from '../grid/providerGrid';

/** What a copy of a part of the result holds. */
export interface CopyPart {
  /** The loaded row indexes, in the order to copy them. */
  rows: readonly number[];
  /** The column IDs to copy; every column when it is not set. Copied in ordinal order. */
  columnIds?: readonly string[];
}

/** The columns of a part, in ordinal order, with their ordinals in the row arrays. */
function partColumns(columns: readonly SqlColumn[], part: CopyPart): SqlColumn[] {
  if (!part.columnIds) return [...columns];
  const wanted = new Set(part.columnIds);
  return columns.filter((column) => wanted.has(column.id));
}

/** Whether a copied cell of the part is bytes that are not UTF-8 text. */
export function partHasBytes(result: TabularSource, part: CopyPart): boolean {
  const rows = asTabular(result)?.rows ?? [];
  const columns = partColumns(asTabular(result)?.columns ?? [], part);
  return part.rows.some((index) =>
    columns.some((column) => isBytesCell(rows[index]?.[column.ordinal]))
  );
}

/** Whether a copied cell of the part was cut: the copy then holds its start only. */
export function partHasCut(result: TabularSource, part: CopyPart): boolean {
  const rows = asTabular(result)?.rows ?? [];
  const columns = partColumns(asTabular(result)?.columns ?? [], part);
  return part.rows.some((index) =>
    columns.some((column) => {
      const cell = rows[index]?.[column.ordinal];
      return isCutCell(cell);
    })
  );
}

/** Whether a copied cell of the part is NULL: in TSV it is an empty field. */
export function partHasNull(result: TabularSource, part: CopyPart): boolean {
  const rows = asTabular(result)?.rows ?? [];
  const columns = partColumns(asTabular(result)?.columns ?? [], part);
  return part.rows.some((index) =>
    columns.some((column) => rows[index]?.[column.ordinal] === null)
  );
}

/** A TSV field: NULL is empty; a tab, a line break or a quote puts it in quotes, quotes doubled. */
export function tsvField(cell: SqlCell): string {
  const text = cellText(cell);
  if (text === null) return '';
  return /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The part as TSV: a header row of the column names, then the rows, lines ended with LF. */
export function partTsv(result: TabularSource, part: CopyPart): string {
  const rows = asTabular(result)?.rows ?? [];
  const columns = partColumns(asTabular(result)?.columns ?? [], part);
  const header = columns.map((column) => tsvField(column.name)).join('\t');
  const lines = part.rows.map((index) =>
    columns.map((column) => tsvField(rows[index]?.[column.ordinal] ?? null)).join('\t')
  );
  return `${[header, ...lines].join('\n')}\n`;
}

/**
 * The part as JSON: `{columns, rows, completeness}` of the copied part. Duplicate names stay two
 * columns with their own IDs; a cut cell stays its `{kind, prefix, originalBytes}` object.
 */
export function partJson(result: TabularSource, part: CopyPart): string {
  const payload = asTabular(result);
  const rows = payload?.rows ?? [];
  const columns = partColumns(payload?.columns ?? [], part);
  const allRows = part.rows.length === rows.length;
  return JSON.stringify(
    {
      columns,
      rows: part.rows.map((index) =>
        columns.map((column) => rows[index]?.[column.ordinal] ?? null)
      ),
      completeness: {
        rowsComplete: allRows && (payload?.completeness.rowsComplete ?? true),
        valuesComplete: !partHasCut(result, part),
        reason: payload?.completeness.reason ?? 'complete'
      }
    },
    null,
    2
  );
}

/** What `Copy value` copies: the exact text, a cut value's prefix, or `NULL`. */
export function cellCopyText(cell: SqlCell): string {
  return cellText(cell) ?? 'NULL';
}
