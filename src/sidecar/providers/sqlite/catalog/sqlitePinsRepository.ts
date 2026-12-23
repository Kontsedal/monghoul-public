/**
 * The SQLite pins: the SQL pin rows (`sql/catalog/sqlPinsRepository.ts`) with
 * SQLite's locator, keys and display name. A pin's ID has the `pp:` prefix of every SQL engine's
 * pin. A pin keeps its locator: a dropped or renamed object leaves the pin, and its state
 * says whether the cache still holds the object. SQLite has no system object a pin could name.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlitePin } from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlPinsRepository } from '../../sql/catalog/sqlPinsRepository';
import { sqliteLocatorKey, sqliteLocatorSchema, sqliteParentKey } from './sqliteLocator';

export class SqlitePinsRepository extends SqlPinsRepository<SqliteLocator> {
  constructor(db: DrizzleDB) {
    super(
      {
        providerId: SQLITE_PROVIDER_ID,
        locatorSchema: sqliteLocatorSchema,
        locatorKey: sqliteLocatorKey,
        parentKey: sqliteParentKey,
        displayName: (locator) => locator.name,
        isSystem: () => false
      },
      db
    );
  }

  /** Every SQLite pin with its state from the cache. */
  override list(): SqlitePin[] {
    return super.list().map((pin) => ({ ...pin, providerId: SQLITE_PROVIDER_ID }));
  }
}
