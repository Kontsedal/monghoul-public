/**
 * Stage 20, `sa06-catalog-page-order`: an index of the cached catalog rows in the listing's
 * order.
 *
 * A cached page reads one scope in the order name, kind, OID, after the last row of the page
 * before. `idx_provider_resources_parent` starts with the kind, so without this index each page
 * sorts the rest of the scope in a temporary B-tree: 37 to 59 ms a page for a schema of 50 000
 * objects. This index holds the listing's order, the OID as the same expression
 * `readPage` sorts by, so a page reads its rows in the index and stops at the limit. The table
 * stays as it is. The DDL is copied here, so this body never changes after it lands.
 */
import type { MigrationStage } from './stage';

export const catalogPageOrderStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'sa06-catalog-page-order',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec(`
      CREATE INDEX idx_provider_resources_order ON provider_resources(connection_id, parent_key, name, kind,
        CAST(json_extract(metadata, '$.oid') AS INTEGER));
    `);
    return { indexes: 1 };
  }
};
