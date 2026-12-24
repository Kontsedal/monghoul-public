/**
 * The upgrade backup: one consistent copy of a v2 store before the first pending stage of a
 * startup run.
 *
 * The first v2 launch writes none: `monghoul.db`, which it never changes, is that run's backup.
 * Every later run with a pending stage writes `backups/monghoul-v2.<UTC>.from-<version>.db`, or
 * reuses the newest one when nothing changed the store since it was written. A backup that
 * cannot be written stops startup before any stage. After every pending stage committed, only
 * the three newest backups stay, and the one the run wrote or reused always stays. A run that
 * stops deletes nothing.
 *
 * The copy is `VACUUM INTO` from the open store, so it holds every committed row, the `-wal`
 * ones too, as one plain file. SQLite creates it owner-only and refuses a file that exists, so it
 * never overwrites a file and is never readable by others. Its bytes are the store's,
 * so every secret envelope reads back with the same key.
 */
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { compareParsed, parseVersion } from '@shared/releaseVersions';
import { restrictDatabaseFiles, restrictDirectory } from '../filePermissions';
import type { ReportProgress } from '../hostLines';
import { logger } from '../logger';
import { readLedger } from './migrationLedger';
import { StoreStartupError } from './storeErrors';
import { backupTimestamp, readServedMarker } from './storeStartup';
import { vacuumInto } from './vacuumInto';

export const BACKUP_DIR = 'backups';
/** How many upgrade backups stay after a run. */
const KEPT_BACKUPS = 3;
/** An upgrade backup's name. It cannot match `monghoul.db` or `monghoul-v2.db`. */
const BACKUP_PATTERN = /^monghoul-v2\.\d{8}T\d{9}Z\.from-[A-Za-z0-9._-]+\.db$/;

/**
 * Semantic-version order (`compareParsed` in `src/shared/releaseVersions.ts`): a prerelease sorts
 * below its release, and a value that does not parse (`unknown`, `dev`) sorts below every one that
 * does.
 */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  return compareParsed(x, y);
}

type Column = { name: string };
type Version = { v: string | null };

function lastVersion(sqlite: Database): string | null {
  const columns = sqlite.query<Column, []>("SELECT name FROM pragma_table_info('ui_state')").all();
  if (!columns.some((column) => column.name === 'last_version')) return null;
  return (
    sqlite.query<Version, []>('SELECT last_version AS v FROM ui_state LIMIT 1').get()?.v ?? null
  );
}

/**
 * The version a backup returns to: the newer of `ui_state.last_version` and the newest ledger
 * row's `app_version`, in the characters a file name allows, or `unknown`.
 */
export function backupVersion(sqlite: Database): string {
  const ledger = readLedger(sqlite) ?? [];
  const candidates = [lastVersion(sqlite), ledger[ledger.length - 1]?.appVersion ?? null].filter(
    (value): value is string => value !== null && value !== ''
  );
  const newest = candidates.sort(compareVersions).pop() ?? '';
  return newest.replace(/[^A-Za-z0-9.-]/g, '_') || 'unknown';
}

const siblings = (path: string) => [path, `${path}-wal`, `${path}-shm`, `${path}-journal`];

/** True when `backups/` is a folder; a file of that name holds no backup, and writing one fails. */
const isFolder = (dir: string) => existsSync(dir) && lstatSync(dir).isDirectory();

/**
 * Deletes the `.partial` files a run that was killed while it wrote a backup left behind. Such a
 * file holds nothing the store lacks, so a delete that fails is logged and startup goes on.
 */
export function removeLeftoverBackups(dataDir: string): void {
  const dir = join(dataDir, BACKUP_DIR);
  try {
    if (!isFolder(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.partial') || !BACKUP_PATTERN.test(name.slice(0, -'.partial'.length))) {
        continue;
      }
      for (const path of siblings(join(dir, name))) rmSync(path, { force: true });
    }
  } catch (error) {
    logger.warn({ err: error }, 'Could not delete a leftover partial backup');
  }
}

/** The upgrade backups directly in `backups/`, regular files only, newest first by name. */
function upgradeBackups(dir: string): string[] {
  if (!isFolder(dir)) return [];
  return readdirSync(dir)
    .filter((name) => BACKUP_PATTERN.test(name) && lstatSync(join(dir, name)).isFile())
    .sort()
    .reverse();
}

/** The stage IDs of a ledger, in order, and the raw served marker. */
function stateOf(sqlite: Database): string {
  const head = (readLedger(sqlite) ?? []).map((row) => row.stageId);
  return JSON.stringify([head, readServedMarker(sqlite)]);
}

/**
 * True when the backup holds the store as it is now: the same ledger head and served marker. A
 * store with no served marker never matches: every such store has the same state, and the newest
 * backup could hold another store.
 */
