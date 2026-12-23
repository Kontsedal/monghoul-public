/**
 * ClickHouse's writer of an Import into Table, the engine half of
 * `dataTransfer/import/sqlTableImportRouter.ts`, as `postgresqlTableImport.ts`.
 * - `describe` reads `system.tables` and `system.columns` now; views, materialized views,
 *   dictionaries and engines that answer before storing (Buffer, Distributed) are refused, and
 *   MATERIALIZED, ALIAS, EPHEMERAL and aggregate state columns take no value. No upsert.
 * - `writeBatch` checks every value and builds the TabSeparated body before sending, then runs the
 *   stored batch through the coordinator as `table-import-batch` (`clickhouseImportExecutor.ts`)
 *   under the import's operation, with no log row of its own. An INSERT's server error is `unknown`
 *   (earlier blocks may be saved). Clear table, then insert sends the TRUNCATE first under
 *   `<batch>:clear`. It never throws.
 * - A committed batch counts the rows sent (`written_rows` includes materialized view writes); for
 *   a table no view reads, a differing `written_rows` makes the batch unknown.
 * - `generationFacts` gives Generate Data the parsed types with the session zone, sorting key,
 *   CHECK count and refusals (`clickhouseGenerateFacts.ts`).
 * - Every input setting that changes how TabSeparated is read is pinned, because a user profile
 *   could otherwise skip lines, tolerate failures or change the NULL or date form silently.
 */
import { createHash } from 'node:crypto';
import { CH_CLIENT_DEADLINE_EXTRA_MS } from '@shared/providers/clickhouse/clickhouseLimits';
import { kindOfEngine } from '@shared/providers/clickhouse/clickhouseLocator';
import type { ClickhouseImportBatchRequest } from '@shared/providers/clickhouse/clickhouseRequest';
import type { BrowseLocator, ClickhouseObjectLocator } from '@shared/providers/providerTab';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  CLICKHOUSE_UPSERT_TEXT,
  IMPORT_TABLE_GONE_TEXT,
  IMPORT_TABLE_ONLY_TEXT,
  importEngineText
} from '@shared/providers/sql/sqlTableImport';
import type { CoordinatedOutcome } from '../../run/queryRunCoordinator';
import type { QueryRunInput } from '../../run/queryRunTypes';
import type { SqlRunProfile } from '../../sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlImportBatchOutcome,
  SqlImportDescribed,
  SqlTableWriter
} from '../../sql/transfer/sqlTableWriter';
import { readCatalog } from '../catalog/clickhouseCatalogSql';
import type { ClickhouseContexts, ClickhouseTarget } from '../client/clickhouseContexts';
import type { ClickhouseRunProfile } from '../run/clickhouseExecutor';
import { generationFactsOf } from './clickhouseGenerateFacts';
import type { ClickhouseImportBatches, PreparedImportBatch } from './clickhouseImportExecutor';
import {
  type ChImportEngine,
  clearStatementOf,
  columnsOf,
  IMPORT_ENGINES,
  importColumnsOf,
  insertStatementOf,
  reviewStatementOf,
  rowOfServerError,
  tsvBody
} from './clickhouseImportStatements';

/** The rows of a batch: one data part each, so far fewer parts than PostgreSQL's 500. */
const CLICKHOUSE_IMPORT_BATCH_ROWS = 5_000;

/** A batch gets at least this long, also on a profile with a short query time limit. */
const BATCH_TIME_MS = 60_000;

/**
 * The import's settings: NULL into a non-Nullable column is an error, never the type's default;
 * the error names the exact row; no row is skipped; the reader reads the body as `tsvBody` built
 * it, whatever the server user's profile sets.
 */
export const IMPORT_SETTINGS = {
  input_format_null_as_default: 0,
  input_format_parallel_parsing: 0,
  input_format_allow_errors_num: 0,
  input_format_allow_errors_ratio: 0,
  input_format_tsv_skip_first_lines: 0,
  format_tsv_null_representation: '\\N',
  input_format_tsv_empty_as_default: 0,
  input_format_tsv_crlf_end_of_line: 0,
  input_format_tsv_allow_variable_number_of_columns: 0,
  input_format_tsv_detect_header: 0,
  input_format_tsv_skip_trailing_empty_lines: 0,
  date_time_input_format: 'basic',
  // 26.8's `input_format` wins over the statement's FORMAT (26.3 has no such setting: the writer
  // drops it on 115); enum numbers, bool words, IP defaults and a float's last digits change
  // values with no error.
  input_format: 'TabSeparated',
  input_format_tsv_enum_as_number: 0,
  bool_true_representation: 'true',
  bool_false_representation: 'false',
  input_format_ipv4_default_on_conversion_error: 0,
  input_format_ipv6_default_on_conversion_error: 0,
  cast_ipv4_ipv6_default_on_conversion_error: 0,
  precise_float_parsing: 1
} as const;

