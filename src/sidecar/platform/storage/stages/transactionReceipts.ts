/**
 * Stage 19, `sc09-transaction-receipts`: a write receipt says whether it covers a whole
 * transaction of several statements.
 *
 * A script in one transaction has one receipt for all of its statements. When the sidecar stops
 * while such a receipt is `executing`, no COMMIT was sent and none can be sent any more, so the
 * server rolled the transaction back; the restart settles it as `rolled-back`, not as `unknown`.
 * The column is `NOT NULL DEFAULT 0`, so every existing receipt reads as a single write and no
 * row is rewritten. The ledger row counts the receipts, never a value.
 */
import type { MigrationStage } from './stage';

export const transactionReceiptsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'sc09-transaction-receipts',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec(
      `ALTER TABLE provider_write_receipts
       ADD COLUMN in_transaction INTEGER NOT NULL DEFAULT 0 CHECK (in_transaction IN (0, 1))`
    );
    const row = sqlite
      .query('SELECT count(*) AS n, sum(in_transaction) AS t FROM provider_write_receipts')
      .get() as { n: number; t: number | null };
    if ((row.t ?? 0) !== 0) throw new Error('A receipt reads as a transaction after the stage');
    return { receipts: row.n };
  }
};
