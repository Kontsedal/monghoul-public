/**
 * Stage 16, `p04-write-receipt-indexes`: the indexes of the write receipts.
 *
 * A restart reads the receipts a write never finished, so the first index holds only the
 * unfinished phases. The target index serves a lookup by profile and database, and the
 * `connection_id` index serves the `ON DELETE SET NULL` of a profile delete. The table comes from
 * `p01-provider-catalog` and stays as it is. The DDL is copied here, so this body never changes
 * after it lands.
 */
import type { MigrationStage } from './stage';

export const writeReceiptIndexesStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'p04-write-receipt-indexes',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec(`
      CREATE INDEX idx_provider_write_receipts_unfinished ON provider_write_receipts(updated_at)
        WHERE phase IN ('registered', 'executing', 'commit-pending');
      CREATE INDEX idx_provider_write_receipts_target ON provider_write_receipts(target_connection_id, target_database, created_at);
      CREATE INDEX idx_provider_write_receipts_connection ON provider_write_receipts(connection_id);
    `);
    return { indexes: 3 };
  }
};
