import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isOwnedByApp,
  restrictDatabaseStore,
  STORE_MARKERS
} from '@sidecar/platform/filePermissions';
import { logger } from '@sidecar/platform/logger';
import { LEDGER_TABLE_SQL, readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { v1BaselineStage } from '@sidecar/platform/storage/stages/v1Baseline';
import { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  checkCopy,
  markStoreServed,
  PARTIAL_STORE_FILE,
  prepareStore,
  readServedMarker,
  type StorePlan,
  V1_STORE_FILE,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The store choice of every start, on temporary data folders built from the committed v1
 * fixtures. No case touches a real data folder.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const isPosix = process.platform !== 'win32';
const options = { stages: STAGES, appVersion: '2.0.0-test' };
/** The detected format of a store that ran every stage of this build. */
const HEAD_FORMAT = `v2:${STAGES[STAGES.length - 1]?.id}`;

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

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-startup-'));
  dirs.push(dir);
  return dir;
}

/** Writes a fixture as a store file, closed, in rollback-journal mode. */
function writeStore(path: string, fixture: string, extra?: (sqlite: Database) => void): void {
  const sqlite = new Database(path);
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  extra?.(sqlite);
  sqlite.close();
}

const hashOf = (path: string) =>
  existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;

function filesOf(dir: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(folder, entry.name), `${prefix}${entry.name}/`);
      else out[`${prefix}${entry.name}`] = hashOf(join(folder, entry.name));
    }
  };
  walk(dir, '');
  return out;
}

/** Opens a plan's store as `AppDatabase` does and applies the pending stages. */
function openPlan(plan: StorePlan): Database {
  const sqlite = new Database(plan.dbPath);
  open.push(sqlite);
  runStages(sqlite, {
    stages: STAGES,
    appVersion: options.appVersion,
    detectedFormat: plan.detectedFormat,
    backupFile: plan.backupFile,
    runDetails: plan.runDetails
  });
  return sqlite;
}

