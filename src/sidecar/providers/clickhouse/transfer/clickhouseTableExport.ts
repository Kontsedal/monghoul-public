/**
 * ClickHouse's table reader for an export. One HTTP request on a lease
 * of the profile, with a run's settings (`readSettings`): `readonly = 2`, the export's time limit,
 * and the settings that keep a value's exact text. The rows stream in; the caller writes each batch
 * before the next is read, so the request's own flow control holds the server back. The export's
 * operation ID is the `query_id`, so a Stop sends a KILL of it and then ends the request.
 *
 * A user with `readonly = 1` may set no setting: the server's own limits hold, and NaN and
 * infinity come as NULL and decimals without trailing zeros, which the read's notices say.
 */

import { kindOfEngine } from '@shared/providers/clickhouse/clickhouseLocator';
import { type BrowseLocator, browseDatabaseOf } from '@shared/providers/providerTab';
import { SQL_EXPORT_BATCH_ROWS, SQL_EXPORT_LIMIT_MS } from '@shared/providers/sql/sqlLimits';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import type { SamplePlan } from '@shared/providers/sql/sqlTableStatements';
import { hideSecrets } from '../../profile/secretText';
import {
  DEADLINE_SLACK_MS,
  ReadTimeLimitError,
  readDatabaseOf,
  readSignal,
  rowBytes,
  SampleTargetMissingError,
  type SqlExportTable,
  type SqlExportValue,
  type SqlTableBatchSink,
  type SqlTableRead,
  type SqlTableReader,
  type SqlTableReadRequest,
  UnboundedSampleError
} from '../../sql/transfer/sqlTableReader';
import { readCatalog } from '../catalog/clickhouseCatalogSql';
import type { ClickhouseContexts, ClickhouseTarget } from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import { sendRequest } from '../client/clickhouseHttp';
import { killClickhouseQuery } from '../client/clickhouseKill';
import { readRows } from '../client/clickhouseRows';
import {
  constrainedQuoteNotice,
  constrainedValuesNotice,
  holdsFloatOrDecimal,
  JSON_BYTES_NOTICE,
  NESTED_BYTES_NOTICE,
  openReadAnswer,
  READONLY_VALUES_NOTICE
} from '../run/clickhouseReads';
import { clickhouseCellText, clickhouseColumnsOf } from '../run/clickhouseResult';
import { clickhouseFilterProblem } from '../statements/clickhouseFilterCheck';
import { clickhouseParamsOf } from '../statements/clickhouseParams';
import { clickhouseSecrets, redactClickhouseText } from '../statements/clickhouseRedaction';

/** The tables, views and materialized views of a database; no dictionary, no inner table. */
const TABLES_SQL = `SELECT name, engine FROM system.tables
  WHERE database = {db:String} AND is_temporary = 0 AND engine != 'Dictionary'
    AND NOT startsWith(name, '.inner')
  ORDER BY name LIMIT {limit:UInt32}`;

/** A table's engine, sampling key and stored rows (null for a view). */
const SAMPLE_FACTS_SQL = `SELECT engine, sampling_key, total_rows FROM system.tables
  WHERE database = {db:String} AND name = {name:String} LIMIT 1`;

/** The engines whose read `LIMIT` bounds: the MergeTree family, the Log family, Memory, a materialized view's storage. */
const BOUNDED_ENGINE = /MergeTree$|^(Log|TinyLog|StripeLog|Memory|MaterializedView)$/;

/**
 * The read's error with the statement's secret values hidden: a ClickHouse error echoes its statement, and the export shows the text in a refusal, a toast and
 * the app log. A new error, so its stack holds no old text either.
 */
export function withoutStatementSecrets(error: unknown, text: string): unknown {
  if (!(error instanceof Error)) return error;
  const secrets = clickhouseSecrets(text);
  const message = secrets
    ? hideSecrets(error.message, secrets)
    : redactClickhouseText(error.message);
  if (message === error.message) return error;
  const clean = new Error(message);
  clean.name = error.name;
  const code = (error as { code?: unknown }).code;
  if (code !== undefined) Object.assign(clean, { code });
  return clean;
}

export interface ClickhouseTableReaderDeps {
  contexts: Pick<ClickhouseContexts, 'lease'>;
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
}

