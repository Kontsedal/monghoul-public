import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { callTool } from '@tests/helpers/app/mcpV2';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The open rows of PostgreSQL on the fixture: a query on a cold profile is one query row and one
 * `connection.open` child; a second query makes no child; two cold queries at once make one; the
 * user's Connect is the sidebar's; an MCP read is the MCP's; and after the server ends the
 * profile's backends, the next run opens a `connection.reconnect` from the `system` origin as its
 * child. No query is sent again.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-open-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-open-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(name = 'Open log'): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function draft(connectionId: string, text = 'SELECT 1 AS one'): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
}

async function run(
  tab: ProviderQueryTab
): Promise<{ operationId: string; answer: ProviderRunAnswer }> {
  const operationId = nextId();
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

/** The query rows of the log, oldest first. */
async function queryRows() {
  const page = await app.caller.operationLogs.listActivities({
    filter: { categories: ['query'], mode: 'all' },
    pageSize: 200
  });
  return page.rows.reverse();
}

/** Ends every backend of the writer role that Monghoul holds, as an administrator would. */
async function terminateBackends(): Promise<number> {
  const admin = new pg.Client({
    host: fixtureHost(),
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    user: FIXTURE_ROLES.admin.user,
    password: FIXTURE_ROLES.admin.password
  });
  await admin.connect();
  try {
    const { rows } = await admin.query<{ ended: boolean }>(
      `SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity
        WHERE usename = $1 AND application_name = 'Monghoul' AND pid <> pg_backend_pid()`,
      [WRITER.user]
    );
    return rows.length;
  } finally {
    await admin.end();
  }
}

/** Waits until the writer role has an active `pg_sleep` on the server. */
async function untilSleeping(): Promise<void> {
  const admin = new pg.Client({
    host: fixtureHost(),
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    user: FIXTURE_ROLES.admin.user,
    password: FIXTURE_ROLES.admin.password
  });
  await admin.connect();
  try {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { rows } = await admin.query(
        `SELECT 1 FROM pg_stat_activity
          WHERE usename = $1 AND state = 'active' AND query LIKE 'SELECT pg_sleep%'`,
        [WRITER.user]
      );
      if (rows.length > 0) return;
      await Bun.sleep(20);
    }
    throw new Error('The sleep did not start');
  } finally {
    await admin.end();
  }
}

describe.skipIf(!up)('the open rows of PostgreSQL', () => {
  it('a cold query has one open child; a second query has none', async () => {
    const connectionId = await profile();
    const tab = await draft(connectionId);
    const first = await run(tab);
    expect(first.answer.status).toBe('success');
    const second = await run(tab);
    expect(second.answer.status).toBe('success');
    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      providerId: 'postgresql',
      action: 'open',
      state: 'success',
      origin: 'user',
      source: 'editor',
      parentOperationId: first.operationId,
      connectionId,
      targetSnapshot: { kind: 'saved', profileId: connectionId, label: 'Open log' }
    });
    expect(rows[0]?.steps).toEqual([{ phase: 'connect', outcome: 'success' }]);
    for (const secret of [WRITER.password, WRITER.user, String(FIXTURE_SERVERS.pg18.port)]) {
      expect(rows[0]?.text).not.toContain(secret);
    }
  });

  it('two cold queries at once have one open child', async () => {
    const connectionId = await profile();
    const [one, two] = [await draft(connectionId), await draft(connectionId)];
    const answers = await Promise.all([run(one as ProviderQueryTab), run(two as ProviderQueryTab)]);
    expect(answers.map(({ answer }) => answer.status)).toEqual(['success', 'success']);
    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(answers.map(({ operationId }) => operationId)).toContain(
      rows[0]?.parentOperationId as string
    );
  });

  it("the user's Connect is the sidebar's open; an MCP read is the MCP's", async () => {
    const connectionId = await profile();
    await app.caller.providerProfiles.connect({ connectionId });
    const other = await profile('Open log MCP');
    const mcp = await app.connectMCP();
    const listed = await callTool(mcp, 'resource_list', { connectionId: other });
    expect(listed.isError).toBe(false);
    const rows = await connectionRows(app.caller);
    const byProfile = (id: string) => rows.filter((row) => row.connectionId === id);
    expect(byProfile(connectionId)).toEqual([
      expect.objectContaining({ action: 'open', origin: 'user', source: 'sidebar' })
    ]);
    expect(byProfile(other)).toEqual([
      expect.objectContaining({
        action: 'open',
        origin: 'mcp',
        source: 'mcp',
        parentOperationId: null
      })
    ]);
  });

  it('after the backends end, the next run opens the reconnect itself; nothing is sent again', async () => {
    const connectionId = await profile();
    const tab = await draft(connectionId);
    expect((await run(tab)).answer.status).toBe('success');
    expect(await terminateBackends()).toBeGreaterThan(0);
    // The pooled clients hear the end of their sockets, and the dead ones leave the idle lists.
    await Bun.sleep(300);
    // The next run gets no dead client: it opens a new one, and the reconnect row is its child.
    const after = await run(tab);
    expect(after.answer.status).toBe('success');

    const rows = await connectionRows(app.caller);
    expect(rows.map((row) => row.action).sort()).toEqual(['open', 'reconnect']);
    const reconnect = rows.find((row) => row.action === 'reconnect');
    expect(reconnect).toMatchObject({
      state: 'success',
      origin: 'system',
      source: 'editor',
      reason: 'connection-lost',
      attempt: 1,
      parentOperationId: after.operationId
    });
    // One query row for each run the case made: nothing ran a query again on its own. Each keeps
    // the user's origin.
    const queries = await queryRows();
    expect(queries.map((row) => [row.state, row.origin, row.source])).toEqual([
      ['success', 'user', 'editor'],
      ['success', 'user', 'editor']
    ]);
    // The profile's read-only access holds on the reconnected generation: a write is still refused,
    // and it opens no new client.
    const write = await draft(connectionId, 'CREATE TABLE rlq_guarded (n int)');
    const refused = await run(write);
    expect(refused.answer.status).toBe('rejected');
    expect((await connectionRows(app.caller)).map((row) => row.action).sort()).toEqual([
      'open',
      'reconnect'
    ]);
  });

  it("the user's Stop of a run is no lost connection: the next open is no reconnect", async () => {
    const connectionId = await profile();
    // A first run leaves an idle client, so the generation stays open through the Stop.
    const quick = await draft(connectionId);
    expect((await run(quick)).answer.status).toBe('success');
    const slow = await draft(connectionId, 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = app.caller.providerTabs.execute({
      tabId: slow.id,
      expectedRequestRevision: slow.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    await untilSleeping();
    expect((await app.caller.operations.cancelTask({ operationId })).stopped).toBe(true);
    // The server cancels the statement, so the client stays open. A Stop that must destroy the
    // socket calls `end()` first, so `pg` sends no `error` and nothing marks the client lost.
    await running;
    await Bun.sleep(300);
    expect((await run(quick)).answer.status).toBe('success');

    // One open for the three runs: no reconnect, and the generation never closed.
    const rows = await connectionRows(app.caller);
    expect(rows.map((row) => row.action)).toEqual(['open']);
  });
});
