/**
 * The Redis key inspector's Apply: `redisTabs.prepareApply` and `redisTabs.applyPlan`
 * for a change plan of the key open in a key browser tab, or a key plan (New key, Set TTL, Persist,
 * Rename, Delete). The sidecar parses the plan strictly, rebuilds the commands itself and never
 * takes a client's text.
 *
 * The console's rule decides the review (`reviewOf`): a write-protected profile asks for every plan,
 * and a destructive reason asks on any profile. Delete adds its own reason (`delete-key`), and
 * RENAME onto a key that exists gets `rename-existing` from the server's keys. The single-use token
 * is bound to the tab, the key (`subject`), the text's digest and the sorted reasons, so a token of
 * one plan never reviews another, and a reason that came or went needs a new review. A read-only
 * profile is refused before anything runs.
 * The run goes through the coordinator with no tab, so the console's result and run mark stay as
 * they are; the answer says how the write ended (`RedisApplyAnswer`).
 */
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { RedisApplyAnswer } from '@shared/providers/redis/redisApply';
import {
  isRedisKeyPlan,
  type RedisPlan,
  redisPlanRefusal,
  redisPlanText
} from '@shared/providers/redis/redisKeyPlans';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import {
  REDIS_REVIEW_LABELS,
  type RedisPlanCheckKind,
  type RedisReviewCode,
  type RedisWriteReview
} from '@shared/providers/redis/redisWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { CommandRunPlan, CommandRunProfile } from '../../providers/command/commandProviders';
import { StatementNotSupportedError, WRITE_BUSY_TEXT } from '../../providers/providerUnavailable';
import { redisPlanSchema } from '../../providers/redis/inspector/redisKeyPlanSchema';
import { redisCommandNames } from '../../providers/redis/run/redisReview';
import { redisExecutionDigest } from '../../providers/run/requestDigest';
import { READ_ONLY_TEXT } from '../../providers/sql/writes/sqlWriteRules';
import type { CommandWriteReviewBinding } from '../../providers/writes/writeReviews';
import { procedure } from '../../trpc';
import { requireWriteReview } from '../providerWriteReview';
import { runErrorToTRPC } from '../runErrors';
import { applyAnswerOf } from './redisApplyAnswer';
import { type RedisTabsRunDeps, reviewOf } from './redisTabsRun';

/** The words of a review asked for a plan that needs none, as the console's. */
export const NO_APPLY_REVIEW_TEXT = 'These changes need no confirmation now. Apply them again.';

const applyInput = { tabId: z.string().min(1), plan: z.unknown() };
const redisPrepareApplyInput = z.strictObject({
  ...applyInput,
  /**
   * The operation of an Apply whose reply was lost: the review answers whether the route refused
   * that call before anything ran.
   */
  refusedOperationId: z.string().min(1).max(200).optional()
});
const redisApplyInput = z.strictObject({
  ...applyInput,
  operationId: z.string().min(1).max(200),
  writeReviewToken: z.string().uuid().optional()
});

/** How many refused Apply calls the route keeps. */
const REFUSALS_KEPT = 256;

/**
 * The Apply calls the route refused for want of a review, before anything registered or ran: an
 * Apply whose reply was lost asks its review with its operation, and the review
 * says whether that call was refused. The window then knows from the call itself, not from the
 * profile as it is now, that nothing was written. The oldest go first; a call not kept, or one
 * still in flight, reads as not refused, so its outcome stays unknown.
 */
export class ApplyRefusals {
  readonly #byOperation = new Map<string, string>();

