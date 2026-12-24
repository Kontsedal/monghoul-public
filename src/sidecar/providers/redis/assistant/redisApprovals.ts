import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import type { MCPScope } from '@shared/mcp/mcpScope';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { TRPCError } from '@trpc/server';
import { ANSWER_RESULT_BUDGET_BYTES } from '../../../mcp/answers/operationAnswers';
import type { ApprovalBroker } from '../../../mcp/approval/approvalContract';
import { projectRedisResult } from '../../assistant/resultProjection';
import type { CommandRun, CommandRunPlan } from '../../command/commandProviders';
import { RequestConflictError, StatementNotSupportedError } from '../../providerUnavailable';
import type { CoordinatedOutcome, QueryRunCoordinator } from '../../run/queryRunCoordinator';
import { isClaimed, type ReviewTexts, settleFailedReview } from '../../sql/sqlApprovals';
import { assistantRedisResult } from './redisAssistantResult';
import { assistantWriteReasons, redisEditRefusal } from './redisAssistantWrite';
import { redisScopeRefusal } from './redisServerWide';

/**
 * The atomic approval of an assistant's Redis command.
 * `providerApprovals.approveAndExecute` sends a review of a Redis console
 * here, as it sends a SQL draft's to `approveSqlReview`.
 *
 * Before the claim it checks, and a failure leaves the review pending: the console's target is
 * the one the assistant named; its request revision is the one the user saw; the profile's
 * revision is the one the review captured; the scope allows it; the digest of the stored text is
 * the one the user approved; the edited text plans again, and a refused command is
 * refused with the table's words; a write in it is one this card, this profile and this build
 * allow, as SQL's claim checks; and a write on a protected profile has the card's
 * override ticked. Then it claims the review and registers the run under the review's
 * operation ID with nothing awaited between the two. The run is the user's and is logged as MCP;
 * its own outcome settles the review with the result an assistant reads. The receipt of
 * a write keeps the assistant's digest and the user's edit.
 */

export interface RedisApprovalDeps {
  queryRunCoordinator: Pick<QueryRunCoordinator, 'authorize'>;
  approvalBroker: Pick<ApprovalBroker, 'claimQuery' | 'settleClaimedQuery'>;
  /** Redis's run; absent: this build runs no Redis command. */
  run?: CommandRun;
  /** AI Access's scope now, for a read of the whole server in the edited text. */
  scope?: () => MCPScope | null | undefined;
}

/** The console under review is a keys view or cannot be read. */
export const CONSOLE_UNREADABLE_TEXT =
  'The console under review could not be read. Open its tab and try again.';

/** An edit made the text a refused command. */
export const editRefusedText = (reason: string) =>
  `The edited command is refused: ${reason} Undo the edit to approve the request.`;

/** A write on a protected profile whose card's override was not ticked. */
export const REDIS_OVERRIDE_NOT_TICKED_TEXT =
  'This connection is write-protected. Tick the override on the card to approve a write.';

export interface RedisApprovalInput {
  approval: MCPApprovalSummary;
  tab: RedisTab;
  operationId: string;
  expectedDigest: string;
  expectedRequestRevision: number | undefined;
  /** The user ticked the card's override of the profile's write protection. */
  overrideWriteProtection: boolean;
}

