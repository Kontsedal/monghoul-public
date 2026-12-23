/**
 * The SQLite host process: the sidecar's own binary started with
 * `MONGHOUL_SQLITE_HOST=1` (`index.ts`). It holds one `bun:sqlite` connection to one file and
 * answers the sidecar's requests over the IPC channel one at a time. The sidecar kills the process
 * to stop a statement, so nothing here watches a deadline. Every value is read with
 * `safeIntegers`, and every answer is plain data.
 */

import { Database, type SQLQueryBindings, type Statement } from 'bun:sqlite';
import { existsSync, statSync } from 'node:fs';
import {
  classifyStatement,
  firstKeyword,
  type SqliteExplainRow
} from '../statements/sqliteClassify';
import { applyBatch, importRows, once, rowHashes, tableFacts } from './sqliteHostEdits';
import {
  type SqliteCursorAnswer,
  type SqliteHostAnswer,
  type SqliteHostRequest,
  type SqliteOpenAnswer,
  type SqliteQueryAnswer,
  type SqliteRowsAnswer,
  type SqliteRunAnswer,
  sqliteHostRequestSchema
} from './sqliteHostProtocol';
import { type SqliteCell, sqliteCell } from './sqliteValues';

let db: Database | null = null;
let path = '';

const send = (answer: SqliteHostAnswer) => process.send?.(answer);

function errorOf(error: unknown): { code: string; message: string } {
  const code =
    typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : 'SQLITE_HOST_ERROR';
  const message = error instanceof Error && error.message ? error.message : String(error);
  return { code, message };
}

function open(request: Extract<SqliteHostRequest, { op: 'open' }>): SqliteOpenAnswer {
  if (db) throw Object.assign(new Error('The host has its file open.'), { code: 'HOST_OPEN' });
  if (request.mode === 'create' && existsSync(request.path)) {
    throw Object.assign(new Error('A file exists at this path.'), { code: 'FILE_EXISTS' });
  }
  if (request.mode !== 'create' && !existsSync(request.path)) {
    throw Object.assign(new Error('The file does not exist.'), { code: 'FILE_MISSING' });
  }
  const options =
    request.mode === 'read-only'
      ? { readonly: true }
      : request.mode === 'create'
        ? { create: true, readwrite: true }
        : { readwrite: true, create: false };
  // `safeIntegers` on the connection: every INTEGER reads as a `bigint` with all its 64 bits.
  const opened = new Database(request.path, { ...options, safeIntegers: true });
  try {
    opened.run(`PRAGMA busy_timeout = ${request.busyTimeoutMs}`);
    // A file that is not a database fails at its first read, not at the open.
    once(opened, 'SELECT count(*) FROM sqlite_schema', (statement) => statement.get());
    if (request.mode !== 'read-only') opened.run('PRAGMA foreign_keys = ON');
  } catch (error) {
    opened.close();
    throw error;
  }
  db = opened;
  path = request.path;
  const pragma = (name: string) =>
    Object.values(once(opened, `PRAGMA ${name}`, (statement) => statement.get()) ?? {})[0];
  return {
    version: String(
      (
        once(opened, 'SELECT sqlite_version() AS v', (statement) => statement.get()) as {
          v: string;
        }
      ).v
    ),
    pageSize: Number(pragma('page_size')),
    journalMode: String(pragma('journal_mode')),
    fileBytes: statSync(path).size
  };
}

function opened(): Database {
  if (!db) throw Object.assign(new Error('The host has no file open.'), { code: 'HOST_CLOSED' });
  return db;
}

/** The values as `bun:sqlite` takes them: by position as arguments, by name as one object. */
function argsOf(
  params: SqliteHostRequest & { op: 'query' } extends { params: infer P } ? P : never
) {
  return (Array.isArray(params) ? params : [params]) as SQLQueryBindings[];
}

const READ_WORDS = new Set(['SELECT', 'WITH', 'VALUES']);

/**
 * Whether a statement is a read that a subquery can wrap, by its first keyword past the spaces and
 * the comments. A comment before the SELECT must not hide it: a read that is not wrapped takes
 * `values()`, which reads every row before the cap.
 */
const readStart = (sql: string) => READ_WORDS.has(firstKeyword(sql));

function query(request: Extract<SqliteHostRequest, { op: 'query' }>): SqliteQueryAnswer {
  const database = opened();
  let statement: Statement = database.prepare(request.sql);
  const names = statement.columnNames;
  // Rows come back as objects keyed by name, so two columns of one name would share a key. A
  // SELECT in a subquery gets distinct names (`a`, `a:1`), and the columns keep their own names.
  const duplicates = new Set(names).size !== names.length;
  if (duplicates && readStart(request.sql)) {
    statement.finalize();
    // The bracket goes on its own line: a trailing `--` comment would take it.
    statement = database.prepare(`SELECT * FROM (${request.sql}\n)`);
  }
  // The statement ends on every path, a step that throws too.
  try {
    return rowsOf(request, statement, names);
  } finally {
    statement.finalize();
  }
}

