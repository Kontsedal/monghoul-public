/**
 * Provider identity.
 *
 * A stored `connections.provider_id` is any string: a row a later version wrote may name a
 * provider this build does not know. Narrow it through the registry before use.
 */

/** The provider of every v1 profile. */
export const MONGODB_PROVIDER_ID = 'mongodb';
export const POSTGRESQL_PROVIDER_ID = 'postgresql';
/** PostgreSQL's display name: the type selector's choice and the sidebar root's type label. */
export const POSTGRESQL_DISPLAY_NAME = 'PostgreSQL';
export const CLICKHOUSE_PROVIDER_ID = 'clickhouse';
export const CLICKHOUSE_DISPLAY_NAME = 'ClickHouse';
export const SQLITE_PROVIDER_ID = 'sqlite';
export const SQLITE_DISPLAY_NAME = 'SQLite';
export const REDIS_PROVIDER_ID = 'redis';
export const REDIS_DISPLAY_NAME = 'Redis';

/**
 * Whether a profile holds a secret: `stored` on the row and readable by this launch;
 * `session`, the password typed for this run only; `unreadable`, stored under a key this launch
 * cannot read; `none`.
 */
export type SecretPresence = 'stored' | 'session' | 'unreadable' | 'none';

/** What a write does with one secret. */
export type SecretUpdate =
  { action: 'keep' } | { action: 'set'; value: string; persist: boolean } | { action: 'clear' };

/** An engine this build registers, as the Database type selector lists it. */
export interface ProviderChoice {
  id: string;
  displayName: string;
}
