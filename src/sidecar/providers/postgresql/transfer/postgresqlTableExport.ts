/**
 * PostgreSQL's table reader for an export. The read follows the run's
 * steps (`PostgresqlReads.onLease`): a lease, a REPEATABLE READ READ ONLY transaction, the
 * transaction-local timeouts, the run's session label, and a cursor. It reads to the end in
 * batches, and the caller writes each batch before the next FETCH, so the memory holds one batch.
 *
 * Each FETCH has `statement_timeout` = `SQL_EXPORT_FETCH_MS`; the whole read ends at its deadline.
 * `idle_in_transaction_session_timeout` stays at 30 s: a write to disk that takes longer is a stuck
 * disk, and the server ends the transaction with a clear error. Values are the server's exact text.
 * A stop cancels the FETCH in flight and cleans up within the grace (`settleStop`).
 */
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import type { PostgresqlRelationKind } from '@shared/providers/postgresql/postgresqlLocator';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { SQL_EXPORT_BATCH_ROWS, SQL_EXPORT_FETCH_MS } from '@shared/providers/sql/sqlLimits';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { type SamplePlan, tablesamplePercent } from '@shared/providers/sql/sqlTableStatements';
import type pg from 'pg';
import {
  DEADLINE_SLACK_MS,
  ReadTimeLimitError,
  readDatabaseOf,
  readSignal,
  rowBytes,
  SampleTargetMissingError,
  type SqlExportTable,
  type SqlTableBatchSink,
  type SqlTableRead,
  type SqlTableReader,
  type SqlTableReadRequest
} from '../../sql/transfer/sqlTableReader';
import type { PostgresqlContexts, PostgresqlTarget } from '../client/postgresqlContexts';
import { openCursor } from '../client/postgresqlDriver';
import type { PostgresqlLeases } from '../client/postgresqlLeases';
import { categoryOf, columnsOf } from '../contract/postgresqlResult';
import { PG_IDLE_IN_TRANSACTION_MS, PG_LOCK_TIMEOUT_MS } from '../run/postgresqlReads';
import { beginRunSession, type RunIdentity, runLabelOf } from '../run/postgresqlRunIdentity';
import { RUN_STOPPED, StepTracker, settleStop } from '../run/postgresqlStop';
import { postgresqlFilterProblem } from '../statements/postgresqlFilterCheck';

/** The fewest and the most rows of one FETCH under a byte budget. */
const BUDGET_BATCH = { min: 1, max: SQL_EXPORT_BATCH_ROWS, first: 5 };

/**
 * The rows of the next FETCH under a byte budget: what the budget left holds at the largest row so far, and at most twice the rows
 * read so far. Small rows first and large rows after then grow a FETCH step by step, and never to
 * many times the budget at once.
 */
export function budgetBatchRows(left: number, rowsSoFar: number, largestRow: number): number {
  if (rowsSoFar === 0) return BUDGET_BATCH.first;
  const fits = Math.floor(left / Math.max(1, largestRow));
  return Math.max(BUDGET_BATCH.min, Math.min(BUDGET_BATCH.max, rowsSoFar * 2, fits));
}