const stopOf = (dir: string) => {
  try {
    prepareStore(dir, options);
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'started';
};

const count = (sqlite: Database, table: string) =>
  (sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

/**
 * Leaves the files a killed writer leaves: `write` runs in WAL mode with no checkpoint, and the
 * store, its `-wal` with frames and its `-shm` are put back as they were before the close, which
 * would otherwise checkpoint and delete the log.
 */
function crashImage(path: string, write: (sqlite: Database) => void): void {
  const writer = new Database(path);
  writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
  write(writer);
  const saved = ['', '-wal', '-shm'].map((suffix) => [suffix, readFileSync(`${path}${suffix}`)]);
  writer.close();
  for (const [suffix, bytes] of saved) writeFileSync(`${path}${suffix}`, bytes as Buffer);
  expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
}

/** A `-wal` with frames of another store: SQLite applies such a log to a new file of its name. */
function foreignWal(): { wal: Buffer; shm: Buffer } {
  const other = join(dataDir(), 'other.db');
  crashImage(other, (sqlite) => {
    sqlite.exec('CREATE TABLE other_only (id INTEGER PRIMARY KEY, body TEXT)');
    const insert = sqlite.query('INSERT INTO other_only (body) VALUES (?)');
    for (let i = 0; i < 50; i++) insert.run('x'.repeat(400));
  });
  return { wal: readFileSync(`${other}-wal`), shm: readFileSync(`${other}-shm`) };
}

/** The store passes `quick_check` and holds nothing of the foreign log. */
function expectNoForeignFrames(sqlite: Database): void {
  expect(sqlite.query('PRAGMA quick_check').values()).toEqual([['ok']]);
  expect(sqlite.query("SELECT 1 FROM sqlite_master WHERE name = 'other_only'").get()).toBeNull();
}

describe('a fresh install', () => {
  it('an empty data folder is a fresh install that records every stage with fresh and no backup', () => {
    const dir = dataDir();
    const plan = prepareStore(dir, options);

    expect([plan.kind, plan.detectedFormat, plan.backupFile]).toEqual(['fresh', 'fresh', null]);
    const sqlite = openPlan(plan);
    expect(
      readLedger(sqlite)?.map((r) => [r.stageId, r.ordinal, r.detectedFormat, r.backupFile])
    ).toEqual(STAGES.map((s, i) => [s.id, i + 1, 'fresh', null]));
    expect(existsSync(join(dir, PARTIAL_STORE_FILE))).toBe(false);
  });

  it('a fresh install whose transaction fails leaves no v2 store, and the next start succeeds', () => {
    const dir = dataDir();
    // Two stages with one ID: the second ledger row breaks the primary key inside the transaction.
    let stop: StoreStartupError | null = null;
    try {
      prepareStore(dir, { ...options, stages: [v1BaselineStage, v1BaselineStage] });
    } catch (error) {
      stop = error as StoreStartupError;
    }
    expect(stop).toBeInstanceOf(StoreStartupError);
    expect(stop?.code).toBe('STORE_FRESH_FAILED');
    expect(stop?.message).toContain('UNIQUE constraint failed');
    expect(existsSync(join(dir, V2_STORE_FILE))).toBe(false);

    expect(prepareStore(dir, options).kind).toBe('fresh');
    expect(readdirSync(dir).filter((name) => name.includes('.partial'))).toEqual([]);
  });

  it('a fresh install that failed before its commit is a fresh install at the next start', () => {
    const dir = dataDir();
    // A v2 file with no tables, as an interrupted fresh install of an older build left it.
    new Database(join(dir, V2_STORE_FILE)).close();
    expect(prepareStore(dir, options).kind).toBe('fresh');
  });

  it('an empty monghoul.db is a fresh install and stays unchanged', () => {
    const dir = dataDir();
    writeFileSync(join(dir, V1_STORE_FILE), '');
    expect(prepareStore(dir, options).kind).toBe('fresh');
    expect(statSync(join(dir, V1_STORE_FILE)).size).toBe(0);
  });

  it('a monghoul.db with no tables is a fresh install and stays unchanged', () => {
    const dir = dataDir();
    const v1 = join(dir, V1_STORE_FILE);
    const sqlite = new Database(v1);
    sqlite.exec('PRAGMA user_version = 7');
    sqlite.close();
    // A SQLite header and no tables, unlike the 0-byte case above.
    expect(statSync(v1).size).toBeGreaterThan(0);
    const before = hashOf(v1);
    expect(prepareStore(dir, options).kind).toBe('fresh');
    expect(hashOf(v1)).toBe(before);
  });

  it('only monghoul-v6.db present is a fresh install and the old file is unchanged', () => {
    const dir = dataDir();
    writeStore(join(dir, 'monghoul-v6.db'), 'formats/v1.4.0.sql');
    const before = hashOf(join(dir, 'monghoul-v6.db'));
    expect(prepareStore(dir, options).kind).toBe('fresh');
    expect(hashOf(join(dir, 'monghoul-v6.db'))).toBe(before);
  });

  it('a fresh v2 install proves the data folder is the app’s', () => {
    const dir = dataDir();
    prepareStore(dir, options);
    expect(isOwnedByApp(dir, { marker: STORE_MARKERS })).toBe(true);
  });

  it.if(isPosix)('a fresh v2 install restricts the data folder', () => {
    const dir = dataDir();
    const plan = prepareStore(dir, options);
    restrictDatabaseStore(plan.dbPath, dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(plan.dbPath).mode & 0o777).toBe(0o600);
  });
});

describe('the first v2 launch', () => {
  it('copies monghoul.db into monghoul-v2.db, and the v1 file and its -wal never change', () => {
    const dir = dataDir();
    const v1 = join(dir, V1_STORE_FILE);
    writeStore(v1, 'seeded/v1.14.1-keychain.sql');
    // A crashed 1.x session: the last rows are in the -wal only. The writer stays open, so the
    // -wal stays on disk while the copy reads it.
    const writer = new Database(v1);
    open.push(writer);
    writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
    writer.exec("INSERT INTO kv (key, value) VALUES ('fixture.last', 'in the wal')");
    const before = { db: hashOf(v1), wal: hashOf(`${v1}-wal`) };
    expect(before.wal).not.toBeNull();

    const plan = prepareStore(dir, options);

    expect([plan.kind, plan.detectedFormat, plan.backupFile]).toEqual([
      'first-launch',
      'v1:v1.14.0',
      V1_STORE_FILE
    ]);
    expect({ db: hashOf(v1), wal: hashOf(`${v1}-wal`) }).toEqual(before);
    const sqlite = openPlan(plan);
    expect(sqlite.query("SELECT value FROM kv WHERE key = 'fixture.last'").get()).toEqual({
      value: 'in the wal'
    });
    expect(count(sqlite, 'connections')).toBe(count(writer, 'connections'));
    expect(readLedger(sqlite)?.[0]).toMatchObject({
      stageId: 'v1-baseline',
      detectedFormat: 'v1:v1.14.0',
      backupFile: V1_STORE_FILE
    });
  });

  it.if(isPosix)('creates the copy owner-only', () => {
    const dir = dataDir();
    writeStore(join(dir, V1_STORE_FILE), 'formats/v1.14.0.sql');
    expect(statSync(prepareStore(dir, options).dbPath).mode & 0o777).toBe(0o600);
  });

  it('orphan monghoul-v2.db-wal and -shm are deleted before the copy takes the v2 name', () => {
    // A log with real frames: SQLite ignores a log with a bad header, so text would prove nothing.
    const dir = dataDir();
    writeStore(join(dir, V1_STORE_FILE), 'seeded/v1.11.0-legacy.sql');
    const { wal, shm } = foreignWal();
    writeFileSync(join(dir, `${V2_STORE_FILE}-wal`), wal);
    writeFileSync(join(dir, `${V2_STORE_FILE}-shm`), shm);

    const sqlite = openPlan(prepareStore(dir, options));

    expectNoForeignFrames(sqlite);
    expect(count(sqlite, 'connections')).toBeGreaterThan(0);
  });

  it('orphan monghoul-v2.db-wal and -shm are deleted before a fresh install takes the v2 name', () => {
    const dir = dataDir();
    const { wal, shm } = foreignWal();
    writeFileSync(join(dir, `${V2_STORE_FILE}-wal`), wal);
    writeFileSync(join(dir, `${V2_STORE_FILE}-shm`), shm);

    const plan = prepareStore(dir, options);

    expect(plan.kind).toBe('fresh');
    const sqlite = openPlan(plan);
    expectNoForeignFrames(sqlite);
    expect(readLedger(sqlite)?.map((row) => row.detectedFormat)).toEqual(STAGES.map(() => 'fresh'));
  });

  it('a v2 file with no ledger is replaced with its -wal, which never reaches the new copy', () => {
    const dir = dataDir();
    const v2 = join(dir, V2_STORE_FILE);
    writeStore(v2, 'formats/v1.14.0.sql');
    crashImage(v2, (sqlite) => {
      sqlite.exec('CREATE TABLE other_only (id INTEGER PRIMARY KEY, body TEXT)');
      sqlite.exec("INSERT INTO kv (key, value) VALUES ('fixture.half-copy', 'in the wal')");
    });
    writeStore(join(dir, V1_STORE_FILE), 'seeded/v1.14.1-keychain.sql');

    const sqlite = openPlan(prepareStore(dir, options));

    expectNoForeignFrames(sqlite);
    expect(sqlite.query("SELECT 1 FROM kv WHERE key = 'fixture.half-copy'").get()).toBeNull();
    expect(count(sqlite, 'connections')).toBeGreaterThan(0);
  });

  it('the v1 file is opened read-only and its bytes never change', () => {
    // A killed 1.x sidecar: the last rows are only in the -wal, and no connection is open. A
    // read-write open would checkpoint them into monghoul.db and delete the -wal.
    const dir = dataDir();
    const v1 = join(dir, V1_STORE_FILE);
    writeStore(v1, 'seeded/v1.14.1-keychain.sql');
    crashImage(v1, (sqlite) =>
      sqlite.exec("INSERT INTO kv (key, value) VALUES ('fixture.last', 'in the wal')")
    );
    const before = { db: hashOf(v1), wal: hashOf(`${v1}-wal`) };

    const sqlite = openPlan(prepareStore(dir, options));

    // The -shm is SQLite's index of the -wal, which a read-only open may rebuild.
    expect({ db: hashOf(v1), wal: hashOf(`${v1}-wal`) }).toEqual(before);
    expect(sqlite.query("SELECT value FROM kv WHERE key = 'fixture.last'").get()).toEqual({
      value: 'in the wal'
    });
  });

  it('a leftover temporary file is deleted at the next start, and no v2 file is left by it', () => {
    // The files a copy killed before its rename leaves: the copy writes only the temporary name.
    const dir = dataDir();
    writeFileSync(join(dir, PARTIAL_STORE_FILE), 'half a copy');
    writeFileSync(join(dir, `${PARTIAL_STORE_FILE}-wal`), 'half a log');
    writeFileSync(join(dir, `${PARTIAL_STORE_FILE}-shm`), 'half an index');
    writeStore(join(dir, V1_STORE_FILE), 'formats/v1.12.2.sql');

    const plan = prepareStore(dir, options);

    expect(plan.kind).toBe('first-launch');
    expect(readdirSync(dir).filter((f) => f.includes('.partial'))).toEqual([]);
  });

  it('a failed copy stops startup and leaves monghoul.db unchanged', () => {
    const dir = dataDir();
    const v1 = join(dir, V1_STORE_FILE);
    writeStore(v1, 'formats/v1.14.0.sql', (sqlite) => {
      // An unknown table with enough rows to span pages, which inspection keeps and never reads.
      sqlite.exec('CREATE TABLE user_bulk (id INTEGER PRIMARY KEY, body TEXT)');
      const insert = sqlite.query('INSERT INTO user_bulk (body) VALUES (?)');
      // One transaction: 400 commits each sync the disk, which takes seconds on Linux.
      sqlite.transaction(() => {
        for (let i = 0; i < 400; i++) insert.run('x'.repeat(500));
      })();
    });
    // Damage the table's root page: the copy must read it, inspection does not.
    const root = new Database(v1, { readonly: true });
    const { rootpage } = root
      .query("SELECT rootpage FROM sqlite_master WHERE name = 'user_bulk'")
      .get() as {
      rootpage: number;
    };
    const pageSize = (root.query('PRAGMA page_size').get() as { page_size: number }).page_size;
    root.close();
    const bytes = readFileSync(v1);
    bytes.fill(0xff, (rootpage - 1) * pageSize, (rootpage - 1) * pageSize + 64);
    writeFileSync(v1, bytes);
    const before = hashOf(v1);

    expect(stopOf(dir)).toBe('STORE_COPY_FAILED');
    expect(hashOf(v1)).toBe(before);
    expect(readdirSync(dir).filter((f) => f.startsWith('monghoul-v2'))).toEqual([]);
  });

  it('a copy that fails quick_check is deleted and stops startup', () => {
    const dir = dataDir();
    const damaged = join(dir, PARTIAL_STORE_FILE);
    writeStore(damaged, 'formats/v1.14.0.sql');
    const bytes = readFileSync(damaged);
    // Page 2 onward: the schema page still reads, so the check runs and reports the damage.
    bytes.fill(0xff, 4096, bytes.length);
    writeFileSync(damaged, bytes);
    const notSqlite = join(dir, 'not-sqlite.partial');
    writeFileSync(notSqlite, 'not a database'.repeat(400));

    for (const path of [damaged, notSqlite]) {
      expect(() => checkCopy(path)).toThrow(/did not pass quick_check/);
      expect(existsSync(path)).toBe(false);
    }
  });

  it('a 0-byte monghoul.db with a -wal stops and keeps both files', () => {
    const dir = dataDir();
    writeFileSync(join(dir, V1_STORE_FILE), '');
    writeFileSync(join(dir, `${V1_STORE_FILE}-wal`), 'the only copy of the data');
    const before = filesOf(dir);
    expect(stopOf(dir)).toBe('STORE_NOT_SQLITE');
    expect(filesOf(dir)).toEqual(before);
  });

  it('a monghoul.db that is not SQLite stops before any change', () => {
    const dir = dataDir();
    writeFileSync(join(dir, V1_STORE_FILE), 'this is a text file, not a database'.repeat(200));
    const before = filesOf(dir);
    expect(stopOf(dir)).toBe('STORE_NOT_SQLITE');
    expect(filesOf(dir)).toEqual(before);
  });

  it('monghoul-v5.db and monghoul-v6.db beside the store stay unchanged', () => {
    const dir = dataDir();
    writeStore(join(dir, V1_STORE_FILE), 'formats/v1.14.0.sql');
    writeFileSync(join(dir, 'monghoul-v5.db'), 'old');
    writeFileSync(join(dir, 'monghoul-v6.db'), 'older');
    prepareStore(dir, options);
    expect([
      readFileSync(join(dir, 'monghoul-v5.db'), 'utf8'),
      readFileSync(join(dir, 'monghoul-v6.db'), 'utf8')
    ]).toEqual(['old', 'older']);
  });
});

describe('a v2 store', () => {
  /** A data folder whose v2 store has run the stages, served or not, with monghoul.db beside or not. */
  function v2Store(served: boolean, withV1: boolean): string {
    const dir = dataDir();
    writeStore(join(dir, V1_STORE_FILE), 'seeded/v1.14.1-legacy.sql');
    const sqlite = openPlan(prepareStore(dir, options));
    sqlite.exec("INSERT INTO kv (key, value) VALUES ('fixture.v2-work', 'done in 2.x')");
    if (served) markStoreServed(sqlite);
    sqlite.close();
    open.splice(open.indexOf(sqlite), 1);
    if (!withV1) rmSync(join(dir, V1_STORE_FILE));
    return dir;
  }

  const v2Work = (dir: string) => {
    const sqlite = new Database(join(dir, V2_STORE_FILE), { readonly: true });
    try {
      return sqlite.query("SELECT value FROM kv WHERE key = 'fixture.v2-work'").get();
    } finally {
      sqlite.close();
    }
  };

  it('a served v2 store is the store, and monghoul.db beside it is not read', () => {
    const dir = v2Store(true, true);
    writeFileSync(join(dir, V1_STORE_FILE), 'damaged, and never read');
    const plan = prepareStore(dir, options);
    expect([plan.kind, plan.detectedFormat]).toEqual(['v2', HEAD_FORMAT]);
    expect(v2Work(dir)).toEqual({ value: 'done in 2.x' });
  });

  it('a second start applies no stage, writes no ledger row and no backup, and changes only the served marker', () => {
    const dir = v2Store(true, false);
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    open.push(sqlite);
    const rows = readLedger(sqlite);
    const marker = readServedMarker(sqlite);
    const userRows = () =>
      sqlite.query("SELECT key, value FROM kv WHERE key NOT LIKE 'startup.%' ORDER BY key").all();
    const before = userRows();

    const plan = prepareStore(dir, options);
    expect(
      runStages(sqlite, {
        stages: STAGES,
        appVersion: 'x',
        detectedFormat: plan.detectedFormat,
        backupFile: null
      })
    ).toEqual([]);
    markStoreServed(sqlite);

    expect(readLedger(sqlite)).toEqual(rows);
    expect(existsSync(join(dir, 'backups'))).toBe(false);
    expect(userRows()).toEqual(before);
    const [was, now] = [JSON.parse(marker ?? '{}'), JSON.parse(readServedMarker(sqlite) ?? '{}')];
    expect(now.count).toBe(was.count + 1);
    expect(now.id).not.toBe(was.id);
  });

  it('a first launch that stopped in a later stage is copied again, and the old file moves aside', () => {
    const dir = v2Store(false, true);
    const plan = prepareStore(dir, options);

    expect([plan.kind, plan.backupFile]).toEqual(['first-launch', V1_STORE_FILE]);
    expect(v2Work(dir)).toBeNull();
    const kept = readdirSync(join(dir, 'backups'));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^monghoul-v2\.\d{8}T\d{9}Z\.unserved\.db$/);
  });

  it('only the newest never-served copy stays in backups/', () => {
    // Two first launches that stopped before they served the app, each copied again.
    const dir = v2Store(false, true);
    const at = (iso: string) => ({ ...options, now: () => new Date(iso) });
    openPlan(prepareStore(dir, at('2026-10-07T10:00:00.000Z'))).close();
    open.length = 0;
    writeFileSync(join(dir, 'backups', 'notes.txt'), 'not a copy');

    prepareStore(dir, at('2026-10-07T11:00:00.000Z'));

    expect(readdirSync(join(dir, 'backups')).sort()).toEqual([
      'monghoul-v2.20261007T110000000Z.unserved.db',
      'notes.txt'
    ]);
  });

  it('a failed delete of an older never-served copy is logged, and startup goes on', () => {
    const dir = v2Store(false, true);
    const older = 'monghoul-v2.20200101T000000000Z.unserved.db';
    mkdirSync(join(dir, 'backups'));
    writeFileSync(join(dir, 'backups', older), 'an older copy');
    // A folder where its -wal would be: deleting it as a file fails everywhere.
    mkdirSync(join(dir, 'backups', `${older}-wal`));
    const warn = spyOn(logger, 'warn');
    try {
      expect(prepareStore(dir, options).kind).toBe('first-launch');
      expect(warn.mock.calls.map((call) => call[1])).toContain(
        'Could not delete an older never-served copy'
      );
    } finally {
      warn.mockRestore();
    }
    expect(readdirSync(join(dir, 'backups'))).toContain(older);
  });

  it('a never-served v2 file killed with frames in its -wal moves aside with that -wal', () => {
    const dir = v2Store(false, true);
    crashImage(join(dir, V2_STORE_FILE), (sqlite) =>
      sqlite.exec("INSERT INTO kv (key, value) VALUES ('fixture.wal-only', 'in the wal')")
    );

    expect(prepareStore(dir, options).kind).toBe('first-launch');

    const kept = readdirSync(join(dir, 'backups')).sort();
    expect(kept).toHaveLength(2);
    expect(kept[1]).toBe(`${kept[0]}-wal`);
    const moved = new Database(join(dir, 'backups', kept[0] as string));
    open.push(moved);
    expect(moved.query("SELECT value FROM kv WHERE key = 'fixture.wal-only'").get()).toEqual({
      value: 'in the wal'
    });
  });

  it('a v2 file with no ledger is replaced by a new copy of monghoul.db', () => {
    const dir = dataDir();
    writeStore(join(dir, V2_STORE_FILE), 'formats/v1.14.0.sql', (sqlite) =>
      sqlite.exec("INSERT INTO kv (key, value) VALUES ('fixture.half-copy', 'x')")
    );
    writeStore(join(dir, V1_STORE_FILE), 'seeded/v1.14.1-keychain.sql');

    const sqlite = openPlan(prepareStore(dir, options));

    expect(sqlite.query("SELECT 1 FROM kv WHERE key = 'fixture.half-copy'").get()).toBeNull();
    expect(count(sqlite, 'connections')).toBeGreaterThan(0);
  });

  it('a v2 file with no ledger and no v1 file is inspected as a v1 copy', () => {
    const dir = dataDir();
    writeStore(join(dir, V2_STORE_FILE), 'formats/v1.12.0.sql');
    const plan = prepareStore(dir, options);
    expect([plan.kind, plan.dbPath, plan.detectedFormat, plan.backupFile]).toEqual([
      'first-launch',
      join(dir, V2_STORE_FILE),
      'v1:v1.12.0',
      null
    ]);
  });

  it('a never-served v2 file with a ledger and no monghoul.db beside it is the store', () => {
    const dir = v2Store(false, false);
    const plan = prepareStore(dir, options);
    expect([plan.kind, plan.detectedFormat, plan.backupFile]).toEqual(['v2', HEAD_FORMAT, null]);
    expect(v2Work(dir)).toEqual({ value: 'done in 2.x' });
    expect(existsSync(join(dir, 'backups'))).toBe(false);
  });

  it('a 0-byte monghoul-v2.db with a -wal stops and keeps both files', () => {
    const dir = dataDir();
    writeFileSync(join(dir, V2_STORE_FILE), '');
    writeFileSync(join(dir, `${V2_STORE_FILE}-wal`), 'the only copy of the data');
    writeStore(join(dir, V1_STORE_FILE), 'formats/v1.14.0.sql');
    const before = filesOf(dir);
    expect(stopOf(dir)).toBe('STORE_NOT_SQLITE');
    expect(filesOf(dir)).toEqual(before);
  });

  it('a failed write of the served marker throws, which stops startup', () => {
    const dir = v2Store(true, false);
    const readOnly = new Database(join(dir, V2_STORE_FILE), { readonly: true });
    open.push(readOnly);
    expect(() => markStoreServed(readOnly)).toThrow(/readonly/);
  });

  it('a served marker that is not the JSON startup writes counts as 0 and is written again', () => {
    const dir = v2Store(true, false);
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    open.push(sqlite);
    for (const value of ['not json', 'null', '{"count":"three"}']) {
      sqlite.query("UPDATE kv SET value = ? WHERE key = 'startup.served'").run(value);
      markStoreServed(sqlite);
      expect({ value, count: JSON.parse(readServedMarker(sqlite) ?? '{}').count }).toEqual({
        value,
        count: 1
      });
    }
  });

  it('a damaged monghoul.db beside a never-served v2 file stops and keeps the v2 file', () => {
    const dir = v2Store(false, true);
    writeFileSync(join(dir, V1_STORE_FILE), 'damaged'.repeat(200));
    const before = hashOf(join(dir, V2_STORE_FILE));
    expect(stopOf(dir)).toBe('STORE_NOT_SQLITE');
    expect(hashOf(join(dir, V2_STORE_FILE))).toBe(before);
  });

  it('a damaged monghoul-v2.db stops and is kept', () => {
    const dir = dataDir();
    writeFileSync(join(dir, V2_STORE_FILE), 'not a database'.repeat(200));
    writeStore(join(dir, V1_STORE_FILE), 'formats/v1.14.0.sql');
    const before = filesOf(dir);
    expect(stopOf(dir)).toBe('STORE_NOT_SQLITE');
    expect(filesOf(dir)).toEqual(before);
  });

  it('a monghoul-v2.db that SQLite cannot open stops with the open error and is kept', () => {
    // A folder in the place of the file: SQLite refuses it for a reason that is not the content.
    const dir = dataDir();
    mkdirSync(join(dir, V2_STORE_FILE));
    writeStore(join(dir, V1_STORE_FILE), 'formats/v1.14.0.sql');
    const before = filesOf(dir);
    // Windows refuses the open; Linux opens the folder and fails on the first read.
    let stop: unknown = null;
    try {
      prepareStore(dir, options);
    } catch (error) {
      stop = error;
    }
    expect(stop).not.toBeInstanceOf(StoreStartupError);
    expect(String(stop)).toMatch(/unable to open database file|disk I\/O error/);
    expect(filesOf(dir)).toEqual(before);
    expect(statSync(join(dir, V2_STORE_FILE)).isDirectory()).toBe(true);
  });

  it('an empty ledger table stops before any change', () => {
    for (const ddl of [
      LEDGER_TABLE_SQL,
      'CREATE TABLE migration_ledger (stage_id TEXT PRIMARY KEY)'
    ]) {
      const dir = dataDir();
      writeStore(join(dir, V2_STORE_FILE), 'formats/v1.14.0.sql', (sqlite) => sqlite.exec(ddl));
      const before = filesOf(dir);
      expect({ ddl, stop: stopOf(dir) }).toEqual({ ddl, stop: 'STORE_SHAPE_CONFLICT' });
      expect(filesOf(dir)).toEqual(before);
    }
  });

  it('a ledger with an unknown stage changes no file', () => {
    const dir = v2Store(true, true);
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    sqlite
      .query(
        `INSERT INTO migration_ledger (stage_id, ordinal, app_version, applied_at, detected_format, backup_file)
         VALUES ('m99-from-the-future', ?, '2.9.0', 1, ?, 'backups/x.db')`
      )
      .run(STAGES.length + 1, HEAD_FORMAT);
    sqlite.close();
    mkdirSync(join(dir, 'backups'));
    writeFileSync(join(dir, 'backups', 'x.db'), '');
    const before = filesOf(dir);

    expect(stopOf(dir)).toBe('STORE_UNKNOWN_STAGE');
    expect(filesOf(dir)).toEqual(before);
  });
});
