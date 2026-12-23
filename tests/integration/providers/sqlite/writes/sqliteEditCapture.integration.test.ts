import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The SQLite grid's edit capture through the tab routes: a read of one table keeps a snapshot with
 * a token for each row, its key and its hash; a row with a cut value is still found; a table with
 * no primary key is found by its rowid; a read that is not one table, a view, a read without the
 * key and a read-only profile keep their refusal. Real host processes.
 */

let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let operations = 0;

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-edits-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, note TEXT)');
  db.run("INSERT INTO orders (status, note) VALUES ('new', NULL), ('paid', ?)", [
    'x'.repeat(2_000_000)
  ]);
  db.run('CREATE TABLE logs (line TEXT)');
  db.run("INSERT INTO logs VALUES ('a'), ('a')");
  db.run('CREATE VIEW recent AS SELECT * FROM orders');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-edits-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${Math.random().toString(36).slice(2, 8)}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

async function profile(accessMode: 'read-write' | 'read-only' = 'read-write') {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Local ${accessMode} ${++operations}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return { id: view.id, revision: view.configRevision };
}

/** Runs `text` in a tab and answers the edit view of its read. */
async function editOf(text: string, accessMode: 'read-write' | 'read-only' = 'read-write') {
  const { id, revision } = await profile(accessMode);
  const tab = await app.caller.providerTabs.create({
    connectionId: id,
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
  const operationId = `sqlite-edit-${++operations}`;
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  expect(answer.status).toBe('success');
  return {
    view: app.runtime.sqliteEditSnapshots.view(operationId, revision),
    snapshot: app.runtime.sqliteEditSnapshots.snapshot(operationId)
  };
}

describe('the SQLite edit capture', () => {
  it('a read of one table keeps a token, a key and a hash for each row, a cut value too', async () => {
    const { view, snapshot } = await editOf('SELECT * FROM orders ORDER BY id');
    expect(view).toMatchObject({
      editable: true,
      relation: { schema: 'main', name: 'orders' },
      canDelete: true
    });
    if (!view.editable) throw new Error('not editable');
    expect(view.rowTokens).toHaveLength(2);
    expect(view.rowRefusals).toBeUndefined();
    expect(view.columns.map((column) => [column.name, column.refusal])).toEqual([
      ['id', 'key'],
      ['status', null],
      ['note', null]
    ]);
    expect(snapshot?.capture.key).toEqual({ kind: 'columns', names: ['id'] });
    expect(snapshot?.capture.rows.map((row) => row.key)).toEqual([
      [{ kind: 'integer', text: '1' }],
      [{ kind: 'integer', text: '2' }]
    ]);
    // The second row's note was cut in the result; its hash covers the whole value.
    const hashes = snapshot?.capture.rows.map((row) => row.hash) ?? [];
    expect(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash ?? ''))).toBe(true);
    expect(new Set(hashes).size).toBe(2);
  });

  it('a table with no primary key is found by the rowid its read selects', async () => {
    const { view, snapshot } = await editOf('SELECT rowid, * FROM logs');
    expect(view.editable).toBe(true);
    expect(snapshot?.capture.key).toEqual({ kind: 'rowid' });
    // Two equal rows have two hashes of the same values: the rowid tells them apart.
    expect(snapshot?.capture.rows.map((row) => row.key)).toEqual([
      [{ kind: 'integer', text: '1' }],
      [{ kind: 'integer', text: '2' }]
    ]);
  });

  it('Browse of a table with no primary key reads its rowid, so its rows can be edited', async () => {
    const { id, revision } = await profile();
    // The app opens a Browse formatted, and the formatted text still edits.
    const browse = (name: string) =>
      app.caller.providerTabs.create({
        connectionId: id,
        format: true,
        browse: { version: 1, providerId: 'sqlite', kind: 'table', name }
      });
    expect((await browse('orders')).request.text).toBe(
      'SELECT\n  *\nFROM\n  "orders"\nLIMIT\n  100'
    );
    const logs = await browse('logs');
    expect(logs.request.text).toBe('SELECT\n  rowid, *\nFROM\n  "logs"\nLIMIT\n  100');
    const operationId = `sqlite-edit-${++operations}`;
    await app.caller.providerTabs.execute({
      tabId: logs.id,
      expectedRequestRevision: logs.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    expect(app.runtime.sqliteEditSnapshots.view(operationId, revision).editable).toBe(true);
  });

  it('keeps the refusal of a read the grid cannot edit', async () => {
    expect((await editOf('SELECT line FROM logs')).view).toEqual({
      editable: false,
      refusal: 'no-key'
    });
    expect((await editOf('SELECT status FROM orders')).view).toEqual({
      editable: false,
      refusal: 'key-columns'
    });
    expect((await editOf('SELECT * FROM recent')).view).toEqual({
      editable: false,
      refusal: 'relation-kind'
    });
    expect((await editOf('SELECT count(*) FROM orders')).view).toEqual({
      editable: false,
      refusal: 'shape'
    });
    expect((await editOf('SELECT * FROM orders', 'read-only')).view).toEqual({
      editable: false,
      refusal: 'read-only'
    });
  });
});
