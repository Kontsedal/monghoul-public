/**
 * The PostgreSQL write executor: one statement in one READ COMMITTED transaction, with the receipt
 * moved before each remote action:
 *
 *   BEGIN, settings, savepoint -> `executing` -> statement -> checks, unlock, final recheck
 *   -> `commit-pending` -> COMMIT, sent once -> `committed`, `rolled-back` or `unknown`.
 *
 * The final recheck, the `commit-pending` write and COMMIT have no `await` between them. After
 * COMMIT no cancel goes out; no reply by the deadline is `unknown`.
 */
import { performance } from 'node:perf_hooks';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import {
  WRITE_CONFLICT,
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlNotice,
  type SqlResult,
  type SqlWriteOutcome,
  type TabularPayload,
  tabularOf,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import type pg from 'pg';
import { StatementNotSupportedError } from '../../providerUnavailable';
import { QueryTimeoutError } from '../../run/abortReasons';
import {
  boundedNotices,
  fitResultBudget,
  ResultMetadataLimitError,
  SQL_MAX_NOTICES,
  SQL_MESSAGE_BYTES,
  utf8Prefix
} from '../../sql/run/sqlResultSchema';
import type { WriteReceiptSteps } from '../../sql/writes/sqlRecordedWrite';
import type { PostgresqlTarget } from '../client/postgresqlContexts';
import { providerErrorOf } from '../client/postgresqlErrors';
import {
  type HeldLease,
  heldLease,
  type PostgresqlLease,
  type PostgresqlLeases
} from '../client/postgresqlLeases';
import { columnsOf, type ResultField, type TypeInfo } from '../contract/postgresqlResult';
import type { IndexProbe } from '../run/postgresqlIndexProbe';
import {
  PG_IDLE_IN_TRANSACTION_MS,
  PG_LOCK_TIMEOUT_MS,
  PostgresqlTypeNames,
  stopReasonOf
} from '../run/postgresqlReads';
import { beginRunSession, type RunIdentity, runLabelOf } from '../run/postgresqlRunIdentity';
import { RUN_STOPPED, StepTracker, settleStop } from '../run/postgresqlStop';
import {
  executeWriteStatement,
  type RunBody,
  typedPayloadOf,
  type WriteStatementOutput
} from './postgresqlWriteQuery';

/** The notice of a committed write whose receipt could not be written. */
export const RECEIPT_AFTER_COMMIT_TEXT =
  'The database committed this write, but Monghoul could not record its outcome.';

/** One write run, as the executor builds it. */
export interface PostgresqlWriteRun {
  operationId: string;
  requestDigest: string;
  target: PostgresqlTarget;
  database: string;
  /** The schema of the search path, or null for the session's default path. */
  schema: string | null;
  /** The exact text the run sends: one statement. */
  text: string;
  /** The values of the text's `$n`, in order; none when it has none. */
  values?: readonly (string | null)[];
  statementClass: 'dml' | 'ddl';
  /** The parser's command, such as `UPDATE`, or `SELECT` for a data-modifying CTE. */
  command: string;
  /** The cap of the RETURNING rows the result keeps; it never limits the rows a write changes. */
  resultLimit: number;
  deadlineAt: number;
  requestRevision?: number;
  signal: AbortSignal;
  versionGate?: (serverVersion: number) => string | null;
  receipt: WriteReceiptSteps;
  /** Why the write must not commit now, or null; synchronous, so nothing runs before COMMIT. */
  beforeCommit?: () => string | null;
  /** As COMMIT goes out; a stop has no effect from here. Must not throw. */
  onCommitSent?: () => void;
  /** The table whose INVALID indexes a failed no-transaction command reports. */
  indexProbe?: IndexProbe;
  /** The transaction's work instead of `text`; a thrown `RollBack` names the reason. */
  body?: RunBody;
}

/** Thrown inside the run to roll back before COMMIT with a reason the result names. */
export class RollBack extends Error {
  readonly providerError: ProviderError;
  constructor(providerError: ProviderError) {
    super(providerError.message);
    this.providerError = providerError;
  }
}

/** A count from a command tag: decimal text for a safe nonnegative integer, else null. */
export function countOf(rowCount: number | null): string | null {
  return rowCount !== null && Number.isSafeInteger(rowCount) && rowCount >= 0
    ? String(rowCount)
    : null;
}

export class PostgresqlWrites {
  private readonly leases: PostgresqlLeases;
  private readonly typeNames: PostgresqlTypeNames;

  constructor(leases: PostgresqlLeases, typeNames = new PostgresqlTypeNames()) {
    this.leases = leases;
    this.typeNames = typeNames;
  }

  /** Never throws for a server or driver error. `held` uses and keeps the caller's session. */
  async run(run: PostgresqlWriteRun, held?: HeldLease): Promise<SqlResult> {
    if (held) {
      const lease = heldLease(held);
      if (!run.signal.aborted) return this.onLease(run, lease, 0);
      lease.release(true);
      return this.notSent(run, { stopped: true }, { execution: 0, connection: 0 });
    }
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let lease: PostgresqlLease;
    try {
      lease = await this.leases.acquire(run.target, run.database, run.signal);
    } catch (error) {
      if (run.signal.aborted) {
        return this.notSent(run, { stopped: true }, { execution: 0, connection: elapsed() });
      }
      return this.notSent(
        run,
        {
          error: providerErrorOf(error, run.text, { deadlinePassed: Date.now() >= run.deadlineAt })
        },
        { execution: 0, connection: elapsed() }
      );
    }
    const connection = elapsed();
    if (run.signal.aborted) {
      lease.release(true);
      return this.notSent(run, { stopped: true }, { execution: 0, connection });
    }
    return this.onLease(run, lease, connection);
  }

  private base(run: PostgresqlWriteRun, times: { execution: number; connection: number }) {
    return {
      version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
      providerId: 'postgresql' as const,
      operationId: run.operationId,
      requestDigest: run.requestDigest,
      executedAt: new Date().toISOString(),
      // The whole run, as MongoDB's: the result header shows it less the connection time.
      executionTimeMs: times.execution + times.connection,
      connectionTimeMs: times.connection,
      resultLimit: run.resultLimit,
      statementClass: run.statementClass,
      ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision })
    };
  }

  /** A write that never reached the server: its receipt and its result say so. */
  private notSent(
    run: PostgresqlWriteRun,
    why: { stopped: true } | { error: ProviderError },
    times: { execution: number; connection: number }
  ): SqlResult {
    this.settleReceipt(run, 'not-dispatched');
    return this.ended(run, 'not-dispatched', why, times, { notices: [], truncated: false });
  }

  /** A write that ended before COMMIT, as a stopped or a failed result. */
  private ended(
    run: PostgresqlWriteRun,
    writeOutcome: Exclude<SqlWriteOutcome, 'committed' | 'unknown'>,
    why:
      | {
          stopped: true;
          confirmation?: 'not-dispatched' | 'server-confirmed' | 'client-disconnected';
          /** The stop's own reason; else the signal's. */
          reason?: unknown;
        }
      | { error: ProviderError },
    times: { execution: number; connection: number },
    notices: { notices: SqlNotice[]; truncated: boolean }
  ): SqlResult {
    const base = this.base(run, times);
    const noticeFields = {
      ...(notices.notices.length > 0 ? { notices: notices.notices } : {}),
      ...(notices.truncated ? { noticesTruncated: true } : {})
    };
    if ('error' in why) {
      return { ...base, status: 'error', writeOutcome, error: why.error, ...noticeFields };
    }
    const reason = stopReasonOf(why.reason ?? run.signal.reason);
    if (reason === 'timeout') {
      return {
        ...base,
        status: 'error',
        writeOutcome,
        error: {
          code: 'QUERY_TIMEOUT',
          message: `The query passed its time limit of ${run.target.config.queryTimeoutMs} ms. Its changes were rolled back.`,
          retryable: false
        },
        ...noticeFields
      };
    }
    return {
      ...base,
      status: 'cancelled',
      writeOutcome,
      cancellation: { reason, confirmation: why.confirmation ?? 'not-dispatched' },
      ...noticeFields
    };
  }

  /** A receipt step before a remote action: one that fails or throws answers false. */
  private receiptStep(step: () => boolean): boolean {
    try {
      return step();
    } catch {
      return false;
    }
  }

  /** The receipt's outcome; a receipt write that fails here changes no remote action. */
  private settleReceipt(
    run: PostgresqlWriteRun,
    outcome: WriteOutcomePhase,
    facts?: { command?: string | null; affectedRows?: string | null }
  ): boolean {
    try {
      return run.receipt.settle(outcome, facts);
    } catch {
      return false;
    }
  }

  private async onLease(
    run: PostgresqlWriteRun,
    lease: PostgresqlLease,
    connection: number
  ): Promise<SqlResult> {
    const client = lease.client;
    const notices: SqlNotice[] = [];
    const onNotice = (notice: { severity?: string; code?: string; message?: string }) => {
      if (notices.length > SQL_MAX_NOTICES) return;
      notices.push({
        severity: notice.severity ?? 'NOTICE',
        ...(notice.code ? { code: notice.code } : {}),
        message: utf8Prefix(notice.message ?? '', SQL_MESSAGE_BYTES + 4).text
      });
    };
    client.on('notice', onNotice);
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
    // Once COMMIT is sent, the run is past the point where a stop could roll it back.
    let commitSent = false;
    try {
      begun = true;
      await step(client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'));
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
          ...(run.schema !== null ? { searchPath: quoteIdentifier(run.schema) } : {})
        })
      );
      const gated = run.versionGate?.(identity.serverVersion) ?? null;
      if (gated !== null) throw new StatementNotSupportedError('server-version', gated);
      await step(client.query('SAVEPOINT monghoul_run'));
      savepoint = true;
      // The receipt says the write is about to go out; a receipt that cannot say it stops it.
      if (!this.receiptStep(() => run.receipt.markExecuting())) {
        throw new RollBack({
          code: WRITE_NOT_RECORDED,
          message: 'The write was not sent: its record could not be saved.',
          retryable: false
        });
      }
      dispatched = true;
      executionStart = performance.now();
      const serverVersion = identity.serverVersion;
      const output = run.body
        ? await run.body(client, step, (fields) => this.reservedBytes(run, fields), {
            serverVersion,
            payloadOf: async (one) =>
              typedPayloadOf(one, await this.typesOf(client, run, one.fields))
          })
        : await step(
            executeWriteStatement(
              client,
              run.text,
              run.resultLimit,
              (fields) => this.reservedBytes(run, fields),
              run.values && run.values.length > 0 ? run.values : undefined
            )
          );
      const types = await step(this.typesOf(client, run, output.fields));
      const result = this.committedShape(run, output, types, times());
      // The envelope is checked before COMMIT: one too large rolls the write back.
      const fitted = this.asWrite(fitResultBudget(result, SQL_RESULT_PAYLOAD_BYTES));
      await step(client.query('SELECT pg_catalog.pg_advisory_unlock_all()'));
      // ── The commit boundary: no `await` from the recheck to COMMIT ──
      if (run.signal.aborted) throw RUN_STOPPED;
      if (Date.now() >= run.deadlineAt)
        throw new QueryTimeoutError(run.target.config.queryTimeoutMs);
      const refusal = run.beforeCommit?.() ?? null;
      if (refusal !== null) {
        throw new RollBack({ code: WRITE_NOT_COMMITTED, message: refusal, retryable: false });
      }
      if (!this.receiptStep(() => run.receipt.markCommitPending())) {
        throw new RollBack({
          code: WRITE_NOT_RECORDED,
          message: 'The write was rolled back: its commit could not be recorded first.',
          retryable: false
        });
      }
      commitSent = true;
      const commit = client.query('COMMIT');
      try {
        run.onCommitSent?.();
      } catch {
        // The commit outcome does not depend on the caller's display.
      }
      return await this.afterCommit(run, lease, commit, fitted, notices);
    } catch (error) {
      if (commitSent) throw error;
      return await this.beforeCommitFailed(run, lease, client, error, {
        tracker,
        identity,
        dispatched,
        begun,
        savepoint,
        inTransaction,
        times: times(),
        notices
      });
    } finally {
      client.off('notice', onNotice);
    }
  }

  /** The type names of the RETURNING columns, read on the run's client before COMMIT. */
  private async typesOf(
    client: pg.Client,
    run: PostgresqlWriteRun,
    fields: readonly ResultField[]
  ): Promise<Map<number, TypeInfo>> {
    if (fields.length === 0) return new Map();
    const key = `${run.target.connectionId}\u0000${run.target.revision}\u0000${run.database}`;
    const oids = fields.map((field) => field.dataTypeID);
    // In a savepoint: a failed read does not abort the write.
    return this.typeNames.resolveInTransaction(client, key, oids);
  }

  private reservedBytes(run: PostgresqlWriteRun, fields: readonly ResultField[]): number {
    const skeleton = {
      ...this.base(run, { execution: 0, connection: 0 }),
      status: 'success',
      command: run.command,
      affectedRows: '18446744073709551615',
      writeOutcome: 'committed',
      commitAcknowledgedAt: new Date().toISOString(),
      payload: {
        kind: 'tabular',
        columns: columnsOf(fields, new Map()),
        rows: [],
        completeness: {
          rowsComplete: false,
          valuesComplete: false,
          reason: 'value-limit',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    return Buffer.byteLength(JSON.stringify(skeleton), 'utf8') + 64 * fields.length;
  }

  /** The result the write answers once its COMMIT is acknowledged. */
  private committedShape(
    run: PostgresqlWriteRun,
    output: WriteStatementOutput,
    types: Map<number, TypeInfo>,
    times: { execution: number; connection: number }
  ): SqlResult {
    const command = output.command ?? run.command;
    // A SELECT with a data-modifying CTE has no count of its own.
    const countUnavailable = output.command === 'SELECT';
    const affectedRows = countUnavailable ? null : countOf(output.rowCount);
    const payload: SqlResult['payload'] = output.collector
      ? { ...output.collector.payload(), columns: columnsOf(output.fields, types) }
      : { kind: 'command', command, affectedRows };
    return {
      ...this.base(run, times),
      status: 'success',
      command,
      payload,
      affectedRows,
      ...(countUnavailable ? { countUnavailable: true } : {}),
      writeOutcome: 'committed'
    };
  }

  /** A write's returned rows never ask for a rerun: a repeat is another write. */
  private asWrite(result: SqlResult): SqlResult {
    const table = tabularOf(result);
    if (!table?.completeness.rerunRequired) return result;
    const payload: TabularPayload = {
      ...table,
      completeness: { ...table.completeness, rerunRequired: false }
    };
    return { ...result, payload };
  }

  /** `COMMIT` is committed; another tag or an error is rolled back; no reply is unknown. */
  private async afterCommit(
    run: PostgresqlWriteRun,
    lease: PostgresqlLease,
    commit: Promise<pg.QueryResult>,
    fitted: SqlResult,
    notices: SqlNotice[]
  ): Promise<SqlResult> {
    commit.catch(() => {});
    const waitMs = Math.max(PG_CANCEL_GRACE_MS, run.deadlineAt - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), waitMs);
      timer.unref?.();
    });
    let reply: { tag: string | null } | { error: unknown } | 'late';
    try {
      reply = await Promise.race([
        commit.then(
          (answer) => ({ tag: answer.command ?? null }),
          (error: unknown) => ({ error })
        ),
        late
      ]);
    } finally {
      clearTimeout(timer);
    }
    const bounded = boundedNotices(notices);
    const noticeFields = (extra: SqlNotice[] = []) => {
      const all = [...bounded.notices, ...extra];
      return {
        ...(all.length > 0 ? { notices: all } : {}),
        ...(bounded.truncated ? { noticesTruncated: true } : {})
      };
    };
    const base = { ...fitted };
    delete base.payload;
    delete base.affectedRows;
    delete base.countUnavailable;
    delete base.commitAcknowledgedAt;
    if (reply === 'late' || ('error' in reply && this.lostConnection(reply.error))) {
      // No conclusive reply: the write may have committed. The client ends.
      lease.release(false);
      this.settleReceipt(run, 'unknown');
      return {
        ...base,
        status: 'unknown',
        writeOutcome: 'unknown',
        error: {
          code: WRITE_OUTCOME_UNKNOWN,
          message: WRITE_OUTCOME_UNKNOWN_TEXT,
          retryable: false
        },
        ...noticeFields()
      };
    }
    if ('error' in reply || reply.tag !== 'COMMIT') {
      const clean = await this.reset(lease);
      lease.release(clean);
      this.settleReceipt(run, 'rolled-back');
      const error =
        'error' in reply
          ? this.writeError(reply.error, run)
          : {
              code: 'DATABASE_ERROR',
              message: 'The server rolled the transaction back at COMMIT.',
              retryable: false
            };
      return { ...base, status: 'error', writeOutcome: 'rolled-back', error, ...noticeFields() };
    }
    const acknowledged = new Date().toISOString();
    // The outcome is recorded before success is reported; a failed record keeps the outcome.
    const recorded = this.settleReceipt(run, 'committed', {
      command: fitted.command ?? null,
      affectedRows: fitted.affectedRows ?? null
    });
    const clean = await this.reset(lease);
    lease.release(clean);
    return {
      ...fitted,
      commitAcknowledgedAt: acknowledged,
      ...noticeFields(recorded ? [] : [{ severity: 'WARNING', message: RECEIPT_AFTER_COMMIT_TEXT }])
    };
  }

  /** The error of a write: a serialization failure or a deadlock is a WRITE_CONFLICT. */
  private writeError(error: unknown, run: PostgresqlWriteRun): ProviderError {
    const mapped = providerErrorOf(error, run.text, {
      deadlinePassed: Date.now() >= run.deadlineAt
    });
    const conflict = mapped.sqlState === '40001' || mapped.sqlState === '40P01';
    const changeIndex = (error as { changeIndex?: unknown } | null)?.changeIndex;
    return {
      ...mapped,
      ...(conflict ? { code: WRITE_CONFLICT } : {}),
      ...(typeof changeIndex === 'number' ? { changeIndex } : {}),
      // A write is never retried for the user.
      retryable: false
    };
  }

  /** Whether an error after COMMIT went out says nothing about the commit: the link broke. */
  private lostConnection(error: unknown): boolean {
    const fields = (error ?? {}) as { code?: unknown; severity?: unknown };
    // Only a server error has a severity; a socket error says nothing of the commit.
    if (typeof fields.severity !== 'string') return true;
    const sqlState = fields.code;
    if (typeof sqlState !== 'string' || !/^[0-9A-Z]{5}$/.test(sqlState)) return true;
    return sqlState.startsWith('08') || sqlState === '57P01' || sqlState === '57P02';
  }

  /** A failed reset ends the client; the outcome stays. A held lease skips it. */
  private async reset(lease: PostgresqlLease): Promise<boolean> {
    if (lease.keepsSession) return true;
    const reset = lease.client.query('DISCARD ALL').then(
      () => true,
      () => false
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), PG_CANCEL_GRACE_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([reset, stalled]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A write that stopped, timed out or failed before COMMIT: roll back, settle, answer. */
  private async beforeCommitFailed(
    run: PostgresqlWriteRun,
    lease: PostgresqlLease,
    client: pg.Client,
    error: unknown,
    state: {
      tracker: StepTracker;
      identity: RunIdentity | null;
      dispatched: boolean;
      begun: boolean;
      savepoint: boolean;
      inTransaction: boolean;
      times: { execution: number; connection: number };
      notices: SqlNotice[];
    }
  ): Promise<SqlResult> {
    const outcome = state.dispatched ? 'rolled-back' : 'not-dispatched';
    const bounded = boundedNotices(state.notices);
    if (error === RUN_STOPPED || error instanceof QueryTimeoutError) {
      const confirmation = await settleStop({
        lease,
        tracker: state.tracker,
        identity: state.identity,
        dispatched: state.dispatched,
        begun: state.begun,
        cleanup: () => this.rollback(client, state.savepoint, lease.keepsSession === true)
      });
      // A link that broke before COMMIT went out leaves no transaction to commit.
      this.settleReceipt(run, outcome);
      const reason = error instanceof QueryTimeoutError ? error : undefined;
      return this.ended(
        run,
        outcome,
        { stopped: true, confirmation, ...(reason ? { reason } : {}) },
        state.times,
        bounded
      );
    }
    const clean = state.inTransaction
      ? await this.rollback(client, state.savepoint, lease.keepsSession === true)
      : false;
    lease.release(clean);
    this.settleReceipt(run, outcome);
    if (run.signal.aborted && !(error instanceof RollBack)) {
      const confirmation = !state.dispatched
        ? 'not-dispatched'
        : clean
          ? 'server-confirmed'
          : 'client-disconnected';
      return this.ended(run, outcome, { stopped: true, confirmation }, state.times, bounded);
    }
    const providerError =
      error instanceof RollBack
        ? error.providerError
        : error instanceof ResultMetadataLimitError
          ? { code: error.code, message: error.message, retryable: false }
          : this.writeError(error, run);
    return this.ended(run, outcome, { error: providerError }, state.times, bounded);
  }

  /** Savepoint, unlock, ROLLBACK, DISCARD ALL; false ends the client. */
  private async rollback(
    client: pg.Client,
    savepoint: boolean,
    keepSession = false
  ): Promise<boolean> {
    const steps = (async () => {
      if (savepoint) await client.query('ROLLBACK TO SAVEPOINT monghoul_run');
      if (savepoint) await client.query('SELECT pg_catalog.pg_advisory_unlock_all()');
      await client.query('ROLLBACK');
      // A held lease keeps its session.
      if (!keepSession) await client.query('DISCARD ALL');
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
}
