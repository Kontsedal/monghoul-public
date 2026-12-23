import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { executeQuery } from '@tests/helpers/app/mcpV2';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The open rows of MongoDB's pool on the test server: a query on a cold profile is one query row
 * and one `connection.open` child; a second query makes no child; an MCP query's child is the
 * MCP's. The profile goes through a local TCP proxy, so the case can end the connection: the next
 * query finds the pooled client dead, and its connect is a `connection.reconnect` from the `system`
 * origin under that query. A reconnect that fails counts on to the next. Needs `mongodb-plain`
 * (27025).
 */

const PLAIN = TEST_PORTS.MONGODB_PLAIN;
const up = await isServiceUp(PLAIN);

/** A proxy to the test server that the case can stop, and start again on the same port. */
async function proxy() {
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  let port = 0;
  const start = () =>
    new Promise<void>((done) => {
      const listening = createServer((inbound) => {
        const outbound = connect(PLAIN, '127.0.0.1');
        for (const socket of [inbound, outbound]) {
          sockets.add(socket);
          socket.on('error', () => undefined);
          socket.on('close', () => sockets.delete(socket));
        }
        inbound.pipe(outbound).pipe(inbound);
      });
      server = listening;
      listening.listen(port, '127.0.0.1', () => {
        port = (listening.address() as { port: number }).port;
        done();
      });
    });
  const stop = () =>
    new Promise<void>((done) => {
      for (const socket of sockets) socket.destroy();
      if (server) server.close(() => done());
      else done();
      server = null;
    });
  await start();
  return { port: () => port, start, stop };
}

let app: TestApp;
let tcp: Awaited<ReturnType<typeof proxy>>;
beforeEach(async () => {
  app = await createTestApp(`mongo-open-log-${Math.random().toString(36).slice(2, 8)}`);
  tcp = await proxy();
});
afterEach(async () => {
  await app.cleanup();
  await tcp.stop();
});

let runs = 0;
/** Runs the tab and answers the run's operation ID and the state of its query row. */
async function run(tabId: string): Promise<{ operationId: string; state: string | undefined }> {
  const operationId = `mongo-open-${++runs}`;
  await app.caller.tab.execute({ id: tabId, operationId });
  const page = await app.caller.operationLogs.listActivities({
    filter: { categories: ['query'], mode: 'all' },
    pageSize: 200
  });
  return { operationId, state: page.rows.find((row) => row.operationId === operationId)?.state };
}

/** Waits until a connection row of `action` has ended. */
async function settled(action: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const rows = await connectionRows(app.caller);
    if (rows.some((row) => row.action === action && row.state !== 'running')) return;
    await Bun.sleep(100);
  }
  throw new Error(`no ${action} row ended`);
}

async function queryTab(connectionId: string): Promise<string> {
  const tab = await app.caller.tab.addQuery({
    connectionId,
    dbName: 'openlog',
    code: "'ping'",
    title: 'Open log',
    panelId: app.defaultPanelId
  } as never);
  return tab.id;
}

describe.skipIf(!up)('the open rows of MongoDB', () => {
  it('a cold query has one open child; a second query has none', async () => {
    const connectionId = seedConnection(app, {
      name: 'Proxied',
      uri: `mongodb://127.0.0.1:${tcp.port()}/?directConnection=true`,
      timeout: 2000
    });
    const tabId = await queryTab(connectionId);
    const first = await run(tabId);
    expect(first.state).toBe('success');
    expect((await run(tabId)).state).toBe('success');
    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      providerId: 'mongodb',
      action: 'open',
      state: 'success',
      origin: 'user',
      source: 'editor',
      parentOperationId: first.operationId,
      connectionId,
      targetSnapshot: { kind: 'saved', profileId: connectionId, label: 'Proxied' }
    });
    expect(rows[0]?.steps).toEqual([{ phase: 'connect', outcome: 'success' }]);
    expect(rows[0]?.text).not.toContain(String(tcp.port()));
  });

  it('a lost connection: the next queries reconnect, numbered, from the system origin', async () => {
    // Write protection on, so the case can show it holds after the reconnect.
    const connectionId = seedConnection(app, {
      name: 'Proxied',
      uri: `mongodb://127.0.0.1:${tcp.port()}/?directConnection=true`,
      timeout: 2000,
      writeProtection: { enabled: true }
    });
    const tabId = await queryTab(connectionId);
    expect((await run(tabId)).state).toBe('success');
    await tcp.stop();
    // The pooled client's ping fails, and its reconnect cannot reach the server either. The
    // ping and the reconnect each wait for the server's selection timeout, which is the run's
    // timeout too, so the run ends first and the reconnect goes on to its own end.
    const down = await run(tabId);
    expect(down.state).toBe('error');
    await settled('reconnect');
    await tcp.start();
    const back = await run(tabId);
    expect(back.state).toBe('success');

    const rows = (await connectionRows(app.caller)).reverse();
    expect(rows.map((row) => [row.action, row.state, row.attempt, row.parentOperationId])).toEqual([
      ['open', 'success', undefined, expect.any(String)],
      ['reconnect', 'error', 1, down.operationId],
      ['reconnect', 'success', 2, back.operationId]
    ]);
    for (const row of rows.slice(1)) {
      expect(row).toMatchObject({ origin: 'system', source: 'editor', reason: 'connection-lost' });
      expect(row.text).not.toContain(String(tcp.port()));
    }
    // One query row for each run the case made: the failed query was not sent again.
    const queries = await app.caller.operationLogs.listActivities({
      filter: { categories: ['query'], mode: 'all' },
      pageSize: 200
    });
    expect(queries.rows.map((row) => row.state).reverse()).toEqual(['success', 'error', 'success']);
    // Each query root keeps the user's origin and the editor source; only the reconnect children
    // are the system's.
    expect(queries.rows.map((row) => [row.origin, row.source])).toEqual([
      ['user', 'editor'],
      ['user', 'editor'],
      ['user', 'editor']
    ]);
    // The protection holds on the reconnected client: a write is still refused, and the refusal
    // writes no row of its own beyond its query.
    const write = await app.caller.tab.addQuery({
      connectionId,
      dbName: 'openlog',
      code: "db.collection('guarded').insertOne({ n: 1 })",
      title: 'Guarded',
      panelId: app.defaultPanelId
    } as never);
    await app.caller.tab.execute({ id: write.id, operationId: `mongo-open-${++runs}` });
    const result = ((await app.caller.tab.get({ id: write.id })) as { result?: { error?: string } })
      .result;
    expect(JSON.stringify(result)).toContain('Write protection blocked');
    expect((await connectionRows(app.caller)).length).toBe(3);
  });

  it("an MCP query's open child is the MCP's", async () => {
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const connectionId = seedConnection(app, {
      name: 'Proxied MCP',
      uri: `mongodb://127.0.0.1:${tcp.port()}/?directConnection=true`,
      timeout: 2000
    });
    const answer = await executeQuery(mcp, {
      connectionId,
      dbName: 'openlog',
      code: "'from the assistant'",
      mode: 'headless'
    });
    expect(answer.isError).toBe(false);
    const rows = await connectionRows(app.caller);
    expect(rows).toEqual([
      expect.objectContaining({ action: 'open', state: 'success', origin: 'mcp', source: 'mcp' })
    ]);
    expect(rows[0]?.parentOperationId).toBe(answer.json.operationId);
  });
});
