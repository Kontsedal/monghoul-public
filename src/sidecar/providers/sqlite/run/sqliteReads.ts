/**
 * A SQLite read.
 * The read leases a host process of the profile, sends the statement with the result cap and the
 * payload budget, and maps the answer to the shared result. Stop and the deadline kill the host:
 * `bun:sqlite` has no interrupt, and a killed process stops its statement at once. The
 * coordinator aborts the run's signal for both, with `QueryCancelledError` or `QueryTimeoutError`
 * as its reason, so the result says which.
 */
import { RESULT_METADATA_LIMIT, STATEMENT_NOT_SUPPORTED } from '@shared/providers/providerErrors';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  isCutCell,
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlCompletenessReason,
  type SqlResult,
  type TabularPayload,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import type { SqliteBoundValue } from '@shared/providers/sqlite/sqliteParameters';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import { fitResultBudget, ResultMetadataLimitError } from '../../sql/run/sqlResultSchema';
import type { SqliteLease, SqliteTarget } from '../host/sqliteContexts';
import { SqliteHostEnded, SqliteHostFailure } from '../host/sqliteHostProcess';
import type { SqliteClassifyAnswer, SqliteQueryAnswer } from '../host/sqliteHostProtocol';
import { sqliteOpenError } from '../host/sqliteTest';
import {
  captureSqliteEdit,
  SQLITE_EDIT_CAPTURE_BUDGET_MS,
  type SqliteEditOutcome
} from '../writes/sqliteEditCapture';
import type { SqliteEditableSelect } from '../writes/sqliteEditShape';
import type { SqliteEditSnapshots } from '../writes/sqliteEditSnapshots';
import { sqliteColumnsOf, sqliteResultCell } from './sqliteResult';
import { isSqlitePlanAnswer, readSqliteTableStats } from './sqliteTableStats';

export interface SqliteReadRun {
  operationId: string;
  requestDigest: string;
  target: SqliteTarget;
  /** The exact text the run sends: one statement. */
  text: string;
  /** Its bound values: by position or by name (`sqliteBindingOf`); none when it has none. */
  params?: SqliteBoundValue[] | Record<string, SqliteBoundValue>;
  command: string;
  resultLimit: number;
  /** The window's first row; absent or 0 for the first window. */
  rowOffset?: number;
  requestRevision?: number;
  /** The part of the tab's text the run sends (`SqlResult.statement`). */
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  /**
   * The host classes the text before the query, and anything but a read is refused: the
   * plan's class is the keywords' guess. An EXPLAIN never runs its statement, so it skips this.
   */
  checkRead?: boolean;
  /**
   * A tab's read of one table that the grid may edit: after the rows, the read captures
   * the edit facts on its own host and keeps them in the store (`SqliteEditSnapshots`).
   */
  edit?: { select: SqliteEditableSelect };
  /** The run's deadline, which bounds the capture. */
  deadlineAt?: number;
  signal: AbortSignal;
}

/**
 * A statement that is a PRAGMA, or an Explain of one: SQLite applies a flag PRAGMA when it
 * prepares it, so its host ends after the run.
 */
export const PRAGMA_TEXT = /^\s*(?:EXPLAIN\s+(?:QUERY\s+PLAN\s+)?)?PRAGMA\b/i;

/**
 * The refusal of a read whose text SQLite classes as a write: the plan took it for a read, so it
 * had no write review and no receipt, and it does not run.
 */
export const SQLITE_NOT_A_READ_TEXT =
  'SQLite classes this statement as a write, but Monghoul planned it as a read, so it did not run.';

export interface SqliteReadsDeps {
  lease(target: SqliteTarget, signal?: AbortSignal): Promise<SqliteLease>;
  /** The grid's edit snapshots; absent: no read captures. */
  edits?: Pick<SqliteEditSnapshots, 'put' | 'refuse'>;
}

/** SQLite's codes a second try can pass: another connection held the lock. */
const RETRYABLE = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED']);

const timeoutText = (limitMs: number) => `The query passed its time limit of ${limitMs} ms.`;

type Times = { execution: number; connection: number };

