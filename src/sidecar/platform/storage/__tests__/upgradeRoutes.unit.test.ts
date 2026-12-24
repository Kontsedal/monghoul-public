import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { ActivityReads } from '@sidecar/operations/activity/activityReads';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { OperationLogsService } from '@sidecar/operations/operationLogsService';
import type { SecretsProvider } from '@sidecar/platform/secrets/secrets';
import { readLedger } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import * as schema from '@sidecar/platform/storage/schema';
import { createTables } from '@sidecar/platform/storage/schemaSql';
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
import { ProviderUnavailableError } from '@sidecar/providers/providerUnavailable';
import { assembleWorkspace, assembleWorkspaceShell } from '@sidecar/workspace/workspaceAssembly';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * The 2.1 upgrade routes from a store 2.0 served. The 2.0 store is
 * `tests/fixtures/v2Stores/v2.0-mg01.sql`, which the 2.0 code made. The routes from each v1 store,
 * direct and through 2.0, are in `upgradeMatrix.unit.test.ts`; a fresh install is in
 * `freshSchema.unit.test.ts`.
 */

const FIXTURE = join(REPO_ROOT, 'tests/fixtures/v2Stores/v2.0-mg01.sql');
/** The 1.14.1 store the 2.0 fixture started from. */
const V1_INPUT = join(REPO_ROOT, 'tests/fixtures/v1Stores/seeded/v1.14.1-legacy.sql');
const APP_VERSION = '2.1.0-test';
const STAGE_IDS = STAGES.map((stage) => stage.id);
/** The stages 2.0 ships: the fixture's ledger. */
const V2_0_COUNT = STAGE_IDS.indexOf('m07-tabs-drop-page-size') + 1;
const P01_IDS = STAGE_IDS.slice(V2_0_COUNT);
const noSecrets: SecretsProvider = () => {
  throw new Error('no secret is read here');
};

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

/**
 * A data folder as the 2.0 app left it: the served 2.0 store with its ledger, and beside it the
 * 1.14.1 store it was copied from, which the 2.0 ledger names as its backup.
 */
function v2DataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-routes-'));
  dirs.push(dir);
  const write = (file: string, sql: string) => {
    const sqlite = new Database(join(dir, file));
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(`BEGIN;\n${sql}\nCOMMIT;`);
    sqlite.close();
  };
  write(V2_STORE_FILE, readFileSync(FIXTURE, 'utf8'));
  write(V1_STORE_FILE, readFileSync(V1_INPUT, 'utf8'));
  return dir;
}

/**
 * What stage 15 changes in the 2.0 rows by design: the folders of an export's file, of an import's
 * folder and of a stored error. Every other 2.0 value stays.
 */
const STAGE_15_REWRITES: Record<string, Row> = {
  g682yQkiG65q5G1O6_TlR: {
    result_metadata: '{"documentCount":2,"filePath":"orders.json","format":"json"}'
  },
  bYAbCcZFQOwOdeakP5CLC: { error: "EACCES: permission denied, open 'orders.csv'" },
  uc48kro69lmhhpykIT_FZ: { result_metadata: '{"dirPath":"shop","format":"json"}' }
};

/** The value each column a later stage adds to a 2.0 table takes on a 2.0 row. */
const NEW_COLUMN_VALUES: Record<string, Row> = {
  connections: { provider_config_version: 1, provider_config: null, stage_edits: null },
  favorite_queries: { provider_request: null, provider_view_state: null, saved_by: null },
  operation_logs: {
    provider_id: null,
    provider_request: null,
    operation_id: null,
    parent_operation_id: null,
    activity_version: null,
    category: null,
    action: null,
    source: null,
    target_snapshot: null,
    started_at: null,
    finished_at: null,
    activity_metadata: null
  }
};

/** One start, in the order of the `AppDatabase` constructor and `app.ts`. */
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

function store(dir: string, file = V2_STORE_FILE, readonly = true): Database {
  // `bun:sqlite` refuses `{ readonly: false }`: a writable store opens with no options.
  const sqlite = readonly
    ? new Database(join(dir, file), { readonly: true })
    : new Database(join(dir, file));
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

/** Every row of every table, by rowid, less the ledger and the served marker. */
function dump(sqlite: Database): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const table of tablesOf(sqlite)) {
    if (table === 'migration_ledger') continue;
    out[table] = rowsOf(sqlite, table).filter(
      (row) => !(table === 'kv' && row['key'] === 'startup.served')
    );
  }
  return out;
}

