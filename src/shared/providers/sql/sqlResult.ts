/**
 * The result envelope of every SQL engine, shaped as PostgreSQL's with the provider as tag. Each
 * engine's strict schema is in `sidecar/providers/sql/run/sqlResultSchema.ts`.
 */

import type { SqlColumn, TabularPayload } from '../tabular';
import type { SqlExplainRequest } from './sqlExplain';
import type { SqlProviderId } from './sqlRequest';

// The tabular types live in `../tabular.ts`; these names stay importable here.
export type {
  SqlBytesCell,
  SqlCategory,
  SqlCell,
  SqlColumn,
  SqlCompletenessReason,
  TabularPayload
} from '../tabular';
export {
  columnSignature,
  columnSignatureKey,
  isBytesCell,
  isCutCell,
  sqlValueBytes
} from '../tabular';

/** The version of the stored and published envelope. */
export const SQL_RESULT_VERSION = 1;

/** A write with no RETURNING: its command tag and count. Never charted or exported. */
interface SqlCommandPayload {
  kind: 'command';
  command: string;
  /** A decimal count, or `null` when the server gave none; never the returned rows. */
  affectedRows: string | null;
}

/** The COMMIT went out with no reply. App text with no values, so it is always stored. */
export const WRITE_OUTCOME_UNKNOWN_TEXT =
  'The commit was not confirmed, so the write may be saved. Check the database before you run it again.';

/** Never sent, rolled back, committed, unknown, or `pending` in an open transaction. */
export type SqlWriteOutcome =
  'not-dispatched' | 'rolled-back' | 'committed' | 'unknown' | 'pending';

/** A statement's class, as the engine's classifier gives it. */
export type SqlResultClass = 'read' | 'dml' | 'ddl';

/** A safe error. `detail`, `hint` and `constraint` are session-only: they can quote values. */
export interface ProviderError {
  code: string;
  message: string;
  retryable: boolean;
  sqlState?: string;
  /** ClickHouse's error number, such as 62 for SYNTAX_ERROR. */
  serverCode?: number;
  /** Such as ClickHouse's SYNTAX_ERROR or SQLite's SQLITE_BUSY. */
  serverCodeName?: string;
  /** A UTF-16 offset into the executed text. */
  position?: number;
  detail?: string;
  hint?: string;
  constraint?: string;
  /** The grid change the error belongs to, by its place in the batch. */
  changeIndex?: number;
}

/** A ClickHouse batch change's outcome, read back after the write; a batch can end in part. */
export type SqlChangeStatus = 'applied' | 'not-applied' | 'unknown';

/** One change of a ClickHouse grid batch and where it ended. `detail` quotes no value. */
export interface SqlChangeOutcome {
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  status: SqlChangeStatus;
  detail: string | null;
}

/** The most tables a SQLite Explain's table stats name, and the most stat1 rows of each. */
export const SQLITE_TABLE_STATS_TABLES_MAX = 64;
export const SQLITE_TABLE_STATS_ROWS_MAX = 64;
/** The longest name and the longest `stat` text the table stats keep; a longer one is left out. */
export const SQLITE_TABLE_STATS_TEXT_MAX = 1000;

/**
 * Which plan names are tables of `main`, with their `sqlite_stat1` rows; other names are aliases.
 */
export interface SqliteTableStats {
  /** The file has `sqlite_stat1`: ANALYZE ran on it at some time. */
  stat1: boolean;
  /** Each name of the plan that is a table of `main`, as the file names it, with its stat1 rows. */
  tables: Array<{ name: string; stats: Array<{ index: string | null; stat: string }> }>;
}

export interface SqlNotice {
  severity: string;
  code?: string;
  message: string;
}

