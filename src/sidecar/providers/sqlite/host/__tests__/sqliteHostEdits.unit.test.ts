import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyBatch,
  importRows,
  rowHashes,
  sqliteClearReferencedText,
  tableFacts
} from '@sidecar/providers/sqlite/host/sqliteHostEdits';
import type {
  SqliteHostRequest,
  SqliteKeyValue
} from '@sidecar/providers/sqlite/host/sqliteHostProtocol';

/**
 * The host's part of a grid edit and of Import into Table, against a real SQLite file. The host
 * process runs these, so no suite's coverage sees them run there. Each batch is all or nothing:
 * a changed table, a changed row, a row that no statement changed or SQLite's own refusal leaves
 * the file as it was.
 */

type ApplyRequest = Extract<SqliteHostRequest, { op: 'applyBatch' }>;
type ImportRequest = Extract<SqliteHostRequest, { op: 'importRows' }>;

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-host-edits-'));
  db = new Database(join(dir, 'data.db'));
  db.run('PRAGMA foreign_keys = ON');
  db.run('CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, age INTEGER)');
  db.run("INSERT INTO people (id, name, age) VALUES (1, 'Ada', 36), (2, 'Grace', 45)");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const id = (n: number): SqliteKeyValue => ({ kind: 'integer', text: String(n) });
const names = () =>
  (db.query('SELECT name FROM people ORDER BY id').all() as { name: string }[]).map((r) => r.name);
const hashOf = (table: string, key: SqliteKeyValue[]) =>
  rowHashes(db, { id: 0, op: 'rowHashes', table, key: { kind: 'rowid' }, rows: [key] })
    .hashes[0] as string;

function batch(statements: ApplyRequest['statements']): ApplyRequest {
  return {
    id: 1,
    op: 'applyBatch',
    table: 'people',
    factsHash: tableFacts(db, 'people').hash,
    key: { kind: 'rowid' },
    statements
  };
}

function rename(row: number, to: string): ApplyRequest['statements'][number] {
  return {
    kind: 'update',
    sql: 'UPDATE main."people" SET "name" = ? WHERE rowid = ?',
    values: [to],
    row: { key: [id(row)], hash: hashOf('people', [id(row)]) }
  };
}

