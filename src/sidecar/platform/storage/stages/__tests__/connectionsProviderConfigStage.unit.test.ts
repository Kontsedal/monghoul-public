import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { connectionsProviderConfigStage } from '@sidecar/platform/storage/stages/connectionsProviderConfig';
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
 * The stage `p01-connections-provider-config` on the v1 fixtures: `connections` is rebuilt with a
 * nullable `uri` and the two provider config columns, and every profile, value, rowid, child row
 * and index survives it.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = connectionsProviderConfigStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
/** The stages up to this one. The cases stop here, so a later stage cannot change what they see. */
const THROUGH = STAGES.slice(0, INDEX + 1);
const APP_VERSION = '2.1.0-test';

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
const profiles = (sqlite: Database) =>
  all(sqlite, 'SELECT rowid AS _rowid, * FROM connections ORDER BY id');
const withoutNew = (rows: Row[]) =>
  rows.map(({ provider_config_version: _v, provider_config: _c, ...rest }) => rest);
const columns = (sqlite: Database) =>
  Object.fromEntries(
    (
      all(sqlite, 'PRAGMA table_info(connections)') as {
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
      }[]
    ).map((c) => [c.name, `${c.type} notnull=${c.notnull} default=${c.dflt_value}`])
  );
const indexes = (sqlite: Database) =>
  all(
    sqlite,
    "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'connections' ORDER BY name"
  );
/** Every table that references `connections`, with its rows, so a lost child shows. */
function children(sqlite: Database): Record<string, Row[]> {
  const tables = all(
    sqlite,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).map((row) => row['name'] as string);
  const out: Record<string, Row[]> = {};
  for (const table of tables) {
    const keys = all(sqlite, `PRAGMA foreign_key_list("${table}")`);
    if (keys.some((key) => key['table'] === 'connections')) {
      out[table] = all(sqlite, `SELECT rowid AS _rowid, * FROM "${table}" ORDER BY rowid`);
    }
  }
  return out;
}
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

describe('p01-connections-provider-config on the v1 fixtures', () => {
  it('the stage follows the tabsDropPageSize stage and rebuilds connections only', () => {
    expect(STAGES[INDEX - 1]?.id).toBe('m07-tabs-drop-page-size');
    expect(connectionsProviderConfigStage.rebuilds(new Database(':memory:'))).toEqual([
      'connections'
    ]);
    expect(connectionsProviderConfigStage.drops).toEqual({ columns: [], tables: [] });
  });

  for (const fixture of ALL) {
    it(`${fixture}: uri nullable, two columns added, every row, child and index kept`, () => {
      const sqlite = beforeStage(fixture);
      const rows = profiles(sqlite);
      const childRows = children(sqlite);
      const indexesBefore = indexes(sqlite);
      const before = columns(sqlite);
      expect(before['uri']).toBe('TEXT notnull=1 default=null');

      expect(run(sqlite)).toEqual([STAGE_ID]);

      expect(columns(sqlite)).toEqual({
        ...before,
        uri: 'TEXT notnull=0 default=null',
        provider_config_version: 'INTEGER notnull=1 default=1',
        provider_config: 'TEXT notnull=0 default=null'
      });
      // Every row keeps its rowid and every value; each gets version 1 and no config.
      expect(withoutNew(profiles(sqlite))).toEqual(rows);
      expect(
        all(
          sqlite,
          'SELECT provider_config_version AS v, provider_config AS c, count(*) AS n FROM connections GROUP BY 1, 2'
        )
      ).toEqual(rows.length === 0 ? [] : [{ v: 1, c: null, n: rows.length }]);
      expect(children(sqlite)).toEqual(childRows);
      expect(indexes(sqlite)).toEqual(indexesBefore);
      expect(all(sqlite, 'PRAGMA foreign_key_check')).toEqual([]);
      expect(details(sqlite)).toEqual({ profiles: rows.length });
    });
  }

  for (const fixture of SEEDED) {
    it(`${fixture}: secret envelopes keep their bytes and their row IDs`, () => {
      const sqlite = beforeStage(fixture);
      const envelopes =
        'SELECT id, auth_config, ssh_config, atlas_config FROM connections ORDER BY id';
      const before = all(sqlite, envelopes);
      expect(before.some((row) => row['auth_config'] !== null)).toBe(true);

      run(sqlite);

      expect(all(sqlite, envelopes)).toEqual(before);
    });

    it(`${fixture}: a deleted profile still cascades to its children after the rebuild`, () => {
      const sqlite = beforeStage(fixture);
      run(sqlite);
      const owner = all(sqlite, 'SELECT connection_id FROM pinned_collections')[0]?.[
        'connection_id'
      ] as string;
      expect(owner).toBeDefined();

      sqlite.query('DELETE FROM connections WHERE id = ?').run(owner);

      expect(
        all(sqlite, `SELECT 1 FROM pinned_collections WHERE connection_id = '${owner}'`)
      ).toEqual([]);
      // Favorites are kept with no connection; the rebuild kept that rule too.
      expect(
        all(sqlite, `SELECT 1 FROM favorite_queries WHERE connection_id = '${owner}'`)
      ).toEqual([]);
      expect(
        all(sqlite, "SELECT count(*) AS n FROM favorite_queries WHERE type = 'query'")
      ).toEqual([{ n: 1 }]);
    });
  }

  it('after the stage a row of another provider may have no URI', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);

    sqlite
      .query(
        `INSERT INTO connections (id, provider_id, provider_config_version, provider_config, name, created_at, updated_at)
         VALUES ('pg1', 'postgresql', 1, '{"version":1}', 'Postgres', 1, 1)`
      )
      .run();

    expect(all(sqlite, "SELECT uri, provider_config FROM connections WHERE id = 'pg1'")).toEqual([
      { uri: null, provider_config: '{"version":1}' }
    ]);
  });

  it('carries a connections column that inspection kept in a 2.0 store, and names it', () => {
    const sqlite = load(SEEDED[0] as string);
    // A v1 file with a column no release creates: inspection kept it, and 2.0 had no stage that
    // rebuilt connections.
    sqlite.exec('ALTER TABLE connections ADD COLUMN user_note TEXT');
    sqlite.query("UPDATE connections SET user_note = 'mine'").run();
    run(sqlite, EARLIER);
    const before = profiles(sqlite);

    expect(run(sqlite)).toEqual([STAGE_ID]);

    expect(withoutNew(profiles(sqlite))).toEqual(before);
    expect(details(sqlite)).toEqual({ profiles: before.length, carried: ['user_note'] });
  });

  it('runs once: a second start applies nothing and changes no profile', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const after = profiles(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(profiles(sqlite)).toEqual(after);
  });
});

