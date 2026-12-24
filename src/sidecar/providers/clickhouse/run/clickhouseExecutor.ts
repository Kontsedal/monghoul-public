/**
 * ClickHouse's query executor. The coordinator owns the lifecycle around it, as for PostgreSQL:
 * the registration, the deadline, the newest run of the tab, the tab's result and the log row. A
 * read runs through `ClickhouseReads`. A write runs by PostgreSQL's rules (`sqlWriteRules.ts`):
 * refused with no write executor, on a read-only profile, and when it needs the
 * user's review and none came with it; else its receipt registers and `ClickhouseWrites` sends it,
 * with the final recheck of the profile's revision before the send.
 *
 * The route classifies the statement on the server; this executor checks the class again,
 * because every execution revalidates.
 */

import type { ClickhouseProfileSettings } from '@shared/providers/clickhouse/clickhouseProfile';
import { unquoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import { isClickhouseMutationCommand } from '@shared/providers/clickhouse/clickhouseReviewReasons';
import { WRITE_IN_PROGRESS } from '@shared/providers/providerErrors';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import type { SqlResultEditRefusal } from '@shared/providers/sql/sqlEdit';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { ONLY_READS_PAGE_TEXT, SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { clickhouseTarget } from '../../../operations/activity/clickhouseTarget';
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
import { clickhouseExecutionDigest } from '../../run/requestDigest';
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
import type { ClickhouseTarget } from '../client/clickhouseContexts';
import { clickhouseParamsOf } from '../statements/clickhouseParams';
import { lexClickhouse } from '../statements/clickhouseTokens';
import {
  type ClickhouseEditableSelect,
  clickhouseEditableSelect
} from '../writes/clickhouseEditShape';
import type { ClickhouseEditSnapshots } from '../writes/clickhouseEditSnapshots';
import type { ClickhouseWriteRun, ClickhouseWrites } from '../writes/clickhouseWrites';
import type { ClickhouseReads } from './clickhouseReads';

/** What the route decided about the statement, on the server. */
export interface ClickhouseRunPolicy {
  statementClass: SqlStatementClass;
  command: string;
  logOrigin: 'user' | 'mcp';
  destructive?: boolean;
  reviewed?: boolean;
  /** The cap the caller asked for, before the profile's default; null for none. */
  requestedResultLimit?: number | null;
  /** The window's first row the caller asked for; absent for the first. */
  requestedOffset?: number;
  /** The submitted digest an MCP call names. */
  submittedDigest?: string;
  modifiedByUser?: boolean;
  /** The tab's request revision the run read, when a tab runs it. */
  requestRevision?: number;
  /** The part of the text the run sends (`SqlResult.statement`); none for an Explain. */
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  /** An Explain's statement, without the prefix: the read sends `EXPLAIN ESTIMATE` of it. */
  estimate?: string;
  /** An Explain's request: the executor puts it on the result. Absent for a Run. */
  explain?: SqlExplainRequest;
  /** A write that runs in parts; see `ClickhouseWriteRun`. */
  inParts?: boolean;
}

/** The saved profile a run reads: its target with the secrets in memory, and its settings. */
export interface ClickhouseRunProfile {
  id: string;
  providerId: 'clickhouse';
  name: string;
  target: ClickhouseTarget;
  storeResultDocs: ClickhouseProfileSettings['storeResultDocs'];
  writeProtection: boolean;
}

export type ClickhouseRunInput = QueryRunInput<
  SqlRequest,
  ClickhouseRunPolicy,
  ClickhouseRunProfile
>;

export type ClickhouseExecutorOutcome = ExecutorOutcome<SqlResult>;

export interface ClickhouseExecutorDeps {
  reads: Pick<ClickhouseReads, 'run'>;
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel?: Pick<OperationLogsModel, 'prepareQueryResponse'>;
  /** The write executor and the receipts; absent: every write is refused. */
  writes?: Pick<ClickhouseWrites, 'run'>;
  writeReceipts?: Pick<
    ProviderWriteReceiptsModel,
    'register' | 'markExecuting' | 'markCommitPending' | 'settle' | 'get'
  >;
  /** The profile's configuration revision now, with no await, or null. */
  currentRevision?: (connectionId: string) => number | null;
  /** After a committed or unknown write: invalidate what the write may have changed. */
  afterWrite?: (input: ClickhouseRunInput, result: SqlResult) => void;
  /** The grid's edit snapshots: a tab's read that cannot be edited keeps its reason. */
  edits?: Pick<ClickhouseEditSnapshots, 'refuse'>;
}

const isWrite = (input: ClickhouseRunInput) => input.policy.statementClass !== 'read';

function digestOf(input: ClickhouseRunInput): string {
  return clickhouseExecutionDigest({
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

const errorEnvelope = (input: ClickhouseRunInput, code: string, message: string): SqlResult =>
  sqlErrorEnvelope(CLICKHOUSE_PROVIDER_ID, digestOf(input), input, code, message);

const nameOf = (text: string | undefined) =>
  text === undefined ? null : unquoteClickhouseIdentifier(text);

/**
 * The table an `ALTER TABLE [db.]t UPDATE`, `DELETE` or `MATERIALIZE INDEX` changes, for the check of
 * `system.mutations`; undefined for every other write.
 */
export function mutationTableOf(
  command: string,
  text: string,
  database: string
): ClickhouseWriteRun['mutationTable'] {
  if (!isClickhouseMutationCommand(command)) return undefined;
  const lexed = lexClickhouse(text);
  if (!lexed.ok) return undefined;
  const [, , first, dot, second] = lexed.tokens;
  if (dot?.kind === 'symbol' && dot.text === '.') {
    const db = nameOf(first?.text);
    const table = nameOf(second?.text);
    return db !== null && table !== null ? { database: db, table } : undefined;
  }
  const table = nameOf(first?.text);
  return table === null ? undefined : { database, table };
}

/** One write: its receipt registers, then `ClickhouseWrites` sends it (`recordedWrite`). */
async function executeWrite(
  deps: ClickhouseExecutorDeps,
  input: ClickhouseRunInput,
  ctx: ProviderRunContext
): Promise<ClickhouseExecutorOutcome> {
  const { request, policy } = input;
  const operationId = ctx.operationId;
  const digest = digestOf(input);
  const mutationTable = mutationTableOf(policy.command, request.text, request.database);
  const result = await recordedWrite<ClickhouseWriteRun>(
    { writes: deps.writes!, writeReceipts: deps.writeReceipts! },
    {
      operationId,
      connectionId: input.profile.id,
      providerId: CLICKHOUSE_PROVIDER_ID,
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
      database: request.database,
      text: request.text,
      statementClass: policy.statementClass === 'ddl' ? 'ddl' : 'dml',
      command: policy.command,
      resultLimit: input.executionOptions.resultLimit,
      deadlineAt: ctx.deadlineAt,
      ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
      ...(policy.statement === undefined ? {} : { statement: policy.statement }),
      ...(mutationTable === undefined ? {} : { mutationTable }),
      ...(policy.inParts ? { inParts: true } : {}),
      signal: ctx.signal,
      // No `ctx.committing()`: ClickHouse has no COMMIT, and Stop must reach the KILL after the
      // send. A tab close or a profile change after the send waits for the answer.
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
        serverCode: result.error?.serverCode
      },
      'ClickHouse write did not succeed'
    );
  }
  return sqlOutcomeOf(result);
}

/**
 * Why a tab's read cannot be edited before any capture (as PostgreSQL's `readEditRefusal`),
 * or null with the read's one table: the build, the profile's access mode, an Explain, and the
 * statement's shape (`clickhouseEditableSelect`).
 */
function readEditGate(
  input: ClickhouseRunInput
): { refusal: SqlResultEditRefusal } | { select: ClickhouseEditableSelect } {
  if (input.profile.target.config.accessMode === 'read-only') return { refusal: 'read-only' };
  // An Explain sends a plan, not the table's rows.
  if (input.policy.estimate !== undefined || input.policy.explain !== undefined) {
    return { refusal: 'shape' };
  }
  // The capture's own reads would hold the `{name:Type}` with no values.
  if (input.request.parameters.length > 0) return { refusal: 'shape' };
  const select = clickhouseEditableSelect(input.request.text, input.request.database);
  return select ? { select } : { refusal: 'shape' };
}

export function createClickhouseExecutor(
  deps: ClickhouseExecutorDeps
): QueryExecutor<SqlRequest, ClickhouseRunPolicy, ClickhouseRunProfile, ClickhouseExecutorOutcome> {
  return {
    providerId: CLICKHOUSE_PROVIDER_ID,

    describe: (input) => ({
      title: `Query on ${input.request.database}`,
      progress: 'Executing query…'
    }),

    digest: digestOf,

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
      // other input under the ID is a conflict, as for PostgreSQL.
      const same =
        receipt.submittedDigest === submissionOf(input) &&
        receipt.requesterId === requesterOf(input) &&
        receipt.targetConnectionId === input.profile.id &&
        receipt.targetDatabase === input.request.database;
      if (!same) return 'conflict';
      return sqlOutcomeOf(
        receiptResult(
          { ...receipt, providerId: CLICKHOUSE_PROVIDER_ID },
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
      if (isWrite(input)) return executeWrite(deps, input, ctx);
      const { request, policy } = input;
      // Only a tab's read captures: no route reaches the snapshot of a headless read.
      const edits = input.tabId ? deps.edits : undefined;
      const gate = edits ? readEditGate(input) : undefined;
      const result = await deps.reads.run({
        operationId: ctx.operationId,
        requestDigest: digestOf(input),
        target: input.profile.target,
        database: request.database,
        text: request.text,
        // The values the plan bound, in the text form of their types.
        ...(request.parameters.length > 0
          ? { params: clickhouseParamsOf(request.text, request.parameters) }
          : {}),
        command: policy.command,
        resultLimit: input.executionOptions.resultLimit,
        ...(input.executionOptions.rowOffset
          ? { rowOffset: input.executionOptions.rowOffset }
          : {}),
        deadlineAt: ctx.deadlineAt,
        ...(policy.requestRevision === undefined
          ? {}
          : { requestRevision: policy.requestRevision }),
        ...(policy.statement === undefined ? {} : { statement: policy.statement }),
        ...(policy.estimate === undefined ? {} : { estimate: policy.estimate }),
        ...(gate && 'select' in gate ? { edit: { select: gate.select } } : {}),
        signal: ctx.signal
      });
      if (edits && gate && 'refusal' in gate && result.status === 'success') {
        edits.refuse(
          {
            operationId: ctx.operationId,
            connectionId: input.profile.id,
            revision: input.profile.target.revision,
            database: request.database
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
            serverCode: result.error?.serverCode
          },
          'ClickHouse query failed'
        );
      }
      // The result names the Explain request, so the plan view reads its kind.
      const { explain } = policy;
      return sqlOutcomeOf(explain ? { ...result, explain } : result);
    },

    logStart: (input) => ({
      providerId: CLICKHOUSE_PROVIDER_ID,
      origin: input.policy.logOrigin,
      target: clickhouseTarget(
        { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
        input.request.database
      ),
      request: input.request,
      // A write's row names its command, as PostgreSQL's does.
      ...(input.policy.statementClass === 'read' ? {} : { command: input.policy.command })
    }),

    logFinish: (input, outcome, meta) =>
      sqlLogFinish(deps.operationLogsModel, input, outcome, meta),

    track: (input, outcome, durationMs) =>
      sqlTrack(CLICKHOUSE_PROVIDER_ID, input, outcome, durationMs)
  };
}
