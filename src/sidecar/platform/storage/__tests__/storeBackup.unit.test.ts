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
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { logger } from '@sidecar/platform/logger';
import { readLedger } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import * as schema from '@sidecar/platform/storage/schema';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import {
  BACKUP_DIR,
  backupVersion,
  checkBackupFile,
  compareVersions,
  prepareBackup
} from '@sidecar/platform/storage/storeBackup';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  backupTimestamp,
  markStoreServed,
  prepareStore,
  V1_STORE_FILE,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * The upgrade backup of a v2 store with a pending stage. Each case builds a data folder whose store
 * has run today's stages and then starts it with one more stage, the way a later 2.x release finds
 * a 2.0 store.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const isPosix = process.platform !== 'win32';
const APP_VERSION = '2.0.0-test';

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
  const dir = mkdtempSync(join(tmpdir(), 'store-backup-'));
  dirs.push(dir);
  return dir;
}

/** A stage a later release adds: it creates a table, or fails. */
function laterStage(fails = false): MigrationStage {
  return {
    id: 'm09-later',
    rebuilds: () => [],
    drops: { columns: [], tables: [] },
    apply(sqlite) {
      sqlite.exec('CREATE TABLE later_table (id INTEGER PRIMARY KEY)');
      if (fails) throw new Error('the later stage failed');
      return undefined;
    }
  };
}

const withLater = (fails = false) => [...STAGES, laterStage(fails)];

