/**
 * The SQLite write executor. One write is one `run` request to a host process of the profile, in autocommit: the
 * statement commits whole when SQLite answers, and an error rolls it back whole. The send is the
 * point of no return: the receipt moves to `executing` and to `commit-pending` before it, with no
 * `await` between the final recheck and the send.
 *
 *   lease -> the final recheck -> receipt `executing`, then `commit-pending` -> the request, sent
 *   once -> receipt `committed`, `rolled-back` or `unknown`.
 *
 * A grid batch is one `applyBatch` request: its transaction checks the table and each
 * row before it changes it, and answers a conflict or SQLite's refusal with the change it names;
 * either rolls the whole batch back.
 *
 * SQLite's answer decides the outcome: an answer is committed, SQLite's error is rolled back. A
 * Stop, the deadline, a closed profile or a crash after the send kill the host before its answer,
 * so the outcome is unknown: SQLite rolls back a write that did not finish, and the file holds the
 * write only if its commit ended before the kill. The write is never sent again.
 */

import { performance } from 'node:perf_hooks';
import {
  ROW_CONFLICT,
  SCHEMA_CHANGED,
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlResult,
  type SqlWriteOutcome
} from '@shared/providers/sql/sqlResult';
import { IMPORT_TABLE_CHANGED_TEXT } from '@shared/providers/sql/sqlTableImport';
import type { SqliteBoundValue } from '@shared/providers/sqlite/sqliteParameters';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import type { WriteReceiptSteps } from '../../sql/writes/sqlRecordedWrite';
import type { SqliteLease, SqliteTarget } from '../host/sqliteContexts';
import { SqliteHostFailure } from '../host/sqliteHostProcess';
import type {
  SqliteApplyAnswer,
  SqliteBatchRequest,
  SqliteRunAnswer
} from '../host/sqliteHostProtocol';
import { sqlitePayloadOf, sqliteProviderError } from '../run/sqliteReads';

/** A stop after the write went out: the host was killed before its answer. */
export const SQLITE_STOPPED_AFTER_SEND_TEXT =
  'Stop came after the write went out. SQLite rolls back a write that did not finish, so the file holds this write only if it finished before the stop. Check the data before you run it again.';

/** The time limit after the write went out. */
const SQLITE_TIME_LIMIT_AFTER_SEND_TEXT =
  'The write passed its time limit after it went out. SQLite rolls back a write that did not finish, so the file holds this write only if it finished in time. Check the data before you run it again.';

/** The host ended after the write went out: a crash, a delete or an edit of the connection. */
const SQLITE_ENDED_AFTER_SEND_TEXT =
  'The SQLite process ended after the write went out. SQLite rolls back a write that did not finish, so the file holds this write only if it finished first. Check the data before you run it again.';

/** A grid change whose row another program changed or removed since the read. */
export const SQLITE_ROW_CONFLICT_TEXT =
  'This row changed or is no longer in the table, so nothing was applied. Run the query again to edit.';

/** A grid insert that added no row: a trigger or `INSERT OR IGNORE` logic skipped it. */
const SQLITE_ROW_SKIPPED_TEXT = 'This new row was not added, so nothing was applied.';

/** An import row that added no row: a trigger or ON CONFLICT IGNORE skipped it. */
const SQLITE_IMPORT_ROW_SKIPPED_TEXT =
  "SQLite added no row for this row: a trigger or the table's ON CONFLICT IGNORE skipped it, so the batch rolled back.";

/** A grid batch on a table whose columns or key changed since the read. */
export const SQLITE_SCHEMA_CHANGED_TEXT =
  'The table changed since the read (its columns or key). Run the query again to edit.';

/** A recheck or receipt failure after the receipt said `executing`: nothing went out. */
const NOT_SENT_TEXT = 'The write was not sent: its record could not be saved.';

