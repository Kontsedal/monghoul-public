/**
 * The ClickHouse write executor: one write is one HTTP request on a lease. With no transactions,
 * the send is the point of no return, so the receipt moves to `commit-pending` with no `await`
 * between the final recheck and the send. A 200 is committed; an error raised before the
 * statement starts is rolled back; anything else is unknown, since ClickHouse writes block by
 * block.
 */
import { performance } from 'node:perf_hooks';
import {
  MUTATION_QUEUED_CODE,
  WRITE_DISABLED,
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlNotice,
  type SqlResult,
  type SqlWriteOutcome
} from '@shared/providers/sql/sqlResult';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import type { WriteReceiptSteps } from '../../sql/writes/sqlRecordedWrite';
import type { ClickhouseLease, ClickhouseTarget } from '../client/clickhouseContexts';
import {
  CLICKHOUSE_CODES,
  type ClickhouseServerError,
  parseServerError
} from '../client/clickhouseErrors';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  readText,
  sendRequest,
  serverErrorOf,
  withoutCredentials
} from '../client/clickhouseHttp';
import { killClickhouseQuery } from '../client/clickhouseKill';
import { clickhouseProviderError, constrainedSetting } from '../run/clickhouseReads';
import { parseSummary } from '../run/clickhouseSummary';

/** A write refused because the server user may not write. */
export const SERVER_USER_READONLY_TEXT =
  'The server user of this connection is read-only (its readonly setting), so it cannot write.';

/** A write that failed after it started: ClickHouse may have saved part of it. */
export const CLICKHOUSE_PARTIAL_TEXT =
  'ClickHouse has no transactions, so part of this write may be saved. Check the data before you run it again.';

/** No answer came. The server does not stop a write when its request ends. */
export const CLICKHOUSE_NO_ANSWER_TEXT =
  'ClickHouse has no transactions, and the server may still run this write, so part of it may be saved. Check the data before you run it again.';

/** A stop after the write went out. */
export const STOPPED_AFTER_SEND_TEXT =
  'Stop came after the write went out. ClickHouse has no transactions, so the write may have changed data.';

/** A newer run of the tab stopped the write after it went out. */
const SUPERSEDED_AFTER_SEND_TEXT =
  'A newer run of this tab stopped the write after it went out. ClickHouse has no transactions, so the write may have changed data.';

/** The connection closed after the send; the KILL can come too late or fail. */
export const CLOSED_AFTER_SEND_TEXT =
  'The connection closed after the write went out. Monghoul asked the server to stop it, but the server may still run it, and ClickHouse has no transactions. Check the data before you run it again.';

/** The time limit after the write went out. */
export const TIME_LIMIT_AFTER_SEND_TEXT =
  'The write passed its time limit after it went out. ClickHouse has no transactions, so the write may have changed data.';

/** A matching unfinished mutation, possibly another user's, so the write is unknown. */
export const MUTATION_QUEUED_TEXT =
  'The wait for the mutation ended, and the server still holds a mutation of this table that is not done. It can be this write or another one, and it can still fail on a part. Check system.mutations before you run it again.';

/** A mutation's wait that ended with no queued notice. */
export const MUTATION_GOES_ON_TEXT = 'A mutation can go on after the wait ends.';

const QUEUED_NOTICE: SqlNotice = {
  severity: 'NOTICE',
  code: MUTATION_QUEUED_CODE,
  message: MUTATION_QUEUED_TEXT
};

/** A recheck or receipt failure after the receipt said `executing`: nothing went out. */
const NOT_SENT_TEXT = 'The write was not sent: its record could not be saved.';

/**
 * Errors raised before a write that fills no rows runs, so it rolled back. An INSERT and a write
 * in parts stay unknown on every error: blocks may be saved before a function or a materialized
 * view raises. `refusedBeforeStart` adds the 452 exception.
 */
const BEFORE_START_CODES: ReadonlySet<number> = new Set([
  CLICKHOUSE_CODES.SYNTAX_ERROR,
  CLICKHOUSE_CODES.ACCESS_DENIED,
  CLICKHOUSE_CODES.READONLY,
  CLICKHOUSE_CODES.SETTING_CONSTRAINT_VIOLATION
]);

