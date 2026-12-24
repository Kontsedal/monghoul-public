import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TAB_TYPES } from '@shared/tabTypes';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { savedWorkVariantsStage } from '@sidecar/platform/storage/stages/savedWorkVariants';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { BACKUP_DIR } from '@sidecar/platform/storage/storeBackup';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  markStoreServed,
  prepareStore,
  V1_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { STORAGE_ONLY_TAB_TYPES } from '@sidecar/platform/storage/tabsTable';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';

/**
 * The stage `p01-saved-work-variants` on the v1 fixtures: two favorite columns, a `provider-query`
 * tab kind and a `pinned_resource` node kind, with every favorite, tab, child row, node, parent
 * link and index kept.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = savedWorkVariantsStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);
const APP_VERSION = '2.1.0-test';
/** The tab kinds a later stage adds, after `provider-query`. */
const LATER_TAB_TYPES: readonly string[] = ['redis'];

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

function beforeStage(fixture: string): Database {
  const sqlite = load(fixture);
  run(sqlite, EARLIER);
  return sqlite;
}

type Row = Record<string, unknown>;
const all = (sqlite: Database, sql: string) => sqlite.query(sql).all() as Row[];
const rows = (sqlite: Database, table: string) =>
  all(sqlite, `SELECT rowid AS _rowid, * FROM ${table} ORDER BY rowid`);
/** Everything the stage must keep: the rows of each touched table and of the tabs' children. */
function kept(sqlite: Database): Record<string, Row[]> {
  return Object.fromEntries(
    ['tabs', 'tab_results', 'detached_windows', 'sidebar_tree_nodes', 'favorite_queries'].map(
      (table) => [table, rows(sqlite, table)]
    )
  );
}
const withoutNewFavoriteColumns = (state: Record<string, Row[]>): Record<string, Row[]> => ({
  ...state,
  favorite_queries: (state['favorite_queries'] ?? []).map(
    ({ provider_request: _r, provider_view_state: _v, ...rest }) => rest
  )
});
const indexesOf = (sqlite: Database) =>
  all(
    sqlite,
    "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('tabs', 'sidebar_tree_nodes', 'favorite_queries') ORDER BY name"
  );
const details = (sqlite: Database) =>
  JSON.parse(readLedger(sqlite)?.find((row) => row.stageId === STAGE_ID)?.details ?? '{}');
