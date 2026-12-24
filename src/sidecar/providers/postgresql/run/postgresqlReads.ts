/**
 * The PostgreSQL read executor: the caller's exact text in a REPEATABLE READ READ ONLY transaction,
 * with transaction-local settings only (poolers may switch backends), at most the cap plus one row.
 * Cleanup unlocks, rolls back and DISCARDs ALL; a client whose cleanup fails is ended.
 */
import { performance } from 'node:perf_hooks';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import {
  PG_CANCEL_GRACE_MS,
  PG_CURSOR_BATCH_ROWS,
  PG_METADATA_CACHE_MS
} from '@shared/providers/postgresql/postgresqlLimits';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlNotice,
  type SqlResult
} from '@shared/providers/sql/sqlResult';
import type pg from 'pg';
import { StatementNotSupportedError } from '../../providerUnavailable';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import {
  boundedNotices,
  fitResultBudget,
  ResultMetadataLimitError,
  SQL_MAX_NOTICES,
  SQL_MESSAGE_BYTES,
  TabularCollector,
  utf8Prefix
} from '../../sql/run/sqlResultSchema';
import type { PostgresqlTarget } from '../client/postgresqlContexts';
import { fieldOf, identityTypes, openCursor, type PostgresField } from '../client/postgresqlDriver';
import { providerErrorOf } from '../client/postgresqlErrors';
import {
  type HeldLease,
  heldLease,
  type PostgresqlLease,
  type PostgresqlLeases
} from '../client/postgresqlLeases';
import { columnsOf, type ResultField, type TypeInfo } from '../contract/postgresqlResult';
import type { PostgresqlSessionSetting } from '../statements/postgresqlClassify';
import { captureEdit, type EditCaptureOutcome } from '../writes/postgresqlEditCapture';
import type { PostgresqlEditSnapshots } from '../writes/postgresqlEditSnapshots';
import { beginRunSession, type RunIdentity, runLabelOf } from './postgresqlRunIdentity';
import { RUN_STOPPED, StepTracker, type StopConfirmation, settleStop } from './postgresqlStop';

/** A lock wait inside a read stops after this long. */
export const PG_LOCK_TIMEOUT_MS = 5_000;
/** An idle open transaction ends after this long. */
export const PG_IDLE_IN_TRANSACTION_MS = 30_000;

/** Why a run stopped. */
export type PostgresqlStopReason =
  'user' | 'timeout' | 'superseded' | 'profile-change' | 'shutdown';

/** An abort reason that names its stop reason; any other reason is a user stop. */
export class PostgresqlRunStopped extends Error {
  readonly stopReason: PostgresqlStopReason;

  constructor(stopReason: PostgresqlStopReason) {
    super(`The PostgreSQL run stopped (${stopReason}).`);
    this.name = 'PostgresqlRunStopped';
    this.stopReason = stopReason;
  }
}

export function stopReasonOf(reason: unknown): PostgresqlStopReason {
  if (reason instanceof QueryTimeoutError) return 'timeout';
  if (reason instanceof PostgresqlRunStopped) return reason.stopReason;
  // The coordinator's stop names its reason.
  if (reason instanceof QueryCancelledError) return reason.stopReason;
  return 'user';
}

/** A SQL command and its bound values. */
export interface SettingCommand {
  text: string;
  values?: string[];
}

/**
 * A SET or RESET as `set_config` with bound values, or a re-checked RESET; never the statement
 * text.
 */
export function settingCommand(setting: PostgresqlSessionSetting): SettingCommand {
  if (setting.name === null) return { text: 'RESET ALL' };
  if (setting.reset) {
    if (!/^[a-z_][a-z0-9_]*$/.test(setting.name)) {
      throw new Error(`A setting name Monghoul cannot reset: ${setting.name}`);
    }
    return { text: `RESET ${setting.name}` };
  }
  return {
    text: 'SELECT pg_catalog.set_config($1, $2, false)',
    values: [setting.name, setting.value ?? '']
  };
}