/**
 * Errors naming the object of a one-step write, raised before any change; unknown for `inParts`.
 */
const ONE_OBJECT_CODES: ReadonlySet<number> = new Set([
  16, // NO_SUCH_COLUMN_IN_TABLE
  46, // UNKNOWN_FUNCTION
  47, // UNKNOWN_IDENTIFIER
  48, // NOT_IMPLEMENTED
  57, // TABLE_ALREADY_EXISTS
  CLICKHOUSE_CODES.UNKNOWN_TABLE,
  CLICKHOUSE_CODES.UNKNOWN_DATABASE,
  69, // ARGUMENT_OUT_OF_BOUND: a name over the server's limit
  82, // DATABASE_ALREADY_EXISTS
  219, // DATABASE_NOT_EMPTY
  344, // SUPPORT_IS_DISABLED
  359, // TABLE_SIZE_EXCEEDS_MAX_DROP_SIZE_LIMIT
  420 // CANNOT_UPDATE_COLUMN
]);

/** ENAMETOOLONG: a path the operating system refused, so the file operation did not happen. */
const NAME_TOO_LONG = /\berrno: 36\b/;

/**
 * Refused before start, so nothing changed: a 452 on a setting the request sent, a RENAME DATABASE
 * failing on the file-name limit (425), or a listed code for a write that fills no rows.
 */
function refusedBeforeStart(
  run: Pick<ClickhouseSendRun, 'command' | 'inParts'>,
  error: Pick<ClickhouseServerError, 'code' | 'message'>,
  sent: Readonly<Record<string, string | number>>
): boolean {
  if (error.code === CLICKHOUSE_CODES.SETTING_CONSTRAINT_VIOLATION) {
    const name = /\bSetting (\w+)/.exec(error.message)?.[1];
    if (name !== undefined && Object.hasOwn(sent, name)) return true;
  }
  if (
    run.command === 'RENAME DATABASE' &&
    run.inParts !== true &&
    error.code === CLICKHOUSE_CODES.SYSTEM_ERROR &&
    NAME_TOO_LONG.test(error.message)
  ) {
    return true;
  }
  // An INSERT and a write in parts fill rows block by block: any other server error may come after
  // a block was saved.
  const fillsRows = run.command === 'INSERT' || run.inParts === true;
  return !fillsRows && (BEFORE_START_CODES.has(error.code) || ONE_OBJECT_CODES.has(error.code));
}

/** One write run, as the executor builds it. */
export interface ClickhouseWriteRun {
  operationId: string;
  requestDigest: string;
  target: ClickhouseTarget;
  database: string;
  /** The exact text the run sends: one statement. */
  text: string;
  statementClass: 'dml' | 'ddl';
  /** The classifier's command, such as `INSERT` or `ALTER TABLE UPDATE`. */
  command: string;
  resultLimit: number;
  deadlineAt: number;
  requestRevision?: number;
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  signal: AbortSignal;
  receipt: WriteReceiptSteps;
  /** For the `system.mutations` check after a mutation's wait ended. */
  mutationTable?: { database: string; table: string };
  /** Commits in parts: INSERT ... SELECT, CREATE ... AS SELECT, a RENAME or DROP list. */
  inParts?: boolean;
  /**
   * The final recheck before each send, the first and every retry: why the write must not go out
   * now, or null. It has no side effect, so it can run more than once.
   */
  beforeSend?: () => string | null;
  /** Called once, as the request goes out: from here a stop cannot undo the write. */
  onSent?: () => void;
  /** An import batch's body; the URL statement holds names only. */
  body?: Uint8Array;
  /** Settings of this run only, over `writeSettings` (an import's `input_format_*`). */
  settings?: Readonly<Record<string, string | number>>;
  /** A time limit in place of the profile's (an import batch gets at least 60 s). */
  timeLimitMs?: number;
}

