/**
 * The migration ledger, one row per applied stage. A valid ledger is the prefix `1..n` of the stage
 * list; an unknown stage, a misplaced one, a gap or an empty table stops startup before any change.
 * `applied_at` is epoch ms.
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ReportProgress } from '../hostLines';
import type { MigrationStage, StageDetails } from './stages/stage';
import { StoreStartupError } from './storeErrors';

export const LEDGER_TABLE_SQL = `CREATE TABLE IF NOT EXISTS migration_ledger (
      stage_id TEXT PRIMARY KEY,
      ordinal INTEGER NOT NULL UNIQUE CHECK (ordinal >= 1),
      app_version TEXT NOT NULL,
      applied_at INTEGER NOT NULL,
      detected_format TEXT NOT NULL,
      backup_file TEXT,
      details TEXT
    )`;

export interface LedgerRow {
  stageId: string;
  ordinal: number;
  appVersion: string;
  appliedAt: number;
  detectedFormat: string;
  backupFile: string | null;
  details: string | null;
}

function hasLedgerTable(sqlite: Database): boolean {
  return (
    sqlite
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migration_ledger'")
      .get() !== null
  );
}

/** The ledger rows in `ordinal` order, or null when the store has no ledger table. */
export function readLedger(sqlite: Database): LedgerRow[] | null {
  if (!hasLedgerTable(sqlite)) return null;
  try {
    return sqlite
      .query(
        `SELECT stage_id AS stageId, ordinal, app_version AS appVersion, applied_at AS appliedAt,
                detected_format AS detectedFormat, backup_file AS backupFile, details
           FROM migration_ledger ORDER BY ordinal`
      )
      .all() as LedgerRow[];
  } catch (error) {
    throw new StoreStartupError(
      'STORE_SHAPE_CONFLICT',
      `The migration_ledger table does not have the columns this version reads (${
        error instanceof Error ? error.message : String(error)
      }).`
    );
  }
}

/**
 * How many leading stages the ledger records. On an unknown stage the stop names the version to
 * install and, if it still exists, the backup that returns the store to known stages.
 */
export function checkLedger(
  rows: readonly LedgerRow[],
  stages: readonly MigrationStage[],
  dataDir: string
): number {
  if (rows.length === 0) {
    throw new StoreStartupError(
      'STORE_SHAPE_CONFLICT',
      'The store has an empty migration_ledger table, which Monghoul never leaves.'
    );
  }
  const known = new Set(stages.map((stage) => stage.id));
  const unknown = rows.filter((row) => !known.has(row.stageId));
  const backupOf = (row: LedgerRow) =>
    row.backupFile !== null && existsSync(join(dataDir, row.backupFile)) ? row.backupFile : null;
  if (unknown.length > 0) {
    const oldest = unknown[0] as LedgerRow;
    const newest = unknown[unknown.length - 1] as LedgerRow;
    throw new StoreStartupError(
      'STORE_UNKNOWN_STAGE',
      `The store holds migration stage ${newest.stageId}, which this version of Monghoul does not ` +
        `know. Monghoul ${newest.appVersion} wrote it.`,
      backupOf(oldest),
      newest.appVersion
    );
  }
  for (const [index, row] of rows.entries()) {
    if (row.ordinal !== index + 1 || stages[index]?.id !== row.stageId) {
      throw new StoreStartupError(
        'STORE_UNKNOWN_STAGE',
        `The store records migration stage ${row.stageId} at place ${row.ordinal}, where this ` +
          `version of Monghoul expects ${stages[index]?.id ?? 'no stage'}.`,
        backupOf(row),
        row.appVersion
      );
    }
  }
  return rows.length;
}

export interface RunStagesOptions {
  stages: readonly MigrationStage[];
  appVersion: string;
  /** What this run started from: `fresh`, `v1:<tag>`, `v1:unmatched` or `v2:<stage>`. */
  detectedFormat: string;
  /** The backup that returns the store to the state before this run, relative to the data folder. */
  backupFile: string | null;
  /** Names and counts the run found before its first stage; go into that stage's row. */
  runDetails?: StageDetails | null;
  now?: () => number;
  /** Called before each pending stage, which blocks the process until it commits. */
  onProgress?: ReportProgress;
}

function isRecorded(sqlite: Database, stageId: string): boolean {
  return (
    hasLedgerTable(sqlite) &&
    sqlite.query('SELECT 1 FROM migration_ledger WHERE stage_id = ?').get(stageId) !== null
  );
}

/** Records every stage for a fresh install, inside the transaction that creates the head schema. */
export function recordFreshInstall(
  sqlite: Database,
  options: { stages: readonly MigrationStage[]; appVersion: string; now?: () => number }
): void {
  const now = options.now ?? Date.now;
  sqlite.exec(LEDGER_TABLE_SQL);
  const insert = sqlite.query(
    `INSERT INTO migration_ledger
       (stage_id, ordinal, app_version, applied_at, detected_format, backup_file, details)
     VALUES (?, ?, ?, ?, 'fresh', NULL, NULL)`
  );
  for (const [index, stage] of options.stages.entries()) {
    insert.run(stage.id, index + 1, options.appVersion, now());
  }
}

