/**
 * Chooses the store a start opens, before anything changes a store.
 *
 * v2 keeps its own file, `monghoul-v2.db`. The first v2 launch copies the v1 file `monghoul.db`
 * into it through a checked temporary file and never writes `monghoul.db`, which stays as the
 * pre-v2 backup and is what a v1 binary opens after a downgrade. The checks run in this order:
 *
 * 1. A leftover temporary file from an interrupted start is deleted.
 * 2. A damaged `monghoul-v2.db` (not SQLite, or 0 bytes with a non-empty `-wal`) or one with an
 *    empty ledger table stops, and is kept.
 * 3. A v2 file with a ledger is checked against the stage list (the unknown-stage stop). It is the
 *    store, unless no v2 start ever served it and `monghoul.db` is beside it: then `monghoul.db`
 *    is copied again, and the old v2 file moves into `backups/` as `.unserved.db`.
 * 4. A v2 file with no ledger never served the app, because services start only after every
 *    stage. With `monghoul.db` beside it, `monghoul.db` is copied again over it. With no
 *    `monghoul.db`, it is a fresh install when it holds no tables, and a v1 copy otherwise.
 * 5. With no v2 file, `monghoul.db` is inspected and copied; with neither, it is a fresh install.
 *
 *
 * A copy or fresh install is built under a temporary name (owner-only via `VACUUM INTO`), passes
 * `quick_check`, has stale `-wal` and `-shm` files removed, and is then renamed.
 */
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs';
import { join } from 'node:path';
import { restrictDirectory } from '../filePermissions';
import type { ReportProgress } from '../hostLines';
import { logger } from '../logger';
import { ensureDefaultWorkspace } from './defaultWorkspace';
import { checkLedger, readLedger, recordFreshInstall } from './migrationLedger';
import { createTables } from './schemaSql';
import type { MigrationStage, StageDetails } from './stages/stage';
import { StoreStartupError } from './storeErrors';
import { inspectV1Store } from './storeInspection';
import { vacuumInto } from './vacuumInto';

export const V2_STORE_FILE = 'monghoul-v2.db';
export const V1_STORE_FILE = 'monghoul.db';
export const PARTIAL_STORE_FILE = `${V2_STORE_FILE}.partial`;
/** The reserved kv key every start that served the app rewrites. */
export const SERVED_KEY = 'startup.served';

export interface StorePlan {
  dbPath: string;
  /** What the start found: a fresh install, a v1 store copied into v2, or a v2 store. */
  kind: 'fresh' | 'first-launch' | 'v2';
  detectedFormat: string;
  /** The backup that returns to the state before this run, relative to the data folder. */
  backupFile: string | null;
  /** What inspection kept and counted, for the first stage's ledger row. */
  runDetails: StageDetails | null;
}

export interface PrepareStoreOptions {
  stages: readonly MigrationStage[];
  appVersion: string;
  now?: () => Date;
  /** Called before the copy of `monghoul.db`, the slow step of a first launch. */
  onProgress?: ReportProgress;
}

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? null;

function removeQuietly(path: string): void {
  rmSync(path, { force: true });
}

function removeWithSiblings(path: string): void {
  removeQuietly(`${path}-wal`);
  removeQuietly(`${path}-shm`);
  removeQuietly(path);
}

/** A main file of 0 bytes with a non-empty `-wal`: opening it would delete the `-wal`. */
function refuseEmptyWithWal(path: string, name: string): void {
  if (sizeOf(path) === 0 && (sizeOf(`${path}-wal`) ?? 0) > 0) {
    throw new StoreStartupError(
      'STORE_NOT_SQLITE',
      `${name} is empty but its write-ahead log is not. Monghoul left both files as they are.`
    );
  }
}

/** Opens a store read-only, or stops when the file is not SQLite. */
function openReadOnly(path: string, name: string): Database {
  try {
    const sqlite = new Database(path, { readonly: true });
    sqlite.query('SELECT count(*) FROM sqlite_master').get();
    return sqlite;
  } catch (error) {
    if (error instanceof Error && /not a database|file is encrypted/i.test(error.message)) {
      throw new StoreStartupError(
        'STORE_NOT_SQLITE',
        `${name} is not a SQLite database. Monghoul left it as it is.`
      );
    }
    throw error;
  }
}