  add(operationId: string, tabId: string): void {
    this.#byOperation.delete(operationId);
    this.#byOperation.set(operationId, tabId);
    if (this.#byOperation.size <= REFUSALS_KEPT) return;
    const oldest = this.#byOperation.keys().next().value;
    if (oldest !== undefined) this.#byOperation.delete(oldest);
  }

  /** Whether the route refused the call of `operationId` on `tabId` before anything ran. */
  refused(operationId: string, tabId: string): boolean {
    return this.#byOperation.get(operationId) === tabId;
  }
}

/** The key browser tab, its run, profile and plan, before anything registers. */
async function plannedApply(deps: RedisTabsRunDeps, input: { tabId: string; plan: unknown }) {
  const tab = await deps.workspaceModel.getTab(input.tabId);
  if (tab?.type !== 'redis' || !(await deps.workspaceModel.isTabOpen(input.tabId))) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Redis tab ${input.tabId} not found` });
  }
  if (tab.unavailable) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This tab cannot be read.' });
  }
  const run = deps.commandProviders?.of(REDIS_PROVIDER_ID)?.run;
  if (!run) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'This build does not run Redis commands.'
    });
  }
  const parsed = redisPlanSchema.safeParse(input.plan);
  if (!parsed.success) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'The changes are not a valid plan.' });
  }
  const plan = parsed.data;
  const refusal = redisPlanRefusal(plan);
  if (refusal) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal });
  const profile = await run.profile(tab.connectionId);
  const text = redisPlanText(plan);
  const request: CommandRequest = {
    version: 1,
    providerId: REDIS_PROVIDER_ID,
    kind: 'command',
    database: tab.database,
    text
  };
  // A refused block answers as a refusal, before any review.
  let commandPlan: CommandRunPlan | null = null;
  try {
    commandPlan = run.plan(text, { database: tab.database, caller: 'user' });
  } catch (error) {
    if (!(error instanceof StatementNotSupportedError)) throw error;
  }
  const refused =
    profile.target.config.accessMode === 'read-only'
      ? READ_ONLY_TEXT
      : commandPlan === null
        ? 'These changes cannot run as a block.'
        : null;
  return { tab, run, plan, profile, request, commandPlan, refused };
}

/**
 * Whether a plan needs the user's review, and why: the console's rule over the planned
 * text, read now, and Delete's own reason. The keys are read here, so a review and its run each see
 * the keys as they are then.
 */
async function planReview(planned: Awaited<ReturnType<typeof plannedApply>>) {
  const { run, plan, profile, tab, commandPlan } = planned;
  const review = await reviewOf(run, commandPlan, profile, tab.database);
  const own: { code: RedisReviewCode; label: string }[] =
    plan.type === 'delete'
      ? [{ code: 'delete-key', label: REDIS_REVIEW_LABELS['delete-key'] }]
      : [];
  const reasons = [...review.reasons, ...own];
  return {
    needed: review.needed || own.length > 0,
    destructive: review.destructive || own.length > 0,
    reasons
  };
}

/** What the confirm says the plan checks first. */
const checkKindOf = (plan: RedisPlan): RedisPlanCheckKind =>
  !isRedisKeyPlan(plan) ? 'values' : plan.type === 'create' ? 'absent' : 'key';

/**
 * What a plan's token is bound to: the tab, the plan's key and kind, the text's
 * digest and the sorted reasons.
 */
function bindingOf(
  tabId: string,
  plan: RedisPlan,
  profile: CommandRunProfile,
  request: CommandRequest,
  reasons: readonly { code: string }[]
): CommandWriteReviewBinding {
  return {
    engine: 'command',
    tabId,
    requestRevision: null,
    subject: isRedisKeyPlan(plan) ? `key:${plan.type}:${plan.key}` : `apply:${plan.key}`,
    requestDigest: redisExecutionDigest({
      connectionId: profile.id,
      configRevision: profile.target.revision,
      request,
      accessMode: profile.target.config.accessMode,
      commandClass: 'write',
      origin: 'user'
    }),
    connectionId: profile.id,
    database: request.database,
    configRevision: profile.target.revision,
    // The same binding as a console write's: a reason that came or went needs a new review.
    reasons: reasons
      .map((reason) => reason.code)
      .sort()
      .join(',')
  };
}

/**
 * `redisTabs.prepareApply`: the review of a plan that needs one, with its token. With
 * `refusedOperationId`, it says whether the route refused that call before anything ran.
 */
function redisPrepareApplyProcedure(
  deps: RedisTabsRunDeps,
  refusals: ApplyRefusals = new ApplyRefusals()
) {
  return procedure
    .input(redisPrepareApplyInput)
    .mutation(async ({ input }): Promise<RedisWriteReview> => {
      const planned = await plannedApply(deps, input);
      const { tab, run, plan, profile, request, commandPlan, refused } = planned;
      if (refused) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: refused });
      const review = commandPlan ? await planReview(planned) : null;
      if (!commandPlan || !review?.needed || !deps.writeReviews) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: NO_APPLY_REVIEW_TEXT,
          cause: new StatementNotSupportedError('write-review-not-needed', NO_APPLY_REVIEW_TEXT)
        });
      }
      if (deps.writeRunning?.(tab.id)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: WRITE_BUSY_TEXT });
      }
      const { token, expiresAt } = deps.writeReviews.prepare(
        bindingOf(tab.id, plan, profile, request, review.reasons)
      );
      const change = run.change(commandPlan);
      return {
        token,
        expiresAt,
        text: change.text,
        command: change.command,
        commands: change.commands,
        commandNames: redisCommandNames(request.text),
        keyCount: change.keyCount ?? 1,
        reasons: review.reasons.map((reason) => reason.code as RedisReviewCode),
        reasonLabels: review.reasons.map((reason) => reason.label),
        writeProtected: profile.writeProtection,
        checked: checkKindOf(plan),
        connectionName: profile.name,
        database: tab.database,
        ...(input.refusedOperationId === undefined
          ? {}
          : { firstCallRefused: refusals.refused(input.refusedOperationId, tab.id) })
      };
    });
}

/**
 * `redisTabs.applyPlan`: the plan's run, with the token when it needs a review. A call refused for
 * want of a review is kept in `refusals`, so a lost reply of it can be told apart.
 */
function redisApplyProcedure(
  deps: RedisTabsRunDeps,
  refusals: ApplyRefusals = new ApplyRefusals()
) {
  return procedure.input(redisApplyInput).mutation(async ({ input }): Promise<RedisApplyAnswer> => {
    const planned = await plannedApply(deps, input);
    const { tab, run, plan, profile, request, commandPlan, refused } = planned;
    if (refused || !commandPlan) {
      return { state: 'refused', message: refused ?? 'These changes cannot run as a block.' };
    }
    const review = await planReview(planned);
    if (review.needed) {
      try {
        requireWriteReview(
          deps.writeReviews,
          input.writeReviewToken,
          bindingOf(tab.id, plan, profile, request, review.reasons)
        );
      } catch (error) {
        // Nothing registered or ran: a lost reply of this call wrote nothing.
        refusals.add(input.operationId, tab.id);
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: (error as Error).message,
          cause: error
        });
      }
    }
    const outcome = await run
      .run({
        operationId: input.operationId,
        profile,
        configRevision: profile.target.revision,
        request,
        origin: 'user',
        owner: { kind: 'user' },
        authorization: { kind: 'user' },
        // The token was consumed above when the plan needs a review.
        policy: {
          ...run.policyOf(commandPlan, 'user', undefined, review.needed, review.destructive),
          plan
        },
        executionOptions: {
          resultLimit: RD_CONSOLE_REPLY.items,
          timeoutMs: profile.target.config.queryTimeoutMs
        },
        publication: 'query-result'
      })
      .catch((error: unknown) => runErrorToTRPC(error));
    if (outcome.state === 'rejected') {
      return { state: 'refused', message: outcome.message, operationId: outcome.operationId };
    }
    return applyAnswerOf(outcome.result, plan);
  });
}

/**
 * The key inspector's two Apply routes over one `ApplyRefusals`: a lost reply's
 * review reads the refusals of the calls `prepareApply` made. Two separate sets would make every
 * lost reply read not-refused, so the router and its test both take the pair from here.
 */
export function redisApplyRoutes(deps: RedisTabsRunDeps) {
  const refusals = new ApplyRefusals();
  return {
    prepareApply: redisPrepareApplyProcedure(deps, refusals),
    applyPlan: redisApplyProcedure(deps, refusals)
  };
}
