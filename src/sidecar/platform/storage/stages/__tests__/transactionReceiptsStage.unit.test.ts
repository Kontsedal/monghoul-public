import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { transactionReceiptsStage } from '@sidecar/platform/storage/stages/transactionReceipts';

/**
 * The stage `sc09-transaction-receipts`: a write receipt gets `in_transaction`, 0 for every receipt
 * a store already holds, and the column refuses a value other than 0 or 1.
 */

/** A store as it was before the stage: the head schema without the new column. */
function before(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  sqlite.exec('ALTER TABLE provider_write_receipts DROP COLUMN in_transaction');
  return sqlite;
}

const receipt = (sqlite: Database, id: string) =>
  sqlite
    .query(
      `INSERT INTO provider_write_receipts (operation_id, provider_id, request_digest,
         submitted_digest, requester_id, target_connection_id, config_revision, target_database,
         origin, phase, created_at, updated_at)
       VALUES (?, 'postgresql', 'd', 's', 'user', 'pg1', 1, 'shop', 'user', 'executing', 1, 1)`
    )
    .run(id);

describe('the stage sc09-transaction-receipts', () => {
  it('adds the column as 0 for every receipt, and counts them', () => {
    const sqlite = before();
    receipt(sqlite, 'a');
    receipt(sqlite, 'b');
    expect(transactionReceiptsStage.apply(sqlite)).toEqual({ receipts: 2 });
    const rows = sqlite
      .query('SELECT operation_id, in_transaction FROM provider_write_receipts ORDER BY 1')
      .all();
    expect(rows).toEqual([
      { operation_id: 'a', in_transaction: 0 },
      { operation_id: 'b', in_transaction: 0 }
    ]);
    expect(() =>
      sqlite.exec("UPDATE provider_write_receipts SET in_transaction = 2 WHERE operation_id = 'a'")
    ).toThrow();
  });
});