function tableCount(sqlite: Database): number {
  return (
    sqlite
      .query(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .get() as { n: number }
  ).n;
}

/** The raw served marker, or null when the store has no kv table or no marker. */
export function readServedMarker(sqlite: Database): string | null {
  const hasKv =
    sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get() !== null;
  if (!hasKv) return null;
  const row = sqlite.query('SELECT value FROM kv WHERE key = ?').get(SERVED_KEY) as {
    value: string;
  } | null;
  return row?.value ?? null;
}

/** Mark this start as served, after the stages and the sweep; a failure stops startup. */
export function markStoreServed(sqlite: Database): void {
  sqlite
    .query(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .run(SERVED_KEY, JSON.stringify({ count: servedCount(sqlite) + 1, id: randomUUID() }));
}

/** A damaged marker counts as 0 and is rewritten, so it never stops later starts. */
function servedCount(sqlite: Database): number {
  const previous = readServedMarker(sqlite);
  if (previous === null) return 0;
  try {
    const parsed = JSON.parse(previous) as { count?: unknown } | null;
    return typeof parsed?.count === 'number' ? parsed.count : 0;
  } catch {
    return 0;
  }
}

/** `YYYYMMDDTHHMMSSmmmZ` in UTC: fixed width, so names sort by time as text. */
export function backupTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, '');
}

function backupsDir(dataDir: string): string {
  const dir = join(dataDir, 'backups');
  if (!existsSync(dir)) {
    mkdirSync(dir, { mode: 0o700 });
    restrictDirectory(dir, { created: true });
  }
  return dir;
}

/**
 * `quick_check` a copy, deleting it on failure; exported, since `prepareStore` cannot reach the
 * failure.
 */
export function checkCopy(path: string): void {
  let result: string;
  try {
    const copy = new Database(path, { readonly: true });
    try {
      result = String(copy.query('PRAGMA quick_check').values()[0]?.[0]);
    } finally {
      copy.close();
    }
  } catch (error) {
    result = error instanceof Error ? error.message : String(error);
  }
  if (result !== 'ok') {
    removeQuietly(path);
    throw new StoreStartupError(
      'STORE_COPY_FAILED',
      `The copy of ${V1_STORE_FILE} did not pass quick_check (${result}). ${V1_STORE_FILE} is unchanged.`
    );
  }
}

/** A new empty file, owner-only from its first byte, that the fresh install fills. */
function createPartial(dataDir: string): string {
  const partial = join(dataDir, PARTIAL_STORE_FILE);
  closeSync(openSync(partial, 'wx', 0o600));
  return partial;
}

type Replace = 'none' | 'ledger-less' | 'unserved';

/** Copy `monghoul.db` in, or null when it is absent or empty. */
function copyFromV1(
  dataDir: string,
  options: PrepareStoreOptions,
  replace: Replace
): StorePlan | null {
  const v1 = join(dataDir, V1_STORE_FILE);
  const v2 = join(dataDir, V2_STORE_FILE);
  if (!existsSync(v1)) return null;
  refuseEmptyWithWal(v1, V1_STORE_FILE);
  if (sizeOf(v1) === 0) return null;
  const source = openReadOnly(v1, V1_STORE_FILE);
  let partial: string;
  let inspection: ReturnType<typeof inspectV1Store>;
  try {
    if (tableCount(source) === 0) return null;
    inspection = inspectV1Store(source, options.stages);
    // `prepareStore` deleted any leftover file of this name, and `vacuumInto` creates it.
    partial = join(dataDir, PARTIAL_STORE_FILE);
    options.onProgress?.({ phase: 'copy', stage: null, backupFile: V1_STORE_FILE });
    try {
      vacuumInto(source, partial);
    } catch (error) {
      removeQuietly(partial);
      throw new StoreStartupError(
        'STORE_COPY_FAILED',
        `Monghoul could not copy ${V1_STORE_FILE} (${error instanceof Error ? error.message : String(error)}). ${V1_STORE_FILE} is unchanged.`
      );
    }
  } finally {
    source.close();
  }
  checkCopy(partial);

  if (replace === 'unserved') {
    // The old file never served the app, but it has a ledger: keep it, outside the retention
    // pattern, rather than delete it.
    const name = `monghoul-v2.${backupTimestamp((options.now ?? (() => new Date()))())}.unserved.db`;
    const target = join(backupsDir(dataDir), name);
    renameSync(v2, target);
    // Only a -wal with frames holds data. The read-only open in `readV2State` creates an empty
    // one beside a WAL-mode store, and the line below deletes it.
    if ((sizeOf(`${v2}-wal`) ?? 0) > 0) renameSync(`${v2}-wal`, `${target}-wal`);
    pruneUnserved(join(dataDir, 'backups'), name);
  }
  removeQuietly(`${v2}-wal`);
  removeQuietly(`${v2}-shm`);
  renameSync(partial, v2);
  return {
    dbPath: v2,
    kind: 'first-launch',
    detectedFormat: inspection.detectedFormat,
    backupFile: V1_STORE_FILE,
    runDetails: inspection.details
  };
}

