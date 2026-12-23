import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  markStoreServed,
  prepareStore,
  readServedMarker,
  SERVED_KEY,
  type StorePlan,
  V1_STORE_FILE,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The startup sequence in-process, on every committed v1 fixture.
 *
 * Each start runs in the order of the `AppDatabase` constructor and `app.ts`: `prepareStore`, the
 * open and the pragmas, `upgradeStore` (the backup, the stages, retention), then the served marker.
 * `AppDatabase` is a process-wide singleton, so the child-process tests drive the constructor
 * itself (`startupMigration.integration.test.ts`, `src/sidecar/platform/storage/__tests__/storageHygiene.unit.test.ts`). A child process adds no
 * coverage, so this file runs the code they drive here. No case touches a real data folder or
 * writes a fixture.
 */

const FIXTURES = join(REPO_ROOT, 'tests', 'fixtures', 'v1Stores');
const APP_VERSION = '2.0.0-test';
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; tag: string; kind: 'format' | 'seeded' }[];
};
const formats = manifest.fixtures.filter((f) => f.kind === 'format');
const seeded = manifest.fixtures.filter((f) => f.kind === 'seeded');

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

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'startup-sequence-'));
  dirs.push(dir);
  return dir;
}

/** Writes a fixture as `monghoul.db` in WAL mode, as every 1.x launch leaves it, and closes it. */
function writeV1Store(dir: string, fixture: string, extra?: (sqlite: Database) => void): string {
  const path = join(dir, V1_STORE_FILE);
  const sqlite = new Database(path);
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  extra?.(sqlite);
  sqlite.exec('PRAGMA journal_mode = WAL');
  sqlite.close();
  return path;
}

interface Start {
  plan: StorePlan;
  applied: string[];
}

/** One start, in the order of the `AppDatabase` constructor and `app.ts`. */
function start(dir: string, options: { serve?: boolean } = {}): Start {
  const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
  const sqlite = new Database(plan.dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL;');
    sqlite.exec('PRAGMA foreign_keys = ON;');
    sqlite.exec('PRAGMA busy_timeout = 5000;');
    const applied = upgradeStore(sqlite, {
      stages: STAGES,
      appVersion: APP_VERSION,
      dataDir: dir,
      plan
    });
    if (options.serve !== false) markStoreServed(sqlite);
    return { plan, applied };
  } finally {
    sqlite.close();
  }
}

function stopOf(dir: string): StoreStartupError {
  try {
    start(dir);
  } catch (error) {
    if (error instanceof StoreStartupError) return error;
    throw error;
  }
  throw new Error('the start did not stop');
}

const hashOf = (path: string) =>
  existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;

/** Every file of the data folder with its hash, and every folder, `backups/` included. */
function filesOf(dir: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        out[`${prefix}${entry.name}/`] = 'folder';
        walk(join(folder, entry.name), `${prefix}${entry.name}/`);
      } else out[`${prefix}${entry.name}`] = hashOf(join(folder, entry.name));
    }
  };
  walk(dir, '');
  return out;
}

const EMPTY_HASH = createHash('sha256').update('').digest('hex');

/**
 * A stop changes no data. Every file and folder stays, and every file keeps its bytes, except what
 * a read-only open of a WAL-mode store writes (measured): it creates the `-shm` index and an empty
 * `-wal` when they are absent, and it may rebuild an existing `-shm`. The `-shm` is SQLite's index
 * of the `-wal`, not data, and the restore steps delete both.
 */
function expectNoChange(dir: string, before: Record<string, string | null>): void {
  const after = filesOf(dir);
  for (const [name, hash] of Object.entries(before)) {
    if (name.endsWith('-shm')) expect([name, name in after]).toEqual([name, true]);
    else expect([name, after[name]]).toEqual([name, hash]);
  }
  for (const name of Object.keys(after).filter((name) => !(name in before))) {
    expect(name).toMatch(/\.db-(shm|wal)$/);
    if (name.endsWith('-wal')) expect([name, after[name]]).toEqual([name, EMPTY_HASH]);
  }
}

function withStore<T>(path: string, read: (sqlite: Database) => T): T {
  const sqlite = new Database(path, { readonly: true });
  try {
    return read(sqlite);
  } finally {
    sqlite.close();
  }
}

