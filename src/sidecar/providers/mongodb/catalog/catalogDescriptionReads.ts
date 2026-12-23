/**
 * The bulk reads behind `providerCatalog.describeChildren`: one read per
 * fact for a whole listing, so the descriptions of a database's 200 collections cost three
 * queries, not 600. Read only. `MongoCatalogRepository` owns every write to these tables.
 */
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import { and, eq, sql } from 'drizzle-orm';
import { logger } from '../../../platform/logger';
import type { DrizzleDB } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';

/** One cached index, as the sidebar's preview and the palette show it. */
export interface CachedIndex {
  name: string;
  key: Record<string, number | string>;
  unique?: boolean;
  sparse?: boolean;
  background?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  hidden?: boolean;
  collation?: Record<string, unknown>;
  size?: number;
  accessOps?: number;
  accessSince?: string;
}

type IndexRow = typeof schema.indexes.$inferSelect;

/**
 * An `indexes` row as a cached index, or undefined when its key spec does not read.
 *
 * `indexes.keys` is NOT NULL, and `jsonColumn` reads it as `null` when the stored text does not
 * parse (`platform/storage/jsonColumn.ts`). An index whose key spec is unreadable is not an index:
 * it would render as a row with no fields. The table is a cache that the next index listing
 * replaces, so the row is dropped rather than shown.
 */
export function toCachedIndex(idx: IndexRow, collectionName: string): CachedIndex | undefined {
  if (idx.keys === null || typeof idx.keys !== 'object') {
    logger.warn(
      { collection: collectionName, index: idx.name },
      'Cached index has an unreadable key spec; skipping it until the next sync'
    );
    return undefined;
  }
  const props = (idx.properties ?? {}) as Partial<CachedIndex>;
  const idxStats = (idx.stats ?? {}) as Partial<CachedIndex>;
  return {
    name: idx.name,
    key: idx.keys as Record<string, number | string>,
    unique: props['unique'],
    sparse: props['sparse'],
    background: props['background'],
    partialFilterExpression: props['partialFilterExpression'],
    expireAfterSeconds: props['expireAfterSeconds'],
    hidden: props['hidden'],
    collation: props['collation'],
    size: idxStats['size'],
    accessOps: idxStats['accessOps'],
    accessSince: idxStats['accessSince']
  };
}

export class CatalogDescriptionReads {
  private readonly db: DrizzleDB;

  constructor(db: DrizzleDB) {
    this.db = db;
  }

  /** Each cached database of the profile and how many collections the cache holds for it. */
  collectionCounts(connectionId: string): Map<string, number> {
    const rows = this.db.all<{ database: string; count: number }>(sql`
      SELECT d.name AS database, COUNT(c.id) AS count
      FROM databases d
      LEFT JOIN collections c ON c.database_id = d.id
      WHERE d.connection_id = ${connectionId}
      GROUP BY d.id`);
    return new Map(rows.map((row) => [row.database, Number(row.count)]));
  }

  /** Every cached index of one database's collections, by collection name, in the cache's order. */
  indexesOfDatabase(connectionId: string, dbName: string): Map<string, CachedIndex[]> {
    const rows = this.db
      .select({ collection: schema.collections.name, index: schema.indexes })
      .from(schema.indexes)
      .innerJoin(schema.collections, eq(schema.collections.id, schema.indexes.collectionId))
      .innerJoin(schema.databases, eq(schema.databases.id, schema.collections.databaseId))
      .where(
        and(eq(schema.databases.connectionId, connectionId), eq(schema.databases.name, dbName))
      )
      .orderBy(sql`${schema.indexes}.rowid`)
      .all();
    const byCollection = new Map<string, CachedIndex[]>();
    for (const row of rows) {
      const index = toCachedIndex(row.index, row.collection);
      if (!index) continue;
      const list = byCollection.get(row.collection);
      if (list) list.push(index);
      else byCollection.set(row.collection, [index]);
    }
    return byCollection;
  }

  /**
   * The listing rows of one kind under one parent: each database's collections listing (by
   * database name), or each collection's indexes listing in one database (by collection name). A
   * child with no row is not in the map; it was never listed.
   */
  listingsUnder(
    connectionId: string,
    listing: 'collections' | 'indexes',
    dbName = ''
  ): Map<string, CatalogListing> {
    const table = schema.mongodbCatalogListings;
    const rows = this.db
      .select()
      .from(table)
      .where(
        listing === 'collections'
          ? and(eq(table.connectionId, connectionId), eq(table.listing, 'collections'))
          : and(
              eq(table.connectionId, connectionId),
              eq(table.listing, 'indexes'),
              eq(table.database, dbName)
            )
      )
      .all();
    return new Map(
      rows.map((row) => [
        listing === 'collections' ? row.database : row.collection,
        { state: row.state, listedAt: row.listedAt }
      ])
    );
  }
}