/** One read run, as the coordinator builds it. */
export interface PostgresqlReadRun {
  operationId: string;
  requestDigest: string;
  target: PostgresqlTarget;
  database: string;
  /** The schema of the search path, or null for the session's default path. */
  schema: string | null;
  /** The exact text the run sends: one statement, never another text appended. */
  text: string;
  /** The values of the text's `$n`, in order; none when it has none. */
  values?: readonly (string | null)[];
  /**
   * `cursor` for SELECT, VALUES, TABLE and EXPLAIN; `show` for SHOW; `session` for SET or RESET.
   */
  mode: 'cursor' | 'show' | 'session';
  command: string;
  resultLimit: number;
  /** The window's first row: DECLARE, MOVE past it on the server, then FETCH. */
  rowOffset?: number;
  /** The run's deadline, which started before it queued. */
  deadlineAt: number;
  /** The tab's request revision the run read, for its result. */
  requestRevision?: number;
  /** The part of the tab's text the read sent, for its result. */
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  signal: AbortSignal;
  /** Why this server version cannot run it, asked after BEGIN and before the statement. */
  versionGate?: (serverVersion: number) => string | null;
  /** Capture the edit snapshot when the build, profile and statement allow a grid edit. */
  edit?: boolean;
}

/** The type names of each database, kept 60 s. */
export class PostgresqlTypeNames {
  private readonly cache = new Map<string, { at: number; types: Map<number, TypeInfo> }>();
  private readonly ttlMs: number;
  private readonly maxDatabases: number;

  constructor(ttlMs = PG_METADATA_CACHE_MS, maxDatabases = 64) {
    this.ttlMs = ttlMs;
    this.maxDatabases = maxDatabases;
  }

  /** Whether every one of `oids` has a fresh name in the cache, so `resolve` sends no query. */
  private cached(key: string, oids: readonly number[]): boolean {
    const entry = this.cache.get(key);
    if (!entry || Date.now() - entry.at > this.ttlMs) return false;
    return oids.every((oid) => entry.types.has(oid));
  }

  /**
   * `resolve` inside an open transaction, in its own savepoint, so a failure does not abort it
   * (25P02). A failed ROLLBACK TO throws: the connection is gone.
   */
  async resolveInTransaction(
    client: pg.Client,
    key: string,
    oids: readonly number[]
  ): Promise<Map<number, TypeInfo>> {
    if (this.cached(key, oids)) return this.resolve(client, key, oids);
    await client.query('SAVEPOINT monghoul_types');
    let types: Map<number, TypeInfo>;
    try {
      types = await this.resolve(client, key, oids);
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT monghoul_types');
      types = new Map();
    }
    await client.query('RELEASE SAVEPOINT monghoul_types');
    return types;
  }

  /** The names of `oids` in the database: the cached ones, and one query for the rest. */
  async resolve(
    client: pg.Client,
    key: string,
    oids: readonly number[]
  ): Promise<Map<number, TypeInfo>> {
    const now = Date.now();
    let entry = this.cache.get(key);
    if (!entry || now - entry.at > this.ttlMs) {
      entry = { at: now, types: new Map() };
      this.cache.delete(key);
      this.cache.set(key, entry);
      while (this.cache.size > this.maxDatabases) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
    const missing = [...new Set(oids)].filter((oid) => !entry.types.has(oid));
    if (missing.length > 0) {
      const { rows } = await client.query<{ oid: string; typname: string; typcategory: string }>(
        // The operator is named, so a planted `=` on the run's search path cannot run here.
        'SELECT oid::text AS oid, typname, typcategory FROM pg_catalog.pg_type WHERE oid OPERATOR(pg_catalog.=) ANY($1::pg_catalog.oid[])',
        [missing.map(String)]
      );
      for (const row of rows) {
        entry.types.set(Number(row.oid), { name: row.typname, typcategory: row.typcategory });
      }
    }
    return entry.types;
  }
}

/** The JSON size of the envelope with no row, plus room for type names. */
function reservedBytesOf(run: PostgresqlReadRun, fields: readonly ResultField[]): number {
  const skeleton: SqlResult = {
    ...baseResult(run, 0, 0),
    status: 'success',
    command: run.command,
    payload: {
      kind: 'tabular',
      columns: columnsOf(fields, new Map()),
      rows: [],
      completeness: {
        rowsComplete: false,
        valuesComplete: false,
        reason: 'value-limit',
        continuation: null,
        rerunRequired: true
      }
    }
  };
  // A type name is at most 63 bytes; the skeleton holds each OID as its name.
  return Buffer.byteLength(JSON.stringify(skeleton), 'utf8') + 64 * fields.length;
}

function baseResult(run: PostgresqlReadRun, executionTimeMs: number, connectionTimeMs: number) {
  return {
    version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
    providerId: 'postgresql' as const,
    operationId: run.operationId,
    requestDigest: run.requestDigest,
    executedAt: new Date().toISOString(),
    // The whole run, as MongoDB's: the result header shows it less the connection time.
    executionTimeMs: executionTimeMs + connectionTimeMs,
    connectionTimeMs,
    resultLimit: run.resultLimit,
    ...(run.rowOffset ? { rowOffset: run.rowOffset } : {}),
    statementClass: 'read' as const,
    ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision }),
    ...(run.statement === undefined ? {} : { statement: run.statement })
  };
}

