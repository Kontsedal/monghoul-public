import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteSchemaDump } from '@tests/helpers/store/sqliteSchema';
import { asV1Store } from '@tests/helpers/store/v1StoreFile';

/**
 * The UPGRADE path for the legacy folder retirement, the half `schemaParity.unit.test.ts` cannot
 * see. Parity compares a FRESH database against the test helper's DDL; neither has the legacy
 * columns, so both agree whether or not the migration exists. A real user carries a database
 * that HAS them, and the only thing that removes them is the `v1-baseline` stage.
 *
 * The order is the part worth pinning. SQLite allows `ALTER TABLE ... DROP COLUMN` on a column
 * carrying a foreign key, but dropping the PARENT table first leaves the child columns pointing
 * at nothing, and every later write to those tables fails `no such table: main.sidebar_folders`.
 * So a regression that reorders the two steps is not a cosmetic one, and the third case below is
 * what catches it.
 *
 * `AppDatabase` is constructed in a CHILD process for the reason `dumpRealSchema.ts` documents:
 * it is a module-level singleton holding the log file and the paths captured at import.
 */
let dataDir: string;
let afterUpgrade: SqliteSchemaDump;
let rowsAfter: { connections: number; favorites: number; pinned: number };
let writeAfterUpgrade: string;

const dumpRealSchema = async (dir: string): Promise<SqliteSchemaDump> => {
  const proc = Bun.spawn(['bun', 'tests/helpers/store/dumpRealSchema.ts', dir], {
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const [, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);
  if (exitCode !== 0) {
    throw new Error(`dumpRealSchema.ts exited ${exitCode}: ${stderr || '(no stderr)'}`);
  }
  return JSON.parse(readFileSync(join(dir, 'schema.json'), 'utf8')) as SqliteSchemaDump;
};

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'monghoul-legacy-folders-'));

  // 1. A real, current database.
  await dumpRealSchema(dataDir);

  // 2. Put it back into the shape a pre-1.9.0 install is in: the legacy table, the three child
  //    columns, and a row in each carrying a folder assignment.
  const seeded = new Database(asV1Store(dataDir));
  seeded.exec('PRAGMA foreign_keys = ON');
  seeded.exec(`
    CREATE TABLE IF NOT EXISTS sidebar_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      section TEXT NOT NULL CHECK(section IN ('favorites', 'pinned', 'connections')),
      parent_id TEXT REFERENCES sidebar_folders(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_collapsed INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    ALTER TABLE connections ADD COLUMN folder_id TEXT REFERENCES sidebar_folders(id);
    ALTER TABLE favorite_queries ADD COLUMN folder_id TEXT REFERENCES sidebar_folders(id);
    ALTER TABLE pinned_collections ADD COLUMN folder_id TEXT REFERENCES sidebar_folders(id);
  `);
  seeded.exec(`
    INSERT INTO sidebar_folders (id, name, section, sort_order, created_at)
      VALUES ('legacy-folder', 'Group', 'connections', 0, 1);
    INSERT INTO connections (id, name, uri, sort_order, folder_id, created_at, updated_at)
      VALUES ('c1', 'Local', 'mongodb://localhost:27017', 0, 'legacy-folder', 1, 1);
    INSERT INTO favorite_queries (id, name, connection_id, code, sort_order, folder_id, created_at, updated_at)
      VALUES ('f1', 'Find', 'c1', 'db.c.find()', 0, 'legacy-folder', 1, 1);
    INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, sort_order, folder_id, created_at)
      VALUES ('p1', 'c1', 'mydb', 'users', 0, 'legacy-folder', 1);
  `);
  seeded.close();

  // 3. Reopen through AppDatabase, which copies `monghoul.db` into `monghoul-v2.db` and runs the
  //    `v1-baseline` stage there, which drops the legacy columns and then the table.
  afterUpgrade = await dumpRealSchema(dataDir);

  const upgraded = new Database(join(dataDir, 'monghoul-v2.db'));
  upgraded.exec('PRAGMA foreign_keys = ON');
  const count = (t: string) =>
    (upgraded.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  rowsAfter = {
    connections: count('connections'),
    favorites: count('favorite_queries'),
    pinned: count('pinned_collections')
  };

  // A write into each of the three tables, which is what fails if the parent table went first.
  try {
    upgraded.exec(`
      INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at)
        VALUES ('c2', 'Second', 'mongodb://localhost:27018', 1, 2, 2);
      INSERT INTO favorite_queries (id, name, connection_id, code, sort_order, created_at, updated_at)
        VALUES ('f2', 'Count', 'c2', 'db.c.countDocuments()', 1, 2, 2);
      INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, sort_order, created_at)
        VALUES ('p2', 'c2', 'mydb', 'orders', 1, 2);
    `);
    writeAfterUpgrade = 'ok';
  } catch (error) {
    writeAfterUpgrade = (error as Error).message;
  }
  upgraded.close();
}, 60_000);

afterAll(() => {
  // Best-effort, the same as `schemaParity.unit.test.ts` and `mcpAuditMigration.unit.test.ts`: this suite
  // spawns a child to build the real schema, and on Windows the child's pino can still hold
  // <dataDir>/logs/app.log for a moment after it exits. An unguarded `rmSync` turns that into
  // EBUSY and a red test that says nothing about the migration it is here to prove.
  try {
    if (dataDir && existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true });
  } catch {}
});

describe('the legacy folder migration, against a database that has the legacy shape', () => {
  it('drops folder_id from all three tables', () => {
    // Named individually rather than in a loop: which one survived is the whole diagnosis.
    expect(Object.keys(afterUpgrade.columns['connections'] ?? {})).not.toContain('folder_id');
    expect(Object.keys(afterUpgrade.columns['favorite_queries'] ?? {})).not.toContain('folder_id');
    expect(Object.keys(afterUpgrade.columns['pinned_collections'] ?? {})).not.toContain(
      'folder_id'
    );
  });

  it('drops the sidebar_folders table', () => {
    expect(Object.keys(afterUpgrade.columns)).not.toContain('sidebar_folders');
  });

  it('leaves all three tables writable, which dropping the parent table first would not', () => {
    // The failure this guards reads `no such table: main.sidebar_folders` and appears on the
    // next INSERT rather than during the migration, so nothing upstream reports it.
    expect(writeAfterUpgrade).toBe('ok');
  });

  it('keeps every row — the folder assignment already lives in sidebar_tree_nodes', () => {
    // The migration backfilled `folder_id` into `sidebar_tree_nodes.parent_id`, so the columns held
    // a second copy of something the tree already had. Dropping them loses no folder.
    expect(rowsAfter.connections).toBeGreaterThanOrEqual(1);
    expect(rowsAfter.favorites).toBe(1);
    expect(rowsAfter.pinned).toBe(1);
  });

  it('is idempotent — a second open does not fail on the already-dropped columns', async () => {
    const again = await dumpRealSchema(dataDir);

    expect(Object.keys(again.columns)).not.toContain('sidebar_folders');
    expect(Object.keys(again.columns['connections'] ?? {})).not.toContain('folder_id');
  }, 30_000);
});
