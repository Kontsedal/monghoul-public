/**
 * The strict schema of a Redis locator and its keys. A key locator holds
 * the key's bytes as base64 and nothing else, so its text never decides its identity. A database's
 * parent is the profile's server, whose key is `root`; a key's parent is its database.
 */
import { createHash } from 'node:crypto';
import { RD_DATABASE } from '@shared/providers/redis/redisLimits';
import { type RedisLocator, redisLocatorKeyText } from '@shared/providers/redis/redisLocator';
import z from 'zod';

/** Base64 as `Buffer.toString('base64')` writes it, so one key has one text. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const database = z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max);

/** A key's bytes as base64, as `Buffer.toString('base64')` writes it; an empty key is allowed. */
export const redisKeyBase64 = z.string().regex(BASE64, 'must be base64');

export const redisLocatorSchema: z.ZodType<RedisLocator> = z.discriminatedUnion('kind', [
  z.strictObject({
    version: z.literal(1),
    providerId: z.literal('redis'),
    kind: z.literal('database'),
    database
  }),
  z.strictObject({
    version: z.literal(1),
    providerId: z.literal('redis'),
    kind: z.literal('key'),
    database,
    // An empty key is a key Redis stores, so the empty text is allowed.
    key: z.strictObject({ base64: redisKeyBase64 })
  })
]);

/** The locator's key: the SHA-256 of its identity text, as every engine's. */
export function redisLocatorKey(locator: RedisLocator): string {
  return createHash('sha256').update(redisLocatorKeyText(locator), 'utf8').digest('hex');
}

/** The parent's key: `root` for a database, its database for a key. */
export function redisParentKey(locator: RedisLocator): string {
  return locator.kind === 'database' ? 'root' : `db:${locator.database}`;
}
