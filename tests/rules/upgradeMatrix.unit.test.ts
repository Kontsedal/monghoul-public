import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TREE_ID_SEPARATOR as RS } from '@shared/tree/treeIdSeparator';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import type { SecretsProvider } from '@sidecar/platform/secrets/secrets';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import * as schema from '@sidecar/platform/storage/schema';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { connectionsIdentityStage } from '@sidecar/platform/storage/stages/connectionsIdentity';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { BACKUP_DIR } from '@sidecar/platform/storage/storeBackup';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  markStoreServed,
  prepareStore,
  V1_STORE_FILE,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { type TestSecretsState, testSecretsProvider } from '@tests/helpers/secrets';
import { structure } from '@tests/helpers/store/sqliteSchema';
import {
  createTables as v1CreateTables,
  migrateSchema as v1MigrateSchema
} from '@tests/helpers/v1Launch';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * The upgrade matrix. Every v1 store format and every seeded store goes through the whole stage
 * list the way the app starts: `prepareStore` copies `monghoul.db` into the v2 file,
 * `upgradeStore` applies the stages, and the start marks the store served.
 *
 * The stage list comes from `STAGES`, never from a count or an ID written here, so a new stage
 * joins every case. A stage's own tests prove what it writes; this file proves the stages together
 * keep the user's data.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: 'format' | 'seeded'; tag: string; secrets: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded');
const APP_VERSION = '2.0.0-test';
const STAGE_IDS = STAGES.map((stage) => stage.id);
const lower = (name: string) => name.toLowerCase();
/** What the stages drop on purpose; every other v1 table and column survives. */
const DROPPED_TABLES = new Set(STAGES.flatMap((stage) => stage.drops.tables).map(lower));
const DROPPED_COLUMNS = new Set(STAGES.flatMap((stage) => stage.drops.columns).map(lower));
/**
 * Columns a stage rewrites on the seeded fixtures: m07-mcp-tools-to-review moves the saved switches
 * to the v2 tool names, and bl01-favorite-view-columns unwraps a favorite's view columns once.
 * `toolsToReviewStage.unit.test.ts` and `favoriteViewColumnsStage.unit.test.ts` check the values they write.
 */
const REWRITTEN_COLUMNS = new Set([
  'mcp_settings.blocked_tools',
  'mcp_settings.tool_policy',
  'favorite_queries.pinned_columns',
  'favorite_queries.chart_config',
  'favorite_queries.table_config',
  'favorite_queries.tree_config'
]);
const compared = (table: string, column: string) =>
  !DROPPED_COLUMNS.has(lower(`${table}.${column}`)) &&
  !REWRITTEN_COLUMNS.has(lower(`${table}.${column}`));
const STATES: TestSecretsState[] = ['keychain', 'legacy', 'degraded', 'mismatch'];

const dirs: string[] = [];
const open: Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close(false);
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: Windows may hold a file a finalizer has not released.
    }
  }
});

/** A fixture as the database its release left, in memory. */
function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  open.push(sqlite);
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

/** A data folder that holds the fixture as `monghoul.db`, as a v1 install leaves it. */
function v1DataDir(fixture: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-matrix-'));
  dirs.push(dir);
  const sqlite = new Database(join(dir, V1_STORE_FILE));
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.close();
  return dir;
}

/**
 * One start, in the order of the `AppDatabase` constructor and `app.ts`. Returns the stages it
 * applied and the rows the upgrade changed (SQLite's `total_changes()` on its connection).
 */
function start(
  dir: string,
  stages: readonly MigrationStage[] = STAGES
): { applied: string[]; changes: number } {
  const plan = prepareStore(dir, { stages, appVersion: APP_VERSION });
  const sqlite = new Database(plan.dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
    const applied = upgradeStore(sqlite, { stages, appVersion: APP_VERSION, dataDir: dir, plan });
    const changes = (sqlite.query('SELECT total_changes() AS n').get() as { n: number }).n;
    markStoreServed(sqlite);
    return { applied, changes };
  } finally {
    sqlite.close();
  }
}

function stopOf(action: () => unknown): StoreStartupError {
  try {
    action();
  } catch (error) {
    return error as StoreStartupError;
  }
  throw new Error('the start did not stop');
}

/** The store file of a data folder, opened read-only. */
function store(dir: string, file = V2_STORE_FILE): Database {
  const sqlite = new Database(join(dir, file), { readonly: true });
  open.push(sqlite);
  return sqlite;
}

