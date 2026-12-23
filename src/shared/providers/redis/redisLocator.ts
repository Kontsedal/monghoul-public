/**
 * The Redis catalog locator: a database of the
 * profile's server, or a key of a database. A key's identity is its bytes as base64,
 * so two keys whose display text is equal keep two locators.
 */

/** A key's bytes, as base64. */
interface RedisKeyRef {
  base64: string;
}

export interface RedisDatabaseLocator {
  version: 1;
  providerId: 'redis';
  kind: 'database';
  database: number;
}

export interface RedisKeyLocator {
  version: 1;
  providerId: 'redis';
  kind: 'key';
  database: number;
  key: RedisKeyRef;
}

export type RedisLocator = RedisDatabaseLocator | RedisKeyLocator;

/** The locator's identity as text: equal locators give equal text, and no two others do. */
export function redisLocatorKeyText(locator: RedisLocator): string {
  return JSON.stringify([
    1,
    'redis',
    locator.kind,
    locator.database,
    locator.kind === 'key' ? locator.key.base64 : null
  ]);
}
