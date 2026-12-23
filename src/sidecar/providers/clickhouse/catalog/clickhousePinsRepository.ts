/**
 * The ClickHouse pins: the SQL pin rows (`sql/catalog/sqlPinsRepository.ts`) with
 * ClickHouse's locator, keys and display name. A pin's ID has the `pp:` prefix of every SQL
 * engine's pin. A pin keeps its locator: a dropped or renamed object leaves the pin as it
 * is, and its state says whether the cache still holds the object.
 */
import type { ClickhousePin } from '@shared/providers/clickhouse/clickhouseCatalog';
import { CH_SYSTEM_DATABASES } from '@shared/providers/clickhouse/clickhouseLimits';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlPinsRepository } from '../../sql/catalog/sqlPinsRepository';
import {
  clickhouseLocatorKey,
  clickhouseLocatorSchema,
  clickhouseParentKey
} from './clickhouseLocator';

/** The name a pin shows: the database, or the database and the object. */
function clickhousePinDisplayName(locator: ClickhouseLocator): string {
  return locator.kind === 'database' ? locator.database : `${locator.database}.${locator.name}`;
}

export class ClickhousePinsRepository extends SqlPinsRepository<ClickhouseLocator> {
  constructor(db: DrizzleDB) {
    super(
      {
        providerId: CLICKHOUSE_PROVIDER_ID,
        locatorSchema: clickhouseLocatorSchema,
        locatorKey: clickhouseLocatorKey,
        parentKey: clickhouseParentKey,
        displayName: clickhousePinDisplayName,
        isSystem: (locator) =>
          locator.kind === 'database' &&
          (CH_SYSTEM_DATABASES as readonly string[]).includes(locator.database)
      },
      db
    );
  }

  /** Every ClickHouse pin with its state from the cache. */
  override list(): ClickhousePin[] {
    return super.list().map((pin) => ({ ...pin, providerId: CLICKHOUSE_PROVIDER_ID }));
  }
}