const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const ledgerIds = (sqlite: Database) => (readLedger(sqlite) ?? []).map((row) => row.stageId);
const backupsOf = (dir: string) =>
  existsSync(join(dir, BACKUP_DIR)) ? readdirSync(join(dir, BACKUP_DIR)).sort() : [];

function tablesOf(sqlite: Database): string[] {
  return (
    sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
  ).map((row) => row.name);
}

type Row = Record<string, unknown>;
const rowsOf = (sqlite: Database, table: string) =>
  sqlite.query(`SELECT rowid AS __rowid, * FROM "${table}" ORDER BY rowid`).all() as Row[];

/**
 * Every row of every table, by rowid. The ledger is left out because its times differ, and the
 * served marker because each start writes it.
 */
function dump(sqlite: Database, { byItem = false } = {}): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const table of tablesOf(sqlite)) {
    if (table === 'migration_ledger') continue;
    out[table] = rowsOf(sqlite, table)
      .filter((row) => !(table === 'kv' && row['key'] === 'startup.served'))
      .map((row) => (byItem && lower(table) === 'sidebar_tree_nodes' ? itemNodeByItem(row) : row));
  }
  return out;
}

/**
 * An item node read by its item, with no ID and no creation time. Stage 6 gives each node it adds a
 * random ID and the current second, so two runs of it differ only there. An item node has no child
 * that names it. The byte-identical case still compares every v1 node in full.
 */
function itemNodeByItem(row: Row): Row {
  if (row['item_id'] == null) return row;
  const { created_at: _, ...rest } = row;
  return { ...rest, id: `item:${row['section']}:${row['item_id']}` };
}

/** The store `stages` leave when they run on the fixture in memory, as the reference. */
function reference(fixture: string, stages: readonly MigrationStage[]): Database {
  const sqlite = load(fixture);
  runStages(sqlite, {
    stages,
    appVersion: APP_VERSION,
    detectedFormat: 'v1:reference',
    backupFile: 'monghoul.db'
  });
  return sqlite;
}

/**
 * The references a v1 store holds without a foreign key, as `child rowid -> parent key`, for the
 * rows whose parent exists. A rebuild that lost or renamed a parent drops a pair.
 */
const SOFT_REFERENCES: Record<string, string> = {
  'tabs.favorite_id': `SELECT t.rowid AS child, f.id AS parent FROM tabs t
    JOIN favorite_queries f ON f.id = t.favorite_id`,
  'sidebar_tree_nodes.item_id (connection)': `SELECT n.rowid AS child, c.id AS parent
    FROM sidebar_tree_nodes n JOIN connections c ON c.id = n.item_id
    WHERE n.node_type = 'connection'`,
  'sidebar_tree_nodes.item_id (favorite_query)': `SELECT n.rowid AS child, f.id AS parent
    FROM sidebar_tree_nodes n JOIN favorite_queries f ON f.id = n.item_id
    WHERE n.node_type = 'favorite_query'`,
  'sidebar_tree_nodes.item_id (pinned_collection)': `SELECT n.rowid AS child, p.id AS parent
    FROM sidebar_tree_nodes n JOIN pinned_collections p ON p.id = n.item_id
    WHERE n.node_type = 'pinned_collection'`
};

function relations(sqlite: Database): Record<string, unknown> {
  const tables = new Set(tablesOf(sqlite));
  const out: Record<string, unknown> = {
    // Every foreign key violation, by child table, rowid, parent and key.
    foreignKeyViolations: sqlite.query('PRAGMA foreign_key_check').all()
  };
  for (const [name, sql] of Object.entries(SOFT_REFERENCES)) {
    const needed = name.startsWith('tabs')
      ? ['tabs', 'favorite_queries']
      : ['sidebar_tree_nodes', 'connections', 'favorite_queries', 'pinned_collections'];
    if (needed.every((table) => tables.has(table))) {
      out[name] = sqlite.query(`${sql} ORDER BY 1`).all();
    }
  }
  return out;
}