/** One write run, as the executor builds it. */
export interface SqliteWriteRun {
  operationId: string;
  requestDigest: string;
  target: SqliteTarget;
  /** The exact text the run sends: one statement. */
  text: string;
  /** Its bound values: by position or by name (`sqliteBindingOf`). */
  params: SqliteBoundValue[] | Record<string, SqliteBoundValue>;
  statementClass: 'dml' | 'ddl';
  /** The plan's command, such as `INSERT` or `CREATE`. */
  command: string;
  resultLimit: number;
  deadlineAt: number;
  requestRevision?: number;
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  signal: AbortSignal;
  receipt: WriteReceiptSteps;
  /** The final recheck before the send: why the write must not go out now, or null. */
  beforeSend?: () => string | null;
  /** Called once, as the request goes out: from here a stop cannot undo the write. */
  onSent?: () => void;
  /**
   * A grid batch or an import batch: sent as `applyBatch` or `importRows` in
   * place of `text` and `params`.
   */
  batch?: SqliteBatchRequest;
}

export interface SqliteWritesDeps {
  lease(target: SqliteTarget, signal?: AbortSignal): Promise<SqliteLease>;
}

type Times = { execution: number; connection: number };

const timeoutBeforeText = (limitMs: number) =>
  `The query passed its time limit of ${limitMs} ms before it went out.`;

export class SqliteWrites {
  private readonly deps: SqliteWritesDeps;

  constructor(deps: SqliteWritesDeps) {
    this.deps = deps;
  }