/** `after`'s rows cut to the columns `before` has: what the 2.0 rows were, after the stages. */
function asBefore(before: Record<string, Row[]>, after: Record<string, Row[]>) {
  const out: Record<string, Row[]> = {};
  for (const [table, rows] of Object.entries(before)) {
    const columns = Object.keys(rows[0] ?? {});
    out[table] = (after[table] ?? []).map((row) =>
      Object.fromEntries(columns.map((column) => [column, row[column]]))
    );
  }
  return out;
}

function freshHead(): Database {
  const head = new Database(':memory:');
  open.push(head);
  createTables(head);
  return head;
}

describe('2.0 to 2.1', () => {
  it('the 2.0 store is served by 2.0: its ledger holds the ten 2.0 stages', () => {
    const dir = v2DataDir();
    expect(ledgerIds(store(dir))).toEqual(STAGE_IDS.slice(0, V2_0_COUNT));
  });

  it('applies the 2.1 stages once, with one backup, and equals a fresh 2.1 install', () => {
    const dir = v2DataDir();
    const before = dump(store(dir));
    for (const db of open.splice(0)) db.close(false);

    expect(start(dir).applied).toEqual(P01_IDS);

    const upgraded = store(dir);
    const { 'table migration_ledger': ledgerTable, ...tables } = structure(upgraded);
    expect(ledgerTable).toBeDefined();
    expect(tables).toEqual(structure(freshHead()));
    expect(ledgerIds(upgraded)).toEqual(STAGE_IDS);
    const after = dump(upgraded);
    // Every 2.0 row stays, but the folders stage 15 cuts by design.
    const expected = structuredClone(before);
    for (const row of expected['operation_logs'] ?? []) {
      Object.assign(row, STAGE_15_REWRITES[row['id'] as string] ?? {});
    }
    // A favorite's view columns held their JSON as a JSON string; bl01 unwraps it.
    for (const row of expected['favorite_queries'] ?? []) {
      for (const column of ['pinned_columns', 'chart_config', 'table_config', 'tree_config']) {
        const value = row[column];
        if (typeof value === 'string') row[column] = JSON.parse(value) as string;
      }
    }
    expect(asBefore(before, after)).toEqual(expected);
    // Each column a stage adds holds the stage's value on every 2.0 row, and each table a stage
    // adds is empty.
    for (const [table, rows] of Object.entries(after)) {
      const old = before[table];
      if (old === undefined) {
        expect({ table, rows: rows.length }).toEqual({ table, rows: 0 });
        continue;
      }
      const added = Object.keys(rows[0] ?? {}).filter((column) => !(column in (old[0] ?? {})));
      if (rows.length === 0) continue;
      expect({ table, added: added.sort() }).toEqual({
        table,
        added: Object.keys(NEW_COLUMN_VALUES[table] ?? {}).sort()
      });
      for (const row of rows) {
        const values = Object.fromEntries(added.map((column) => [column, row[column]]));
        expect({ table, values }).toEqual({ table, values: NEW_COLUMN_VALUES[table] ?? {} });
      }
    }
    // One backup of the served 2.0 store, which opens and holds it.
    const backups = backupsOf(dir);
    expect(backups).toHaveLength(1);
    const backup = store(dir, join(BACKUP_DIR, backups[0] as string));
    expect(ledgerIds(backup)).toEqual(STAGE_IDS.slice(0, V2_0_COUNT));
    expect(dump(backup)).toEqual(before);
    // The ten 2.0 ledger rows stay as they were; each newer row names the backup, this version and
    // the 2.0 store's format, so an older build that stops on it names the backup.
    const ledger = readLedger(upgraded) ?? [];
    expect(ledger.slice(0, V2_0_COUNT)).toEqual(readLedger(backup) ?? []);
    for (const row of ledger.slice(V2_0_COUNT)) {
      expect(row).toMatchObject({
        backupFile: `${BACKUP_DIR}/${backups[0]}`,
        appVersion: APP_VERSION,
        detectedFormat: `v2:${STAGE_IDS[V2_0_COUNT - 1]}`
      });
    }
  });

  it('2.1 to 2.1: a repeat start applies nothing, changes nothing and keeps no new backup', async () => {
    const dir = v2DataDir();
    start(dir);
    // A record of the 2.1 log owner, with a step, as 2.1 writes it.
    const writable = store(dir, V2_STORE_FILE, false);
    const repository = new OperationLogsRepository(drizzle(writable, { schema }));
    const owner = new OperationLogsService(repository.activity, repository);
    owner.begin({
      operationId: 'op-21',
      providerId: 'mongodb',
      category: 'query',
      action: 'execute',
      origin: 'user',
      source: 'editor',
      connectionId: 'fixture-conn-scram',
      target: {
        kind: 'saved',
        version: 1,
        profileId: 'fixture-conn-scram',
        label: 'Fixture SCRAM',
        native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
      }
    });
    owner.phase('op-21', { phase: 'executing', startedAt: 1 });
    await owner.finish('op-21', { state: 'success', durationMs: 5 });
    for (const db of open.splice(0)) db.close(false);
    const file = join(dir, V2_STORE_FILE);
    const before = dump(store(dir));
    for (const db of open.splice(0)) db.close(false);
    expect(start(dir)).toEqual({ applied: [], changes: 0 });
    expect(start(dir)).toEqual({ applied: [], changes: 0 });
    expect(dump(store(dir))).toEqual(before);
    expect(backupsOf(dir)).toHaveLength(1);
    expect(existsSync(file)).toBe(true);
  });

  it('a fresh 2.1 store with data starts again with no stage and no change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'upgrade-routes-fresh-'));
    dirs.push(dir);
    // A fresh install creates the head schema in one transaction and records every stage.
    start(dir);
    expect(ledgerIds(store(dir))).toEqual(STAGE_IDS);
    for (const db of open.splice(0)) db.close(false);
    const sqlite = store(dir, V2_STORE_FILE, false);
    sqlite.exec(
      "INSERT INTO connections (id, name, uri, created_at, updated_at) VALUES ('c1', 'Local', 'mongodb://h', 1, 1)"
    );
    sqlite.close(false);
    open.splice(open.indexOf(sqlite), 1);
    expect(start(dir)).toEqual({ applied: [], changes: 0 });
    expect(backupsOf(dir)).toEqual([]);
  });
});

