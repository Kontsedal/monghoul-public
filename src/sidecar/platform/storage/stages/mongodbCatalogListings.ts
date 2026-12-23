/**
 * Stage 5, `m04-mongodb-catalog-listings`: the catalog cache records which listings it holds.
 *
 * A row of `mongodb_catalog_listings` records one complete, successful listing: a profile's
 * databases, a database's collections or a collection's indexes. No row means the parent was never
 * listed, so its empty list is not yet known to be empty. `stale` rows show and are refreshed;
 * `unverified` rows (the profile's server identity changed) do not show until a refresh succeeds.
 *
 * A v1 store has no record of what it listed. The stage gives each parent that has cached child
 * rows a `stale` row, with `listed_at` the newest `updated_at` of those rows, so a v1 cache shows
 * at once and refreshes, as in v1. A parent with no cached child rows gets no row, so it loads on
 * expand, as v1 did after a restart. The cache rows themselves do not change.
 *
 * A v1 store can hold cache rows whose connection is gone (the upgrade keeps foreign key violations).
 * Such a row stays and gets no listing row, because the listing's foreign key needs the
 * connection.
 */
import type { MigrationStage } from './stage';

export const mongodbCatalogListingsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm04-mongodb-catalog-listings',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec(`
      CREATE TABLE mongodb_catalog_listings (
        connection_id TEXT NOT NULL,
        listing TEXT NOT NULL CHECK (listing IN ('databases', 'collections', 'indexes')),
        database TEXT NOT NULL DEFAULT '',
        collection TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL CHECK (state IN ('complete', 'stale', 'unverified')),
        listed_at INTEGER NOT NULL,
        PRIMARY KEY (connection_id, listing, database, collection),
        FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
      )
    `);
    // `updated_at` is in seconds (Drizzle's timestamp mode); `listed_at` is in ms.
    const databases = sqlite
      .query(
        `INSERT INTO mongodb_catalog_listings (connection_id, listing, state, listed_at)
         SELECT d.connection_id, 'databases', 'stale', MAX(d.updated_at) * 1000
         FROM databases d JOIN connections k ON k.id = d.connection_id
         GROUP BY d.connection_id`
      )
      .run().changes;
    const collections = sqlite
      .query(
        `INSERT INTO mongodb_catalog_listings (connection_id, listing, database, state, listed_at)
         SELECT d.connection_id, 'collections', d.name, 'stale', MAX(c.updated_at) * 1000
         FROM collections c
         JOIN databases d ON d.id = c.database_id
         JOIN connections k ON k.id = d.connection_id
         GROUP BY d.id`
      )
      .run().changes;
    const indexes = sqlite
      .query(
        `INSERT INTO mongodb_catalog_listings
           (connection_id, listing, database, collection, state, listed_at)
         SELECT d.connection_id, 'indexes', d.name, c.name, 'stale', MAX(i.updated_at) * 1000
         FROM indexes i
         JOIN collections c ON c.id = i.collection_id
         JOIN databases d ON d.id = c.database_id
         JOIN connections k ON k.id = d.connection_id
         GROUP BY c.id`
      )
      .run().changes;
    return { databases, collections, indexes };
  }
};