function matches(path: string, sqlite: Database): boolean {
  if (readServedMarker(sqlite) === null) return false;
  try {
    const backup = new Database(path, { readonly: true });
    try {
      return stateOf(backup) === stateOf(sqlite);
    } finally {
      backup.close();
    }
  } catch (error) {
    logger.warn(
      { err: error, path },
      'Could not read the newest upgrade backup; writing a new one'
    );
    return false;
  }
}

/**
 * Throws when the copy at `path` does not pass `quick_check`. Exported for its tests: a
 * `VACUUM INTO` that succeeds writes a file that passes, so `prepareBackup` cannot reach the
 * failure in a test.
 */
export function checkBackupFile(path: string): void {
  const copy = new Database(path, { readonly: true });
  let check: string;
  try {
    check = String(copy.query('PRAGMA quick_check').values()[0]?.[0]);
  } finally {
    copy.close();
  }
  if (check !== 'ok') throw new Error(`the copy did not pass quick_check (${check})`);
}

/**
 * Returns the backup this run restores to, relative to the data folder: the newest upgrade
 * backup when it holds the store as it is (the same ledger head and served marker; a store with no
 * served marker never reuses one), or a new one. Throws `STORE_BACKUP_FAILED` before any
 * change when the backup cannot be written.
 */
export function prepareBackup(
  sqlite: Database,
  dataDir: string,
  options: { now?: () => Date; onProgress?: ReportProgress } = {}
): string {
  const dir = join(dataDir, BACKUP_DIR);
  const now = (options.now ?? (() => new Date()))();
  const name = `monghoul-v2.${backupTimestamp(now)}.from-${backupVersion(sqlite)}.db`;
  const target = join(dir, name);
  const partial = `${target}.partial`;
  let created = false;
  try {
    const newest = upgradeBackups(dir)[0];
    if (newest !== undefined && matches(join(dir, newest), sqlite)) {
      return `${BACKUP_DIR}/${newest}`;
    }
    if (!existsSync(dir)) {
      mkdirSync(dir, { mode: 0o700 });
      restrictDirectory(dir, { created: true });
    }
    if (existsSync(target)) throw new Error(`${BACKUP_DIR}/${name} already exists`);
    // A file of this name is not this run's, so the cleanup below must not delete it.
    if (existsSync(partial)) throw new Error(`${BACKUP_DIR}/${name}.partial already exists`);
    created = true;
    options.onProgress?.({ phase: 'backup', stage: null, backupFile: `${BACKUP_DIR}/${name}` });
    vacuumInto(sqlite, partial);
    checkBackupFile(partial);
    if (existsSync(target)) throw new Error(`${BACKUP_DIR}/${name} already exists`);
    renameSync(partial, target);
  } catch (error) {
    // `existsSync` first: when `backups` is a file, `rmSync` throws ENOTDIR even with `force`.
    if (created) {
      for (const path of siblings(partial)) if (existsSync(path)) rmSync(path, { force: true });
    }
    const reason = error instanceof Error ? error.message : String(error);
    const message = `Monghoul could not write the backup before the upgrade (${reason}).`;
    throw new StoreStartupError(
      'STORE_BACKUP_FAILED',
      `${message} The store is unchanged.`,
      null,
      null,
      error
    );
  }
  const failed = restrictDatabaseFiles(target);
  if (failed.length > 0) logger.warn({ paths: failed }, 'Could not restrict the backup file');
  logger.info({ backup: `${BACKUP_DIR}/${name}` }, 'Wrote the upgrade backup');
  return `${BACKUP_DIR}/${name}`;
}

/**
 * Keeps the `KEPT_BACKUPS` newest upgrade backups and `keep`, the one this run wrote or reused,
 * and deletes the older ones. Only regular files whose names match `BACKUP_PATTERN` are touched.
 * A delete that fails is logged and does not stop startup.
 */
export function pruneBackups(dataDir: string, keep: string | null): void {
  const dir = join(dataDir, BACKUP_DIR);
  let backups: string[];
  try {
    backups = upgradeBackups(dir);
  } catch (error) {
    // The stages committed already; a folder that cannot be read keeps every backup.
    logger.warn({ err: error }, 'Could not read the upgrade backups to prune them');
    return;
  }
  const kept = new Set(backups.slice(0, KEPT_BACKUPS));
  if (keep !== null) kept.add(keep.slice(`${BACKUP_DIR}/`.length));
  for (const name of backups) {
    if (kept.has(name)) continue;
    try {
      for (const path of siblings(join(dir, name))) rmSync(path, { force: true });
    } catch (error) {
      logger.warn({ err: error, backup: name }, 'Could not delete an old upgrade backup');
    }
  }
}
