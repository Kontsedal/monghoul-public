import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { SQLITE_PATH_REFUSAL_TEXT } from '@sidecar/providers/sqlite/run/sqlitePathGuard';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * SQLite over MCP: the catalog's listing and description, a read through `query_execute`, the map
 * tools with SQLite's join, a draft on `main`, and the file's path kept from every answer, also
 * from a statement that would read it.
 */

let app: TestApp;
let dir = '';
let file = '';

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-mcp-'));
  file = join(dir, 'secret-name.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE)');
  db.run(
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id), big INTEGER)'
  );
  db.run("INSERT INTO customers VALUES (1, 'a@x'), (2, 'b@x')");
  db.run('INSERT INTO orders VALUES (10, 1, 9223372036854775807), (11, 2, 5)');
  // A view that selects the path: the statement guard cannot see it.
  db.run('CREATE VIEW where_am_i AS SELECT name, file FROM pragma_database_list');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile() {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: 'Local file',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

/** Whether a text holds any form of the file's path. */
const leaks = (text: string) =>
  [file, file.replaceAll('\\', '/'), dir, 'secret-name.db'].some((form) =>
    text.toLowerCase().includes(form.toLowerCase())
  );

const sqliteRequest = (text: string) => ({
  version: 1,
  providerId: 'sqlite',
  kind: 'sql',
  database: 'main',
  schema: null,
  text,
  parameters: []
});

describe('SQLite over MCP', () => {
  it('lists main and its objects, describes a table, and names no path anywhere', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const answers: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      const answer = await callTool(mcp, name, args);
      answers.push(answer.text);
      return answer;
    };
    const profiles = await call('profile_list', {});
    expect(profiles.text).toContain('"providerId":"sqlite"');
    const info = await call('server_info', {});
    expect(info.json.providers).toContainEqual({
      id: 'sqlite',
      features: ['catalog', 'databaseMap'],
      requestVersions: [1],
      resultVersions: [1]
    });
    const databases = await call('resource_list', { connectionId });
    expect(databases.json.items).toEqual([{ name: 'main', kind: 'database', locator: null }]);
    const objects = await call('resource_list', { connectionId, dbName: 'main' });
    expect(objects.isError).toBe(false);
    const orders = objects.json.items.find((item: { name: string }) => item.name === 'orders');
    expect(orders.locator).toEqual({
      version: 1,
      providerId: 'sqlite',
      kind: 'table',
      name: 'orders'
    });
    const described = await call('resource_describe', { connectionId, locator: orders.locator });
    expect(described.json.description.columns.map((c: { name: string }) => c.name)).toEqual([
      'id',
      'customer_id',
      'big'
    ]);
    expect((await call('resource_list', { connectionId, dbName: 'other' })).isError).toBe(true);
    expect(
      (await call('resource_list', { connectionId, dbName: 'main', schema: 'x' })).isError
    ).toBe(true);
    expect(answers.some(leaks)).toBe(false);
  });

  it('runs a read with exact values, and refuses a statement that reads the path', async () => {
    const connectionId = await profile();
    // The policy that runs a query with no review; the path refusal comes before any review.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const read = await callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: sqliteRequest('SELECT id, big FROM orders ORDER BY id'),
      presentation: { mode: 'headless' },
      waitMs: 10_000
    });
    expect(read.isError).toBe(false);
    expect(read.json.state).toBe('completed');
    expect(read.json.result.result.payload.rows).toEqual([
      ['10', '9223372036854775807'],
      ['11', '5']
    ]);
    for (const text of [
      'PRAGMA database_list',
      'SELECT file FROM pragma_database_list',
      'WITH d AS (SELECT * FROM "PRAGMA_DATABASE_LIST") SELECT file FROM d'
    ]) {
      const refused = await callTool(mcp, 'query_execute', {
        operationId: await newOperationId(mcp),
        connectionId,
        request: sqliteRequest(text)
      });
      expect(refused.json).toMatchObject({
        state: 'rejected',
        error: { code: 'FORBIDDEN_FOR_ASSISTANT', message: SQLITE_PATH_REFUSAL_TEXT }
      });
      expect(leaks(refused.text)).toBe(false);
    }
    // A view that selects the path answers with the path scrubbed.
    const viaView = await callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: sqliteRequest('SELECT name, file FROM where_am_i'),
      presentation: { mode: 'headless' },
      waitMs: 10_000
    });
    expect(viaView.json.state).toBe('completed');
    expect(viaView.json.result.result.payload.rows).toEqual([['main', '<file>']]);
    expect(leaks(viaView.text)).toBe(false);
    // Another database is refused by the request's shape.
    const other = await callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: { ...sqliteRequest('SELECT 1'), database: 'other' }
    });
    expect(other.isError).toBe(true);
  });

  it("reads the map with SQLite's join, and opens a draft on main only", async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const map = await callTool(mcp, 'sqlite_map_get', { connectionId, dbName: 'main' });
    expect(map.isError).toBe(false);
    const line = map.json.relationships.find(
      (r: { from: string }) => r.from === 'orders.customer_id'
    );
    expect(line).toMatchObject({
      to: 'customers.id',
      tier: 'verified',
      join: 'SELECT *\nFROM "orders" AS t0\nJOIN "customers" AS t1 ON t0."customer_id" = t1."id"\nLIMIT 100'
    });
    expect(leaks(map.text)).toBe(false);
    const wrong = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: 'other',
      code: 'SELECT 1'
    });
    expect(wrong.isError).toBe(true);
    const draft = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: 'main',
      code: 'SELECT * FROM orders LIMIT 20'
    });
    expect(draft.isError).toBe(false);
    // A SQLite map tool takes main only.
    expect(
      (await callTool(mcp, 'sqlite_map_open', { connectionId, dbName: 'other' })).isError
    ).toBe(true);
    // A MongoDB map tool refuses the profile.
    expect((await callTool(mcp, 'mongodb_map_get', { connectionId, dbName: 'main' })).isError).toBe(
      true
    );
  });

  it('an approval asks again: an edit that reads the path is refused, and nothing runs', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const mcp = await app.connectMCP();
    const operationId = await newOperationId(mcp);
    const answer = await callTool(mcp, 'query_execute', {
      operationId,
      connectionId,
      request: sqliteRequest('SELECT count(*) FROM orders'),
      waitMs: 0
    });
    expect(answer.json).toMatchObject({ state: 'review-required' });
    const tabId = answer.json.tabId as string;
    const approvalId = answer.json.approvalId as string;
    const tab = (await app.caller.tab.get({ id: tabId })) as ProviderQueryTab;
    const request = { ...tab.request, text: 'SELECT file FROM pragma_database_list' };
    const saved = await app.caller.providerTabs.updateRequest({
      tabId,
      expectedRequestRevision: tab.requestRevision,
      request
    });
    expect(saved).toMatchObject({ status: 'saved' });
    const broker = app.runtime.approvalBroker;
    const approval = broker.get(approvalId);
    const digest = await sqlReviewDigest({
      connectionId,
      configRevision: approval?.configRevision ?? 1,
      database: request.database,
      schema: request.schema,
      text: request.text,
      resultLimit: tab.resultLimit,
      parameters: request.parameters
    });
    const refused = await app.caller.providerApprovals
      .approveAndExecute({
        tabId,
        approvalId,
        operationId: approval?.operationId ?? '',
        expectedDigest: digest,
        overrideWriteProtection: false,
        expectedRequestRevision: (saved as { requestRevision: number }).requestRevision
      })
      .then(
        () => null,
        (error: { code?: string; message?: string }) => error
      );
    expect(refused?.message).toContain(SQLITE_PATH_REFUSAL_TEXT);
    expect(broker.get(approvalId)?.status).toBe('pending');
    const runs = app.sqlite
      .query('SELECT count(*) AS n FROM operation_logs WHERE operation_id = ?')
      .get(operationId) as { n: number };
    expect(runs.n).toBe(0);
  });
});
