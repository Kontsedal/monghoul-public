/**
 * The Redis pins: the SQL pin rows (`sql/catalog/sqlPinsRepository.ts`)
 * with Redis's key locator. A pin's ID has the `pp:` prefix of every SQL engine's pin, so the one
 * unpin route takes it. A pin keeps its locator: a key that expired leaves the pin. The cache holds
 * databases, never keys, so this list gives a key pin's state as `unknown`; `ProviderPinsModel`
 * marks it from the inspector's read of the key. Redis has no system key a pin could name.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { redisBytesTokens } from '@shared/providers/redis/redisBytesText';
import type { RedisPin } from '@shared/providers/redis/redisCatalog';
import type { RedisLocator } from '@shared/providers/redis/redisLocator';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlPinsRepository } from '../../sql/catalog/sqlPinsRepository';
import { redisLocatorKey, redisLocatorSchema, redisParentKey } from './redisLocator';

/** The longest display name a pin keeps, in UTF-16 units. */
const NAME_MAX = 200;

/**
 * A pin's name: the key's text with its database, such as `db0 user:1`. A long one is cut
 * between two whole characters or escapes, never inside one.
 */
export function redisPinName(locator: RedisLocator): string {
  if (locator.kind === 'database') return `db${locator.database}`;
  let name = `db${locator.database} `;
  const tokens = redisBytesTokens(Buffer.from(locator.key.base64, 'base64'));
  for (const [i, token] of tokens.entries()) {
    const room = i === tokens.length - 1 ? NAME_MAX : NAME_MAX - 1;
    if (name.length + token.length > room) return `${name}…`;
    name += token;
  }
  return name;
}

export class RedisPinsRepository extends SqlPinsRepository<RedisLocator> {
  constructor(db: DrizzleDB) {
    super(
      {
        providerId: REDIS_PROVIDER_ID,
        locatorSchema: redisLocatorSchema,
        locatorKey: redisLocatorKey,
        parentKey: redisParentKey,
        displayName: redisPinName,
        isSystem: () => false
      },
      db
    );
  }

  /** Every Redis pin, with the state the cache gives: `unknown`. */
  override list(): RedisPin[] {
    return super.list().map((pin) => ({ ...pin, providerId: REDIS_PROVIDER_ID }));
  }
}
