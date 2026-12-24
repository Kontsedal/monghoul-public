/**
 * The startup hygiene pass of the store: a truncating checkpoint of an oversized write-ahead log,
 * and a `VACUUM` of a file that is mostly free pages. `AppDatabase` runs it once per start, after
 * the stages. It is its own module so the tests can run it in-process.
 */
import type { Database } from 'bun:sqlite';
import fs from 'node:fs';
import type { ReportProgress } from '../hostLines';
import { logger } from '../logger';

/**
 * The size the write-ahead log may keep after a checkpoint. The default (-1) resets the WAL in
 * place without shrinking it, so the largest transaction ever run sets its size forever (a 104 MB
 * `-wal` beside 2.2 MB of rows). 16 MB is well above any ordinary transaction (the largest row is a
 * stored tab result); a bigger one still succeeds, because the limit applies at the checkpoint.
 */
export const WAL_SIZE_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * When to spend a `VACUUM` at startup: both thresholds must hold. SQLite never returns free pages
 * on its own (`auto_vacuum` is 0), so deletes (log retention, replaced tab results) grow the file
 * towards all freelist. The ratio alone would fire on a tiny database, the size alone on a
 * legitimately large one; VACUUM rewrites the whole file, so a healthy one must never pay it.
 */
const VACUUM_MIN_FREE_BYTES = 64 * 1024 * 1024;
const VACUUM_MIN_FREE_RATIO = 0.5;

/**
 * Give back disk the database is holding but not using. Runs once per app start, after the
 * schema is settled and before any other connection exists, which is the only moment a VACUUM
 * is unambiguously safe: no open statements, no transaction, no second writer (the sidecar is
 * the only process that opens this file).
 *
 * Never fatal. A database that cannot be tidied still works perfectly well, and refusing to
 * boot over housekeeping would be far worse than a large file.
 */
export function reclaimDiskSpace(
  sqlite: Database,
  dbPath: string,
  onProgress?: ReportProgress
): void {
  try {
    const walBytes = fs.statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 0;
    if (walBytes > WAL_SIZE_LIMIT_BYTES) {
      // `journal_size_limit` above bounds every FUTURE checkpoint; an already-oversized log
      // needs one truncating checkpoint to come back down.
      sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      const after = fs.statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 0;
      logger.info(
        { beforeBytes: walBytes, afterBytes: after },
        'Truncated an oversized write-ahead log'
      );
    }

    const pageSize = readPragmaNumber(sqlite, 'page_size');
    const pageCount = readPragmaNumber(sqlite, 'page_count');
    const freelistCount = readPragmaNumber(sqlite, 'freelist_count');
    if (pageSize === null || pageCount === null || freelistCount === null || pageCount === 0) {
      return;
    }

    const freeBytes = freelistCount * pageSize;
    if (freeBytes < VACUUM_MIN_FREE_BYTES) return;
    if (freelistCount / pageCount < VACUUM_MIN_FREE_RATIO) return;

    onProgress?.({ phase: 'vacuum', stage: null, backupFile: null });
    const startedAt = performance.now();
    sqlite.exec('VACUUM;');
    const reclaimedPages = pageCount - (readPragmaNumber(sqlite, 'page_count') ?? pageCount);
    logger.info(
      {
        beforeBytes: pageCount * pageSize,
        reclaimedBytes: reclaimedPages * pageSize,
        durationMs: Math.round(performance.now() - startedAt)
      },
      'Vacuumed the database'
    );
  } catch (err) {
    logger.warn({ err }, 'Could not reclaim database disk space — continuing');
  }
}

function readPragmaNumber(sqlite: Database, name: string): number | null {
  const row = sqlite.query(`PRAGMA ${name}`).get() as Record<string, unknown> | null;
  const value = row ? Object.values(row)[0] : undefined;
  return typeof value === 'number' ? value : null;
}
