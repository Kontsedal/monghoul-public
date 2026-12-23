import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { activityRows } from '@tests/helpers/app/activityRows';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Export's All rows of a SQLite draft's result through the routes: the statement runs again without
 * its own LIMIT and OFFSET, with the values the draft binds, and every row goes to the file. The
 * log row names the profile only.
 */

let app: TestApp;
let dir = '';
let file = '';
let count = 0;

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-query-export-'));
  file = join(dir, 'rows.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, kind TEXT, n INTEGER)');
  db.run(
    "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 1500) INSERT INTO t (kind, n) SELECT CASE WHEN i % 2 = 0 THEN 'even' ELSE 'odd' END, i FROM c"
  );
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-query-export-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function settled(operationId: string) {
  for (let i = 0; i < 600; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

describe('All rows of a SQLite result', () => {
  it('runs the statement again without its LIMIT, with its bound value, to one file', async () => {
    const view = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'sqlite',
        name: 'Rows',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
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
        text: 'SELECT n FROM t WHERE kind = :kind ORDER BY n LIMIT 5 OFFSET 2',
        parameters: [{ name: ':kind', typeOid: null, text: 'even' }]
      }
    });
    const resultOperationId = `read-${++count}`;
    await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: resultOperationId
    });
    const out = join(dir, 'even.csv');
    const operationId = `export-${++count}`;
    await app.caller.sqlExport.exportQuery({
      tabId: tab.id,
      resultOperationId,
      grant: app.grant(out, 'write'),
      operationId,
      format: 'csv'
    });
    expect((await settled(operationId)).status).toBe('completed');
    const lines = readFileSync(out, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
    // The header and every even row: 750, not the 5 the LIMIT kept.
    expect(lines).toHaveLength(751);
    expect(lines.slice(0, 3)).toEqual(['n', '2', '4']);
    const [row] = await activityRows(app.operationLogsModel, {
      categories: ['transfer'],
      actions: ['export'],
      mode: 'all'
    });
    expect(row?.state).toBe('success');
    expect(JSON.stringify(row)).not.toContain('rows.db');
  });
});
