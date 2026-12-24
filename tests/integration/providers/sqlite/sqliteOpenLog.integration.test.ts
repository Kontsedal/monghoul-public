import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The open rows of SQLite: a query on a cold profile is one `connection.open` child of its query
 * row, with no network step, because the host process opens a file; a second query reuses the idle
 * host and makes none; the sidebar's Connect and Disconnect are the user's rows from the sidebar; a
 * file that went missing is one `error` row that does not name the file's path.
 */

let app: TestApp;
let dir = '';
let count = 0;

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-open-log-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-open-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.sqliteContexts.closeAll();
  app.cleanup();
});

async function profile(): Promise<{ id: string; file: string }> {
  const file = join(dir, `shop-${++count}.db`);
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE items (id INTEGER PRIMARY KEY)');
  db.close();
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Open log ${count}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return { id: view.id, file };
}

async function run(connectionId: string) {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'sqlite',
      kind: 'sql',
      database: 'main',
      schema: null,
      text: 'SELECT 1 AS one',
      parameters: []
    }
  });
  const operationId = `sqlite-open-${++count}`;
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  return { operationId, answer };
}

describe('the open rows of SQLite', () => {
  it('a cold query has one open child with no step; a second query has none', async () => {
    const { id } = await profile();
    const first = await run(id);
    expect(first.answer.status).toBe('success');
    expect((await run(id)).answer.status).toBe('success');

    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'open',
      state: 'success',
      origin: 'user',
      source: 'editor',
      connectionId: id,
      parentOperationId: first.operationId
    });
    expect(rows[0]?.steps).toEqual([]);
  });

  it("the sidebar's Connect and Disconnect are the user's rows from the sidebar", async () => {
    const { id } = await profile();
    await app.caller.providerProfiles.connect({ connectionId: id });
    await app.caller.providerProfiles.disconnect({ connectionId: id });

    const rows = await connectionRows(app.caller);
    expect(rows.map((row) => [row.action, row.state, row.origin, row.source]).sort()).toEqual([
      ['disconnect', 'success', 'user', 'sidebar'],
      ['open', 'success', 'user', 'sidebar']
    ]);
  });

  it("a file that went missing is one error row that does not name the file's path", async () => {
    const { id, file } = await profile();
    rmSync(file);
    expect((await run(id)).answer.status).toBe('error');

    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'open', state: 'error' });
    expect(rows[0]?.text).not.toContain(file);
    expect(rows[0]?.text).not.toContain(JSON.stringify(file).slice(1, -1));
  });

  it('a refresh of a file that went missing is an error catalog row', async () => {
    const { id, file } = await profile();
    rmSync(file);
    await app.caller.providerCatalog.sqliteListChildren({ connectionId: id, refresh: true });
    const page = await app.caller.operationLogs.listActivities({
      filter: { categories: ['catalog'], mode: 'all' },
      pageSize: 50
    });
    expect(page.rows.map((row) => [row.action, row.state])).toEqual([['refresh', 'error']]);
    expect(JSON.stringify(page.rows)).not.toContain(file);
  });
});
