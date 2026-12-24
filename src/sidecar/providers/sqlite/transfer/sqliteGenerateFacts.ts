/**
 * What Generate Data reads of a SQLite table beside the import's `describe`,
 * as PostgreSQL's (`postgresqlGenerateFacts.ts`).
 *
 * - The types come from each column's declared type, by SQLite's affinity rules: SQLite stores a
 *   value of any class in any column, so the declared type says what a value should look like. A
 *   type with BOOL in it is an integer from 0 to 1, because SQLite has no boolean. A BLOB is not
 *   generated: its text would be stored as text, not bytes.
 * - The unique keys are the primary key and each unique index whose columns are all names.
 * - Each foreign key has up to `sampleRows` parent key rows with no NULL. A key that names no
 *   parent column takes the parent's primary key. A foreign key has no name in SQLite, so its name
 *   is its columns and its parent.
 * - The CHECK count is the CHECK words of the table's DDL.
 * - The maximum of a unique number, date or timestamp column reads only the values of the
 *   column's class, so a text in an INTEGER column does not stop a count up.
 */

import type { SqlGenerateForeignKey, SqlGenerationFacts } from '@shared/providers/sql/sqlGenerate';
import { NUMBER_KINDS, type SqlValueType } from '@shared/providers/sql/sqlGenerateTypes';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import { isSqliteBooleanType } from '@shared/providers/sqlite/sqliteDeclaredType';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import { lexSqlite } from '@shared/providers/sqlite/sqliteTokens';
import type { SqliteQueryAnswer, SqliteTableFactsAnswer } from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';

/** SQLite's INTEGER: a signed 64-bit value. */
const INT64 = { min: '-9223372036854775808', max: '9223372036854775807' };

/** The digits and scale of `DECIMAL(p, s)` or `NUMERIC(p)`, when the type names them. */
function decimalOf(type: string): Pick<SqlValueType, 'precision' | 'scale'> {
  const found = /\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(type);
  if (!found) return {};
  return { precision: Number(found[1]), scale: Number(found[2] ?? 0) };
}

/** A declared type as the generator reads it. Pure. */
export function sqliteValueTypeOf(declared: string): SqlValueType {
  const text = declared.trim();
  const type = text.toUpperCase();
  if (isSqliteBooleanType(type)) return { kind: 'integer', text, min: '0', max: '1' };
  if (type.includes('INT')) return { kind: 'integer', text, ...INT64 };
  if (type.includes('CHAR') || type.includes('CLOB') || type.includes('TEXT')) {
    return { kind: 'text', text };
  }
  if (type.includes('BLOB')) return { kind: 'unsupported', text };
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) {
    return { kind: 'float', text };
  }
  // Whole seconds: the step and the text agree, so a unique column gets no repeat.
  if (type.includes('DATETIME') || type.includes('TIMESTAMP')) {
    return { kind: 'timestamp', text, fraction: 0 };
  }
  if (type.includes('DATE')) return { kind: 'date', text };
  if (type.includes('TIME')) return { kind: 'time', text };
  if (type.includes('JSON')) return { kind: 'json', text };
  if (type.includes('UUID') || type.includes('GUID')) return { kind: 'uuid', text };
  if (type.includes('DEC') || type.includes('NUMERIC') || type.includes('MONEY')) {
    return { kind: 'decimal', text, ...decimalOf(type) };
  }
  // No type, ANY, or a NUMERIC affinity with another name: a value of any class, so text.
  return { kind: 'text', text };
}

/** The CHECK constraints of a table's DDL: its CHECK words. Pure. */
export function checkCountOf(sql: string | null): number {
  if (sql === null) return 0;
  const lexed = lexSqlite(sql);
  if (!lexed.ok) return 0;
  return lexed.tokens.filter(
    (token) => token.kind === 'word' && token.text.toUpperCase() === 'CHECK'
  ).length;
}

/** The unique key sets: the primary key, then each unique index of names only. Pure. */
export function uniqueKeysOf(description: SqliteObjectDescription): string[][] {
  const keys: string[][] = [];
  const primaryKey = description.tableFacts?.primaryKey ?? [];
  if (primaryKey.length > 0) keys.push(primaryKey);
  for (const index of description.tableFacts?.indexes ?? []) {
    if (!index.unique || index.origin === 'primary-key') continue;
    const names = index.columns.map((column) => column.name);
    if (names.every((name): name is string => name !== null)) keys.push(names);
  }
  return keys;
}