/**
 * The note of an import into a table with a TTL. The server drops a row past the TTL at the
 * insert, and `written_rows` still counts it, so the count can name rows the table does not hold
 * (seen on 26.3 and 26.8).
 */
export const IMPORT_TTL_TEXT =
  'The table has a TTL. ClickHouse removes rows past it, also at the insert, so the table can hold fewer rows than this count.';

/** The text of a committed batch whose server count differs from the rows sent. */
export const IMPORT_COUNT_TEXT = (written: string, sent: number) =>
  `The server wrote ${written} rows for the ${sent} rows sent. Check the table before you import again.`;

/** The longest statement the URL carries; ClickHouse refuses a URL over 1 MiB. */
const MAX_STATEMENT_BYTES = 256 * 1024;

const TABLE_SQL = `SELECT engine, sorting_key, timezone(), length(dependencies_table),
  position(engine_full, ' TTL ') > 0
FROM system.tables
WHERE database = {db:String} AND name = {name:String} AND is_temporary = 0`;

/** The table of a generation: as `TABLE_SQL`, with its `CREATE` text for the CHECK count. */
const GENERATE_TABLE_SQL = `SELECT engine, timezone(), create_table_query
FROM system.tables
WHERE database = {db:String} AND name = {name:String} AND is_temporary = 0`;

const COLUMNS_SQL = `SELECT name, type, default_kind, is_in_sorting_key FROM system.columns
WHERE database = {db:String} AND table = {name:String} ORDER BY position`;

export interface ClickhouseTableWriterDeps {
  contexts: Pick<ClickhouseContexts, 'lease'>;
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
  batches: ClickhouseImportBatches;
  /** The coordinator's run of one request. */
  run(
    input: QueryRunInput<ClickhouseImportBatchRequest, object, ClickhouseRunProfile>
  ): Promise<CoordinatedOutcome<SqlResult>>;
  /** What a ClickHouse write changes: the windows hear it, the catalog for DDL. */
  afterWrite(
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ): void;
}

const objectOf = (locator: BrowseLocator) => locator as ClickhouseObjectLocator;

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

/**
 * A request's outcome from the coordinator's. `rows` is the count of a committed INSERT; with
 * `exact`, the server's count must be the same.
 */
function requestOutcome(
  outcome: CoordinatedOutcome<SqlResult>,
  rows: number,
  exact: boolean
): SqlImportBatchOutcome {
  if (outcome.state === 'rejected') {
    return {
      status: 'failed',
      code: outcome.result.error?.code ?? 'REJECTED',
      message: outcome.message
    };
  }
  const { result } = outcome;
  if (outcome.status === 'unknown' || result.writeOutcome === 'unknown') {
    const message = result.error?.message ?? 'No answer said whether the batch was saved.';
    const rowIndex = rows > 0 ? rowOfServerError(message, rows) : undefined;
    return { status: 'unknown', message, ...(rowIndex === undefined ? {} : { rowIndex }) };
  }
  if (outcome.status === 'success') {
    const written = result.affectedRows;
    if (exact && written !== null && written !== undefined && written !== String(rows)) {
      return { status: 'unknown', message: IMPORT_COUNT_TEXT(written, rows) };
    }
    return { status: 'committed', rows };
  }
  if (outcome.status === 'cancelled') return { status: 'cancelled' };
  const error = result.error;
  return {
    status: 'failed',
    code: error?.code ?? 'QUERY_FAILED',
    message: error?.message ?? 'The batch failed.'
  };
}

/** The text a cleared table adds to a batch that did not commit. */
function afterClear(outcome: SqlImportBatchOutcome): SqlImportBatchOutcome {
  if (outcome.status === 'failed' || outcome.status === 'refused') {
    return {
      ...outcome,
      message: `The table was cleared and no row was written. ${outcome.message}`
    };
  }
  if (outcome.status === 'unknown') {
    return { ...outcome, message: `The table was cleared. ${outcome.message}` };
  }
  if (outcome.status === 'cancelled') {
    return { status: 'cancelled', message: 'The table was cleared and no row was written.' };
  }
  return outcome;
}

