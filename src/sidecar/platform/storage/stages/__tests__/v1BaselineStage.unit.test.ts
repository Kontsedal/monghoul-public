import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { v1BaselineStage } from '@sidecar/platform/storage/stages/v1Baseline';
import { V1_DEFAULT_MCP_SCOPE_JSON } from '@sidecar/platform/storage/stages/v1BaselineShape';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import { prepareStore, V1_STORE_FILE } from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';
import { createTables, migrateSchema } from '@tests/helpers/v1Launch';

/**
 * The explicit `v1-baseline` stage against the frozen 1.14.1 launch (`tests/helpers/v1Launch.ts`):
 * on every committed v1 fixture the stage must leave what 1.14.1 leaves, check each step instead of
 * swallowing its error, and keep every row it does not own.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; tag: string; kind: 'format' | 'seeded' }[];
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: Windows may hold a file a finalizer has not released.
    }
  }
});

/** A fixture in memory, with foreign keys on afterwards, as the app opens a store. */
function load(fixture: string, extra?: (sqlite: Database) => void): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  extra?.(sqlite);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const baseline = (sqlite: Database) =>
  runStages(sqlite, {
    stages: [v1BaselineStage],
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

const detailsOf = (sqlite: Database) =>
  JSON.parse(readLedger(sqlite)?.[0]?.details ?? '{}') as Record<string, unknown>;

/** The structure without the ledger table, which only the stage's store has. */
function structureOf(sqlite: Database): Record<string, unknown> {
  const { 'table migration_ledger': _ledger, ...rest } = structure(sqlite);
  return rest;
}

describe('the v1-baseline stage against the frozen 1.14.1 launch', () => {
  for (const fixture of manifest.fixtures) {
    it(`${fixture.file} ends with the frozen 1.14.1 structure`, () => {
      const frozen = load(fixture.file);
      createTables(frozen);
      migrateSchema(frozen);
      const staged = load(fixture.file);
      expect(baseline(staged)).toEqual(['v1-baseline']);

      expect(structureOf(staged)).toEqual(structureOf(frozen));
      expect(staged.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    });
  }

  it('names that differ only in case end with the frozen 1.14.1 structure too', () => {
    // SQLite and inspection compare names without case, so 1.14.1 opened these stores.
    const withNames = (fixture: string, renames: [string, string][]) => {
      let sql = readFileSync(join(FIXTURES, fixture), 'utf8');
      for (const [from, to] of renames) {
        expect(sql.includes(from)).toBe(true);
        sql = sql.replace(from, to);
      }
      const sqlite = new Database(':memory:');
      sqlite.exec('PRAGMA foreign_keys = OFF');
      sqlite.exec(`BEGIN;\n${sql}\nCOMMIT;`);
      sqlite.exec('PRAGMA foreign_keys = ON');
      return sqlite;
    };
    const cases: [string, [string, string][]][] = [
      [
        'formats/v1.14.0.sql',
        [
          ['CREATE TABLE kv (', 'CREATE TABLE Kv ('],
          ['      last_version TEXT,', '      Last_Version TEXT,']
        ]
      ],
      [
        'formats/v1.8.2.sql',
        [['        folder_id TEXT REFERENCES', '        Folder_Id TEXT REFERENCES']]
      ]
    ];
    for (const [fixture, renames] of cases) {
      const frozen = withNames(fixture, renames);
      createTables(frozen);
      migrateSchema(frozen);
      const staged = withNames(fixture, renames);
      expect(baseline(staged)).toEqual(['v1-baseline']);
      expect({ fixture, structure: structureOf(staged) }).toEqual({
        fixture,
        structure: structureOf(frozen)
      });
      // The legacy parent table is gone, so a write that named it would fail.
      staged.exec(
        "INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at) VALUES ('c-new', 'New', 'mongodb://h', 0, 1, 1)"
      );
    }
  });

  it('a Tabs table with an old CHECK is rebuilt to the 1.14.1 tabs table', () => {
    // 1.14.1 looked the table up with case, missed `Tabs` and kept its old CHECK; the stage does not.
    const load82 = (rename: boolean) => {
      let sql = readFileSync(join(FIXTURES, 'formats/v1.8.2.sql'), 'utf8');
      if (rename) {
        expect(sql.includes('CREATE TABLE tabs (')).toBe(true);
        sql = sql.replace('CREATE TABLE tabs (', 'CREATE TABLE Tabs (');
      }
      const sqlite = new Database(':memory:');
      sqlite.exec('PRAGMA foreign_keys = OFF');
      sqlite.exec(`BEGIN;\n${sql}\nCOMMIT;`);
      sqlite.exec('PRAGMA foreign_keys = ON');
      return sqlite;
    };
    const renamed = load82(true);
    baseline(renamed);
    const plain = load82(false);
    baseline(plain);

    expect(structureOf(renamed)).toEqual(structureOf(plain));
    renamed.exec(
      "INSERT INTO tabs (id, type, title, created_at, updated_at) VALUES ('t-map', 'database-map', 'Map', 1, 1)"
    );
  });

  const DROPPED = new Set([
    'connections.execution_mode',
    'connections.folder_id',
    'favorite_queries.folder_id',
    'pinned_collections.folder_id'
  ]);

  /** Every row of every table, as the SQL literals of the given columns, sorted. */
  function rows(sqlite: Database, table: string, columns: string[]): string[] {
    const list = columns.map((column) => `quote("${column}")`).join(" || '|' || ");
    return (sqlite.query(`SELECT ${list} AS r FROM "${table}"`).all() as { r: string }[])
      .map((row) => row.r)
      .sort();
  }

  const tablesOf = (sqlite: Database) =>
    (
      sqlite
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    ).map((t) => t.name);
  const columnsOf = (sqlite: Database, table: string) =>
    (sqlite.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);

  for (const fixture of manifest.fixtures.filter((f) => f.kind === 'seeded')) {
    it(`${fixture.file}: every seeded row outside the added columns is byte-identical`, () => {
      const before = load(fixture.file);
      const after = load(fixture.file);
      baseline(after);

      let compared = 0;
      for (const table of tablesOf(before)) {
        if (table === 'sidebar_folders') continue; // dropped, with its count
        const kept = columnsOf(before, table).filter((c) => !DROPPED.has(`${table}.${c}`));
        expect({ table, rows: rows(after, table, kept) }).toEqual({
          table,
          rows: rows(before, table, kept)
        });
        compared += rows(before, table, kept).length;
      }
      expect(compared).toBeGreaterThan(20);
    });
  }
});

describe('what v1-baseline drops, stamps and records', () => {
  /** The v1.8.2 shape: legacy folders beside the tree, and the vestigial execution_mode. */
  function legacyStore(): Database {
    return load('formats/v1.8.2.sql', (sqlite) => {
      sqlite.exec(`
        ALTER TABLE connections ADD COLUMN execution_mode TEXT;
        INSERT INTO sidebar_folders (id, name, section, sort_order, created_at)
          VALUES ('legacy-folder', 'Group', 'connections', 0, 1);
        INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, created_at)
          VALUES ('legacy-folder', 'connections', 'folder', NULL, 0, 'Group', 1),
                 ('node-c1', 'connections', 'connection', 'legacy-folder', 0, NULL, 1);
        INSERT INTO connections (id, name, uri, sort_order, folder_id, execution_mode, created_at, updated_at)
          VALUES ('c1', 'Local', 'mongodb://localhost:27017', 0, 'legacy-folder', 'safe', 1, 1),
                 ('c2', 'Other', 'mongodb://localhost:27018', 1, NULL, NULL, 1, 1);
        INSERT INTO favorite_queries (id, name, connection_id, code, sort_order, folder_id, created_at, updated_at)
          VALUES ('f1', 'Find', 'c1', 'db.c.find()', 0, 'legacy-folder', 1, 1);
        INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, sort_order, folder_id, created_at)
          VALUES ('p1', 'c1', 'mydb', 'users', 0, 'legacy-folder', 1);
      `);
    });
  }

  it('drops execution_mode, folder_id and sidebar_folders and keeps the tree folders', () => {
    const sqlite = legacyStore();
    baseline(sqlite);

    const columns = (table: string) =>
      (sqlite.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    expect(columns('connections')).not.toContain('execution_mode');
    for (const table of ['connections', 'favorite_queries', 'pinned_collections']) {
      expect({ table, folderId: columns(table).includes('folder_id') }).toEqual({
        table,
        folderId: false
      });
    }
    expect(
      sqlite.query("SELECT 1 FROM sqlite_master WHERE name = 'sidebar_folders'").get()
    ).toBeNull();
    expect(
      sqlite.query('SELECT id, node_type, parent_id FROM sidebar_tree_nodes ORDER BY id').all()
    ).toEqual([
      { id: 'legacy-folder', node_type: 'folder', parent_id: null },
      { id: 'node-c1', node_type: 'connection', parent_id: 'legacy-folder' }
    ]);
    // Every row stays, and the three tables take writes, which a parent dropped first would break.
    expect(sqlite.query('SELECT count(*) AS n FROM connections').get()).toEqual({ n: 2 });
    sqlite.exec(`
      INSERT INTO favorite_queries (id, name, connection_id, code, sort_order, created_at, updated_at)
        VALUES ('f2', 'Count', 'c2', 'db.c.countDocuments()', 1, 2, 2);
      INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, sort_order, created_at)
        VALUES ('p2', 'c2', 'mydb', 'orders', 1, 2);
    `);
  });

  it('records the non-null counts of the dropped columns', () => {
    const sqlite = legacyStore();
    baseline(sqlite);
    expect(detailsOf(sqlite)['dropped']).toEqual({
      'connections.execution_mode': 1,
      'connections.folder_id': 1,
      'favorite_queries.folder_id': 1,
      'pinned_collections.folder_id': 1,
      sidebar_folders: 1
    });
  });

  it('stamps an absent MCP scope once and leaves a chosen one alone', () => {
    const stamped = load('formats/v1.14.0.sql', (sqlite) =>
      sqlite.exec(
        "INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at) VALUES (1, 1, 't', 0, 27320, NULL, 0)"
      )
    );
    baseline(stamped);
    expect(stamped.query('SELECT scope FROM mcp_settings').get()).toEqual({
      scope: V1_DEFAULT_MCP_SCOPE_JSON
    });
    expect(detailsOf(stamped)['stampedMcpScopes']).toBe(1);
    expect(baseline(stamped)).toEqual([]);

    const chosen = '{"mode":"selected","connections":[{"connectionId":"c1"}]}';
    const kept = load('formats/v1.14.0.sql', (sqlite) =>
      sqlite
        .query(
          "INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, scope, updated_at) VALUES (1, 1, 't', 0, 27320, ?, 0)"
        )
        .run(chosen)
    );
    baseline(kept);
    expect(kept.query('SELECT scope FROM mcp_settings').get()).toEqual({ scope: chosen });
    expect(detailsOf(kept)['stampedMcpScopes']).toBeUndefined();
  });

  it('runs once', () => {
    const sqlite = load('seeded/v1.4.19-plaintext.sql');
    expect(baseline(sqlite)).toEqual(['v1-baseline']);
    const after = structure(sqlite);
    const changes = (sqlite.query('SELECT total_changes() AS n').get() as { n: number }).n;

    expect(baseline(sqlite)).toEqual([]);
    expect(structure(sqlite)).toEqual(after);
    expect((sqlite.query('SELECT total_changes() AS n').get() as { n: number }).n).toBe(changes);
  });
});

describe('a v1-baseline that fails', () => {
  it('a failure injected in the tabs rebuild rolls back the whole stage and keeps the backup', () => {
    // A tabs row the 1.14.1 CHECK refuses, written past the CHECK: the copy into the rebuilt
    // table fails after the stage created tables and added columns.
    const dir = mkdtempSync(join(tmpdir(), 'v1-baseline-fails-'));
    dirs.push(dir);
    const v1 = join(dir, V1_STORE_FILE);
    const writer = new Database(v1);
    writer.exec('PRAGMA foreign_keys = OFF');
    writer.exec(
      `BEGIN;\n${readFileSync(join(FIXTURES, 'seeded/v1.4.19-plaintext.sql'), 'utf8')}\nCOMMIT;`
    );
    writer.exec('PRAGMA ignore_check_constraints = ON');
    writer.exec(
      "INSERT INTO tabs (id, type, title, created_at, updated_at) VALUES ('t-bad', 'bogus', 'bad', 1, 1)"
    );
    writer.close();
    const v1Hash = createHash('sha256').update(readFileSync(v1)).digest('hex');

    const plan = prepareStore(dir, { stages: [v1BaselineStage], appVersion: '2.0.0-test' });
    const sqlite = new Database(plan.dbPath);
    const before = structure(sqlite);
    sqlite.exec('PRAGMA foreign_keys = ON');
    let stop: StoreStartupError | null = null;
    try {
      upgradeStore(sqlite, {
        stages: [v1BaselineStage],
        appVersion: '2.0.0-test',
        dataDir: dir,
        plan
      });
    } catch (error) {
      stop = error as StoreStartupError;
    }

    expect([stop?.code, stop?.backupFile]).toEqual(['STORE_STAGE_FAILED', V1_STORE_FILE]);
    expect(stop?.message).toContain('Migration stage v1-baseline failed');
    // Nothing of the stage stayed: no created table, no added column, no ledger.
    expect(structure(sqlite)).toEqual(before);
    expect(readLedger(sqlite)).toBeNull();
    expect(sqlite.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    sqlite.close();
    expect(createHash('sha256').update(readFileSync(v1)).digest('hex')).toBe(v1Hash);
  });
});
