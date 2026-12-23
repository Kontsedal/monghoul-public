import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import {
  currentTransportGeneration,
  endTransportGeneration,
  startTransportGeneration
} from '@sidecar/mcp/transport/transportGeneration';
import {
  hasSessionPassword,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';
import { queryArgs } from '@tests/helpers/app/mcpV2';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * MCP transport generations (the M02 part): an MCP stop cancels the runs an assistant started
 * unattended under the generation it ends, and leaves user runs, the shared clients and the typed
 * session passwords.
 */

const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
/** An address that never answers, so a connection test stays in flight until it is cancelled. */
const BLACKHOLE = 'mongodb://192.0.2.1:27017/?serverSelectionTimeoutMS=30000';

let app: TestApp;
let mcp: Client;

beforeEach(async () => {
  await waitForMongo(TEST_PORTS.MONGODB_PLAIN);
  app = await createTestApp(`transport-generation-${Math.random().toString(36).slice(2, 8)}`);
  await app.caller.mcp.updateSettings({
    toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
  });
  startTransportGeneration();
  mcp = await app.connectMCP();
});
afterEach(() => app.cleanup());
// The counter is per process, and later files run MCP calls in it: leave an open generation,
// as a server start would, so none of their runs belongs to a generation this file ended.
afterAll(() => {
  startTransportGeneration();
});

const running = (kind: string) =>
  app.operationsModel.getAll().filter((op) => op.kind === kind && op.status === 'running');

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10);
  expect(check()).toBe(true);
}

describe('an MCP stop ends its transport generation', () => {
  it("cancels the assistant's unattended run and leaves the user's run", async () => {
    const assistant = mcp.callTool({
      name: 'profile_test',
      arguments: { uri: BLACKHOLE, name: 'assistant probe' }
    }) as Promise<{ content: { text?: string }[]; isError?: boolean }>;
    const user = app.caller.providerProfiles
      .test({
        operationId: 'user-test',
        profile: toMongoProfileInput({ name: 'user probe', uri: BLACKHOLE }),
        saved: null
      })
      .catch((error: Error) => error.message);
    await waitFor(() => running('testConnection').length === 2);

    expect(endTransportGeneration(app.operationsModel)).toBe(1);
    // The row says why.
    const stopped = app.operationsModel
      .getAll()
      .find((op) => op.kind === 'testConnection' && op.status === 'cancelled');
    expect(stopped?.progressDescription).toBe('Cancelled because AI access stopped');

    const result = await assistant;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('cancelled');
    const left = running('testConnection');
    expect(left.map((op) => op.id)).toEqual(['user-test']);

    app.operationsModel.stop('user-test');
    expect(await user).toContain('cancelled');
    const byUser = app.operationsModel.getAll().find((op) => op.id === 'user-test');
    expect(byUser?.progressDescription).toBe('Cancelled by user');
  });

  it("cancels the assistant's direct query, and leaves the shared connect a user has joined", async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Unreachable', uri: BLACKHOLE })
    });
    const call = mcp.callTool({
      name: 'query_execute',
      arguments: await queryArgs(mcp, {
        connectionId: id,
        dbName: 'shop',
        code: 'db.orders.find()'
      })
    });
    await waitFor(() => running('query').length === 1 && running('connect').length === 1);
    // The user presses Connect on the same profile: the pool joins the attempt in flight.
    let userSettled = false;
    const userConnect = app.caller.connectionTree
      .connect({ connectionId: id })
      .catch((error: Error) => error.message)
      .finally(() => {
        userSettled = true;
      });

    expect(endTransportGeneration(app.operationsModel)).toBe(1);

    await call;
    expect(running('query')).toEqual([]);
    // The connect serves every caller, so no generation owns it, and the user still waits on it.
    expect(running('connect')).toHaveLength(1);
    await Bun.sleep(50);
    expect(userSettled).toBe(false);
    await app.runtime.connectionPool.close(id);
    await userConnect;
  });

  it('a call in flight across a restart belongs to the generation it arrived in', async () => {
    const arrivedIn = currentTransportGeneration();
    // The restart lands inside the wrapper's first await: the scope guard reads the settings.
    const settings = app.mcpModels.mcpSettings;
    const read = settings.get.bind(settings);
    let restarted = false;
    const spy = spyOn(settings, 'get').mockImplementation(() => {
      if (!restarted) {
        restarted = true;
        startTransportGeneration();
      }
      return read();
    });
    const call = mcp.callTool({
      name: 'profile_test',
      arguments: { uri: BLACKHOLE, name: 'across a restart' }
    });
    await waitFor(() => running('testConnection').length === 1);
    spy.mockRestore();

    expect(restarted).toBe(true);
    expect(app.operationsModel.stopByTransportGeneration(arrivedIn)).toBe(1);
    await call;
  });

  it('a run of an earlier generation is not the new one: a stop ends only its own', async () => {
    const earlier = mcp.callTool({
      name: 'profile_test',
      arguments: { uri: BLACKHOLE, name: 'earlier' }
    });
    await waitFor(() => running('testConnection').length === 1);
    const ended = currentTransportGeneration();

    // A restart: a new generation starts while the earlier run is still in flight.
    startTransportGeneration();
    expect(endTransportGeneration(app.operationsModel)).toBe(0);
    expect(running('testConnection')).toHaveLength(1);

    expect(app.operationsModel.stopByTransportGeneration(ended)).toBe(1);
    await earlier;
  });

  it('a stop that cancels a run leaves the shared pooled client and the typed session password', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Shared', uri: URI })
    });
    await app.caller.connectionTree.connect({ connectionId: id });
    const pooled = await app.runtime.connectionPool.getOrCreate(
      (await app.runtime.connectionService.getById(id)) as never
    );
    setSessionPassword(id, 'typed');
    const assistant = mcp.callTool({
      name: 'profile_test',
      arguments: { uri: BLACKHOLE, name: 'beside a shared client' }
    });
    await waitFor(() => running('testConnection').length === 1);

    expect(endTransportGeneration(app.operationsModel)).toBe(1);
    await assistant;

    expect(
      await app.runtime.connectionPool.getOrCreate(
        (await app.runtime.connectionService.getById(id)) as never
      )
    ).toBe(pooled);
    expect(hasSessionPassword(id)).toBe(true);
  });
});
