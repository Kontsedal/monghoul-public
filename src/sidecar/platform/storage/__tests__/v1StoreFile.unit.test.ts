import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { inspectV1Store } from '@sidecar/platform/storage/storeInspection';
import { asV1Store } from '@tests/helpers/store/v1StoreFile';

/**
 * The test helper that turns a booted v2 store back into a v1 file (`asV1Store`). A booted store
 * can hold rows v1 cannot: a log row with no type or no duration. The helper drops them, gives
 * back v1's NOT NULL, and the file it leaves passes inspection.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('asV1Store', () => {
  it('drops the log rows v1 cannot hold and gives back the NOT NULL columns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'as-v1-store-'));
    dirs.push(dir);
    const store = new Database(join(dir, 'monghoul-v2.db'));
    createTables(store);
    store.exec(`
      INSERT INTO operation_logs (id, operation_type, duration_ms, status, created_at)
        VALUES ('legacy', 'query', 5, 'success', 1);
      INSERT INTO operation_logs (id, operation_type, duration_ms, status, created_at, operation_id, activity_version)
        VALUES ('active', 'query', NULL, 'running', 2, 'op-a', 1),
               ('activity', NULL, 7, 'success', 3, 'op-b', 1);
      INSERT INTO operation_log_steps (operation_id, sequence, phase, started_at) VALUES ('op-a', 1, 'tcp', 1);
    `);
    store.close();

    const file = asV1Store(dir);

    const v1 = new Database(file, { readonly: true });
    try {
      expect(v1.query('SELECT id FROM operation_logs').all()).toEqual([{ id: 'legacy' }]);
      const notNull = Object.fromEntries(
        (
          v1.query('PRAGMA table_info(operation_logs)').all() as { name: string; notnull: number }[]
        ).map((column) => [column.name, column.notnull])
      );
      expect(notNull).toMatchObject({ operation_type: 1, duration_ms: 1 });
      expect(notNull['operation_id']).toBeUndefined();
      expect(
        v1.query("SELECT name FROM sqlite_master WHERE name = 'operation_log_steps'").all()
      ).toEqual([]);
      expect(() => inspectV1Store(v1, STAGES)).not.toThrow();
    } finally {
      v1.close();
    }
  });
});
