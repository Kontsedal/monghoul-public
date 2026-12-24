/**
 * The PostgreSQL query executor of the run coordinator.
 *
 * It owns the PostgreSQL half of a run: the refusal before registration, the digest, the read
 * through `PostgresqlReads` with the version gate, the log row with its captured rows
 * and the telemetry. A write is refused with no write executor, on a
 * read-only profile (`WRITE_DISABLED`), and when it needs the user's review (destructive, or on
 * a write-protected profile) and no review came with it: the route's token, or the user's
 * approval of an assistant's review. Else its receipt registers and `PostgresqlWrites`
 * runs it, with the final recheck of the profile's revision before COMMIT. The
 * coordinator owns the lifecycle around it: the registration, the deadline, the newest run of the
 * tab, the tab's mark and result (`tabResults`), the log row's identity and the settlement.
 *
 * The route parses and classifies the statement on the server; this executor checks the class
 * again, because every execution revalidates.
 */

import { SETTING_ONLY_IN_SCRIPT_TEXT } from '@shared/providers/postgresql/postgresqlAnalysis';
import type { PgResultEditRefusal } from '@shared/providers/postgresql/postgresqlEdit';
import type { PostgresqlProfileSettings } from '@shared/providers/postgresql/postgresqlProfile';
import { CAPABILITY_UNAVAILABLE, WRITE_IN_PROGRESS } from '@shared/providers/providerErrors';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { ONLY_READS_PAGE_TEXT, SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { postgresqlTarget } from '../../../operations/activity/postgresqlTarget';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import { logger } from '../../../platform/logger';
import { WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type {
  ExecutorOutcome,
  ProviderRunContext,
  ProviderTabResults,
  QueryExecutor,
  QueryRunInput
} from '../../run/queryRunCoordinator';
import { postgresqlExecutionDigest } from '../../run/requestDigest';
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
import type { PostgresqlTarget } from '../client/postgresqlContexts';
import type { HeldLease } from '../client/postgresqlLeases';
import { runInSession, type SessionRunDeps } from '../sessions/postgresqlSessionRuns';
import { type PostgresqlSessionSetting, versionRefusal } from '../statements/postgresqlClassify';
import type { PostgresStatement } from '../statements/postgresqlParser';
import { editableSelect } from '../writes/postgresqlEditShape';
import type { PostgresqlEditSnapshots } from '../writes/postgresqlEditSnapshots';
import type { PostgresqlWriteRun, PostgresqlWrites } from '../writes/postgresqlWrites';
import { type IndexProbe, indexProbeOf } from './postgresqlIndexProbe';
import type { PostgresqlMaintenance } from './postgresqlMaintenance';
import type { PostgresqlReads } from './postgresqlReads';

/** The verb of a tree action's statement, for its operation's title. */
const TREE_ACTION_VERB =
  /^(TRUNCATE TABLE|DROP MATERIALIZED VIEW|DROP (TABLE|VIEW|SCHEMA)|ALTER (TABLE|VIEW|MATERIALIZED VIEW|SCHEMA))/;

/** What the route decided about the statement, on the server. */
export interface PostgresqlRunPolicy {
  /** The class the server parsed. */
  statementClass: SqlStatementClass;
  /**
   * `show` for SHOW; `session` for a script's SET or RESET, which runs outside a transaction on
   * the script's session; `cursor` for every other read.
   */
  mode: 'cursor' | 'show' | 'session';
  /** The statement's command tag. */
  command: string;
  /** The parsed statement, for the version gate. */
  statement: PostgresStatement;
  /** Who wrote the request, for the log row. */
  logOrigin: 'user' | 'mcp';
  /** The statement needs the user's review: a write to every row, DROP, and the rest. */
  destructive?: boolean;
  /** The route consumed the user's review token for this Run. */
  reviewed?: boolean;
  /** The cap the caller asked for, before the profile's default; null for none. */
  requestedResultLimit?: number | null;
  /** The window's first row the caller asked for; absent for the first. */
  requestedOffset?: number;
  /**
   * The submitted digest an MCP call names: the assistant's own request, which an edit
   * the user approved does not change. Absent: the caller-input fingerprint of this run.
   */
  submittedDigest?: string;
  /** The user edited the assistant's text before approving it. */
  modifiedByUser?: boolean;
  /** The tab's request revision the run read, when a tab runs it. */
  requestRevision?: number;
  /**
   * The part of the tab's text the read sent, for its result: a restored result can then run its
   * own statement again. Absent for an Explain and outside a tab.
   */
  place?: { sourceStartUtf16: number; sourceEndUtf16: number };
  /** An Explain's request: the executor puts it on the result. Absent for a Run. */
  explain?: SqlExplainRequest;
  /** The lease of the script this statement belongs to: the run keeps its session. */
  held?: HeldLease;
  /** What a SET or RESET changes: mode `session` sends this, not the text. */
  setting?: PostgresqlSessionSetting;
  /** The statement runs in its tab's open transaction: it commits nothing. */
  session?: true;
  /** It runs outside a transaction block only: the maintenance runner's. */
  noTransaction?: true;
  /**
   * The tab whose transaction a script's statement joins: the statement has no tab of its
   * own, because only the script writes the tab.
   */
  sessionTab?: string;
}

/** The INVALID-index probe of a command outside a transaction, when it can leave one. */
function probeOf(statement: PostgresStatement): { indexProbe?: IndexProbe } {
  const probe = indexProbeOf(statement);
  return probe ? { indexProbe: probe } : {};
}

/** A command outside a transaction with no runner. */
const MAINTENANCE_UNAVAILABLE_TEXT = 'This build does not run commands outside a transaction.';

/** The saved profile a run reads: its target with the secrets in memory, and its settings. */
export interface PostgresqlRunProfile {
  id: string;
  providerId: 'postgresql';
  name: string;
  target: PostgresqlTarget;
  storeResultDocs: PostgresqlProfileSettings['storeResultDocs'];
  /** The profile's write protection: a write needs the user's review. */
  writeProtection: boolean;
}

export type PostgresqlRunInput = QueryRunInput<
  SqlRequest,
  PostgresqlRunPolicy,
  PostgresqlRunProfile
>;

export type PostgresqlExecutorOutcome = ExecutorOutcome<SqlResult>;

export interface PostgresqlExecutorDeps {
  reads: Pick<PostgresqlReads, 'run'> & Partial<Pick<PostgresqlReads, 'session'>>;
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel?: Pick<OperationLogsModel, 'prepareQueryResponse'>;
  /** The write executor and the receipts; absent: every write is refused. */
  writes?: Pick<PostgresqlWrites, 'run'>;
  writeReceipts?: Pick<
    ProviderWriteReceiptsModel,
    'register' | 'markExecuting' | 'markCommitPending' | 'settle' | 'get'
  >;
  /** The profile's configuration revision now, with no await, or null. */
  currentRevision?: (connectionId: string) => number | null;
  /**
   * The edit snapshots: a read whose result cannot be edited keeps its reason
   * here; absent, no read captures one.
   */
  edits?: Pick<PostgresqlEditSnapshots, 'refuse'>;
  /** The runner of the commands outside a transaction block. */
  maintenance?: Pick<PostgresqlMaintenance, 'run'>;
  /** After a committed or unknown write: invalidate what the write may have changed. */
  afterWrite?: (input: PostgresqlRunInput, result: SqlResult) => void;
  /** The tabs' open transactions; absent: a statement of a session is refused. */
  sessions?: Omit<SessionRunDeps, 'versionGate'>;
}

const isWrite = (input: PostgresqlRunInput) => input.policy.statementClass !== 'read';

function digestOf(input: PostgresqlRunInput): string {
  return postgresqlExecutionDigest({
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

/** An error result of a run that never reached the server; a write's says it was not sent. */
function errorEnvelope(input: PostgresqlRunInput, code: string, message: string): SqlResult {
  return sqlErrorEnvelope(POSTGRESQL_PROVIDER_ID, digestOf(input), input, code, message);
}

/** The text of a form newer than the server, or null. */
export function versionGateOf(statement: PostgresStatement) {
  return (serverVersion: number): string | null => {
    const refused = versionRefusal(statement, serverVersion);
    if (!refused) return null;
    const major = Math.floor(refused.minimumVersion / 10000);
    return `${refused.feature} needs PostgreSQL ${major} or later.`;
  };
}

const outcomeOf = (result: SqlResult): PostgresqlExecutorOutcome => sqlOutcomeOf(result);

/** One write: its receipt registers, then `PostgresqlWrites` runs it (`recordedWrite`). */
async function executeWrite(
  deps: PostgresqlExecutorDeps,
  input: PostgresqlRunInput,
  ctx: ProviderRunContext
): Promise<PostgresqlExecutorOutcome> {
  const { request, policy } = input;
  const operationId = ctx.operationId;
  const digest = digestOf(input);
  // A command outside a transaction runs with no BEGIN; the rest are writes.
  const writes = policy.noTransaction && deps.maintenance ? deps.maintenance : deps.writes!;
  const result = await recordedWrite(
    {
      // A script's statement runs on the script's lease.
      writes: { run: (run: PostgresqlWriteRun) => writes.run(run, policy.held) },
      writeReceipts: deps.writeReceipts!
    },
    {
      operationId,
      connectionId: input.profile.id,
      providerId: POSTGRESQL_PROVIDER_ID,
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
      schema: request.schema,
      text: request.text,
      // The values the plan bound, in the order of `$1` to the highest.
      values: request.parameters.map((parameter) => parameter.text),
      statementClass: policy.statementClass === 'ddl' ? 'ddl' : 'dml',
      command: policy.command,
      resultLimit: input.executionOptions.resultLimit,
      deadlineAt: ctx.deadlineAt,
      ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
      signal: ctx.signal,
      versionGate: versionGateOf(policy.statement),
      // The INVALID indexes a failed CONCURRENTLY command leaves.
      ...(policy.noTransaction ? probeOf(policy.statement) : {}),
      beforeCommit: () =>
        profileRecheck(deps.currentRevision, input.profile.id, input.configRevision),
      onCommitSent: () => ctx.committing()
    },
    (code, message) => errorEnvelope(input, code, message)
  );
  if (result.writeOutcome === 'committed' || result.writeOutcome === 'unknown') {
    try {
      // An unknown outcome carries no command: the effect reads the planned one, so an ANALYZE
      // or a VACUUM still leaves the catalog current.
      deps.afterWrite?.(
        input,
        result.command === undefined ? { ...result, command: policy.command } : result
      );
    } catch (error) {
      logger.warn({ operationId, error: (error as Error)?.message }, 'A write invalidation failed');
    }
  }
  if (result.status !== 'success') {
    logger.info(
      { operationId, connectionId: input.profile.id, code: result.error?.code },
      'PostgreSQL write did not commit'
    );
  }
  return outcomeOf(result);
}

/** A script's SET or RESET on its session; a run with no script's lease refuses it. */
async function sessionStep(
  deps: PostgresqlExecutorDeps,
  input: PostgresqlRunInput,
  ctx: ProviderRunContext,
  digest: string
): Promise<SqlResult> {
  const { request, policy } = input;
  if (!policy.held || !policy.setting || !deps.reads.session) {
    return errorEnvelope(input, 'STATEMENT_NOT_SUPPORTED', SETTING_ONLY_IN_SCRIPT_TEXT);
  }
  return deps.reads.session(
    {
      operationId: ctx.operationId,
      requestDigest: digest,
      target: input.profile.target,
      database: request.database,
      schema: request.schema,
      text: request.text,
      mode: 'session',
      command: policy.command,
      resultLimit: input.executionOptions.resultLimit,
      deadlineAt: ctx.deadlineAt,
      ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
      signal: ctx.signal
    },
    policy.held,
    policy.setting
  );
}

/**
 * Why a read's result cannot be edited before any capture, or null: the
 * build, the profile's access mode, and the statement's shape.
 */
function readEditRefusal(input: PostgresqlRunInput): PgResultEditRefusal | null {
  if (input.profile.target.config.accessMode === 'read-only') return 'read-only';
  if (input.policy.mode !== 'cursor' || !editableSelect(input.policy.statement)) return 'shape';
  return null;
}

/** A run of the executor: a statement of a tab's transaction, a write, or a read. */
async function executeRun(
  deps: PostgresqlExecutorDeps,
  input: PostgresqlRunInput,
  ctx: ProviderRunContext
): Promise<PostgresqlExecutorOutcome> {
  // A statement of the tab's open transaction: a read or a write, and nothing commits.
  if (input.policy.session) {
    const tabId = input.tabId ?? input.policy.sessionTab;
    if (!deps.sessions || !tabId) {
      return outcomeOf(errorEnvelope(input, 'SESSION_NONE', 'No transaction is open in this tab.'));
    }
    return outcomeOf(
      await runInSession(
        { ...deps.sessions, versionGate: versionGateOf(input.policy.statement) },
        { ...input, tabId },
        ctx,
        digestOf(input)
      )
    );
  }
  if (isWrite(input)) return executeWrite(deps, input, ctx);
  const { request, policy } = input;
  // Only a tab's read captures: no route reaches the snapshot of a headless read.
  if (policy.mode === 'session') {
    return outcomeOf(await sessionStep(deps, input, ctx, digestOf(input)));
  }
  const edits = input.tabId ? deps.edits : undefined;
  const editRefusal = edits ? readEditRefusal(input) : null;
  const result = await deps.reads.run(
    {
      operationId: ctx.operationId,
      requestDigest: digestOf(input),
      target: input.profile.target,
      database: request.database,
      schema: request.schema,
      text: request.text,
      // The values the plan bound, in the order of `$1` to the highest.
      values: request.parameters.map((parameter) => parameter.text),
      mode: policy.mode,
      command: policy.command,
      resultLimit: input.executionOptions.resultLimit,
      ...(input.executionOptions.rowOffset ? { rowOffset: input.executionOptions.rowOffset } : {}),
      deadlineAt: ctx.deadlineAt,
      ...(policy.requestRevision === undefined ? {} : { requestRevision: policy.requestRevision }),
      ...(policy.place ? { statement: policy.place } : {}),
      signal: ctx.signal,
      versionGate: versionGateOf(policy.statement),
      ...(edits && editRefusal === null ? { edit: true } : {})
    },
    policy.held
  );
  if (edits && editRefusal !== null && result.status === 'success') {
    edits.refuse(
      {
        operationId: ctx.operationId,
        connectionId: input.profile.id,
        revision: input.profile.target.revision,
        database: request.database
      },
      editRefusal
    );
  }
  if (result.status === 'error') {
    logger.info(
      {
        operationId: ctx.operationId,
        connectionId: input.profile.id,
        code: result.error?.code
      },
      'PostgreSQL query failed'
    );
  }
  return outcomeOf(result);
}

export function createPostgresqlExecutor(
  deps: PostgresqlExecutorDeps
): QueryExecutor<SqlRequest, PostgresqlRunPolicy, PostgresqlRunProfile, PostgresqlExecutorOutcome> {
  return {
    providerId: POSTGRESQL_PROVIDER_ID,

    describe: (input) => ({
      // A tree action names its statement's verb: "DROP TABLE on shop".
      title: `${
        (typeof input.activity === 'object' && TREE_ACTION_VERB.exec(input.request.text)?.[0]) ||
        'Query'
      } on ${input.request.database}`,
      progress: 'Executing query…'
    }),

    digest: digestOf,

    refuse(input) {
      // Only a read pages: a write's window has no meaning.
      if (input.executionOptions.rowOffset && isWrite(input)) {
        return {
          message: ONLY_READS_PAGE_TEXT,
          result: errorEnvelope(input, CAPABILITY_UNAVAILABLE, ONLY_READS_PAGE_TEXT)
        };
      }
      // An assistant's read runs: the coordinator's authorizer checks its scope, as for MongoDB.
      if (!isWrite(input)) return undefined;
      // A command outside a transaction needs its runner.
      if (input.policy.noTransaction && !deps.maintenance) {
        return {
          message: MAINTENANCE_UNAVAILABLE_TEXT,
          result: errorEnvelope(input, CAPABILITY_UNAVAILABLE, MAINTENANCE_UNAVAILABLE_TEXT)
        };
      }
      // An assistant's write runs by the same rules as the user's.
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
      // other input under the ID is a conflict.
      const same =
        receipt.submittedDigest === submissionOf(input) &&
        receipt.requesterId === requesterOf(input) &&
        receipt.targetConnectionId === input.profile.id &&
        receipt.targetDatabase === input.request.database;
      if (!same) return 'conflict';
      return outcomeOf(
        // The receipt of this executor's own run: its engine is PostgreSQL.
        receiptResult(
          { ...receipt, providerId: POSTGRESQL_PROVIDER_ID },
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

    refusalResult: (input, message) => errorEnvelope(input, CAPABILITY_UNAVAILABLE, message),

    failedResult: (input, message) => errorEnvelope(input, 'QUERY_FAILED', message),

    storesDocuments: (input) => input.profile.storeResultDocs !== 'off',

    async execute(input, ctx) {
      // The Explain request goes on the result, so the plan view reads what was
      // asked and a rerun asks it again, with no guess from the prefix.
      const outcome = await executeRun(deps, input, ctx);
      const explain = input.policy.explain;
      return explain ? { ...outcome, result: { ...outcome.result, explain } } : outcome;
    },

    logStart(input) {
      return {
        providerId: POSTGRESQL_PROVIDER_ID,
        origin: input.policy.logOrigin,
        target: postgresqlTarget(
          { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
          input.request.database,
          input.request.schema
        ),
        request: input.request,
        // A write's row names its command tag, as an administration write names its command. A
        // read's row has none: its request says what it read.
        ...(input.policy.statementClass === 'read' ? {} : { command: input.policy.command })
      };
    },

    logFinish: (input, outcome, meta) =>
      sqlLogFinish(deps.operationLogsModel, input, outcome, meta),

    track: (input, outcome, durationMs) =>
      sqlTrack(POSTGRESQL_PROVIDER_ID, input, outcome, durationMs)
  };
}
