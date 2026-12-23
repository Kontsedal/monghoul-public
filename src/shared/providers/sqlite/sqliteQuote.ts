/**
 * SQLite names in SQL text: a name in double quotes with each `"` doubled,
 * so any name the file holds reads back as itself. Browse's `SELECT` of a table or a view.
 */
import type { SqliteLocator } from './sqliteLocator';

/** The rows a Browse draft reads, as the other engines' Browse. */
const SQLITE_BROWSE_ROWS = 100;

/** A name as SQLite reads it in double quotes. */
export function quoteSqliteName(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Browse's text of a table or a view. `withRowid` reads the rowid first, for a table with no
 * primary key, so the grid can find each row again.
 */
export function sqliteBrowseSql(
  locator: SqliteLocator & { kind: 'table' | 'view' },
  withRowid = false
): string {
  const columns = withRowid ? 'rowid, *' : '*';
  return `SELECT ${columns} FROM ${quoteSqliteName(locator.name)} LIMIT ${SQLITE_BROWSE_ROWS}`;
}

/** A SQLite string literal, each `'` doubled; null for a value with a NUL, which a literal ends at. */
export function sqliteLiteral(value: string): string | null {
  if (value.includes('\u0000')) return null;
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * The rows of a table whose columns hold the values, for a reference link's Open and Find
 * references: `SELECT * FROM "t" WHERE "c" = 'v' ... LIMIT n`. The column's affinity converts the
 * text, so `'42'` finds the integer 42. Null when the counts differ, there is no column, or a value
 * cannot be a literal.
 */
export function sqliteRowsWhereSql(
  table: string,
  columns: readonly string[],
  values: readonly string[],
  limit: number
): string | null {
  if (columns.length === 0 || columns.length !== values.length) return null;
  const conditions: string[] = [];
  for (const [i, column] of columns.entries()) {
    const literal = sqliteLiteral(values[i] as string);
    if (literal === null) return null;
    conditions.push(`${quoteSqliteName(column)} = ${literal}`);
  }
  return [
    'SELECT *',
    `FROM ${quoteSqliteName(table)}`,
    `WHERE ${conditions.join('\n  AND ')}`,
    `LIMIT ${limit}`
  ].join('\n');
}
