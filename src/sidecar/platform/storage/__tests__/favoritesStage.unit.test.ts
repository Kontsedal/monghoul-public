import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import {
  assertFavoriteIdentities,
  favoritesSetNullStage
} from '@sidecar/platform/storage/stages/favoritesSetNull';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { BACKUP_DIR } from '@sidecar/platform/storage/storeBackup';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  markStoreServed,
  prepareStore,
  V1_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m01-favorites-set-null` on the v1 fixtures: `favorite_queries` is rebuilt with `ON
 * DELETE SET NULL` and a provider column, and every favorite, tab link and sidebar node survives
 * it.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = favoritesSetNullStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
/** The stages before this one, which a store has run when this stage starts. */
const EARLIER = STAGES.slice(0, INDEX);
/** The stages up to this one. The cases stop here, so a later stage cannot change what they see. */
const THROUGH = STAGES.slice(0, INDEX + 1);
const APP_VERSION = '2.0.0-test';

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const run = (sqlite: Database, stages: readonly MigrationStage[] = THROUGH) =>
  runStages(sqlite, {
    stages,
    appVersion: APP_VERSION,
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

/** A fixture that has run every stage before this one. */
function beforeStage(fixture: string): Database {
  const sqlite = load(fixture);
  run(sqlite, EARLIER);
  return sqlite;
}

/** A row as SQLite returns it; the named fields are the ones the cases read. */
type Row = Record<string, unknown> & {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  favorite?: unknown;
  connection_id?: unknown;
};
const all = (sqlite: Database, sql: string) => sqlite.query(sql).all() as Row[];
const favorites = (sqlite: Database) =>
  all(sqlite, 'SELECT rowid AS _rowid, * FROM favorite_queries ORDER BY id');
const withoutProvider = (rows: Row[]) => rows.map(({ provider_id: _p, ...rest }) => rest);
const indexes = (sqlite: Database) =>
  all(
    sqlite,
    "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'favorite_queries' ORDER BY name"
  );
const foreignKeys = (sqlite: Database, table: string) =>
  all(sqlite, `PRAGMA foreign_key_list(${table})`).map(
    ({ table: parent, from, to, on_delete }) => ({
      parent,
      from,
      to,
      on_delete
    })
  );
const details = (sqlite: Database) =>
  JSON.parse(readLedger(sqlite)?.find((row) => row.stageId === STAGE_ID)?.details ?? '{}');

function stopOf(action: () => unknown): StoreStartupError {
  try {
    action();
  } catch (error) {
    return error as StoreStartupError;
  }
  throw new Error('the start did not stop');
}

/** Puts a favorite whose connection_id names no connection into a store, as v1 could. */
function addDangling(sqlite: Database, id: string, type = 'query'): void {
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite
    .query(
      `INSERT INTO favorite_queries (id, type, name, connection_id, db_name, code, sort_order, created_at, updated_at)
       VALUES (?, ?, 'Orphan', 'gone-connection', 'shop', 'db.x.find()', 9, 1, 1)`
    )
    .run(id, type);
  sqlite.exec('PRAGMA foreign_keys = ON');
}

describe('m01-favorites-set-null on the v1 fixtures', () => {
  it('the stage comes after the identity stage and rebuilds favorite_queries only', () => {
    expect(INDEX).toBeGreaterThan(STAGES.findIndex((s) => s.id === 'm01-connections-identity'));
    expect(favoritesSetNullStage.rebuilds(new Database(':memory:'))).toEqual(['favorite_queries']);
    expect(favoritesSetNullStage.drops).toEqual({ columns: [], tables: [] });
  });

  for (const fixture of ALL) {
    it(`${fixture}: rebuilds with SET NULL and keeps every row, value and index`, () => {
      const sqlite = beforeStage(fixture);
      const rows = favorites(sqlite);
      const indexesBefore = indexes(sqlite);
      expect(foreignKeys(sqlite, 'favorite_queries')).toEqual([
        { parent: 'connections', from: 'connection_id', to: 'id', on_delete: 'CASCADE' }
      ]);

      expect(run(sqlite)).toEqual([STAGE_ID]);

      expect(foreignKeys(sqlite, 'favorite_queries')).toEqual([
        { parent: 'connections', from: 'connection_id', to: 'id', on_delete: 'SET NULL' }
      ]);
      // Every row keeps its rowid and every value; the stage only adds provider_id.
      expect(withoutProvider(favorites(sqlite))).toEqual(rows);
      expect(indexes(sqlite).map((index) => index.name)).toEqual(
        indexesBefore.map((index) => index.name)
      );
      expect(details(sqlite)).toEqual({
        favorites: rows.length,
        markdown: rows.filter((row) => row.type === 'markdown').length,
        danglingConnectionIds: 0
      });
    });
  }

  for (const fixture of SEEDED) {
    it(`${fixture}: backfills mongodb for a query favorite and NULL for markdown`, () => {
      const sqlite = beforeStage(fixture);
      run(sqlite);

      const rows = all(sqlite, 'SELECT type, provider_id FROM favorite_queries ORDER BY type');
      expect(rows).toEqual([
        { type: 'markdown', provider_id: null },
        { type: 'query', provider_id: 'mongodb' }
      ]);
    });

    it(`${fixture}: profiles and their secret envelopes stay byte-identical`, () => {
      const sqlite = beforeStage(fixture);
      const profiles = 'SELECT rowid AS _rowid, * FROM connections ORDER BY id';
      const before = all(sqlite, profiles);
      expect(before.length).toBeGreaterThan(0);

      run(sqlite);

      expect(all(sqlite, profiles)).toEqual(before);
    });

    it(`${fixture}: tabs.favorite_id and the sidebar favorite nodes still resolve`, () => {
      const sqlite = beforeStage(fixture);
      const links = `SELECT t.id, f.id AS favorite FROM tabs t
        LEFT JOIN favorite_queries f ON f.id = t.favorite_id
        WHERE t.favorite_id IS NOT NULL ORDER BY t.id`;
      const nodes = `SELECT n.id, f.id AS favorite FROM sidebar_tree_nodes n
        LEFT JOIN favorite_queries f ON f.id = n.item_id
        WHERE n.node_type = 'favorite_query' ORDER BY n.id`;
      const tabsBefore = all(sqlite, links);
      const nodesBefore = all(sqlite, nodes);
      expect(tabsBefore.length).toBeGreaterThan(0);
      expect(nodesBefore.length).toBeGreaterThan(0);

      run(sqlite);

      expect(all(sqlite, links)).toEqual(tabsBefore);
      expect(all(sqlite, nodes)).toEqual(nodesBefore);
      for (const row of [...tabsBefore, ...nodesBefore]) expect(row.favorite).not.toBeNull();
    });
  }

  it('maps a dangling connection_id to NULL and records the count', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    addDangling(sqlite, 'orphan-query');
    addDangling(sqlite, 'orphan-notes', 'markdown');
    const kept = withoutProvider(favorites(sqlite)).filter(
      (row) => !String(row.id).startsWith('orphan-')
    );

    run(sqlite);

    expect(
      all(
        sqlite,
        "SELECT id, connection_id, provider_id FROM favorite_queries WHERE id LIKE 'orphan-%' ORDER BY id"
      )
    ).toEqual([
      { id: 'orphan-notes', connection_id: null, provider_id: null },
      { id: 'orphan-query', connection_id: null, provider_id: 'mongodb' }
    ]);
    // The other favorites keep their connection.
    expect(
      withoutProvider(favorites(sqlite)).filter((row) => !String(row.id).startsWith('orphan-'))
    ).toEqual(kept);
    // The stage repaired both rows, so the ledger reports no violation it kept.
    expect(details(sqlite)).toEqual({ favorites: 4, markdown: 2, danglingConnectionIds: 2 });
    expect(all(sqlite, 'PRAGMA foreign_key_check(favorite_queries)')).toEqual([]);
  });

  it('keeps a query favorite that already has no connection, as mongodb', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    sqlite.exec(
      `INSERT INTO favorite_queries
         (id, type, name, connection_id, code, description, last_used_at, created_at, updated_at)
       VALUES ('loose-query', 'query', 'Loose', NULL, 'db.x.find()', 'kept text', 1791374800, 1, 1)`
    );

    run(sqlite);

    expect(
      all(
        sqlite,
        "SELECT connection_id, provider_id FROM favorite_queries WHERE id = 'loose-query'"
      )
    ).toEqual([{ connection_id: null, provider_id: 'mongodb' }]);
    // No seeded favorite has a description or a last use, so this row checks that they survive.
    expect(
      all(sqlite, "SELECT description, last_used_at FROM favorite_queries WHERE id = 'loose-query'")
    ).toEqual([{ description: 'kept text', last_used_at: 1791374800 }]);
    expect(details(sqlite).danglingConnectionIds).toBe(0);
  });

  it('after the stage, deleting a connection keeps its favorites with no connection', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const owner = all(
      sqlite,
      "SELECT connection_id FROM favorite_queries WHERE type = 'query' AND connection_id IS NOT NULL"
    )[0]?.connection_id as string;
    const pinned = `SELECT count(*) AS n FROM pinned_collections WHERE connection_id = '${owner}'`;
    expect(all(sqlite, pinned)).not.toEqual([{ n: 0 }]);

    sqlite.query('DELETE FROM connections WHERE id = ?').run(owner);

    expect(
      all(sqlite, "SELECT id, connection_id FROM favorite_queries WHERE type = 'query'")
    ).toEqual([{ id: 'fixture-fav-orders', connection_id: null }]);
    // The other children of the connection still go with it.
    expect(all(sqlite, pinned)).toEqual([{ n: 0 }]);
  });

  it('nothing cascades from favorite_queries: no table references it', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const tables = all(
      sqlite,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).map((row) => row.name as string);

    const referencing = tables.filter((table) =>
      foreignKeys(sqlite, table).some((key) => key.parent === 'favorite_queries')
    );
    expect(referencing).toEqual([]);
  });

  it('runs once: a second start applies nothing and changes no favorite', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const after = favorites(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(favorites(sqlite)).toEqual(after);
  });
});

describe('a failure in m01-favorites-set-null', () => {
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

  /** The stage, then a throw: the copy and the swap are done when the stage fails. */
  const failsAfterCopy: MigrationStage = {
    ...favoritesSetNullStage,
    apply(sqlite) {
      favoritesSetNullStage.apply(sqlite);
      throw new Error('injected after the copy');
    }
  };
  const failing = [...EARLIER, failsAfterCopy, ...STAGES.slice(INDEX + 1)];

  function start(dir: string, stages: readonly MigrationStage[]): string[] {
    const plan = prepareStore(dir, { stages, appVersion: APP_VERSION });
    const sqlite = new Database(plan.dbPath);
    try {
      sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
      const applied = upgradeStore(sqlite, { stages, appVersion: APP_VERSION, dataDir: dir, plan });
      markStoreServed(sqlite);
      return applied;
    } finally {
      sqlite.close();
    }
  }

  it('a failure after the copy rolls back to the CASCADE table and keeps the backup', () => {
    // A served v2 store that has run the stages before this one, as a 2.0 build left it.
    const dir = mkdtempSync(join(tmpdir(), 'favorites-stage-'));
    dirs.push(dir);
    const v1 = new Database(join(dir, V1_STORE_FILE));
    v1.exec('PRAGMA foreign_keys = OFF');
    v1.exec(`BEGIN;\n${readFileSync(join(FIXTURES, SEEDED[0] as string), 'utf8')}\nCOMMIT;`);
    v1.close();
    start(dir, EARLIER);
    const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
    const store = new Database(plan.dbPath, { readonly: true });
    const rows = favorites(store);
    store.close();
    const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    const v1Hash = hashOf(join(dir, V1_STORE_FILE));

    const stop = stopOf(() => start(dir, failing));

    expect(stop.code).toBe('STORE_STAGE_FAILED');
    expect(stop.message).toContain(`${STAGE_ID} failed and changed nothing`);
    const backups = readdirSync(join(dir, BACKUP_DIR));
    expect(backups.length).toBe(1);
    expect(stop.backupFile).toBe(`${BACKUP_DIR}/${backups[0]}`);
    const after = new Database(plan.dbPath, { readonly: true });
    try {
      expect(foreignKeys(after, 'favorite_queries')[0]?.on_delete).toBe('CASCADE');
      expect(favorites(after)).toEqual(rows);
      expect(readLedger(after)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
    } finally {
      after.close();
    }
    // The backup holds the store before the run: the earlier stages and the CASCADE table.
    const backup = new Database(join(dir, BACKUP_DIR, backups[0] as string), { readonly: true });
    try {
      expect(readLedger(backup)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
      expect(favorites(backup)).toEqual(rows);
    } finally {
      backup.close();
    }
    // monghoul.db is never written.
    expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
  });
});

describe('the favorite identity check', () => {
  function table(): Database {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE connections (id TEXT PRIMARY KEY);
      CREATE TABLE favorite_queries (id TEXT, type TEXT, connection_id TEXT, provider_id TEXT);
      INSERT INTO connections VALUES ('secret-conn');
      INSERT INTO favorite_queries VALUES ('q1', 'query', 'secret-conn', 'mongodb');
      INSERT INTO favorite_queries VALUES ('q2', 'query', NULL, 'mongodb');
      INSERT INTO favorite_queries VALUES ('m1', 'markdown', NULL, NULL);
    `);
    return sqlite;
  }

  const messageOf = (sqlite: Database) => {
    try {
      assertFavoriteIdentities(sqlite);
    } catch (error) {
      return (error as Error).message;
    }
    return null;
  };

  it('passes a mongodb query favorite, with or without a connection, and a markdown one', () => {
    expect(assertFavoriteIdentities(table())).toBe(3);
  });

  it('refuses each undecodable form and names counts, never a row', () => {
    for (const row of [
      "('bad', 'markdown', NULL, 'mongodb')",
      "('bad', 'query', NULL, NULL)",
      "('bad', 'query', NULL, 'test-kv')",
      "('bad', 'query', 'secret-gone', 'mongodb')"
    ]) {
      const sqlite = table();
      sqlite.exec(`INSERT INTO favorite_queries VALUES ${row}`);
      expect(messageOf(sqlite)).toBe('1 of 4 favorites did not decode after the rebuild');
    }
  });
});
