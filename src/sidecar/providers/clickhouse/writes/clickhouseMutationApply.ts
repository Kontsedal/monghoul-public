/**
 * The apply of a ClickHouse grid batch. It runs the stages `buildClickhouseEditBatch` built, on one lease and under one deadline, with
 * the receipt steps of a ClickHouse write (`ClickhouseWrites`):
 *
 *   lease -> the server user's own `readonly` -> receipt `executing` -> the table's fingerprint
 *   again, the check read, the values read and the baseline read -> the final recheck -> receipt
 *   `commit-pending` -> DELETE, ALTER UPDATE and INSERT in order, each sent once
 *   (`ClickhouseWrites.sendOnLease`) -> the read after -> receipt `committed` or `unknown`.
 *
 * A changed table is `SCHEMA_CHANGED`, and a row the check finds gone, doubled or changed, or a
 * row count other than the staged one, is `ROW_CONFLICT`: the receipt is `rolled-back` and no
 * write went out. ClickHouse has no transaction and no row lock, so a row with the same key that
 * another session adds after the check is changed too; every result that sent a DELETE or an
 * UPDATE names that race (`ROW_RACE_TEXT`). A stage that the server refuses before it starts
 * ends the batch: when it is the first one, nothing changed and the batch is `rolled-back`. Any
 * other end is `unknown`, unless the read after the write finds every change applied.
 */
import { performance } from 'node:perf_hooks';
import { ROW_CHANGES_COMMAND } from '@shared/providers/postgresql/postgresqlEdit';
import {
  ROW_CONFLICT,
  SCHEMA_CHANGED,
  WRITE_DISABLED,
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlChangeOutcome,
  type SqlNotice,
  type SqlResult
} from '@shared/providers/sql/sqlResult';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import type { SqlWriteRunBase, SqlWriteRunner } from '../../sql/writes/sqlRecordedWrite';
import type { ClickhouseLease, ClickhouseTarget } from '../client/clickhouseContexts';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  querySizeSettings,
  sendRequest
} from '../client/clickhouseHttp';
import { clickhouseProviderError, editQueryOn } from '../run/clickhouseReads';
import { categoryOf } from '../run/clickhouseResult';
import { readEditTable } from './clickhouseEditCapture';
import { type ClickhouseEditChange, isWriteStage } from './clickhouseEditStatements';
import {
  categoriesOf,
  changeStatuses,
  checkRows,
  insertBaselines,
  type StageState,
  type StatusFacts
} from './clickhouseMutationStatus';
import {
  CLICKHOUSE_SCHEMA_CHANGED_TEXT,
  type PreparedClickhouseBatch
} from './clickhouseMutations';
import {
  type ClickhouseSendAnswer,
  type ClickhouseWrites,
  SERVER_USER_READONLY_TEXT
} from './clickhouseWrites';

/** The race the check cannot close. */
export const ROW_RACE_TEXT =
  'ClickHouse cannot lock rows. A row with the same key that another session added after the check was changed too.';

/** A batch that ended in part: the statuses say what the read after the write found. */
export const PARTIAL_BATCH_TEXT =
  'Some changes may not be applied. ClickHouse has no transactions, so each stage commits on its own. See the status of each change.';

/** A Stop between two stages: the stages before it went out. */
const STOPPED_BETWEEN_TEXT =
  'Stop came between two stages. The stages before it went out, and ClickHouse has no transactions.';

/** A recheck or receipt failure after the receipt said `executing`: nothing went out. */
const NOT_SENT_TEXT = 'The changes were not sent: their record could not be saved.';

/** The read after the write may take this long, also after a Stop or the time limit. */
const CONFIRM_BUDGET_MS = 5_000;

/** One batch apply, as the executor builds it. */
export interface ClickhouseMutationRun extends SqlWriteRunBase {
  operationId: string;
  requestDigest: string;
  target: ClickhouseTarget;
  batch: PreparedClickhouseBatch;
  deadlineAt: number;
  signal: AbortSignal;
  /** The final recheck before the first send: why nothing may go out now, or null. */
  beforeSend?: () => string | null;
  /** Called once, as the first write goes out. */
  onSent?: () => void;
  /** The check found a key that more rows share: the read's snapshot cannot find its rows. */
  onAmbiguous?: () => void;
}

export interface ClickhouseMutationWritesDeps {
  writes: Pick<ClickhouseWrites, 'sendOnLease'>;
  lease(target: ClickhouseTarget, signal?: AbortSignal): Promise<ClickhouseLease>;
  send?(endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput): Promise<ClickhouseAnswer>;
}

type Times = { execution: number; connection: number };

const COMMAND_OF: Record<'delete' | 'update' | 'insert', string> = {
  delete: 'DELETE',
  update: 'ALTER TABLE UPDATE',
  insert: 'INSERT'
};

