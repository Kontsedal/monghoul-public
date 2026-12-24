/**
 * A statement inside a tab's open transaction, on the session's pinned lease
 * (`PostgresqlSessions`), one at a time, never committing:
 *
 *   formats, label and search path again (transaction-local), time limit -> version gate ->
 *   `SAVEPOINT monghoul_q<n>` -> the statement -> the encoding check -> RELEASE.
 *
 * A failure or a Stop rolls back to the savepoint and keeps the transaction open. A write's result
 * is `pending` until the session's COMMIT. The transaction has one receipt, registered at its first
 * write and marked `executing` before that write goes out.
 */
import { performance } from 'node:perf_hooks';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { WRITE_CONFLICT, WRITE_NOT_RECORDED } from '@shared/providers/providerErrors';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlResult,
  type TabularPayload
} from '@shared/providers/sql/sqlResult';
import type pg from 'pg';
import { StatementNotSupportedError } from '../../providerUnavailable';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import type { ProviderRunContext } from '../../run/queryRunTypes';
import { ResultMetadataLimitError } from '../../sql/run/sqlResultSchema';
import { isMaintenanceCommand } from '../../sql/writes/sqlWriteEffects';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import type { PostgresqlTarget } from '../client/postgresqlContexts';
import { providerErrorOf } from '../client/postgresqlErrors';
import { heldLease, type PostgresqlLease } from '../client/postgresqlLeases';
import { columnsOf, type ResultField, type TypeInfo } from '../contract/postgresqlResult';
import {
  PG_LOCK_TIMEOUT_MS,
  type PostgresqlTypeNames,
  pageCursorName,
  shiftedPosition
} from '../run/postgresqlReads';
import { beginRunSession, type RunIdentity, runLabelOf } from '../run/postgresqlRunIdentity';
import { RUN_STOPPED, StepTracker, settleStop } from '../run/postgresqlStop';
import { executeWriteStatement, typedPayloadOf } from '../writes/postgresqlWriteQuery';
import { countOf } from '../writes/postgresqlWrites';
import { within } from './postgresqlSessionCommit';
import type { PostgresqlSessions } from './postgresqlSessions';

/** What a statement of a session reads of its run's input (the executor's `PostgresqlRunInput`). */
export interface SessionRunInput {
  tabId?: string;
  profile: { id: string; target: PostgresqlTarget };
  configRevision: number;
  request: SqlRequest;
  policy: {
    statementClass: SqlStatementClass;
    command: string;
    requestRevision?: number;
    /** A read's place in the tab's text, for its result. */
    place?: { sourceStartUtf16: number; sourceEndUtf16: number };
  };
  /** `rowOffset`: a read's window past the first row. */
  executionOptions: { resultLimit: number; rowOffset?: number };
}

export interface SessionRunDeps {
  sessions: Pick<
    PostgresqlSessions,
    'take' | 'nextSavepoint' | 'receiptOf' | 'setReceipt' | 'addCount' | 'markCatalogChanged'
  >;
  writeReceipts?: Pick<ProviderWriteReceiptsModel, 'register' | 'markExecuting'>;
  typeNames: PostgresqlTypeNames;
  /** A new operation ID, for the transaction's receipt. */
  newOperationId(): string;
  /** The version gate of the statement, by the server's version. */
  versionGate(serverVersion: number): string | null;
}

/** The empty reservation of a statement's envelope: the collector's own bound holds the rows. */
const reserved = (fields: readonly ResultField[]) => 2048 + 64 * fields.length;

