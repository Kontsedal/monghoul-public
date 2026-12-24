/**
 * The strict schema of a key plan the window sends, and of any plan `redisTabs.applyPlan` takes: a
 * value plan of the draft or a key plan. The sidecar parses it, checks the rules
 * (`redisPlanRefusal`) and rebuilds the commands itself. A new key's type word must match its kind.
 */
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import {
  NEW_KEY_TYPE_WORD,
  type RedisKeyPlan,
  type RedisPlan
} from '@shared/providers/redis/redisKeyPlans';
import z from 'zod';
import { redisKeyBase64 } from '../catalog/redisLocator';
import { redisChangePlanSchema } from './redisChangePlanSchema';

const b64 = redisKeyBase64;
/** A type word as TYPE answers it, a module type too, such as `ReJSON-RL`. */
const typeWord = z.string().regex(/^[\x21-\x7e]{1,64}$/);
/** The window checks a TTL's range; the sidecar checks it again (`redisPlanRefusal`). */
const seconds = z.string().regex(/^[0-9]{1,12}$/);
const score = z.string().min(1).max(64);
const entryId = z.string().min(1).max(41);

const content = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['string', 'json', 'list']), value: b64 }),
  z.strictObject({ kind: z.literal('set'), member: b64 }),
  z.strictObject({ kind: z.literal('hash'), field: b64, value: b64 }),
  z.strictObject({ kind: z.literal('zset'), member: b64, score }),
  z.strictObject({ kind: z.literal('stream'), id: entryId, field: b64, value: b64 })
]);

export const redisKeyPlanSchema: z.ZodType<RedisKeyPlan> = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('expire'), key: b64, expect: typeWord, seconds }),
    z.strictObject({ type: z.literal('persist'), key: b64, expect: typeWord }),
    z.strictObject({
      type: z.literal('rename'),
      key: b64,
      expect: typeWord,
      to: b64,
      replace: z.boolean()
    }),
    z.strictObject({ type: z.literal('delete'), key: b64, expect: typeWord }),
    z.strictObject({
      type: z.literal('create'),
      key: b64,
      expect: typeWord,
      seconds: seconds.optional(),
      content
    })
  ])
  .refine(
    (plan) => plan.type !== 'create' || NEW_KEY_TYPE_WORD[plan.content.kind] === plan.expect,
    {
      message: "The type word does not match the new key's kind"
    }
  ) as z.ZodType<RedisKeyPlan>;

/** Any plan the apply route takes. */
export const redisPlanSchema: z.ZodType<RedisPlan> = z.union([
  redisChangePlanSchema as z.ZodType<RedisChangePlan>,
  redisKeyPlanSchema
]);
