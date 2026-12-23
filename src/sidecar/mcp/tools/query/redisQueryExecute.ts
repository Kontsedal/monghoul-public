import { effectiveDecision } from '@shared/mcp/mcpApprovals';
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import {
  CAPABILITY_UNAVAILABLE,
  PROFILE_NOT_FOUND,
  WRITE_DISABLED
} from '@shared/providers/providerErrors';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type {
  CommandProviders,
  CommandRunPlan,
  CommandRunProfile
} from '../../../providers/command/commandProviders';
import { OperationExpiredError } from '../../../providers/providerUnavailable';
import { assistantWriteReasons } from '../../../providers/redis/assistant/redisAssistantWrite';
import { redisScopeRefusal } from '../../../providers/redis/assistant/redisServerWide';
import type { CoordinatedOutcome } from '../../../providers/run/queryRunCoordinator';
import { setMCPActivityContext, toolRunOwner } from '../../activity/mcpActivityContext';
import { codedError, rejectedAnswer } from '../../answers/operationAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import type { MCPRequestExtra } from '../../approval/approvalGate';
import { redisReviewStatement, redisReviewSummary } from '../../toolInfo/toolPresenters';
import { tierOf } from '../../toolInfo/toolTouches';
import { heldReviewAnswer, openQueryReview } from './queryReviews';
import { refusalOf, type SqlQueryContext } from './sqlQueryExecute';
import { within } from './waits';

/**
 * `query_execute` for a Redis request: one command or one `MULTI` ... `EXEC` block,
 * planned by the console's own plan, run through the console's run with an MCP owner and
 * authorization, in a console the user can watch (`origin: 'mcp'`) or with no tab. Every refused
 * command and a credential command are `rejected` before any lease, with the table's words, which
 * name no argument, and so is a write on a read-only profile. Under an allowlist that names some of the connection's databases, a command that
 * reads the whole server is refused (`redisScopeRefusal`).
 *
 * A destructive write and a write on a write-protected profile always open a review; any other
 * request follows AI Access. A write's reasons are read before that: the arguments, then
 * one `TYPE` read of the keys only the server can check, which never refuses. A review
 * opens in a console of origin `mcp`, which the user approves through `approveRedisReview`.
 * The card names the command, never an argument.
 *
 * Redis has no result limit. The coordinator's run digest hashes the exact text, so a retry with
 * another text under the ID is a conflict with no map of submissions. A write's receipt
 * keeps the call's own digest, so its ID answers from the receipt after a restart.
 */

/** The words of a result limit, which Redis does not take. */
export const REDIS_NO_RESULT_LIMIT_TEXT = `Redis takes no result limit. The console cuts a reply at ${RD_CONSOLE_REPLY.items.toLocaleString('en-US')} items.`;

/** An ID of an earlier runtime with no write receipt: its outcome is not known here. */
export const REDIS_OPERATION_EXPIRED_TEXT =
  'The outcome of this operation is no longer available: it ran before the app restarted. If it was a write, check the keys before you run it again. Never resend a write with a new operationId automatically.';

/** A write on a read-only profile, before any review. */
export const REDIS_READ_ONLY_TEXT =
  'This connection is read-only. Ask the user to change its access mode to run a write.';

export interface RedisQueryContext extends Omit<SqlQueryContext, 'deps'> {
  deps: SqlQueryContext['deps'] & {
    /** The command engines of this runtime; absent in a test with no Redis. */
    commandProviders?: CommandProviders | undefined;
  };
}

export interface RedisQueryCall {
  operationId: string;
  connectionId: string;
  request: CommandRequest;
  resultLimit: number | undefined;
  mode: 'tab' | 'headless' | undefined;
  title: string | undefined;
  extra: unknown;
  /** The milliseconds left of the call's one deadline. */
  left(): number;
}

const conflictAnswer = (operationId: string) =>
  rejectedAnswer(
    {
      code: 'REQUEST_CONFLICT',
      message: `Operation ${operationId} was already used for another request. Choose a new operationId for a new query.`
    },
    operationId
  );

