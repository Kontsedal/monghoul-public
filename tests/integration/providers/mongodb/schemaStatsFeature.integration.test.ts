import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ConnectionData } from '@shared/connectionTypes';
import { currentTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import type { AdminClients } from '@sidecar/providers/mongodb/client/adminClients';
import type { MongoFeatures, MongoStatsFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { SchemaService, SchemaSkippedError } from '@sidecar/providers/mongodb/schema/schemaService';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

const URI = 'mongodb://localhost:27025';

/**
 * The schema and stats entries on both transports. A fake feature that waits for its signal stands
 * in where a case needs a run that is still going; the real schema service is driven with a fake
 * admin role where a case needs its own stop.
 */
describe('schema and stats features', () => {
  let app: TestApp;
  let mcp: Client;
  let connectionId: string;
  let features: MongoFeatures;

  beforeEach(async () => {
    app = await createTestApp(`schema-stats-${Math.random().toString(36).slice(2, 8)}`);
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = (await app.runtime.profileService.create({ name: 'Stats', uri: URI })).profile
      .id;
    features = app.runtime.features;
  });

  afterEach(() => app.cleanup());

  /** A stats feature whose size read waits until its signal aborts. */
  function waitingStats(): { started: Promise<void>; feature: MongoStatsFeature } {
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const wait = (signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => {
        markStarted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    return {
      started,
      feature: {
        calculateDbSize: (_c, _d, signal) => wait(signal),
        calculateCollectionStats: (_c, _d, _n, signal) => wait(signal),
        replicaSetStatus: (_c, signal) => wait(signal)
      }
    };
  }

  const rows = (kind: string) => app.operationsModel.getAll().filter((op) => op.kind === kind);

  it('an MCP stats call registers one operation that an MCP stop ends, and a user run stays', async () => {
    const real = features.stats;
    const { started, feature } = waitingStats();
    features.stats = feature;
    try {
      const tool = mcp.callTool({
        name: 'mongodb_database_stats',
        arguments: { connectionId, dbName: 'db' }
      });
      await started;
      const userRun = app.caller.connectionTree.calculateDbSize({ connectionId, dbName: 'db' });
      for (let i = 0; i < 100 && rows('stats').length < 2; i++) await Bun.sleep(5);
      expect(rows('stats').map((op) => op.connectionId)).toEqual([connectionId, connectionId]);

      expect(app.operationsModel.stopByTransportGeneration(currentTransportGeneration())).toBe(1);
      const answer = (await tool) as { isError?: boolean; content: { text: string }[] };
      expect(answer.isError).toBe(true);
      expect(answer.content[0]?.text).toContain('Operation cancelled');
      expect(rows('stats').filter((op) => op.status === 'running')).toHaveLength(1);

      await app.runtime.profileService.disconnect(connectionId);
      await rejection(userRun);
    } finally {
      features.stats = real;
    }
  });

  it('a disconnect stops a running stats read', async () => {
    const real = features.stats;
    const { started, feature } = waitingStats();
    features.stats = feature;
    try {
      const run = app.caller.connectionTree.calculateCollectionStats({
        connectionId,
        dbName: 'db',
        collectionName: 'c'
      });
      await started;
      await app.runtime.profileService.disconnect(connectionId);
      expect(((await rejection(run)) as Error).message).toBe('Operation cancelled');
      expect(rows('stats')[0]?.status).toBe('cancelled');
    } finally {
      features.stats = real;
    }
  });

  it('a delete stops a running MCP replica read', async () => {
    const real = features.stats;
    const { started, feature } = waitingStats();
    features.stats = feature;
    try {
      const tool = mcp.callTool({ name: 'mongodb_replica_status', arguments: { connectionId } });
      await started;
      await app.runtime.profileService.delete(connectionId, 'keep');
      const answer = (await tool) as { isError?: boolean };
      expect(answer.isError).toBe(true);
      expect(rows('stats')[0]?.status).toBe('cancelled');
    } finally {
      features.stats = real;
    }
  });

  it('the real stats and replica reads answer through the admin role', async () => {
    const size = await app.caller.connectionTree.calculateDbSize({ connectionId, dbName: 'admin' });
    expect(size.dataSize).toBeGreaterThanOrEqual(0);
    const answer = (await mcp.callTool({
      name: 'mongodb_database_stats',
      arguments: { connectionId, dbName: 'admin' }
    })) as { isError?: boolean };
    expect(answer.isError).toBeFalsy();
    // A standalone server is no replica set: null, as in v1.
    expect(await app.caller.connectionTree.getReplicaSetStatus({ connectionId })).toBeNull();
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it("the runtime stops the schema service's background runs at a generation end", async () => {
    const stops: string[] = [];
    const service = app.runtime.schemaService;
    const real = service.stopProfile.bind(service);
    service.stopProfile = (id, reason) => {
      stops.push(`${id}:${reason}`);
      real(id, reason);
    };
    await app.runtime.profileService.disconnect(connectionId);
    await app.runtime.profileService.delete(connectionId, 'keep');
    expect(stops).toEqual([`${connectionId}:disconnect`, `${connectionId}:delete`]);
  });

  it('a missing profile answers not found on both transports, before any client work', async () => {
    const error = await rejection(
      app.caller.connectionTree.calculateDbSize({ connectionId: 'missing', dbName: 'db' })
    );
    expect((error as { code?: string }).code).toBe('NOT_FOUND');
    const answer = (await mcp.callTool({
      name: 'mongodb_schema_analyze',
      arguments: { connectionId: 'missing', dbName: 'db', collectionName: 'c' }
    })) as { isError?: boolean; content: { text: string }[] };
    expect(JSON.parse(answer.content[0]?.text ?? '{}').code).toBe('PROFILE_NOT_FOUND');
    expect(rows('stats')).toHaveLength(0);
    expect(rows('schemaAnalysis')).toHaveLength(0);
  });
});

describe('the schema service stops its runs', () => {
  let app: TestApp;
  let connection: ConnectionData;

  beforeEach(async () => {
    app = await createTestApp(`schema-stop-${Math.random().toString(36).slice(2, 8)}`);
    const { profile } = await app.runtime.profileService.create({ name: 'Schema', uri: URI });
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    connection = read;
  });

  afterEach(() => app.cleanup());

  /** An admin role whose open waits for the caller's signal; nothing is pooled for the profile. */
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

  /** An admin role whose client samples from a cursor that never ends until it is closed. */
  function endlessCursorAdmin(): { admin: AdminClients; closed: () => boolean } {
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
    const client = { db: () => ({ collection: () => ({ aggregate: () => cursor }) }) };
    const admin = {
      acquire: async () => ({ client, release: async () => {} })
    } as unknown as AdminClients;
    return { admin, closed: () => closed };
  }

  const background = { sampleSize: 10, origin: 'editor' as const, background: true };

  it('a generation end stops a background run, and no backoff follows', async () => {
    const { admin, opened } = waitingAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, admin);
    const run = service.analyzeSchema(connection, 'db', 'coll', background);
    await Bun.sleep(5);
    service.stopProfile(connection.id, 'disconnect');
    expect(((await rejection(run)) as Error).message).toBe('Schema analysis cancelled');
    // Not skipped: a stop is not a failure, so the next background run tries again.
    const again = service.analyzeSchema(connection, 'db', 'coll', background);
    await Bun.sleep(5);
    expect(opened()).toBe(2);
    service.stopProfile(connection.id, 'disconnect');
    await rejection(again);
  });

  it("a delete forgets the profile's backoff, and keeps other profiles'", async () => {
    const failing = {
      acquire: async () => {
        throw new Error('the server is down');
      }
    } as unknown as AdminClients;
    const service = new SchemaService(app.mcpModels.catalogModel, failing);
    const other = { ...connection, id: 'other-profile' };
    await rejection(service.analyzeSchema(connection, 'db', 'coll', background));
    await rejection(service.analyzeSchema(other, 'db', 'coll', background));
    expect(
      await rejection(service.analyzeSchema(connection, 'db', 'coll', background))
    ).toBeInstanceOf(SchemaSkippedError);

    service.stopProfile(connection.id, 'delete');

    const after = await rejection(service.analyzeSchema(connection, 'db', 'coll', background));
    expect((after as Error).message).toBe('the server is down');
    expect(await rejection(service.analyzeSchema(other, 'db', 'coll', background))).toBeInstanceOf(
      SchemaSkippedError
    );
  });

  it("an analysis with a context stops on the context's signal and closes the cursor", async () => {
    const { admin, closed } = endlessCursorAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, admin);
    const controller = new AbortController();
    const run = service.analyzeSchema(
      connection,
      'db',
      'coll',
      { sampleSize: 10, origin: 'modal' },
      {
        operationId: 'op',
        signal: controller.signal,
        owner: { kind: 'user' },
        registerResourceCleanup: () => {}
      }
    );
    await Bun.sleep(5);
    controller.abort(new Error('Operation cancelled'));
    expect(((await rejection(run)) as Error).message).toBe('Schema analysis cancelled');
    expect(closed()).toBe(true);
  });

  /** A pool that holds the profile and answers `getOrCreate` with `answer`. */
  function poolWith(answer: () => Promise<unknown>): {
    pool: { has: () => boolean; getOrCreate: () => Promise<never> };
    asked: () => number;
  } {
    let asked = 0;
    const pool = {
      has: () => true,
      getOrCreate: () => {
        asked++;
        return answer() as Promise<never>;
      }
    };
    return { pool, asked: () => asked };
  }

  const stopAfter = (controller: AbortController) => ({
    operationId: 'op',
    signal: controller.signal,
    owner: { kind: 'user' as const },
    registerResourceCleanup: () => {}
  });

  it("a run reuses the pool's open connection and leases no admin client", async () => {
    const endless = endlessCursorAdmin();
    const pooledClient = await endless.admin.acquire(connection, new AbortController().signal);
    const { pool, asked } = poolWith(async () => pooledClient.client);
    const { admin, opened } = waitingAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, admin, undefined, { pool });
    const controller = new AbortController();
    const run = service.analyzeSchema(
      connection,
      'db',
      'coll',
      { sampleSize: 10, origin: 'modal' },
      stopAfter(controller)
    );
    await Bun.sleep(5);
    controller.abort(new Error('Operation cancelled'));
    await rejection(run);
    expect([asked(), opened(), endless.closed()]).toEqual([1, 0, true]);
  });

  it('a pooled connection that fails falls back to the admin role; a stale one stops the run', async () => {
    const failing = poolWith(async () => {
      throw new Error('the pooled client broke');
    });
    const fallback = waitingAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, fallback.admin, undefined, {
      pool: failing.pool
    });
    const controller = new AbortController();
    const run = service.analyzeSchema(
      connection,
      'db',
      'coll',
      { sampleSize: 10, origin: 'modal' },
      stopAfter(controller)
    );
    await Bun.sleep(5);
    expect([failing.asked(), fallback.opened()]).toEqual([1, 1]);
    controller.abort(new Error('Operation cancelled'));
    await rejection(run);

    const stale = poolWith(async () => {
      throw new StaleProfileRevisionError(connection.id);
    });
    const unused = waitingAdmin();
    const staleService = new SchemaService(app.mcpModels.catalogModel, unused.admin, undefined, {
      pool: stale.pool
    });
    const refused = await rejection(
      staleService.analyzeSchema(
        connection,
        'db',
        'coll',
        { sampleSize: 10, origin: 'modal' },
        stopAfter(new AbortController())
      )
    );
    expect([refused instanceof StaleProfileRevisionError, unused.opened()]).toEqual([true, 0]);
  });

  it('a stop during the pooled open ends the run at once', async () => {
    // The pooled open takes the run's signal: an open that never answers must not hold the stop.
    let opened: AbortSignal | undefined;
    const pool = {
      has: () => true,
      getOrCreate: (_connection: unknown, signal?: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          opened = signal;
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    };
    const { admin, opened: adminOpens } = waitingAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, admin, undefined, { pool });
    const controller = new AbortController();
    const run = service.analyzeSchema(
      connection,
      'db',
      'coll',
      { sampleSize: 10, origin: 'modal' },
      stopAfter(controller)
    );
    await Bun.sleep(5);
    controller.abort(new Error('Operation cancelled'));
    const outcome = await Promise.race([
      rejection(run).then((error) => (error as Error).message),
      Bun.sleep(1000).then(() => 'still waiting')
    ]);
    // The stop's own reason: the open ended before any sampling began.
    expect([outcome, opened?.aborted, adminOpens()]).toEqual(['Operation cancelled', true, 0]);
  });

  it('a delete during an analysis the user asked for stops it', async () => {
    const { admin } = waitingAdmin();
    const service = new SchemaService(app.mcpModels.catalogModel, admin);
    (app.runtime.features as MongoFeatures).schema = service;
    const run = app.caller.connectionTree.analyzeSchema({
      connectionId: connection.id,
      dbName: 'db',
      collectionName: 'coll',
      operationId: 'op-schema'
    });
    for (let i = 0; i < 100 && !app.operationsModel.has('op-schema'); i++) await Bun.sleep(5);
    await app.runtime.profileService.delete(connection.id, 'keep');
    expect(((await rejection(run)) as Error).message).toBe('Schema analysis cancelled');
    expect(app.operationsModel.getAll().find((op) => op.id === 'op-schema')?.status).toBe(
      'cancelled'
    );
  });
});
