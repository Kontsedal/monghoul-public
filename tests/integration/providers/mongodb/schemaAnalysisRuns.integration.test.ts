import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ConnectionData } from '@shared/connectionTypes';
import { currentTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import { subscribe } from '@sidecar/platform/eventBus';
import type { AdminClients } from '@sidecar/providers/mongodb/client/adminClients';
import { SchemaService } from '@sidecar/providers/mongodb/schema/schemaService';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_schema_runs_test';

/**
 * How a schema analysis settles and stops. The real service runs against the plain test server
 * where a case needs a whole analysis, and against a fake admin role where a case needs a run
 * that is still going.
 */
describe('schema analysis runs', () => {
  let app: TestApp;
  let mcp: Client;
  let connection: ConnectionData;
  let events: { type: string; payload?: { message?: string; level?: string } }[];
  let unsubscribe: () => void;

  beforeAll(async () => {
    const seed = new MongoClient(URI);
    await seed.connect();
    await seed.db(DB).dropDatabase();
    await seed
      .db(DB)
      .collection('people')
      .insertMany([
        { name: 'a', age: 1 },
        { name: 'b', age: 2 }
      ]);
    await seed.close();
  });

  afterAll(async () => {
    const seed = new MongoClient(URI);
    await seed.connect();
    await seed.db(DB).dropDatabase();
    await seed.close();
  });

  beforeEach(async () => {
    app = await createTestApp(`schema-runs-${Math.random().toString(36).slice(2, 8)}`);
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    const { profile } = await app.runtime.profileService.create({ name: 'Runs', uri: URI });
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    connection = read;
    events = [];
    unsubscribe = subscribe((event) => events.push(event as never));
  });

  afterEach(async () => {
    unsubscribe();
    await app.cleanup();
  });

  const toasts = (level: string) =>
    events.filter((e) => e.type === 'toast:show' && e.payload?.level === level);
  const row = (id: string) => app.operationsModel.getAll().find((op) => op.id === id);

  /** An admin role whose open waits for the caller's signal. */
  function waitingAdmin(): { admin: AdminClients; opened: () => number } {
    let opens = 0;
    const admin = {
      acquire: (_connection: ConnectionData, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          opens++;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    } as unknown as AdminClients;
    return { admin, opened: () => opens };
  }

  it('a finished analysis completes its row, toasts once and leaves after the linger', async () => {
    const schema = await app.caller.connectionTree.analyzeSchema({
      connectionId: connection.id,
      dbName: DB,
      collectionName: 'people',
      sampleSize: 10,
      operationId: 'op-done'
    });
    expect(schema.fields.length).toBeGreaterThan(0);
    expect(row('op-done')?.status).toBe('completed');
    expect(toasts('success')).toHaveLength(1);
    await Bun.sleep(5_200);
    expect(app.operationsModel.has('op-done')).toBe(false);
  }, 15_000);

  it('a failed analysis ends its row failed with no failure toast, as v1 showed none', async () => {
    const error = await rejection(
      app.caller.connectionTree.analyzeSchema({
        connectionId: connection.id,
        dbName: DB,
        collectionName: 'empty',
        sampleSize: 10,
        operationId: 'op-empty'
      })
    );
    expect((error as Error).message).toBe('No documents found in collection');
    expect(row('op-empty')?.status).toBe('failed');
    expect(toasts('error')).toEqual([]);
  });

  it('a cancelled analysis keeps the footer cancel toast', async () => {
    const { admin } = waitingAdmin();
    app.runtime.features.schema = new SchemaService(app.mcpModels.catalogModel, admin);
    const run = app.caller.connectionTree.analyzeSchema({
      connectionId: connection.id,
      dbName: DB,
      collectionName: 'people',
      operationId: 'op-cancel'
    });
    for (let i = 0; i < 100 && !app.operationsModel.has('op-cancel'); i++) await Bun.sleep(5);
    app.operationsModel.stop('op-cancel');
    await rejection(run);
    expect(toasts('info').map((e) => e.payload?.message)).toEqual([
      `Schema analysis: ${DB}.people cancelled`
    ]);
  });

  it('closing the tab that asked stops the analysis', async () => {
    const { admin } = waitingAdmin();
    app.runtime.features.schema = new SchemaService(app.mcpModels.catalogModel, admin);
    const run = app.caller.connectionTree.analyzeSchema({
      connectionId: connection.id,
      dbName: DB,
      collectionName: 'people',
      operationId: 'op-tab',
      tabId: 'tab-1'
    });
    for (let i = 0; i < 100 && !app.operationsModel.has('op-tab'); i++) await Bun.sleep(5);
    expect(app.operationsModel.stopByTabId('tab-1')).toBe(1);
    await rejection(run);
    expect(row('op-tab')?.status).toBe('cancelled');
  });

  it("an assistant's analysis shows no toast; its tool answers it", async () => {
    const answer = (await mcp.callTool({
      name: 'mongodb_schema_analyze',
      arguments: { connectionId: connection.id, dbName: DB, collectionName: 'people' }
    })) as { isError?: boolean };
    expect(answer.isError).toBeFalsy();
    expect(events.filter((e) => e.type === 'toast:show')).toEqual([]);
    expect(app.operationsModel.getAll().filter((op) => op.kind === 'schemaAnalysis')).toHaveLength(
      1
    );
  });

  it("an MCP stop ends an assistant's analysis", async () => {
    const { admin } = waitingAdmin();
    app.runtime.features.schema = new SchemaService(app.mcpModels.catalogModel, admin);
    const tool = mcp.callTool({
      name: 'mongodb_schema_analyze',
      arguments: { connectionId: connection.id, dbName: DB, collectionName: 'people' }
    });
    const running = () =>
      app.operationsModel.getAll().filter((op) => op.kind === 'schemaAnalysis').length;
    for (let i = 0; i < 100 && running() === 0; i++) await Bun.sleep(5);
    expect(app.operationsModel.stopByTransportGeneration(currentTransportGeneration())).toBe(1);
    expect(((await tool) as { isError?: boolean }).isError).toBe(true);
  });

  const background = { sampleSize: 10, origin: 'editor' as const, background: true };

  it("a delete forgets the profile's running run and queue, so the next run starts", async () => {
    let opens = 0;
    // An open that never ends, whatever the signal: the run stays in the maps.
    const hung = {
      acquire: () => {
        opens++;
        return new Promise(() => {});
      }
    } as unknown as AdminClients;
    const service = new SchemaService(app.mcpModels.catalogModel, hung);
    void service.analyzeSchema(connection, DB, 'people', background);
    await Bun.sleep(5);
    expect(opens).toBe(1);

    service.stopProfile(connection.id, 'delete');
    void service.analyzeSchema(connection, DB, 'people', background);
    await Bun.sleep(5);
    expect(opens).toBe(2);
  });

  it('a run queued before a stop opens nothing', async () => {
    const { admin, opened } = waitingAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, admin);
    const first = service.analyzeSchema(connection, DB, 'people', background);
    const queued = service.analyzeSchema(connection, DB, 'other', background);
    await Bun.sleep(5);
    service.stopProfile(connection.id, 'disconnect');
    await rejection(first);
    expect(((await rejection(queued)) as Error).message).toBe('Schema analysis cancelled');
    expect(opened()).toBe(1);
  });

  it('a stop that lands before the cursor opens closes it at once', async () => {
    const controller = new AbortController();
    let closed = false;
    let wake: () => void = () => {};
    const cursor = {
      close: () => {
        closed = true;
        wake();
      },
      async *[Symbol.asyncIterator]() {
        while (!closed) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
    };
    const admin = {
      // The stop lands while the client opens, and the open still returns a client.
      acquire: async () => {
        controller.abort(new Error('Operation cancelled'));
        return {
          client: { db: () => ({ collection: () => ({ aggregate: () => cursor }) }) },
          release: async () => {}
        };
      }
    } as unknown as AdminClients;
    const service = new SchemaService(app.mcpModels.catalogModel, admin);
    const run = service.analyzeSchema(
      connection,
      DB,
      'people',
      { sampleSize: 10, origin: 'modal' },
      {
        operationId: 'op',
        signal: controller.signal,
        owner: { kind: 'user' },
        registerResourceCleanup: () => {}
      }
    );
    const settled = await Promise.race([
      rejection(run).then((error) => (error as Error).message),
      Bun.sleep(1_000).then(() => 'still sampling')
    ]);
    expect(settled).toBe('Schema analysis cancelled');
    expect(closed).toBe(true);
  });
});
