/**
 * The SQLite demo file. `docker/sqlite-demo/seed.sql` holds the statements: the PostgreSQL demo's
 * shop in SQLite's dialect, and the objects that show SQLite's own features (a STRICT table,
 * WITHOUT ROWID, AUTOINCREMENT, a column with no type, a trigger, views, a partial index, an FTS5
 * table). This module writes a new file from them; nothing runs in Docker.
 *
 * Run it alone with `bun run demo:sqlite`; `bun run demo:seed` writes it too.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../..');

/** Where the demo file goes; the folder is ignored by git. */
export const SQLITE_DEMO_PATH = join(ROOT, 'demo-data', 'shop.sqlite');

const SEED_PATH = join(ROOT, 'docker', 'sqlite-demo', 'seed.sql');

/** The statement after a `-- FTS5:` line, to its `;`, runs only in a build that has FTS5. */
const FTS5_MARK = '-- FTS5:';

/** The seed's statements, without the FTS5 ones when the build has no FTS5. */
function seedText(fts5: boolean): string {
  const lines = readFileSync(SEED_PATH, 'utf8').split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.trim() === FTS5_MARK) {
      // The marked statement runs to the line that ends with `;`.
      if (!fts5) {
        while (i + 1 < lines.length && !(lines[i + 1] ?? '').trimEnd().endsWith(';')) i += 1;
        i += 1;
      }
      continue;
    }
    out.push(lines[i] ?? '');
  }
  return out.join('\n');
}

/** Whether this build of SQLite has FTS5. */
function hasFts5(): boolean {
  const db = new Database(':memory:');
  try {
    db.run('CREATE VIRTUAL TABLE t USING fts5(x)');
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/** Writes a new demo file at `path` (any file there is replaced) and answers its table count. */
export function writeSqliteDemo(path = SQLITE_DEMO_PATH): { path: string; tables: number } {
  mkdirSync(dirname(path), { recursive: true });
  try {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (existsSync(path + suffix)) rmSync(path + suffix);
    }
  } catch (error) {
    // Windows keeps a file open in Monghoul from being deleted.
    throw new Error(
      `Cannot replace ${path}: close its connection in Monghoul, then run again. (${(error as Error).message})`
    );
  }
  const db = new Database(path, { create: true });
  try {
    db.run('PRAGMA journal_mode = DELETE');
    db.exec(seedText(hasFts5()));
    const row = db
      .query(
        "SELECT count(*) AS n FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .get() as { n: number };
    return { path, tables: row.n };
  } finally {
    db.close();
  }
}

/** The line a person reads to open the file. */
export function printSqliteDemoPath(path = SQLITE_DEMO_PATH): void {
  console.log(`SQLite: ${path}`);
  console.log('  New connection, SQLite, Open file, then this file.');
}

if (import.meta.main) {
  const written = writeSqliteDemo();
  console.log(`✅ The SQLite demo file has ${written.tables} tables.`);
  printSqliteDemoPath(written.path);
}
