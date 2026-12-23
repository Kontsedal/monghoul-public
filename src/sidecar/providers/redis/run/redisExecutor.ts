/**
 * The Redis console's executor on the query run coordinator. The coordinator admits the run, marks
 * the tab, holds the deadline and Stop, and writes the log row; `runRedisConsole` does the run.
 *
 * - **Refuse.** Each run plans its text again: a refused command ends as
 *   `STATEMENT_NOT_SUPPORTED` with the table's words, which name no argument. A write runs only
 *   with receipts, on a profile that is not read-only, and with the user's review when it is
 *   destructive or the profile is protected (`sqlWriteRefusal`'s rules). An assistant's write
 *   takes the same rules.
 * - **A write** registers its receipt and runs once (`redisWrites.ts`); a repeated operation ID
 *   answers from the receipt (`recorded`), and a second write on the tab waits (`writeBusy`). The
 *   receipt keeps the caller's own digest and the user's edit when the policy has them.
 * - **The log row.** The target is the saved profile by name, with no native locator; the service
 *   stores the request as `redactRedisText` writes it. A success logs the count of the reply's
 *   items and no response. An error logs its code and its scrubbed message, or the code only when
 *   the profile keeps no result data, because a server's error can quote a value.
 * - **Telemetry** sends the code and the engine, never a value.
 */
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import {
  CAPABILITY_UNAVAILABLE,
  STATEMENT_NOT_SUPPORTED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import { isRedisKeyPlan } from '@shared/providers/redis/redisKeyPlans';
import { REDIS_RESULT_VERSION, type RedisResult } from '@shared/providers/redis/redisResult';
import type { ActivityFinish } from '../../../operations/operationLogsService';
import { docCountBucket, errorCategory, getTelemetry, TelemetryEvents } from '../../../telemetry';
import { StatementNotSupportedError, WRITE_BUSY_TEXT } from '../../providerUnavailable';
import type { ProviderTabResults } from '../../run/providerTabResults';
import type { ExecutorOutcome, QueryExecutor } from '../../run/queryRunTypes';
import { redisExecutionDigest } from '../../run/requestDigest';
import { withheldErrorMessage } from '../../sql/run/sqlResultSchema';
import {
  sqlWriteRefusal,
  UNREVIEWED_WRITE_TEXT,
  WRITES_UNAVAILABLE_TEXT
} from '../../sql/writes/sqlWriteRules';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import { checkRedisPlan } from '../inspector/redisApplyCheck';
import { checkRedisKeyPlan } from '../inspector/redisKeyCheck';
import { redisRunBase } from '../redisTrack';
import { planRedisText } from './redisCommandPlan';
import {
  type RedisConsoleDeps,
  type RedisRunInput,
  type RedisRunPolicy,
  type RedisRunProfile,
  runRedisConsole
} from './redisConsoleRun';
import { recordedRedisResult, runRedisWrite } from './redisWrites';

export interface RedisExecutorDeps extends RedisConsoleDeps {
  /** The Redis tabs' run writes. */
  tabResults: ProviderTabResults<RedisResult>;
  /** The write receipts; with none, a write is refused. */
  writeReceipts?: Pick<ProviderWriteReceiptsModel, 'register' | 'markExecuting' | 'settle' | 'get'>;
  /** The profile's revision now, read with no await before a write's send. */
  currentRevision?: (connectionId: string) => number | null;
}

/** A destructive Redis write that came with no review. */
export const REDIS_UNREVIEWED_WRITE_TEXT =
  'This command can delete or overwrite data. Confirm it first.';

/** Who asked: any assistant is `mcp`. */
const requesterOf = (input: RedisRunInput): 'user' | 'mcp' =>
  input.owner.kind === 'mcp' || input.authorization.kind === 'mcp' ? 'mcp' : 'user';

/** Why a planned write must not run, or null. */
function writeRefusal(
  input: RedisRunInput,
  planned: boolean
): { code: string; message: string } | null {
  const refusal = sqlWriteRefusal(
    {
      statementClass: 'dml',
      accessMode: input.profile.target.config.accessMode,
      reviewed: input.policy.reviewed === true,
      writeProtection: input.profile.writeProtection,
      // The plan's own word too: a caller's policy may leave it out.
      destructive: input.policy.destructive === true || planned
    },
    { canWrite: true }
  );
  if (refusal?.message !== UNREVIEWED_WRITE_TEXT) return refusal;
  return { code: refusal.code, message: REDIS_UNREVIEWED_WRITE_TEXT };
}

export type RedisOutcome = ExecutorOutcome<RedisResult>;

/** The result of a run that sent nothing: an error with its code and words. */
function errorResult(input: RedisRunInput, code: string, message: string): RedisResult {
  return {
    version: REDIS_RESULT_VERSION,
    providerId: 'redis',
    operationId: input.operationId,
    requestDigest: digestOf(input),
    status: 'error',
    executedAt: new Date().toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    database: input.request.database,
    ...(input.policy.requestRevision === undefined
      ? {}
      : { requestRevision: input.policy.requestRevision }),
    command: input.policy.command,
    commandClass: input.policy.commandClass,
    completeness: { complete: true, reason: 'complete' },
    error: { code, message, retryable: false }
  };
}

function digestOf(input: RedisRunInput): string {
  return redisExecutionDigest({
    connectionId: input.profile.id,
    configRevision: input.configRevision,
    request: input.request,
    accessMode: input.profile.target.config.accessMode,
    commandClass: input.policy.commandClass,
    origin: input.policy.logOrigin
  });
}

/** What the caller sent, as the receipt keeps it: an assistant's digest, else the run's own. */
const submittedOf = (input: RedisRunInput): string =>
  input.policy.submittedDigest ?? digestOf(input);

/** The outcome of a result, with its failure text when it did not succeed. */
function outcomeOf(result: RedisResult): RedisOutcome {
  if (result.status === 'success') return { status: 'success', result };
  return { status: result.status, result, message: result.error?.message ?? 'Operation cancelled' };
}

/**
 * How many items the result kept at its top: a container's count, else one, none for null. A cut
 * container counts what it kept, not the server's total.
 */
function returnedOf(result: RedisResult): number {
  const reply = result.reply;
  if (!reply || reply.kind === 'null') return 0;
  if ('items' in reply) return reply.items.length;
  if ('entries' in reply) return reply.entries.length;
  return 1;
}

/** A run the route refused that the executor's plan would take: nothing is sent. */
export const REFUSED_BEFORE_SEND_TEXT = 'The command was refused before the send.';

export function createRedisExecutor(
  deps: RedisExecutorDeps
): QueryExecutor<CommandRequest, RedisRunPolicy, RedisRunProfile, RedisOutcome> {
  return {
    providerId: 'redis',
    describe: (input) => ({ title: `Redis ${input.policy.command}`, progress: 'Running' }),
    digest: digestOf,
    refuse(input) {
      try {
        const plan = planRedisText(input.request.text);
        if (input.policy.refused) {
          return {
            message: REFUSED_BEFORE_SEND_TEXT,
            result: errorResult(input, STATEMENT_NOT_SUPPORTED, REFUSED_BEFORE_SEND_TEXT)
          };
        }
        if (plan.facts.commandClass !== 'write') return undefined;
        // A runtime with no receipts runs no write.
        if (!deps.writeReceipts) {
          return {
            message: WRITES_UNAVAILABLE_TEXT,
            result: errorResult(input, CAPABILITY_UNAVAILABLE, WRITES_UNAVAILABLE_TEXT)
          };
        }
        const refusal = writeRefusal(input, plan.facts.destructive);
        return refusal
          ? { message: refusal.message, result: errorResult(input, refusal.code, refusal.message) }
          : undefined;
      } catch (error) {
        if (!(error instanceof StatementNotSupportedError)) throw error;
        return {
          message: error.message,
          result: errorResult(input, STATEMENT_NOT_SUPPORTED, error.message)
        };
      }
    },
    tabResults: deps.tabResults,
    refusalResult: (input, message) => errorResult(input, CAPABILITY_UNAVAILABLE, message),
    failedResult: (input, message) => errorResult(input, 'QUERY_FAILED', message),
    isWrite: (input) => input.policy.commandClass !== 'read',
    writeBusy: (input) => ({
      message: WRITE_BUSY_TEXT,
      result: errorResult(input, WRITE_IN_PROGRESS, WRITE_BUSY_TEXT)
    }),
    recorded(input) {
      const recorded = recordedRedisResult(
        deps.writeReceipts?.get(input.operationId) ?? null,
        {
          digest: submittedOf(input),
          requesterId: requesterOf(input),
          connectionId: input.profile.id,
          database: input.request.database
        },
        input.policy.requestRevision
      );
      return recorded === undefined || recorded === 'conflict' ? recorded : outcomeOf(recorded);
    },
    async execute(input, ctx) {
      const digest = digestOf(input);
      if (input.policy.commandClass !== 'write') {
        return outcomeOf(await runRedisConsole(input, ctx, digest, deps));
      }
      const plan = input.policy.plan;
      // `refuse` ends a write with no receipts; a write here with none fails closed.
      if (!deps.writeReceipts) {
        return outcomeOf(errorResult(input, CAPABILITY_UNAVAILABLE, WRITES_UNAVAILABLE_TEXT));
      }
      const result = await runRedisWrite(
        input,
        ctx,
        digest,
        { ...deps, writeReceipts: deps.writeReceipts },
        {
          operationId: ctx.operationId,
          connectionId: input.profile.id,
          providerId: 'redis',
          requestDigest: digest,
          submittedDigest: submittedOf(input),
          modifiedByUser: input.policy.modifiedByUser ?? false,
          requesterId: requesterOf(input),
          targetConnectionId: input.profile.id,
          configRevision: input.configRevision,
          targetDatabase: input.request.database,
          sourceTabId: input.tabId ?? null,
          origin: input.policy.logOrigin
        },
        (code, message) => ({
          ...errorResult(input, code, message),
          writeOutcome: 'not-dispatched'
        }),
        // An inspector plan checks the key on the write's connection first.
        plan
          ? (connection) =>
              isRedisKeyPlan(plan)
                ? checkRedisKeyPlan(connection, plan)
                : checkRedisPlan(connection, plan)
          : undefined
      );
      return outcomeOf(result);
    },
    storesDocuments: (input) => input.profile.storeResultDocs !== 'off',
    logStart: (input) => ({
      providerId: 'redis',
      origin: input.policy.logOrigin,
      target: {
        kind: 'saved',
        version: 1,
        profileId: input.profile.id,
        configRevision: input.configRevision,
        label: input.profile.name
      },
      request: input.request,
      // A write names its command, never an argument.
      ...(input.policy.commandClass === 'write' ? { command: input.policy.command } : {})
    }),
    async logFinish(input, outcome, { durationMs, superseded }): Promise<ActivityFinish> {
      const { result } = outcome;
      if (outcome.status === 'success') {
        return {
          state: 'success',
          durationMs,
          // A write's reply is the server's count, not items it returned.
          ...(input.policy.commandClass === 'write'
            ? {}
            : { counts: { returned: String(returnedOf(result)) } }),
          responseCapture: 'suppressed'
        };
      }
      const code = result.error?.code ?? 'QUERY_FAILED';
      const error =
        outcome.status === 'cancelled'
          ? { code: 'QUERY_CANCELLED', message: outcome.message ?? 'Operation cancelled' }
          : {
              code,
              // A server's error can quote a value: a profile that keeps result data off disk
              // logs the code only.
              message:
                input.profile.storeResultDocs === 'off'
                  ? withheldErrorMessage(code)
                  : (result.error?.message ?? 'Query failed')
            };
      return {
        state: outcome.status,
        durationMs,
        error,
        ...(superseded ? { reason: 'superseded' } : {})
      };
    },
    track(input, outcome, durationMs) {
      // The engine, the time, the origin and the command counts; the text stays here.
      const base = redisRunBase(input.request.text, input.origin, durationMs);
      if (outcome.status === 'success') {
        getTelemetry().track(TelemetryEvents.QUERY_EXECUTED, {
          success: true,
          doc_count_bucket: docCountBucket(returnedOf(outcome.result)),
          ...base
        });
      } else if (outcome.status === 'cancelled') {
        getTelemetry().track(TelemetryEvents.QUERY_CANCELLED, base);
      } else {
        // The code only: a server's error can quote a value.
        getTelemetry().track(TelemetryEvents.QUERY_FAILED, {
          error_category: errorCategory(outcome.result.error?.code ?? ''),
          ...base
        });
      }
    }
  };
}
