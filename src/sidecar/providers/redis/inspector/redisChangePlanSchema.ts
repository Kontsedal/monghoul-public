/**
 * The strict schema of a change plan the window sends: the sidecar parses it, checks the limits
 * and the text rules (`planRefusal`) and rebuilds the commands itself. An unknown field, a bad
 * base64 or a list index that is no number is refused.
 */
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import z from 'zod';
import { redisKeyBase64 } from '../catalog/redisLocator';

const b64 = redisKeyBase64;
/** A type word as TYPE answers it, such as `hash` or `ReJSON-RL`. */
const typeWord = z.string().regex(/^[\x21-\x7e]{1,64}$/);
const index = z.string().regex(/^-?(0|[1-9][0-9]{0,18})$/);
const count = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
/** The window checks a score's form; the sidecar checks it again (`planRefusal`). */
const score = z.string().min(1).max(64);
const entryId = z.string().min(1).max(41);

/** The type word TYPE answers for each plan type. */
const TYPE_WORD: Readonly<Record<RedisChangePlan['type'], string>> = {
  hash: 'hash',
  list: 'list',
  set: 'set',
  zset: 'zset',
  stream: 'stream',
  string: 'string',
  json: 'ReJSON-RL'
};

export const redisChangePlanSchema: z.ZodType<RedisChangePlan> = z
  .discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('hash'),
      key: b64,
      expect: typeWord,
      fields: z.array(z.strictObject({ field: b64, before: b64.nullable(), after: b64.nullable() }))
    }),
    z.strictObject({
      type: z.literal('list'),
      key: b64,
      expect: typeWord,
      length: count,
      items: z.array(z.strictObject({ index, before: b64, after: b64 }))
    }),
    z.strictObject({
      type: z.literal('set'),
      key: b64,
      expect: typeWord,
      members: z.array(
        z.strictObject({ member: b64, present: z.boolean(), make: z.enum(['add', 'remove']) })
      )
    }),
    z.strictObject({
      type: z.literal('zset'),
      key: b64,
      expect: typeWord,
      members: z.array(
        z.strictObject({ member: b64, before: score.nullable(), after: score.nullable() })
      )
    }),
    z.strictObject({
      type: z.literal('stream'),
      key: b64,
      expect: typeWord,
      add: z.array(z.strictObject({ id: entryId, fields: z.array(z.tuple([b64, b64])) })),
      del: z.array(z.strictObject({ id: entryId, before: z.array(z.tuple([b64, b64])) }))
    }),
    z.strictObject({
      type: z.literal('string'),
      key: b64,
      expect: typeWord,
      before: b64,
      after: b64
    }),
    z.strictObject({ type: z.literal('json'), key: b64, expect: typeWord, before: b64, after: b64 })
  ])
  .refine((plan) => TYPE_WORD[plan.type] === plan.expect, {
    message: 'The type word does not match the plan'
  }) as z.ZodType<RedisChangePlan>;