describe('each v1 store, upgraded to head', () => {
  for (const fixture of ALL) {
    it(`${fixture}: upgrades to head and equals a fresh head store`, () => {
      const dir = v1DataDir(fixture);
      const v1Hash = hashOf(join(dir, V1_STORE_FILE));

      expect(start(dir).applied).toEqual(STAGE_IDS);

      const upgraded = store(dir);
      const head = new Database(':memory:');
      open.push(head);
      createTables(head);
      const { 'table migration_ledger': ledgerTable, ...tables } = structure(upgraded);
      expect(tables).toEqual(structure(head));
      expect(ledgerTable).toBeDefined();
      const ledger = readLedger(upgraded) ?? [];
      expect(ledger.map((row) => [row.stageId, row.ordinal, row.backupFile])).toEqual(
        STAGE_IDS.map((id, index) => [id, index + 1, V1_STORE_FILE])
      );
      expect(new Set(ledger.map((row) => row.detectedFormat)).size).toBe(1);
      expect(ledger[0]?.detectedFormat).toMatch(/^v1:/);
      // A format fixture is the first tag of its format; a seeded store may match another one.
      const entry = manifest.fixtures.find((f) => f.file === fixture);
      if (entry?.kind === 'format') expect(ledger[0]?.detectedFormat).toBe(`v1:${entry.tag}`);
      // The first v2 launch never writes the v1 file, and needs no other backup.
      expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
      expect(backupsOf(dir)).toEqual([]);
    });

    it(`${fixture}: every user row and relation survives`, () => {
      const raw = load(fixture);
      const dir = v1DataDir(fixture);
      start(dir);
      const upgraded = store(dir);

      const kept = tablesOf(raw).filter((table) => !DROPPED_TABLES.has(lower(table)));
      const upgradedTables = new Set(tablesOf(upgraded).map(lower));
      expect(kept.filter((table) => !upgradedTables.has(lower(table)))).toEqual([]);
      // Stage 6 adds a sidebar node for each item that had none: every
      // v1 node survives, and the new rows are exactly the ones its ledger counts.
      const added =
        (JSON.parse(
          readLedger(upgraded)?.find((row) => row.stageId === 'm04-sidebar-nodes')?.details ?? '{}'
        ).added as number | undefined) ?? 0;
      for (const table of kept) {
        const rowids = (sqlite: Database) =>
          rowsOf(sqlite, table)
            .filter((row) => !(table === 'kv' && row['key'] === 'startup.served'))
            .map((row) => row['__rowid']);
        if (lower(table) === 'sidebar_tree_nodes') {
          const after = rowids(upgraded);
          const before = rowids(raw);
          expect(before.filter((rowid) => !after.includes(rowid))).toEqual([]);
          expect(after.length - before.length).toBe(added);
          continue;
        }
        expect({ table, rowids: rowids(upgraded) }).toEqual({ table, rowids: rowids(raw) });
      }
      const after = relations(upgraded);
      const before = relations(raw);
      for (const [name, rows] of Object.entries(before)) {
        if (name.startsWith('sidebar_tree_nodes')) {
          // Every v1 relation is there; the added nodes add theirs.
          expect((after[name] as unknown[]).length).toBeGreaterThanOrEqual(
            (rows as unknown[]).length
          );
          for (const row of rows as unknown[]) expect(after[name]).toContainEqual(row);
        } else {
          expect({ name, rows: after[name] }).toEqual({ name, rows });
        }
      }
    });

    it(`${fixture}: payload columns no stage owns are byte-identical`, () => {
      // On these fixtures no other stage-owned value changes (v1-baseline finds no scope to
      // stamp, stage 3 no dangling connection_id), so every column the stages keep is compared but
      // the switches the tool rename rewrites and the favorite view columns bl01 unwraps. The
      // stages' own tests cover the values they write.
      const raw = load(fixture);
      const dir = v1DataDir(fixture);
      start(dir);
      const upgraded = store(dir);

      for (const table of tablesOf(raw)) {
        if (DROPPED_TABLES.has(lower(table))) continue;
        const after = new Map(rowsOf(upgraded, table).map((row) => [row['__rowid'], row]));
        for (const row of rowsOf(raw, table)) {
          const kept = Object.fromEntries(
            Object.keys(row)
              .filter((column) => compared(table, column))
              .map((column) => [column, after.get(row['__rowid'])?.[column]])
          );
          const before = Object.fromEntries(
            Object.entries(row).filter(([column]) => compared(table, column))
          );
          expect({ table, row: kept }).toEqual({ table, row: before });
        }
      }
    });

    it(`${fixture}: a repeat start applies nothing and writes nothing`, () => {
      const dir = v1DataDir(fixture);
      start(dir);
      const before = dump(store(dir));
      const schemaBefore = structure(store(dir));
      const ledgerBefore = readLedger(store(dir));
      for (const db of open.splice(0)) db.close(false);

      expect(start(dir)).toEqual({ applied: [], changes: 0 });

      expect(dump(store(dir))).toEqual(before);
      expect(structure(store(dir))).toEqual(schemaBefore);
      expect(readLedger(store(dir))).toEqual(ledgerBefore);
      expect(backupsOf(dir)).toEqual([]);
    });
  }
});

