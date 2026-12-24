/**
 * The check of a key plan before it writes, on the write's own connection: a `TYPE` read of the key
 * (and of the new name for a rename). No WATCH: a key action means the key, not a value. New key
 * watches the name, so a key another client creates first makes EXEC answer null. `none` is `gone`,
 * a different type is `changed`; a rename onto an existing name without `replace` stops with
 * `TARGET_EXISTS` (the window then asks), and create onto one with `KEY_EXISTS`, so a TTL never
 * lands on an old key. A NOPERM read is its error, never a stop.
 */
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import type { RedisKeyPlan } from '@shared/providers/redis/redisKeyPlans';
import type { RedisConnection } from '../client/redisConnection';
import { type RedisArgument, replyText } from '../client/redisReplies';
import {
  KEY_CHANGED,
  KEY_GONE,
  KEY_GONE_TEXT,
  keyChangedText,
  type RedisPlanCheck
} from './redisApplyCheck';

/** The codes of a key plan's stop. The route reads them. */
export const KEY_EXISTS = 'KEY_EXISTS';
export const TARGET_EXISTS = 'TARGET_EXISTS';

export const KEY_EXISTS_TEXT = 'A key with this name exists. Nothing was written.';
export const TARGET_EXISTS_TEXT = 'A key with the new name exists. Nothing was written.';

export async function checkRedisKeyPlan(
  connection: RedisConnection,
  plan: RedisKeyPlan
): Promise<RedisPlanCheck> {
  const key = bytesOfBase64(plan.key);
  if (plan.type === 'create') {
    const watched = await connection.send(['WATCH', key]);
    if (watched.kind === 'error') throw connection.serverError(watched);
    const [type] = await connection.pipeline([['TYPE', key]]);
    if (type?.kind === 'error') throw connection.serverError(type);
    const now = type === undefined ? '' : replyText(type);
    return now === 'none' ? null : { code: KEY_EXISTS, message: KEY_EXISTS_TEXT };
  }
  const reads: RedisArgument[][] = [['TYPE', key]];
  if (plan.type === 'rename') reads.push(['TYPE', bytesOfBase64(plan.to)]);
  const replies = await connection.pipeline(reads);
  const refused = replies.find((reply) => reply.kind === 'error');
  if (refused?.kind === 'error') throw connection.serverError(refused);
  const [type, target] = replies;
  const now = type === undefined ? '' : replyText(type);
  if (now === 'none') return { code: KEY_GONE, message: KEY_GONE_TEXT };
  if (now !== plan.expect) return { code: KEY_CHANGED, message: keyChangedText(now) };
  if (plan.type === 'rename' && !plan.replace && target && replyText(target) !== 'none') {
    return { code: TARGET_EXISTS, message: TARGET_EXISTS_TEXT };
  }
  return null;
}
