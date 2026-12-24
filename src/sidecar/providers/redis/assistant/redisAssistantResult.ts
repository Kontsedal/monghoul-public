/**
 * A Redis result as an assistant reads it: a copy with `requestDigest` as `''`. An assistant has no
 * use for it, and the digest of a short text with a typed secret can be found by trial. The stored
 * reply already hides each password hash of an `ACL LIST` or `ACL GETUSER` reply, a `MULTI`
 * block's inner ones too, by the command that gave it (`redisReplyJson.ts`, `hiddenSecrets`), so
 * the filter adds no mask of its own: a mask over a whole block would read user data as secrets.
 */
import type { RedisResult } from '@shared/providers/redis/redisResult';

/** The result an assistant reads: no request digest. */
export function assistantRedisResult(result: RedisResult): RedisResult {
  return { ...result, requestDigest: '' };
}