/** The rows of a prepared read, cut at the cap and the byte budget. */
function rowsOf(
  request: Extract<SqliteHostRequest, { op: 'query' }>,
  statement: Statement,
  names: string[]
): SqliteQueryAnswer {
  const keys = statement.columnNames;
  // The prepared statement's own names: a wrapped read has distinct ones, and a RETURNING led by
  // WITH is not wrapped, so it must read arrays too.
  const sameKeys = new Set(keys).size !== keys.length;
  const rows: SqliteQueryAnswer['rows'] = [];
  let more = false;
  // The rows' JSON so far, against the budget: a read of large values stops before the IPC holds
  // them all. The sidecar cuts the result to its own budget after.
  let bytes = 0;
  let byteLimited = false;
  const keep = (cells: SqliteQueryAnswer['rows'][number]): boolean => {
    if (request.budgetBytes !== undefined) {
      bytes += Buffer.byteLength(JSON.stringify(cells), 'utf8') + 1;
      if (bytes > request.budgetBytes) {
        byteLimited = true;
        return false;
      }
    }
    rows.push(cells);
    return true;
  };
  const params = argsOf(request.params);
  // The window's first rows are stepped past and dropped.
  let toSkip = request.skip ?? 0;
  if (sameKeys) {
    // A PRAGMA or a RETURNING with two columns of one name: its rows come as arrays, all at once.
    for (const values of statement.values(...params)) {
      if (toSkip > 0) {
        toSkip--;
        continue;
      }
      if (rows.length === request.cap) {
        more = true;
        break;
      }
      if (!keep(values.map((value) => sqliteCell(value)))) break;
    }
  } else {
    for (const row of statement.iterate(...params) as Iterable<Record<string, unknown>>) {
      if (toSkip > 0) {
        toSkip--;
        continue;
      }
      if (rows.length === request.cap) {
        more = true;
        break;
      }
      if (!keep(keys.map((key) => sqliteCell(row[key])))) break;
    }
  }
  // The declared types are known once the statement has stepped; a statement with no row has none.
  let declared: (string | null)[] = [];
  try {
    declared = statement.declaredTypes;
  } catch {
    declared = [];
  }
  return {
    columns: names.map((name, at) => ({ name, declaredType: declared[at] ?? null })),
    rows,
    more,
    ...(byteLimited ? { byteLimited: true as const } : {})
  };
}

/**
 * A write. One with RETURNING answers its rows with the cap and the budget of a read.
 * It runs in a transaction of its own: a list cut at the cap ends the statement early, and
 * the COMMIT after it says whether the write committed, which an autocommit at the statement's
 * end would not. The statement ends on every path.
 */
function run(request: Extract<SqliteHostRequest, { op: 'run' }>): SqliteRunAnswer {
  const database = opened();
  const statement = database.prepare(request.sql);
  try {
    if (statement.columnNames.length === 0) {
      const result = statement.run(...argsOf(request.params));
      return { changes: Number(result.changes), lastInsertRowid: String(result.lastInsertRowid) };
    }
    database.run('BEGIN');
    try {
      const returned = rowsOf(
        {
          id: 0,
          op: 'query',
          sql: request.sql,
          params: request.params,
          cap: request.cap ?? 1000,
          ...(request.budgetBytes === undefined ? {} : { budgetBytes: request.budgetBytes })
        },
        statement,
        statement.columnNames
      );
      const counts = once(database, 'SELECT changes() AS c, last_insert_rowid() AS r', (each) =>
        each.get()
      ) as { c: number | bigint; r: number | bigint };
      statement.finalize();
      database.run('COMMIT');
      return { changes: Number(counts.c), lastInsertRowid: String(counts.r), returned };
    } catch (error) {
      if (database.inTransaction) database.run('ROLLBACK');
      throw error;
    }
  } finally {
    statement.finalize();
  }
}

/**
 * A read that holds its transaction: `BEGIN` before the statement, so the grid's
 * capture reads the snapshot the rows came from. A read that fails ends it at once.
 */
function heldQuery(request: Extract<SqliteHostRequest, { op: 'query' }>): SqliteQueryAnswer {
  const database = opened();
  database.run('BEGIN');
  try {
    return query(request);
  } catch (error) {
    if (database.inTransaction) database.run('ROLLBACK');
    throw error;
  }
}