/** The stages 2.0 ships: through `m07-tabs-drop-page-size`. */
const V2_0_STAGES = STAGES.slice(
  0,
  STAGES.findIndex((stage) => stage.id === 'm07-tabs-drop-page-size') + 1
);

describe('1.14.x to 2.1 through 2.0', () => {
  for (const fixture of ALL) {
    it(`${fixture}: a store that 2.0 served, then the head, equals the direct route`, () => {
      const through = v1DataDir(fixture);
      expect(start(through, V2_0_STAGES).applied).toEqual(V2_0_STAGES.map((stage) => stage.id));
      expect(start(through).applied).toEqual(STAGE_IDS.slice(V2_0_STAGES.length));
      const direct = v1DataDir(fixture);
      start(direct);

      expect(structure(store(through))).toEqual(structure(store(direct)));
      expect(dump(store(through), { byItem: true })).toEqual(dump(store(direct), { byItem: true }));
      expect(ledgerIds(store(through))).toEqual(STAGE_IDS);
      // The 2.1 start upgrades a served v2 store, so it keeps one backup of it; the direct
      // route's first v2 launch needs none.
      expect(backupsOf(through)).toHaveLength(1);
      expect(backupsOf(direct)).toEqual([]);
      // A repeat start applies nothing and changes nothing.
      expect(start(through)).toEqual({ applied: [], changes: 0 });
    });
  }
});

describe('the saved expansion IDs', () => {
  for (const { file } of SEEDED) {
    it(`${file}: a v1 store whose expansion holds child IDs starts with them mapped`, () => {
      const dir = v1DataDir(file);
      const v1 = new Database(join(dir, V1_STORE_FILE));
      const [first] = JSON.parse(
        (v1.query('SELECT expanded_tree_items AS items FROM ui_state').get() as { items: string })
          .items
      ) as string[];
      const collection = `collection:c1${RS}shop${RS}orders`;
      v1.query('UPDATE ui_state SET expanded_tree_items = ?').run(
        JSON.stringify([
          first,
          `db:c1${RS}foo:schema`,
          collection,
          `${collection}:indexes`,
          `${collection}:schema`,
          `${collection}:index:2`
        ])
      );
      v1.close();
      const v1Hash = hashOf(join(dir, V1_STORE_FILE));

      start(dir);

      const row = store(dir).query('SELECT expanded_tree_items AS items FROM ui_state').get() as {
        items: string;
      };
      expect(JSON.parse(row.items)).toEqual([
        first,
        `db:c1${RS}foo:schema`,
        collection,
        `indexes:${collection}`,
        `schema:${collection}`,
        `index:2:${collection}`
      ]);
      const ledger = readLedger(store(dir))?.find((r) => r.stageId === 'm04-tree-child-ids');
      expect(JSON.parse(ledger?.details ?? '{}')).toEqual({ mapped: 3, unreadable: 0 });
      // The v1 file stays as it was.
      expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
    });
  }
});

describe('what inspection keeps', () => {
  it('an unknown table and column survive the upgrade, and the first ledger row names them', () => {
    const dir = v1DataDir(SEEDED[0]?.file as string);
    const v1 = new Database(join(dir, V1_STORE_FILE));
    v1.exec(`
      CREATE TABLE user_notes (id INTEGER PRIMARY KEY, body TEXT);
      INSERT INTO user_notes (body) VALUES ('mine');
      ALTER TABLE themes ADD COLUMN author TEXT;
    `);
    v1.close();

    start(dir);

    const upgraded = store(dir);
    expect(upgraded.query('SELECT body FROM user_notes').all()).toEqual([{ body: 'mine' }]);
    expect(
      (upgraded.query('PRAGMA table_info(themes)').all() as { name: string }[]).some(
        (column) => column.name === 'author'
      )
    ).toBe(true);
    const first = readLedger(upgraded)?.[0];
    expect(first?.stageId).toBe(STAGE_IDS[0]);
    expect(JSON.parse(first?.details ?? '{}')).toMatchObject({
      keptTables: ['user_notes'],
      keptColumns: ['themes.author']
    });
  });
});

