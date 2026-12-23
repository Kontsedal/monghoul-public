/**
 * The executor of a SQL script's run, request kind `script`: the coordinator
 * picks it by the kind, and `runSqlScript` runs the statements. A script that writes holds its tab
 * as a write does, so another Run of the tab is refused while it runs. The checks of a write come
 * first for the whole script, so a read-only profile, an engine that cannot write or a missing
 * review refuse the script before any statement runs. Each statement is a run of its own and logs
 * and tracks itself; the script's log row holds its text and its summary, and it sends no
 * telemetry of its own.
 */
import { createHash } from 'node:crypto';
import type { SafeActivityTarget } from '@shared/activity';
import { CAPABILITY_UNAVAILABLE, WRITE_IN_PROGRESS } from '@shared/providers/providerErrors';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { SqlScriptRequest } from '@shared/providers/sql/sqlScript';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import { WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type { ExecutorOutcome, ProviderTabResults, QueryExecutor } from '../../run/queryRunTypes';
import { sqlWriteRefusal } from '../writes/sqlWriteRules';
import { sqlErrorEnvelope, sqlLogFinish, sqlOutcomeOf } from './sqlExecutorParts';
import {
  runSqlScript,
  type SqlScriptInput,
  type SqlScriptPolicy,
  type SqlScriptProfile,
  type SqlScriptRunnerDeps
} from './sqlScriptRunner';

export interface SqlScriptExecutorDeps extends SqlScriptRunnerDeps {
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel?: Pick<OperationLogsModel, 'prepareQueryResponse'>;
  /** Whether the engine's executor can run a write (its writes and receipts are there). */
  canWrite: boolean;
  /** The script's target in its log row, in the engine's shape. */
  logTarget(input: SqlScriptInput): SafeActivityTarget;
  /**
   * A script in one transaction keeps one receipt under its own ID: the coordinator
   * answers an ID it no longer keeps from it, as for a write. Absent: no script has a receipt.
   */
  recorded?: QueryExecutor<
    SqlScriptRequest,
    SqlScriptPolicy,
    SqlScriptProfile,
    ExecutorOutcome<SqlResult>
  >['recorded'];
}

/** The digest of a script's run: what it runs, where, and how. */
function digestOf(input: SqlScriptInput): string {
  const { request, policy } = input;
  return createHash('sha256')
    .update(
      JSON.stringify([
        'script',
        input.profile.id,
        input.configRevision,
        request.database,
        request.schema,
        request.text,
        request.parameters.map((parameter) => [parameter.name ?? null, parameter.text]),
        policy.onError,
        // A script in the tab's transaction runs the same text another way.
        policy.inSession === true,
        input.executionOptions.resultLimit,
        input.profile.target.config.accessMode,
        input.origin
      ])
    )
    .digest('hex');
}

/**
 * The script's own error result, as a read's: whatever its statements are, a refusal or a failed
 * publication of the script does not say how a write ended. Each statement's result does.
 */
function errorEnvelope(input: SqlScriptInput, code: string, message: string): SqlResult {
  return sqlErrorEnvelope(
    input.request.providerId,
    digestOf(input),
    { ...input, policy: { ...input.policy, statementClass: 'read' } },
    code,
    message
  );
}

export function createSqlScriptExecutor(
  deps: SqlScriptExecutorDeps
): QueryExecutor<SqlScriptRequest, SqlScriptPolicy, SqlScriptProfile, ExecutorOutcome<SqlResult>> {
  const isWrite = (input: SqlScriptInput) => input.policy.statementClass !== 'read';
  return {
    providerId: deps.providerId,
    // A restart answers a script that writes as an unknown outcome.
    executionMark: (input) => ({ script: isWrite(input) ? 'write' : 'read' }),
    requestKind: 'script',

    describe: (input) => ({
      title: `Script on ${input.request.database}`,
      progress: `Running ${input.policy.steps.length} statements…`
    }),

    digest: digestOf,

    refuse(input) {
      if (!isWrite(input)) return undefined;
      const refusal = sqlWriteRefusal(
        {
          statementClass: input.policy.statementClass,
          accessMode: input.profile.target.config.accessMode,
          reviewed: input.policy.reviewed,
          writeProtection: input.profile.writeProtection,
          destructive: input.policy.destructive
        },
        {
          canWrite: deps.canWrite
        }
      );
      if (refusal === null) return undefined;
      return {
        message: refusal.message,
        result: errorEnvelope(input, refusal.code, refusal.message)
      };
    },

    isWrite,

    ...(deps.recorded ? { recorded: deps.recorded } : {}),

    writeBusy: (input) => ({
      message: WRITE_BUSY_TEXT,
      result: errorEnvelope(input, WRITE_IN_PROGRESS, WRITE_BUSY_TEXT)
    }),

    tabResults: deps.tabResults,

    refusalResult: (input, message) => errorEnvelope(input, CAPABILITY_UNAVAILABLE, message),

    failedResult: (input, message) => errorEnvelope(input, 'QUERY_FAILED', message),

    storesDocuments: (input) => input.profile.storeResultDocs !== 'off',

    async execute(input, ctx) {
      return sqlOutcomeOf(await runSqlScript(deps, input, ctx, digestOf(input)));
    },

    logStart: (input) => ({
      providerId: input.request.providerId,
      origin: input.policy.logOrigin,
      target: deps.logTarget(input),
      // The row keeps the script's text as a SQL request; each statement has a row of its own.
      request: { ...input.request, kind: 'sql' }
    }),

    logFinish: (input, outcome, meta) =>
      sqlLogFinish(deps.operationLogsModel, input, outcome, meta),

    // Each statement sends its own event, so the script sends none.
    track: () => {}
  };
}