describe('a failure injected in each 2.1 stage of the 2.0 route', () => {
  /** `stage`, whose body runs to the end and then throws: the worst place for a failure. */
  const failingAfterApply = (stage: MigrationStage): MigrationStage => ({
    ...stage,
    apply(sqlite) {
      stage.apply(sqlite);
      throw new Error(`injected after ${stage.id}`);
    }
  });

  for (const [offset, id] of P01_IDS.entries()) {
    it(`${id}: rolls back only that stage, keeps the backup, and the next start completes`, () => {
      const index = V2_0_COUNT + offset;
      const dir = v2DataDir();
      start(dir, STAGES.slice(0, index));
      const before = dump(store(dir));
      const secretsBefore = store(dir).query('SELECT id, uri, auth_config FROM connections').all();
      for (const db of open.splice(0)) db.close(false);

      const stop = stopOf(() =>
        start(
          dir,
          STAGES.map((stage, at) => (at === index ? failingAfterApply(stage) : stage))
        )
      );

      expect(stop.code).toBe('STORE_STAGE_FAILED');
      expect(stop.message).toContain(`Migration stage ${id} failed and changed nothing`);
      const failed = store(dir);
      expect(ledgerIds(failed)).toEqual(STAGE_IDS.slice(0, index));
      expect(dump(failed)).toEqual(before);
      // The legacy secret envelopes stay byte for byte.
      expect(failed.query('SELECT id, uri, auth_config FROM connections').all()).toEqual(
        secretsBefore
      );
      const backups = backupsOf(dir);
      expect(backups.length).toBeGreaterThanOrEqual(1);
      expect(stop.backupFile).toBe(`${BACKUP_DIR}/${backups.at(-1)}`);
      for (const db of open.splice(0)) db.close(false);

      expect(start(dir).applied).toEqual(STAGE_IDS.slice(index));
      expect(ledgerIds(store(dir))).toEqual(STAGE_IDS);
    });
  }
});

