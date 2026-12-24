/**
 * Subprocess entry point for `src/sidecar/platform/storage/__tests__/storageHygiene.unit.test.ts`. Two modes, both of which have
 * to be a separate process for the reason `dumpRealSchema.ts` spells out: `AppDatabase` is a
 * module-level singleton that captures `appPaths` at import time, so pointing it at a temp
 * directory means owning the whole module registry.
 *
 * Usage:
 *   bun tests/helpers/store/storageHygieneChild.ts boot <dataDir>
 *       Opens the real `AppDatabase` once and closes it. This is what runs the hygiene pass.
 *
 *   bun tests/helpers/store/storageHygieneChild.ts pragmas <dataDir>
 *       Boots the same way, then writes the connection's pragma values to
 *       `<dataDir>/pragmas.json`. It has to be read off the app's OWN connection:
 *       `journal_size_limit` is per-connection, not a property of the file, so a fresh
 *       connection always reports the -1 default no matter what the app set.
 *
 *   bun tests/helpers/store/storageHygieneChild.ts bloat <dataDir> <megabytes>
 *       Writes <megabytes> of rows and drops the table, leaving that much on the freelist —
 *       the shape a real install reaches slowly, as operation logs roll past the retention
 *       limit and tab results are replaced on every run.
 *
 *   bun tests/helpers/store/storageHygieneChild.ts stats <dataDir>
 *       Writes `page_count` / `freelist_count` / `page_size` to `<dataDir>/stats.json`.
 *
 *   bun tests/helpers/store/storageHygieneChild.ts abandon-wal <dataDir> <megabytes>
 *       Writes <megabytes> into the write-ahead log with auto-checkpointing off, then exits
 *       WITHOUT closing the connection — which is the only way to leave a `-wal` file behind.
 *       A clean `close()` checkpoints and deletes it, so a test that closes properly can never
 *       reproduce the state a crashed or force-quit app leaves on disk.
 */
import { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const mode = process.argv[2];
const dataDir = process.argv[3];

if (!mode || !dataDir) {
  console.error(
    'usage: storageHygieneChild.ts <boot|pragmas|bloat|stats|abandon-wal> <dataDir> [mb]'
  );
  process.exit(2);
}

// Must be set before platform/paths.ts is first imported — it reads the env var at module scope.
process.env['MONGHOUL_DATA_DIR'] = dataDir;

/**
 * Set HERE rather than inherited from the parent, and it is load-bearing.
 *
 * Any other value takes `logger.ts`'s production branch, which opens a real `app.log` through
 * `pino.destination()` — a SonicBoom that opens its fd ASYNCHRONOUSLY. The `process.exit(0)`
 * below fires pino's `on-exit-leak-free` hook, which calls `flushSync()`; if the open has not
 * landed yet it throws `sonic boom is not ready yet`, the child exits 1, and the parent reports
 * a passing hygiene check as a failure. It is a race, so a slower disk hides it.
 *
 * `package.json`'s `test:unit` sets this for the PARENT, and a spawned child does inherit it —
 * but running one test file directly (`bun test src/sidecar/platform/storage/__tests__/storageHygiene.unit.test.ts`) does not,
 * and a helper that only works when invoked through one script is a trap.
 */
process.env['LOG_LEVEL'] = 'silent';

if (mode === 'boot' || mode === 'pragmas') {
  const { AppDatabase } = await import('../../../src/sidecar/platform/storage/database');
  const db = AppDatabase.getInstance();

  if (mode === 'pragmas') {
    const sqlite = db.getSqlite();
    const read = (pragma: string): unknown => {
      const row = sqlite.query(`PRAGMA ${pragma}`).get() as Record<string, unknown>;
      return Object.values(row)[0];
    };
    writeFileSync(
      join(dataDir, 'pragmas.json'),
      JSON.stringify({
        journalMode: read('journal_mode'),
        journalSizeLimit: read('journal_size_limit'),
        foreignKeys: read('foreign_keys')
      }),
      'utf8'
    );
  }

  db.close();
  process.exit(0);
}

if (mode === 'stats') {
  const sqlite = new Database(join(dataDir, 'monghoul-v2.db'));
  const read = (pragma: string): number => {
    const row = sqlite.query(`PRAGMA ${pragma}`).get() as Record<string, unknown>;
    return Object.values(row)[0] as number;
  };
  writeFileSync(
    join(dataDir, 'stats.json'),
    JSON.stringify({
      pageCount: read('page_count'),
      freelistCount: read('freelist_count'),
      pageSize: read('page_size')
    }),
    'utf8'
  );
  process.exit(0);
}

if (mode === 'bloat') {
  const megabytes = Number(process.argv[4] ?? '80');
  const sqlite = new Database(join(dataDir, 'monghoul-v2.db'));
  sqlite.exec('DROP TABLE IF EXISTS bloat;');
  sqlite.exec('CREATE TABLE bloat (id INTEGER PRIMARY KEY, blob BLOB);');
  const insert = sqlite.prepare('INSERT INTO bloat (blob) VALUES (?)');
  const oneMegabyte = 'x'.repeat(1024 * 1024);
  for (let i = 0; i < megabytes; i += 1) insert.run(oneMegabyte);
  sqlite.exec('DROP TABLE bloat;');
  process.exit(0);
}

if (mode === 'abandon-wal') {
  const megabytes = Number(process.argv[4] ?? '20');
  const sqlite = new Database(join(dataDir, 'monghoul-v2.db'));
  sqlite.exec('PRAGMA journal_mode = WAL;');
  // Otherwise SQLite checkpoints every 1000 pages (4 MB) and the log never gets large.
  sqlite.exec('PRAGMA wal_autocheckpoint = 0;');
  sqlite.exec('CREATE TABLE IF NOT EXISTS wal_filler (id INTEGER PRIMARY KEY, blob BLOB);');

  const oneMegabyte = 'x'.repeat(1024 * 1024);
  const insert = sqlite.prepare('INSERT INTO wal_filler (blob) VALUES (?)');
  for (let i = 0; i < megabytes; i += 1) insert.run(oneMegabyte);

  // A hard kill, not `process.exit()`. Bun closes open `bun:sqlite` handles during a normal
  // exit, and a clean close checkpoints the log into the database and empties it — which is
  // exactly the file this mode exists to leave behind. Measured: with `process.exit(0)` the
  // database grew by 24 MB and the `-wal` came out at 0 bytes.
  process.kill(process.pid, 'SIGKILL');
}

console.error(`unknown mode: ${mode}`);
process.exit(2);
