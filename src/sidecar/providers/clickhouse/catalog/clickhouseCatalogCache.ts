/**
 * The ClickHouse catalog cache: the SQL catalog cache (`sql/catalog/sqlCatalogCache.ts`)
 * with ClickHouse's provider and items. A database has children; a stored locator reads through
 * the strict schema. ClickHouse has no OID: each row keeps `0`, so the order is the name's bytes,
 * then the kind.
 */
import type {
  ClickhouseCatalogItem,
  ClickhouseItemMetadata
} from '@shared/providers/clickhouse/clickhouseCatalog';
import { CH_SYSTEM_DATABASES } from '@shared/providers/clickhouse/clickhouseLimits';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlCatalogCache, type SqlCatalogEngine } from '../../sql/catalog/sqlCatalogCache';
import { clickhouseLocatorSchema } from './clickhouseLocator';

const CLICKHOUSE_CATALOG: SqlCatalogEngine<ClickhouseCatalogItem> = {
  providerId: CLICKHOUSE_PROVIDER_ID,
  parentKinds: ['database'],
  // The system databases, which the tree hides by default.
  systemPlace: (locator) =>
    sql`json_extract(${locator}, '$.database') IN (${sql.join(
      CH_SYSTEM_DATABASES.map((name) => sql`${name}`),
      sql`, `
    )})`,
  // A database's rule names its tables, views, materialized views and dictionaries.
  childPlaces: [{ field: 'database' }, { field: 'name' }],
  itemOf: (row) => {
    const locator = clickhouseLocatorSchema.parse(row.locator);
    return {
      id: row.id,
      locator,
      kind: locator.kind,
      name: row.name,
      parentKey: row.parentKey,
      hasChildren: locator.kind === 'database',
      metadata: row.metadata as ClickhouseItemMetadata
    };
  }
};

export class ClickhouseCatalogCache extends SqlCatalogCache<ClickhouseCatalogItem> {
  constructor(db: DrizzleDB, now: () => number = Date.now) {
    super(CLICKHOUSE_CATALOG, db, now);
  }
}