  /** Runs one write and answers its result; it never throws for a SQLite or host error. */
  async run(run: SqliteWriteRun): Promise<SqlResult> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let lease: SqliteLease;
    try {
      lease = await this.deps.lease(run.target, run.signal);
    } catch (error) {
      const times = { execution: 0, connection: elapsed() };
      if (run.signal.aborted) return this.notSent(run, { stopped: true }, times);
      return this.notSent(run, { error: sqliteProviderError(error) }, times);
    }
    return this.onLease(run, lease, elapsed());
  }

  private base(run: SqliteWriteRun, times: Times) {
    return {
      version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
      providerId: 'sqlite' as const,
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

  /** The receipt's outcome; a receipt write that fails here changes nothing in the file. */
  private settle(
    run: SqliteWriteRun,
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
    run: SqliteWriteRun,
    why: { stopped: true } | { error: ProviderError },
    times: Times
  ): SqlResult {
    this.settle(run, 'not-dispatched');
    return this.ended(run, 'not-dispatched', why, times);
  }

  /** A write that did not change the file: not sent, or refused by SQLite. */
  private ended(
    run: SqliteWriteRun,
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
          message: timeoutBeforeText(run.target.config.queryTimeoutMs),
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

  /** A write whose outcome no answer says: the host ended after the send. */
  private unknown(run: SqliteWriteRun, times: Times): SqlResult {
    this.settle(run, 'unknown');
    const message =
      run.signal.reason instanceof QueryTimeoutError
        ? SQLITE_TIME_LIMIT_AFTER_SEND_TEXT
        : run.signal.aborted
          ? SQLITE_STOPPED_AFTER_SEND_TEXT
          : SQLITE_ENDED_AFTER_SEND_TEXT;
    return {
      ...this.base(run, times),
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: WRITE_OUTCOME_UNKNOWN, message, retryable: false }
    };
  }

  private committed(run: SqliteWriteRun, answer: SqliteRunAnswer, times: Times): SqlResult {
    // SQLite counts the rows of an INSERT, an UPDATE and a DELETE; a DDL keeps an older count.
    const affectedRows = run.statementClass === 'dml' ? String(answer.changes) : null;
    const recorded = this.settle(run, 'committed', { command: run.command, affectedRows });
    return {
      ...this.base(run, times),
      status: 'success',
      payload: answer.returned
        ? sqlitePayloadOf(answer.returned)
        : { kind: 'command', command: run.command, affectedRows },
      affectedRows,
      writeOutcome: 'committed',
      commitAcknowledgedAt: new Date().toISOString(),
      ...(recorded
        ? {}
        : {
            notices: [
              {
                severity: 'WARNING',
                message: 'SQLite ran this write, but Monghoul could not record its outcome.'
              }
            ]
          })
    };
  }

  /** A grid batch's answer: committed with its count, or rolled back with what stopped it. */
  private batchResult(run: SqliteWriteRun, applied: SqliteApplyAnswer, times: Times): SqlResult {
    if (applied.outcome === 'committed') {
      return this.committed(run, { changes: applied.affected, lastInsertRowid: '0' }, times);
    }
    this.settle(run, 'rolled-back');
    const error: ProviderError =
      applied.outcome === 'schema-changed'
        ? {
            code: SCHEMA_CHANGED,
            message:
              run.batch?.op === 'importRows'
                ? IMPORT_TABLE_CHANGED_TEXT
                : SQLITE_SCHEMA_CHANGED_TEXT,
            retryable: false
          }
        : applied.outcome === 'conflict'
          ? {
              code: ROW_CONFLICT,
              message:
                run.batch?.op === 'importRows'
                  ? SQLITE_IMPORT_ROW_SKIPPED_TEXT
                  : run.batch?.op === 'applyBatch' &&
                      run.batch.statements[applied.index]?.kind === 'insert'
                    ? SQLITE_ROW_SKIPPED_TEXT
                    : SQLITE_ROW_CONFLICT_TEXT,
              retryable: false,
              ...(applied.index >= 0 ? { changeIndex: applied.index } : {})
            }
          : {
              code: 'DATABASE_ERROR',
              message: applied.message,
              retryable: false,
              ...(applied.code.length > 0 && applied.code.length <= 64
                ? { serverCodeName: applied.code }
                : {}),
              ...(applied.index >= 0 ? { changeIndex: applied.index } : {})
            };
    return this.ended(run, 'rolled-back', { error }, times);
  }

  private async onLease(run: SqliteWriteRun, lease: SqliteLease, connection: number) {
    const before: Times = { execution: 0, connection };
    // The host ends after a PRAGMA, so no setting it made reaches the next run.
    // A DDL ends its host too: a TEMP table or trigger would outlive the run in the pool and
    // hide the main file's object of the same name.
    let kill = run.command === 'PRAGMA' || run.statementClass === 'ddl';
    try {
      if (run.signal.aborted || lease.signal.aborted) {
        return this.notSent(run, { stopped: true }, before);
      }
      // ── The point of no return: no `await` from the recheck to the send ──
      if (Date.now() >= run.deadlineAt) {
        return this.notSent(
          run,
          {
            error: {
              code: 'QUERY_TIMEOUT',
              message: timeoutBeforeText(run.target.config.queryTimeoutMs),
              retryable: false
            }
          },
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
      // Stop and the deadline kill the host: its statement ends at once, and rolls back.
      const onStop = () => {
        kill = true;
        lease.release(true);
      };
      run.signal.addEventListener('abort', onStop, { once: true });
      try {
        run.onSent?.();
        if (run.batch) {
          const applied = await lease.host.request<SqliteApplyAnswer>(run.batch);
          return this.batchResult(run, applied, times());
        }
        const answer = await lease.host.request<SqliteRunAnswer>({
          op: 'run',
          sql: run.text,
          params: run.params,
          // A write with RETURNING answers its rows, within a read's bounds.
          cap: run.resultLimit,
          budgetBytes: SQL_RESULT_PAYLOAD_BYTES
        });
        return this.committed(run, answer, times());
      } catch (error) {
        // SQLite answered an error: autocommit rolled the statement back whole.
        if (error instanceof SqliteHostFailure && !run.signal.aborted) {
          this.settle(run, 'rolled-back');
          return this.ended(run, 'rolled-back', { error: sqliteProviderError(error) }, times());
        }
        // The host ended before its answer: a Stop, the deadline, a closed profile or a crash.
        kill = true;
        return this.unknown(run, times());
      } finally {
        run.signal.removeEventListener('abort', onStop);
      }
    } finally {
      lease.release(kill);
    }
  }
}