export async function approveRedisReview(
  deps: RedisApprovalDeps,
  input: RedisApprovalInput,
  texts: ReviewTexts
): Promise<{ state: 'accepted'; operationId: string }> {
  const { approval, tab, operationId } = input;
  const { run } = deps;
  if (!run) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: texts.noReview });
  const saved = tab.view === 'console' && !tab.unavailable ? tab.console : undefined;
  if (!saved) throw new TRPCError({ code: 'NOT_FOUND', message: CONSOLE_UNREADABLE_TEXT });
  // The review named a connection and an index; the console's toolbar can move it while it waits.
  if (tab.connectionId !== approval.connectionId || tab.database !== approval.dbName) {
    throw new TRPCError({ code: 'CONFLICT', message: texts.targetChanged });
  }
  // The revision the user saw: a save after it (another window) is something nobody approved.
  if (input.expectedRequestRevision !== saved.requestRevision) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: texts.changed,
      cause: new RequestConflictError(operationId)
    });
  }
  // A profile that needs its password typed throws PASSWORD_REQUIRED here: the user types it
  // and approves again.
  const profile = await run.profile(tab.connectionId);
  const capturedRevision = approval.configRevision ?? 1;
  if (profile.target.revision !== capturedRevision) {
    throw new TRPCError({ code: 'CONFLICT', message: texts.stale });
  }
  const digest = await writeConfirmationDigest({
    connectionId: tab.connectionId,
    configRevision: capturedRevision,
    database: tab.database,
    code: saved.text
  });
  // Before the claim: a review AI Access no longer allows stays pending.
  const authorization = {
    kind: 'mcp' as const,
    toolName: approval.toolName,
    scope: { connectionId: tab.connectionId, database: tab.database }
  };
  const denied = deps.queryRunCoordinator.authorize(authorization);
  if (denied !== undefined) throw new TRPCError({ code: 'FORBIDDEN', message: denied });
  if (digest !== input.expectedDigest) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: texts.changed,
      cause: new RequestConflictError(operationId)
    });
  }
  // The edited text plans again, so an edit runs by the write rules.
  let plan: CommandRunPlan;
  try {
    plan = run.plan(saved.text, { database: tab.database, caller: 'mcp' });
  } catch (error) {
    if (error instanceof StatementNotSupportedError) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: editRefusedText(error.message),
        cause: error
      });
    }
    throw error;
  }
  // The edited text under the allowlist as it is now: the review stays. Before
  // the read of the keys, so a text outside the scope sends nothing.
  const outside = redisScopeRefusal(deps.scope?.(), tab.connectionId, saved.text);
  if (outside !== null) throw new TRPCError({ code: 'FORBIDDEN', message: outside });
  // A write needs what the user's own Run would ask, read again now: each of its reasons on the
  // card, and the notice on a protected profile. A failed read of the keys says they
  // were not checked, so it never refuses for that alone.
  const { labels, destructive } = await assistantWriteReasons(run, plan, profile, tab.database);
  // An unedited text refused here met a change on the server or the profile, not an edit, and
  // the words say so.
  const modifiedByUser = approval.reviewDigest !== undefined && approval.reviewDigest !== digest;
  const refusal = redisEditRefusal(plan, labels, approval, profile, modifiedByUser);
  if (refusal !== undefined) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal });
  const write = plan.facts.commandClass === 'write';
  // The override is checked before the claim: a claim the executor then refused would spend the
  // review with nothing written.
  if (write && profile.writeProtection && !input.overrideWriteProtection) {
    throw new TRPCError({ code: 'FORBIDDEN', message: REDIS_OVERRIDE_NOT_TICKED_TEXT });
  }

  // ── From here to the registration nothing is awaited: one critical section. ──
  const claim = deps.approvalBroker.claimQuery(approval.id, {
    modifiedByUser,
    // The digest of the user's edit can hold a value the user typed, and `operation_get` shows it
    // to the assistant: a short value can be found by trial, as in SQL's claim.
    ...(modifiedByUser ? {} : { executedDigest: digest })
  });
  if (!claim.claimed) {
    if (claim.approval && isClaimed(claim.approval.status)) {
      return { state: 'accepted', operationId };
    }
    throw new TRPCError({ code: 'CONFLICT', message: texts.noReview });
  }
  const running = run.run({
    operationId,
    tabId: tab.id,
    profile,
    configRevision: profile.target.revision,
    request: {
      version: 1,
      providerId: 'redis',
      kind: 'command',
      database: tab.database,
      text: plan.text
    },
    origin: 'mcp',
    // The user approved it, so it runs as theirs; an assistant wrote it.
    owner: { kind: 'user' },
    authorization,
    policy: {
      // The approval is the user's review of the write: every check above passed.
      // A read's policy has no review.
      ...run.policyOf(plan, 'mcp', saved.requestRevision, write, destructive),
      // The receipt keeps the assistant's own submission and the edit.
      ...(approval.submittedDigest === undefined
        ? {}
        : { submittedDigest: approval.submittedDigest }),
      modifiedByUser
    },
    executionOptions: {
      resultLimit: RD_CONSOLE_REPLY.items,
      timeoutMs: profile.target.config.queryTimeoutMs
    },
    publication: 'query-result',
    // Only the claim takes the review's reserved ID.
    reviewClaim: true
  });
  void running.then(
    (outcome) => settleRedisReview(deps.approvalBroker, approval.id, tab.id, outcome),
    (error: unknown) => settleFailedReview(deps.approvalBroker, approval.id, error)
  );
  return { state: 'accepted', operationId };
}

/** The review's own run settles it: the bounded envelope an assistant reads, and the audit row. */
async function settleRedisReview(
  approvalBroker: RedisApprovalDeps['approvalBroker'],
  approvalId: string,
  tabId: string,
  outcome: CoordinatedOutcome<RedisResult>
): Promise<void> {
  const result = outcome.result === undefined ? undefined : assistantRedisResult(outcome.result);
  const envelope = projectRedisResult(
    {
      apiVersion: RESULT_API_VERSION,
      operationId: outcome.operationId,
      providerId: 'redis',
      payloadAvailability: 'live'
    },
    result,
    ANSWER_RESULT_BUDGET_BYTES
  );
  await approvalBroker.settleClaimedQuery(approvalId, {
    outcome:
      outcome.state === 'rejected'
        ? 'error'
        : outcome.status === 'success'
          ? 'success'
          : outcome.status,
    answer: { content: [{ type: 'text', text: JSON.stringify({ tabId, ...envelope }) }] },
    ...(result?.error === undefined ? {} : { error: result.error.message }),
    ...(outcome.state === 'completed' && outcome.operationLogId !== undefined
      ? { operationLogId: outcome.operationLogId }
      : {}),
    ...(result === undefined ? {} : { durationMs: result.executionTimeMs })
  });
}