function baseResult(run: SqliteReadRun, times: Times) {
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
    ...(run.rowOffset ? { rowOffset: run.rowOffset } : {}),
    statementClass: 'read' as const,
    ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision }),
    ...(run.statement === undefined ? {} : { statement: run.statement })
  };
}

/**
 * A stopped read: the deadline as `QUERY_TIMEOUT`, else a cancel with the coordinator's reason. A
 * killed host stops its statement for certain, so a stop after the send is confirmed.
 */
function stoppedResult(
  run: SqliteReadRun,
  reason: unknown,
  dispatched: boolean,
  times: Times
): SqlResult {
  const base = baseResult(run, times);
  if (reason instanceof QueryTimeoutError) {
    return {
      ...base,
      status: 'error',
      error: {
        code: 'QUERY_TIMEOUT',
        message: timeoutText(run.target.config.queryTimeoutMs),
        retryable: true
      }
    };
  }
  return {
    ...base,
    status: 'cancelled',
    cancellation: {
      reason: reason instanceof QueryCancelledError ? reason.stopReason : 'user',
      confirmation: dispatched ? 'server-confirmed' : 'not-dispatched'
    }
  };
}

/** The safe error of a failed read: SQLite's own text and code name. */
export function sqliteProviderError(error: unknown): ProviderError {
  if (error instanceof SqliteHostFailure) {
    return {
      code: 'DATABASE_ERROR',
      message: error.message,
      retryable: RETRYABLE.has(error.code),
      ...(error.code.length > 0 && error.code.length <= 64 ? { serverCodeName: error.code } : {})
    };
  }
  if (error instanceof ResultMetadataLimitError) {
    return { code: RESULT_METADATA_LIMIT, message: error.message, retryable: false };
  }
  const message = error instanceof Error && error.message !== '' ? error.message : String(error);
  // The host process ended with no Stop: it crashed or the system ended it.
  if (error instanceof SqliteHostEnded)
    return { code: 'CONNECTION_LOST', message, retryable: true };
  return { code: 'DATABASE_ERROR', message, retryable: false };
}

/** The tabular payload of a host answer, with the shared completeness rules. Pure. */
export function sqlitePayloadOf(answer: SqliteQueryAnswer): TabularPayload {
  const rows = answer.rows.map((row) => row.map(sqliteResultCell));
  const byteLimited = answer.byteLimited === true;
  const rowLimited = answer.more;
  const valueCut = rows.some((row) => row.some((cell) => isCutCell(cell)));
  const reason: SqlCompletenessReason = byteLimited
    ? 'byte-limit'
    : rowLimited
      ? 'row-limit'
      : valueCut
        ? 'value-limit'
        : 'complete';
  const rowsComplete = !byteLimited && !rowLimited;
  return {
    kind: 'tabular',
    columns: sqliteColumnsOf(answer.columns),
    rows,
    completeness: {
      rowsComplete,
      valuesComplete: !valueCut,
      reason,
      continuation: null,
      rerunRequired: !(rowsComplete && !valueCut)
    }
  };
}

export class SqliteReads {
  private readonly deps: SqliteReadsDeps;

  constructor(deps: SqliteReadsDeps) {
    this.deps = deps;
  }

  /**
   * The edit capture of a tab's read, or null when the read asks for none or answered no
   * rows. It runs on the read's host, over the rows the result kept; it never throws.
   */
  private async captureEdit(
    run: SqliteReadRun,
    lease: SqliteLease,
    answer: SqliteQueryAnswer,
    result: SqlResult
  ): Promise<SqliteEditOutcome | null> {
    const payload = tabularOf(result);
    if (!run.edit || !this.deps.edits || result.status !== 'success' || !payload) return null;
    return captureSqliteEdit({
      request: (body) => lease.host.request(body),
      select: run.edit.select,
      answerColumns: answer.columns,
      resultColumns: payload.columns,
      rows: answer.rows.slice(0, payload.rows.length),
      deadlineAt: run.deadlineAt ?? Date.now() + SQLITE_EDIT_CAPTURE_BUDGET_MS
    });
  }

