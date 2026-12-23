/**
 * The host's part of the grid's edit capture. SQLite has no row version, so each row is read in
 * full and hashed with SHA-256, and the apply compares the same hash. Imports nothing of the app.
 */
import type { Database, SQLQueryBindings, Statement } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import type {
  SqliteApplyAnswer,
  SqliteHostRequest,
  SqliteKeyValue,
  SqliteRowHashesAnswer,
  SqliteTableColumn,
  SqliteTableFactsAnswer
} from './sqliteHostProtocol';

/** Clear table refused: child rows would be deleted or changed by their foreign keys. */
export function sqliteClearReferencedText(tables: readonly string[]): string {
  const shown = tables.slice(0, 3).join(', ') + (tables.length > 3 ? ', ...' : '');
  return `Clearing this table would delete or change rows of other tables through their foreign keys (${shown}). Use Insert or Upsert, or empty those tables first.`;
}

/**
 * Tables whose foreign keys on `table` delete or change rows; NO ACTION and RESTRICT fail instead.
 */
export const REFERENCING_TABLES_SQL = `SELECT DISTINCT m.name FROM main.sqlite_schema m, pragma_foreign_key_list(m.name, 'main') f
  WHERE m.type = 'table' AND f."table" = ?1 COLLATE NOCASE AND m.name <> ?1 COLLATE NOCASE
    AND upper(f.on_delete) IN ('CASCADE', 'SET NULL', 'SET DEFAULT')
  ORDER BY m.name`;

/** A name as SQLite reads it in double quotes. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Whether a table of the main file holds a row: a clear changes nothing of an empty child. */
export const tableHasRowsSql = (table: string) =>
  `SELECT EXISTS (SELECT 1 FROM main.${quoted(table)})`;

/** A fresh statement, finalized after use: a cached one can keep the read lock while idle. */
export function once<T>(db: Database, sql: string, use: (statement: Statement) => T): T {
  const statement = db.prepare(sql);
  try {
    return use(statement);
  } finally {
    statement.finalize();
  }
}

