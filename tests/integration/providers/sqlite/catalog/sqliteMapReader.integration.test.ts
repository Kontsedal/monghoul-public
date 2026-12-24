import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqliteConfig } from '@shared/providers/sqlite/sqliteConfig';
import { ReadTimeLimitError } from '@sidecar/providers/sql/transfer/sqlTableReader';
import { SqliteMapReader } from '@sidecar/providers/sqlite/catalog/sqliteMapCatalog';
import { SqliteContexts, type SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The Database Map's three reads of a SQLite file, through real host processes from the source
 * entry: the catalog, with a view over a dropped table; a row a link follows; and one line's
 * check, with its time limit and Stop.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
let file = '';
let slow = '';
const pools: SqliteContexts[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-map-'));
  file = join(dir, 'map.db');
  const db = new Database(file, { create: true });
  db.run(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE,
    profile JSON, avatar BLOB, score REAL, code)`);
  db.run(`CREATE TABLE posts (id INTEGER PRIMARY KEY, author INTEGER, region TEXT, lang TEXT,
    FOREIGN KEY (lang, region) REFERENCES locales (lang, region),
    FOREIGN KEY (author) REFERENCES users (id)) STRICT`);
  db.run('CREATE TABLE locales (lang TEXT, region TEXT, PRIMARY KEY (lang, region))');
  db.run('CREATE INDEX posts_region_lang ON posts (region, lang) WHERE region IS NOT NULL');
  db.run('CREATE VIEW authors AS SELECT id, email FROM users');
  db.run('CREATE VIRTUAL TABLE notes USING fts5(body)');
  db.run(
    `INSERT INTO users (email, profile, avatar, score, code) VALUES
      ('ada@example.test', '{"a":1}', x'00ff', 1.5, 7),
      ('grace@example.test', NULL, NULL, NULL, 'x')`
  );
  db.run(`INSERT INTO posts (id, author) VALUES (1, 1), (2, 1), (3, 2), (4, 99), (5, NULL)`);
  db.run(`CREATE TABLE refs (userCode TEXT)`);
  db.run(`INSERT INTO refs VALUES ('1'), ('2'), ('x'), ('1.0')`);
  db.close();
  // A source whose one value never finishes: each check of it runs until something stops it.
  slow = join(dir, 'slow.db');
  const endless = new Database(slow, { create: true });
  endless.run('CREATE TABLE target (v INTEGER)');
  endless.run(
    `CREATE VIEW endless AS SELECT (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c)
      SELECT count(*) FROM c) AS v`
  );
  endless.close();
});
afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.closeAll();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function reader(over: Partial<SqliteConfig> = {}, path = file) {
  const pool = new SqliteContexts({ entry: () => ENTRY });
  pools.push(pool);
  const target: SqliteTarget = {
    connectionId: 'c1',
    revision: 1,
    config: {
      version: 1,
      path,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only',
      ...over
    },
    password: undefined,
    sshPassword: undefined
  };
  return {
    pool,
    reader: new SqliteMapReader({
      lease: (t, signal) => pool.lease(t, signal),
      targetOf: async () => target
    })
  };
}

const relation = (name: string) => ({ schema: 'main', name });

describe("the SQLite map's catalog read", () => {
  it('reads the tables, the view, the keys and the indexes, and counts the virtual tables', async () => {
    const catalog = await reader().reader.readMap('c1', 'main');

    expect(catalog.tables.map((t) => [t.name, t.kind, t.strict])).toEqual([
      ['authors', 'view', false],
      ['locales', 'table', false],
      ['posts', 'table', true],
      ['refs', 'table', false],
      ['users', 'table', false]
    ]);
    // `sqlite_sequence`, which AUTOINCREMENT makes, and the FTS shadow tables are not the user's.
    expect(catalog.tables.find((t) => t.name === 'authors')?.columns.map((c) => c.name)).toEqual([
      'id',
      'email'
    ]);
    expect(catalog.tables.find((t) => t.name === 'users')?.columns[1]).toEqual({
      name: 'email',
      type: 'TEXT',
      notNull: true,
      pk: 0
    });
    // A key of two columns keeps its column order. SQLite numbers the keys from the last.
    expect(catalog.foreignKeys).toEqual([
      { table: 'posts', id: 0, parent: 'users', from: ['author'], to: ['id'] },
      { table: 'posts', id: 1, parent: 'locales', from: ['lang', 'region'], to: ['lang', 'region'] }
    ]);
    expect(catalog.indexes).toContainEqual({
      table: 'posts',
      name: 'posts_region_lang',
      unique: false,
      partial: true,
      columns: ['region', 'lang']
    });
    expect(catalog.indexes.find((i) => i.table === 'users' && i.unique)?.columns).toEqual([
      'email'
    ]);
    expect([catalog.virtualTables, catalog.unreadViews, catalog.capped]).toEqual([1, [], false]);
  }, 30_000);

  it('still reads the file when a view names a dropped table, and lists that view as unread', async () => {
    const broken = join(dir, 'broken.db');
    const db = new Database(broken, { create: true });
    db.run('CREATE TABLE kept (id INTEGER PRIMARY KEY, name TEXT)');
    db.run('CREATE TABLE gone (id INTEGER)');
    db.run('CREATE VIEW stale AS SELECT id FROM gone');
    db.run('CREATE VIEW fine AS SELECT name FROM kept');
    db.run('DROP TABLE gone');
    db.close();

    const catalog = await reader({}, broken).reader.readMap('c1', 'main');
    expect(catalog.tables.map((t) => [t.name, t.columns.map((c) => c.name)])).toEqual([
      ['fine', ['name']],
      ['kept', ['id', 'name']],
      ['stale', []]
    ]);
    expect(catalog.unreadViews).toEqual(['stale']);
  }, 30_000);

  it('refuses a database other than main', async () => {
    const error = await rejection<Error>(reader().reader.readMap('c1', 'temp'));
    expect(error.message).toBe('A SQLite profile has one database: main.');
  });
});

describe("the SQLite map's row read", () => {
  it('finds the row a link names, with the text of an integer key', async () => {
    const { reader: map } = reader();
    const read = await map.readRow('c1', 'main', {
      relation: relation('users'),
      columns: ['ID'],
      values: ['1']
    });

    expect(read.row).toEqual([
      '1',
      'ada@example.test',
      '{"a":1}',
      { kind: 'bytes', hex: '00ff', originalBytes: 2 },
      '1.5',
      '7'
    ]);
    expect(read.columns.map((c) => c.category)).toEqual([
      'integer',
      'text',
      'json',
      'binary',
      'float',
      'integer'
    ]);
  }, 30_000);

  it('matches a number in a column with no type by its text', async () => {
    const read = await reader().reader.readRow('c1', 'main', {
      relation: relation('users'),
      columns: ['code'],
      values: ['7']
    });
    expect(read.row?.[1]).toBe('ada@example.test');
  }, 30_000);

  it('answers no row when no row has the key, and a NULL cell as text', async () => {
    const { reader: map } = reader();
    const none = await map.readRow('c1', 'main', {
      relation: relation('users'),
      columns: ['id'],
      values: ['404']
    });
    expect(none.row).toBeNull();
    expect(none.columns.map((c) => c.name)).toContain('email');

    const grace = await map.readRow('c1', 'main', {
      relation: relation('users'),
      columns: ['id'],
      values: ['2']
    });
    expect([grace.row?.[2], grace.columns[2]?.category]).toEqual([null, 'text']);
  }, 30_000);

  it('refuses a column the table does not have, and names it', async () => {
    const error = await rejection<Error>(
      reader().reader.readRow('c1', 'main', {
        relation: relation('users'),
        columns: ['nope'],
        values: ['1']
      })
    );
    expect(error.message).toBe('The column nope is not in table users.');
  }, 30_000);
});

describe("the SQLite map's line check", () => {
  const authorLine = {
    source: relation('posts'),
    column: 'author',
    target: relation('users'),
    targetColumn: 'id',
    sameFamily: true
  };

  it('counts the rows read, the values present, the distinct values and those found', async () => {
    const counts = await reader().reader.checkLine('c1', 'main', authorLine, {
      rows: 1000,
      values: 1000
    });
    // Five posts, four with an author, three distinct authors, and 99 is not a user.
    expect(counts).toEqual({ sampled: 5, present: 4, tested: 3, matched: 2 });
  }, 30_000);

  it('compares as text when the two columns are of different families', async () => {
    const counts = await reader().reader.checkLine(
      'c1',
      'main',
      {
        source: relation('refs'),
        column: 'userCode',
        target: relation('users'),
        targetColumn: 'id',
        sameFamily: false
      },
      { rows: 1000, values: 1000 }
    );
    // '1.0' is not the text of the integer 1.
    expect(counts).toEqual({ sampled: 4, present: 4, tested: 4, matched: 2 });
  }, 30_000);

  it('reads no more rows than its limit', async () => {
    const counts = await reader().reader.checkLine('c1', 'main', authorLine, {
      rows: 2,
      values: 1000
    });
    expect(counts).toEqual({ sampled: 2, present: 2, tested: 1, matched: 1 });
  }, 30_000);

  const endlessLine = {
    ...authorLine,
    source: relation('endless'),
    column: 'v',
    target: relation('target'),
    targetColumn: 'v'
  };

  it('stops at the profile time limit and kills the host', async () => {
    const { pool, reader: map } = reader({ queryTimeoutMs: 500 }, slow);

    const error = await rejection(
      map.checkLine('c1', 'main', endlessLine, { rows: 10, values: 10 })
    );
    expect(error).toBeInstanceOf(ReadTimeLimitError);
    expect(pool.hostCount('c1')).toBe(0);
  }, 30_000);

  it("stops at the caller's Stop with the caller's reason", async () => {
    const { reader: map } = reader({}, slow);
    const stop = new AbortController();
    const check = map.checkLine('c1', 'main', endlessLine, { rows: 10, values: 10 }, stop.signal);
    setTimeout(() => stop.abort(new Error('stopped by the user')), 300);
    expect((await rejection<Error>(check)).message).toBe('stopped by the user');
  }, 30_000);
});