/** What a file of these columns cannot hold exactly, as the run's notices say it. */
function noticesOf(
  columns: readonly SqlColumn[],
  how: {
    userReadonly: number;
    dropped: readonly string[];
    nestedBytes: boolean;
    /** A Dynamic or Variant value that was bytes, written as JSON text. */
    jsonBytes: boolean;
  }
): string[] {
  const notices: string[] = [];
  const floats = columns.some(holdsFloatOrDecimal);
  if (floats && how.userReadonly === 1) notices.push(READONLY_VALUES_NOTICE);
  const constrained = floats ? constrainedValuesNotice(how.dropped) : null;
  if (constrained !== null) notices.push(constrained);
  const quoted = columns.some((column) => column.category === 'json')
    ? constrainedQuoteNotice(how.dropped)
    : null;
  if (quoted !== null) notices.push(quoted);
  if (how.nestedBytes) notices.push(NESTED_BYTES_NOTICE);
  if (how.jsonBytes) notices.push(JSON_BYTES_NOTICE);
  return notices;
}

/**
 * Whether a read's error is its deadline: the server's max_execution_time can end the read a few
 * milliseconds before the deadline's timer, and when the deadline set that limit,
 * TIMEOUT_EXCEEDED near the deadline is the deadline.
 */
export function isDeadlineTimeout(
  deadlineBound: boolean,
  error: unknown,
  deadlineAt: number,
  now = Date.now()
): boolean {
  return (
    deadlineBound &&
    now >= deadlineAt - DEADLINE_SLACK_MS &&
    error instanceof ClickhouseServerError &&
    error.code === CLICKHOUSE_CODES.TIMEOUT_EXCEEDED
  );
}