/** The facts' hash: the type, the rowid choice and every column, in order. */
function factsHash(facts: Omit<SqliteTableFactsAnswer, 'hash'>): string {
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

/** A table's type and columns in `main`; no columns when it is not there. */
export function tableFacts(db: Database, table: string): SqliteTableFactsAnswer {
  const listed = once(
    db,
    // SQLite reads a table's name with no case, as `REFERENCES Region` names `region`.
    "SELECT type, wr, strict FROM pragma_table_list WHERE schema = 'main' AND name = ? COLLATE NOCASE",
    (statement) =>
      statement.get(table) as { type: string; wr: number | bigint; strict: number | bigint } | null
  );
  if (!listed) {
    const none = { type: null, withoutRowid: false, strict: false, columns: [] };
    return { ...none, hash: factsHash(none) };
  }
  const rows = once(
    db,
    // The main file's table, never a TEMP one of the same name.
    'SELECT cid, name, type, "notnull" AS nn, dflt_value AS dflt, pk, hidden FROM pragma_table_xinfo(?, \'main\')',
    (statement) => statement.all(table)
  ) as {
    cid: number | bigint;
    name: string;
    type: string | null;
    nn: number | bigint;
    dflt: string | null;
    pk: number | bigint;
    hidden: number | bigint;
  }[];
  const columns: SqliteTableColumn[] = rows.map((row) => ({
    cid: Number(row.cid),
    name: row.name,
    type: row.type ?? '',
    notNull: Number(row.nn) !== 0,
    hasDefault: row.dflt !== null,
    pk: Number(row.pk),
    hidden: Number(row.hidden)
  }));
  const facts = {
    type: listed.type,
    withoutRowid: Number(listed.wr) !== 0,
    strict: Number(listed.strict) !== 0,
    columns
  };
  return { ...facts, hash: factsHash(facts) };
}

/** A key value bound as the file holds it. */
function boundKey(value: SqliteKeyValue): string | number | bigint | Uint8Array {
  switch (value.kind) {
    case 'integer':
      return BigInt(value.text);
    case 'real':
      return Number(value.text);
    case 'text':
      return value.text;
    case 'blob':
      return Buffer.from(value.hex, 'hex');
  }
}

/** Storage class and exact value; TEXT as bytes, since invalid UTF-8 can decode alike. */
function hashPart(type: unknown, value: unknown): string {
  const hex = (bytes: unknown) =>
    bytes instanceof Uint8Array ? Buffer.from(bytes).toString('hex') : String(bytes);
  switch (type) {
    case 'null':
      return 'n';
    case 'integer':
      return `i${value}`;
    case 'real':
      // A REAL by its 8 bytes: -0.0 and 0.0 read the same as text.
      return `r${Buffer.from(new Float64Array([Number(value)]).buffer).toString('hex')}`;
    case 'text':
      return `t${hex(value)}`;
    case 'blob':
      return `b${hex(value)}`;
    default:
      return `?${String(value)}`;
  }
}

/** A row's SHA-256 over each column's class and value, in column order. */
function rowHash(cells: readonly unknown[]): string {
  const hash = createHash('sha256');
  for (let at = 0; at + 1 < cells.length; at += 2) {
    hash.update(`${hashPart(cells[at], cells[at + 1])}\u0000`);
  }
  return hash.digest('hex');
}

/** The WHERE of a key, with one `?` for each key value. */
function keyCondition(key: Extract<SqliteHostRequest, { op: 'rowHashes' }>['key']): string {
  if (key.kind === 'rowid') return 'rowid = ?';
  return key.names.map((name) => `${quoted(name)} = ?`).join(' AND ');
}

/**
 * Every column's `typeof()` and value; `LIMIT 2`, since a second row means the key is not unique.
 */
function hashSelect(
  db: Database,
  table: string,
  key: Extract<SqliteHostRequest, { op: 'rowHashes' }>['key']
): string {
  // `SELECT *` gives the plain and the generated columns (hidden 0, 2 and 3), not a virtual
  // table's hidden ones.
  const names = once(
    db,
    "SELECT name FROM pragma_table_xinfo(?, 'main') WHERE hidden IN (0, 2, 3) ORDER BY cid",
    (statement) => (statement.all(table) as { name: string }[]).map((row) => row.name)
  );
  const cells = names.map((name) => {
    const column = quoted(name);
    return `typeof(${column}), CASE WHEN typeof(${column}) = 'text' THEN CAST(${column} AS BLOB) ELSE ${column} END`;
  });
  return `SELECT ${cells.join(', ')} FROM main.${quoted(table)} WHERE ${keyCondition(key)} LIMIT 2`;
}

/** One row's hash by its key, with a prepared `hashSelect`; null for not one row. */
function hashOf(statement: Statement, key: readonly SqliteKeyValue[]): string | null {
  const rows = statement.values(...(key.map(boundKey) as SQLQueryBindings[]));
  return rows.length === 1 ? rowHash(rows[0] as unknown[]) : null;
}

/**
 * A grid batch under `BEGIN IMMEDIATE`, so no writer comes between checks and changes. Facts and
 * rows must hash as captured and each statement change exactly one row, or the whole batch rolls
 * back as a conflict.
 */
export function applyBatch(
  db: Database,
  request: Extract<SqliteHostRequest, { op: 'applyBatch' }>
): SqliteApplyAnswer {
  db.run('BEGIN IMMEDIATE');
  let open = true;
  // SQLite ends the transaction itself on some errors (ON CONFLICT ROLLBACK, a full disk): a
  // ROLLBACK then has none to end, and its error would hide the first one.
  const rollback = () => {
    if (!open) return;
    open = false;
    if (db.inTransaction) db.run('ROLLBACK');
  };
  try {
    if (tableFacts(db, request.table).hash !== request.factsHash) {
      rollback();
      return { outcome: 'schema-changed' };
    }
    const select = db.prepare(hashSelect(db, request.table, request.key));
    let affected = 0;
    try {
      for (const [index, statement] of request.statements.entries()) {
        if (statement.row && hashOf(select, statement.row.key) !== statement.row.hash) {
          rollback();
          return { outcome: 'conflict', index };
        }
        let changes: number;
        try {
          const prepared = db.prepare(statement.sql);
          try {
            const bindings = [...statement.values, ...(statement.row?.key ?? []).map(boundKey)];
            changes = Number(prepared.run(...(bindings as SQLQueryBindings[])).changes);
          } finally {
            prepared.finalize();
          }
        } catch (error) {
          // SQLite's own refusal (a constraint, a type): the batch rolls back, and it names the
          // statement, so the review can show the change.
          rollback();
          const code = (error as { code?: unknown })?.code;
          return {
            outcome: 'failed',
            index,
            code: typeof code === 'string' ? code : 'SQLITE_ERROR',
            message: error instanceof Error ? error.message : String(error)
          };
        }
        if (changes !== 1) {
          rollback();
          return { outcome: 'conflict', index };
        }
        affected += changes;
      }
    } finally {
      select.finalize();
    }
    db.run('COMMIT');
    open = false;
    return { outcome: 'committed', affected };
  } catch (error) {
    rollback();
    throw error;
  }
}

/**
 * One `BEGIN IMMEDIATE`: facts hash, Clear table's DELETE, then each INSERT; a failed row rolls
 * back all.
 */
export function importRows(
  db: Database,
  request: Extract<SqliteHostRequest, { op: 'importRows' }>
): SqliteApplyAnswer {
  db.run('BEGIN IMMEDIATE');
  let open = true;
  const rollback = () => {
    if (!open) return;
    open = false;
    if (db.inTransaction) db.run('ROLLBACK');
  };
  try {
    if (tableFacts(db, request.table).hash !== request.factsHash) {
      rollback();
      return { outcome: 'schema-changed' };
    }
    if (request.clear) {
      // Checked again in the transaction: a foreign key added since the describe.
      const referencing = once(db, REFERENCING_TABLES_SQL, (s) =>
        (s.all(request.table) as { name: string }[]).map((row) => row.name)
      ).filter((child) =>
        once(db, tableHasRowsSql(child), (s) => Number(Object.values(s.get() as object)[0]) === 1)
      );
      if (referencing.length > 0) {
        rollback();
        return {
          outcome: 'failed',
          index: -1,
          code: 'CLEAR_REFERENCED',
          message: sqliteClearReferencedText(referencing)
        };
      }
      once(db, `DELETE FROM main.${quoted(request.table)}`, (s) => s.run());
    }
    const insert = db.prepare(request.sql);
    let affected = 0;
    try {
      for (const [index, values] of request.rows.entries()) {
        let changes: number;
        try {
          // A BLOB value comes as its hex and binds as bytes.
          const bound = values.map((value) =>
            value !== null && typeof value === 'object' ? Buffer.from(value.hex, 'hex') : value
          );
          changes = Number(insert.run(...(bound as SQLQueryBindings[])).changes);
        } catch (error) {
          rollback();
          const code = (error as { code?: unknown })?.code;
          return {
            outcome: 'failed',
            index,
            code: typeof code === 'string' ? code : 'SQLITE_ERROR',
            message: error instanceof Error ? error.message : String(error)
          };
        }
        // A trigger's RAISE(IGNORE) adds no row: the import would count a row it did not write.
        if (changes < 1) {
          rollback();
          return { outcome: 'conflict', index };
        }
        affected += 1;
      }
    } finally {
      insert.finalize();
    }
    db.run('COMMIT');
    open = false;
    return { outcome: 'committed', affected };
  } catch (error) {
    rollback();
    throw error;
  }
}

/** Each row's hash by its key; null when no row or two rows have the key. */
export function rowHashes(
  db: Database,
  request: Extract<SqliteHostRequest, { op: 'rowHashes' }>
): SqliteRowHashesAnswer {
  const statement = db.prepare(hashSelect(db, request.table, request.key));
  try {
    return { hashes: request.rows.map((key) => hashOf(statement, key)) };
  } finally {
    statement.finalize();
  }
}