/** Registers the transaction's receipt before its first write goes out; false when it failed. */
function receiptBeforeWrite(deps: SessionRunDeps, input: SessionRunInput): boolean {
  const tabId = input.tabId!;
  if (deps.sessions.receiptOf(tabId) !== null) return true;
  if (!deps.writeReceipts) return false;
  const operationId = deps.newOperationId();
  try {
    const digest = `session:${tabId}:${operationId}`;
    const { registered } = deps.writeReceipts.register({
      operationId,
      connectionId: input.profile.id,
      providerId: POSTGRESQL_PROVIDER_ID,
      requestDigest: digest,
      submittedDigest: digest,
      modifiedByUser: false,
      requesterId: 'user',
      targetConnectionId: input.profile.id,
      configRevision: input.configRevision,
      targetDatabase: input.request.database,
      sourceTabId: tabId,
      origin: 'user',
      transaction: true
    });
    if (!registered || !deps.writeReceipts.markExecuting(operationId)) return false;
  } catch {
    return false;
  }
  deps.sessions.setReceipt(tabId, operationId);
  return true;
}

/** A statement for another target than the transaction's. */
const SESSION_MOVED_TEXT =
  "This tab's transaction is on another connection or database. Commit or roll it back first.";

/** The code of a read of a session that changed rows through a function it called. */
const READ_WROTE = 'READ_WROTE';

/** Its text: the read rolled back to its savepoint, and the transaction stays. */
export const READ_WROTE_TEXT =
  'This statement is a read, but a function it calls tried to write, so it was refused. Call a function that writes with CALL or DO, which ask first.';

/**
 * A guarded read that the server refuses with 25006 (read-only transaction) tried to write through
 * a function. A MOVE or a FETCH of a later window runs the function again, so both can fail so.
 * The error then carries `READ_WROTE`; any other error passes through.
 */
function readWroteOf(error: unknown, guarded: boolean): unknown {
  if (guarded && (error as { code?: unknown } | null)?.code === '25006') {
    return Object.assign(new Error(READ_WROTE_TEXT), { code: READ_WROTE });
  }
  return error;
}

/** A statement's error: a serialization failure or a deadlock is a WRITE_CONFLICT. */
function statementError(error: unknown, text: string, deadlinePassed: boolean): ProviderError {
  if (error instanceof ResultMetadataLimitError) {
    return { code: error.code, message: error.message, retryable: false };
  }
  if ((error as { code?: unknown } | null)?.code === READ_WROTE) {
    return { code: READ_WROTE, message: READ_WROTE_TEXT, retryable: false };
  }
  const mapped = providerErrorOf(error, text, { deadlinePassed });
  const conflict = mapped.sqlState === '40001' || mapped.sqlState === '40P01';
  return { ...mapped, ...(conflict ? { code: WRITE_CONFLICT } : {}), retryable: false };
}

/**
 * Runs `input`'s statement in its tab's open transaction and answers its result; it never throws
 * for a server or driver error. A tab with no open transaction is refused by the session.
 */
