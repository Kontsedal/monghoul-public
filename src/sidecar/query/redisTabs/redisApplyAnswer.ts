/**
 * The answer of an inspector plan's run: how the write ended, in words that name no value. The
 * window keeps or drops its draft or form by `state`.
 *
 * A key action's `0` reply is read by the action, never as "nothing changed" by itself:
 * RENAMENX's `0` is a new name that exists, EXPIRE's a key that is gone, PERSIST's a key that had no
 * TTL, and UNLINK's a key that was already gone. A New key block whose `SET NX` or `JSON.SET NX`
 * answered null found the name taken.
 */
import type { RedisApplyAnswer } from '@shared/providers/redis/redisApply';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import {
  isRedisKeyPlan,
  type RedisKeyPlan,
  type RedisPlan
} from '@shared/providers/redis/redisKeyPlans';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import {
  FIELD_TTL_UNREAD,
  KEY_CHANGED,
  KEY_GONE,
  KEY_GONE_TEXT,
  PART_EXISTS,
  WRITE_CONFLICT
} from '../../providers/redis/inspector/redisApplyCheck';
import {
  KEY_EXISTS,
  KEY_EXISTS_TEXT,
  TARGET_EXISTS,
  TARGET_EXISTS_TEXT
} from '../../providers/redis/inspector/redisKeyCheck';

/** What a committed key action says. */
const DONE_WORDS: Readonly<Record<RedisKeyPlan['type'], string>> = {
  create: 'The key was created.',
  expire: 'The TTL was set.',
  persist: 'The TTL was removed.',
  rename: 'The key was renamed.',
  delete: 'The key was deleted.'
};

/** A committed key action whose reply says more than "done": its own state and words. */
function keyAnswerOf(result: RedisResult, plan: RedisKeyPlan): RedisApplyAnswer {
  const operationId = result.operationId;
  const reply = result.reply;
  const zero = reply?.kind === 'integer' && reply.text === '0';
  switch (plan.type) {
    case 'create':
      // SET NX and JSON.SET NX answer null when the name is taken: the block wrote nothing.
      if (reply?.kind === 'array' && reply.items[0]?.kind === 'null') {
        return { state: 'exists', message: KEY_EXISTS_TEXT, operationId };
      }
      break;
    case 'rename':
      if (zero) return { state: 'exists', message: TARGET_EXISTS_TEXT, operationId };
      break;
    case 'expire':
      if (zero) return { state: 'gone', message: KEY_GONE_TEXT, operationId };
      break;
    case 'persist':
      if (zero) {
        return {
          state: 'committed',
          message: 'The key had no TTL. The server answered 0.',
          operationId
        };
      }
      break;
    case 'delete':
      if (zero) return { state: 'committed', message: 'The key was already gone.', operationId };
      break;
  }
  return { state: 'committed', message: DONE_WORDS[plan.type], operationId };
}

/** The answer of a run's stored result, for the plan that ran. */
export function applyAnswerOf(result: RedisResult, plan: RedisPlan): RedisApplyAnswer {
  const operationId = result.operationId;
  if (result.writeOutcome === 'committed') {
    if (result.notices?.some((notice) => notice.code === 'block-failed')) {
      const items = result.reply?.kind === 'array' ? result.reply.items : [];
      const errors = items.flatMap((item) => (item.kind === 'error' ? [item] : []));
      const first = errors[0];
      // The first failure's words, as the server sent them.
      const words = first ? `: ${new TextDecoder().decode(bytesOfBase64(first.bytes.base64))}` : '';
      const others = errors.length < items.length ? ' The others were written.' : '';
      return {
        state: 'partial',
        message: `The block ran, and ${errors.length} of ${items.length} commands failed${words}.${others}`,
        operationId
      };
    }
    if (isRedisKeyPlan(plan)) return keyAnswerOf(result, plan);
    return { state: 'committed', message: 'The changes were written.', operationId };
  }
  const message = result.error?.message ?? 'The changes were not written.';
  const code = result.error?.code;
  if (code === WRITE_CONFLICT) return { state: 'conflict', message, operationId };
  if (code === KEY_CHANGED) return { state: 'changed', message, operationId };
  if (code === KEY_GONE) return { state: 'gone', message, operationId };
  if (code === KEY_EXISTS || code === TARGET_EXISTS)
    return { state: 'exists', message, operationId };
  // An add of a part the key holds: the draft stays as it is, with no stale state.
  if (code === PART_EXISTS) return { state: 'error', message, operationId };
  // The field TTLs could not be read: the draft stays, and the message names the server's reason.
  if (code === FIELD_TTL_UNREAD) return { state: 'error', message, operationId };
  if (result.status === 'unknown') return { state: 'unknown', message, operationId };
  if (result.writeOutcome === 'not-dispatched') {
    const stopped = result.status === 'cancelled' ? 'Stopped. ' : '';
    // A message that says nothing was sent needs no second sentence.
    const written = message.endsWith('Nothing was sent.') ? '' : ' Nothing was written.';
    return { state: 'notSent', message: `${stopped}${message}${written}`, operationId };
  }
  return { state: 'error', message, operationId };
}
