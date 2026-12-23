/**
 * The ClickHouse row codec: the SQL codec (`sql/profile/sqlProfilesRepository.ts`) for
 * `provider_id = 'clickhouse'`, with ClickHouse's config version and strict config schema. The
 * password and the SSH password are envelopes under the same AAD labels as PostgreSQL's.
 */
import { CLICKHOUSE_CONFIG_VERSION } from '@shared/providers/clickhouse/clickhouseConfig';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SecretsProvider } from '../../platform/secrets/secrets';
import type { DrizzleDB } from '../../platform/storage/database';
import { type ProviderRegistry, providerRegistry } from '../providerRegistry';
import { SqlProfilesRepository } from '../sql/profile/sqlProfilesRepository';
import { clickhouseConfigSchema } from './clickhouseConfigSchema';

export class ClickhouseProfilesRepository extends SqlProfilesRepository<ClickhouseProfileInput> {
  constructor(
    db: DrizzleDB,
    getSecrets: SecretsProvider,
    registry: ProviderRegistry = providerRegistry
  ) {
    super(
      {
        providerId: CLICKHOUSE_PROVIDER_ID,
        configVersion: CLICKHOUSE_CONFIG_VERSION,
        configSchema: clickhouseConfigSchema
      },
      db,
      getSecrets,
      registry
    );
  }
}
