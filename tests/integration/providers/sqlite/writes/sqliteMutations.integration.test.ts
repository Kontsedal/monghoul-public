import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { SqliteHostProcess } from '@sidecar/providers/sqlite/host/sqliteHostProcess';
import { SQLITE_UPDATE_DEFAULT_TEXT } from '@sidecar/providers/sqlite/writes/sqliteEditStatements';
import {
  SQLITE_ROW_CONFLICT_TEXT,
  SQLITE_SCHEMA_CHANGED_TEXT
} from '@sidecar/providers/sqlite/writes/sqliteWrites';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * SQLite grid edits through the routes: the edit facts of a read, a review of an update, a delete
 * and an insert with their statements, and an apply in one transaction. A row another program
 * changed, a table that changed and SQLite's refusal roll the whole batch back; an update to
 * DEFAULT is refused at the review.
 */

let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let operations = 0;
type TrpcError = { code: string; message: string; cause?: unknown };

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-mutations-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run(
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, note TEXT, total REAL DEFAULT 0, CHECK (status <> 'bad'))"
  );
  db.run("INSERT INTO orders (status, note) VALUES ('new', 'a'), ('paid', 'b'), ('sent', 'c')");
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-mutations-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${Math.random().toString(36).slice(2, 8)}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

const rowsOf = (sql: string) => {
  const db = new Database(file);
  try {
    return db.query(sql).values();
  } finally {
    db.close();
  }
};

/** A tab's read (of `orders` unless `text` says) and its edit facts. */
async function read(text = 'SELECT * FROM orders ORDER BY id', rowOffset?: number) {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Local ${++operations}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  const tab = await app.caller.providerTabs.create({
    connectionId: view.id,
    request: {
      version: 1,
      providerId: 'sqlite',
      kind: 'sql',
      database: 'main',
      schema: null,
      text,
      parameters: []
    }
  });
  const operationId = `sqlite-read-${++operations}`;
  await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId,
    ...(rowOffset ? { rowOffset } : {})
  });
  const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
  if (!state.editable) throw new Error(`refused: ${state.refusal}`);
  return { tab, operationId, state };
}

type Read = Awaited<ReturnType<typeof read>>;

const prepare = (one: Read, changes: PgRowChange[]) =>
  app.caller.providerMutations.prepare({
    tabId: one.tab.id,
    operationId: one.operationId,
    snapshotId: one.state.snapshotId,
    changes
  });

const apply = (one: Read, prepared: { previewId: string; digest: string }) =>
  app.caller.providerMutations.applyBatch({
    tabId: one.tab.id,
    previewId: prepared.previewId,
    expectedDigest: prepared.digest,
    operationId: `sqlite-apply-${++operations}`
  });

/** The insert field of a column. */
const fieldOf = (one: Read, name: string) =>
  one.state.insert.fields.find((field) => field.name === name)?.fieldId ?? '';