/** A per-operation cursor name, never a user's, within the 63-byte bound. */
export const pageCursorName = (operationId: string) =>
  `monghoul_page_${operationId.replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 63);

/** An error of the DECLARE text, with its position in the user's text. */
export function shiftedPosition(error: unknown, prefixLength: number): unknown {
  const position = Number((error as { position?: unknown } | null)?.position);
  if (!Number.isInteger(position)) return error;
  const own = position - prefixLength;
  return Object.assign(error as object, { position: own >= 1 ? String(own) : undefined });
}

/** A stop, as a cancelled result, or a timeout, as `QUERY_TIMEOUT`. */
function stoppedResult(
  run: PostgresqlReadRun,
  confirmation: StopConfirmation,
  times: { execution: number; connection: number }
): SqlResult {
  const reason = stopReasonOf(run.signal.reason);
  const base = baseResult(run, times.execution, times.connection);
  if (reason === 'timeout') {
    return {
      ...base,
      status: 'error',
      error: {
        code: 'QUERY_TIMEOUT',
        message: `The query passed its time limit of ${run.target.config.queryTimeoutMs} ms.`,
        retryable: true
      }
    };
  }
  return { ...base, status: 'cancelled', cancellation: { reason, confirmation } };
}

function errorResult(
  run: PostgresqlReadRun,
  error: ProviderError,
  times: { execution: number; connection: number },
  notices: { notices: SqlNotice[]; truncated: boolean }
): SqlResult {
  return {
    ...baseResult(run, times.execution, times.connection),
    status: 'error',
    error,
    ...(notices.notices.length > 0 ? { notices: notices.notices } : {}),
    ...(notices.truncated ? { noticesTruncated: true } : {})
  };
}

export class PostgresqlReads {
  private readonly leases: PostgresqlLeases;
  private readonly typeNames: PostgresqlTypeNames;
  private readonly edits: PostgresqlEditSnapshots | undefined;

  constructor(
    leases: PostgresqlLeases,
    typeNames = new PostgresqlTypeNames(),
    edits?: PostgresqlEditSnapshots
  ) {
    this.leases = leases;
    this.typeNames = typeNames;
    this.edits = edits;
  }

  /** Never throws for a server or driver error. `held` uses and keeps the caller's session. */
  async run(run: PostgresqlReadRun, held?: HeldLease): Promise<SqlResult> {
    if (held) {
      const lease = heldLease(held);
      if (!run.signal.aborted) return this.onLease(run, lease, 0);
      lease.release(true);
      return stoppedResult(run, 'not-dispatched', { execution: 0, connection: 0 });
    }
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let lease: PostgresqlLease;
    try {
      lease = await this.leases.acquire(run.target, run.database, run.signal);
    } catch (error) {
      if (run.signal.aborted) {
        return stoppedResult(run, 'not-dispatched', { execution: 0, connection: elapsed() });
      }
      return errorResult(
        run,
        providerErrorOf(error, run.text, { deadlinePassed: Date.now() >= run.deadlineAt }),
        { execution: 0, connection: elapsed() },
        {
          notices: [],
          truncated: false
        }
      );
    }
    const connection = elapsed();
    if (run.signal.aborted) {
      lease.release(true);
      return stoppedResult(run, 'not-dispatched', { execution: 0, connection });
    }
    return this.onLease(run, lease, connection);
  }

  /**
   * A script's SET or RESET on its held lease, outside a transaction, replayed after each reset.
   * It sends `settingCommand`'s form, never the text; a failure leaves the session usable.
   */
  async session(
    run: PostgresqlReadRun,
    held: HeldLease,
    setting: PostgresqlSessionSetting
  ): Promise<SqlResult> {
    const lease = heldLease(held);
    const none = { execution: 0, connection: 0 };
    if (run.signal.aborted) {
      lease.release(true);
      return stoppedResult(run, 'not-dispatched', none);
    }
    const started = performance.now();
    const times = () => ({ execution: Math.round(performance.now() - started), connection: 0 });
    const command = settingCommand(setting);
    const answer = lease.client.query(command.text, command.values).then(
      () => null,
      (error: unknown) => error
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const late = new Promise<'late' | 'stopped'>((resolve) => {
      timer = setTimeout(
        () => resolve('late'),
        Math.max(PG_CANCEL_GRACE_MS, run.deadlineAt - Date.now())
      );
      timer.unref?.();
      onAbort = () => resolve('stopped');
      run.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const error = await Promise.race([answer, late]);
      if (error === 'late' || error === 'stopped') {
        // No answer to a SET in time: the client's state is not known, so it ends.
        lease.release(false);
        return stoppedResult(run, 'client-disconnected', times());
      }
      lease.release(true);
      if (error !== null) {
        return errorResult(
          run,
          providerErrorOf(error, run.text, { deadlinePassed: Date.now() >= run.deadlineAt }),
          times(),
          { notices: [], truncated: false }
        );
      }
      held.keep?.(command);
      const { execution, connection } = times();
      return { ...baseResult(run, execution, connection), status: 'success', command: run.command };
    } finally {
      clearTimeout(timer);
      if (onAbort) run.signal.removeEventListener('abort', onAbort);
    }
  }

  private async onLease(
    run: PostgresqlReadRun,
    lease: PostgresqlLease,
    connection: number
  ): Promise<SqlResult> {
    const client = lease.client;
    const keep = lease.keepsSession === true;
    // Bounded as they arrive; one past the bound marks the cut.
    const notices: SqlNotice[] = [];
    const onNotice = (notice: { severity?: string; code?: string; message?: string }) => {
      if (notices.length > SQL_MAX_NOTICES) return;
      notices.push({
        severity: notice.severity ?? 'NOTICE',
        ...(notice.code ? { code: notice.code } : {}),
        // One byte over the bound keeps the mark that this message was cut.
        message: utf8Prefix(notice.message ?? '', SQL_MESSAGE_BYTES + 4).text
      });
    };
    client.on('notice', onNotice);
    // A stop waits for the step, cancels it server-side if sent, and cleans up (`settleStop`).
    const tracker = new StepTracker();
    const step = <T>(promise: Promise<T>) => tracker.step(promise, run.signal);
    let identity: RunIdentity | null = null;
    let dispatched = false;
    let begun = false;
    let savepoint = false;
    let inTransaction = false;
    let executionStart = 0;
    const times = () => ({
      execution: executionStart === 0 ? 0 : Math.round(performance.now() - executionStart),
      connection
    });
    try {
      begun = true;
      await step(client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
      inTransaction = true;
      const remaining = Math.max(1, run.deadlineAt - Date.now());
      await step(
        client.query(
          `SELECT set_config('statement_timeout', $1, true),
                  set_config('lock_timeout', $2, true),
                  set_config('idle_in_transaction_session_timeout', $3, true)`,
          [
            String(remaining),
            String(Math.min(PG_LOCK_TIMEOUT_MS, remaining)),
            String(PG_IDLE_IN_TRANSACTION_MS)
          ]
        )
      );
      identity = await step(
        beginRunSession(client, runLabelOf(run.operationId), {
          // The picked schema, as one quoted identifier.
          ...(run.schema !== null ? { searchPath: quoteIdentifier(run.schema) } : {})
        })
      );
      // A form newer than the server is refused before it goes out.
      const gated = run.versionGate?.(identity.serverVersion) ?? null;
      if (gated !== null) throw new StatementNotSupportedError('server-version', gated);
      await step(client.query('SAVEPOINT monghoul_run'));
      savepoint = true;
      dispatched = true;
      executionStart = performance.now();
      const read =
        run.mode === 'show'
          ? await step(this.show(client, run))
          : run.rowOffset
            ? await this.pagedCursor(client, run, step, tracker)
            : await this.cursor(client, run, step, tracker);
      // A statement that changed `client_encoding` gets its text decoded wrong: the read needs UTF8.
      const encoding = await step(
        client.query<{ e: string }>("SELECT pg_catalog.current_setting('client_encoding') AS e")
      );
      if (encoding.rows[0]?.e !== 'UTF8') {
        throw Object.assign(
          new Error('The statement changed client_encoding, so its values cannot be read exactly.'),
          // The server's own class for the case, as an ErrorResponse carries it.
          { code: '22021', severity: 'ERROR' }
        );
      }
      // A failed type lookup keeps the rows: each column then shows its OID.
      let typesFailed = false;
      const types = await step(
        this.typeNames
          .resolve(
            client,
            `${run.target.connectionId}\u0000${run.target.revision}\u0000${run.database}`,
            read.fields.map((field) => field.dataTypeID)
          )
          .catch(() => {
            typesFailed = true;
            return new Map<number, TypeInfo>();
          })
      );
      const execution = Math.round(performance.now() - executionStart);
      const bounded = boundedNotices(notices);
      const result = fitResultBudget(
        {
          ...baseResult(run, execution, connection),
          status: 'success',
          command: run.command,
          payload: { ...read.collector.payload(), columns: columnsOf(read.fields, types) },
          ...(bounded.notices.length > 0 ? { notices: bounded.notices } : {}),
          ...(bounded.truncated ? { noticesTruncated: true } : {})
        },
        SQL_RESULT_PAYLOAD_BYTES
      );
      // Same snapshot as the statement, before the rollback; a stop cancels it too.
      let edit: EditCaptureOutcome | null = null;
      if (run.edit && this.edits && result.payload?.kind === 'tabular') {
        edit = await step(
          captureEdit(client, result.payload.columns, result.payload.rows, {
            deadlineAt: run.deadlineAt
          }).catch(() => ({ ok: false as const, refusal: 'capture' as const }))
        );
      }
      const clean = await this.cleanup(client, savepoint, typesFailed, keep);
      lease.release(clean);
      // A stop or timeout during cleanup is the outcome.
      if (run.signal.aborted) {
        return stoppedResult(run, clean ? 'server-confirmed' : 'client-disconnected', times());
      }
      // Only a read that answers its rows keeps edit authority.
      if (edit && this.edits) {
        const scope = {
          operationId: run.operationId,
          connectionId: run.target.connectionId,
          revision: run.target.revision,
          database: run.database
        };
        if (edit.ok) this.edits.put(scope, edit.capture);
        else this.edits.refuse(scope, edit.refusal);
      }
      return result;
    } catch (error) {
      if (error === RUN_STOPPED) {
        const confirmation = await settleStop({
          lease,
          tracker,
          identity,
          dispatched,
          begun,
          // `savepoint` is read when the cleanup runs, after the step in flight settled.
          cleanup: () => this.cleanup(client, savepoint, true, keep)
        });
        return stoppedResult(run, confirmation, times());
      }
      // The step's error is the result. A client goes back only after a clean cleanup.
      const clean = inTransaction ? await this.cleanup(client, savepoint, true, keep) : false;
      lease.release(clean);
      if (run.signal.aborted) {
        const confirmation = !dispatched
          ? 'not-dispatched'
          : clean
            ? 'server-confirmed'
            : 'client-disconnected';
        return stoppedResult(run, confirmation, times());
      }
      const providerError =
        error instanceof ResultMetadataLimitError
          ? { code: error.code, message: error.message, retryable: false }
          : providerErrorOf(error, run.text, { deadlinePassed: Date.now() >= run.deadlineAt });
      return errorResult(run, providerError, times(), boundedNotices(notices));
    } finally {
      client.off('notice', onNotice);
    }
  }

  /** SHOW: one extended-protocol query with the identity parsers. */
  private async show(client: pg.Client, run: PostgresqlReadRun) {
    const answer = await client.query<string[]>({
      text: run.text,
      rowMode: 'array',
      types: identityTypes,
      queryMode: 'extended'
    } as pg.QueryArrayConfig);
    const fields = answer.fields.map(fieldOf);
    const collector = new TabularCollector(columnsOf(fields, new Map()), {
      rowLimit: run.resultLimit,
      reservedBytes: reservedBytesOf(run, fields)
    });
    // SHOW answers a few rows at once: its window is cut here.
    const rows = (answer.rows as (string | null)[][]).slice(run.rowOffset ?? 0);
    for (const row of rows) if (!collector.accept(row)) break;
    return { fields, collector };
  }

  /**
   * A later window: in the savepoint, DECLARE over the exact text (last, so nothing follows it),
   * MOVE `rowOffset`, FETCH the window within the remaining deadline. ROLLBACK ends the cursor.
   */
  private async pagedCursor(
    client: pg.Client,
    run: PostgresqlReadRun,
    step: <T>(promise: Promise<T>) => Promise<T>,
    tracker: StepTracker
  ) {
    const name = pageCursorName(run.operationId);
    const prefix = `DECLARE ${name} NO SCROLL CURSOR FOR `;
    // The MOVE count goes into the text: a whole number only, whatever the caller.
    if (!Number.isSafeInteger(run.rowOffset) || (run.rowOffset ?? 0) < 1) {
      throw new RangeError('A window starts at a whole row number.');
    }
    // A DECLAREd cursor plans for its first rows unless told it reads them all.
    await step(client.query('SET LOCAL cursor_tuple_fraction = 1'));
    try {
      await step(
        // The extended protocol refuses a second statement (`postgresqlDriver.ts`).
        client.query({
          text: `${prefix}${run.text}`,
          values: run.values ? [...run.values] : [],
          queryMode: 'extended'
        } as pg.QueryConfig)
      );
    } catch (error) {
      throw error === RUN_STOPPED ? error : shiftedPosition(error, prefix.length);
    }
    await step(client.query(`MOVE FORWARD ${run.rowOffset} IN ${name}`));
    await step(
      client.query("SELECT set_config('statement_timeout', $1, true)", [
        String(Math.max(1, run.deadlineAt - Date.now()))
      ])
    );
    return this.cursor(
      client,
      { ...run, text: `FETCH FORWARD ${run.resultLimit + 1} FROM ${name}`, values: [] },
      step,
      tracker
    );
  }

  /** SELECT and EXPLAIN: a cursor read in batches of 64 within the cap and the budget. */
  private async cursor(
    client: pg.Client,
    run: PostgresqlReadRun,
    step: <T>(promise: Promise<T>) => Promise<T>,
    tracker: StepTracker
  ) {
    const cursor = openCursor(client, run.text, run.values ? [...run.values] : []);
    tracker.portal = cursor;
    let fields: PostgresField[] = [];
    let collector: TabularCollector | undefined;
    try {
      for (;;) {
        const want = Math.min(
          PG_CURSOR_BATCH_ROWS,
          collector ? collector.wanted : run.resultLimit + 1
        );
        const batch = await step(cursor.readBatch(want));
        if (!collector) {
          fields = batch.fields;
          collector = new TabularCollector(columnsOf(fields, new Map()), {
            rowLimit: run.resultLimit,
            reservedBytes: reservedBytesOf(run, fields)
          });
        }
        let stop = false;
        for (const row of batch.rows) {
          if (!collector.accept(row)) {
            stop = true;
            break;
          }
        }
        if (stop || collector.done || batch.rows.length < want) break;
      }
    } catch (error) {
      // A stopped read's portal closes in `settleStop`.
      if (error !== RUN_STOPPED) {
        tracker.portal = null;
        await cursor.close().catch(() => {});
      }
      throw error;
    }
    // The close is the step in flight now, so a stop waits for it and closes nothing twice.
    tracker.portal = null;
    await step(cursor.close());
    return { fields, collector: collector! };
  }

  /**
   * Unlock advisory locks, roll back (to the savepoint first after a failure), then DISCARD ALL,
   * except for a held lease. False when a step failed: the client is ended.
   */
  private async cleanup(
    client: pg.Client,
    savepoint: boolean,
    failed: boolean,
    keepSession = false
  ): Promise<boolean> {
    const steps = (async () => {
      if (failed && savepoint) await client.query('ROLLBACK TO SAVEPOINT monghoul_run');
      if (savepoint) await client.query('SELECT pg_catalog.pg_advisory_unlock_all()');
      await client.query('ROLLBACK');
      if (!keepSession) await client.query('DISCARD ALL');
      return true;
    })();
    steps.catch(() => {});
    // A cleanup that stalls ends within the grace, and the client is ended.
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
}