/** The expression of a column's maximum, of the values of its class only; null for none. Pure. */
export function sqliteMaximumExpression(name: string, type: SqlValueType): string | null {
  const column = quoteSqliteName(name);
  if (type.kind === 'integer') {
    return `max(CASE WHEN typeof(${column}) = 'integer' THEN ${column} END)`;
  }
  if (NUMBER_KINDS.has(type.kind)) {
    return `max(CASE WHEN typeof(${column}) IN ('integer', 'real') THEN ${column} END)`;
  }
  if (type.kind === 'date')
    return `date(max(CASE WHEN typeof(${column}) = 'text' THEN ${column} END))`;
  if (type.kind === 'timestamp') {
    return `strftime('%Y-%m-%dT%H:%M:%fZ', max(CASE WHEN typeof(${column}) = 'text' THEN ${column} END))`;
  }
  return null;
}

/** A cell's text: a BLOB has none that a generated row could repeat. */
function cellText(cell: SqliteCell | undefined): string | null {
  if (!cell || cell.kind === 'null' || cell.kind === 'blob') return null;
  return cell.text;
}

/** The host requests the facts read: a read of rows, and a table's facts. */
export interface SqliteFactsRead {
  query(sql: string, cap: number): Promise<SqliteQueryAnswer>;
  tableFacts(table: string): Promise<SqliteTableFactsAnswer>;
}

/** The facts of the table `description` names, read through `read`. */
export async function readSqliteGenerationFacts(
  read: SqliteFactsRead,
  description: SqliteObjectDescription,
  options: { sampleRows: number }
): Promise<SqlGenerationFacts> {
  const table = description.locator.name;
  const types: Record<string, SqlValueType> = {};
  for (const column of description.columns) types[column.name] = sqliteValueTypeOf(column.type);
  const uniqueKeys = uniqueKeysOf(description);

  const foreignKeys: SqlGenerateForeignKey[] = [];
  for (const key of description.tableFacts?.foreignKeys ?? []) {
    let parentColumns = key.to.filter((name): name is string => name !== null);
    if (parentColumns.length !== key.to.length) {
      // The key names the parent's primary key.
      const parent = await read.tableFacts(key.table);
      parentColumns = parent.columns
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name);
    }
    let sample: (string | null)[][] = [];
    if (options.sampleRows > 0 && parentColumns.length === key.from.length) {
      const names = parentColumns.map(quoteSqliteName);
      const sql = `SELECT ${names.join(', ')} FROM main.${quoteSqliteName(key.table)} WHERE ${names
        .map((name) => `${name} IS NOT NULL`)
        .join(' AND ')} LIMIT ${Math.trunc(options.sampleRows)}`;
      // A parent that is gone has no rows: the window says the parent is empty.
      const answer = await read.query(sql, options.sampleRows).catch(() => null);
      sample = (answer?.rows ?? [])
        .map((row) => row.map(cellText))
        .filter((row) => row.every((value) => value !== null));
    }
    foreignKeys.push({
      name: `${key.from.join(', ')} → ${key.table}`,
      columns: key.from,
      parent: { schema: 'main', name: key.table },
      parentColumns,
      sample,
      refusal: null
    });
  }

  const stepped = [...new Set(uniqueKeys.flat())].flatMap((name) => {
    const type = types[name];
    const expression = type ? sqliteMaximumExpression(name, type) : null;
    return expression === null ? [] : [{ name, expression }];
  });
  const maxima: Record<string, string | null> = {};
  if (stepped.length > 0) {
    const sql = `SELECT ${stepped.map((s) => s.expression).join(', ')} FROM main.${quoteSqliteName(table)}`;
    const row = (await read.query(sql, 1)).rows[0];
    stepped.forEach((s, at) => {
      maxima[s.name] = cellText(row?.[at]);
    });
  }
  return {
    types,
    uniqueKeys,
    foreignKeys,
    checkCount: checkCountOf(description.sql),
    maxima
  };
}
