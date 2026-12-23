/**
 * The PostgreSQL pins: the SQL pin rows
 * (`sql/catalog/sqlPinsRepository.ts`) with PostgreSQL's locator, keys and display name.
 */
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlPin } from '@shared/providers/postgresql/postgresqlPin';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlPinsRepository } from '../../sql/catalog/sqlPinsRepository';
import { locatorKey, parentKey, postgresqlLocatorSchema } from './postgresqlLocator';

export { POSTGRESQL_PIN_PREFIX, postgresqlPinId } from '../../sql/catalog/sqlPinsRepository';

/** The name a pin shows: the schema and the object, a routine with its input type names. */
function pinDisplayName(locator: PostgresqlLocator): string {
  if (locator.kind === 'database') return locator.database;
  if (locator.kind === 'schema') return `${locator.database}.${locator.schema}`;
  if (locator.kind === 'function' || locator.kind === 'procedure') {
    return `${locator.schema}.${locator.name}(${locator.inputTypes.map((t) => t.name).join(', ')})`;
  }
  return `${locator.schema}.${locator.name}`;
}

export class PostgresqlPinsRepository extends SqlPinsRepository<PostgresqlLocator> {
  constructor(db: DrizzleDB) {
    super(
      {
        providerId: POSTGRESQL_PROVIDER_ID,
        locatorSchema: postgresqlLocatorSchema,
        locatorKey,
        parentKey,
        displayName: pinDisplayName,
        isSystem: (locator) =>
          locator.kind === 'schema' &&
          (locator.schema === 'information_schema' || locator.schema.startsWith('pg_'))
      },
      db
    );
  }

  /** Every PostgreSQL pin with its state from the cache. */
  override list(): PostgresqlPin[] {
    return super.list().map((pin) => ({ ...pin, providerId: POSTGRESQL_PROVIDER_ID }));
  }
}
