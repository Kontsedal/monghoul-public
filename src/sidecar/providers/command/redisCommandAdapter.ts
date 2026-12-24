/**
 * Redis's command adapter:
 * the engine's name, its strict request schema, and its `run`: the plan of a text by the tokenizer
 * and the command table, the policy, the review's reasons and text (`redisReview.ts`), the
 * profile and the coordinator's run. With no run deps (a table built before the runtime's), the
 * adapter has no `run`. The table takes it from here, so the table's file names no provider ID.
 */
import { COMMAND_TEXT_BYTES, type CommandRequest } from '@shared/providers/command/commandRequest';
import { REDIS_DISPLAY_NAME, REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { isRedisDatabaseIndex } from '@shared/providers/redis/redisTab';
import {
  REDIS_REVIEW_LABELS,
  type RedisReviewCode
} from '@shared/providers/redis/redisWriteReview';
import z from 'zod';
import type { ProviderRegistry } from '../providerRegistry';
import type { RedisArgument, RedisReply } from '../redis/client/redisReplies';
import { planRedisText } from '../redis/run/redisCommandPlan';
import type { RedisRunPolicy, RedisRunProfile } from '../redis/run/redisConsoleRun';
import { redisDynamicReasons, redisReviewStatic, redisReviewText } from '../redis/run/redisReview';
import type { CommandProviderAdapter, CommandReviewReason, CommandRun } from './commandProviders';

/**
 * A Redis request, strictly: the console's text of at most `COMMAND_TEXT_BYTES` of UTF-8 and the
 * database index as text, as a Redis tab stores it. No parameters: Redis has no bound values.
 */
export const redisRequestSchema: z.ZodType<CommandRequest> = z.strictObject({
  version: z.literal(1),
  providerId: z.literal(REDIS_PROVIDER_ID),
  kind: z.literal('command'),
  database: z.string().refine(isRedisDatabaseIndex, 'must be a database index, such as 0'),
  text: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= COMMAND_TEXT_BYTES,
      `must be at most ${COMMAND_TEXT_BYTES} bytes of UTF-8`
    )
});

/**
 * What the runtime gives Redis's run: the run profile, the coordinator's run, the write receipts
 * (absent: an ID of an earlier runtime has no receipt), and a read on the database's browse
 * connection for the review's `TYPE` reads (absent: those keys are not checked).
 */
export type RedisRunDeps = Pick<
  CommandRun,
  'profile' | 'profileForRefusal' | 'run' | 'receiptOf'
> & {
  read?: (
    profile: RedisRunProfile,
    request: { database: number; commands: readonly (readonly RedisArgument[])[] },
    signal?: AbortSignal
  ) => Promise<RedisReply[]>;
};

const labelled = (codes: readonly RedisReviewCode[]): CommandReviewReason[] =>
  codes.map((code) => ({ code, label: REDIS_REVIEW_LABELS[code] }));

function redisRun(deps: RedisRunDeps): CommandRun {
  return {
    plan: (text) => planRedisText(text),
    policyOf: (plan, logOrigin, requestRevision, reviewed, destructive): RedisRunPolicy => ({
      commandClass: plan.facts.commandClass,
      command: plan.facts.command,
      logOrigin,
      ...(requestRevision === undefined ? {} : { requestRevision }),
      ...(plan.facts.commandClass === 'write'
        ? { destructive: destructive ?? plan.facts.destructive, reviewed: reviewed === true }
        : {})
    }),
    reasons: (plan) =>
      plan.facts.commandClass === 'write' ? labelled(redisReviewStatic(plan.text).reasons) : [],
    dynamicReasons: async (plan, profile, database, signal) => {
      if (plan.facts.commandClass !== 'write') return [];
      const { candidates } = redisReviewStatic(plan.text);
      const read = deps.read;
      // With no read the keys are not checked, so the user is asked.
      if (!read) return labelled(candidates.length > 0 ? ['not-checked-existing'] : []);
      const reasons = await redisDynamicReasons(
        (commands) =>
          read(profile as RedisRunProfile, { database: Number(database), commands }, signal),
        candidates
      );
      return labelled(reasons);
    },
    change: (plan) => ({
      text: redisReviewText(plan.text),
      command: plan.facts.command,
      commands: plan.commands,
      keyCount: redisReviewStatic(plan.text).keyCount
    }),
    profile: deps.profile,
    ...(deps.profileForRefusal ? { profileForRefusal: deps.profileForRefusal } : {}),
    run: deps.run,
    // A write's receipt answers an ID of an earlier runtime.
    ...(deps.receiptOf
      ? { receiptOf: (operationId: string) => deps.receiptOf?.(operationId) ?? null }
      : {})
  };
}

/** Redis's adapter when the registry holds Redis, else none. */
export function redisCommandAdaptersOf(
  registry: ProviderRegistry,
  deps?: RedisRunDeps
): CommandProviderAdapter[] {
  if (!registry.has(REDIS_PROVIDER_ID)) return [];
  return [
    {
      providerId: REDIS_PROVIDER_ID,
      displayName: REDIS_DISPLAY_NAME,
      requestSchema: redisRequestSchema,
      ...(deps ? { run: redisRun(deps) } : {})
    }
  ];
}