export function clickhouseTableReader(deps: ClickhouseTableReaderDeps): SqlTableReader {
  async function read(
    request: SqlTableReadRequest,
    sink: SqlTableBatchSink
  ): Promise<SqlTableRead> {
    // One deadline over the lease, the stream and the KILL: past it the request ends and the
    // query is killed, also for a user the server's limit cannot reach.
    const { signal, timedOut, dispose } = readSignal(request.signal, request.deadlineAt);
    const target = await deps.targetOf(request.connectionId).catch((error: unknown) => {
      dispose();
      throw error;
    });
    const lease = await deps.contexts.lease(target, signal).catch((error: unknown) => {
      dispose();
      throw timedOut() ? new ReadTimeLimitError() : error;
    });
    // A Stop sends the KILL first and ends the request when it answered; a disconnect, a
    // delete or the shutdown ends the request at once.
    const requestStop = new AbortController();
    let kill: Promise<boolean> | null = null;
    const onStop = () => {
      kill = killClickhouseQuery(lease.endpoint, request.queryId);
      void kill.finally(() => requestStop.abort(signal.reason));
    };
    const onLifecycleStop = () => requestStop.abort(lease.lifecycle.reason);
    let deadlineBound = false;
    try {
      signal.throwIfAborted();
      signal.addEventListener('abort', onStop, { once: true });
      lease.lifecycle.addEventListener('abort', onLifecycleStop, { once: true });
      const limitMs = Math.max(
        1_000,
        Math.min(SQL_EXPORT_LIMIT_MS, request.deadlineAt - Date.now())
      );
      // The deadline set the server's limit: its timeout and the deadline's timer race.
      deadlineBound = limitMs < SQL_EXPORT_LIMIT_MS;
      const { answer, dropped } = await openReadAnswer(sendRequest, lease, {
        text: request.text,
        queryId: request.queryId,
        database: readDatabaseOf(request),
        // A query export's `{name:Type}` values, as its Run sends them.
        ...(request.query
          ? { params: clickhouseParamsOf(request.text, request.query.parameters) }
          : {}),
        limitMs,
        deadlineAt: request.deadlineAt,
        signal: requestStop.signal
      });
      let columns: SqlColumn[] = [];
      let batch: SqlExportValue[][] = [];
      let bytesCells = 0;
      let rowCount = 0;
      let bytes = 0;
      let stoppedAtBytes = false;
      let nestedBytes = false;
      let jsonBytes = false;
      for await (const item of readRows(answer.body, answer.exceptionTag)) {
        if (item.kind === 'head') {
          columns = clickhouseColumnsOf(item.names, item.types, answer.timezone);
          await sink.columns(columns);
          continue;
        }
        let rowBytesCells = 0;
        const row = item.tokens.map((token, i): SqlExportValue => {
          const category = columns[i]?.category;
          if (token.t === 'json' && token.lossy) nestedBytes = true;
          // A Dynamic or Variant value of bytes is JSON text, which cannot mark them.
          if (token.t === 'bytes' && category === 'json') jsonBytes = true;
          // Bytes that are not UTF-8 stay bytes, which CSV writes as \x hex and JSON as bytes.
          if (token.t === 'bytes' && category !== 'json') {
            rowBytesCells += 1;
            const hex = Buffer.from(token.bytes).toString('hex');
            return { kind: 'bytes', hex, originalBytes: token.bytes.length };
          }
          return clickhouseCellText(token, category);
        });
        // A byte budget stops before the row that passes it; leaving the loop ends the request.
        if (request.maxBytes !== undefined) {
          const size = rowBytes(row);
          if (bytes + size > request.maxBytes) {
            stoppedAtBytes = true;
            break;
          }
          bytes += size;
        }
        // Only a written row counts its bytes values.
        bytesCells += rowBytesCells;
        batch.push(row);
        if (batch.length >= SQL_EXPORT_BATCH_ROWS) {
          await sink.rows(batch);
          rowCount += batch.length;
          batch = [];
        }
      }
      if (batch.length > 0) {
        await sink.rows(batch);
        rowCount += batch.length;
      }
      if (!stoppedAtBytes) signal.throwIfAborted();
      return {
        rowCount,
        notices: noticesOf(columns, {
          userReadonly: lease.userReadonly,
          dropped,
          nestedBytes,
          jsonBytes
        }),
        ...(bytesCells > 0 ? { bytesCells } : {}),
        ...(stoppedAtBytes ? { stoppedAtBytes: true as const } : {}),
        // NaN and infinity came as NULL, so a float column's NULLs are not known.
        ...(lease.userReadonly === 1 && columns.some((column) => column.category === 'float')
          ? { nullsUnknown: true as const }
          : {})
      };
    } catch (error) {
      if (signal.aborted) {
        if (!lease.lifecycle.aborted) {
          await (kill ?? killClickhouseQuery(lease.endpoint, request.queryId)).catch(() => false);
        }
        if (timedOut()) throw new ReadTimeLimitError();
        throw request.signal.reason ?? error;
      }
      if (isDeadlineTimeout(deadlineBound, error, request.deadlineAt))
        throw new ReadTimeLimitError();
      throw withoutStatementSecrets(error, request.text);
    } finally {
      dispose();
      signal.removeEventListener('abort', onStop);
      lease.lifecycle.removeEventListener('abort', onLifecycleStop);
      requestStop.abort();
      lease.release();
    }
  }

  async function listTables(
    connectionId: string,
    database: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SqlExportTable[]> {
    const target = await deps.targetOf(connectionId);
    const rows = await readCatalog(
      deps.contexts,
      target,
      TABLES_SQL,
      { db: database, limit },
      signal
    );
    return rows.flatMap(({ values }) => {
      const [name, engine] = values;
      // A name that is not UTF-8 has no row, as the tree shows none.
      if (typeof name !== 'string' || name.includes('\u0000')) return [];
      return [
        {
          locator: {
            version: 1 as const,
            providerId: 'clickhouse' as const,
            kind: kindOfEngine(engine ?? ''),
            database,
            name
          }
        }
      ];
    });
  }

  /**
   * `SAMPLE n` on a table with a sampling key, else the first rows. A user with
   * `readonly = 1` may set no time limit, so for an engine whose read `LIMIT` does not bound (a
   * plain view, Distributed, Merge, a URL or S3 table) the sample is refused.
   */
  async function samplePlan(
    connectionId: string,
    locator: BrowseLocator,
    _rows: number,
    signal?: AbortSignal
  ): Promise<{ plan: SamplePlan; estimate: number | null }> {
    const target = await deps.targetOf(connectionId);
    const [found] = await readCatalog(
      deps.contexts,
      target,
      SAMPLE_FACTS_SQL,
      { db: browseDatabaseOf(locator), name: locator.name },
      signal
    );
    if (!found) throw new SampleTargetMissingError(locator.name);
    const [engineValue, samplingKey, totalRows] = found.values;
    const engine = engineValue ?? '';
    if (!BOUNDED_ENGINE.test(engine)) {
      const lease = await deps.contexts.lease(target, signal);
      const readonly = lease.userReadonly;
      lease.release();
      if (readonly === 1) throw new UnboundedSampleError(engine);
    }
    const estimate =
      typeof totalRows === 'string' && /^\d+$/.test(totalRows) ? Number(totalRows) : null;
    return {
      plan:
        typeof samplingKey === 'string' && samplingKey !== ''
          ? { method: 'sample' }
          : { method: 'first-rows' },
      estimate
    };
  }

  return {
    providerId: 'clickhouse',
    filterProblem: async (_locator, filter) => clickhouseFilterProblem(filter),
    read,
    listTables,
    samplePlan
  };
}
