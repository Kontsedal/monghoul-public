/**
 * The writer of an Import into Table: what the import route needs of an
 * engine. The route reads the file, maps it and cuts it into batches; the writer reads the table's
 * live catalog, builds the statements, checks each value with the engine's codec and runs each
 * batch as one write through the run coordinator, with its receipt. The route never sees SQL or a
 * driver, so the import audit holds (only the runtime reaches an engine's folder).
 */
import type { WriteStrategy } from '@shared/dataTransfer';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { SqlGenerationFacts } from '@shared/providers/sql/sqlGenerate';
import type { SqlImportCell, SqlImportTable } from '@shared/providers/sql/sqlTableImport';
import type { SqlRunProfile } from '../run/sqlProviders';

/** The table as the writer read it: the window's part, and the engine's own part for the batches. */
export interface SqlImportDescribed {
  table: SqlImportTable;
  /** The engine's facts (types, the relation's ID); only the writer reads them. */
  engine: unknown;
}

/** One batch: the rows of the mapped columns, in order. */
export interface SqlImportBatch {
  /** The batch's own operation ID: its receipt and its run. */
  operationId: string;
  /** The import's operation ID: the batch's owner. */
  importId: string;
  profile: SqlRunProfile;
  locator: BrowseLocator;
  described: SqlImportDescribed;
  columns: readonly string[];
  rows: readonly (readonly SqlImportCell[])[];
  strategy: WriteStrategy;
  /** Clear the table first, in this batch's transaction. */
  clearFirst: boolean;
}

/** How a batch ended. `rowIndex` is the place of the bad row in the batch. */
export type SqlImportBatchOutcome =
  /** `note` is what the import's toast adds, such as a table TTL that can drop rows. */
  | { status: 'committed'; rows: number; note?: string }
  /** The writer refused a value before it sent anything. */
  | { status: 'refused'; rowIndex: number; message: string }
  /**
   * The server refused the batch before it changed anything. `rowIndex` when the writer found the
   * row. `namesNoValue` when the message quotes no value of the rows, such as the server's text of
   * a failed Clear table: the stored text then keeps it, not the code only.
   */
  | { status: 'failed'; rowIndex?: number; code: string; message: string; namesNoValue?: true }
  /** Stopped before it was sent; `message` says what an earlier request of the batch changed. */
  | { status: 'cancelled'; message?: string }
  /**
   * The write went out and no answer said how it ended; for ClickHouse also a server error of an
   * INSERT, which may come after blocks were saved. `rowIndex` when the server named the row.
   */
  | { status: 'unknown'; rowIndex?: number; message: string };

export interface SqlTableWriter {
  readonly providerId: 'postgresql' | 'clickhouse' | 'sqlite';
  /** The rows of a batch, in place of `importBatchRows` (ClickHouse: one data part a batch). */
  readonly batchRows?: number;
  /** The table's live catalog, read now. Throws for a table that is gone. */
  describe(
    connectionId: string,
    locator: BrowseLocator,
    signal?: AbortSignal
  ): Promise<SqlImportDescribed>;
  /**
   * The statement the review plans and the confirm shows: one row of NULLs into the mapped
   * columns (an upsert's ON CONFLICT too), or the TRUNCATE of Clear table, then insert.
   */
  reviewStatement(
    locator: BrowseLocator,
    described: SqlImportDescribed,
    columns: readonly string[],
    strategy: WriteStrategy
  ): string;
  /** One batch as one write. Never throws for a refusal or a server error. */
  writeBatch(batch: SqlImportBatch, signal: AbortSignal): Promise<SqlImportBatchOutcome>;
  /** After an import that wrote rows: the caches and the windows hear it once. */
  afterImport(profile: SqlRunProfile, locator: BrowseLocator, operationId: string): void;
  /**
   * What Generate Data reads beside `describe`: the parsed types, the unique keys,
   * the foreign keys with up to `sampleRows` parent rows each, the CHECK count and the maxima.
   * Read now, with no write. Throws for a table that is gone, as `describe` does.
   */
  generationFacts?(
    connectionId: string,
    locator: BrowseLocator,
    options: { sampleRows: number },
    signal?: AbortSignal
  ): Promise<SqlGenerationFacts>;
}