describe('a v1 file that holds what only v2 creates', () => {
  it('stops before any change: no v2 store, and monghoul.db as it was', () => {
    // Inspection stops the start before the copy, not a stage failing later on its ADD COLUMN
    // (STORE_STAGE_FAILED).
    const dir = v1DataDir(SEEDED[0]?.file as string);
    const v1 = new Database(join(dir, V1_STORE_FILE));
    v1.exec('ALTER TABLE connections ADD COLUMN provider_id TEXT');
    v1.close();
    const v1Hash = hashOf(join(dir, V1_STORE_FILE));

    const stop = stopOf(() => start(dir));

    expect(stop.code).toBe('STORE_SHAPE_CONFLICT');
    expect(stop.message).toContain('provider_id, which only v2 creates');
    expect(existsSync(join(dir, V2_STORE_FILE))).toBe(false);
    expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
  });
});

/** `stage`, whose body runs to the end and then throws: the worst place for a failure. */
function failingAfterApply(stage: MigrationStage): MigrationStage {
  return {
    ...stage,
    apply(sqlite) {
      stage.apply(sqlite);
      throw new Error(`injected after ${stage.id}`);
    }
  };
}

const withFailure = (index: number) =>
  STAGES.map((stage, at) => (at === index ? failingAfterApply(stage) : stage));

describe('a failure injected in each stage', () => {
  for (const [index, stage] of STAGES.entries()) {
    for (const fixture of ALL) {
      it(`${stage.id} on ${fixture}, first v2 launch: rolls back only that stage and keeps monghoul.db`, () => {
        const dir = v1DataDir(fixture);
        const v1Hash = hashOf(join(dir, V1_STORE_FILE));

        const stop = stopOf(() => start(dir, withFailure(index)));

        expect(stop.code).toBe('STORE_STAGE_FAILED');
        expect(stop.message).toContain(`Migration stage ${stage.id} failed and changed nothing`);
        expect(stop.backupFile).toBe(V1_STORE_FILE);
        const failed = store(dir);
        // The reference runs in another second, as it can on a slow machine (itemNodeByItem).
        setSystemTime(new Date(Date.now() + 5000));
        const earlier = reference(fixture, STAGES.slice(0, index));
        setSystemTime();
        expect(ledgerIds(failed)).toEqual(STAGE_IDS.slice(0, index));
        expect(structure(failed)).toEqual(structure(earlier));
        // Two runs of stage 6: compare its added nodes by their item.
        expect(dump(failed, { byItem: true })).toEqual(dump(earlier, { byItem: true }));
        expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
        for (const db of open.splice(0)) db.close(false);

        // A store no start served is copied again from monghoul.db, and the start completes.
        expect(start(dir).applied).toEqual(STAGE_IDS);
        expect(ledgerIds(store(dir))).toEqual(STAGE_IDS);
      });

      if (index === 0) continue;
      it(`${stage.id} on ${fixture}, a served v2 store: rolls back only that stage and keeps the backup`, () => {
        // A store a build with only the earlier stages served, as a later release finds it.
        const dir = v1DataDir(fixture);
        start(dir, STAGES.slice(0, index));
        const before = dump(store(dir));
        for (const db of open.splice(0)) db.close(false);

        const stop = stopOf(() => start(dir, withFailure(index)));

        expect(stop.code).toBe('STORE_STAGE_FAILED');
        expect(stop.message).toContain(`Migration stage ${stage.id} failed and changed nothing`);
        const backups = backupsOf(dir);
        expect(backups.length).toBe(1);
        expect(stop.backupFile).toBe(`${BACKUP_DIR}/${backups[0]}`);
        const failed = store(dir);
        expect(ledgerIds(failed)).toEqual(STAGE_IDS.slice(0, index));
        expect(structure(failed)).toEqual(structure(reference(fixture, STAGES.slice(0, index))));
        expect(dump(failed)).toEqual(before);
        // The backup opens and holds the store before the run.
        const backup = store(dir, join(BACKUP_DIR, backups[0] as string));
        expect(ledgerIds(backup)).toEqual(STAGE_IDS.slice(0, index));
        expect(dump(backup)).toEqual(before);
        for (const db of open.splice(0)) db.close(false);

        // The next start with the working stage completes from where the store stopped.
        expect(start(dir).applied).toEqual(STAGE_IDS.slice(index));
      });
    }
  }
});

/**
 * The connections and MCP token as the v2 readers decode them in one secret state. A store from
 * before the identity stage gets the identity columns on an in-memory copy, because the v2
 * connections reader needs them.
 */