export async function runInSession(
  deps: SessionRunDeps,
  input: SessionRunInput,
  ctx: ProviderRunContext,
  digest: string
): Promise<SqlResult> {
  const { request, policy } = input;
  const tabId = input.tabId!;
  const write = policy.statementClass !== 'read';
  // A read's window past the first row; a write has none.
  const rowOffset = write ? 0 : (input.executionOptions.rowOffset ?? 0);
  const started = performance.now();
  const base = () => ({
    version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
    providerId: 'postgresql' as const,
    operationId: ctx.operationId,
    requestDigest: digest,
    executedAt: new Date().toISOString(),
    executionTimeMs: Math.round(performance.now() - started),
    connectionTimeMs: 0,
    resultLimit: input.executionOptions.resultLimit,
    ...(rowOffset ? { rowOffset } : {}),
    statementClass: (policy.statementClass === 'unsupported' ? 'read' : policy.statementClass) as
      | 'read'
      | 'dml'
      | 'ddl',
    ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
    // A read's place, so a reload keeps its Load more.
    ...(policy.place && !write ? { statement: policy.place } : {}),
    // A statement of the tab's open transaction: an assistant reads none of its rows.
    inTransaction: true as const
  });
  const failed = (error: ProviderError): SqlResult => ({
    ...base(),
    status: 'error',
    error,
    ...(write ? { writeOutcome: 'rolled-back' as const } : {})
  });

  let lease: PostgresqlLease;
  try {
    lease = heldLease(await deps.sessions.take(tabId, ctx.signal));
  } catch (error) {
    return failed({
      code: (error as { code?: string })?.code ?? 'SESSION_NONE',
      message: error instanceof Error ? error.message : String(error),
      retryable: false
    });
  }
  // The transaction is pinned to its connection and database: a statement for another target
  // never runs in it.
  if (
    lease.connectionId !== input.profile.target.connectionId ||
    lease.database !== request.database
  ) {
    lease.release(true);
    return failed({ code: 'SESSION_MOVED', message: SESSION_MOVED_TEXT, retryable: false });
  }
  if (write && !receiptBeforeWrite(deps, input)) {
    lease.release(true);
    return {
      ...base(),
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: {
        code: WRITE_NOT_RECORDED,
        message: 'The write was not sent: its record could not be saved.',
        retryable: false
      }
    };
  }

  const client = lease.client;
  const tracker = new StepTracker();
  const step = <T>(promise: Promise<T>) => tracker.step(promise, ctx.signal);
  let identity: RunIdentity | null = null;
  let savepoint: string | null = null;
  let dispatched = false;
  const rollbackToSavepoint = async () => {
    if (savepoint === null) return true;
    return (
      (await within(client, `ROLLBACK TO SAVEPOINT ${savepoint}`)) &&
      (await within(client, `RELEASE SAVEPOINT ${savepoint}`))
    );
  };
  const limit = Math.max(1, ctx.deadlineAt - Date.now());
  try {
    identity = await step(
      beginRunSession(client, runLabelOf(ctx.operationId), {
        ...(request.schema !== null ? { searchPath: quoteIdentifier(request.schema) } : {})
      })
    );
    await step(
      client.query(
        `SELECT pg_catalog.set_config('statement_timeout', $1, true),
                pg_catalog.set_config('lock_timeout', $2, true)`,
        [String(limit), String(Math.min(PG_LOCK_TIMEOUT_MS, limit))]
      )
    );
    const gated = deps.versionGate(identity.serverVersion);
    if (gated !== null) throw new StatementNotSupportedError('server-version', gated);
    savepoint = deps.sessions.nextSavepoint(tabId);
    await step(client.query(`SAVEPOINT ${savepoint}`));
    // A read can write through a function it calls. Inside its savepoint the transaction is read
    // only, so the server refuses any write, a TRUNCATE included; ROLLBACK TO the savepoint ends
    // the mode. A SET or RESET is a read that must last, so it has none.
    const guarded = !write && policy.command !== 'SET' && policy.command !== 'RESET';
    if (guarded) await step(client.query('SET LOCAL transaction_read_only = on'));
    dispatched = true;
    const values = request.parameters.map((parameter) => parameter.text);
    // A window past the first row: inside the read's savepoint, DECLARE a
    // cursor over the exact text, MOVE past the offset, and FETCH the window. The savepoint's
    // ROLLBACK ends the cursor and the setting and keeps the transaction's earlier statements;
    // a DECLARE error's position is the user's.
    let text = request.text;
    let bound: (string | null)[] | undefined = values.length > 0 ? values : undefined;
    if (rowOffset > 0) {
      // The MOVE count goes into the text: a whole number only.
      if (!Number.isSafeInteger(rowOffset))
        throw new RangeError('A window starts at a whole row number.');
      const name = pageCursorName(ctx.operationId);
      const prefix = `DECLARE ${name} NO SCROLL CURSOR FOR `;
      await step(client.query('SET LOCAL cursor_tuple_fraction = 1'));
      try {
        // The extended protocol: the server refuses a second statement.
        await step(
          client.query({
            text: `${prefix}${request.text}`,
            values,
            queryMode: 'extended'
          } as pg.QueryConfig)
        );
      } catch (error) {
        throw error === RUN_STOPPED ? error : shiftedPosition(error, prefix.length);
      }
      await step(client.query(`MOVE FORWARD ${rowOffset} IN ${name}`)).catch((error: unknown) => {
        throw readWroteOf(error, guarded);
      });
      text = `FETCH FORWARD ${input.executionOptions.resultLimit + 1} FROM ${name}`;
      bound = undefined;
    }
    const output = await step(
      executeWriteStatement(client, text, input.executionOptions.resultLimit, reserved, bound)
    ).catch((error: unknown) => {
      throw readWroteOf(error, guarded);
    });
    // A statement that changed client_encoding gets its text decoded wrong.
    const encoding = await step(
      client.query<{ e: string }>("SELECT pg_catalog.current_setting('client_encoding') AS e")
    );
    if (encoding.rows[0]?.e !== 'UTF8') {
      throw Object.assign(
        new Error('The statement changed client_encoding, so its values cannot be read exactly.'),
        { code: '22021', severity: 'ERROR' }
      );
    }
    const types = await step(
      output.fields.length === 0
        ? Promise.resolve(new Map<number, TypeInfo>())
        : // In a savepoint: a failed read does not abort the tab's transaction.
          deps.typeNames.resolveInTransaction(
            client,
            `${input.profile.target.connectionId}\u0000${input.profile.target.revision}\u0000${request.database}`,
            output.fields.map((field) => field.dataTypeID)
          )
    );
    const payload = typedPayloadOf(output, types);
    // A guarded read ends its read-only mode with its savepoint; it changed nothing to keep.
    if (guarded) await step(client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`));
    await step(client.query(`RELEASE SAVEPOINT ${savepoint}`));
    lease.release(true);
    if (!write) {
      return {
        ...base(),
        status: 'success',
        // A window's own command is FETCH: the result names the statement's.
        command: rowOffset > 0 ? policy.command : (output.command ?? policy.command),
        ...(payload ? { payload } : {})
      };
    }
    const command = output.command ?? policy.command;
    const countUnavailable = output.command === 'SELECT';
    const affectedRows = countUnavailable ? null : countOf(output.rowCount);
    if (policy.statementClass === 'dml') deps.sessions.addCount(tabId, affectedRows);
    // A COMMIT then tells the clients that the catalog changed too (2.2.0).
    if (policy.statementClass === 'ddl' && !isMaintenanceCommand(command)) {
      deps.sessions.markCatalogChanged(tabId);
    }
    const shown: SqlResult['payload'] = payload
      ? ({
          ...payload,
          columns: columnsOf(output.fields, types),
          completeness: { ...payload.completeness, rerunRequired: false }
        } as TabularPayload)
      : { kind: 'command', command, affectedRows };
    return {
      ...base(),
      status: 'success',
      command,
      payload: shown,
      affectedRows,
      ...(countUnavailable ? { countUnavailable: true } : {}),
      writeOutcome: 'pending'
    };
  } catch (error) {
    if (error === RUN_STOPPED) {
      const confirmation = await settleStop({
        lease,
        tracker,
        identity,
        dispatched,
        begun: true,
        cleanup: rollbackToSavepoint
      });
      const reason = ctx.signal.reason;
      if (reason instanceof QueryTimeoutError) {
        return failed({
          code: 'QUERY_TIMEOUT',
          message: `The query passed its time limit of ${reason.timeoutMs} ms. The statement was rolled back; the transaction stays open.`,
          retryable: false
        });
      }
      return {
        ...base(),
        status: 'cancelled',
        cancellation: {
          reason: reason instanceof QueryCancelledError ? reason.stopReason : 'user',
          confirmation
        },
        ...(write ? { writeOutcome: 'rolled-back' as const } : {})
      };
    }
    const clean = await rollbackToSavepoint();
    lease.release(clean);
    return failed(statementError(error, request.text, Date.now() >= ctx.deadlineAt));
  }
}
