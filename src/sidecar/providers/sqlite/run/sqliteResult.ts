/**
 * The columns and cells of a SQLite read. A column has its name, its declared type text, and the category of the type's
 * affinity, which is a hint only: SQLite stores each value in its own storage class. A cell is
 * the value's exact text, SQL NULL as null, a cut text as a truncated cell, and a BLOB as a bytes
 * cell, so its bytes never read as text.
 */
import type { SqlCategory, SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import type { SqliteColumn } from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';

/** The format of a SQLite column's values (`sqlResultCodecs.ts`). */
export const SQLITE_VALUE_FORMAT = 'sqlite-text';

/**
 * The category of a declared type, by SQLite's affinity rules in their order: INT, then CHAR,
 * CLOB or TEXT, then BLOB or no type, then REAL, FLOA or DOUB. A NUMERIC affinity holds a value
 * of any class, so it is `other`.
 */
export function sqliteCategoryOf(declaredType: string | null): SqlCategory {
  const type = (declaredType ?? '').toUpperCase();
  if (type.includes('INT')) return 'integer';
  if (type.includes('CHAR') || type.includes('CLOB') || type.includes('TEXT')) return 'text';
  if (type === '' || type.includes('BLOB')) return type === '' ? 'other' : 'binary';
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) return 'float';
  return 'other';
}

/** The columns of a result: `c0`, `c1`, ... in order. */
export function sqliteColumnsOf(columns: readonly SqliteColumn[]): SqlColumn[] {
  return columns.map((column, ordinal) => ({
    id: `c${ordinal}`,
    ordinal,
    name: column.name,
    typeName: column.declaredType ?? '',
    format: SQLITE_VALUE_FORMAT,
    category: sqliteCategoryOf(column.declaredType)
  }));
}

/** A result cell of a host cell. */
export function sqliteResultCell(cell: SqliteCell): SqlCell {
  switch (cell.kind) {
    case 'null':
      return null;
    case 'integer':
    case 'real':
      return cell.text;
    case 'text':
      return cell.cut
        ? { kind: 'truncated', prefix: cell.text, originalBytes: cell.bytes }
        : cell.text;
    case 'blob':
      return { kind: 'bytes', hex: cell.hex, originalBytes: cell.bytes };
  }
}