async function secretsRead(source: Database, secrets: SecretsProvider) {
  const columns = source.query('PRAGMA table_info(connections)').all() as { name: string }[];
  let sqlite = source;
  if (!columns.some((column) => column.name === 'provider_id')) {
    const image = source.serialize();
    // Bytes 18 and 19 of the header are 2 in a WAL-mode file; an in-memory copy needs 1.
    image[18] = 1;
    image[19] = 1;
    sqlite = Database.deserialize(image);
    open.push(sqlite);
    connectionsIdentityStage.apply(sqlite);
  }
  const db = drizzle(sqlite, { schema });
  const connections = await new ConnectionsRepository(db, secrets).getAll();
  const mcp = await new MCPSettingsRepository(db, secrets).get();
  return {
    connections: connections.map((c) => ({ ...c })),
    mcp: [mcp.token, mcp.tokenUnreadable]
  };
}

/** The columns that hold envelopes, the device ID and the key stamp, by table. */
const SEALED: Record<string, string[]> = {
  connections: ['id', 'uri', 'auth_config', 'ssh_config', 'atlas_config'],
  license: ['license_key', 'customer_email'],
  mcp_settings: ['token'],
  ui_state: ['device_id', 'secret_key_id']
};
/** The sealed columns `like` has (an older store lacks some), as they are in `sqlite`. */
function sealed(sqlite: Database, like: Database = sqlite): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const [table, wanted] of Object.entries(SEALED)) {
    const present = new Set(
      (like.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
    );
    const columns = wanted.filter((column) => present.has(column));
    out[table] = sqlite
      .query(`SELECT rowid, ${columns.join(', ')} FROM ${table} ORDER BY rowid`)
      .all() as Row[];
  }
  return out;
}
const deviceIdOf = (sqlite: Database) =>
  String((sqlite.query('SELECT device_id FROM ui_state WHERE id = 1').get() as Row)['device_id']);

/** The state that reads a store's own envelopes, or null for the plaintext store. */
const readingState = (secrets: string) =>
  secrets === 'keychain' ? 'keychain' : secrets === 'legacy' ? 'legacy' : null;

describe('each stage in the four secret states keeps envelopes', () => {
  for (const entry of SEEDED) {
    for (const state of STATES) {
      it(`${entry.file}, ${state}: every stage keeps the envelopes, and the head store reads as the 1.14.1-launched store`, async () => {
        const raw = load(entry.file);
        const secrets = testSecretsProvider(state, deviceIdOf(raw));
        // What the frozen 1.14.1 launch reads in this state; the v2 reader needs the identity
        // columns, so the reference gets them from the identity stage.
        const v1 = load(entry.file);
        v1CreateTables(v1);
        v1MigrateSchema(v1);
        connectionsIdentityStage.apply(v1);
        const expected = await secretsRead(v1, secrets);
        if (readingState(entry.secrets) === state) {
          // Not a comparison of two empty reads: the state that wrote the store reads it.
          expect(expected.connections.some((c) => c.password === 'fixture-password-a')).toBe(true);
        }

        for (let count = 1; count <= STAGES.length; count++) {
          const upgraded = reference(entry.file, STAGES.slice(0, count));
          expect({ stages: count, sealed: sealed(upgraded, raw) }).toEqual({
            stages: count,
            sealed: sealed(raw)
          });
        }
        expect(await secretsRead(reference(entry.file, STAGES), secrets)).toEqual(expected);
      });

      it(`${entry.file}, ${state}: a failure in each stage keeps the envelopes, and the backup reads the same`, async () => {
        for (const index of STAGES.keys()) {
          if (index === 0) continue;
          const dir = v1DataDir(entry.file);
          start(dir, STAGES.slice(0, index));
          const before = sealed(store(dir));
          const secrets = testSecretsProvider(state, deviceIdOf(store(dir)));
          const served = await secretsRead(store(dir), secrets);
          for (const db of open.splice(0)) db.close(false);

          stopOf(() => start(dir, withFailure(index)));

          expect({ index, sealed: sealed(store(dir)) }).toEqual({ index, sealed: before });
          const [backup] = backupsOf(dir);
          const copy = store(dir, join(BACKUP_DIR, backup as string));
          expect({ index, sealed: sealed(copy) }).toEqual({ index, sealed: before });
          expect(await secretsRead(copy, secrets)).toEqual(served);
          for (const db of open.splice(0)) db.close(false);
        }
      });
    }
  }
});