/**
 * The open cursor of an export's read: one at a time, as the host serves one lease. Rows
 * come back as arrays in column order, so two columns of one name keep their own values.
 */
let cursor: { statement: Statement; rows: Iterator<unknown[]>; names: string[] } | null = null;

function closeCursor(): null {
  if (cursor) {
    cursor.statement.finalize();
    cursor = null;
  }
  return null;
}

function openCursor(request: Extract<SqliteHostRequest, { op: 'openCursor' }>): SqliteCursorAnswer {
  closeCursor();
  const database = opened();
  let statement = database.prepare(request.sql);
  try {
    const names = statement.columnNames;
    // Rows come back as objects keyed by name: a SELECT of two columns of one name is wrapped in
    // a subquery, as a read is (`query`), so each column keeps its own value.
    if (new Set(names).size !== names.length && readStart(request.sql)) {
      statement.finalize();
      statement = database.prepare(`SELECT * FROM (${request.sql}\n)`);
    }
    const keys = statement.columnNames;
    const rows = statement.iterate(...argsOf(request.params)) as IterableIterator<
      Record<string, unknown>
    >;
    // The first row is read now: the declared types are known once the statement has stepped.
    let first: IteratorResult<Record<string, unknown>> | null = rows.next();
    const ordered: Iterator<unknown[]> = {
      next: () => {
        const step = first ?? rows.next();
        first = null;
        if (step.done) return { done: true, value: undefined };
        return { done: false, value: keys.map((key) => step.value[key]) };
      }
    };
    cursor = { statement, rows: ordered, names };
    let declared: (string | null)[] = [];
    try {
      declared = statement.declaredTypes;
    } catch {
      declared = [];
    }
    return { columns: names.map((name, at) => ({ name, declaredType: declared[at] ?? null })) };
  } catch (error) {
    statement.finalize();
    throw error;
  }
}

function nextRows(request: Extract<SqliteHostRequest, { op: 'nextRows' }>): SqliteRowsAnswer {
  if (!cursor) throw Object.assign(new Error('No cursor is open.'), { code: 'HOST_NO_CURSOR' });
  const rows: SqliteCell[][] = [];
  let bytes = 0;
  while (rows.length < request.count) {
    const step = cursor.rows.next();
    if (step.done) {
      closeCursor();
      return { rows, done: true };
    }
    // Whole values: an export writes each value as the file holds it.
    const cells = step.value.map((value) => sqliteCell(value, Number.POSITIVE_INFINITY));
    rows.push(cells);
    bytes += Buffer.byteLength(JSON.stringify(cells), 'utf8');
    if (bytes >= request.budgetBytes) break;
  }
  return { rows, done: false };
}

/** Ends a held read; a read changes nothing, so COMMIT and ROLLBACK are the same. */
function endRead(): null {
  const database = opened();
  if (database.inTransaction) database.run('COMMIT');
  return null;
}

function classify(request: Extract<SqliteHostRequest, { op: 'classify' }>) {
  // A statement of its own, finalized: a cached one kept the read lock after the answer.
  const explain = once(opened(), `EXPLAIN ${request.sql}`, (statement) =>
    statement.all()
  ) as SqliteExplainRow[];
  return { statementClass: classifyStatement(request.sql, explain) };
}

function handle(request: SqliteHostRequest): unknown {
  switch (request.op) {
    case 'open':
      return open(request);
    case 'classify':
      return classify(request);
    case 'query':
      return request.holdRead ? heldQuery(request) : query(request);
    case 'endRead':
      return endRead();
    case 'openCursor':
      return openCursor(request);
    case 'nextRows':
      return nextRows(request);
    case 'closeCursor':
      return closeCursor();
    case 'run':
      return run(request);
    case 'tableFacts':
      return tableFacts(opened(), request.table);
    case 'rowHashes':
      return rowHashes(opened(), request);
    case 'applyBatch':
      return applyBatch(opened(), request);
    case 'importRows':
      return importRows(opened(), request);
  }
}

process.on('message', (raw: unknown) => {
  const parsed = sqliteHostRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const id = typeof (raw as { id?: unknown })?.id === 'number' ? (raw as { id: number }).id : -1;
    send({
      id,
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'The request has no known shape.' }
    });
    return;
  }
  try {
    send({ id: parsed.data.id, ok: true, value: handle(parsed.data) });
  } catch (error) {
    send({ id: parsed.data.id, ok: false, error: errorOf(error) });
  }
});

// The sidecar's end of the channel closed: the host has no one to answer.
process.on('disconnect', () => {
  db?.close();
  process.exit(0);
});
