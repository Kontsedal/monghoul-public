import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import {
  markStoreServed,
  prepareStore,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';

/**
 * The real sidecar's start on a store it cannot open, and on a stage that fails. A stop must leave
 * through `main().catch` with a non-zero exit, and the log must name the backup to restore. The
 * sidecar also writes the lines the host reads: `STORE_MIGRATING` before each slow step and
 * `STARTUP_FAILED` when it stops.
 *
 * A child process, because `AppDatabase` is a process-wide singleton. The child writes its log to
 * stdout as JSON lines (the production logger); on POSIX its log folder goes to a temporary home.
 */

const EMPTY_HASH = createHash('sha256').update('').digest('hex');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: Windows may hold a log file the child has just released.
    }
  }
});

function storeFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    if (name === 'logs' || name === 'home') continue;
    const path = join(dir, name);
    out[name] =
      name === 'backups'
        ? readdirSync(path).join(',')
        : createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return out;
}

/** A stdout line of a type the host acts on, and the time it reached this process. */
interface HostLine {
  line: Record<string, unknown>;
  at: number;
}

/** The host lines in `text`, in order; every other stdout line is the log. */
function hostLinesOf(text: string, at: number): HostLine[] {
  const found: HostLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.startsWith('{"type":')) continue;
    try {
      found.push({ line: JSON.parse(raw), at });
    } catch {
      // A line split across two chunks; the caller joins chunks at line ends.
    }
  }
  return found;
}

/**
 * Starts the real sidecar on `dataDir` and waits for it to exit. A start that serves the app runs
 * until its stdin closes, as the host stops it, so stdin closes once `SERVER_READY` is printed.
 * `preload` adds a module before the app, such as `tests/helpers/store/failingStagePreload.ts`. `lines`
 * holds the host lines with the time each one arrived, as the host would read them.
 */
