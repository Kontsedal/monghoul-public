import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoreProgress } from '@sidecar/platform/hostLines';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { BACKUP_DIR } from '@sidecar/platform/storage/storeBackup';
import { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  markStoreServed,
  prepareStore,
  V1_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The progress a start reports before each slow step: the first-launch copy, a new backup, each
 * pending stage. `AppDatabase` writes each one as a `STORE_MIGRATING` line; the startup `VACUUM` is
 * in `database.ts` and runs in the child-process test.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const APP_VERSION = '2.0.0-test';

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
  const dir = mkdtempSync(join(tmpdir(), 'store-progress-'));
  dirs.push(dir);
  return dir;
}

function laterStage(id: string, fails = false): MigrationStage {
  return {
    id,
    rebuilds: () => [],
    drops: { columns: [], tables: [] },
    apply(sqlite) {
      sqlite.exec(`CREATE TABLE ${id.replace(/-/g, '_')} (id INTEGER PRIMARY KEY)`);
      if (fails) throw new Error(`${id} failed`);
      return undefined;
    }
  };
}

/**
 * One start in the order of the `AppDatabase` constructor. Returns what it reported and the code
 * of its stop, if it stopped.
 */
function start(
  dir: string,
  stages: readonly MigrationStage[],
  observe?: (progress: StoreProgress) => void
): { reported: StoreProgress[]; stop: string | null } {
  const reported: StoreProgress[] = [];
  const onProgress = (progress: StoreProgress) => {
    observe?.(progress);
    reported.push(progress);
  };
  const plan = prepareStore(dir, { stages, appVersion: APP_VERSION, onProgress });
  const sqlite = new Database(plan.dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
    upgradeStore(sqlite, { stages, appVersion: APP_VERSION, dataDir: dir, plan, onProgress });
    markStoreServed(sqlite);
  } catch (error) {
    if (!(error instanceof StoreStartupError)) throw error;
    return { reported, stop: error.code };
  } finally {
    sqlite.close();
  }
  return { reported, stop: null };
}

function v1Store(dir: string): void {
  const sqlite = new Database(join(dir, V1_STORE_FILE));
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, 'formats/v1.14.0.sql'), 'utf8')}\nCOMMIT;`);
  sqlite.close();
}

/** The size of `path`, or null when it does not exist: what a slow step has written so far. */
const sizeOf = (path: string) => (existsSync(path) ? statSync(path).size : null);

describe('startup progress', () => {
  it('the copy line comes before the copy: the temporary file and the v2 file are absent', () => {
    const dir = dataDir();
    v1Store(dir);
    const seen: Record<string, number | null>[] = [];

    start(dir, STAGES, (progress) => {
      if (progress.phase !== 'copy') return;
      seen.push({
        partial: sizeOf(join(dir, 'monghoul-v2.db.partial')),
        store: sizeOf(join(dir, 'monghoul-v2.db'))
      });
    });

    expect(seen).toEqual([{ partial: null, store: null }]);
  });

  it('the backup line comes before the backup: its .partial and the backup are absent', () => {
    const dir = dataDir();
    start(dir, STAGES);
    const seen: Record<string, number | null>[] = [];

    start(dir, [...STAGES, laterStage('m09-later')], (progress) => {
      if (progress.phase !== 'backup' || progress.backupFile === null) return;
      const backup = join(dir, progress.backupFile);
      seen.push({ partial: sizeOf(`${backup}.partial`), backup: sizeOf(backup) });
    });

    expect(seen).toEqual([{ partial: null, backup: null }]);
  });

  it('a first launch reports the copy, then each stage, with monghoul.db as the backup', () => {
    const dir = dataDir();
    v1Store(dir);

    expect(start(dir, [...STAGES, laterStage('m09-later')]).reported).toEqual([
      { phase: 'copy', stage: null, backupFile: V1_STORE_FILE },
      ...STAGES.map((stage) => ({
        phase: 'stage' as const,
        stage: stage.id,
        backupFile: V1_STORE_FILE
      })),
      { phase: 'stage', stage: 'm09-later', backupFile: V1_STORE_FILE }
    ]);
  });

  it('a v2 store with a pending stage reports the new backup, then the stage', () => {
    const dir = dataDir();
    start(dir, STAGES);

    const { reported } = start(dir, [...STAGES, laterStage('m09-later')]);

    expect(reported.map((progress) => progress.phase)).toEqual(['backup', 'stage']);
    const backupFile = reported[0]?.backupFile ?? null;
    expect(backupFile).toMatch(new RegExp(`^${BACKUP_DIR}/monghoul-v2\\.\\d{8}T\\d{9}Z\\.from-`));
    expect(reported[1]).toEqual({ phase: 'stage', stage: 'm09-later', backupFile });
  });

  it('a reused backup reports no backup step, and the stage names the reused file', () => {
    const dir = dataDir();
    start(dir, STAGES);
    const first = start(dir, [...STAGES, laterStage('m09-later', true)]);
    expect(first.reported.map((progress) => progress.phase)).toEqual(['backup', 'stage']);
    expect(first.stop).toBe('STORE_STAGE_FAILED');

    const second = start(dir, [...STAGES, laterStage('m09-later', true)]);

    expect(second).toEqual({
      reported: [
        { phase: 'stage', stage: 'm09-later', backupFile: first.reported[0]?.backupFile ?? null }
      ],
      stop: 'STORE_STAGE_FAILED'
    });
  });

  it('a fresh install and a second start report nothing', () => {
    const dir = dataDir();
    expect(start(dir, STAGES)).toEqual({ reported: [], stop: null });
    expect(start(dir, STAGES)).toEqual({ reported: [], stop: null });
  });
});