/** The fields of a write run one send reads, and the query ID of the send. */
export type ClickhouseSendRun = Pick<
  ClickhouseWriteRun,
  | 'operationId'
  | 'target'
  | 'database'
  | 'text'
  | 'command'
  | 'deadlineAt'
  | 'signal'
  | 'mutationTable'
  | 'inParts'
  | 'onSent'
  | 'beforeSend'
  | 'body'
  | 'settings'
  | 'timeLimitMs'
> & {
  /** The send's query ID, for the KILL; the operation ID when absent. */
  queryId?: string;
};

/**
 * `done`, `refused` before start (nothing changed), `stopped` before a send went out (nothing
 * changed), or `unknown`.
 */
export type ClickhouseSendAnswer =
  | { kind: 'done'; affectedRows: string | null }
  | { kind: 'refused'; error: ProviderError }
  | { kind: 'stopped' }
  | { kind: 'unknown'; message: string; error?: ProviderError; notices?: SqlNotice[] };

export interface ClickhouseWritesDeps {
  lease(target: ClickhouseTarget, signal?: AbortSignal): Promise<ClickhouseLease>;
  send?(endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput): Promise<ClickhouseAnswer>;
}

type Times = { execution: number; connection: number };

/** Settings an older server rejects with 115; the write retries without them. */
const NEWER_SETTINGS = new Set(['input_format']);

/** The settings a write sends that a settings constraint may refuse; the rest stay. */
const DROPPABLE = new Set([
  'max_execution_time',
  'insert_deduplication_token',
  'async_insert',
  'input_format_parallel_parsing'
]);

/**
 * Write settings: answer after the whole statement, the time limit, a mutation's wait, and the
 * operation id as dedup token. `async_insert = 0`, since an async insert answers early.
 */
export function writeSettings(
  run: Pick<ClickhouseWriteRun, 'command' | 'operationId'>,
  queryTimeoutMs: number
): Record<string, string | number> {
  return {
    wait_end_of_query: 1,
    max_execution_time: queryTimeoutMs / 1000,
    timeout_overflow_mode: 'throw',
    ...(run.command.startsWith('ALTER TABLE') ? { mutations_sync: 2 } : {}),
    ...(run.command === 'INSERT'
      ? { insert_deduplication_token: run.operationId, async_insert: 0 }
      : {})
  };
}

/**
 * Why a sent write ended: the time limit, a newer run or a Stop. Closing the connection kills it
 * instead (`CLOSED_AFTER_SEND_TEXT`); other sweeps wait for the answer.
 */
function stopText(run: Pick<ClickhouseWriteRun, 'signal' | 'mutationTable'>): string {
  const reason = run.signal.reason;
  const text =
    reason instanceof QueryTimeoutError
      ? TIME_LIMIT_AFTER_SEND_TEXT
      : reason instanceof QueryCancelledError && reason.stopReason === 'superseded'
        ? SUPERSEDED_AFTER_SEND_TEXT
        : STOPPED_AFTER_SEND_TEXT;
  return withMutationNote(run, text);
}

/** The server may go on with the mutation after the wait ends. */
function withMutationNote(run: Pick<ClickhouseWriteRun, 'mutationTable'>, text: string): string {
  return run.mutationTable ? `${text} ${MUTATION_GOES_ON_TEXT}` : text;
}

/** A count from the summary: decimal text, or null when the server gave none or 0 for a non-INSERT. */
function affectedRowsOf(
  run: Pick<ClickhouseWriteRun, 'command'>,
  answer: ClickhouseAnswer
): string | null {
  // An INSERT reports its rows; a DELETE, an ALTER and DDL report 0 whatever they changed.
  if (run.command !== 'INSERT') return null;
  return parseSummary(answer.summary)?.writtenRows ?? null;
}

/**
 * Why a send must not go out now, or null: a Stop, a close of the lease, the time limit, or the
 * final recheck. The send guards each attempt with it, the first and every retry, with no `await`
 * between the check and the send. A change that lands between two attempts so sends nothing more.
 */
