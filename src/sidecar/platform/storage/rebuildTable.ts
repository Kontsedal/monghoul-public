/**
 * The migration stages' table rebuild: new table beside the old, copy, drop, rename, inside the
 * caller's transaction. Foreign keys must be off, or `DROP TABLE` cascades into children; it
 * refuses to run with them on. It never drops an unnamed column silently.
 */
import type { Database } from 'bun:sqlite';

export interface RebuildSpec {
  table: string;
  /** The new table's column list and table constraints, as inside `CREATE TABLE t (…)`. */
  columnsSql: string;
  /** Indexes for the new table; other old indexes come back from their own SQL. */
  indexes: readonly string[];
  /** A value for a new column, as an SQL expression over the old table's columns. */
  expressions?: Readonly<Record<string, string>>;
  /** Old columns the stage drops on purpose, or reads only through `expressions`. */
  consumes?: readonly string[];
  /**
   * Carry unnamed old columns with type, NOT NULL and default (not UNIQUE, CHECK, REFERENCES or
   * COLLATE). Generated columns and rowid aliases stop the rebuild.
   */
  carryUnknown?: boolean;
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The names SQLite reads as the rowid unless a column takes one. */
const ROWID_NAMES = new Set(['rowid', 'oid', '_rowid_']);

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function columnsOf(sqlite: Database, table: string): ColumnInfo[] {
  return sqlite.query(`PRAGMA table_info(${quote(table)})`).all() as ColumnInfo[];
}

function rowCount(sqlite: Database, table: string): number {
  return (sqlite.query(`SELECT count(*) AS n FROM ${quote(table)}`).get() as { n: number }).n;
}

function definition(sqlite: Database, type: 'table' | 'index', name: string): string | null {
  const row = sqlite
    .query('SELECT sql FROM sqlite_master WHERE type = ? AND name = ? COLLATE NOCASE')
    .get(type, name) as { sql: string | null } | null;
  return row === null ? null : (row.sql ?? '');
}

function hasRowid(sqlite: Database, table: string): boolean {
  return !/\bWITHOUT\s+ROWID\b/i.test(definition(sqlite, 'table', table) ?? '');
}

/** A rowid no column holds; `INTEGER PRIMARY KEY DESC` is not the rowid. */
function hasHiddenRowid(sqlite: Database, table: string): boolean {
  if (!hasRowid(sqlite, table)) return false;
  const keys = columnsOf(sqlite, table).filter((column) => column.pk > 0);
  const integerKey = keys.length === 1 && keys[0]?.type.toUpperCase() === 'INTEGER';
  const descending = /\bPRIMARY\s+KEY\s+DESC\b/i.test(definition(sqlite, 'table', table) ?? '');
  return !integerKey || descending;
}

/**
 * Rebuild and return the copied row count. Rowids are kept, for the runner's foreign key check.
 * Throws, leaving the rollback to the caller, on foreign keys on, a lost column, or a copy short
 * of rows.
 */
export function rebuildTable(
  sqlite: Database,
  spec: RebuildSpec
): { rows: number; carried: string[] } {
  const foreignKeys = sqlite.query('PRAGMA foreign_keys').get() as { foreign_keys: number };
  if (foreignKeys.foreign_keys !== 0) {
    throw new Error(`Rebuilding ${spec.table} needs foreign keys off, or its children are lost.`);
  }
  if (!sqlite.inTransaction) {
    throw new Error(`Rebuilding ${spec.table} needs the caller's transaction.`);
  }

  // A name no release and no user picks; a table of that name stops the rebuild instead of
  // being reused.
  const temporary = `__monghoul_rebuild_${spec.table}`;
  if (definition(sqlite, 'table', temporary) !== null) {
    throw new Error(
      `The store holds a table ${temporary}, which the rebuild of ${spec.table} needs.`
    );
  }
  const oldIndexes = sqlite
    .query(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL"
    )
    .all(spec.table) as { name: string; sql: string }[];

  sqlite.exec(`CREATE TABLE ${quote(temporary)} (${spec.columnsSql})`);
  const oldInfo = columnsOf(sqlite, spec.table);
  const oldColumns = oldInfo.map((column) => column.name);
  const lower = (names: readonly string[]) => new Set(names.map((name) => name.toLowerCase()));
  const consumed = lower(spec.consumes ?? []);
  const declared = lower(columnsOf(sqlite, temporary).map((column) => column.name));
  const lost = oldInfo.filter((column) => {
    const name = column.name.toLowerCase();
    return !declared.has(name) && !consumed.has(name);
  });
  const carried: string[] = [];
  if (spec.carryUnknown) {
    const generated = (
      sqlite.query(`PRAGMA table_xinfo(${quote(spec.table)})`).all() as {
        name: string;
        hidden: number;
      }[]
    ).filter(
      (column) =>
        (column.hidden === 2 || column.hidden === 3) &&
        !declared.has(column.name.toLowerCase()) &&
        !consumed.has(column.name.toLowerCase())
    );
    const uncarried = [
      ...generated.map((column) => column.name),
      ...lost.map((column) => column.name).filter((name) => ROWID_NAMES.has(name.toLowerCase()))
    ];
    if (uncarried.length > 0) {
      throw new Error(
        `The ${spec.table} table has the column ${uncarried.join(', ')}, which the rebuild cannot carry.`
      );
    }
    // The temporary table is empty, so ADD COLUMN takes NOT NULL with no default. A default in
    // brackets takes any expression: `PRAGMA table_info` reports `(1+2)` as `1+2`.
    for (const column of lost) {
      const notNull = column.notnull ? ' NOT NULL' : '';
      const fallback = column.dflt_value === null ? '' : ` DEFAULT (${column.dflt_value})`;
      sqlite.exec(
        `ALTER TABLE ${quote(temporary)} ADD COLUMN ${quote(column.name)} ${column.type}${notNull}${fallback}`
      );
      carried.push(column.name);
    }
  } else if (lost.length > 0) {
    throw new Error(
      `The ${spec.table} table has the column ${lost.map((column) => column.name).join(', ')}, which the rebuild does not keep.`
    );
  }
  const newColumns = columnsOf(sqlite, temporary).map((column) => column.name);
  const kept = lower(newColumns);

  const expressions = new Map(
    Object.entries(spec.expressions ?? {}).map(([column, sql]) => [column.toLowerCase(), sql])
  );
  const unknown = [...expressions.keys()].filter((column) => !kept.has(column));
  if (unknown.length > 0) {
    throw new Error(
      `The rebuild of ${spec.table} has an expression for no column: ${unknown.join(', ')}.`
    );
  }
  const oldNames = lower(oldColumns);
  const targets = newColumns.filter(
    (column) => expressions.has(column.toLowerCase()) || oldNames.has(column.toLowerCase())
  );
  const values = targets.map((column) => expressions.get(column.toLowerCase()) ?? quote(column));
  // Every row keeps its rowid, also when the old table held it in an INTEGER PRIMARY KEY.
  if (hasRowid(sqlite, spec.table) && hasHiddenRowid(sqlite, temporary)) {
    targets.unshift('rowid');
    values.unshift('rowid');
  }
  const before = rowCount(sqlite, spec.table);
  sqlite.exec(
    `INSERT INTO ${quote(temporary)} (${targets.map((c) => (c === 'rowid' ? c : quote(c))).join(', ')})
     SELECT ${values.join(', ')} FROM ${quote(spec.table)}`
  );
  const copied = rowCount(sqlite, temporary);
  if (copied !== before) {
    throw new Error(`The rebuild of ${spec.table} copied ${copied} of ${before} rows.`);
  }
  sqlite.exec(`DROP TABLE ${quote(spec.table)}`);
  sqlite.exec(`ALTER TABLE ${quote(temporary)} RENAME TO ${quote(spec.table)}`);
  for (const index of spec.indexes) sqlite.exec(index);
  for (const index of oldIndexes) {
    if (definition(sqlite, 'index', index.name) === null) sqlite.exec(index.sql);
  }
  return { rows: copied, carried };
}