/** The runner `recordedWrite` takes for a ClickHouse grid batch. It never throws for a server error. */
export class ClickhouseMutationWrites implements SqlWriteRunner<ClickhouseMutationRun> {
  private readonly deps: ClickhouseMutationWritesDeps;

  constructor(deps: ClickhouseMutationWritesDeps) {
    this.deps = deps;
  }

  async run(run: ClickhouseMutationRun): Promise<SqlResult> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let lease: ClickhouseLease;
    try {
      lease = await this.deps.lease(run.target, run.signal);
    } catch (error) {
      const times = { execution: 0, connection: elapsed() };
      this.settle(run, 'not-dispatched');
      if (run.signal.aborted) return this.stopped(run, 'not-dispatched', times);
      const deadlinePassed = Date.now() >= run.deadlineAt;
      return this.failed(
        run,
        'not-dispatched',
        clickhouseProviderError(error, '', deadlinePassed),
        times
      );
    }
    try {
      return await this.onLease(run, lease, elapsed());
    } finally {
      lease.release();
    }
  }

  private base(run: ClickhouseMutationRun, times: Times) {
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
      statementClass: 'dml' as const,
      command: ROW_CHANGES_COMMAND
    };
  }

  /** The receipt's outcome; a receipt write that fails here changes no remote action. */
  private settle(
    run: ClickhouseMutationRun,
    outcome: Parameters<ClickhouseMutationRun['receipt']['settle']>[0],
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

  /** A batch that changed nothing, with its error. */
  private failed(
    run: ClickhouseMutationRun,
    writeOutcome: 'not-dispatched' | 'rolled-back',
    error: ProviderError,
    times: Times
  ): SqlResult {
    return { ...this.base(run, times), status: 'error', writeOutcome, error };
  }

  /** A batch a Stop or the time limit ended before any write went out. */
  private stopped(
    run: ClickhouseMutationRun,
    writeOutcome: 'not-dispatched' | 'rolled-back',
    times: Times
  ): SqlResult {
    if (run.signal.reason instanceof QueryTimeoutError) {
      const message = `The changes passed their time limit of ${run.target.config.queryTimeoutMs} ms before they went out.`;
      return this.failed(
        run,
        writeOutcome,
        { code: 'QUERY_TIMEOUT', message, retryable: false },
        times
      );
    }
    const reason =
      run.signal.reason instanceof QueryCancelledError ? run.signal.reason.stopReason : 'user';
    return {
      ...this.base(run, times),
      status: 'cancelled',
      writeOutcome,
      cancellation: { reason, confirmation: 'not-dispatched' }
    };
  }

  /** Nothing went out after the receipt said `executing`: rolled back, with its error or a stop. */
  private rolledBack(
    run: ClickhouseMutationRun,
    why: { error: ProviderError } | { stopped: true },
    times: Times
  ): SqlResult {
    this.settle(run, 'rolled-back');
    return 'error' in why
      ? this.failed(run, 'rolled-back', why.error, times)
      : this.stopped(run, 'rolled-back', times);
  }

  private async onLease(
    run: ClickhouseMutationRun,
    lease: ClickhouseLease,
    connection: number
  ): Promise<SqlResult> {
    const before: Times = { execution: 0, connection };
    const { batch } = run;
    if (lease.userReadonly !== 0) {
      this.settle(run, 'not-dispatched');
      const error = { code: WRITE_DISABLED, message: SERVER_USER_READONLY_TEXT, retryable: false };
      return this.failed(run, 'not-dispatched', error, before);
    }
    if (run.signal.aborted || lease.signal.aborted) {
      this.settle(run, 'not-dispatched');
      return this.stopped(run, 'not-dispatched', before);
    }
    if (!this.step(() => run.receipt.markExecuting())) {
      this.settle(run, 'not-dispatched');
      const error = { code: WRITE_NOT_RECORDED, message: NOT_SENT_TEXT, retryable: false };
      return this.failed(run, 'not-dispatched', error, before);
    }
    const executionStart = performance.now();
    const times = (): Times => ({
      execution: Math.round(performance.now() - executionStart),
      connection
    });
    const send = this.deps.send ?? sendRequest;

    // The checks send reads only.
    const checks = editQueryOn(send, lease, {
      database: batch.database,
      queryIdOf: (step) => `${run.operationId}:check${step}`,
      signal: run.signal
    });
    const stages = batch.batch.stages;
    const check = stages.find((stage) => stage.kind === 'check');
    const facts: StatusFacts = {};
    try {
      const read = await readEditTable(checks, batch.database, batch.table, run.deadlineAt);
      if (read?.fingerprint !== batch.capture.fingerprint) {
        const error = {
          code: SCHEMA_CHANGED,
          message: CLICKHOUSE_SCHEMA_CHANGED_TEXT,
          retryable: false
        };
        return this.rolledBack(run, { error }, times());
      }
      if (check) {
        const rows = await checks(check.sql, 3, {
          deadlineAt: run.deadlineAt,
          categories: categoriesOf(batch.capture),
          pinned: querySizeSettings(check.sql)
        });
        const conflict = checkRows(batch.batch, batch.capture, rows);
        if (conflict) {
          if (conflict.ambiguous) run.onAmbiguous?.();
          const error: ProviderError = {
            code: ROW_CONFLICT,
            message: conflict.message,
            retryable: false,
            ...(conflict.changeIndex === null ? {} : { changeIndex: conflict.changeIndex })
          };
          return this.rolledBack(run, { error }, times());
        }
      }
      // The server's own text of each new value, through the read after's path, and the rows that
      // hold each new row's values before the INSERT.
      const values = stages.find((stage) => stage.kind === 'values');
      if (values) {
        const [row] = await checks(values.sql, 4, {
          deadlineAt: run.deadlineAt,
          categories: (values.types ?? []).map(categoryOf),
          pinned: querySizeSettings(values.sql)
        });
        facts.values = row ?? null;
      }
      const baseline = stages.find((stage) => stage.kind === 'baseline');
      if (baseline) {
        const rows = await checks(baseline.sql, 5, {
          deadlineAt: run.deadlineAt,
          categories: categoriesOf(batch.capture),
          pinned: querySizeSettings(baseline.sql)
        });
        facts.baselines = insertBaselines(batch.batch, batch.capture, rows, facts.values);
      }
    } catch (error) {
      if (run.signal.aborted) return this.rolledBack(run, { stopped: true }, times());
      const deadlinePassed = Date.now() >= run.deadlineAt;
      return this.rolledBack(
        run,
        { error: clickhouseProviderError(error, check?.sql ?? '', deadlinePassed) },
        times()
      );
    }

    // The point of no return: no `await` from the recheck to the first send.
    if (run.signal.aborted || lease.signal.aborted) {
      return this.rolledBack(run, { stopped: true }, times());
    }
    if (Date.now() >= run.deadlineAt) {
      const message = `The changes passed their time limit of ${run.target.config.queryTimeoutMs} ms before they went out.`;
      return this.rolledBack(
        run,
        { error: { code: 'QUERY_TIMEOUT', message, retryable: false } },
        times()
      );
    }
    const refusal = run.beforeSend?.() ?? null;
    if (refusal !== null) {
      const error = { code: WRITE_NOT_COMMITTED, message: refusal, retryable: false };
      return this.rolledBack(run, { error }, times());
    }
    if (!this.step(() => run.receipt.markCommitPending())) {
      const error = { code: WRITE_NOT_RECORDED, message: NOT_SENT_TEXT, retryable: false };
      return this.rolledBack(run, { error }, times());
    }
    return this.sendStages(run, lease, times, facts);
  }

  /** The write stages in order, then the read after them and the outcome. */
  private async sendStages(
    run: ClickhouseMutationRun,
    lease: ClickhouseLease,
    times: () => Times,
    facts: StatusFacts
  ): Promise<SqlResult> {
    const { batch } = run;
    const states: Record<ClickhouseEditChange['kind'], StageState> = {
      delete: 'not-sent',
      update: 'not-sent',
      insert: 'not-sent'
    };
    const notices: SqlNotice[] = [];
    let sent = false;
    let refused: ProviderError | null = null;
    let ended: { message: string; error?: ProviderError } | null = null;
    const writes = batch.batch.stages.filter(isWriteStage);
    for (const stage of writes) {
      // A Stop or the time limit between two stages: the rest is not sent.
      if (sent && (run.signal.aborted || Date.now() >= run.deadlineAt)) {
        ended = { message: STOPPED_BETWEEN_TEXT };
        break;
      }
      const answer: ClickhouseSendAnswer = await this.deps.writes.sendOnLease(
        {
          operationId: run.operationId,
          queryId: `${run.operationId}:${stage.kind}`,
          target: run.target,
          database: batch.database,
          text: stage.sql,
          command: COMMAND_OF[stage.kind],
          deadlineAt: run.deadlineAt,
          signal: run.signal,
          ...(stage.kind === 'insert'
            ? {}
            : { mutationTable: { database: batch.database, table: batch.table } }),
          ...(sent ? {} : { onSent: () => run.onSent?.() }),
          // Rechecked before each stage and each retry of one, as before the first.
          ...(run.beforeSend ? { beforeSend: run.beforeSend } : {}),
          settings: querySizeSettings(stage.sql)
        },
        lease
      );
      // A Stop or a close the send saw before it went out: this stage and the rest are not sent.
      if (answer.kind === 'stopped') {
        if (sent) ended = { message: STOPPED_BETWEEN_TEXT };
        break;
      }
      if (answer.kind === 'done') {
        states[stage.kind] = 'done';
        sent = true;
        continue;
      }
      if (answer.kind === 'refused') {
        states[stage.kind] = 'refused';
        // The refusal is the whole stage's, so it names no row.
        refused = answer.error;
        ended = { message: refused.message, error: refused };
        break;
      }
      // An INSERT the server answered with an error has ended: a block may be in, no more comes.
      // Any other end leaves a stage the server can still apply.
      states[stage.kind] = stage.kind === 'insert' && answer.error ? 'failed' : 'unknown';
      sent = true;
      ended = { message: answer.message, ...(answer.error ? { error: answer.error } : {}) };
      notices.push(...(answer.notices ?? []));
      break;
    }
    // The first stage refused before it started: nothing changed.
    if (!sent && refused) return this.rolledBack(run, { error: refused }, times());
    if (!sent) return this.rolledBack(run, { stopped: true }, times());

    const rows = await this.confirmRead(run, lease);
    const changes = changeStatuses(batch.batch, batch.capture, states, rows, facts);
    // A DELETE or an UPDATE that went out names the race the check cannot close.
    const wentOut = (state: StageState) => state !== 'not-sent' && state !== 'refused';
    if (wentOut(states.delete) || wentOut(states.update)) {
      notices.push({ severity: 'NOTICE', message: ROW_RACE_TEXT });
    }
    if (changes.every((change) => change.status === 'applied')) {
      return this.committed(run, changes, times(), notices);
    }
    return this.unknown(run, changes, ended, times(), notices);
  }

  /**
   * The read after the write, by key. It has its own budget and signal, so it also
   * runs after a Stop or the time limit; null when it failed or the batch has none.
   */
  private async confirmRead(
    run: ClickhouseMutationRun,
    lease: ClickhouseLease
  ): Promise<(string | null)[][] | null> {
    const confirm = run.batch.batch.stages.find((stage) => stage.kind === 'confirm');
    if (!confirm || lease.lifecycle.aborted) return null;
    const signal = AbortSignal.timeout(CONFIRM_BUDGET_MS);
    const query = editQueryOn(this.deps.send ?? sendRequest, lease, {
      database: run.batch.database,
      queryIdOf: () => `${run.operationId}:confirm`,
      signal
    });
    try {
      return await query(confirm.sql, 0, {
        deadlineAt: Date.now() + CONFIRM_BUDGET_MS,
        categories: categoriesOf(run.batch.capture),
        pinned: querySizeSettings(confirm.sql)
      });
    } catch {
      return null;
    }
  }

  private committed(
    run: ClickhouseMutationRun,
    changes: SqlChangeOutcome[],
    times: Times,
    notices: SqlNotice[]
  ): SqlResult {
    const affectedRows = String(changes.length);
    const recorded = this.settle(run, 'committed', { command: ROW_CHANGES_COMMAND, affectedRows });
    const all = recorded
      ? notices
      : [
          ...notices,
          {
            severity: 'WARNING',
            message:
              'The server applied these changes, but Monghoul could not record their outcome.'
          }
        ];
    return {
      ...this.base(run, times),
      status: 'success',
      payload: { kind: 'command', command: ROW_CHANGES_COMMAND, affectedRows },
      affectedRows,
      writeOutcome: 'committed',
      commitAcknowledgedAt: new Date().toISOString(),
      changes,
      ...(all.length > 0 ? { notices: all } : {})
    };
  }

  private unknown(
    run: ClickhouseMutationRun,
    changes: SqlChangeOutcome[],
    ended: { message: string; error?: ProviderError } | null,
    times: Times,
    notices: SqlNotice[]
  ): SqlResult {
    this.settle(run, 'unknown');
    const server = ended?.error;
    return {
      ...this.base(run, times),
      status: 'unknown',
      writeOutcome: 'unknown',
      error: {
        code: WRITE_OUTCOME_UNKNOWN,
        message: ended ? `${ended.message} ${PARTIAL_BATCH_TEXT}` : PARTIAL_BATCH_TEXT,
        retryable: false,
        ...(server?.serverCode === undefined ? {} : { serverCode: server.serverCode }),
        ...(server?.serverCodeName === undefined ? {} : { serverCodeName: server.serverCodeName }),
        ...(server?.changeIndex === undefined ? {} : { changeIndex: server.changeIndex })
      },
      changes,
      ...(notices.length > 0 ? { notices } : {})
    };
  }
}
