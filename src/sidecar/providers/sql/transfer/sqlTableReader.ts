/** What a SQL engine gives a table export and a Schema Analysis; one reader per engine. */
import { type BrowseLocator, browseDatabaseOf } from '@shared/providers/providerTab';
import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import type { SqlBytesCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import type { SamplePlan } from '@shared/providers/sql/sqlTableStatements';

/** A SQL draft's statement with its parameter values, for a query export. */
interface SqlQueryReadTarget {
  database: string;
  /** PostgreSQL's search path: one schema, or null for the session's default path. */
  schema: string | null;
  /** The values the statement binds, in the order the engine binds them. */
  parameters: SqlParameter[];
}

/** One read of a whole statement: a table's (`locator`) or a draft's query (`query`). */
export type SqlTableReadRequest = {
  connectionId: string;
  /** The exact text: `selectAllStatement` of the locator, or the draft's statement. */
  text: string;
  /** The run's label on the server: PostgreSQL's `application_name`, ClickHouse's `query_id`. */
  queryId: string;
  /** One deadline (epoch ms) over lease, stream and cleanup; past it `ReadTimeLimitError`. */
  deadlineAt: number;
  signal: AbortSignal;
  /** A byte cap on values (a Schema Analysis sample); no row past it is kept. */
  maxBytes?: number;
} & (
  | {
      /** The table the statement reads: its database is the read's. */
      locator: BrowseLocator;
      query?: undefined;
    }
  | { locator?: undefined; query: SqlQueryReadTarget }
);

/** The database a read connects to: the table's, or the draft's. */
export const readDatabaseOf = (request: SqlTableReadRequest): string =>
  request.query ? request.query.database : browseDatabaseOf(request.locator);

/** Exact text, NULL, or non-UTF-8 bytes (ClickHouse only), never cut. */
export type SqlExportValue = string | null | SqlBytesCell;

/** Where the read puts its columns and rows; the read waits for each call. */
export interface SqlTableBatchSink {
  columns(columns: readonly SqlColumn[]): Promise<void>;
  rows(rows: readonly (readonly SqlExportValue[])[]): Promise<void>;
}

/** What a read that ended gives back. */
export interface SqlTableRead {
  rowCount: number;
  /** What the file cannot hold exactly, such as `READONLY_VALUES_NOTICE`. */
  notices: string[];
  /** Non-UTF-8 values written, which an export mentions once. */
  bytesCells?: number;
  /** The read stopped at `maxBytes` before the statement's end. */
  stoppedAtBytes?: true;
  /** NaN and infinity came as NULL (ClickHouse `readonly = 1`), so float NULLs are uncertain. */
  nullsUnknown?: true;
}

/** A server timeout within this margin of the deadline counts as the deadline. */
export const DEADLINE_SLACK_MS = 1_000;

export class ReadTimeLimitError extends Error {
  constructor() {
    super('The read passed its time limit.');
    this.name = 'ReadTimeLimitError';
  }
}

/** The caller's signal plus the deadline; `timedOut()` tells which ended it. */
export function readSignal(signal: AbortSignal, deadlineAt: number) {
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new ReadTimeLimitError()),
    Math.max(1, deadlineAt - Date.now())
  );
  return {
    signal: AbortSignal.any([signal, deadline.signal]),
    timedOut: () => deadline.signal.aborted && !signal.aborted,
    /** Clears the timer: a read calls it when it ends. */
    dispose: () => clearTimeout(timer)
  };
}

/** An export's notice of values that were bytes that are not UTF-8 text. */
export const bytesCellsNotice = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'value was' : 'values were'} bytes that are not UTF-8 text. CSV and Excel write them as \\x and their hex, which a text can also be; JSON writes them as {"kind": "bytes", "hex": ...}.`;

/** The UTF-8 bytes of a row's values; a bytes value counts its hex, as a file writes it. */
export function rowBytes(row: readonly SqlExportValue[]): number {
  let bytes = 0;
  for (const cell of row) {
    if (cell === null) continue;
    bytes += typeof cell === 'string' ? Buffer.byteLength(cell, 'utf8') : cell.hex.length + 2;
  }
  return bytes;
}

/** One relation a database export can write. */
export interface SqlExportTable {
  locator: BrowseLocator;
}

export interface SqlTableReader {
  providerId: string;
  /** Why a filter is not one condition to this engine, or null. */
  filterProblem(locator: BrowseLocator, filter: string): Promise<string | null>;
  /** A stop ends the statement on the server and rejects with the signal's reason. */
  read(request: SqlTableReadRequest, sink: SqlTableBatchSink): Promise<SqlTableRead>;
  /** Tables and views in name order, at most `limit`. */
  listTables(
    connectionId: string,
    database: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SqlExportTable[]>;
  /** The sampling plan and row estimate; an unboundable sample throws `UnboundedSampleError`. */
  samplePlan(
    connectionId: string,
    locator: BrowseLocator,
    rows: number,
    signal?: AbortSignal
  ): Promise<{ plan: SamplePlan; estimate: number | null }>;
  /** Type names the read could not give: PostgreSQL's would close its cursor. */
  nameTypes?(
    connectionId: string,
    database: string,
    columns: readonly SqlColumn[],
    signal?: AbortSignal
  ): Promise<SqlColumn[]>;
}

/** A sample that LIMIT does not bound, for a user that may set no time limit. */
export class UnboundedSampleError extends Error {
  constructor(engine: string) {
    super(
      `This user cannot set a time limit, so Monghoul does not sample a ${engine} table: LIMIT does not bound the work of its read.`
    );
    this.name = 'UnboundedSampleError';
  }
}

/** The relation the catalog read did not find. */
export class SampleTargetMissingError extends Error {
  constructor(name: string) {
    super(`${name} was not found. Refresh the tree.`);
    this.name = 'SampleTargetMissingError';
  }
}
