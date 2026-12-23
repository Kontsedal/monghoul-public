import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { answerWireBytes } from '@sidecar/mcp/answers/operationAnswers';
import { callTool, executeQuery, newOperationId } from '@tests/helpers/app/mcpV2';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * MCP query edge cases: scope by an operation's own target, one setup per operation ID, the whole
 * answer within 1 MiB, the review's submission, one deadline, and no reserved ID left by a failed
 * setup.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_mcp_review_fixes';

describe('MCP review and query edge cases', () => {
  let app: TestApp;
  let mcp: Client;
  let connectionId: string;
  const env: Record<string, string | undefined> = {};

  const setEnv = (key: string, value: string) => {
    if (!(key in env)) env[key] = process.env[key];
    process.env[key] = value;
  };

  beforeEach(async () => {
    app = await createTestApp(`mcp-review-fixes-${Math.random().toString(36).slice(2, 8)}`);
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'fixes-conn', uri: URI });
  });

  afterEach(async () => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
      delete env[key];
    }
    await app.cleanup();
  });

  /** Open tabs: a removed tab stays in the table as closed. */
  const tabCount = () =>
    (
      app.sqlite.query('SELECT COUNT(*) AS n FROM tabs WHERE closed_at IS NULL').get() as {
        n: number;
      }
    ).n;

  const onlyDatabase = (database: string) =>
    app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: [database] }] }
    });

  it('a result is read against its own database, not the connection', async () => {
    const { json: ran } = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: "'from the first database'"
    });
    expect(ran.state).toBe('completed');
    await onlyDatabase('another');

    for (const tool of ['result_get', 'operation_get']) {
      const read = await callTool(mcp, tool, { operationId: ran.operationId });
      expect(read.isError).toBe(true);
      expect(read.text).toContain('Out of MCP scope');
    }
  });

  it('a running query is checked against its own database too', async () => {
    const { json: running } = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: "await sleep(3000); 'slow'",
      waitMs: 0
    });
    expect(running.state).toBe('accepted');
    await onlyDatabase('another');

    const state = await callTool(mcp, 'operation_get', { operationId: running.operationId });
    expect(state.isError).toBe(true);
    expect(state.text).toContain('Out of MCP scope');
    await callTool(mcp, 'operation_cancel', { operationId: running.operationId });
  });

  it('a review that names only a tab carries the tab target, so a narrower scope hides it', async () => {
    const tab = (
      await callTool(mcp, 'workspace_open', { connectionId, dbName: DB, code: 'db.a.find()' })
    ).json;
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'ask', appDelete: 'allow', database: 'allow' }
    });
    const held = (
      await callTool(mcp, 'workspace_update', { tabId: tab.id, code: "db.secret.find({ k: 'v' })" })
    ).json;
    expect(held.status).toBe('pending_approval');
    const review = app.runtime.approvalBroker.findByOperationId(held.operationId);
    expect(review?.connectionId).toBe(connectionId);
    expect(review?.dbName).toBe(DB);

    await onlyDatabase('another');
    const listed = (await callTool(mcp, 'operation_get')).json;
    const ids = [...listed.pending, ...listed.recent].map(
      (entry: { operationId?: string }) => entry.operationId
    );
    expect(ids).not.toContain(held.operationId);
    const byId = await callTool(mcp, 'operation_get', { operationId: held.operationId });
    expect(byId.isError).toBe(true);
    expect(byId.text).not.toContain('db.secret');
  });

  it('a tab moved to an allowed target does not show the run of its old one', async () => {
    const { json: ran } = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: "'old target'",
      mode: 'tab'
    });
    await app.caller.tab.updateTarget({ id: ran.tabId, connectionId, dbName: 'another' });
    await onlyDatabase('another');

    const tab = (await callTool(mcp, 'tab_get', { tabId: ran.tabId })).json;
    expect(tab.latestOperationId).toBeUndefined();
    expect(tab.result).toBeUndefined();
    const workspace = (await callTool(mcp, 'workspace_get')).json;
    expect(workspace.tabs[ran.tabId].latestOperationId).toBeUndefined();
  });

  it('two calls with one ID at once open one tab and run once', async () => {
    const before = tabCount();
    const operationId = await newOperationId(mcp);
    const call = { connectionId, dbName: DB, code: "'once'", operationId, mode: 'tab' as const };
    const [first, second] = await Promise.all([executeQuery(mcp, call), executeQuery(mcp, call)]);

    expect(tabCount()).toBe(before + 1);
    expect(first.json.tabId).toBe(second.json.tabId);
    expect(first.json.operationId).toBe(second.json.operationId);
  });

  it('two reviewed calls with one ID at once queue one review in one tab', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const before = tabCount();
    const operationId = await newOperationId(mcp);
    const call = { connectionId, dbName: DB, code: 'db.a.deleteMany({})', operationId };
    const [first, second] = await Promise.all([executeQuery(mcp, call), executeQuery(mcp, call)]);

    expect(tabCount()).toBe(before + 1);
    expect(first.json.state).toBe('review-required');
    expect(second.json.approvalId).toBe(first.json.approvalId);
    expect(second.json.tabId).toBe(first.json.tabId);
  });

  it('a result of escaped text keeps the whole answer within 1 MiB', async () => {
    const { json: answer } = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: "return Array.from({ length: 600 }, () => '\"'.repeat(400))"
    });
    expect(answer.state).toBe('completed');
    expect(answerWireBytes(answer)).toBeLessThanOrEqual(1024 * 1024);
    expect(answer.result.projection.complete).toBe(false);
    expect(answer.result.result.value.length).toBeGreaterThan(0);

    const read = (await callTool(mcp, 'result_get', { operationId: answer.operationId })).json;
    expect(answerWireBytes(read)).toBeLessThanOrEqual(1024 * 1024);
  });

  it('a retry of a review with another result limit is a conflict', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const operationId = await newOperationId(mcp);
    const call = { connectionId, dbName: DB, code: 'db.a.deleteMany({})', operationId };
    expect((await executeQuery(mcp, { ...call, resultLimit: 1 })).json.state).toBe(
      'review-required'
    );
    const retry = await executeQuery(mcp, { ...call, resultLimit: 1000 });
    expect(retry.isError).toBe(true);
    expect(retry.json.error.code).toBe('REQUEST_CONFLICT');
  });

  it('waitMs 0 answers a reviewed query at once, without the hold', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const startedAt = Date.now();
    const { json: answer } = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: 'db.a.deleteMany({})',
      waitMs: 0
    });
    expect(answer.state).toBe('review-required');
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('a short wait bounds the review hold too', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const startedAt = Date.now();
    const { json: answer } = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: 'db.a.deleteMany({})',
      waitMs: 300
    });
    expect(answer.state).toBe('review-required');
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it('a review whose tab cannot open leaves its ID free', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const operationId = await newOperationId(mcp);
    const call = { connectionId, dbName: DB, code: 'db.a.deleteMany({})', operationId };
    const failing = spyOn(app.mcpModels.workspaceModel, 'addQueryTab').mockImplementationOnce(
      async () => {
        throw new Error('disk full');
      }
    );
    const failed = await executeQuery(mcp, call);
    expect(failed.isError).toBe(true);
    failing.mockRestore();

    // A tombstone, not a reservation: nothing waits on it, and the ID is never reused.
    expect(app.runtime.queryRunCoordinator.registry.lookup(operationId).kind).toBe('expired');
    expect((await executeQuery(mcp, call)).json.error.code).toBe('OPERATION_EXPIRED');
    expect(
      (await executeQuery(mcp, { ...call, operationId: await newOperationId(mcp) })).json.state
    ).toBe('review-required');
  });

  it('a review the broker cannot queue removes its tab and frees its ID', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const before = tabCount();
    const operationId = await newOperationId(mcp);
    const failing = spyOn(app.runtime.approvalBroker, 'request').mockImplementationOnce(
      async () => {
        throw new Error('queue broken');
      }
    );
    const failed = await executeQuery(mcp, {
      connectionId,
      dbName: DB,
      code: 'db.a.deleteMany({})',
      operationId
    });
    failing.mockRestore();

    expect(failed.isError).toBe(true);
    expect(tabCount()).toBe(before);
    expect(app.runtime.queryRunCoordinator.registry.lookup(operationId).kind).toBe('expired');
  });
});