/** Roll back and DISCARD ALL within the grace; false when a step failed, and the client ends. */
async function cleanup(client: pg.Client): Promise<boolean> {
  const steps = (async () => {
    await client.query('ROLLBACK');
    // It also releases the session's advisory locks.
    await client.query('DISCARD ALL');
    return true;
  })();
  steps.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PG_CANCEL_GRACE_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([steps.catch(() => false), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

/** The relations of a database an export lists: no partition, no system schema. */
const TABLES_SQL = `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND NOT c.relispartition
    AND n.nspname <> 'information_schema'
    AND n.nspname NOT LIKE 'pg\\_%'
  ORDER BY n.nspname, c.relname
  LIMIT $1`;

/** The names of type OIDs; the operator is named, so a planted `=` cannot run here. */
const TYPE_NAMES_SQL =
  'SELECT oid::text AS oid, typname, typcategory FROM pg_catalog.pg_type WHERE oid OPERATOR(pg_catalog.=) ANY($1::pg_catalog.oid[])';

/** A relation's kind and its estimated rows (`reltuples`: -1 before the first ANALYZE). */
const SAMPLE_FACTS_SQL = `SELECT c.relkind AS kind, c.reltuples::text AS estimate
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND c.relname = $2`;

/** The kinds TABLESAMPLE reads: a table, a partitioned table, a materialized view. */
const SAMPLED_KINDS = new Set(['r', 'p', 'm']);

const KIND_OF: Record<string, PostgresqlRelationKind> = {
  r: 'table',
  p: 'table',
  v: 'view',
  m: 'materialized-view',
  f: 'foreign-table'
};

export interface PostgresqlTableReaderDeps {
  leases: Pick<PostgresqlLeases, 'acquire'>;
  contexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  targetOf(connectionId: string): Promise<PostgresqlTarget>;
}

/**
 * Whether a FETCH's error is the read's deadline: the server's
 * statement timeout can end the FETCH a few milliseconds before the deadline's timer, and when the
 * deadline set that limit, the timeout is the deadline. 57014 is query_canceled; no Stop reached
 * the server, because the read's signal is not aborted on this path. An administrator's cancel
 * well before the deadline keeps its own text.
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
    (error as { code?: unknown } | null)?.code === '57014'
  );
}

export function postgresqlTableReader(deps: PostgresqlTableReaderDeps): SqlTableReader {
  async function read(
    request: SqlTableReadRequest,
    sink: SqlTableBatchSink
  ): Promise<SqlTableRead> {
    // One deadline over the lease, the stream and the cleanup.
    const { signal, timedOut, dispose } = readSignal(request.signal, request.deadlineAt);
    const target = await deps.targetOf(request.connectionId).catch((error: unknown) => {
      dispose();
      throw error;
    });
    const lease = await deps.leases
      .acquire(target, readDatabaseOf(request), signal)
      .catch((error: unknown) => {
        dispose();
        throw timedOut() ? new ReadTimeLimitError() : error;
      });
    const client = lease.client;
    const tracker = new StepTracker();
    const step = <T>(promise: Promise<T>) => tracker.step(promise, signal);
    let identity: RunIdentity | null = null;
    let begun = false;
    let dispatched = false;
    let inTransaction = false;
    let deadlineBound = false;
    try {
      signal.throwIfAborted();
      begun = true;
      await step(client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
      inTransaction = true;
      // A query's first FETCH may sort or join every row, so a query export's one limit is the
      // deadline; a table read's FETCH is bounded on its own.
      const perFetchMs = request.query ? Number.POSITIVE_INFINITY : SQL_EXPORT_FETCH_MS;
      const fetchLimitMs = Math.max(1, Math.min(perFetchMs, request.deadlineAt - Date.now()));
      // The deadline set the server's limit: its timeout and the deadline's timer race.
      deadlineBound = fetchLimitMs < perFetchMs;
      await step(
        client.query(
          `SELECT set_config('statement_timeout', $1, true),
                  set_config('lock_timeout', $2, true),
                  set_config('idle_in_transaction_session_timeout', $3, true)`,
          [
            // A FETCH ends at the read's deadline too: the deadline signal cancels it on the server.
            String(fetchLimitMs),
            String(PG_LOCK_TIMEOUT_MS),
            String(PG_IDLE_IN_TRANSACTION_MS)
          ]
        )
      );
      const { query } = request;
      identity = await step(
        beginRunSession(client, runLabelOf(request.queryId), {
          // A query export reads in the draft's schema, as its Run does.
          ...(query && query.schema !== null ? { searchPath: quoteIdentifier(query.schema) } : {})
        })
      );
      dispatched = true;
      // A query export binds its values in order, as the Run does.
      const cursor = openCursor(
        client,
        request.text,
        query ? query.parameters.map((parameter) => parameter.text) : []
      );
      tracker.portal = cursor;
      let rowCount = 0;
      let bytes = 0;
      let largestRow = 0;
      let stoppedAtBytes = false;
      let described = false;
      const budget = request.maxBytes;
      for (;;) {
        const want =
          budget === undefined
            ? SQL_EXPORT_BATCH_ROWS
            : budgetBatchRows(budget - bytes, rowCount, largestRow);
        // The cursor drops the rows past the budget as they arrive.
        const batch = await step(
          cursor.readBatch(
            want,
            budget === undefined ? undefined : { left: budget - bytes, sizeOf: rowBytes }
          )
        );
        if (!described) {
          // The type names need a query, which would close the open portal: each column takes
          // its category from its OID alone, which is all a file needs.
          await sink.columns(columnsOf(batch.fields, new Map()));
          described = true;
        }
        let rows = batch.rows;
        if (budget !== undefined) {
          // The rows within the budget; the row that passes it is not kept.
          let kept = 0;
          for (const row of rows) {
            const size = rowBytes(row);
            largestRow = Math.max(largestRow, size);
            if (bytes + size > budget) {
              stoppedAtBytes = true;
              break;
            }
            bytes += size;
            kept++;
          }
          rows = rows.slice(0, kept);
          if (batch.overBudget) stoppedAtBytes = true;
        }
        if (rows.length > 0) {
          await sink.rows(rows);
          rowCount += rows.length;
        }
        if (stoppedAtBytes || batch.rows.length < want) break;
      }
      tracker.portal = null;
      await step(cursor.close());
      lease.release(await cleanup(client));
      return {
        rowCount,
        notices: [],
        ...(stoppedAtBytes ? { stoppedAtBytes: true as const } : {})
      };
    } catch (error) {
      if (error === RUN_STOPPED || signal.aborted) {
        await settleStop({
          lease,
          tracker,
          identity,
          dispatched,
          begun,
          cleanup: () => cleanup(client)
        });
        if (timedOut()) throw new ReadTimeLimitError();
        throw request.signal.reason ?? error;
      }
      // A file write that failed leaves the portal open, and the ROLLBACK would wait behind it.
      const portal = tracker.portal;
      tracker.portal = null;
      await portal?.close().catch(() => {});
      lease.release(inTransaction ? await cleanup(client) : false);
      if (isDeadlineTimeout(deadlineBound, error, request.deadlineAt))
        throw new ReadTimeLimitError();
      throw error;
    } finally {
      dispose();
    }
  }

  async function listTables(
    connectionId: string,
    database: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SqlExportTable[]> {
    const target = await deps.targetOf(connectionId);
    const rows = await deps.contexts.withMetadataClient(
      target,
      database,
      signal,
      async (client) =>
        (await client.query<{ schema: string; name: string; kind: string }>(TABLES_SQL, [limit]))
          .rows
    );
    return rows.flatMap((row) => {
      const kind = KIND_OF[row.kind];
      return kind
        ? [
            {
              locator: {
                version: 1 as const,
                providerId: 'postgresql' as const,
                kind,
                database,
                schema: row.schema,
                name: row.name
              }
            }
          ]
        : [];
    });
  }

  /**
   * TABLESAMPLE for a table, a partitioned table or a materialized view whose estimate is over
   * four times the sample; else the first rows. The kind comes from `relkind`, never from
   * a try.
   */
  async function samplePlan(
    connectionId: string,
    locator: BrowseLocator,
    rows: number,
    signal?: AbortSignal
  ): Promise<{ plan: SamplePlan; estimate: number | null }> {
    if (locator.providerId !== 'postgresql') throw new Error('A PostgreSQL relation was expected.');
    const target = await deps.targetOf(connectionId);
    const found = await deps.contexts.withMetadataClient(
      target,
      locator.database,
      signal,
      async (client) =>
        (
          await client.query<{ kind: string; estimate: string }>(SAMPLE_FACTS_SQL, [
            locator.schema,
            locator.name
          ])
        ).rows[0]
    );
    if (!found) throw new SampleTargetMissingError(`${locator.schema}.${locator.name}`);
    const reltuples = Number(found.estimate);
    const estimate = Number.isFinite(reltuples) && reltuples >= 0 ? Math.round(reltuples) : null;
    if (SAMPLED_KINDS.has(found.kind) && estimate !== null && estimate > 4 * rows) {
      return {
        plan: { method: 'tablesample', percent: tablesamplePercent(rows, estimate) },
        estimate
      };
    }
    return { plan: { method: 'first-rows' }, estimate };
  }

  /** The columns' type names and categories from `pg_type`, on a metadata client. */
  async function nameTypes(
    connectionId: string,
    database: string,
    columns: readonly SqlColumn[],
    signal?: AbortSignal
  ): Promise<SqlColumn[]> {
    const oids = [...new Set(columns.flatMap((column) => column.typeOid ?? []))];
    if (oids.length === 0) return [...columns];
    const target = await deps.targetOf(connectionId);
    const rows = await deps.contexts.withMetadataClient(
      target,
      database,
      signal,
      async (client) =>
        (
          await client.query<{ oid: string; typname: string; typcategory: string }>(
            TYPE_NAMES_SQL,
            [oids.map(String)]
          )
        ).rows
    );
    const byOid = new Map(rows.map((row) => [Number(row.oid), row]));
    return columns.map((column) => {
      const type = column.typeOid === undefined ? undefined : byOid.get(column.typeOid);
      return type && column.typeOid !== undefined
        ? {
            ...column,
            typeName: type.typname,
            category: categoryOf(column.typeOid, type.typcategory)
          }
        : column;
    });
  }

  return {
    providerId: 'postgresql',
    filterProblem: postgresqlFilterProblem,
    read,
    listTables,
    samplePlan,
    nameTypes
  };
}