/** The stages of `stages` that the store's ledger does not record yet, in list order. */
export function pendingStages(
  sqlite: Database,
  stages: readonly MigrationStage[]
): MigrationStage[] {
  return stages.filter((stage) => !isRecorded(sqlite, stage.id));
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** One violating row: the child table and its rowid, the parent table and the key. */
type Violation = { table: string; rowid: number | null; parent: string; fkid: number };

/**
 * Foreign key violations of the rebuilt tables and their children, one key per row. A rebuild keeps
 * rowids, so a lost or changed parent row shows as a new key.
 */
function foreignKeyViolations(
  sqlite: Database,
  rebuilt: readonly string[]
): Map<string, Violation> {
  const targets = new Set(rebuilt.map((table) => table.toLowerCase()));
  const tables = (
    sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
  ).map((row) => row.name);
  const checked = tables.filter(
    (table) =>
      targets.has(table.toLowerCase()) ||
      (sqlite.query(`PRAGMA foreign_key_list(${quote(table)})`).all() as { table: string }[]).some(
        (key) => targets.has(key.table.toLowerCase())
      )
  );
  const found = new Map<string, Violation>();
  const unnumbered = new Map<string, number>();
  for (const table of checked) {
    const rows = sqlite.query(`PRAGMA foreign_key_check(${quote(table)})`).all() as Violation[];
    for (const row of rows) {
      // Case-insensitive, since a rebuild can rename `Tabs`; WITHOUT ROWID rows are counted per
      // key.
      const where = [row.table.toLowerCase(), row.parent.toLowerCase(), row.fkid];
      let id: number | string | null = row.rowid;
      if (id === null) {
        const seen = (unnumbered.get(JSON.stringify(where)) ?? 0) + 1;
        unnumbered.set(JSON.stringify(where), seen);
        id = `no rowid ${seen}`;
      }
      found.set(JSON.stringify([...where, id]), row);
    }
  }
  return found;
}

/** Exactly one full stop, so the failure screen never shows "..". */
function sentenceOf(message: string): string {
  const text = message.trimEnd();
  return text.endsWith('.') ? text : `${text}.`;
}

/** Violations counted per child table, parent table and key, as the ledger row records them. */
function countByKey(violations: Iterable<Violation>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of violations) {
    const key = `${row.table} -> ${row.parent} (key ${row.fkid})`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/**
 * Apply pending stages in order, each in one `BEGIN IMMEDIATE` transaction that claims its ledger
 * row, so two sidecars cannot both run it. A rebuilding stage runs with foreign keys off and must
 * add no violation. A failing stage rolls back and stops startup with `STORE_STAGE_FAILED`.
 */
export function runStages(sqlite: Database, options: RunStagesOptions): string[] {
  const now = options.now ?? Date.now;
  const applied: string[] = [];
  let runDetails = options.runDetails ?? null;

  const insertRow = (stage: MigrationStage, ordinal: number, details: StageDetails | undefined) => {
    const merged = runDetails || details ? { ...runDetails, ...details } : null;
    sqlite
      .query(
        `INSERT INTO migration_ledger
           (stage_id, ordinal, app_version, applied_at, detected_format, backup_file, details)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        stage.id,
        ordinal,
        options.appVersion,
        now(),
        options.detectedFormat,
        options.backupFile,
        merged ? JSON.stringify(merged) : null
      );
    runDetails = null;
  };

  for (const [index, stage] of options.stages.entries()) {
    if (isRecorded(sqlite, stage.id)) continue;
    options.onProgress?.({ phase: 'stage', stage: stage.id, backupFile: options.backupFile });
    const rebuilt = stage.rebuilds(sqlite);
    const foreignKeysWere = (sqlite.query('PRAGMA foreign_keys').get() as { foreign_keys: number })
      .foreign_keys;
    if (rebuilt.length > 0) sqlite.exec('PRAGMA foreign_keys = OFF');
    try {
      sqlite.exec('BEGIN IMMEDIATE');
      sqlite.exec(LEDGER_TABLE_SQL);
      if (isRecorded(sqlite, stage.id)) {
        // Another sidecar recorded the stage while this one waited for the write lock.
        sqlite.exec('ROLLBACK');
        continue;
      }
      const before = rebuilt.length > 0 ? foreignKeyViolations(sqlite, rebuilt) : null;
      let details = stage.apply(sqlite);
      if (!sqlite.inTransaction) {
        // Its own COMMIT kept what it did before it, so "changed nothing" would be false.
        throw new StoreStartupError(
          'STORE_STAGE_FAILED',
          `Migration stage ${stage.id} ended the transaction itself: what it did before that is ` +
            'committed and was not checked, and the stage is not recorded.',
          options.backupFile
        );
      }
      if (before) {
        const after = foreignKeyViolations(sqlite, rebuilt);
        const added = [...after].filter(([key]) => !before.has(key)).map(([, row]) => row);
        if (added.length > 0) {
          const text = Object.entries(countByKey(added)).map(([key, n]) => `${key}: ${n}`);
          throw new Error(`the rebuild adds foreign key violations (${text.join('; ')})`);
        }
        // Pre-existing violations are kept and reported; repaired ones are dropped.
        const kept = [...after].filter(([key]) => before.has(key)).map(([, row]) => row);
        if (kept.length > 0) {
          details = { ...details, keptForeignKeyViolations: countByKey(kept) };
        }
      }
      insertRow(stage, index + 1, details);
      sqlite.exec('COMMIT');
    } catch (error) {
      if (sqlite.inTransaction) sqlite.exec('ROLLBACK');
      if (error instanceof StoreStartupError) throw error;
      throw new StoreStartupError(
        'STORE_STAGE_FAILED',
        `Migration stage ${stage.id} failed and changed nothing: ${sentenceOf(
          error instanceof Error ? error.message : String(error)
        )}`,
        options.backupFile,
        null,
        error
      );
    } finally {
      if (rebuilt.length > 0) sqlite.exec(`PRAGMA foreign_keys = ${foreignKeysWere}`);
    }
    applied.push(stage.id);
  }
  return applied;
}
