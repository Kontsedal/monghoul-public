/**
 * Subprocess entry point: builds the REAL app schema and writes it as JSON to
 * `<dataDir>/schema.json` (`dumpSqliteSchema`). It also writes `<dataDir>/structure.json`
 * (`structure`) and `<dataDir>/pragmas.json`, the pragmas of the `AppDatabase` connection, for
 * `schemaParity.unit.test.ts`.
 *
 * A FILE rather than stdout, because the logger this pulls in shares stdout: constructing
 * `AppDatabase` emits three pino lines ("Opening database", "Created default workspace",
 * "Database initialized") whenever the log destination resolves to the console, and
 * `JSON.parse(stdout)` then fails on them.
 *
 * Run as its own process on purpose. `AppDatabase` is a module-level singleton that opens the
 * pino log file and reads `appPaths` (captured at import time), so constructing one inside the
 * shared `bun test` process means redirecting a global env var, instantiating a second database
 * alongside every other suite's, and closing handles other tests still hold, which can crash the
 * runner. A child process gets its own module registry and its own `MONGHOUL_DATA_DIR`, and
 * takes all of that with it when it exits.
 *
 * Usage: `bun tests/helpers/store/dumpRealSchema.ts <dataDir>`. See `schemaParity.unit.test.ts`.
 */

import type { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dumpSqliteSchema, pragmas, structure } from './sqliteSchema';

const dataDir = process.argv[2];
if (!dataDir) {
  console.error('usage: dumpRealSchema.ts <dataDir>');
  process.exit(2);
}

// Must be set before platform/paths.ts is first imported — it reads the env var at module scope.
process.env['MONGHOUL_DATA_DIR'] = dataDir;

const { AppDatabase } = await import('../../../src/sidecar/platform/storage/database');

const db = AppDatabase.getInstance();
const sqlite: Database = db.getSqlite();
// A real startup marks the store as served before its routes register (`app.ts`); a later boot
// of the same folder then keeps the store rather than copying `monghoul.db` again.
const { markStoreServed } = await import('../../../src/sidecar/platform/storage/storeStartup');
markStoreServed(sqlite);

writeFileSync(join(dataDir, 'schema.json'), JSON.stringify(dumpSqliteSchema(sqlite)), 'utf8');
writeFileSync(join(dataDir, 'structure.json'), JSON.stringify(structure(sqlite)), 'utf8');
writeFileSync(join(dataDir, 'pragmas.json'), JSON.stringify(pragmas(sqlite)), 'utf8');
db.close();