describe('a failure in p01-connections-provider-config', () => {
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
    ...connectionsProviderConfigStage,
    apply(sqlite) {
      connectionsProviderConfigStage.apply(sqlite);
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

  it('a v1 file with an unknown connections column starts, and the column is carried', () => {
    const dir = mkdtempSync(join(tmpdir(), 'connections-carry-'));
    dirs.push(dir);
    const v1 = new Database(join(dir, V1_STORE_FILE));
    v1.exec('PRAGMA foreign_keys = OFF');
    v1.exec(`BEGIN;\n${readFileSync(join(FIXTURES, SEEDED[0] as string), 'utf8')}\nCOMMIT;`);
    v1.exec('ALTER TABLE connections ADD COLUMN user_note TEXT');
    v1.query("UPDATE connections SET user_note = 'mine'").run();
    v1.close();

    start(dir, STAGES);

    const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
    const store = new Database(plan.dbPath, { readonly: true });
    try {
      expect(all(store, 'SELECT DISTINCT user_note FROM connections')).toEqual([
        { user_note: 'mine' }
      ]);
      expect(details(store)).toMatchObject({ carried: ['user_note'] });
    } finally {
      store.close();
    }
  });

  it('a failure after the copy rolls back to the NOT NULL table and keeps the backup', () => {
    // A served v2 store that has run the stages before this one, as a 2.0 build left it.
    const dir = mkdtempSync(join(tmpdir(), 'connections-stage-'));
    dirs.push(dir);
    const v1 = new Database(join(dir, V1_STORE_FILE));
    v1.exec('PRAGMA foreign_keys = OFF');
    v1.exec(`BEGIN;\n${readFileSync(join(FIXTURES, SEEDED[0] as string), 'utf8')}\nCOMMIT;`);
    v1.close();
    start(dir, EARLIER);
    const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
    const store = new Database(plan.dbPath, { readonly: true });
    const rows = profiles(store);
    const childRows = children(store);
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
      expect(columns(after)['uri']).toBe('TEXT notnull=1 default=null');
      expect(columns(after)['provider_config']).toBeUndefined();
      expect(profiles(after)).toEqual(rows);
      expect(children(after)).toEqual(childRows);
      expect(readLedger(after)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
    } finally {
      after.close();
    }
    const backup = new Database(join(dir, BACKUP_DIR, backups[0] as string), { readonly: true });
    try {
      expect(readLedger(backup)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
      expect(profiles(backup)).toEqual(rows);
    } finally {
      backup.close();
    }
    expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
  });
});