function sendBlocked(
  run: ClickhouseSendRun,
  lease: ClickhouseLease
): Exclude<ClickhouseSendAnswer, { kind: 'done' | 'unknown' }> | null {
  if (run.signal.aborted || lease.signal.aborted || lease.lifecycle.aborted) {
    return { kind: 'stopped' };
  }
  if (Date.now() >= run.deadlineAt) {
    const message = `The query passed its time limit of ${run.target.config.queryTimeoutMs} ms before it went out.`;
    return { kind: 'refused', error: { code: 'QUERY_TIMEOUT', message, retryable: false } };
  }
  const refusal = run.beforeSend?.() ?? null;
  if (refusal !== null) {
    return {
      kind: 'refused',
      error: { code: WRITE_NOT_COMMITTED, message: refusal, retryable: false }
    };
  }
  return null;
}

export class ClickhouseWrites {
  private readonly deps: ClickhouseWritesDeps;

  constructor(deps: ClickhouseWritesDeps) {
    this.deps = deps;
  }

  /** Runs one write and answers its result; it never throws for a server or transport error. */
  async run(run: ClickhouseWriteRun): Promise<SqlResult> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let lease: ClickhouseLease;
    try {
      lease = await this.deps.lease(run.target, run.signal);
    } catch (error) {
      const times = { execution: 0, connection: elapsed() };
      if (run.signal.aborted) return this.notSent(run, { stopped: true }, times);
      const deadlinePassed = Date.now() >= run.deadlineAt;
      return this.notSent(
        run,
        { error: clickhouseProviderError(error, run.text, deadlinePassed) },
        times
      );
    }
    try {
      return await this.onLease(run, lease, elapsed());
    } finally {
      lease.release();
    }
  }

  private base(run: ClickhouseWriteRun, times: Times) {
    return {
      version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
      providerId: 'clickhouse' as const,
      operationId: run.operationId,
      requestDigest: run.requestDigest,
      executedAt: new Date().toISOString(),
      // The whole run, as MongoDB's: the result header shows it less the connection time.
      executionTimeMs: times.execution + times.connection,
      connectionTimeMs: times.connection,
      resultLimit: run.resultLimit,
      statementClass: run.statementClass,
      command: run.command,
      ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision }),
      ...(run.statement === undefined ? {} : { statement: run.statement })
    };
  }

  /** The receipt's outcome; a receipt write that fails here changes no remote action. */
  private settle(
    run: ClickhouseWriteRun,
    outcome: WriteOutcomePhase,
    facts?: { command?: string | null; affectedRows?: string | null }
  ): boolean {
    try {
      return run.receipt.settle(outcome, facts);
    } catch {
      return false;
    }
  }

  private step(step: () => boolean): boolean {
    try {
      return step();
    } catch {
      return false;
    }
  }

  /** A write that never went out, before its receipt said `executing`. */
  private notSent(
    run: ClickhouseWriteRun,
    why: { stopped: true } | { error: ProviderError },
    times: Times
  ): SqlResult {
    this.settle(run, 'not-dispatched');
    return this.ended(run, 'not-dispatched', why, times);
  }

  /** A write that did not change data: not sent, or refused by the server before it started. */
  private ended(
    run: ClickhouseWriteRun,
    writeOutcome: Exclude<SqlWriteOutcome, 'committed' | 'unknown'>,
    why: { stopped: true } | { error: ProviderError },
    times: Times
  ): SqlResult {
    const base = this.base(run, times);
    if ('error' in why) return { ...base, status: 'error', writeOutcome, error: why.error };
    if (run.signal.reason instanceof QueryTimeoutError) {
      return {
        ...base,
        status: 'error',
        writeOutcome,
        error: {
          code: 'QUERY_TIMEOUT',
          message: `The query passed its time limit of ${run.target.config.queryTimeoutMs} ms before it went out.`,
          retryable: false
        }
      };
    }
    const reason =
      run.signal.reason instanceof QueryCancelledError ? run.signal.reason.stopReason : 'user';
    return {
      ...base,
      status: 'cancelled',
      writeOutcome,
      cancellation: { reason, confirmation: 'not-dispatched' }
    };
  }

  /** A write whose outcome no answer says. */
  private unknown(
    run: ClickhouseWriteRun,
    message: string,
    times: Times,
    extra?: ProviderError,
    notices: SqlNotice[] = []
  ) {
    this.settle(run, 'unknown');
    const result: SqlResult = {
      ...this.base(run, times),
      status: 'unknown',
      writeOutcome: 'unknown',
      error: {
        code: WRITE_OUTCOME_UNKNOWN,
        message,
        retryable: false,
        ...(extra?.serverCode === undefined ? {} : { serverCode: extra.serverCode }),
        ...(extra?.serverCodeName === undefined ? {} : { serverCodeName: extra.serverCodeName })
      },
      ...(notices.length > 0 ? { notices } : {})
    };
    return result;
  }

  private committed(
    run: ClickhouseWriteRun,
    affectedRows: string | null,
    times: Times,
    notices: SqlNotice[]
  ): SqlResult {
    const recorded = this.settle(run, 'committed', { command: run.command, affectedRows });
    const all = recorded
      ? notices
      : [
          ...notices,
          {
            severity: 'WARNING',
            message: 'The server ran this write, but Monghoul could not record its outcome.'
          }
        ];
    return {
      ...this.base(run, times),
      status: 'success',
      payload: { kind: 'command', command: run.command, affectedRows },
      affectedRows,
      writeOutcome: 'committed',
      commitAcknowledgedAt: new Date().toISOString(),
      ...(all.length > 0 ? { notices: all } : {})
    };
  }

  private async onLease(
    run: ClickhouseWriteRun,
    lease: ClickhouseLease,
    connection: number
  ): Promise<SqlResult> {
    const before: Times = { execution: 0, connection };
    // A server user with `readonly` 1 or 2 cannot write; the server would refuse it.
    if (lease.userReadonly !== 0) {
      return this.notSent(
        run,
        { error: { code: WRITE_DISABLED, message: SERVER_USER_READONLY_TEXT, retryable: false } },
        before
      );
    }
    if (run.signal.aborted || lease.signal.aborted)
      return this.notSent(run, { stopped: true }, before);
    // ── The point of no return: no `await` from the recheck to the send ──
    if (Date.now() >= run.deadlineAt) {
      const message = `The query passed its time limit of ${run.target.config.queryTimeoutMs} ms before it went out.`;
      return this.notSent(
        run,
        { error: { code: 'QUERY_TIMEOUT', message, retryable: false } },
        before
      );
    }
    const refusal = run.beforeSend?.() ?? null;
    if (refusal !== null) {
      return this.notSent(
        run,
        { error: { code: WRITE_NOT_COMMITTED, message: refusal, retryable: false } },
        before
      );
    }
    if (!this.step(() => run.receipt.markExecuting())) {
      return this.notSent(
        run,
        { error: { code: WRITE_NOT_RECORDED, message: NOT_SENT_TEXT, retryable: false } },
        before
      );
    }
    if (!this.step(() => run.receipt.markCommitPending())) {
      this.settle(run, 'rolled-back');
      return this.ended(
        run,
        'rolled-back',
        { error: { code: WRITE_NOT_RECORDED, message: NOT_SENT_TEXT, retryable: false } },
        before
      );
    }
    const executionStart = performance.now();
    const times = (): Times => ({
      execution: Math.round(performance.now() - executionStart),
      connection
    });
    const answer = await this.sendOnLease(run, lease);
    if (answer.kind === 'done') return this.committed(run, answer.affectedRows, times(), []);
    if (answer.kind === 'refused' || answer.kind === 'stopped') {
      this.settle(run, 'rolled-back');
      const why = answer.kind === 'refused' ? { error: answer.error } : { stopped: true as const };
      return this.ended(run, 'rolled-back', why, times());
    }
    return this.unknown(run, answer.message, times(), answer.error, answer.notices ?? []);
  }

  /**
   * Send one write once and report the answer. The caller set `commit-pending` with no await before
   * this. A Stop or close sends the KILL of the query id. Never throws.
   */
  async sendOnLease(run: ClickhouseSendRun, lease: ClickhouseLease): Promise<ClickhouseSendAnswer> {
    const send = this.deps.send ?? sendRequest;
    const queryId = run.queryId ?? run.operationId;
    const request = new AbortController();
    let stoppedAfterSend = false;
    const onStop = () => {
      stoppedAfterSend = true;
      void killClickhouseQuery(lease.endpoint, queryId, send).finally(() =>
        request.abort(run.signal.reason)
      );
    };
    // On a close the KILL goes first; the request holds the permit, so the tunnel stays open.
    let closedAfterSend = false;
    const onLifecycleStop = () => {
      closedAfterSend = true;
      void killClickhouseQuery(lease.endpoint, queryId, send).finally(() =>
        request.abort(lease.lifecycle.reason)
      );
    };
    run.signal.addEventListener('abort', onStop, { once: true });
    lease.lifecycle.addEventListener('abort', onLifecycleStop, { once: true });
    // A mutation made since this moment is this write's. The app's monotonic clock times
    // the wait, and the server's clock dates the mutation: the two wall clocks can differ.
    const sentAt = performance.now();
    let attempts = 0;
    try {
      let settings: Record<string, string | number> = {
        ...writeSettings(run, run.timeLimitMs ?? run.target.config.queryTimeoutMs),
        ...run.settings
      };
      for (;;) {
        // ── Each attempt's point of no return: no `await` from this check to the send ──
        const blocked = sendBlocked(run, lease);
        if (blocked) return blocked;
        if (attempts++ === 0) {
          try {
            run.onSent?.();
          } catch {
            // The outcome does not depend on the caller's display.
          }
        }
        const answer = await send(lease.endpoint, {
          query: run.text,
          queryId,
          database: run.database,
          ...(run.body === undefined ? {} : { body: run.body }),
          settings: { ...lease.settings, ...settings },
          signal: request.signal,
          headerTimeoutMs: Math.max(1, run.deadlineAt - Date.now())
        });
        if (answer.status === 200) {
          // The answer comes after the whole statement; an unreadable body leaves it unknown.
          const body = await readText(answer.body, 64 * 1024).catch(() => null);
          if (body === null) {
            return {
              kind: 'unknown',
              message: `The answer of the write could not be read. ${CLICKHOUSE_NO_ANSWER_TEXT}`
            };
          }
          // A 200 can still carry an error in the body when progress headers are on.
          if (answer.exceptionCode !== null || /\bCode: \d+\. DB::Exception/.test(body)) {
            const late = withoutCredentials(
              parseServerError(body, answer.exceptionCode),
              lease.endpoint
            );
            const mapped = clickhouseProviderError(late, run.text, Date.now() >= run.deadlineAt);
            return {
              kind: 'unknown',
              message: withMutationNote(run, `${mapped.message} ${CLICKHOUSE_PARTIAL_TEXT}`),
              error: mapped
            };
          }
          return { kind: 'done', affectedRows: affectedRowsOf(run, answer) };
        }
        const error = withoutCredentials(
          await serverErrorOf(answer, lease.endpoint),
          lease.endpoint
        );
        // A settings constraint refused a setting the write can go without, or an older server
        // does not know a newer one: nothing ran.
        const name = constrainedSetting(error, settings);
        const unknown =
          error.code === CLICKHOUSE_CODES.UNKNOWN_SETTING
            ? (/\bSetting (\w+) is neither/.exec(error.message)?.[1] ?? null)
            : null;
        const drop =
          name !== null && DROPPABLE.has(name)
            ? name
            : unknown !== null && NEWER_SETTINGS.has(unknown) && Object.hasOwn(settings, unknown)
              ? unknown
              : null;
        if (drop !== null) {
          settings = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== drop));
          continue;
        }
        const sent = { ...lease.settings, ...settings };
        return await this.failed(run, lease, error, {
          stoppedAfterSend,
          closedAfterSend,
          sentAt,
          sent
        });
      }
    } catch (error) {
      // No answer: a lost connection, the client deadline, a stop or the lifecycle.
      const mutation = await this.queuedMutation(run, lease, sentAt);
      // A queued mutation of the table may be another user's: unknown, with the notice.
      if (mutation)
        return { kind: 'unknown', message: MUTATION_QUEUED_TEXT, notices: [QUEUED_NOTICE] };
      if (stoppedAfterSend) return { kind: 'unknown', message: stopText(run) };
      if (closedAfterSend) return { kind: 'unknown', message: CLOSED_AFTER_SEND_TEXT };
      const deadlinePassed = Date.now() >= run.deadlineAt;
      const mapped = clickhouseProviderError(error, run.text, deadlinePassed);
      const message = withMutationNote(run, `${mapped.message} ${CLICKHOUSE_NO_ANSWER_TEXT}`);
      return { kind: 'unknown', message };
    } finally {
      run.signal.removeEventListener('abort', onStop);
      lease.lifecycle.removeEventListener('abort', onLifecycleStop);
      request.abort();
    }
  }

  /** An error answer: refused when nothing ran, else a queued mutation or unknown. */
  private async failed(
    run: ClickhouseSendRun,
    lease: ClickhouseLease,
    error: ClickhouseServerError,
    send: {
      stoppedAfterSend: boolean;
      /** A close ended the lease after the send; a `QUERY_WAS_CANCELLED` answer means the same. */
      closedAfterSend: boolean;
      /** The send's `performance.now()`. */
      sentAt: number;
      /** The settings the request sent: the lease's and the run's. */
      sent: Readonly<Record<string, string | number>>;
    }
  ): Promise<ClickhouseSendAnswer> {
    const { stoppedAfterSend, sentAt } = send;
    const deadlinePassed = Date.now() >= run.deadlineAt;
    const mapped = clickhouseProviderError(error, run.text, deadlinePassed);
    if (refusedBeforeStart(run, error, send.sent)) return { kind: 'refused', error: mapped };
    // A mutation's wait that ended at the time limit or at a stop: the server may hold it.
    if (
      error.code === CLICKHOUSE_CODES.TIMEOUT_EXCEEDED ||
      error.code === CLICKHOUSE_CODES.QUERY_WAS_CANCELLED
    ) {
      if (await this.queuedMutation(run, lease, sentAt)) {
        return {
          kind: 'unknown',
          message: MUTATION_QUEUED_TEXT,
          error: mapped,
          notices: [QUEUED_NOTICE]
        };
      }
    }
    if (stoppedAfterSend) return { kind: 'unknown', message: stopText(run), error: mapped };
    if (send.closedAfterSend) {
      return { kind: 'unknown', message: CLOSED_AFTER_SEND_TEXT, error: mapped };
    }
    return {
      kind: 'unknown',
      message: withMutationNote(run, `${mapped.message} ${CLICKHOUSE_PARTIAL_TEXT}`),
      error: mapped
    };
  }

  /**
   * Is an unfinished mutation of the table queued? One `system.mutations` read within 2 s. The
   * window uses the server's `now()` minus the wait, so clock skew does not matter.
   */
  private async queuedMutation(
    run: ClickhouseSendRun,
    lease: ClickhouseLease,
    sentAt: number
  ): Promise<boolean> {
    const target = run.mutationTable;
    if (!target || lease.lifecycle.aborted) return false;
    const send = this.deps.send ?? sendRequest;
    try {
      const answer = await send(lease.endpoint, {
        query:
          'SELECT count() FROM system.mutations WHERE database = {db:String} AND table = {t:String} AND NOT is_done AND create_time >= now() - toIntervalSecond({ago:UInt32})',
        settings: {
          ...lease.settings,
          param_db: target.database,
          param_t: target.table,
          // An old failed mutation stays `is_done = 0` for ever: only one made since the send
          // counts.
          param_ago: Math.ceil((performance.now() - sentAt) / 1000) + 1,
          readonly: 2,
          max_execution_time: 2,
          default_format: 'TabSeparated'
        },
        signal: AbortSignal.timeout(2_000),
        headerTimeoutMs: 2_000
      });
      if (answer.status !== 200) {
        await answer.body.cancel().catch(() => {});
        return false;
      }
      return Number((await readText(answer.body, 1024)).trim()) > 0;
    } catch {
      return false;
    }
  }
}