  /**
   * The table facts of an Explain's plan, or undefined for another read. A failed fact
   * read leaves the facts out and keeps the plan; a Stop still stops the run.
   */
  private async tableStatsOf(run: SqliteReadRun, lease: SqliteLease, answer: SqliteQueryAnswer) {
    if (run.command !== 'EXPLAIN' || !isSqlitePlanAnswer(answer)) return undefined;
    try {
      return await readSqliteTableStats((body) => lease.host.request(body), answer);
    } catch (error) {
      if (run.signal.aborted || lease.signal.aborted) throw error;
      return undefined;
    }
  }

  async run(run: SqliteReadRun): Promise<SqlResult> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let lease: SqliteLease;
    try {
      lease = await this.deps.lease(run.target, run.signal);
    } catch (error) {
      // A stop while the run waits for a slot: nothing went out.
      if (run.signal.aborted) {
        return stoppedResult(run, run.signal.reason, false, {
          execution: 0,
          connection: elapsed()
        });
      }
      return {
        ...baseResult(run, { execution: 0, connection: elapsed() }),
        status: 'error',
        error: sqliteProviderError(sqliteOpenError(error))
      };
    }
    const connection = elapsed();
    const executionStart = performance.now();
    const times = () => ({ execution: Math.round(performance.now() - executionStart), connection });
    // Stop and the deadline kill the host: its statement ends at once.
    const onStop = () => lease.release(true);
    let killed = false;
    let held = false;
    try {
      if (lease.signal.aborted) return stoppedResult(run, lease.signal.reason, false, times());
      run.signal.addEventListener('abort', onStop, { once: true });
      if (run.checkRead) {
        const { statementClass } = await lease.host.request<SqliteClassifyAnswer>({
          op: 'classify',
          sql: run.text
        });
        if (statementClass !== 'read') {
          return {
            ...baseResult(run, times()),
            status: 'error',
            error: {
              code: STATEMENT_NOT_SUPPORTED,
              message: SQLITE_NOT_A_READ_TEXT,
              retryable: false
            }
          };
        }
      }
      // A read the grid may edit holds its transaction until the capture ends, so the rows'
      // hashes are of the rows the read answered.
      held = run.edit !== undefined && this.deps.edits !== undefined;
      const answer = await lease.host.request<SqliteQueryAnswer>({
        op: 'query',
        sql: run.text,
        params: run.params ?? [],
        cap: run.resultLimit,
        ...(run.rowOffset ? { skip: run.rowOffset } : {}),
        budgetBytes: SQL_RESULT_PAYLOAD_BYTES,
        ...(held ? { holdRead: true as const } : {})
      });
      run.signal.throwIfAborted();
      const tableStats = await this.tableStatsOf(run, lease, answer);
      const result = fitResultBudget({
        ...baseResult(run, times()),
        status: 'success',
        command: run.command,
        payload: sqlitePayloadOf(answer),
        ...(tableStats ? { tableStats } : {})
      });
      const edit = await this.captureEdit(run, lease, answer, result);
      run.signal.throwIfAborted();
      if (edit && run.edit && this.deps.edits) {
        const scope = {
          operationId: run.operationId,
          connectionId: run.target.connectionId,
          revision: run.target.revision,
          database: 'main'
        };
        if (edit.ok) this.deps.edits.put(scope, edit.capture);
        else this.deps.edits.refuse(scope, edit.refusal);
        if (!edit.ok && edit.kill) killed = true;
      }
      return result;
    } catch (error) {
      if (run.signal.aborted) {
        killed = true;
        return stoppedResult(run, run.signal.reason, true, times());
      }
      // An edit, a delete or the shutdown closed the profile's hosts during the read.
      if (lease.signal.aborted) {
        killed = true;
        return stoppedResult(run, new QueryCancelledError('profile-change'), true, times());
      }
      return { ...baseResult(run, times()), status: 'error', error: sqliteProviderError(error) };
    } finally {
      run.signal.removeEventListener('abort', onStop);
      // A held read ends its transaction; a host that cannot end it is not used again.
      if (held && !killed) {
        await lease.host.request({ op: 'endRead' }).catch(() => {
          killed = true;
        });
      }
      // A host that ran a PRAGMA, or an Explain of one, ends, so no setting of its connection
      // reaches the next read. A host whose read failed with SQLite's error
      // stays in the pool: the host finalizes the statement in any case.
      lease.release(killed || PRAGMA_TEXT.test(run.text));
    }
  }
}
