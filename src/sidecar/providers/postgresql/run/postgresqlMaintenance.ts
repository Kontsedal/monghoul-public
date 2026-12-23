/**
 * The PostgreSQL commands that run outside a transaction block: VACUUM, REINDEX ... CONCURRENTLY,
 * REINDEX SCHEMA, REFRESH ... CONCURRENTLY, and CREATE and DROP INDEX CONCURRENTLY. One command on
 * one lease, with no BEGIN:
 *
 *   session-level limits and run session -> the version gate -> the final recheck -> receipt
 *   `executing` -> the command, sent once -> receipt `commit-pending` and `committed`, or the
 *   failed outcome -> DISCARD ALL (or RESET ALL on a script's lease).
 *
 * There is no transaction to roll back. A command that failed or stopped after it went out has
 * the outcome `rolled-back` when what it did is harmless or undone by the server (VACUUM, REINDEX
 * SCHEMA, REFRESH ... CONCURRENTLY), and `unknown` when it can leave an INVALID index (the index
 * forms of CONCURRENTLY). A link that broke is `unknown`. A restart settles an `executing`
 * receipt as `unknown`, because the receipt is not a transaction's. Stop cancels the command by
 * its run label (`cancelRun` with no transaction start).
 */
import { performance } from 'node:perf_hooks';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import {
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlNotice,
  type SqlResult,
  type SqlWriteOutcome,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import type pg from 'pg';
import { StatementNotSupportedError } from '../../providerUnavailable';
import { QueryTimeoutError } from '../../run/abortReasons';
import {
  boundedNotices,
  SQL_MAX_NOTICES,
  SQL_MESSAGE_BYTES,
  utf8Prefix
} from '../../sql/run/sqlResultSchema';
import { providerErrorOf } from '../client/postgresqlErrors';
import {
  type HeldLease,
  heldLease,
  type PostgresqlLease,
  type PostgresqlLeases
} from '../client/postgresqlLeases';
import type { PostgresqlWriteRun } from '../writes/postgresqlWrites';
import { invalidIndexes, invalidIndexText } from './postgresqlIndexProbe';
import {
  PG_LOCK_TIMEOUT_MS,
  PostgresqlRunStopped,
  type PostgresqlStopReason
} from './postgresqlReads';
import { beginRunSession, type RunIdentity, runLabelOf } from './postgresqlRunIdentity';
import { RUN_STOPPED, StepTracker, settleStop } from './postgresqlStop';

/** What a command that failed or stopped after it went out may leave. */
export const MAINTENANCE_PARTS_TEXT =
  'It ran outside a transaction, so parts of it may remain: check the table for an INVALID index.';

/** A connection whose pooler moves statements between server processes. */
export const POOLED_TEXT =
  'This connection goes through a pooler that changes the server process between statements, so VACUUM and the CONCURRENTLY commands cannot run on it. Use a direct connection.';

/** The probe found no INVALID index of the table. */
const NO_INVALID_INDEX_TEXT =
  'It ran outside a transaction; no INVALID index of the table remains.';

/**
 * Whether a failed or stopped `run` can leave parts behind: the CONCURRENTLY forms of CREATE INDEX,
 * DROP INDEX and REINDEX, which the executor marks with their probe.
 */
const leavesParts = (run: PostgresqlWriteRun): boolean => run.indexProbe !== undefined;

function stopReasonOf(reason: unknown): PostgresqlStopReason {
  if (reason instanceof QueryTimeoutError) return 'timeout';
  if (reason instanceof PostgresqlRunStopped) return reason.stopReason;
  return 'user';
}

type Times = { execution: number; connection: number };

export class PostgresqlMaintenance {
  private readonly leases: Pick<PostgresqlLeases, 'acquire'>;

  constructor(leases: Pick<PostgresqlLeases, 'acquire'>) {
    this.leases = leases;
  }

  /** Runs one command and answers its result; it never throws for a server or driver error. */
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
      const deadlinePassed = Date.now() >= run.deadlineAt;
      return this.notSent(
        run,
        { error: providerErrorOf(error, run.text, { deadlinePassed }) },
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

  private base(run: PostgresqlWriteRun, times: Times) {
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

  /** The receipt's outcome; a receipt write that fails here changes no remote action. */
  private settle(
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

  /** A receipt step before the command: one that fails or throws answers false. */
  private receiptStep(step: () => boolean): boolean {
    try {
      return step();
    } catch {
      return false;
    }
  }

  /** A command that never reached the server. */
  private notSent(
    run: PostgresqlWriteRun,
    why: { stopped: true } | { error: ProviderError },
    times: Times,
    notices: { notices: SqlNotice[]; truncated: boolean } = { notices: [], truncated: false }
  ): SqlResult {
    this.settle(run, 'not-dispatched');
    return this.ended(run, 'not-dispatched', why, times, notices);
  }

  private ended(
    run: PostgresqlWriteRun,
    writeOutcome: Exclude<SqlWriteOutcome, 'committed'>,
    why:
      | {
          stopped: true;
          confirmation?: 'not-dispatched' | 'server-confirmed' | 'client-disconnected';
          reason?: unknown;
        }
      | { error: ProviderError },
    times: Times,
    notices: { notices: SqlNotice[]; truncated: boolean },
    /** What the probe found of the INVALID indexes; null: not probed or failed. */
    named: string | null = null
  ): SqlResult {
    const base = this.base(run, times);
    const noticeFields = {
      ...(notices.notices.length > 0 ? { notices: notices.notices } : {}),
      ...(notices.truncated ? { noticesTruncated: true } : {})
    };
    // An unknown outcome is its own status, with WRITE_OUTCOME_UNKNOWN (the result rules). Its
    // message keeps what happened first: the server's error, the stop or the time limit.
    if (writeOutcome === 'unknown') {
      const first =
        'error' in why
          ? why.error.code === WRITE_OUTCOME_UNKNOWN
            ? ''
            : `${why.error.message} `
          : stopReasonOf(why.reason ?? run.signal.reason) === 'timeout'
            ? 'The command passed its time limit and was stopped. '
            : 'The command was stopped. ';
      const parts = leavesParts(run)
        ? (named ?? MAINTENANCE_PARTS_TEXT)
        : WRITE_OUTCOME_UNKNOWN_TEXT;
      return {
        ...base,
        status: 'unknown',
        writeOutcome,
        error: { code: WRITE_OUTCOME_UNKNOWN, message: `${first}${parts}`, retryable: false },
        ...noticeFields
      };
    }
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
          message: 'The command passed its time limit and was stopped.',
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
    let executionStart = 0;
    const times = (): Times => ({
      execution: executionStart === 0 ? 0 : Math.round(performance.now() - executionStart),
      connection
    });
    try {
      const remaining = Math.max(1, run.deadlineAt - Date.now());
      // Session-level: there is no transaction for a local setting to last in.
      await step(
        client.query(
          `SELECT set_config('statement_timeout', $1, false),
                  set_config('lock_timeout', $2, false)`,
          [String(remaining), String(Math.min(PG_LOCK_TIMEOUT_MS, remaining))]
        )
      );
      const session = await step(
        beginRunSession(client, runLabelOf(run.operationId), {
          local: false,
          ...(run.schema !== null ? { searchPath: quoteIdentifier(run.schema) } : {})
        })
      );
      // Stop finds the command by its run label: it has no transaction start of its own.
      identity = { ...session, transactionStartMicros: '0' };
      const gated = run.versionGate?.(identity.serverVersion) ?? null;
      if (gated !== null) throw new StatementNotSupportedError('server-version', gated);
      // The settings and the label are the session's: a pooler that moves each statement to
      // another server process would leave them on the wrong one, and Stop could reach another
      // client. A second look at the process refuses that case before anything goes out.
      const again = await step(
        client.query<{ pid: number }>('SELECT pg_catalog.pg_backend_pid() AS pid')
      );
      if (again.rows[0]?.pid !== identity.pid) {
        throw Object.assign(new Error(POOLED_TEXT), {
          providerError: { code: 'STATEMENT_NOT_SUPPORTED', message: POOLED_TEXT, retryable: false }
        });
      }
      // The final recheck goes before the command: nothing can stop it from committing later.
      if (run.signal.aborted) throw RUN_STOPPED;
      const refusal = run.beforeCommit?.() ?? null;
      if (refusal !== null) {
        throw Object.assign(new Error(refusal), {
          providerError: { code: WRITE_NOT_COMMITTED, message: refusal, retryable: false }
        });
      }
      if (!this.receiptStep(() => run.receipt.markExecuting())) {
        throw Object.assign(new Error('not recorded'), {
          providerError: {
            code: WRITE_NOT_RECORDED,
            message: 'The command was not sent: its record could not be saved.',
            retryable: false
          }
        });
      }
      dispatched = true;
      executionStart = performance.now();
      const output = await step(client.query(run.text));
      // The command finished: its receipt says committed, as a write's does.
      const command = (output as pg.QueryResult).command ?? run.command;
      const noted =
        this.receiptStep(() => run.receipt.markCommitPending()) &&
        this.settle(run, 'committed', { command, affectedRows: null });
      const clean = await this.reset(client, lease);
      lease.release(clean);
      const bounded = boundedNotices(notices);
      return {
        ...this.base(run, times()),
        status: 'success',
        writeOutcome: 'committed',
        // The window says Completed: nothing was committed.
        noTransaction: true,
        command,
        payload: { kind: 'command', command, affectedRows: null },
        affectedRows: null,
        ...(bounded.notices.length > 0 || !noted
          ? {
              notices: [
                ...bounded.notices,
                ...(noted
                  ? []
                  : [
                      {
                        severity: 'WARNING',
                        message: 'The command finished, but Monghoul could not record its outcome.'
                      }
                    ])
              ]
            }
          : {}),
        ...(bounded.truncated ? { noticesTruncated: true } : {})
      };
    } catch (error) {
      return await this.failed(run, lease, client, error, {
        tracker,
        identity,
        dispatched,
        times: times(),
        notices
      });
    } finally {
      client.off('notice', onNotice);
    }
  }

  /** The cleanup after a command: DISCARD ALL, or RESET ALL on a script's lease. */
  private async reset(client: pg.Client, lease: PostgresqlLease): Promise<boolean> {
    const sql = lease.keepsSession === true ? 'RESET ALL' : 'DISCARD ALL';
    const reset = client.query(sql).then(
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

  private async failed(
    run: PostgresqlWriteRun,
    lease: PostgresqlLease,
    client: pg.Client,
    error: unknown,
    state: {
      tracker: StepTracker;
      identity: RunIdentity | null;
      dispatched: boolean;
      times: Times;
      notices: SqlNotice[];
    }
  ): Promise<SqlResult> {
    const bounded = boundedNotices(state.notices);
    // What a command that went out leaves: nothing harmful, or an INVALID index.
    const after: WriteOutcomePhase = leavesParts(run) ? 'unknown' : 'rolled-back';
    // The INVALID indexes it left, named on the run's own connection before its reset.
    let named: string | null = null;
    const probe = async () => {
      const target = run.indexProbe;
      // A probe with nothing to look up says nothing: "none remains" would be a guess.
      if (!state.dispatched || !target || (!target.table && !target.index && !target.schema)) {
        return;
      }
      const names = await invalidIndexes(client, target);
      if (names !== null) named = invalidIndexText(names) ?? NO_INVALID_INDEX_TEXT;
    };
    if (error === RUN_STOPPED || error instanceof QueryTimeoutError) {
      const confirmation = await settleStop({
        lease,
        tracker: state.tracker,
        identity: state.identity,
        dispatched: state.dispatched,
        begun: true,
        cleanup: async () => {
          await probe();
          return this.reset(client, lease);
        }
      });
      const outcome = !state.dispatched
        ? 'not-dispatched'
        : confirmation === 'client-disconnected'
          ? 'unknown'
          : after;
      this.settle(run, outcome);
      const reason = error instanceof QueryTimeoutError ? error : undefined;
      return this.ended(
        run,
        outcome,
        { stopped: true, confirmation, ...(reason ? { reason } : {}) },
        state.times,
        bounded,
        named
      );
    }
    await probe();
    const clean = await this.reset(client, lease);
    lease.release(clean);
    const own = (error as { providerError?: ProviderError } | null)?.providerError;
    if (!state.dispatched) {
      this.settle(run, 'not-dispatched');
      const providerError =
        own ?? providerErrorOf(error, run.text, { deadlinePassed: Date.now() >= run.deadlineAt });
      return this.ended(run, 'not-dispatched', { error: providerError }, state.times, bounded);
    }
    // A link that broke while the command ran: whether it finished is not known.
    const lost = !clean && (error as { code?: unknown } | null)?.code === undefined;
    const outcome = lost ? 'unknown' : after;
    this.settle(run, outcome);
    const providerError = lost
      ? { code: WRITE_OUTCOME_UNKNOWN, message: WRITE_OUTCOME_UNKNOWN_TEXT, retryable: false }
      : providerErrorOf(error, run.text, { deadlinePassed: Date.now() >= run.deadlineAt });
    return this.ended(run, outcome, { error: providerError }, state.times, bounded, named);
  }
}