export interface SqlResult {
  version: typeof SQL_RESULT_VERSION;
  providerId: SqlProviderId;
  operationId: string;
  requestDigest: string;
  /** `unknown`: a write's COMMIT went out and no reply said how it ended (WRITE_OUTCOME_UNKNOWN). */
  status: 'success' | 'error' | 'cancelled' | 'unknown';
  executedAt: string;
  executionTimeMs: number;
  connectionTimeMs: number;
  resultLimit: number;
  /** The window's first row, 0-based; absent means 0. */
  rowOffset?: number;
  statementClass: SqlResultClass;
  /** The revision the run read; a higher tab revision makes this a `Previous result`. */
  requestRevision?: number;
  /** The sent part of the text as UTF-16 offsets; lookups read only it. */
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  command?: string;
  /** Rows (a read or RETURNING), or a write's command summary. */
  payload?: TabularPayload | SqlCommandPayload;
  /** A write's count from its command tag, as decimal text; `null` when the server gave none. */
  affectedRows?: string | null;
  /** A write whose count is not the statement's own: a SELECT with a data-modifying CTE. */
  countUnavailable?: boolean;
  /** A write's commit outcome; a read has none. */
  writeOutcome?: SqlWriteOutcome;
  /** When the server acknowledged a write's COMMIT. */
  commitAcknowledgedAt?: string;
  error?: ProviderError;
  notices?: SqlNotice[];
  /** More than 100 notices, or one cut at 4 KiB. */
  noticesTruncated?: boolean;
  /** Stored copy of an off-disk profile: columns but no rows or notices, and a generic error. */
  rowsWithheld?: true;
  /** A bound value may appear in the error, so an assistant reads a fixed text. */
  boundValues?: true;
  /** From an open Manual-commit transaction, so an assistant reads none of its rows. */
  inTransaction?: true;
  /** Ran outside a transaction block, such as VACUUM. */
  noTransaction?: true;
  cancellation?: { reason: string; confirmation: string };
  /** ClickHouse's read summary, as decimal text. */
  serverStats?: { readRows: string; readBytes: string };
  /** ClickHouse's `EXPLAIN ESTIMATE` totals, as decimal text. */
  estimate?: { parts: string; rows: string; marks: string };
  /** SQLite's table facts for the plan; absent if the read failed. */
  tableStats?: SqliteTableStats;
  /** The Explain request sent; absent for a typed EXPLAIN and older results. */
  explain?: SqlExplainRequest;
  /** Each change's outcome in `changeIndex` order; a batch can end in part. */
  changes?: SqlChangeOutcome[];
  /** The summary table of a script's statements, with their outcomes and kept results. */
  script?: SqlScript;
}

/** One statement of a script and how it ended. */
export interface SqlScriptStep {
  /** Its place in the script, from 0. */
  index: number;
  /** Its place in the saved text the script ran. */
  sourceStartUtf16: number;
  sourceEndUtf16: number;
  command: string;
  /**
   * `skipped`: an earlier statement stopped the script. `rolled-back`: its transaction did not
   * commit.
   */
  status: 'success' | 'error' | 'cancelled' | 'unknown' | 'skipped' | 'rolled-back';
  executionTimeMs: number;
  /** A write's count from its command tag, as decimal text; null when the server gave none. */
  affectedRows?: string | null;
  writeOutcome?: SqlWriteOutcome;
  /** The rows a read returned. */
  rowCount?: number;
  error?: { code: string; message: string };
  /** Its result's place in `SqlScript.results`; absent when the script kept no grid of it. */
  result?: number;
}

/** A script's statements and the results it kept, at most `SQL_SCRIPT_MAX_GRIDS`. */
interface SqlScript {
  steps: SqlScriptStep[];
  results: SqlResult[];
}

/** A result's rows, when it has a table: a read, or a write's RETURNING rows. */
export function tabularOf(result: SqlResult | null | undefined): TabularPayload | undefined {
  return result?.payload?.kind === 'tabular' ? result.payload : undefined;
}

/**
 * What the grid, copies, exports and chart read: a SQL result or a payload such as a Redis value.
 */
export type TabularSource = SqlResult | TabularPayload;

/** A payload's `kind` is `tabular`; a `SqlResult` has none. */
export function asTabular(source: TabularSource | null | undefined): TabularPayload | undefined {
  if (!source) return undefined;
  return 'kind' in source && source.kind === 'tabular' ? source : tabularOf(source as SqlResult);
}

/** Whether a result is a write's: its class is not `read`. */
export function isWriteResult(result: Pick<SqlResult, 'statementClass'>): boolean {
  return result.statementClass !== 'read';
}

/** The one relation all columns come from, for Open table; computed columns have none. */
export function sourceRelationOid(columns: readonly SqlColumn[]): string | undefined {
  const first = columns[0]?.source?.relationOid;
  if (first === undefined) return undefined;
  return columns.every((column) => column.source?.relationOid === first) ? first : undefined;
}
