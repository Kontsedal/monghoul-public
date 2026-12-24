/**
 * The messages between the sidecar and a SQLite host process.
 * `bun:sqlite` is synchronous and has no interrupt, and `Worker.terminate()` does not stop a
 * statement that runs: a long INSERT runs on to its COMMIT after the terminate. So each statement runs in a child process, which Stop can kill at once; SQLite's
 * journal rolls the unfinished transaction back at the next open. The sidecar sends one request at
 * a time with an ID, and the host answers each ID once. Both sides check the shape with Zod.
 */
import { SQL_PAGE_OFFSET_MAX } from '@shared/providers/sql/sqlLimits';
import z from 'zod';
import type { SqliteStatementClass } from '../statements/sqliteClassify';
import type { SqliteCell } from './sqliteValues';

/** The environment switch that starts the sidecar's binary as a SQLite host (`index.ts`). */
export const SQLITE_HOST_ENV = 'MONGHOUL_SQLITE_HOST';

/** How the host opens its file: the profile's access mode, or a new file. */
export type SqliteOpenMode = 'read-only' | 'read-write' | 'create';

const parameter = z.union([z.string(), z.number(), z.null()]);

/**
 * A key value with its storage class, so the host binds it as the file holds it: an
 * INTEGER of 64 bits as a `bigint`, a REAL as a number, a TEXT as text, a BLOB from its hex.
 */
const sqliteKeyValueSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('integer'), text: z.string().regex(/^-?[0-9]{1,20}$/) }),
  z.strictObject({ kind: z.literal('real'), text: z.string().max(64) }),
  z.strictObject({ kind: z.literal('text'), text: z.string() }),
  z.strictObject({ kind: z.literal('blob'), hex: z.string().regex(/^(?:[0-9a-f]{2})*$/) })
]);

export type SqliteKeyValue = z.infer<typeof sqliteKeyValueSchema>;

/** The key a row is found by: `rowid`, or the primary key's columns in key order. */
const sqliteKeySchema = z.union([
  z.strictObject({ kind: z.literal('rowid') }),
  z.strictObject({ kind: z.literal('columns'), names: z.array(z.string()).min(1).max(64) })
]);
/** Values by position, or by name with the placeholder's prefix (`:id`), as `bun:sqlite` binds. */
const parameters = z.union([
  z.array(parameter).max(10_000),
  z.record(z.string().min(2).max(128), parameter)
]);

export const sqliteHostRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('open'),
    path: z.string().min(1),
    mode: z.enum(['read-only', 'read-write', 'create']),
    busyTimeoutMs: z.number().int().min(0).max(600_000)
  }),
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('classify'),
    sql: z.string()
  }),
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('query'),
    sql: z.string(),
    params: parameters,
    cap: z.number().int().min(0).max(100_000),
    /**
     * The window's first row: the host steps past this many rows, building no cell
     * and no JSON of them, then keeps `cap`. The text is never rewritten.
     */
    skip: z.number().int().min(0).max(SQL_PAGE_OFFSET_MAX).optional(),
    /** The rows' UTF-8 JSON stops here: the row that would pass it is not sent. */
    budgetBytes: z.number().int().positive().optional(),
    /**
     * The read opens a transaction and leaves it open: the grid's capture reads the
     * same snapshot of the file, and `endRead` ends it.
     */
    holdRead: z.literal(true).optional()
  }),
  z.strictObject({ id: z.number().int().nonnegative(), op: z.literal('endRead') }),
  // An export's read of a whole statement: a cursor the sidecar reads in batches.
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('openCursor'),
    sql: z.string(),
    params: parameters
  }),
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('nextRows'),
    count: z.number().int().min(1).max(100_000),
    /** The batch's values stop here: the row that passes it ends the batch, never cut. */
    budgetBytes: z.number().int().positive()
  }),
  z.strictObject({ id: z.number().int().nonnegative(), op: z.literal('closeCursor') }),
  // An Import into Table batch: one INSERT for each row, in one transaction.
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('importRows'),
    table: z.string(),
    /** The table's facts hash at the describe: a changed table refuses the batch. */
    factsHash: z.string().regex(/^[0-9a-f]{64}$/),
    /** Clear table, then insert: a DELETE of every row first, in the same transaction. */
    clear: z.boolean(),
    /** The INSERT of one row, with a `?` for each value. */
    sql: z.string(),
    /** Text, a number, NULL, or a BLOB's bytes as hex. */
    rows: z
      .array(
        z
          .array(
            z.union([
              z.string(),
              z.number(),
              z.null(),
              z.strictObject({ hex: z.string().regex(/^(?:[0-9a-f]{2})*$/) })
            ])
          )
          .max(4096)
      )
      .min(1)
      .max(10_000)
  }),
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('run'),
    sql: z.string(),
    params: parameters,
    /** A write with RETURNING answers its rows within these bounds. */
    cap: z.number().int().min(0).max(100_000).optional(),
    budgetBytes: z.number().int().positive().optional()
  }),
  // The grid's edit capture: a table's columns and key, and each row's hash.
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('tableFacts'),
    table: z.string()
  }),
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('rowHashes'),
    table: z.string(),
    /** The key: `rowid`, or the primary key's columns in key order. */
    key: sqliteKeySchema,
    /** Each row's key values, in the key's order. */
    rows: z.array(z.array(sqliteKeyValueSchema).min(1).max(64)).max(100_000)
  }),
  // A grid batch: one transaction that checks each row's hash before it changes it.
  z.strictObject({
    id: z.number().int().nonnegative(),
    op: z.literal('applyBatch'),
    table: z.string(),
    /** The table's facts hash at the capture: a changed table refuses the batch. */
    factsHash: z.string().regex(/^[0-9a-f]{64}$/),
    key: sqliteKeySchema,
    statements: z
      .array(
        z.strictObject({
          kind: z.enum(['update', 'delete', 'insert']),
          sql: z.string(),
          /**
           * The values the statement sets, before the key's: text, NULL, or a number for a column
           * with no type, which keeps a number a number.
           */
          values: z.array(z.union([z.string(), z.number(), z.null()])).max(4096),
          /** An update's or a delete's row: its key and its hash at the capture. */
          row: z
            .strictObject({
              key: z.array(sqliteKeyValueSchema).min(1).max(64),
              hash: z.string().regex(/^[0-9a-f]{64}$/)
            })
            .optional()
        })
      )
      .min(1)
      .max(10_000)
  })
]);

