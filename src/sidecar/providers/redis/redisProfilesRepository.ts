/**
 * The Redis row codec: the SQL codec
 * (`sql/profile/sqlProfilesRepository.ts`) for `provider_id = 'redis'`, with Redis's config version, its
 * strict config schema and its own policy and client keys. The password and the SSH password are
 * envelopes under the same AAD labels as a SQL engine's.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import {
  REDIS_CONFIG_VERSION,
  type RedisConfig,
  redisTlsKey
} from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { SecretsProvider } from '../../platform/secrets/secrets';
import type { DrizzleDB } from '../../platform/storage/database';
import { type ProviderRegistry, providerRegistry } from '../providerRegistry';
import { SqlProfilesRepository } from '../sql/profile/sqlProfilesRepository';
import { type ProfileKeys, viewKeyOf } from '../sql/profile/sqlProfileWrites';
import { redisConfigSchema } from './redisConfigSchema';

/**
 * Redis's keys of a config. The policy: what a run and the key browser read, so a change raises
 * the revision and ends nothing. The client: what a connection is opened with, so a change also
 * closes the profile's connections. The view: Stage edits, which only the window reads.
 */
export const REDIS_PROFILE_KEYS: ProfileKeys<RedisConfig> = {
  policy: (config) => ({
    accessMode: config.accessMode,
    queryTimeoutMs: config.queryTimeoutMs,
    keySeparator: config.keySeparator,
    scanCount: config.scanCount,
    databaseFilter: config.databaseFilter,
    database: config.database
  }),
  client: (config) => ({
    host: config.host,
    port: config.port,
    username: config.username,
    // By meaning: an absent `skipHostCheck` and `false` are no change.
    tls: redisTlsKey(config.tls),
    ssh: config.ssh,
    connectTimeoutMs: config.connectTimeoutMs
  }),
  view: viewKeyOf
};

export class RedisProfilesRepository extends SqlProfilesRepository<RedisProfileInput> {
  constructor(
    db: DrizzleDB,
    getSecrets: SecretsProvider,
    registry: ProviderRegistry = providerRegistry
  ) {
    super(
      {
        providerId: REDIS_PROVIDER_ID,
        configVersion: REDIS_CONFIG_VERSION,
        configSchema: redisConfigSchema,
        keys: REDIS_PROFILE_KEYS
      },
      db,
      getSecrets,
      registry
    );
  }
}
