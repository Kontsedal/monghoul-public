/**
 * Builds the profile model over the MongoDB codec and a codec for each SQL engine and for Redis:
 * the one place besides the profile repository that holds the SQL codecs. The app and the test
 * app build the model here.
 */
import type { ConnectionsRepository } from '../../connections/connectionsRepository';
import type { SecretsProvider } from '../../platform/secrets/secrets';
import type { DrizzleDB } from '../../platform/storage/database';
import { ClickhouseProfilesRepository } from '../clickhouse/clickhouseProfilesRepository';
import { PostgresqlProfilesRepository } from '../postgresql/contract/postgresqlProfilesRepository';
import { RedisProfilesRepository } from '../redis/redisProfilesRepository';
import { SqliteProfilesRepository } from '../sqlite/sqliteProfilesRepository';
import { ProviderProfilesModel } from './providerProfilesModel';
import { ProviderProfilesRepository } from './providerProfilesRepository';

export function createProviderProfilesModel(
  rows: ConnectionsRepository,
  db: DrizzleDB,
  getSecrets: SecretsProvider
): ProviderProfilesModel {
  return new ProviderProfilesModel(
    new ProviderProfilesRepository(
      rows,
      new PostgresqlProfilesRepository(db, getSecrets),
      new ClickhouseProfilesRepository(db, getSecrets),
      new SqliteProfilesRepository(db, getSecrets),
      new RedisProfilesRepository(db, getSecrets)
    )
  );
}