/** Every row of every table as sorted JSON, the served marker left out: the user's records. */
function records(path: string): Record<string, string[]> {
  return withStore(path, (sqlite) => {
    const tables = sqlite
      .query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all() as { name: string }[];
    const out: Record<string, string[]> = {};
    for (const { name } of tables) {
      const rows = sqlite.query(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[];
      out[name] = rows
        .filter((row) => name !== 'kv' || row['key'] !== SERVED_KEY)
        .map((row) => JSON.stringify(row))
        .sort();
    }
    return out;
  });
}

const ledgerOf = (path: string) => withStore(path, (sqlite) => readLedger(sqlite));
const servedCount = (path: string) =>
  withStore(path, (sqlite) => {
    const marker = readServedMarker(sqlite);
    return marker === null ? 0 : (JSON.parse(marker) as { count: number }).count;
  });
const idsOf = (path: string, table: string) =>
  withStore(path, (sqlite) =>
    (sqlite.query(`SELECT id FROM "${table}" ORDER BY id`).all() as { id: unknown }[]).map(
      (row) => row.id
    )
  );

const STAGE_IDS = STAGES.map((stage) => stage.id);

describe('a first launch from each v1 format, then a second start', () => {
  for (const format of formats) {
    it(`${format.tag}: records each stage at v1:${format.tag}, a second start applies nothing, and monghoul.db never changes`, () => {
      const dir = dataDir();
      const v1 = writeV1Store(dir, format.file);
      const v2 = join(dir, V2_STORE_FILE);
      const v1Hash = hashOf(v1);

      const first = start(dir);
      expect(first.plan).toMatchObject({
        dbPath: v2,
        kind: 'first-launch',
        detectedFormat: `v1:${format.tag}`,
        backupFile: V1_STORE_FILE,
        runDetails: null
      });
      expect(first.applied).toEqual(STAGE_IDS);
      expect(ledgerOf(v2)?.map((row) => [row.stageId, row.ordinal, row.appVersion])).toEqual(
        STAGE_IDS.map((id, index) => [id, index + 1, APP_VERSION])
      );
      expect(ledgerOf(v2)?.every((row) => row.detectedFormat === `v1:${format.tag}`)).toBe(true);

      const before = records(v2);
      const second = start(dir);
      expect(second.plan).toEqual({
        dbPath: v2,
        kind: 'v2',
        detectedFormat: `v2:${STAGE_IDS[STAGE_IDS.length - 1]}`,
        backupFile: null,
        runDetails: null
      });
      expect(second.applied).toEqual([]);
      expect(records(v2)).toEqual(before);
      expect(servedCount(v2)).toBe(2);

      expect(hashOf(v1)).toBe(v1Hash);
      expect(hashOf(`${v1}-wal`) ?? EMPTY_HASH).toBe(EMPTY_HASH);
    });
  }
});

describe('a first launch from each seeded v1 store', () => {
  for (const store of seeded) {
    it(`${store.file}: keeps the saved records, a second start changes none, and monghoul.db never changes`, () => {
      const dir = dataDir();
      const v1 = writeV1Store(dir, store.file);
      const v2 = join(dir, V2_STORE_FILE);
      const v1Hash = hashOf(v1);
      const kept = ['connections', 'favorite_queries', 'tabs', 'panels', 'snippets', 'themes'];
      const v1Ids = Object.fromEntries(kept.map((table) => [table, idsOf(v1, table)]));
      expect(v1Ids['connections']?.length).toBeGreaterThan(0);

      expect(start(dir).plan.kind).toBe('first-launch');
      for (const table of kept) expect(idsOf(v2, table)).toEqual(v1Ids[table] ?? []);

      const before = records(v2);
      expect(start(dir).applied).toEqual([]);
      expect(records(v2)).toEqual(before);
      expect(hashOf(v1)).toBe(v1Hash);
      expect(hashOf(`${v1}-wal`) ?? EMPTY_HASH).toBe(EMPTY_HASH);
    });
  }
});

describe('a fresh install', () => {
  it('records every stage as fresh with no backup, and a second start applies nothing', () => {
    const dir = dataDir();
    const v2 = join(dir, V2_STORE_FILE);

    const first = start(dir);
    expect(first.plan.kind).toBe('fresh');
    // `prepareStore` built the store and recorded the stages, so the open applies none.
    expect(first.applied).toEqual([]);
    expect(ledgerOf(v2)?.map((row) => [row.stageId, row.detectedFormat, row.backupFile])).toEqual(
      STAGE_IDS.map((id) => [id, 'fresh', null])
    );

    const before = records(v2);
    expect(start(dir).applied).toEqual([]);
    expect(records(v2)).toEqual(before);
    expect(existsSync(join(dir, V1_STORE_FILE))).toBe(false);
  });
});

describe('a first launch that stopped before it served the app', () => {
  it('is copied again from monghoul.db, and the old v2 file moves into backups/', () => {
    const dir = dataDir();
    writeV1Store(dir, 'seeded/v1.14.1-keychain.sql');
    start(dir, { serve: false });
    const v1Hash = hashOf(join(dir, V1_STORE_FILE));

    const again = start(dir);
    expect(again.plan.kind).toBe('first-launch');
    expect(again.applied).toEqual(STAGE_IDS);
    // The old file's -wal is empty, so only the file moves.
    const moved = readdirSync(join(dir, 'backups'));
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatch(/^monghoul-v2\.\d{8}T\d{9}Z\.unserved\.db$/);
    expect(ledgerOf(join(dir, 'backups', moved[0] as string))?.length).toBe(STAGES.length);
    expect(servedCount(join(dir, V2_STORE_FILE))).toBe(1);
    expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
  });
});

describe('a store this binary cannot open stops before any change', () => {
  it('a v2 ledger stage this binary does not know names the version and the recorded backup', () => {
    const dir = dataDir();
    writeV1Store(dir, 'seeded/v1.14.1-legacy.sql');
    start(dir);
    const backup = 'backups/monghoul-v2.20270101T000000000Z.from-2.8.0.db';
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    sqlite
      .query(
        `INSERT INTO migration_ledger (stage_id, ordinal, app_version, applied_at, detected_format, backup_file)
         VALUES ('m99-from-the-future', ?, '2.9.0', 1, 'v2:v1-baseline', ?)`
      )
      .run(STAGES.length + 1, backup);
    sqlite.close();
    mkdirSync(join(dir, 'backups'));
    writeFileSync(join(dir, backup), '');
    const before = filesOf(dir);

    const stop = stopOf(dir);
    expect(stop.code).toBe('STORE_UNKNOWN_STAGE');
    expect(stop.backupFile).toBe(backup);
    expect(stop.appVersion).toBe('2.9.0');
    expectNoChange(dir, before);
  });

  it('an unknown stage that only the -wal of a killed sidecar holds stops, and no data changes', () => {
    const dir = dataDir();
    writeV1Store(dir, 'seeded/v1.14.1-keychain.sql');
    start(dir);
    const v2 = join(dir, V2_STORE_FILE);
    // The files a killed sidecar leaves: the row is only in the -wal, and a -shm is beside it.
    const writer = new Database(v2);
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    writer
      .query(
        `INSERT INTO migration_ledger (stage_id, ordinal, app_version, applied_at, detected_format)
         VALUES ('m99-from-the-future', ?, '2.9.0', 1, 'v2:v1-baseline')`
      )
      .run(STAGES.length + 1);
    const saved = ['', '-wal', '-shm'].map((suffix) => [suffix, readFileSync(`${v2}${suffix}`)]);
    writer.close();
    for (const [suffix, bytes] of saved) writeFileSync(`${v2}${suffix}`, bytes as Buffer);
    const before = filesOf(dir);
    expect(before[`${V2_STORE_FILE}-wal`]).not.toBe(EMPTY_HASH);

    const stop = stopOf(dir);
    expect([stop.code, stop.appVersion, stop.backupFile]).toEqual([
      'STORE_UNKNOWN_STAGE',
      '2.9.0',
      null
    ]);
    expectNoChange(dir, before);
  });

  it('a known stage at another place in the ledger stops', () => {
    const dir = dataDir();
    writeV1Store(dir, 'seeded/v1.11.0-legacy.sql');
    start(dir);
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    // A place no stage holds, so the ledger's UNIQUE(ordinal) allows it.
    sqlite
      .query("UPDATE migration_ledger SET ordinal = ? WHERE stage_id = 'v1-baseline'")
      .run(STAGES.length + 1);
    sqlite.close();
    const before = filesOf(dir);

    expect(stopOf(dir).code).toBe('STORE_UNKNOWN_STAGE');
    expectNoChange(dir, before);
  });

  it('a monghoul.db with a trigger stops before the copy', () => {
    const dir = dataDir();
    writeV1Store(dir, 'seeded/v1.14.1-keychain.sql', (sqlite) =>
      sqlite.exec(
        'CREATE TRIGGER audit_connections AFTER DELETE ON connections BEGIN SELECT 1; END'
      )
    );
    const before = filesOf(dir);

    expect(stopOf(dir).code).toBe('STORE_UNKNOWN_OBJECT');
    expectNoChange(dir, before);
  });

  it('a monghoul.db without a table every v1 release creates stops before the copy', () => {
    const dir = dataDir();
    writeV1Store(dir, 'seeded/v1.4.19-plaintext.sql', (sqlite) =>
      sqlite.exec('DROP TABLE connections')
    );
    const before = filesOf(dir);

    expect(stopOf(dir).code).toBe('STORE_SHAPE_CONFLICT');
    expectNoChange(dir, before);
  });
});
