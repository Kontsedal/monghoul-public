/**
 * The profile shapes every SQL engine shares. PostgreSQL's and ClickHouse's configs differ only in
 * their TLS modes, so the codec, the write rules and the service read a profile through these
 * types, and each engine keeps its own strict schema. SQLite's config is a file's path and the run
 * settings: the shared code reads a network field only after `isFileConfig` says the config is not
 * a file's.
 */
import type { ClickhouseConfig } from '../clickhouse/clickhouseConfig';
import type {
  ClickhouseProfileInput,
  ClickhouseProfileView
} from '../clickhouse/clickhouseProfile';
import type { PostgresqlConfig } from '../postgresql/postgresqlConfig';
import type {
  PostgresqlProfileInput,
  PostgresqlProfileView
} from '../postgresql/postgresqlProfile';
import { isFileConfig, type SqliteConfig } from '../sqlite/sqliteConfig';
import type { SqliteProfileInput, SqliteProfileView } from '../sqlite/sqliteProfile';

/** The safe configuration of a SQL profile, as the codec and the write rules read it. */
export type SqlProfileConfig = PostgresqlConfig | ClickhouseConfig | SqliteConfig;

/** The safe configuration of a SQL engine reached over a network: a host, a user, TLS, SSH. */
export type SqlNetworkConfig = PostgresqlConfig | ClickhouseConfig;

/**
 * The config of a network engine that is not SQL, as the shared profile codec reads it: a host, a
 * user, TLS, SSH, the access mode and the time limits. The engine's own config holds more, which
 * only its own code reads.
 */
export interface NetworkProfileConfig {
  host: string;
  port: number;
  username: string;
  tls: { mode: string };
  ssh?: SqlNetworkConfig['ssh'];
  accessMode: 'read-only' | 'read-write';
  connectTimeoutMs: number;
  queryTimeoutMs: number;
}

/** Every config the shared profile codec reads: a SQL engine's, or another network engine's. */
export type ProfileConfig = SqlProfileConfig | NetworkProfileConfig;

/** A config's SSH hop: none for a file's config. Pure. */
export function sshOf(config: ProfileConfig): SqlNetworkConfig['ssh'] {
  return isFileConfig(config) ? undefined : config.ssh;
}

/** The profile input of a SQL engine, chosen by `providerId`. */
export type SqlProfileInput = PostgresqlProfileInput | ClickhouseProfileInput | SqliteProfileInput;

/** The safe view of a SQL profile, chosen by `providerId`. */
export type SqlProfileView = PostgresqlProfileView | ClickhouseProfileView | SqliteProfileView;

/** The profile input of a SQL engine reached over a network (the renderer's SQL form). */
export type SqlNetworkProfileInput = PostgresqlProfileInput | ClickhouseProfileInput;

/** The safe view of a SQL engine reached over a network. */
export type SqlNetworkProfileView = PostgresqlProfileView | ClickhouseProfileView;

/** The SQL engines that have saved profiles. */
export type SqlProfileProviderId = SqlProfileInput['providerId'];

const SQL_PROFILE_PROVIDERS: ReadonlySet<string> = new Set<SqlProfileProviderId>([
  'postgresql',
  'clickhouse',
  'sqlite'
]);

/** Whether a stored `provider_id` names a SQL engine that has saved profiles. */
export function isSqlProfileProvider(providerId: string): providerId is SqlProfileProviderId {
  return SQL_PROFILE_PROVIDERS.has(providerId);
}
