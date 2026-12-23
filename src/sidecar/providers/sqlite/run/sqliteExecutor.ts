/**
 * SQLite's query executor. The coordinator owns the lifecycle around it, as for the other SQL engines: the
 * registration, the deadline, the newest run of the tab, the tab's result and the log row. A read
 * runs through `SqliteReads`. A write runs by the shared rules (`sqlWriteRules.ts`): refused
 * where writes are off, on a read-only profile, and when it needs the user's
 * review and none came with it; else its receipt registers and `SqliteWrites` sends it, with the
 * final recheck of the profile's revision before the send.
 */
import { STATEMENT_NOT_SUPPORTED, WRITE_IN_PROGRESS } from '@shared/providers/providerErrors';
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import type { SqlResultEditRefusal } from '@shared/providers/sql/sqlEdit';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { ONLY_READS_PAGE_TEXT, SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { sqliteBindingOf, sqliteParametersOf } from '@shared/providers/sqlite/sqliteParameters';
import type { SqliteProfileSettings } from '@shared/providers/sqlite/sqliteProfile';
import { sqliteActivityTarget } from '../../../operations/activity/sqliteTarget';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import { logger } from '../../../platform/logger';
import { WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type {
  ExecutorOutcome,
  ProviderRunContext,
  ProviderTabResults,
  QueryExecutor,
  QueryRunInput
} from '../../run/queryRunTypes';
import { sqliteExecutionDigest } from '../../run/requestDigest';
import {
  sqlErrorEnvelope,
  sqlLogFinish,
  sqlOutcomeOf,
  sqlTrack
} from '../../sql/run/sqlExecutorParts';
import { recordedWrite } from '../../sql/writes/sqlRecordedWrite';
import {
  profileRecheck,
  requesterOf,
  sqlWriteRefusal,
  submissionOf
} from '../../sql/writes/sqlWriteRules';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import { receiptResult } from '../../writes/writeReceiptResult';
import type { SqliteTarget } from '../host/sqliteContexts';
import { type SqliteEditableSelect, sqliteEditableSelect } from '../writes/sqliteEditShape';
import type { SqliteEditSnapshots } from '../writes/sqliteEditSnapshots';
import type { SqliteWriteRun, SqliteWrites } from '../writes/sqliteWrites';
import type { SqliteReads } from './sqliteReads';

/** What the route decided about the statement, on the server. */
export interface SqliteRunPolicy {
  statementClass: SqlStatementClass;
  command: string;
  logOrigin: 'user' | 'mcp';
  destructive?: boolean;
  reviewed?: boolean;
  /** The cap the caller asked for, before the profile's default; null for none. */
  requestedResultLimit?: number | null;
  /** The window's first row the caller asked for; absent for the first. */
  requestedOffset?: number;
  submittedDigest?: string;
  modifiedByUser?: boolean;
  /** The tab's request revision the run read, when a tab runs it. */
  requestRevision?: number;
  /** The part of the text the run sends (`SqlResult.statement`); none for an Explain. */
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  /** An Explain's request: the executor puts it on the result. Absent for a Run. */
  explain?: SqlExplainRequest;
}

/** The saved profile a run reads: its target and its settings. */
export interface SqliteRunProfile {
  id: string;
  providerId: 'sqlite';
  name: string;
  target: SqliteTarget;
  storeResultDocs: SqliteProfileSettings['storeResultDocs'];
  writeProtection: boolean;
}

export type SqliteRunInput = QueryRunInput<SqlRequest, SqliteRunPolicy, SqliteRunProfile>;

export interface SqliteExecutorDeps {
  reads: Pick<SqliteReads, 'run'>;
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel?: Pick<OperationLogsModel, 'prepareQueryResponse'>;
  /** The write executor and the receipts; absent: every write is refused. */
  writes?: Pick<SqliteWrites, 'run'>;
  writeReceipts?: Pick<
    ProviderWriteReceiptsModel,
    'register' | 'markExecuting' | 'markCommitPending' | 'settle' | 'get'
  >;
  /** The profile's configuration revision now, with no await, or null. */
  currentRevision?: (connectionId: string) => number | null;
  /** After a committed or unknown write: invalidate what the write may have changed. */
  afterWrite?: (input: SqliteRunInput, result: SqlResult) => void;
  /** The grid's edit snapshots: a tab's read that cannot be edited keeps its reason. */
  edits?: Pick<SqliteEditSnapshots, 'refuse'>;
}

/**
 * Why a tab's read cannot be edited before any capture (as ClickHouse's `readEditGate`), or
 * null with the read's one table: the build, the profile's access mode, an Explain, and the
 * statement's shape (`sqliteEditableSelect`).
 */
function readEditGate(
  input: SqliteRunInput
): { refusal: SqlResultEditRefusal } | { select: SqliteEditableSelect } {
  if (input.profile.target.config.accessMode === 'read-only') return { refusal: 'read-only' };
  // An Explain sends a plan, not the table's rows.
  if (input.policy.command === 'EXPLAIN') return { refusal: 'shape' };
  const select = sqliteEditableSelect(input.request.text);
  return select ? { select } : { refusal: 'shape' };
}

const isWrite = (input: SqliteRunInput) => input.policy.statementClass !== 'read';

function digestOf(input: SqliteRunInput): string {
  return sqliteExecutionDigest({
    connectionId: input.profile.id,
    configRevision: input.configRevision,
    request: input.request,
    resultLimit: input.executionOptions.resultLimit,
    ...(input.executionOptions.rowOffset ? { rowOffset: input.executionOptions.rowOffset } : {}),
    byteLimit: SQL_RESULT_PAYLOAD_BYTES,
    accessMode: input.profile.target.config.accessMode,
    statementClass: input.policy.statementClass,
    origin: input.origin
  });
}

const errorEnvelope = (input: SqliteRunInput, code: string, message: string): SqlResult =>
  sqlErrorEnvelope(SQLITE_PROVIDER_ID, digestOf(input), input, code, message);

/** One write: its receipt registers, then `SqliteWrites` sends it (`recordedWrite`). */
async function executeWrite(
  deps: SqliteExecutorDeps,
  input: SqliteRunInput,
  ctx: ProviderRunContext,
  params: SqliteWriteRun['params']
): Promise<ExecutorOutcome<SqlResult>> {
  const { request, policy } = input;
  const operationId = ctx.operationId;
  const digest = digestOf(input);
  const result = await recordedWrite<SqliteWriteRun>(
    { writes: deps.writes!, writeReceipts: deps.writeReceipts! },
    {
      operationId,
      connectionId: input.profile.id,
      providerId: SQLITE_PROVIDER_ID,
      requestDigest: digest,
      submittedDigest: submissionOf(input),
      modifiedByUser: policy.modifiedByUser === true,
      requesterId: requesterOf(input),
      targetConnectionId: input.profile.id,
      configRevision: input.configRevision,
      targetDatabase: request.database,
      sourceTabId: input.tabId ?? null,
      origin: policy.logOrigin
    },
    {
      operationId,
      requestDigest: digest,
      target: input.profile.target,
      text: request.text,
      params,
      statementClass: policy.statementClass === 'ddl' ? 'ddl' : 'dml',
      command: policy.command,
      resultLimit: input.executionOptions.resultLimit,
      deadlineAt: ctx.deadlineAt,
      ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
      ...(policy.statement === undefined ? {} : { statement: policy.statement }),
      signal: ctx.signal,
      beforeSend: () =>
        profileRecheck(deps.currentRevision, input.profile.id, input.configRevision),
      onSent: () => ctx.sent?.()
    },
    (code, message) => errorEnvelope(input, code, message)
  );
  if (result.writeOutcome === 'committed' || result.writeOutcome === 'unknown') {
    try {
      deps.afterWrite?.(input, result);
    } catch (error) {
      logger.warn({ operationId, error: (error as Error)?.message }, 'A write invalidation failed');
    }
  }
  if (result.status !== 'success') {
    logger.info(
      {
        operationId,
        connectionId: input.profile.id,
        code: result.error?.code,
        serverCodeName: result.error?.serverCodeName
      },
      'SQLite write did not succeed'
    );
  }
  return sqlOutcomeOf(result);
}

export function createSqliteExecutor(
  deps: SqliteExecutorDeps
): QueryExecutor<SqlRequest, SqliteRunPolicy, SqliteRunProfile, ExecutorOutcome<SqlResult>> {
  return {
    providerId: SQLITE_PROVIDER_ID,

    describe: (input) => ({
      title: `Query on ${input.profile.name}`,
      progress: 'Executing query…'
    }),

    digest: digestOf,

    // Every execution checks the class again.
    refuse(input) {
      // Only a read pages: a write's window has no meaning.
      if (input.executionOptions.rowOffset && isWrite(input)) {
        return {
          message: ONLY_READS_PAGE_TEXT,
          result: errorEnvelope(input, 'CAPABILITY_UNAVAILABLE', ONLY_READS_PAGE_TEXT)
        };
      }
      if (!isWrite(input)) return undefined;
      const refusal = sqlWriteRefusal(
        {
          statementClass: input.policy.statementClass,
          accessMode: input.profile.target.config.accessMode,
          ...(input.policy.reviewed === undefined ? {} : { reviewed: input.policy.reviewed }),
          writeProtection: input.profile.writeProtection,
          ...(input.policy.destructive === undefined
            ? {}
            : { destructive: input.policy.destructive })
        },
        {
          canWrite: deps.writes !== undefined && deps.writeReceipts !== undefined
        }
      );
      if (refusal === null) return undefined;
      return {
        message: refusal.message,
        result: errorEnvelope(input, refusal.code, refusal.message)
      };
    },

    isWrite,

    writeBusy: (input) => ({
      message: WRITE_BUSY_TEXT,
      result: errorEnvelope(input, WRITE_IN_PROGRESS, WRITE_BUSY_TEXT)
    }),

    recorded(input) {
      const receipt = deps.writeReceipts?.get(input.operationId);
      if (!receipt) return undefined;
      // The same request of the same requester on the same target answers its receipt; any
      // other input under the ID is a conflict, as for the other SQL engines.
      const same =
        receipt.submittedDigest === submissionOf(input) &&
        receipt.requesterId === requesterOf(input) &&
        receipt.targetConnectionId === input.profile.id &&
        receipt.targetDatabase === input.request.database;
      if (!same) return 'conflict';
      return sqlOutcomeOf(
        receiptResult(
          { ...receipt, providerId: SQLITE_PROVIDER_ID },
          {
            resultLimit: input.executionOptions.resultLimit,
            ...(input.policy.requestRevision === undefined
              ? {}
              : { requestRevision: input.policy.requestRevision })
          }
        )
      );
    },

    tabResults: deps.tabResults,

    refusalResult: (input, message) => errorEnvelope(input, 'CAPABILITY_UNAVAILABLE', message),

    failedResult: (input, message) => errorEnvelope(input, 'QUERY_FAILED', message),

    storesDocuments: (input) => input.profile.storeResultDocs !== 'off',

    async execute(input, ctx) {
      const { request, policy } = input;
      // Every execution checks again: the values bind as the plan checked them.
      const binding = sqliteBindingOf(sqliteParametersOf(request.text), request.parameters);
      if (!binding.ok)
        return sqlOutcomeOf(errorEnvelope(input, STATEMENT_NOT_SUPPORTED, binding.message));
      if (isWrite(input)) return executeWrite(deps, input, ctx, binding.params);
      // Only a tab's read captures: no route reaches the snapshot of a headless read.
      const edits = input.tabId ? deps.edits : undefined;
      const gate = edits ? readEditGate(input) : undefined;
      const result = await deps.reads.run({
        operationId: ctx.operationId,
        requestDigest: digestOf(input),
        target: input.profile.target,
        text: request.text,
        params: binding.params,
        command: policy.command,
        resultLimit: input.executionOptions.resultLimit,
        ...(input.executionOptions.rowOffset
          ? { rowOffset: input.executionOptions.rowOffset }
          : {}),
        ...(policy.requestRevision === undefined
          ? {}
          : { requestRevision: policy.requestRevision }),
        ...(policy.statement === undefined ? {} : { statement: policy.statement }),
        // The host checks the class again before the query; an EXPLAIN runs no statement.
        checkRead: policy.command !== 'EXPLAIN',
        ...(gate && 'select' in gate ? { edit: { select: gate.select } } : {}),
        deadlineAt: ctx.deadlineAt,
        signal: ctx.signal
      });
      if (edits && gate && 'refusal' in gate && result.status === 'success') {
        edits.refuse(
          {
            operationId: ctx.operationId,
            connectionId: input.profile.id,
            revision: input.profile.target.revision,
            database: 'main'
          },
          gate.refusal
        );
      }
      if (result.status === 'error') {
        logger.info(
          {
            operationId: ctx.operationId,
            connectionId: input.profile.id,
            code: result.error?.code,
            serverCodeName: result.error?.serverCodeName
          },
          'SQLite query failed'
        );
      }
      // The Explain request goes on the result, as PostgreSQL's executor puts it.
      return sqlOutcomeOf(policy.explain ? { ...result, explain: policy.explain } : result);
    },

    logStart: (input) => ({
      providerId: SQLITE_PROVIDER_ID,
      origin: input.policy.logOrigin,
      target: sqliteActivityTarget({
        id: input.profile.id,
        name: input.profile.name,
        configRevision: input.configRevision
      }),
      request: input.request,
      ...(input.policy.statementClass === 'read' ? {} : { command: input.policy.command })
    }),

    logFinish: (input, outcome, meta) =>
      sqlLogFinish(deps.operationLogsModel, input, outcome, meta),

    track: (input, outcome, durationMs) => sqlTrack(SQLITE_PROVIDER_ID, input, outcome, durationMs)
  };
}