describe('SQLite grid edits', () => {
  it('reviews and applies an update, a delete and an insert in one transaction', async () => {
    const one = await read();
    const [first, second] = one.state.rowTokens;
    const prepared = await prepare(one, [
      { kind: 'update', rowToken: first ?? '', values: { c2: { kind: 'value', text: 'changed' } } },
      { kind: 'delete', rowToken: second ?? '' },
      {
        kind: 'insert',
        draftId: 'd1',
        values: {
          [fieldOf(one, 'status')]: { kind: 'value', text: 'draft' },
          [fieldOf(one, 'total')]: { kind: 'default' }
        }
      }
    ]);
    expect(prepared.counts).toEqual({ updates: 1, deletes: 1, inserts: 1 });
    expect(prepared.statements.map((statement) => statement.sql)).toEqual([
      'DELETE FROM main."orders" WHERE "id" = ?',
      'UPDATE OR ABORT main."orders" SET "note" = ? WHERE "id" = ?',
      'INSERT OR ABORT INTO main."orders" ("status") VALUES (?)'
    ]);
    const answer = await apply(one, prepared);
    expect(answer.status).toBe('success');
    expect((answer.result as SqlResult).affectedRows).toBe('3');
    expect(
      rowsOf("SELECT id, status, ifnull(note, 'NULL'), total FROM orders ORDER BY id")
    ).toEqual([
      [1, 'new', 'changed', 0],
      [3, 'sent', 'c', 0],
      [4, 'draft', 'NULL', 0]
    ]);
  });

  it('an edit of a later window changes its own row, and no row of the first window', async () => {
    const before = rowsOf("SELECT id, ifnull(note, 'NULL') FROM orders ORDER BY id");
    const one = await read('SELECT * FROM orders ORDER BY id', 1);
    const [first] = one.state.rowTokens;
    const prepared = await prepare(one, [
      { kind: 'update', rowToken: first ?? '', values: { c2: { kind: 'value', text: 'window' } } }
    ]);
    expect((await apply(one, prepared)).status).toBe('success');
    const after = rowsOf("SELECT id, ifnull(note, 'NULL') FROM orders ORDER BY id");
    // Only the window's first row, the second of the table, changed.
    expect(after[0]).toEqual(before[0]);
    expect(after[1]).toEqual([before[1]?.[0], 'window'] as never);
    expect(after.slice(2)).toEqual(before.slice(2));
  });

  it('a row another program changed since the read rolls the whole batch back', async () => {
    const one = await read();
    const [first, , third] = one.state.rowTokens;
    const prepared = await prepare(one, [
      { kind: 'update', rowToken: first ?? '', values: { c2: { kind: 'value', text: 'x' } } },
      { kind: 'update', rowToken: third ?? '', values: { c2: { kind: 'value', text: 'y' } } }
    ]);
    const other = new Database(file);
    other.run('UPDATE orders SET total = 9 WHERE id = 3');
    other.close();
    const answer = await apply(one, prepared);
    expect(answer.result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'ROW_CONFLICT', message: SQLITE_ROW_CONFLICT_TEXT, changeIndex: 1 }
    });
    expect(rowsOf('SELECT note FROM orders ORDER BY id')).toEqual([['a'], ['b'], ['c']]);
  });

  it("a table that changed and SQLite's refusal roll the batch back", async () => {
    const changed = await read();
    const schema = await prepare(changed, [
      {
        kind: 'update',
        rowToken: changed.state.rowTokens[0] ?? '',
        values: { c2: { kind: 'value', text: 'x' } }
      }
    ]);
    const other = new Database(file);
    other.run('ALTER TABLE orders ADD COLUMN extra TEXT');
    other.close();
    expect((await apply(changed, schema)).result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'SCHEMA_CHANGED', message: SQLITE_SCHEMA_CHANGED_TEXT }
    });

    const refused = await read();
    const check = await prepare(refused, [
      {
        kind: 'update',
        rowToken: refused.state.rowTokens[0] ?? '',
        values: { c2: { kind: 'value', text: 'kept?' } }
      },
      {
        kind: 'update',
        rowToken: refused.state.rowTokens[1] ?? '',
        values: { c1: { kind: 'value', text: 'bad' } }
      }
    ]);
    expect((await apply(refused, check)).result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'DATABASE_ERROR', serverCodeName: 'SQLITE_CONSTRAINT_CHECK', changeIndex: 1 }
    });
    expect(rowsOf('SELECT note FROM orders ORDER BY id')).toEqual([['a'], ['b'], ['c']]);
  });

  it('an update to DEFAULT and a key change are refused at the review', async () => {
    const one = await read();
    const token = one.state.rowTokens[0] ?? '';
    const toDefault = await rejection<TrpcError>(
      prepare(one, [{ kind: 'update', rowToken: token, values: { c3: { kind: 'default' } } }])
    );
    expect(toDefault.message).toBe(SQLITE_UPDATE_DEFAULT_TEXT);
    const key = await rejection<TrpcError>(
      prepare(one, [
        { kind: 'update', rowToken: token, values: { c0: { kind: 'value', text: '9' } } }
      ])
    );
    expect(key.message).toMatch(/^id cannot be changed here/);
  });
});