export type SqliteHostRequest = z.infer<typeof sqliteHostRequestSchema>;

/** Distributes `Omit` over the union, so each request keeps its own fields. */
export type SqliteHostRequestBody = SqliteHostRequest extends infer R
  ? R extends SqliteHostRequest
    ? Omit<R, 'id'>
    : never
  : never;

/** What `open` answers: the file's facts that Test Connection shows. */
export interface SqliteOpenAnswer {
  version: string;
  pageSize: number;
  journalMode: string;
  fileBytes: number;
}

/** One column of a read: its name as the statement gives it, and its declared type or null. */
export interface SqliteColumn {
  name: string;
  declaredType: string | null;
}

/** What `query` answers: the columns, at most `cap` rows, and whether more rows were left. */
export interface SqliteQueryAnswer {
  columns: SqliteColumn[];
  rows: SqliteCell[][];
  more: boolean;
  /** The rows stopped at `budgetBytes`; `more` is then false, because the read did not go on. */
  byteLimited?: true;
}

/** What `run` answers: the rows the write changed and the last inserted rowid, as text. */
export interface SqliteRunAnswer {
  changes: number;
  lastInsertRowid: string;
  /** A write with RETURNING: its rows, as a read answers them. */
  returned?: SqliteQueryAnswer;
}

export interface SqliteClassifyAnswer {
  statementClass: SqliteStatementClass;
}

/** One column of a table, from `pragma_table_xinfo`. */
export interface SqliteTableColumn {
  cid: number;
  name: string;
  /** The declared type, as written; '' for none. */
  type: string;
  notNull: boolean;
  hasDefault: boolean;
  /** The column's place in the primary key, from 1; 0 for none. */
  pk: number;
  /** 0 a plain column, 1 a hidden column of a virtual table, 2 and 3 a generated column. */
  hidden: number;
}

/** What `tableFacts` answers: the object's type in `main`, and its columns; null for none. */
export interface SqliteTableFactsAnswer {
  /** `table`, `view`, `virtual` or `shadow`, from `pragma_table_list`; null when it is not there. */
  type: string | null;
  withoutRowid: boolean;
  /** A STRICT table: an `ANY` column keeps each value's class as given. */
  strict: boolean;
  columns: SqliteTableColumn[];
  /** SHA-256 of the facts above: a grid batch checks that the table did not change. */
  hash: string;
}

/**
 * What `applyBatch` answers: committed with the rows each statement changed, or the first
 * statement whose row changed or is gone, or a table that changed; then nothing was written.
 */
export type SqliteApplyAnswer =
  | { outcome: 'committed'; affected: number }
  | { outcome: 'conflict'; index: number }
  | { outcome: 'schema-changed' }
  /** SQLite refused a statement: the batch rolled back, and the error names its statement. */
  | { outcome: 'failed'; index: number; code: string; message: string };

/** What `openCursor` answers: the statement's columns. */
export interface SqliteCursorAnswer {
  columns: SqliteColumn[];
}

/** What `nextRows` answers: whole values, never cut, and whether the statement ended. */
export interface SqliteRowsAnswer {
  rows: SqliteCell[][];
  done: boolean;
}

/**
 * A batch as the write executor sends it: a grid batch (`applyBatch`) or an import batch
 * (`importRows`), with no ID. Both answer `SqliteApplyAnswer`.
 */
export type SqliteBatchRequest =
  | Omit<Extract<SqliteHostRequest, { op: 'applyBatch' }>, 'id'>
  | Omit<Extract<SqliteHostRequest, { op: 'importRows' }>, 'id'>;

/** What `rowHashes` answers: a row's SHA-256 for each key; null when not exactly one row has it. */
export interface SqliteRowHashesAnswer {
  hashes: (string | null)[];
}

export const sqliteHostAnswerSchema = z.union([
  z.strictObject({ id: z.number().int(), ok: z.literal(true), value: z.unknown() }),
  z.strictObject({
    id: z.number().int(),
    ok: z.literal(false),
    error: z.strictObject({ code: z.string(), message: z.string() })
  })
]);

export type SqliteHostAnswer = z.infer<typeof sqliteHostAnswerSchema>;