describe('tableFacts', () => {
  it("reads a table's columns, its key and its kind, by a name in any case", () => {
    const facts = tableFacts(db, 'PEOPLE');
    expect([facts.type, facts.withoutRowid, facts.strict]).toEqual(['table', false, false]);
    expect(facts.columns).toEqual([
      { cid: 0, name: 'id', type: 'INTEGER', notNull: false, hasDefault: false, pk: 1, hidden: 0 },
      { cid: 1, name: 'name', type: 'TEXT', notNull: true, hasDefault: false, pk: 0, hidden: 0 },
      { cid: 2, name: 'age', type: 'INTEGER', notNull: false, hasDefault: false, pk: 0, hidden: 0 }
    ]);
    expect(facts.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('answers no type and no columns for a table that is not there', () => {
    const facts = tableFacts(db, 'missing');
    expect([facts.type, facts.columns]).toEqual([null, []]);
  });

  it('changes its hash when a column is added', () => {
    const before = tableFacts(db, 'people').hash;
    db.run('ALTER TABLE people ADD COLUMN email TEXT');
    expect(tableFacts(db, 'people').hash).not.toBe(before);
  });

  it("reads the main file's table, not a TEMP table of the same name", () => {
    const main = tableFacts(db, 'people');
    db.run('CREATE TEMP TABLE people (other BLOB)');
    expect(tableFacts(db, 'people')).toEqual(main);
  });

  it('reads a STRICT table and a WITHOUT ROWID table as such', () => {
    db.run('CREATE TABLE tags (name TEXT PRIMARY KEY, n ANY) STRICT, WITHOUT ROWID');
    const facts = tableFacts(db, 'tags');
    expect([facts.withoutRowid, facts.strict]).toEqual([true, true]);
  });
});

describe('rowHashes', () => {
  it('gives the same row the same hash, and a changed row another', () => {
    const before = hashOf('people', [id(1)]);
    expect(hashOf('people', [id(1)])).toBe(before);
    db.run('UPDATE people SET age = 37 WHERE id = 1');
    expect(hashOf('people', [id(1)])).not.toBe(before);
  });

  it('hashes a NULL apart from an empty text', () => {
    db.run("INSERT INTO people (id, name, age) VALUES (3, 'Ken', NULL)");
    const withNull = hashOf('people', [id(3)]);
    db.run("UPDATE people SET age = '' WHERE id = 3");
    expect(hashOf('people', [id(3)])).not.toBe(withNull);
  });

  it('answers null for a key that finds no row, or two rows', () => {
    db.run('CREATE TABLE twins (k TEXT, v TEXT)');
    db.run("INSERT INTO twins VALUES ('a', 'x'), ('a', 'y'), ('b', 'z')");
    const answer = rowHashes(db, {
      id: 0,
      op: 'rowHashes',
      table: 'twins',
      key: { kind: 'columns', names: ['k'] },
      rows: [
        [{ kind: 'text', text: 'a' }],
        [{ kind: 'text', text: 'b' }],
        [{ kind: 'text', text: 'c' }]
      ]
    });
    expect(answer.hashes.map((hash) => hash === null)).toEqual([true, false, true]);
  });

  it('tells a TEXT from a BLOB of the same bytes, and 0.0 from -0.0', () => {
    // The rowid is not a column, so two rows with equal values hash alike.
    db.run('CREATE TABLE cells (v)');
    // As SQL literals, so both zeros are REAL: a bound 0 is an INTEGER.
    db.run("INSERT INTO cells VALUES ('ab'), (x'6162'), ('ab'), (0.5), (-0.0), (0.0)");
    const [text, blob, sameText, half, negativeZero, zero] = rowHashes(db, {
      id: 0,
      op: 'rowHashes',
      table: 'cells',
      key: { kind: 'rowid' },
      rows: [[id(1)], [id(2)], [id(3)], [id(4)], [id(5)], [id(6)]]
    }).hashes;
    expect(sameText).toBe(text as string);
    expect(blob).not.toBe(text as string);
    expect(half).not.toBe(zero as string);
    expect(negativeZero).not.toBe(zero as string);
  });

  it('finds a row by a key of several columns, with each value bound as the file holds it', () => {
    db.run('CREATE TABLE pairs (a INTEGER, b BLOB, c REAL, v TEXT, PRIMARY KEY (a, b, c))');
    const insert = db.prepare('INSERT INTO pairs VALUES (?, ?, ?, ?)');
    insert.run(9007199254740993n, Buffer.from([1, 2]), 1.5, 'x');
    insert.finalize();
    const [found] = rowHashes(db, {
      id: 0,
      op: 'rowHashes',
      table: 'pairs',
      key: { kind: 'columns', names: ['a', 'b', 'c'] },
      rows: [
        [
          { kind: 'integer', text: '9007199254740993' },
          { kind: 'blob', hex: '0102' },
          { kind: 'real', text: '1.5' }
        ]
      ]
    }).hashes;
    expect(found).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('applyBatch', () => {
  it('commits every statement and counts the rows', () => {
    const answer = applyBatch(
      db,
      batch([
        rename(1, 'Ada L.'),
        { kind: 'insert', sql: 'INSERT INTO main."people" ("name") VALUES (?)', values: ['Linus'] },
        {
          kind: 'delete',
          sql: 'DELETE FROM main."people" WHERE rowid = ?',
          values: [],
          row: { key: [id(2)], hash: hashOf('people', [id(2)]) }
        }
      ])
    );
    expect(answer).toEqual({ outcome: 'committed', affected: 3 });
    expect(names()).toEqual(['Ada L.', 'Linus']);
    expect(db.inTransaction).toBe(false);
  });

  it('writes nothing when the table changed since the capture', () => {
    const request = batch([rename(1, 'Ada L.')]);
    db.run('ALTER TABLE people ADD COLUMN email TEXT');
    expect(applyBatch(db, request)).toEqual({ outcome: 'schema-changed' });
    expect(names()).toEqual(['Ada', 'Grace']);
    expect(db.inTransaction).toBe(false);
  });

  it('writes nothing when a row changed since the capture, and names that statement', () => {
    const request = batch([rename(1, 'Ada L.'), rename(2, 'Grace H.')]);
    db.run('UPDATE people SET age = 46 WHERE id = 2');
    expect(applyBatch(db, request)).toEqual({ outcome: 'conflict', index: 1 });
    expect(names()).toEqual(['Ada', 'Grace']);
  });

  it('writes nothing when a statement changes no row', () => {
    const answer = applyBatch(
      db,
      batch([
        rename(1, 'Ada L.'),
        { kind: 'update', sql: 'UPDATE main."people" SET "name" = ? WHERE id = 99', values: ['x'] }
      ])
    );
    expect(answer).toEqual({ outcome: 'conflict', index: 1 });
    expect(names()).toEqual(['Ada', 'Grace']);
  });

  it("answers SQLite's refusal with its code and the statement, and rolls the batch back", () => {
    const answer = applyBatch(db, batch([rename(1, 'Ada L.'), rename(2, 'Ada L.')]));
    expect(answer).toMatchObject({ outcome: 'failed', index: 1, code: 'SQLITE_CONSTRAINT_UNIQUE' });
    expect((answer as { message: string }).message).toContain('UNIQUE constraint failed');
    expect(names()).toEqual(['Ada', 'Grace']);
    expect(db.inTransaction).toBe(false);
  });

  it('ends its transaction and throws when the batch cannot be read, so the host stays usable', () => {
    // A rowid key with two values: the row's read cannot bind them.
    const update = rename(1, 'Ada L.');
    const request = batch([
      { ...update, row: { key: [id(1), id(2)], hash: update.row?.hash ?? '' } }
    ]);
    expect(() => applyBatch(db, request)).toThrow();
    expect(db.inTransaction).toBe(false);
    expect(names()).toEqual(['Ada', 'Grace']);
  });

  it('answers the first error when SQLite ended the transaction itself', () => {
    // ON CONFLICT ROLLBACK ends the transaction inside the failed statement.
    db.run(
      'CREATE TABLE strictNames (id INTEGER PRIMARY KEY, name TEXT UNIQUE ON CONFLICT ROLLBACK)'
    );
    db.run("INSERT INTO strictNames VALUES (1, 'a'), (2, 'b')");
    const answer = applyBatch(db, {
      ...batch([]),
      table: 'strictNames',
      factsHash: tableFacts(db, 'strictNames').hash,
      statements: [
        {
          kind: 'update',
          sql: 'UPDATE main."strictNames" SET name = ? WHERE rowid = ?',
          values: ['b'],
          row: { key: [id(1)], hash: hashOf('strictNames', [id(1)]) }
        }
      ]
    });
    expect(answer).toMatchObject({ outcome: 'failed', index: 0, code: 'SQLITE_CONSTRAINT_UNIQUE' });
    expect(db.inTransaction).toBe(false);
  });
});

describe('importRows', () => {
  function rows(values: ImportRequest['rows'], over: Partial<ImportRequest> = {}): ImportRequest {
    return {
      id: 1,
      op: 'importRows',
      table: 'people',
      factsHash: tableFacts(db, 'people').hash,
      clear: false,
      sql: 'INSERT INTO main."people" ("name", "age") VALUES (?, ?)',
      rows: values,
      ...over
    };
  }

  it('inserts every row in one transaction and counts them', () => {
    expect(
      importRows(
        db,
        rows([
          ['Linus', 54],
          ['Ken', null]
        ])
      )
    ).toEqual({
      outcome: 'committed',
      affected: 2
    });
    expect(names()).toEqual(['Ada', 'Grace', 'Linus', 'Ken']);
  });

  it('binds a BLOB value from its hex as bytes', () => {
    db.run('CREATE TABLE files (name TEXT, body BLOB)');
    const answer = importRows(db, {
      ...rows([['a.bin', { hex: '00ff10' }]]),
      table: 'files',
      factsHash: tableFacts(db, 'files').hash,
      sql: 'INSERT INTO main."files" VALUES (?, ?)'
    });
    expect(answer).toEqual({ outcome: 'committed', affected: 1 });
    const row = db.query('SELECT typeof(body) AS t, hex(body) AS h FROM files').get();
    expect(row).toEqual({ t: 'blob', h: '00FF10' });
  });

  it('with Clear table, deletes every row first, in the same transaction', () => {
    expect(importRows(db, rows([['Linus', 54]], { clear: true }))).toEqual({
      outcome: 'committed',
      affected: 1
    });
    expect(names()).toEqual(['Linus']);
  });

  it('keeps the old rows when an imported row fails', () => {
    const answer = importRows(
      db,
      rows(
        [
          ['Linus', 54],
          ['Linus', 1]
        ],
        { clear: true }
      )
    );
    expect(answer).toMatchObject({ outcome: 'failed', index: 1, code: 'SQLITE_CONSTRAINT_UNIQUE' });
    expect(names()).toEqual(['Ada', 'Grace']);
    expect(db.inTransaction).toBe(false);
  });

  it('refuses Clear table when a foreign key would delete rows of another table', () => {
    db.run(
      'CREATE TABLE pets (id INTEGER PRIMARY KEY, owner INTEGER REFERENCES people(id) ON DELETE CASCADE)'
    );
    db.run('INSERT INTO pets VALUES (1, 1)');
    const answer = importRows(db, rows([['Linus', 54]], { clear: true }));
    expect(answer).toEqual({
      outcome: 'failed',
      index: -1,
      code: 'CLEAR_REFERENCED',
      message: sqliteClearReferencedText(['pets'])
    });
    expect(names()).toEqual(['Ada', 'Grace']);
    expect(db.query('SELECT count(*) AS n FROM pets').get()).toEqual({ n: 1 });
  });

  it('allows Clear table when the referencing table is empty or only restricts', () => {
    db.run(
      'CREATE TABLE pets (id INTEGER PRIMARY KEY, owner INTEGER REFERENCES people(id) ON DELETE CASCADE)'
    );
    db.run('CREATE TABLE notes (id INTEGER PRIMARY KEY, owner INTEGER REFERENCES people(id))');
    expect(importRows(db, rows([['Linus', 54]], { clear: true }))).toEqual({
      outcome: 'committed',
      affected: 1
    });
  });

  it('rolls back when a trigger skips a row, so the count never names a row it did not write', () => {
    db.run(
      "CREATE TRIGGER skipKen BEFORE INSERT ON people WHEN NEW.name = 'Ken' BEGIN SELECT RAISE(IGNORE); END"
    );
    expect(
      importRows(
        db,
        rows([
          ['Linus', 54],
          ['Ken', 80]
        ])
      )
    ).toEqual({
      outcome: 'conflict',
      index: 1
    });
    expect(names()).toEqual(['Ada', 'Grace']);
  });

  it('ends its transaction and throws when its INSERT is not valid SQL', () => {
    expect(() =>
      importRows(db, rows([['Linus', 54]], { clear: true, sql: 'INSERT INTO nowhere' }))
    ).toThrow();
    expect(db.inTransaction).toBe(false);
    expect(names()).toEqual(['Ada', 'Grace']);
  });

  it('writes nothing when the table changed since the describe', () => {
    const request = rows([['Linus', 54]]);
    db.run('ALTER TABLE people ADD COLUMN email TEXT');
    expect(importRows(db, request)).toEqual({ outcome: 'schema-changed' });
    expect(names()).toEqual(['Ada', 'Grace']);
  });
});

describe('sqliteClearReferencedText', () => {
  it('names three tables at most', () => {
    expect(sqliteClearReferencedText(['a', 'b', 'c', 'd'])).toContain('(a, b, c, ...)');
    expect(sqliteClearReferencedText(['a'])).toContain('(a)');
  });
});