const fails = (sqlite: Database, sql: string) => {
  try {
    sqlite.exec(sql);
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

function stopOf(action: () => unknown): StoreStartupError {
  try {
    action();
  } catch (error) {
    return error as StoreStartupError;
  }
  throw new Error('the start did not stop');
}

describe('p01-saved-work-variants on the v1 fixtures', () => {
  it('follows the catalog stage and rebuilds the tabs and the sidebar nodes', () => {
    expect(STAGES[INDEX - 1]?.id).toBe('p01-provider-catalog');
    expect(savedWorkVariantsStage.rebuilds(new Database(':memory:'))).toEqual([
      'tabs',
      'sidebar_tree_nodes'
    ]);
    expect(savedWorkVariantsStage.drops).toEqual({ columns: [], tables: [] });
  });

  for (const fixture of ALL) {
    it(`${fixture}: keeps every favorite, tab, child row, node and index`, () => {
      const sqlite = beforeStage(fixture);
      const before = kept(sqlite);
      const indexes = indexesOf(sqlite);

      expect(run(sqlite)).toEqual([STAGE_ID]);

      expect(withoutNewFavoriteColumns(kept(sqlite))).toEqual(before);
      expect(
        all(
          sqlite,
          'SELECT count(*) AS n FROM favorite_queries WHERE provider_request IS NOT NULL OR provider_view_state IS NOT NULL'
        )
      ).toEqual([{ n: 0 }]);
      expect(indexesOf(sqlite)).toEqual(indexes);
      expect(all(sqlite, 'PRAGMA foreign_key_check')).toEqual([]);
      expect(details(sqlite)).toEqual({
        favorites: before['favorite_queries']?.length,
        tabs: before['tabs']?.length,
        sidebarNodes: before['sidebar_tree_nodes']?.length
      });
    });
  }

  it('the three tables equal the head schema', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const head = new Database(':memory:');
    createTables(head);
    const upgraded = structure(sqlite);
    const fresh = structure(head);
    const nodes = 'table sidebar_tree_nodes';
    expect({ key: nodes, shape: upgraded[nodes] }).toEqual({ key: nodes, shape: fresh[nodes] });
    // Later stages change tabs and favorites again, so those two equal the head after them.
    run(sqlite, STAGES);
    for (const key of ['table tabs', 'table favorite_queries']) {
      expect({ key, shape: structure(sqlite)[key] }).toEqual({ key, shape: fresh[key] });
    }
  });

  for (const fixture of SEEDED) {
    it(`${fixture}: the CHECKs take the new kinds and refuse an unknown one`, () => {
      const sqlite = beforeStage(fixture);
      const tab = all(sqlite, 'SELECT id FROM tabs LIMIT 1')[0]?.['id'] as string;
      const node = all(sqlite, 'SELECT id FROM sidebar_tree_nodes LIMIT 1')[0]?.['id'] as string;
      expect(
        fails(sqlite, `UPDATE tabs SET type = 'provider-query' WHERE id = '${tab}'`)
      ).not.toBeNull();

      run(sqlite);

      expect(
        fails(sqlite, `UPDATE tabs SET type = 'provider-query' WHERE id = '${tab}'`)
      ).toBeNull();
      expect(
        fails(sqlite, `UPDATE tabs SET type = 'sql-query' WHERE id = '${tab}'`)
      ).not.toBeNull();
      expect(
        fails(
          sqlite,
          `UPDATE sidebar_tree_nodes SET node_type = 'pinned_resource' WHERE id = '${node}'`
        )
      ).toBeNull();
      expect(
        fails(
          sqlite,
          `UPDATE sidebar_tree_nodes SET node_type = 'pinned_table' WHERE id = '${node}'`
        )
      ).not.toBeNull();
      for (const type of TAB_TYPES) {
        const result = fails(sqlite, `UPDATE tabs SET type = '${type}' WHERE id = '${tab}'`);
        if (LATER_TAB_TYPES.includes(type)) expect(result).not.toBeNull();
        else expect(result).toBeNull();
      }
    });

    it(`${fixture}: a deleted tab still takes its result and window, a deleted folder its nodes`, () => {
      const sqlite = beforeStage(fixture);
      run(sqlite);
      const detached = all(sqlite, 'SELECT tab_id FROM detached_windows')[0]?.['tab_id'] as string;
      expect(detached).toBeDefined();

      sqlite.query('DELETE FROM tabs WHERE id = ?').run(detached);

      expect(all(sqlite, `SELECT 1 FROM detached_windows WHERE tab_id = '${detached}'`)).toEqual(
        []
      );
      const parent = all(
        sqlite,
        'SELECT parent_id FROM sidebar_tree_nodes WHERE parent_id IS NOT NULL'
      )[0]?.['parent_id'] as string;
      expect(parent).toBeDefined();
      sqlite.query('DELETE FROM sidebar_tree_nodes WHERE id = ?').run(parent);
      expect(all(sqlite, `SELECT 1 FROM sidebar_tree_nodes WHERE parent_id = '${parent}'`)).toEqual(
        []
      );
    });
  }

  it('no tab kind is both in TAB_TYPES and storage-only', () => {
    expect(
      (STORAGE_ONLY_TAB_TYPES as readonly string[]).filter((type) =>
        (TAB_TYPES as readonly string[]).includes(type)
      )
    ).toEqual([]);
    expect(STORAGE_ONLY_TAB_TYPES).toEqual([]);
    // Last of this stage's kinds, so the stage's CHECK text is a prefix of the head's. Only the
    // kinds of later stages follow it.
    const after: readonly string[] = TAB_TYPES.slice(TAB_TYPES.indexOf('provider-query') + 1);
    expect(after).toEqual(LATER_TAB_TYPES);
  });

  it('carries a tabs column a 2.0 store holds, and names it', () => {
    // No v1 file reaches here with one (inspection stops it, for stage 10 rebuilds tabs without
    // carrying); a 2.0 store whose tabs table gained a column after stage 10 does.
    const sqlite = beforeStage(SEEDED[0] as string);
    sqlite.exec('ALTER TABLE tabs ADD COLUMN user_color TEXT');
    sqlite.query("UPDATE tabs SET user_color = 'teal'").run();
    const before = kept(sqlite);

    run(sqlite);

    expect(withoutNewFavoriteColumns(kept(sqlite))).toEqual(before);
    expect(details(sqlite).carried).toEqual(['tabs.user_color']);
  });

  it('carries a sidebar column a 2.0 store kept, and names it', () => {
    const sqlite = load(SEEDED[0] as string);
    sqlite.exec('ALTER TABLE sidebar_tree_nodes ADD COLUMN user_icon TEXT');
    sqlite.query("UPDATE sidebar_tree_nodes SET user_icon = 'star'").run();
    run(sqlite, EARLIER);
    const before = kept(sqlite);

    run(sqlite);

    expect(withoutNewFavoriteColumns(kept(sqlite))).toEqual(before);
    expect(details(sqlite).carried).toEqual(['sidebar_tree_nodes.user_icon']);
  });

  it('runs once: a second start applies nothing and changes no row', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const after = kept(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(kept(sqlite)).toEqual(after);
  });
});

describe('a failure in p01-saved-work-variants', () => {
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

  /** The stage, then a throw after both rebuilds, or a store whose nodes cannot copy. */
  const failsAfterCopy: MigrationStage = {
    ...savedWorkVariantsStage,
    apply(sqlite) {
      savedWorkVariantsStage.apply(sqlite);
      throw new Error('injected after the copy');
    }
  };

  for (const [name, failing] of [
    ['a throw after both rebuilds', [...EARLIER, failsAfterCopy, ...STAGES.slice(INDEX + 1)]],
    ['a failure inside the second rebuild', STAGES]
  ] as const) {
    it(`${name} rolls back every table and keeps the backup`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'saved-work-stage-'));
      dirs.push(dir);
      const v1 = new Database(join(dir, V1_STORE_FILE));
      v1.exec('PRAGMA foreign_keys = OFF');
      v1.exec(`BEGIN;\n${readFileSync(join(FIXTURES, SEEDED[0] as string), 'utf8')}\nCOMMIT;`);
      v1.close();
      start(dir, EARLIER);
      const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
      const store = new Database(plan.dbPath);
      if (failing === STAGES) {
        // The nodes copy fails: the temporary table's name is taken.
        store.exec('CREATE TABLE __monghoul_rebuild_sidebar_tree_nodes (x TEXT)');
      }
      const before = kept(store);
      const shape = structure(store);
      store.close();
      const hashOf = (path: string) =>
        createHash('sha256').update(readFileSync(path)).digest('hex');
      const v1Hash = hashOf(join(dir, V1_STORE_FILE));

      const stop = stopOf(() => start(dir, failing));

      expect(stop.code).toBe('STORE_STAGE_FAILED');
      expect(stop.message).toContain(`${STAGE_ID} failed and changed nothing`);
      const backups = readdirSync(join(dir, BACKUP_DIR));
      expect(backups.length).toBe(1);
      const after = new Database(plan.dbPath, { readonly: true });
      try {
        expect(kept(after)).toEqual(before);
        expect(structure(after)).toEqual(shape);
        expect(readLedger(after)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
      } finally {
        after.close();
      }
      expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
    });
  }
});