async function startSidecar(
  dataDir: string,
  options: { preload?: string } = {}
): Promise<{ code: number; out: string; lines: HostLine[] }> {
  const home = join(dataDir, 'home');
  mkdirSync(home, { recursive: true });
  const command = options.preload
    ? ['bun', `--preload=${options.preload}`, 'src/sidecar/index.ts']
    : ['bun', 'run', 'src/sidecar/index.ts'];
  const proc = Bun.spawn(command, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MONGHOUL_DATA_DIR: dataDir,
      LOG_LEVEL: 'info',
      NODE_ENV: 'production',
      HOME: home,
      XDG_STATE_HOME: home,
      MIXPANEL_TOKEN: ''
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const timer = setTimeout(() => proc.kill(), 45_000);
  const lines: HostLine[] = [];
  const readStdout = async () => {
    const decoder = new TextDecoder();
    let text = '';
    let pending = '';
    let stopping = false;
    for await (const chunk of proc.stdout) {
      const decoded = decoder.decode(chunk, { stream: true });
      text += decoded;
      pending += decoded;
      const end = pending.lastIndexOf('\n');
      if (end >= 0) {
        lines.push(...hostLinesOf(pending.slice(0, end), Date.now()));
        pending = pending.slice(end + 1);
      }
      if (!stopping && text.includes('SERVER_READY')) {
        stopping = true;
        proc.stdin.end();
      }
    }
    lines.push(...hostLinesOf(pending, Date.now()));
    return text;
  };
  const [stdout, stderr, code] = await Promise.all([
    readStdout(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);
  clearTimeout(timer);
  return { code, out: `${stdout}\n${stderr}`, lines };
}

const typesOf = (lines: HostLine[]) => lines.map(({ line }) => line['type']);
const failureOf = (lines: HostLine[]) =>
  lines.find(({ line }) => line['type'] === 'STARTUP_FAILED')?.line;

describe('startup on a store this binary cannot open', () => {
  it('stops on an unknown ledger stage, exits non-zero, names the recorded backup and changes no file', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'startup-migration-'));
    dirs.push(dataDir);
    const plan = prepareStore(dataDir, { stages: STAGES, appVersion: '2.0.0-test' });
    const sqlite = new Database(plan.dbPath);
    // WAL mode, as `AppDatabase` leaves every store it served.
    sqlite.exec('PRAGMA journal_mode = WAL');
    runStages(sqlite, {
      stages: STAGES,
      appVersion: '2.0.0-test',
      detectedFormat: plan.detectedFormat,
      backupFile: null
    });
    markStoreServed(sqlite);
    sqlite
      .query(
        `INSERT INTO migration_ledger (stage_id, ordinal, app_version, applied_at, detected_format, backup_file)
         VALUES ('m99-from-the-future', ?, '2.9.0', 1, 'v2:v1-baseline', 'backups/monghoul-v2.20270101T000000000Z.from-2.8.0.db')`
      )
      .run(STAGES.length + 1);
    sqlite.close();
    mkdirSync(join(dataDir, 'backups'));
    writeFileSync(join(dataDir, 'backups', 'monghoul-v2.20270101T000000000Z.from-2.8.0.db'), '');
    const before = storeFiles(dataDir);

    const { code, out, lines } = await startSidecar(dataDir);

    expect(code).not.toBe(0);
    expect(out).not.toContain('SERVER_READY');
    expect(out).toContain('STORE_UNKNOWN_STAGE');
    // The host's line, the last host line before the exit.
    expect(typesOf(lines)).toEqual(['STARTUP_FAILED']);
    expect(failureOf(lines)).toEqual({
      type: 'STARTUP_FAILED',
      code: 'STORE_UNKNOWN_STAGE',
      message: expect.stringContaining('The store holds migration stage m99-from-the-future'),
      backupFile: 'backups/monghoul-v2.20270101T000000000Z.from-2.8.0.db',
      appVersion: '2.9.0',
      dataDir
    });
    expect(out).toContain('backups/monghoul-v2.20270101T000000000Z.from-2.8.0.db');
    expect(out).toContain('2.9.0');
    // The message names the stage: `main().catch` logs the error under pino's `err` key.
    expect(out).toContain('The store holds migration stage m99-from-the-future');
    // Every file keeps its bytes. The read-only open of the WAL-mode store may add its -shm and an
    // empty -wal (startupSequence.integration.test.ts), which hold no data.
    const after = storeFiles(dataDir);
    for (const [name, hash] of Object.entries(before))
      expect([name, after[name]]).toEqual([name, hash]);
    expect(
      Object.keys(after)
        .filter((name) => !(name in before))
        .sort()
    ).toEqual(['monghoul-v2.db-shm', 'monghoul-v2.db-wal'].filter((name) => name in after));
    expect(after['monghoul-v2.db-wal'] ?? EMPTY_HASH).toBe(EMPTY_HASH);
    expect(before[V2_STORE_FILE]).toBeDefined();
  }, 60_000);

  it('a failing stage stops startup and keeps the backup; after a restore the next launch succeeds', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'startup-migration-'));
    dirs.push(dataDir);
    const v2 = join(dataDir, V2_STORE_FILE);
    // A served store of today's stages, in WAL mode as the app leaves it.
    const plan = prepareStore(dataDir, { stages: STAGES, appVersion: '2.0.0-test' });
    const sqlite = new Database(plan.dbPath);
    sqlite.exec('PRAGMA journal_mode = WAL');
    upgradeStore(sqlite, { stages: STAGES, appVersion: '2.0.0-test', dataDir, plan });
    markStoreServed(sqlite);
    sqlite.query("INSERT INTO kv (key, value) VALUES ('fixture.before-the-run', 'kept')").run();
    sqlite.close();
    const stageIds = STAGES.map((stage) => stage.id);

    // A release with two more stages: the first commits, the second fails.
    const failed = await startSidecar(dataDir, {
      preload: './tests/helpers/store/failingStagePreload.ts'
    });

    expect(failed.code).not.toBe(0);
    expect(failed.out).not.toContain('SERVER_READY');
    expect(failed.out).toContain('STORE_STAGE_FAILED');
    expect(failed.out).toContain('Migration stage m99-test-failing failed and changed nothing');
    const backups = readdirSync(join(dataDir, 'backups'));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^monghoul-v2\.\d{8}T\d{9}Z\.from-2\.0\.0-test\.db$/);
    expect(failed.out).toContain(`backups/${backups[0]}`);
    // The host saw the backup, each stage and then the stop with the backup path.
    const backupFile = `backups/${backups[0]}`;
    expect(failed.lines.map(({ line }) => line)).toEqual([
      { type: 'STORE_MIGRATING', phase: 'backup', stage: null, backupFile },
      { type: 'STORE_MIGRATING', phase: 'stage', stage: 'm98-test-commits', backupFile },
      { type: 'STORE_MIGRATING', phase: 'stage', stage: 'm99-test-failing', backupFile },
      {
        type: 'STARTUP_FAILED',
        code: 'STORE_STAGE_FAILED',
        message: expect.stringContaining('Migration stage m99-test-failing failed'),
        backupFile,
        appVersion: null,
        dataDir
      }
    ]);
    // The failing stage rolled back; the stage before it stays, with its ledger row.
    const after = new Database(v2, { readonly: true });
    expect(
      after.query("SELECT 1 FROM sqlite_master WHERE name = 'test_failing_stage'").get()
    ).toBeNull();
    expect(readLedger(after)?.map((row) => row.stageId)).toEqual([...stageIds, 'm98-test-commits']);
    after.close();

    // Without the restore, the release that started the run stops on the stage it does not know.
    const unrestored = await startSidecar(dataDir);
    expect(unrestored.code).not.toBe(0);
    expect(unrestored.out).toContain('STORE_UNKNOWN_STAGE');
    expect(unrestored.out).toContain(`backups/${backups[0]}`);

    // The restore steps: the named backup replaces the store, and its -wal and -shm go.
    copyFileSync(join(dataDir, 'backups', backups[0] as string), v2);
    rmSync(`${v2}-wal`, { force: true });
    rmSync(`${v2}-shm`, { force: true });

    // The release that started the run opens the restored store and serves the app.
    const next = await startSidecar(dataDir);

    expect(next.out).toContain('SERVER_READY');
    expect(next.code).toBe(0);
    const restored = new Database(v2, { readonly: true });
    expect(readLedger(restored)?.map((row) => row.stageId)).toEqual(stageIds);
    expect(
      restored.query("SELECT value FROM kv WHERE key = 'fixture.before-the-run'").get()
    ).toEqual({ value: 'kept' });
    expect(
      restored.query("SELECT 1 FROM sqlite_master WHERE name = 'test_committed_stage'").get()
    ).toBeNull();
    restored.close();
  }, 120_000);
});