/** One start, in the order of the `AppDatabase` constructor and `app.ts`. */
function start(dir: string, stages: readonly MigrationStage[], now?: () => Date): string[] {
  const plan = prepareStore(dir, { stages, appVersion: APP_VERSION });
  const sqlite = new Database(plan.dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
    const applied = upgradeStore(sqlite, {
      stages,
      appVersion: APP_VERSION,
      dataDir: dir,
      plan,
      now
    });
    markStoreServed(sqlite);
    return applied;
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

/** A served v2 store, fresh or copied from a v1 fixture, that has run today's stages. */
function servedStore(fixture?: string): string {
  const dir = dataDir();
  if (fixture) {
    const sqlite = new Database(join(dir, V1_STORE_FILE));
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
    sqlite.close();
  }
  start(dir, STAGES);
  return dir;
}

const backupsOf = (dir: string) =>
  existsSync(join(dir, BACKUP_DIR)) ? readdirSync(join(dir, BACKUP_DIR)).sort() : [];
const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const at = (iso: string) => () => new Date(iso);
const oldBackup = (dir: string, stamp: string, version = '1.14.1') => {
  mkdirSync(join(dir, BACKUP_DIR), { recursive: true });
  const name = `monghoul-v2.${stamp}.from-${version}.db`;
  writeFileSync(join(dir, BACKUP_DIR, name), `an older backup ${stamp}`);
  return name;
};

function ledgerIds(path: string): string[] {
  const sqlite = new Database(path, { readonly: true });
  open.push(sqlite);
  return (readLedger(sqlite) ?? []).map((row) => row.stageId);
}

describe('the backup of a run', () => {
  it('is written before the first pending stage and named by the stage it returns to', () => {
    const dir = servedStore();
    expect(start(dir, withLater(), at('2026-10-07T12:00:00.000Z'))).toEqual(['m09-later']);

    const name = 'monghoul-v2.20261007T120000000Z.from-2.0.0-test.db';
    expect(backupsOf(dir)).toEqual([name]);
    // The backup is the store before the stage: today's ledger, no later table.
    expect(ledgerIds(join(dir, BACKUP_DIR, name))).toEqual(STAGES.map((stage) => stage.id));
    const ledger = readLedger(new Database(join(dir, V2_STORE_FILE), { readonly: true }));
    expect(ledger?.[ledger.length - 1]).toMatchObject({
      stageId: 'm09-later',
      backupFile: `${BACKUP_DIR}/${name}`,
      detectedFormat: `v2:${STAGES[STAGES.length - 1]?.id}`
    });
  });

  it('a copy of a live WAL store holds the same rows', () => {
    const dir = servedStore();
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    open.push(sqlite);
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
    const insert = sqlite.query('INSERT INTO kv (key, value) VALUES (?, ?)');
    for (let i = 0; i < 200; i++) insert.run(`fixture.${i}`, 'x'.repeat(100));
    expect(statSync(join(dir, `${V2_STORE_FILE}-wal`)).size).toBeGreaterThan(0);

    const backup = prepareBackup(sqlite, dir, { now: at('2026-10-07T12:00:00.000Z') });

    const copy = new Database(join(dir, backup), { readonly: true });
    open.push(copy);
    const rows = (db: Database) => db.query('SELECT key, value FROM kv ORDER BY key').all();
    expect(rows(copy)).toEqual(rows(sqlite));
    expect(copy.query('PRAGMA quick_check').values()).toEqual([['ok']]);
  });

  it('a v2 file with no ledger and no v1 file gets a backup before v1-baseline', () => {
    // The stages change this file in place, and no monghoul.db is beside it to restore.
    const dir = dataDir();
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(
      `BEGIN;\n${readFileSync(join(FIXTURES, 'seeded/v1.4.19-plaintext.sql'), 'utf8')}\nCOMMIT;`
    );
    sqlite.close();

    expect(start(dir, STAGES, at('2026-10-07T12:00:00.000Z'))).toEqual(STAGES.map((s) => s.id));

    const [name] = backupsOf(dir);
    expect(name).toMatch(/^monghoul-v2\.20261007T120000000Z\.from-[A-Za-z0-9.-]+\.db$/);
    // The backup is the file before the stage: no ledger, and the legacy table still there.
    const copy = new Database(join(dir, BACKUP_DIR, name as string), { readonly: true });
    open.push(copy);
    expect(readLedger(copy)).toBeNull();
    expect(
      copy.query("SELECT 1 FROM sqlite_master WHERE name = 'sidebar_folders'").get()
    ).not.toBeNull();
    const store = new Database(join(dir, V2_STORE_FILE), { readonly: true });
    open.push(store);
    expect(readLedger(store)?.[0]?.backupFile).toBe(`${BACKUP_DIR}/${name}`);
  });

  it('a backup that fails after its file exists leaves no file behind', () => {
    // VACUUM INTO refuses to run inside a transaction, after the .partial file was created.
    const dir = servedStore();
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    open.push(sqlite);
    sqlite.exec('BEGIN');
    const stop = stopOf(() => prepareBackup(sqlite, dir, { now: at('2026-10-07T12:00:00.000Z') }));
    sqlite.exec('ROLLBACK');

    expect(stop.code).toBe('STORE_BACKUP_FAILED');
    expect(stop.message).toContain('cannot VACUUM from within a transaction');
    expect(backupsOf(dir)).toEqual([]);
  });

  it('never overwrites a .partial file of the same name', () => {
    const dir = servedStore();
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    open.push(sqlite);
    const now = new Date('2026-10-07T12:00:00.000Z');
    const partial = `monghoul-v2.${backupTimestamp(now)}.from-${backupVersion(sqlite)}.db.partial`;
    mkdirSync(join(dir, BACKUP_DIR));
    writeFileSync(join(dir, BACKUP_DIR, partial), 'another run is writing this');

    const stop = stopOf(() => prepareBackup(sqlite, dir, { now: () => now }));

    expect(stop.code).toBe('STORE_BACKUP_FAILED');
    expect(readFileSync(join(dir, BACKUP_DIR, partial), 'utf8')).toBe(
      'another run is writing this'
    );
  });

  it('a copy that does not pass quick_check is refused', () => {
    const dir = dataDir();
    const damaged = join(dir, 'damaged.db');
    const sqlite = new Database(damaged);
    sqlite.exec('CREATE TABLE t (x TEXT)');
    const insert = sqlite.query('INSERT INTO t VALUES (?)');
    sqlite.transaction(() => {
      for (let i = 0; i < 300; i++) insert.run('x'.repeat(200));
    })();
    sqlite.close();
    const bytes = readFileSync(damaged);
    bytes.fill(0xff, 4096, bytes.length);
    writeFileSync(damaged, bytes);
    writeFileSync(join(dir, 'not-sqlite.db'), 'not a database'.repeat(400));

    expect(() => checkBackupFile(damaged)).toThrow();
    // Free pages the header no longer lists: quick_check reports them as a result, not as an error.
    const orphaned = join(dir, 'orphaned.db');
    const store = new Database(orphaned);
    store.exec('CREATE TABLE t (x TEXT)');
    const fill = store.query('INSERT INTO t VALUES (?)');
    store.transaction(() => {
      for (let i = 0; i < 200; i++) fill.run('x'.repeat(500));
    })();
    store.exec('DELETE FROM t');
    store.close();
    const header = readFileSync(orphaned);
    header.writeUInt32BE(0, 32); // the first free-list page
    header.writeUInt32BE(0, 36); // the number of free-list pages
    writeFileSync(orphaned, header);
    expect(() => checkBackupFile(orphaned)).toThrow(/did not pass quick_check \(.*never used/s);
    expect(() => checkBackupFile(join(dir, 'not-sqlite.db'))).toThrow();
    expect(() => checkBackupFile(join(dir, 'missing.db'))).toThrow();
  });

  it('never overwrites a file', () => {
    const dir = servedStore();
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    open.push(sqlite);
    const now = new Date('2026-10-07T12:00:00.000Z');
    const name = `monghoul-v2.${backupTimestamp(now)}.from-${backupVersion(sqlite)}.db`;
    mkdirSync(join(dir, BACKUP_DIR));
    writeFileSync(join(dir, BACKUP_DIR, name), 'a file that is not the backup');

    const stop = stopOf(() => prepareBackup(sqlite, dir, { now: () => now }));

    expect(stop.code).toBe('STORE_BACKUP_FAILED');
    expect(readFileSync(join(dir, BACKUP_DIR, name), 'utf8')).toBe('a file that is not the backup');
    expect(backupsOf(dir)).toEqual([name]);
  });

  it('a backup that cannot be written stops startup before any change', () => {
    const dir = servedStore();
    // A file where the folder goes: nothing can be written into it.
    writeFileSync(join(dir, BACKUP_DIR), 'not a folder');

    const stop = stopOf(() => start(dir, withLater()));

    expect([stop.code, stop.backupFile]).toEqual(['STORE_BACKUP_FAILED', null]);
    expect(ledgerIds(join(dir, V2_STORE_FILE))).toEqual(STAGES.map((stage) => stage.id));
    const store = new Database(join(dir, V2_STORE_FILE), { readonly: true });
    open.push(store);
    expect(store.query("SELECT 1 FROM sqlite_master WHERE name = 'later_table'").get()).toBeNull();
  });

  it.if(isPosix)('the backup is owner-only', () => {
    const dir = servedStore();
    start(dir, withLater());
    const [name] = backupsOf(dir);
    expect(statSync(join(dir, BACKUP_DIR)).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, BACKUP_DIR, name as string)).mode & 0o777).toBe(0o600);
  });

  for (const [fixture, state] of [
    ['seeded/v1.14.1-keychain.sql', 'keychain'],
    ['seeded/v1.14.1-legacy.sql', 'legacy']
  ] as const) {
    it(`a ${state} store's backup reads back with the same key`, async () => {
      const dir = servedStore(fixture);
      start(dir, withLater());
      const [name] = backupsOf(dir);

      const secretsOf = async (path: string) => {
        const sqlite = new Database(path, { readonly: true });
        open.push(sqlite);
        const deviceId = (
          sqlite.query('SELECT device_id FROM ui_state').get() as {
            device_id: string;
          }
        ).device_id;
        const repository = new ConnectionsRepository(
          drizzle(sqlite, { schema }),
          testSecretsProvider(state, deviceId)
        );
        return (await repository.getAll()).map((c) => [c.id, c.password, c.sshConfig?.password]);
      };

      const fromBackup = await secretsOf(join(dir, BACKUP_DIR, name as string));
      expect(fromBackup).toEqual(await secretsOf(join(dir, V2_STORE_FILE)));
      expect(fromBackup.flat()).toContain('fixture-password-a');
      expect(fromBackup.flat()).toContain('fixture-ssh-secret');
    });
  }
});

describe('backups across runs', () => {
  it('keeps three upgrade backups and never deletes the v1 file', () => {
    const dir = servedStore('formats/v1.14.0.sql');
    const v1 = hashOf(join(dir, V1_STORE_FILE));
    for (const stamp of [
      '20200101T000000000Z',
      '20210101T000000000Z',
      '20220101T000000000Z',
      '20230101T000000000Z'
    ]) {
      oldBackup(dir, stamp);
    }

    start(dir, withLater(), at('2026-10-07T12:00:00.000Z'));

    expect(backupsOf(dir)).toEqual([
      'monghoul-v2.20220101T000000000Z.from-1.14.1.db',
      'monghoul-v2.20230101T000000000Z.from-1.14.1.db',
      'monghoul-v2.20261007T120000000Z.from-2.0.0-test.db'
    ]);
    expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1);
  });

  it('retention never deletes a file that does not match the backup name', () => {
    const dir = servedStore();
    for (const stamp of ['20200101T000000000Z', '20210101T000000000Z', '20220101T000000000Z']) {
      oldBackup(dir, stamp);
    }
    const others = [
      'monghoul-v2.20190101T000000000Z.unserved.db',
      'monghoul-v2.20190101T000000000Z.from-1.0.0.db.bak',
      'notes.txt'
    ];
    for (const name of others) writeFileSync(join(dir, BACKUP_DIR, name), 'kept');
    // A folder with the newest backup's name is not a regular file: retention neither counts it
    // among the three it keeps nor deletes it.
    const folder = 'monghoul-v2.20990101T000000000Z.from-9.9.9.db';
    mkdirSync(join(dir, BACKUP_DIR, folder));

    start(dir, withLater(), at('2026-10-07T12:00:00.000Z'));

    for (const name of [...others, folder]) expect(backupsOf(dir)).toContain(name);
    // The three newest regular backups stay: the run's, 2022 and 2021.
    expect(backupsOf(dir)).toContain('monghoul-v2.20210101T000000000Z.from-1.14.1.db');
    expect(backupsOf(dir)).toContain('monghoul-v2.20220101T000000000Z.from-1.14.1.db');
    expect(backupsOf(dir)).not.toContain('monghoul-v2.20200101T000000000Z.from-1.14.1.db');
  });

  it('a run that stops deletes no backup', () => {
    const dir = servedStore();
    const old = ['20200101T000000000Z', '20210101T000000000Z', '20220101T000000000Z'].map((stamp) =>
      oldBackup(dir, stamp)
    );

    const stop = stopOf(() => start(dir, withLater(true), at('2026-10-07T12:00:00.000Z')));

    const written = 'monghoul-v2.20261007T120000000Z.from-2.0.0-test.db';
    expect([stop.code, stop.backupFile]).toEqual([
      'STORE_STAGE_FAILED',
      `${BACKUP_DIR}/${written}`
    ]);
    expect(backupsOf(dir)).toEqual([...old, written]);
    expect(ledgerIds(join(dir, V2_STORE_FILE))).toEqual(STAGES.map((stage) => stage.id));
  });

  it('a failed run reuses the newest backup when the ledger head is unchanged', () => {
    const dir = servedStore();
    const first = stopOf(() => start(dir, withLater(true), at('2026-10-07T12:00:00.000Z')));
    const second = stopOf(() => start(dir, withLater(true), at('2026-10-07T13:00:00.000Z')));

    expect(second.backupFile).toBe(first.backupFile);
    expect(backupsOf(dir)).toEqual(['monghoul-v2.20261007T120000000Z.from-2.0.0-test.db']);
  });

  it('a store with no served marker never reuses a backup', () => {
    // A v2 file with no ledger and no monghoul.db: every such store has the same ledger head and
    // no marker, so the newest backup could hold another store.
    const dir = dataDir();
    const sqlite = new Database(join(dir, V2_STORE_FILE));
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, 'formats/v1.14.0.sql'), 'utf8')}\nCOMMIT;`);
    sqlite.close();

    // Each run commits v1-baseline once, then fails at the later stage, and never serves the app.
    for (const hour of ['10', '11', '12']) {
      stopOf(() => start(dir, withLater(true), at(`2026-10-07T${hour}:00:00.000Z`)));
    }
    expect(backupsOf(dir)).toHaveLength(3);
  });

  it('a backup is not reused after a startup served the app', () => {
    const dir = servedStore();
    const first = stopOf(() => start(dir, withLater(true), at('2026-10-07T12:00:00.000Z')));
    // The release before the later stage starts and serves the app: same ledger head, new marker.
    start(dir, STAGES);
    const second = stopOf(() => start(dir, withLater(true), at('2026-10-07T13:00:00.000Z')));

    expect(second.backupFile).not.toBe(first.backupFile);
    expect(backupsOf(dir)).toHaveLength(2);
  });

  it('retention never deletes the backup the run wrote or reused', () => {
    // The clock moved back: the run's own backup is older by name than three others.
    const dir = servedStore();
    for (const stamp of ['20270101T000000000Z', '20280101T000000000Z', '20290101T000000000Z']) {
      oldBackup(dir, stamp);
    }

    start(dir, withLater(), at('2026-10-07T12:00:00.000Z'));

    expect(backupsOf(dir)).toContain('monghoul-v2.20261007T120000000Z.from-2.0.0-test.db');
    expect(backupsOf(dir)).toHaveLength(4);
  });

  it('a failed delete of an old backup is logged, and startup goes on', () => {
    const dir = servedStore();
    const old = ['20200101T000000000Z', '20210101T000000000Z', '20220101T000000000Z'].map((stamp) =>
      oldBackup(dir, stamp)
    );
    // A folder where the oldest backup's -wal would be: deleting it as a file fails everywhere.
    mkdirSync(join(dir, BACKUP_DIR, `${old[0]}-wal`));
    const warn = spyOn(logger, 'warn');
    try {
      expect(start(dir, withLater(), at('2026-10-07T12:00:00.000Z'))).toEqual(['m09-later']);
      expect(warn.mock.calls.map((call) => call[1])).toContain(
        'Could not delete an old upgrade backup'
      );
    } finally {
      warn.mockRestore();
    }
    expect(backupsOf(dir)).toContain(`${old[0]}-wal`);
  });

  it('a failed delete of a leftover .partial backup is logged, and startup goes on', () => {
    const dir = servedStore();
    mkdirSync(join(dir, BACKUP_DIR));
    const partial = 'monghoul-v2.20200101T000000000Z.from-1.0.0.db.partial';
    writeFileSync(join(dir, BACKUP_DIR, partial), 'half a backup');
    // A folder where its -wal would be: deleting it as a file fails everywhere.
    mkdirSync(join(dir, BACKUP_DIR, `${partial}-wal`));
    const warn = spyOn(logger, 'warn');
    try {
      expect(start(dir, STAGES)).toEqual([]);
      expect(warn.mock.calls.map((call) => call[1])).toContain(
        'Could not delete a leftover partial backup'
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('a leftover .partial backup is deleted at the next start', () => {
    const dir = servedStore();
    mkdirSync(join(dir, BACKUP_DIR));
    const partial = 'monghoul-v2.20200101T000000000Z.from-1.0.0.db.partial';
    writeFileSync(join(dir, BACKUP_DIR, partial), 'half a backup');
    writeFileSync(join(dir, BACKUP_DIR, `${partial}-journal`), 'half a journal');
    writeFileSync(join(dir, BACKUP_DIR, 'notes.partial'), 'not a backup');

    start(dir, STAGES);

    expect(backupsOf(dir)).toEqual(['notes.partial']);
  });
});

describe('the version in a backup name', () => {
  function storeWith(lastVersion: string | null, ledgerVersion: string): Database {
    const sqlite = new Database(':memory:');
    open.push(sqlite);
    sqlite.exec(`
      CREATE TABLE ui_state (id INTEGER PRIMARY KEY, last_version TEXT);
      CREATE TABLE migration_ledger (stage_id TEXT PRIMARY KEY, ordinal INTEGER, app_version TEXT,
        applied_at INTEGER, detected_format TEXT, backup_file TEXT, details TEXT);
    `);
    sqlite.query('INSERT INTO ui_state VALUES (1, ?)').run(lastVersion);
    sqlite
      .query("INSERT INTO migration_ledger VALUES ('v1-baseline', 1, ?, 1, 'fresh', NULL, NULL)")
      .run(ledgerVersion);
    return sqlite;
  }

  it("a backup name holds the store's last version", () => {
    expect(backupVersion(storeWith('1.14.1', '2.0.0-rc.1'))).toBe('2.0.0-rc.1');
    expect(backupVersion(storeWith('2.0.0', '2.0.0-rc.1'))).toBe('2.0.0');
    expect(backupVersion(storeWith('dev', '2.0.0-rc.2'))).toBe('2.0.0-rc.2');
    expect(backupVersion(storeWith(null, 'v 1/2'))).toBe('v_1_2');
    expect(backupVersion(storeWith(null, ''))).toBe('unknown');
  });

  it('a release candidate names the backup until its final release, as the rehearsal runs', () => {
    expect(backupVersion(storeWith('2.3.0', '3.0.0-rc.1'))).toBe('3.0.0-rc.1');
    expect(backupVersion(storeWith('3.0.0-rc.1', '3.0.0-rc.2'))).toBe('3.0.0-rc.2');
    expect(backupVersion(storeWith('3.0.0', '3.0.0-rc.1'))).toBe('3.0.0');
    expect(backupVersion(storeWith('3.0.0-rc.1', 'dev'))).toBe('3.0.0-rc.1');
    expect(compareVersions('3.0.0-rc.1', '3.0.0')).toBeLessThan(0);
    expect(compareVersions('unknown', '3.0.0-rc.1')).toBeLessThan(0);
    expect(compareVersions('dev', 'unknown')).toBe(0);
  });

  it('orders versions as semantic versions, a prerelease below its release', () => {
    const sorted = [
      '2.0.0',
      'dev',
      '2.0.0-rc.10',
      '1.14.1',
      '2.0.0-rc.2',
      '2.0.0-beta',
      '10.0.0'
    ].sort(compareVersions);
    expect(sorted).toEqual([
      'dev',
      '1.14.1',
      '2.0.0-beta',
      '2.0.0-rc.2',
      '2.0.0-rc.10',
      '2.0.0',
      '10.0.0'
    ]);
  });
});