export function clickhouseTableWriter(deps: ClickhouseTableWriterDeps): SqlTableWriter {
  /** One request through the coordinator, its stored batch removed after it. */
  async function runRequest(
    batch: SqlImportBatch,
    operationId: string,
    prepared: PreparedImportBatch,
    digest: string,
    rows: number,
    exact = false
  ): Promise<SqlImportBatchOutcome> {
    const profile = batch.profile as SqlRunProfile & ClickhouseRunProfile;
    deps.batches.put(operationId, prepared);
    try {
      const outcome = await deps.run({
        operationId,
        profile,
        configRevision: profile.target.revision,
        request: {
          version: 1,
          providerId: CLICKHOUSE_PROVIDER_ID,
          kind: 'table-import-batch',
          database: prepared.database,
          batchId: operationId,
          digest
        },
        origin: 'user',
        owner: { kind: 'job', operationId: batch.importId },
        authorization: { kind: 'user' },
        policy: {},
        executionOptions: {
          resultLimit: 1,
          // The writer calls the coordinator itself, so it adds the adapter's margin: the server's
          // limit ends a slow batch with its own text before the client deadline.
          timeoutMs: prepared.timeLimitMs + CH_CLIENT_DEADLINE_EXTRA_MS
        },
        publication: 'mutation-receipt',
        activity: 'none',
        // A batch keeps no outcome and no identity once it settles; its receipt answers a repeat.
        ephemeral: true
      });
      return requestOutcome(outcome, rows, exact);
    } catch (error) {
      return {
        status: 'failed',
        code:
          (error as { code?: unknown })?.code === undefined
            ? 'QUERY_FAILED'
            : String((error as { code: unknown }).code),
        message: error instanceof Error ? error.message : String(error)
      };
    } finally {
      deps.batches.delete(operationId);
    }
  }

  return {
    providerId: CLICKHOUSE_PROVIDER_ID,
    batchRows: CLICKHOUSE_IMPORT_BATCH_ROWS,

    async describe(connectionId, locator, signal): Promise<SqlImportDescribed> {
      const { database, name } = objectOf(locator);
      const target = await deps.targetOf(connectionId);
      const parameters = { db: database, name };
      const table = (await readCatalog(deps.contexts, target, TABLE_SQL, parameters, signal))[0];
      if (!table) throw new Error(IMPORT_TABLE_GONE_TEXT);
      const engineName = text(table.values[0]);
      if (kindOfEngine(engineName) !== 'table') throw new Error(IMPORT_TABLE_ONLY_TEXT);
      if (!IMPORT_ENGINES.test(engineName)) throw new Error(importEngineText(engineName));
      const columnRows = await readCatalog(deps.contexts, target, COLUMNS_SQL, parameters, signal);
      const columns = columnRows.map((row) => ({
        name: text(row.values[0]),
        type: text(row.values[1]),
        defaultKind: text(row.values[2]),
        inKey: text(row.values[3]) === '1'
      }));
      const sortingKey = columns.filter((column) => column.inKey).map((column) => column.name);
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify([
            engineName,
            text(table.values[1]),
            columns.map((c) => [c.name, c.type, c.defaultKind, c.inKey])
          ])
        )
        .digest('hex');
      const engine: ChImportEngine = {
        database,
        name,
        engine: engineName,
        sortingKey,
        columns,
        fingerprint,
        timezone: text(table.values[2]) || 'UTC',
        views: Number(text(table.values[3]) || '0'),
        ...(text(table.values[4]) === '1' ? { ttl: true as const } : {})
      };
      return {
        table: {
          columns: importColumnsOf(engine),
          primaryKey: sortingKey,
          fingerprint,
          upsertDisabled: CLICKHOUSE_UPSERT_TEXT
        },
        engine
      };
    },

    async generationFacts(connectionId, locator, _options, signal) {
      const { database, name } = objectOf(locator);
      const target = await deps.targetOf(connectionId);
      const parameters = { db: database, name };
      const table = (
        await readCatalog(deps.contexts, target, GENERATE_TABLE_SQL, parameters, signal)
      )[0];
      if (!table) throw new Error(IMPORT_TABLE_GONE_TEXT);
      const engineName = text(table.values[0]);
      if (kindOfEngine(engineName) !== 'table') throw new Error(IMPORT_TABLE_ONLY_TEXT);
      if (!IMPORT_ENGINES.test(engineName)) throw new Error(importEngineText(engineName));
      const columnRows = await readCatalog(deps.contexts, target, COLUMNS_SQL, parameters, signal);
      return generationFactsOf(
        columnRows.map((row) => ({
          name: text(row.values[0]),
          type: text(row.values[1]),
          defaultKind: text(row.values[2]),
          inKey: text(row.values[3]) === '1'
        })),
        text(table.values[1]) || 'UTC',
        text(table.values[2])
      );
    },

    reviewStatement(_locator, described, columns, strategy) {
      return reviewStatementOf(described.engine as ChImportEngine, columns, strategy);
    },

    async writeBatch(batch: SqlImportBatch): Promise<SqlImportBatchOutcome> {
      const engine = batch.described.engine as ChImportEngine;
      if (batch.strategy === 'upsert') {
        return { status: 'failed', code: 'UPSERT_UNAVAILABLE', message: CLICKHOUSE_UPSERT_TEXT };
      }
      const statement = insertStatementOf(engine, batch.columns);
      if (Buffer.byteLength(statement, 'utf8') > MAX_STATEMENT_BYTES) {
        return {
          status: 'failed',
          code: 'STATEMENT_TOO_LONG',
          message: 'The column names are too long for one request. Map fewer columns.'
        };
      }
      // Every value is checked before any request, so a bad first row never clears the table.
      const body = tsvBody(columnsOf(engine, batch.columns), batch.rows, engine.timezone);
      if (!body.ok) return { status: 'refused', rowIndex: body.rowIndex, message: body.message };
      const profile = batch.profile as SqlRunProfile & ClickhouseRunProfile;
      const timeLimitMs = Math.max(profile.target.config.queryTimeoutMs, BATCH_TIME_MS);
      let cleared = false;
      if (batch.clearFirst) {
        const clear = clearStatementOf(engine);
        const outcome = await runRequest(
          batch,
          `${batch.operationId}:clear`,
          {
            database: engine.database,
            name: engine.name,
            text: clear,
            statementClass: 'ddl',
            command: 'TRUNCATE',
            timeLimitMs
          },
          createHash('sha256').update(clear).digest('hex'),
          0
        );
        if (outcome.status === 'unknown') {
          return {
            status: 'unknown',
            message: `The table may or may not be cleared, and no row was written. ${outcome.message}`
          };
        }
        // A TRUNCATE sends no value of the file, so its error quotes none: the stored text keeps
        // the server's text, as the toast does.
        if (outcome.status === 'failed') {
          return {
            ...outcome,
            message: `The table was not cleared: ${outcome.message}`,
            namesNoValue: true
          };
        }
        if (outcome.status !== 'committed') return outcome;
        cleared = true;
        // The router tells the windows only after a committed or unknown batch: a cleared table
        // whose INSERT then fails must be told here. A throw there does not end the batch.
        try {
          deps.afterWrite({ profile: { id: profile.id }, request: { database: engine.database } }, {
            operationId: `${batch.operationId}:clear`,
            statementClass: 'dml'
          } as SqlResult);
        } catch {
          // The windows read the table again after the import (`afterImport`).
        }
      }
      const rows = batch.rows.length;
      const digest = createHash('sha256')
        .update(statement)
        .update('\u0000')
        .update(body.body)
        .digest('hex');
      const outcome = await runRequest(
        batch,
        batch.operationId,
        {
          database: engine.database,
          name: engine.name,
          text: statement,
          statementClass: 'dml',
          command: 'INSERT',
          body: body.body,
          settings: IMPORT_SETTINGS,
          timeLimitMs
        },
        digest,
        rows,
        engine.views === 0
      );
      const noted =
        engine.ttl && outcome.status === 'committed'
          ? { ...outcome, note: IMPORT_TTL_TEXT }
          : outcome;
      return cleared ? afterClear(noted) : noted;
    },

    afterImport(profile, locator, operationId) {
      const { database } = objectOf(locator);
      // A data change: every window reads the table's rows again.
      deps.afterWrite({ profile: { id: profile.id }, request: { database } }, {
        operationId,
        statementClass: 'dml'
      } as SqlResult);
    }
  };
}