describe('the records 2.1 does not read are kept', () => {
  /** The 2.0 store upgraded to 2.1, open for writing. */
  function upgraded(): { dir: string; sqlite: Database } {
    const dir = v2DataDir();
    start(dir);
    return { dir, sqlite: store(dir, V2_STORE_FILE, false) };
  }

  it('an unknown provider and an unknown config version stay as stored and read as unsupported', async () => {
    const { dir, sqlite } = upgraded();
    // A PostgreSQL profile of a config version this build does not know, as a later build
    // writes it.
    sqlite.exec(`INSERT INTO connections (id, name, uri, provider_id, provider_config_version,
        provider_config, created_at, updated_at)
      VALUES ('pg-future', 'Future PG', NULL, 'postgresql', 99, '{"version":99,"host":"h"}', 1, 1)`);
    const kept = () =>
      sqlite
        .query(
          `SELECT * FROM connections WHERE id IN ('fixture-conn-future', 'pg-future') ORDER BY id`
        )
        .all();
    const before = kept();
    expect(before).toHaveLength(2);
    sqlite.close(false);
    open.splice(open.indexOf(sqlite), 1);

    expect(start(dir)).toEqual({ applied: [], changes: 0 });

    const after = store(dir, V2_STORE_FILE, false);
    expect(
      after
        .query(
          `SELECT * FROM connections WHERE id IN ('fixture-conn-future', 'pg-future') ORDER BY id`
        )
        .all()
    ).toEqual(before);
    const repository = new ConnectionsRepository(drizzle(after, { schema }), noSecrets);
    const summaries = await repository.summaries();
    expect(
      summaries
        .filter((profile) => ['fixture-conn-future', 'pg-future'].includes(profile.id))
        .map((profile) => [profile.id, profile.providerId, profile.availability])
        .sort()
    ).toEqual([
      ['fixture-conn-future', 'test-kv', 'unsupported'],
      ['pg-future', 'postgresql', 'unsupported']
    ]);
    for (const id of ['fixture-conn-future', 'pg-future']) {
      let error: unknown;
      try {
        await repository.getConfigById(id);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(ProviderUnavailableError);
    }
    // Every MongoDB profile of the 2.0 store still reads.
    expect(summaries.filter((profile) => profile.availability === 'available').length).toBe(
      summaries.length - 2
    );
  });

  it('a newer tab payload and a provider-query tab read as unavailable and stay as stored', async () => {
    const { dir, sqlite } = upgraded();
    sqlite.exec(
      `UPDATE tabs SET data = json_set(data, '$.version', 99) WHERE id = 'fixture-v2-tab-run'`
    );
    sqlite.exec(`INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      SELECT 'pg-tab', 'provider-query', 'Future SQL', 9, panel_id,
        '{"version":1,"providerId":"postgresql","text":"select 1"}', 1, 1
      FROM tabs WHERE id = 'fixture-v2-tab-run'`);
    const kept = () =>
      sqlite
        .query(`SELECT * FROM tabs WHERE id IN ('fixture-v2-tab-run', 'pg-tab') ORDER BY id`)
        .all();
    const before = kept();
    expect(before).toHaveLength(2);
    sqlite.close(false);
    open.splice(open.indexOf(sqlite), 1);

    expect(start(dir)).toEqual({ applied: [], changes: 0 });

    const after = store(dir, V2_STORE_FILE, false);
    const workspace = await assembleWorkspace(drizzle(after, { schema }));
    const tabs = Object.values(workspace.tabs);
    const run = tabs.find((tab) => tab.id === 'fixture-v2-tab-run');
    expect(run).toMatchObject({ type: 'query', payloadUnavailable: true });
    // A provider tab this build cannot read is an unavailable provider tab with its stored payload
    // as its text.
    const pg = tabs.find((tab) => tab.id === 'pg-tab');
    expect(pg).toMatchObject({ type: 'provider-query', unavailable: 'request' });
    expect(pg?.type === 'provider-query' && JSON.parse(pg.request.text)).toEqual({
      version: 1,
      providerId: 'postgresql',
      text: 'select 1'
    });
    // The shell the window paints first reads both the same way.
    const shell = await assembleWorkspaceShell(drizzle(after, { schema }));
    expect(shell.tabMeta['pg-tab']?.type).toBe('provider-query');
    expect(shell.tabMeta['fixture-v2-tab-run']?.connectionId).toBeUndefined();
    expect(
      after
        .query(`SELECT * FROM tabs WHERE id IN ('fixture-v2-tab-run', 'pg-tab') ORDER BY id`)
        .all()
    ).toEqual(before);
  });

  it('a future stage in the ledger stops the start before any change', () => {
    const { dir, sqlite } = upgraded();
    sqlite.exec(`INSERT INTO migration_ledger (stage_id, ordinal, app_version, applied_at,
        detected_format, backup_file)
      VALUES ('p99-from-the-future', ${STAGE_IDS.length + 1}, '2.9.0', 1, 'v2:p01-legacy-log-redaction', NULL)`);
    sqlite.close(false);
    open.splice(open.indexOf(sqlite), 1);
    const file = join(dir, V2_STORE_FILE);
    const hash = hashOf(file);
    const backups = backupsOf(dir);

    const stop = stopOf(() => start(dir));

    expect(stop.code).toBe('STORE_UNKNOWN_STAGE');
    expect(hashOf(file)).toBe(hash);
    expect(backupsOf(dir)).toEqual(backups);
  });
});

describe('the activity rows of the upgraded 2.0 store', () => {
  /**
   * What each log row of the 2.0 store means, read through the activity API after the route: one
   * 1.x row and the six rows of the 2.0 writers (README of the fixture).
   */
  const MEANING: Record<string, Row> = {
    cS7nMRzbDXeuB9mlRuG0T: {
      category: 'query',
      action: 'execute',
      state: 'success',
      origin: 'user',
      collection: 'orders',
      response: 'unavailable'
    },
    ixoDY8dzgFYpqELc4HT3u: {
      category: 'query',
      action: 'execute',
      state: 'success',
      origin: 'user',
      collection: 'orders',
      returned: '2',
      response: 'stored',
      legacyMetadata: { documentCount: 2 }
    },
    '680LFlt2UCaHdXxtZVBae': {
      category: 'administration',
      action: 'create',
      state: 'success',
      origin: 'user',
      collection: 'events',
      response: 'unavailable',
      legacyMetadata: { result: { name: 'ts_-1' } }
    },
    g682yQkiG65q5G1O6_TlR: {
      category: 'transfer',
      action: 'export',
      state: 'success',
      origin: 'user',
      collection: 'orders',
      returned: '2',
      response: 'unavailable',
      legacyMetadata: { documentCount: 2, filePath: 'orders.json', format: 'json' }
    },
    bYAbCcZFQOwOdeakP5CLC: {
      category: 'transfer',
      action: 'export',
      state: 'error',
      origin: 'user',
      collection: 'orders',
      response: 'unavailable',
      error: "EACCES: permission denied, open 'orders.csv'"
    },
    'K17gbdRttm-mPq0izrf8r': {
      category: 'query',
      action: 'execute',
      state: 'success',
      origin: 'mcp',
      collection: 'orders',
      returned: '1',
      response: 'stored',
      legacyMetadata: { documentCount: 1 }
    },
    uc48kro69lmhhpykIT_FZ: {
      category: 'transfer',
      action: 'import',
      state: 'cancelled',
      origin: 'user',
      response: 'unavailable',
      legacyMetadata: { dirPath: 'shop', format: 'json' }
    }
  };

  it('each log row reads through the activity API with its kind, target, counts, error, capture, code and AI link', async () => {
    const dir = v2DataDir();
    const codes = new Map(
      (
        store(dir).query('SELECT id, query_code FROM operation_logs').all() as {
          id: string;
          query_code: string | null;
        }[]
      ).map((row) => [row.id, row.query_code])
    );
    for (const db of open.splice(0)) db.close(false);
    start(dir);
    const reads = new ActivityReads(drizzle(store(dir), { schema }));

    const page = reads.list({ filter: { mode: 'all' }, window: undefined, pageSize: 200 });
    expect(page.rows.map((row) => row.logId).sort()).toEqual(Object.keys(MEANING).sort());
    for (const [id, meaning] of Object.entries(MEANING)) {
      const detail = reads.get(id, undefined);
      const activity = detail?.activity;
      const target = activity?.targetSnapshot;
      const native = target?.kind === 'saved' ? target.native : undefined;
      const read: Row = {
        category: activity?.category,
        action: activity?.action,
        state: activity?.state,
        origin: activity?.origin,
        ...(native && 'collection' in native && native.collection
          ? { collection: native.collection }
          : {}),
        ...(activity?.counts?.returned ? { returned: activity.counts.returned } : {}),
        response: activity?.capture.response,
        ...(activity?.error ? { error: activity.error.message } : {}),
        ...(detail?.legacyMetadata === undefined ? {} : { legacyMetadata: detail.legacyMetadata })
      };
      expect({ id, read }).toEqual({ id, read: meaning });
      expect({
        id,
        providerId: activity?.providerId,
        unavailable: activity?.detailUnavailable
      }).toEqual({
        id,
        providerId: 'mongodb',
        unavailable: undefined
      });
      expect({
        id,
        label: target?.label,
        database: native && 'database' in native ? native.database : undefined
      }).toEqual({
        id,
        label: 'Fixture SCRAM',
        database: id === '680LFlt2UCaHdXxtZVBae' ? 'analytics' : 'shop'
      });
      const code = codes.get(id);
      if (code) expect({ id, text: detail?.request?.text }).toEqual({ id, text: code });
      if (meaning['response'] === 'stored') expect(detail?.response, id).toBeDefined();
    }
    // The AI audit link of the MCP query resolves to its log row.
    const links = store(dir)
      .query('SELECT operation_log_id AS id FROM mcp_activity WHERE operation_log_id IS NOT NULL')
      .all() as { id: string }[];
    expect(links.map((link) => link.id)).toEqual(['K17gbdRttm-mPq0izrf8r']);
    for (const link of links) expect(reads.get(link.id, undefined)?.activity.origin).toBe('mcp');
  });
});