export async function executeRedisQuery(
  context: RedisQueryContext,
  call: RedisQueryCall
): Promise<MCPToolResult> {
  const { deps } = context;
  const { operationId, connectionId, request } = call;
  const adapter = deps.commandProviders?.of(request.providerId);
  const run = adapter?.run;
  if (!adapter || !run) {
    return rejectedAnswer(
      { code: CAPABILITY_UNAVAILABLE, message: 'This build runs no Redis command.' },
      operationId
    );
  }
  if (call.resultLimit !== undefined) {
    return rejectedAnswer(
      { code: 'INVALID_REQUEST', message: REDIS_NO_RESULT_LIMIT_TEXT },
      operationId
    );
  }
  // An ID of an earlier runtime: a write keeps its receipt across a restart, so the receipt
  // answers it below. Any other refusal of the ID stands.
  let earlierRuntime = false;
  try {
    deps.queryRunCoordinator.checkClientId(operationId);
  } catch (error) {
    if (!(error instanceof OperationExpiredError)) {
      return rejectedAnswer(codedError(error), operationId);
    }
    earlierRuntime = true;
  }

  // One command or one block, or a refusal with the table's words: before any review, tab or
  // lease. A write plans as one, and the build and the profile say below whether it may run.
  let plan: CommandRunPlan;
  try {
    plan = run.plan(request.text, { database: request.database, caller: 'mcp' });
  } catch (error) {
    return rejectedAnswer(codedError(error), operationId);
  }
  // A read of the whole server under an allowlist of some databases.
  const outside = redisScopeRefusal(deps.mcpSettings.get().scope, connectionId, request.text);
  if (outside !== null) {
    return rejectedAnswer({ code: 'OUT_OF_SCOPE', message: outside }, operationId);
  }

  // The profile with no secret: a review needs no password until the user approves it.
  const view = await deps.profileService.get(connectionId).catch(() => undefined);
  if (view?.providerId !== adapter.providerId || view.availability !== 'available') {
    return rejectedAnswer(
      { code: PROFILE_NOT_FOUND, message: `Connection ${connectionId} not found` },
      operationId
    );
  }
  const write = plan.facts.commandClass === 'write';
  // What a held review is compared with, and what a write's receipt keeps: the target and the
  // exact text.
  const submittedDigest = await writeConfirmationDigest({
    connectionId,
    configRevision: view.configRevision,
    database: request.database,
    code: request.text
  });
  if (earlierRuntime) {
    // The receipt of the same call answers, with no review and no run; another request under the
    // ID, or the user's own write, conflicts; with no receipt the outcome is not known. A read
    // under a write's ID is another request, as SQL's is.
    const receipt = run.receiptOf?.(operationId) ?? null;
    if (receipt === null) {
      return rejectedAnswer(
        { code: 'OPERATION_EXPIRED', message: REDIS_OPERATION_EXPIRED_TEXT },
        operationId
      );
    }
    if (receipt.submittedDigest !== submittedDigest || receipt.requesterId === 'user') {
      return conflictAnswer(operationId);
    }
    return context.operationAnswer(operationId);
  }
  // A read-only profile refuses a write before any review.
  if (write && view.config.accessMode === 'read-only') {
    return rejectedAnswer({ code: WRITE_DISABLED, message: REDIS_READ_ONLY_TEXT }, operationId);
  }
  const writeProtected = write && view.settings.writeProtection;

  // One setup per operation ID at a time, as for MongoDB and SQL.
  const release = await context.exclusiveSetup(operationId);
  try {
    const known = deps.queryRunCoordinator.registry.lookup(operationId).kind;
    const submitted = {
      operationId,
      submittedDigest,
      submission: submittedDigest,
      extra: call.extra,
      left: call.left,
      release
    };
    const held = await heldReviewAnswer(context.review, submitted);
    if (held !== undefined) return held;

    // A write the registry no longer keeps (an expiry) answers from its receipt through the run
    // below, with no second review; another request under its ID conflicts, a read too.
    const receipt = known === 'unknown' ? (run.receiptOf?.(operationId) ?? null) : null;
    if (
      receipt !== null &&
      (receipt.submittedDigest !== submittedDigest || receipt.requesterId === 'user')
    ) {
      return conflictAnswer(operationId);
    }

    // A write's reasons read the keys with the profile's secret, which the run takes too. One
    // that fails is the run's refusal, and the reasons say the keys were not checked. A read's
    // review needs no password until the user approves it. A known ID or a receipt answers with
    // the run it names and starts none, so it reads no key.
    const fresh = known === 'unknown' && receipt === null;
    const profiled = write && fresh ? run.profile(connectionId) : undefined;
    profiled?.catch(() => {});
    const { labels, destructive } = profiled
      ? await assistantWriteReasons(run, plan, profiled, request.database)
      : { labels: [], destructive: false };

    // A destructive write and a write to a protected connection always ask, as SQL's
    // do; any other write and a read follow AI Access.
    const gated =
      destructive ||
      writeProtected ||
      effectiveDecision(
        deps.mcpSettings.get().toolPolicy,
        'query_execute',
        tierOf('query_execute')
      ) === 'ask';
    if (gated && fresh) {
      const command = plan.facts.command;
      return openQueryReview(context.review, submitted, {
        connectionId,
        connectionName: view.name,
        database: request.database,
        databaseLabel: `db${request.database}`,
        // The card's title names the command, never an argument; a block says so.
        statement: redisReviewStatement(command, write),
        configRevision: view.configRevision,
        // The flat form, with the engine, so the card's preview takes Redis's redaction.
        args: {
          operationId,
          connectionId,
          dbName: request.database,
          code: request.text,
          providerId: request.providerId,
          title: call.title
        },
        // The broker gates no read class; a reviewed read takes its lowest gated class.
        risk: destructive ? 'destructive' : 'write',
        // The command's name, never an argument: the exact text is in the console.
        summary: redisReviewSummary({
          command,
          write,
          destructive,
          connectionName: view.name,
          database: request.database
        }),
        // The reasons as SQL's card lists them.
        ...(labels.length > 0 ? { destructiveHints: labels } : {}),
        // The protection notice: the card's button waits for the override.
        ...(writeProtected
          ? {
              writeProtection: {
                connectionName: view.name,
                target: request.database,
                scope: 'database' as const
              }
            }
          : {}),
        // The claim runs the console's stored text, never this call's arguments.
        openTab: async () =>
          (
            await deps.workspaceModel.redisTabs.openConsole({
              connectionId,
              database: Number(request.database),
              text: request.text,
              title: call.title || 'MCP Command (Review)',
              origin: 'mcp'
            })
          ).id
      });
    }

    let profile: CommandRunProfile;
    try {
      profile = await (profiled ?? run.profile(connectionId));
    } catch (error) {
      return rejectedAnswer(refusalOf(error), operationId);
    }
    const mode = call.mode ?? (deps.mcpSettings.get().skipQueryTabs ? 'headless' : 'tab');
    let tabId: string | undefined;
    // A retry of a known ID opens no second console, nor one of a receipt.
    if (mode === 'tab' && fresh) {
      tabId = (
        await deps.workspaceModel.redisTabs.openConsole({
          connectionId,
          database: Number(request.database),
          text: request.text,
          title: call.title || 'MCP Command',
          origin: 'mcp'
        })
      ).id;
      setMCPActivityContext({ tabId });
    }
    const running = run.run({
      operationId,
      ...(tabId === undefined ? {} : { tabId }),
      profile,
      configRevision: profile.target.revision,
      request: { ...request, text: plan.text },
      origin: 'mcp',
      owner: toolRunOwner((call.extra as MCPRequestExtra | undefined)?.sessionId),
      authorization: {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId, database: request.database }
      },
      // A new console is at revision 1: its result is the console's current result. A write here
      // is neither destructive nor protected, so it needs no review; its receipt keeps the call's
      // own digest.
      policy: {
        ...run.policyOf(plan, 'mcp', tabId === undefined ? undefined : 1, false, destructive),
        ...(write ? { submittedDigest } : {})
      },
      // Redis's bounds are the keep mode's constants; the limit is the item cap.
      executionOptions: {
        resultLimit: RD_CONSOLE_REPLY.items,
        timeoutMs: profile.target.config.queryTimeoutMs
      },
      publication: 'query-result'
    });
    let settled: CoordinatedOutcome<RedisResult> | undefined;
    try {
      release();
      settled = await within(running, call.left());
    } catch (error) {
      return rejectedAnswer(codedError(error), operationId);
    }
    // The run goes on after the wait; its failure is its own outcome, never this call's.
    running.catch(() => {});
    if (settled?.state === 'completed' && settled.operationLogId !== undefined) {
      setMCPActivityContext({ operationLogId: settled.operationLogId });
    }
    return context.operationAnswer(operationId, tabId);
  } finally {
    release();
  }
}