describe('SQLite grid edits: capture, typeless columns and ON CONFLICT REPLACE', () => {
  const run = (sql: string) => {
    const db = new Database(file);
    try {
      db.run(sql);
    } finally {
      db.close();
    }
  };

  it('the read and the capture are one transaction; a later change is a conflict', async () => {
    const request = SqliteHostProcess.prototype.request;
    let blocked = '';
    SqliteHostProcess.prototype.request = function (this: SqliteHostProcess, body: never) {
      if ((body as { op: string }).op === 'tableFacts' && blocked === '') {
        // Another program writes between the rows and the capture: the read's lock holds it.
        try {
          run("UPDATE orders SET note = 'other' WHERE id = 1");
          blocked = 'not blocked';
        } catch (error) {
          blocked = (error as Error).message;
        }
      }
      return request.call(this, body);
    } as typeof request;
    let one: Read;
    try {
      one = await read();
    } finally {
      SqliteHostProcess.prototype.request = request;
    }
    expect(blocked).toBe('database is locked');
    // The same change after the capture: the apply finds the row changed.
    run("UPDATE orders SET note = 'other' WHERE id = 1");
    const prepared = await prepare(one, [
      {
        kind: 'update',
        rowToken: one.state.rowTokens[0] ?? '',
        values: { c2: { kind: 'value', text: 'mine' } }
      }
    ]);
    expect((await apply(one, prepared)).result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'ROW_CONFLICT' }
    });
    expect(rowsOf('SELECT note FROM orders WHERE id = 1')).toEqual([['other']]);
  });

  it('a column with no type keeps a number a number', async () => {
    run('CREATE TABLE kv (id INTEGER PRIMARY KEY, v)');
    run('INSERT INTO kv (v) VALUES (42)');
    const one = await read('SELECT * FROM kv');
    const prepared = await prepare(one, [
      {
        kind: 'update',
        rowToken: one.state.rowTokens[0] ?? '',
        values: { c1: { kind: 'value', text: '43' } }
      }
    ]);
    await apply(one, prepared);
    expect(rowsOf('SELECT v, typeof(v) FROM kv')).toEqual([[43, 'integer']]);
    expect(rowsOf('SELECT count(*) FROM kv WHERE v = 43')).toEqual([[1]]);
  });

  it("a table's ON CONFLICT REPLACE does not let an edit delete another row", async () => {
    run('CREATE TABLE u (id INTEGER PRIMARY KEY, email TEXT UNIQUE ON CONFLICT REPLACE)');
    run("INSERT INTO u (email) VALUES ('a'), ('b')");
    const one = await read('SELECT * FROM u ORDER BY id');
    const prepared = await prepare(one, [
      {
        kind: 'update',
        rowToken: one.state.rowTokens[0] ?? '',
        values: { c1: { kind: 'value', text: 'b' } }
      }
    ]);
    expect((await apply(one, prepared)).result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'DATABASE_ERROR', changeIndex: 0 }
    });
    expect(rowsOf('SELECT id, email FROM u ORDER BY id')).toEqual([
      [1, 'a'],
      [2, 'b']
    ]);
  });

  it('a BOOL column takes the 1 and 0 the choice stages, and a text value stays text', async () => {
    // `flag` has NUMERIC affinity; `word` has TEXT affinity, and BOOL in its name too.
    run('CREATE TABLE flags (id INTEGER PRIMARY KEY, flag BOOLEAN, word BOOL TEXT)');
    run("INSERT INTO flags (flag, word) VALUES (0, '0'), (NULL, 'x'), ('yes', '1'), (1, NULL)");
    const one = await read('SELECT * FROM flags ORDER BY id');
    expect(one.state.columns.map((column) => column.type)).toEqual([
      'INTEGER',
      'BOOLEAN',
      'BOOL TEXT'
    ]);
    const [zero, none, yes, solo] = one.state.rowTokens;
    const value = (text: string) => ({ kind: 'value' as const, text });
    const prepared = await prepare(one, [
      // True on 0, and on the text '0' of the TEXT column.
      { kind: 'update', rowToken: zero ?? '', values: { c1: value('1'), c2: value('1') } },
      // True on NULL.
      { kind: 'update', rowToken: none ?? '', values: { c1: value('1') } },
      // A cell of 'yes' edits as text: the user typed 'no'.
      { kind: 'update', rowToken: yes ?? '', values: { c1: value('no') } },
      // False on 1.
      { kind: 'update', rowToken: solo ?? '', values: { c1: value('0') } },
      { kind: 'insert', draftId: 'd1', values: { [fieldOf(one, 'flag')]: value('0') } }
    ]);
    // The review shows what the apply writes: 1 and 0, not the words.
    expect(prepared.statements[0]?.parameters.map((parameter) => parameter.text)).toEqual([
      '1',
      '1',
      '1'
    ]);
    expect((await apply(one, prepared)).status).toBe('success');
    expect(
      rowsOf('SELECT id, flag, typeof(flag), word, typeof(word) FROM flags ORDER BY id')
    ).toEqual([
      [1, 1, 'integer', '1', 'text'],
      [2, 1, 'integer', 'x', 'text'],
      [3, 'no', 'text', '1', 'text'],
      [4, 0, 'integer', null, 'null'],
      [5, 0, 'integer', null, 'null']
    ]);
    // Row 1 held an integer 0 and a text '0', and the row check found it. The written 1 is an
    // integer, so a WHERE on it finds the rows.
    expect(rowsOf('SELECT id FROM flags WHERE flag = 1 ORDER BY id')).toEqual([[1], [2]]);
  });

  it("a constraint's ON CONFLICT ROLLBACK keeps SQLite's text and the change", async () => {
    run('CREATE TABLE r (id INTEGER PRIMARY KEY, n INTEGER NOT NULL ON CONFLICT ROLLBACK)');
    run('INSERT INTO r (n) VALUES (1), (2)');
    const one = await read('SELECT * FROM r ORDER BY id');
    const prepared = await prepare(one, [
      { kind: 'update', rowToken: one.state.rowTokens[0] ?? '', values: { c1: { kind: 'null' } } }
    ]);
    const result = (await apply(one, prepared)).result as SqlResult;
    expect(result).toMatchObject({ writeOutcome: 'rolled-back', error: { changeIndex: 0 } });
    expect(result.error?.message).toMatch(/NOT NULL constraint failed/);
  });
});