const UNSERVED_PATTERN = /^monghoul-v2\.\d{8}T\d{9}Z\.unserved\.db$/;

/** Keep only the newest never-served copy; failed deletes are logged. */
function pruneUnserved(dir: string, keep: string): void {
  for (const name of readdirSync(dir)) {
    if (name === keep || !UNSERVED_PATTERN.test(name)) continue;
    try {
      removeQuietly(join(dir, `${name}-wal`));
      removeQuietly(join(dir, name));
    } catch (error) {
      logger.warn({ err: error, file: name }, 'Could not delete an older never-served copy');
    }
  }
}

/**
 * Builds a fresh store under the temporary name and renames it: the head schema, the default
 * workspace and every stage recorded as `fresh`, in one transaction.
 */
function freshInstall(dataDir: string, options: PrepareStoreOptions): StorePlan {
  const v2 = join(dataDir, V2_STORE_FILE);
  const partial = createPartial(dataDir);
  const sqlite = new Database(partial);
  try {
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      createTables(sqlite);
      ensureDefaultWorkspace(sqlite);
      recordFreshInstall(sqlite, { stages: options.stages, appVersion: options.appVersion });
      sqlite.exec('COMMIT');
    } catch (error) {
      if (sqlite.inTransaction) sqlite.exec('ROLLBACK');
      throw new StoreStartupError(
        'STORE_FRESH_FAILED',
        `The fresh install failed and left no store (${
          error instanceof Error ? error.message : String(error)
        }). The next start tries again.`,
        null,
        null,
        error
      );
    }
  } finally {
    // Closed before the rename: an open connection keeps the commit in `.partial-wal`, and
    // Windows refuses to rename an open file.
    sqlite.close();
  }
  removeQuietly(`${v2}-wal`);
  removeQuietly(`${v2}-shm`);
  renameSync(partial, v2);
  return { dbPath: v2, kind: 'fresh', detectedFormat: 'fresh', backupFile: null, runDetails: null };
}

interface V2State {
  ledger: ReturnType<typeof readLedger>;
  served: boolean;
  tables: number;
}

/** Reads what the store choice needs from `monghoul-v2.db`, read-only, and checks its ledger. */
function readV2State(path: string, options: PrepareStoreOptions, dataDir: string): V2State {
  refuseEmptyWithWal(path, V2_STORE_FILE);
  const store = openReadOnly(path, V2_STORE_FILE);
  try {
    const ledger = readLedger(store);
    if (ledger !== null) checkLedger(ledger, options.stages, dataDir);
    return { ledger, served: readServedMarker(store) !== null, tables: tableCount(store) };
  } finally {
    store.close();
  }
}

/** A ledger-less `monghoul-v2.db` with tables and no `monghoul.db`: the v1 copy it is. */
function inspectInPlace(path: string, options: PrepareStoreOptions): StorePlan {
  const store = openReadOnly(path, V2_STORE_FILE);
  try {
    const inspection = inspectV1Store(store, options.stages);
    return {
      dbPath: path,
      kind: 'first-launch',
      detectedFormat: inspection.detectedFormat,
      backupFile: null,
      runDetails: inspection.details
    };
  } finally {
    store.close();
  }
}

/** The store this start opens, after any copy or fresh install. The order is the file header's. */
export function prepareStore(dataDir: string, options: PrepareStoreOptions): StorePlan {
  removeWithSiblings(join(dataDir, PARTIAL_STORE_FILE));
  const v2 = join(dataDir, V2_STORE_FILE);
  if (!existsSync(v2)) {
    return copyFromV1(dataDir, options, 'none') ?? freshInstall(dataDir, options);
  }

  const state = readV2State(v2, options, dataDir);
  if (state.ledger !== null) {
    if (!state.served) {
      const copied = copyFromV1(dataDir, options, 'unserved');
      if (copied) return copied;
    }
    const last = state.ledger[state.ledger.length - 1];
    return {
      dbPath: v2,
      kind: 'v2',
      detectedFormat: `v2:${last?.stageId}`,
      backupFile: null,
      runDetails: null
    };
  }

  // No ledger: no v2 start served this file.
  const copied = copyFromV1(dataDir, options, 'ledger-less');
  if (copied) return copied;
  if (state.tables > 0) return inspectInPlace(v2, options);
  removeWithSiblings(v2);
  return freshInstall(dataDir, options);
}
