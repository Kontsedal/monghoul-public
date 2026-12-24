/**
 * The SQLite row codec: the SQL codec (`sql/profile/sqlProfilesRepository.ts`) for
 * `provider_id = 'sqlite'`, with SQLite's config version and strict config schema. A file has no
 * secret, so a SQLite row's `auth_config` holds `savePassword: false` alone and its `ssh_config` is
 * NULL; its client key is the file's path (`changesOf`).
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { SQLITE_CONFIG_VERSION } from '@shared/providers/sqlite/sqliteConfig';
import type { SqliteProfileInput } from '@shared/providers/sqlite/sqliteProfile';
import type { SecretsProvider } from '../../platform/secrets/secrets';
import type { DrizzleDB } from '../../platform/storage/database';
import { type ProviderRegistry, providerRegistry } from '../providerRegistry';
import { SqlProfilesRepository } from '../sql/profile/sqlProfilesRepository';
import { sqliteConfigSchema } from './sqliteConfigSchema';

export class SqliteProfilesRepository extends SqlProfilesRepository<SqliteProfileInput> {
  constructor(
    db: DrizzleDB,
    getSecrets: SecretsProvider,
    registry: ProviderRegistry = providerRegistry
  ) {
    super(
      {
        providerId: SQLITE_PROVIDER_ID,
        configVersion: SQLITE_CONFIG_VERSION,
        configSchema: sqliteConfigSchema
      },
      db,
      getSecrets,
      registry
    );
  }
}
