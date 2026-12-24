import { describe, expect, it } from 'bun:test';
import type { RedisLocator } from '@shared/providers/redis/redisLocator';
import {
  redisEntryRowId,
  redisLocatorKey,
  redisPinId,
  redisResourceRowId
} from '@shared/providers/redis/redisNavigation';
import { providerResourceId } from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { redisLocatorKey as serverKey } from '@sidecar/providers/redis/catalog/redisLocator';

/**
 * The Redis row IDs of the tree: the client's locator key is the sidecar's on the same locators, so
 * a database row's `pr:` ID is the item's own ID.
 */

const LOCATORS: RedisLocator[] = [
  { version: 1, providerId: 'redis', kind: 'database', database: 0 },
  { version: 1, providerId: 'redis', kind: 'database', database: 65_535 },
  { version: 1, providerId: 'redis', kind: 'key', database: 3, key: { base64: '' } },
  { version: 1, providerId: 'redis', kind: 'key', database: 3, key: { base64: '/w==' } }
];

describe('Redis row IDs', () => {
  it("the locator key and the row ID are the sidecar's", () => {
    for (const locator of LOCATORS) {
      expect(redisLocatorKey(locator)).toBe(serverKey(locator));
      expect(redisResourceRowId('rd1', locator)).toBe(
        providerResourceId('rd1', serverKey(locator))
      );
    }
  });

  it('a pin, a row and an entry row of one database differ, and so do two profiles', () => {
    const db = LOCATORS[0] as RedisLocator;
    const ids = [
      redisResourceRowId('rd1', db),
      redisPinId('rd1', db),
      redisEntryRowId('rd1', 0, 'browse'),
      redisEntryRowId('rd1', 0, 'console'),
      redisEntryRowId('rd2', 0, 'browse'),
      redisEntryRowId('rd1', 1, 'browse')
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[1]?.startsWith('pp:')).toBe(true);
    expect(ids[2]?.startsWith('nav:')).toBe(true);
  });
});
