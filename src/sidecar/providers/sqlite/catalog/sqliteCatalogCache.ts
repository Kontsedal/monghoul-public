/**
 * The SQLite catalog cache: the SQL catalog cache (`sql/catalog/sqlCatalogCache.ts`)
 * with SQLite's provider and items. Every object's parent is the file (`root`), and no row has
 * children. SQLite has no OID: each row keeps `0`, so the order is the name's bytes, then the kind.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqliteCatalogItem, SqliteItemMetadata } from '@shared/providers/sqlite/sqliteCatalog';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlCatalogCache, type SqlCatalogEngine } from '../../sql/catalog/sqlCatalogCache';
import { sqliteLocatorSchema } from './sqliteLocator';

const SQLITE_CATALOG: SqlCatalogEngine<SqliteCatalogItem> = {
  providerId: SQLITE_PROVIDER_ID,
  itemOf: (row) => {
    const locator = sqliteLocatorSchema.parse(row.locator);
    return {
      id: row.id,
      locator,
      kind: locator.kind,
      name: row.name,
      parentKey: 'root',
      hasChildren: false,
      metadata: row.metadata as SqliteItemMetadata
    };
  }
};

export class SqliteCatalogCache extends SqlCatalogCache<SqliteCatalogItem> {
  constructor(db: DrizzleDB, now: () => number = Date.now) {
    super(SQLITE_CATALOG, db, now);
  }
}
