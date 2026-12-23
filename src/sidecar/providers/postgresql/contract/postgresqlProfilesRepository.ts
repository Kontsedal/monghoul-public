/**
 * The PostgreSQL row codec: the SQL codec (`sql/profile/sqlProfilesRepository.ts`)
 * for `provider_id = 'postgresql'`, with PostgreSQL's config version and strict config schema.
 */
import { POSTGRESQL_CONFIG_VERSION } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SecretsProvider } from '../../../platform/secrets/secrets';
import type { DrizzleDB } from '../../../platform/storage/database';
import { type ProviderRegistry, providerRegistry } from '../../providerRegistry';
import { SqlProfilesRepository } from '../../sql/profile/sqlProfilesRepository';
import { postgresqlConfigSchema } from './postgresqlConfigSchema';

export class PostgresqlProfilesRepository extends SqlProfilesRepository<PostgresqlProfileInput> {
  constructor(
    db: DrizzleDB,
    getSecrets: SecretsProvider,
    registry: ProviderRegistry = providerRegistry
  ) {
    super(
      {
        providerId: POSTGRESQL_PROVIDER_ID,
        configVersion: POSTGRESQL_CONFIG_VERSION,
        configSchema: postgresqlConfigSchema
      },
      db,
      getSecrets,
      registry
    );
  }
}