describe('startup progress the host reads', () => {
  it('the host side receives STORE_MIGRATING while a slow stage is still running', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'startup-migration-'));
    dirs.push(dataDir);
    const plan = prepareStore(dataDir, { stages: STAGES, appVersion: '2.0.0-test' });
    const sqlite = new Database(plan.dbPath);
    sqlite.exec('PRAGMA journal_mode = WAL');
    upgradeStore(sqlite, { stages: STAGES, appVersion: '2.0.0-test', dataDir, plan });
    markStoreServed(sqlite);
    sqlite.close();

    const { code, lines } = await startSidecar(dataDir, {
      preload: './tests/helpers/store/slowStagePreload.ts'
    });

    expect(code).toBe(0);
    expect(typesOf(lines)).toEqual(['STORE_MIGRATING', 'STORE_MIGRATING', 'SERVER_READY']);
    const slow = lines.find(({ line }) => line['stage'] === 'm97-test-slow');
    expect(slow?.line).toMatchObject({ phase: 'stage', backupFile: expect.any(String) });
    const store = new Database(join(dataDir, V2_STORE_FILE), { readonly: true });
    const ended = store.query("SELECT value FROM kv WHERE key = 'test.slowStageEndedAt'").get() as {
      value: string;
    } | null;
    store.close();
    // The stage blocks for three seconds after its line is written. A line that waited for the
    // stage to end would arrive after `ended`.
    expect(Number(ended?.value) - (slow?.at ?? Number.POSITIVE_INFINITY)).toBeGreaterThan(2000);
  }, 60_000);

  it('a store with 64 MiB free reports the startup VACUUM before it runs', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'startup-migration-'));
    dirs.push(dataDir);
    const plan = prepareStore(dataDir, { stages: STAGES, appVersion: '2.0.0-test' });
    const sqlite = new Database(plan.dbPath);
    upgradeStore(sqlite, { stages: STAGES, appVersion: '2.0.0-test', dataDir, plan });
    markStoreServed(sqlite);
    // 72 MiB of rows, then dropped: their pages stay in the file as free pages, which
    // `reclaimDiskSpace` gives back with a VACUUM above 64 MiB and half the file.
    sqlite.exec('CREATE TABLE test_filler (blob BLOB)');
    sqlite.exec(
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 72) ' +
        'INSERT INTO test_filler SELECT zeroblob(1048576) FROM n'
    );
    sqlite.exec('DROP TABLE test_filler');
    sqlite.close();

    const { code, lines } = await startSidecar(dataDir);

    expect(code).toBe(0);
    expect(lines.map(({ line }) => line).slice(0, 1)).toEqual([
      { type: 'STORE_MIGRATING', phase: 'vacuum', stage: null, backupFile: null }
    ]);
    expect(typesOf(lines)).toEqual(['STORE_MIGRATING', 'SERVER_READY']);
  }, 60_000);
});
