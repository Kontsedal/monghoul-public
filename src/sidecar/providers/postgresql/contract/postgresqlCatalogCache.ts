/**
 * The PostgreSQL catalog cache: the SQL catalog cache
 * (`sql/catalog/sqlCatalogCache.ts`) with PostgreSQL's provider and items. A database and a schema have
 * children; a stored locator reads through the strict schema.
 */
import type {
  PostgresqlCatalogItem,
  PostgresqlItemMetadata
} from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { POSTGRESQL_RELATION_GROUPS } from '@shared/providers/postgresql/postgresqlNavigation';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import { sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../../platform/storage/database';
import {
  type CachedRow as SqlCachedRow,
  SqlCatalogCache,
  type SqlCatalogEngine
} from '../../sql/catalog/sqlCatalogCache';
import { postgresqlLocatorSchema } from './postgresqlLocator';

export {
  type CatalogListingRef,
  type CatalogScope,
  ListingSuperseded,
  type ScopeState
} from '../../sql/catalog/sqlCatalogCache';

/** A listed PostgreSQL row: the item, its locator key and its OID. */
export type CachedRow = SqlCachedRow<PostgresqlCatalogItem>;

const POSTGRESQL_CATALOG: SqlCatalogEngine<PostgresqlCatalogItem> = {
  providerId: POSTGRESQL_PROVIDER_ID,
  parentKinds: ['database', 'schema'],
  // `information_schema` and the `pg_` schemas, as the catalog's listing names them.
  systemPlace: (locator) =>
    sql`(json_extract(${locator}, '$.schema') = 'information_schema'
      OR substr(json_extract(${locator}, '$.schema'), 1, 3) = 'pg_')`,
  // A database's rule names its schemas, and a schema's rule its tables and views.
  childPlaces: [
    { field: 'database' },
    { field: 'schema' },
    { field: 'name', kinds: POSTGRESQL_RELATION_GROUPS.flatMap((group) => group.kinds) }
  ],
  itemOf: (row) => {
    const locator = postgresqlLocatorSchema.parse(row.locator) as PostgresqlLocator;
    return {
      id: row.id,
      locator,
      kind: row.kind as PostgresqlCatalogItem['kind'],
      name: row.name,
      parentKey: row.parentKey,
      hasChildren: locator.kind === 'database' || locator.kind === 'schema',
      metadata: row.metadata as PostgresqlItemMetadata
    };
  }
};

export class PostgresqlCatalogCache extends SqlCatalogCache<PostgresqlCatalogItem> {
  constructor(db: DrizzleDB, now: () => number = Date.now) {
    super(POSTGRESQL_CATALOG, db, now);
  }
}
