import { Database } from 'bun:sqlite';
import { existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { LEDGER_TABLE_SQL } from '../../src/sidecar/platform/storage/migrationLedger';
import * as schema from '../../src/sidecar/platform/storage/schema';
import { createTables } from '../../src/sidecar/platform/storage/schemaSql';

/**
 * `journal_size_limit` as `AppDatabase` sets it (`WAL_SIZE_LIMIT_BYTES` in `reclaimDiskSpace.ts`).
 * The helper imports neither module, because both load the logger.
 * `schemaParity.unit.test.ts` compares the pragmas with a real `AppDatabase` connection.
 */
const WAL_SIZE_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * Create a test database with the head schema: `createTables()` from `schemaSql.ts` and the
 * migration ledger table, with no rows. The pragmas are the ones `AppDatabase` sets.
 * `schemaParity.unit.test.ts` checks both against a fresh store of the real app. Each call creates a
 * unique temp file for parallel test execution.
 */
export function createTestDatabase(testName: string): {
  db: ReturnType<typeof drizzle<typeof schema>>;
  sqlite: Database;
  path: string;
} {
  const dbPath = join(
    tmpdir(),
    `monghoul-test-${testName}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
  );

  if (existsSync(dbPath)) {
    unlinkSync(dbPath);
  }

  const sqlite = new Database(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);

  createTables(sqlite);
  sqlite.exec(LEDGER_TABLE_SQL);

  const db = drizzle(sqlite, { schema });

  return { db, sqlite, path: dbPath };
}

/**
 * Open a store file that already exists, such as one the v1 upgrade made, with the same pragmas as
 * a new test database and no schema change.
 */
export function openTestDatabase(dbPath: string): {
  db: ReturnType<typeof drizzle<typeof schema>>;
  sqlite: Database;
  path: string;
} {
  const sqlite = new Database(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);
  return { db: drizzle(sqlite, { schema }), sqlite, path: dbPath };
}

/**
 * Clean up test database
 */
export function cleanupTestDatabase(dbPath: string): void {
  try {
    if (existsSync(dbPath)) {
      unlinkSync(dbPath);
    }
    // Also clean WAL/SHM files
    for (const suffix of ['-wal', '-shm']) {
      const walPath = dbPath + suffix;
      if (existsSync(walPath)) {
        unlinkSync(walPath);
      }
    }
  } catch {
    // Ignore cleanup errors in tests
  }
}
