/**
 * The Redis rows of the connection tree as IDs: the
 * locator key, a database row's `pr:` ID, a pin's `pp:` ID, an entry row's `nav:` ID and the path
 * Reveal opens. The IDs are every SQL engine's (`../sqlite/sqliteNavigation.ts`), so the sidebar
 * saves and restores them the same way, and the sidecar's `providerResourceId` gives the same
 * `pr:` ID (`sidecar/providers/redis/catalog/redisCatalogService.ts`).
 */
import { sha256Hex } from '../../sha256';
import { type RedisLocator, redisLocatorKeyText } from './redisLocator';

/** The locator key, as the sidecar's `redisLocatorKey` computes it. */
export function redisLocatorKey(locator: RedisLocator): string {
  return sha256Hex(redisLocatorKeyText(locator));
}

/** A database's or a key's row ID: `pr:` and the hash of the profile and the key. */
export function redisResourceRowId(connectionId: string, locator: RedisLocator): string {
  return `pr:${sha256Hex(JSON.stringify([connectionId, redisLocatorKey(locator)]))}`;
}

/** A pin's ID, as the sidecar makes it: `pp:` and the hash of the profile and the key. */
export function redisPinId(connectionId: string, locator: RedisLocator): string {
  return `pp:${sha256Hex(JSON.stringify([connectionId, redisLocatorKey(locator)]))}`;
}

/** The two rows under a database: the key browser and the command console. */
export type RedisEntry = 'browse' | 'console';

/** An entry row's ID: `nav:` and the hash of the engine, the profile, the database and the entry. */
export function redisEntryRowId(connectionId: string, database: number, entry: RedisEntry): string {
  const key = redisLocatorKey({ version: 1, providerId: 'redis', kind: 'database', database });
  return `nav:${sha256Hex(JSON.stringify(['redis', connectionId, key, entry]))}`;
}

/** Where Reveal goes: the root opens, and the database's row has the focus. */
export function redisRevealPath(
  connectionId: string,
  locator: RedisLocator
): { open: string[]; row: string } {
  const database = redisResourceRowId(connectionId, {
    version: 1,
    providerId: 'redis',
    kind: 'database',
    database: locator.database
  });
  return { open: [`connection:${connectionId}`], row: database };
}
