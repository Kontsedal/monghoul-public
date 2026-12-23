import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { DatabaseMap } from '@shared/databaseMap/databaseMap';
import { AdminClients } from '@sidecar/providers/mongodb/client/adminClients';
import type { MongoDatabaseMapFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { STALE_PROFILE_TEXT } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient, ObjectId } from 'mongodb';

const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'dbmap_feature';

/** Twelve collections of 200 documents, each with a reference, so a scan takes a while. */
async function seed(): Promise<void> {
  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(DB);
  await db.dropDatabase();
  const owners = Array.from({ length: 200 }, () => new ObjectId());
  await db.collection('owners').insertMany(owners.map((_id) => ({ _id })));
  for (let n = 0; n < 12; n++) {
    await db.collection(`items${n}`).insertMany(owners.map((ownerId) => ({ ownerId, n })));
  }
  await client.close();
}

async function ended(app: TestApp, connectionId: string): Promise<DatabaseMap> {
  const started = Date.now();
  for (;;) {
    const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
    if (map.scan && map.scan.status !== 'running') return map;
    if (Date.now() - started > 30_000) throw new Error('scan did not end');
    await Bun.sleep(25);
  }
}

/**
 * The Database Map as the `databaseMap` feature.
 */
describe.skipIf(!UP)('the databaseMap feature', () => {
  let app: TestApp;
  let connectionId: string;

  beforeAll(seed);
  afterAll(async () => {
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client.close();
  });

  beforeEach(async () => {
    app = await createTestApp(`dbmap-feature-${Math.random().toString(36).slice(2, 8)}`);
    connectionId = (await app.runtime.profileService.create({ name: 'Map', uri: URI })).profile.id;
  });

  afterEach(() => app.cleanup());

  const feature = () => app.runtime.features.databaseMap as MongoDatabaseMapFeature;

  /** The feature with its `openClient` replaced; `followReference` stays the real one. */
  function withOpen(openClient: MongoDatabaseMapFeature['openClient']): () => void {
    const real = feature();
    app.runtime.features.databaseMap = {
      openClient,
      followReference: real.followReference.bind(real)
    };
    return () => {
      app.runtime.features.databaseMap = real;
    };
  }

  /** An `openClient` that waits until its signal aborts. */
  function waitingOpen(): { started: Promise<void>; restore: () => void } {
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const restore = withOpen(
      (_connection, signal) =>
        new Promise<never>((_resolve, reject) => {
          markStarted();
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    );
    return { started, restore };
  }

  async function profile() {
    const read = await app.runtime.connectionService.getById(connectionId);
    if (!read) throw new Error('no profile');
    return read;
  }

  it('an edit of the client during a scan stops it, and Resume carries on', async () => {
    await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 100 });
    const profile = await app.runtime.connectionService.getById(connectionId);
    if (!profile) throw new Error('no profile');
    await app.runtime.profileService.edit({ ...profile, timeout: 9000 });
    const stopped = await ended(app, connectionId);
    expect(stopped.scan?.status).toBe('stopped');
    await app.caller.databaseMap.startScan({ connectionId, dbName: DB, resume: true });
    const resumed = await ended(app, connectionId);
    expect([resumed.scan?.status, resumed.scan?.id]).toEqual(['finished', stopped.scan?.id]);
  });

  it('a scan leases one admin client, and none is left when it ends', async () => {
    const real = feature();
    let opened = 0;
    const restore = withOpen((connection, signal) => {
      opened++;
      return real.openClient(connection, signal);
    });
    try {
      await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 20 });
      expect((await ended(app, connectionId)).scan?.status).toBe('finished');
      expect([opened, app.runtime.adminClients.size]).toEqual([1, 0]);
    } finally {
      restore();
    }
  });

  it('a Stop or an edit while the client opens ends the scan stopped', async () => {
    for (const end of ['stop', 'edit'] as const) {
      const fake = waitingOpen();
      try {
        await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 20 });
        await fake.started;
        if (end === 'stop') await app.caller.databaseMap.stopScan({ connectionId, dbName: DB });
        else await app.runtime.profileService.edit({ ...(await profile()), timeout: 9000 + 1 });
        expect([end, (await ended(app, connectionId)).scan?.status]).toEqual([end, 'stopped']);
      } finally {
        fake.restore();
      }
    }
  });

  it('a scan the route read before an edit fails with the stale text', async () => {
    // The edit's floor, as if it landed after the route read the profile.
    app.runtime.connectionPool.raiseFloor(
      connectionId,
      ((await profile()).configRevision ?? 0) + 1
    );
    await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 20 });
    const map = await ended(app, connectionId);
    expect([map.scan?.status, map.scan?.error]).toEqual([
      'failed',
      { message: STALE_PROFILE_TEXT, command: 'connect' }
    ]);
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('an added relationship is checked on an admin client; a stale one records no evidence', async () => {
    const source = { collection: 'items0', path: 'ownerId' };
    const target = { collection: 'owners', path: '_id' };
    const added = await app.caller.databaseMap.addRelationship({
      connectionId,
      dbName: DB,
      source,
      target
    });
    expect(added.evidence?.values?.matched).toBeGreaterThan(0);
    app.runtime.connectionPool.raiseFloor(
      connectionId,
      ((await profile()).configRevision ?? 0) + 1
    );
    const stale = await app.caller.databaseMap.addRelationship({
      connectionId,
      dbName: DB,
      source: { collection: 'items1', path: 'ownerId' },
      target
    });
    expect(stale.evidence?.values).toBeUndefined();
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('the admin lease honors its signal: a stopped caller opens no client', async () => {
    const error = await rejection(feature().openClient(await profile(), AbortSignal.abort()));
    expect([(error as Error).name, app.runtime.adminClients.size]).toEqual(['AbortError', 0]);
  });

  it('a stopped check records no evidence', async () => {
    const added = await app.mcpModels.databaseMapModel.addRelationship({
      connection: await profile(),
      dbName: DB,
      source: { collection: 'items2', path: 'ownerId' },
      target: { collection: 'owners', path: '_id' },
      origin: 'user',
      clients: feature(),
      signal: AbortSignal.abort()
    });
    expect(added?.evidence?.values).toBeUndefined();
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('a stop that lands with the last answer records no evidence', async () => {
    const abort = new AbortController();
    const factory = app.runtime.clientFactory;
    // A client that stops its caller the moment the server answers the lookup's `distinct`.
    const admin = new AdminClients(
      {
        createClient: async (connection, _options, signal) => {
          const client = await factory.createClient(connection, { monitorCommands: true }, signal);
          client.on('commandSucceeded', (event) => {
            if (event.commandName === 'distinct') abort.abort();
          });
          return client;
        },
        closeClient: (client) => factory.closeClient(client),
        resolveUri: (...args) => factory.resolveUri(...args)
      },
      () => {}
    );
    const added = await app.mcpModels.databaseMapModel.addRelationship({
      connection: await profile(),
      dbName: DB,
      source: { collection: 'items3', path: 'ownerId' },
      target: { collection: 'owners', path: '_id' },
      origin: 'user',
      clients: { openClient: (connection, signal) => admin.acquire(connection, signal) },
      signal: abort.signal
    });
    expect([abort.signal.aborted, added?.evidence?.values, admin.size]).toEqual([
      true,
      undefined,
      0
    ]);
  });

  it('a check that fails after its client opened releases the client', async () => {
    let released = 0;
    const added = await app.mcpModels.databaseMapModel.addRelationship({
      connection: await profile(),
      dbName: DB,
      source: { collection: 'items4', path: 'ownerId' },
      target: { collection: 'owners', path: '_id' },
      origin: 'user',
      clients: {
        openClient: async () => ({
          client: {
            db: () => {
              throw new Error('the server went away');
            }
          } as never,
          release: async () => {
            released++;
          }
        })
      }
    });
    expect([added?.evidence?.values, released]).toEqual([undefined, 1]);
  });

  it("an assistant's added relationship is checked under the tool call's signal", async () => {
    const model = app.mcpModels.databaseMapModel;
    const signals: unknown[] = [];
    const add = model.addRelationship.bind(model);
    model.addRelationship = (async (...args: Parameters<typeof add>) => {
      signals.push(args[0].signal);
      return add(...args);
    }) as typeof model.addRelationship;
    const mcp = await app.connectMCP();
    await mcp.callTool({
      name: 'mongodb_map_set_verdict',
      arguments: {
        connectionId,
        dbName: DB,
        action: 'add',
        fromCollection: 'items5',
        fromField: 'ownerId',
        toCollection: 'owners'
      }
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('a build whose map lacks the feature refuses every Map entry', async () => {
    const real = feature();
    app.runtime.features.databaseMap = undefined;
    try {
      const at = { connectionId, dbName: DB };
      const end = { collection: 'a', path: 'b' };
      const codes = [];
      for (const call of [
        () => app.caller.databaseMap.get(at),
        () => app.caller.databaseMap.startScan(at),
        () => app.caller.databaseMap.followReference({ ...at, ...end, value: 1 }),
        () => app.caller.databaseMap.deleteMap({ ...at, keepDecisions: false })
      ]) {
        codes.push(((await rejection(call())) as { code?: string }).code);
      }
      expect(codes).toEqual(Array.from({ length: 4 }, () => 'PRECONDITION_FAILED'));
      const mcp = await app.connectMCP();
      const refused: string[] = [];
      for (const [name, extra] of [
        ['mongodb_map_get', {}],
        ['mongodb_map_scan', {}],
        ['mongodb_map_open', {}],
        ['mongodb_map_join_path', { fromCollection: 'a', toCollection: 'b' }],
        ['mongodb_map_findings', {}],
        ['mongodb_map_set_verdict', { action: 'confirm', relationshipId: 'r' }]
      ] as const) {
        const answer = (await mcp.callTool({ name, arguments: { ...at, ...extra } })) as {
          isError?: boolean;
          content: { text: string }[];
        };
        if (answer.isError && answer.content[0]?.text.includes('CAPABILITY_UNAVAILABLE')) {
          refused.push(name);
        }
      }
      expect(refused).toHaveLength(6);
    } finally {
      app.runtime.features.databaseMap = real;
    }
  });

  it('a reference is followed on the pool, and a stopped request reads nothing', async () => {
    const mongo = new MongoClient(URI);
    const owner = (await mongo.db(DB).collection('owners').findOne({})) as { _id: ObjectId };
    await mongo.close();
    const followed = await app.caller.databaseMap.followReference({
      connectionId,
      dbName: DB,
      collection: 'owners',
      path: '_id',
      value: { $oid: owner._id.toHexString() }
    });
    expect(followed.document?.['_id']).toEqual({ $oid: owner._id.toHexString() });
    expect(app.runtime.connectionPool.has(connectionId)).toBe(true);
    const error = await rejection(
      feature().followReference(
        await profile(),
        { dbName: DB, collection: 'owners', path: '_id', value: owner._id },
        AbortSignal.abort()
      )
    );
    expect((error as Error).name).toBe('AbortError');
  });

  it('the map shows the sizes the catalog cached for a collection the scan has not read', async () => {
    await app.runtime.catalogService.refreshCollections(await profile(), DB);
    await app.mcpModels.catalogModel.setCollectionSizeStats({
      connectionId,
      dbName: DB,
      collectionName: 'items0',
      sizeStats: {
        documentCount: 200,
        dataSize: 12_345,
        storageSize: 20_480,
        avgDocumentSize: 61,
        indexCount: 1,
        totalIndexSize: 4096,
        calculatedAt: new Date().toISOString()
      }
    });
    const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
    expect(map.collections.find((c) => c.name === 'items0')).toMatchObject({
      documents: 200,
      dataSize: 12_345,
      avgSize: 61,
      indexCount: 1,
      indexSize: 4096,
      status: 'pending'
    });
  });

  it('a profile of a provider this build does not register is refused by each Map entry', async () => {
    const other = seedConnection(app, { name: 'kv', uri: URI, providerId: 'test-kv' });
    const at = { connectionId: other, dbName: DB };
    const end = { collection: 'a', path: 'b' };
    const codes = [];
    for (const call of [
      () => app.caller.databaseMap.get(at),
      () => app.caller.databaseMap.startScan(at),
      () => app.caller.databaseMap.stopScan(at),
      () => app.caller.databaseMap.deleteMap({ ...at, keepDecisions: false }),
      () => app.caller.databaseMap.followReference({ ...at, ...end, value: 1 }),
      () => app.caller.databaseMap.addRelationship({ ...at, source: end, target: end }),
      () => app.caller.databaseMap.setVerdict({ ...at, relationshipId: 'r', verdict: null }),
      () => app.caller.databaseMap.removeRelationship({ ...at, relationshipId: 'r' }),
      () => app.caller.databaseMap.setFindingHidden({ ...at, findingId: 'f', hidden: true })
    ]) {
      codes.push(((await rejection(call())) as { code?: string }).code);
    }
    expect(codes).toEqual(Array.from({ length: 9 }, () => 'PRECONDITION_FAILED'));
    // A read of local storage a query tab makes on open answers as in v1.
    expect(await app.caller.databaseMap.getHints(at)).toEqual({ relationships: [] });
    const mcp = await app.connectMCP();
    const answer = (await mcp.callTool({ name: 'mongodb_map_scan', arguments: at })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect([answer.isError, answer.content[0]?.text.includes('PROVIDER_UNAVAILABLE')]).toEqual([
      true,
      true
    ]);
    expect(app.runtime.adminClients.size).toBe(0);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a collection the scan read keeps the count the scan read, not the cached one', async () => {
    await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 20 });
    expect((await ended(app, connectionId)).scan?.status).toBe('finished');
    await app.mcpModels.catalogModel.setCollectionSizeStats({
      connectionId,
      dbName: DB,
      collectionName: 'items0',
      sizeStats: {
        documentCount: 999,
        dataSize: 1,
        storageSize: 1,
        avgDocumentSize: 1,
        indexCount: 9,
        totalIndexSize: 1,
        calculatedAt: new Date().toISOString()
      }
    });
    const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
    expect(map.collections.find((c) => c.name === 'items0')?.documents).toBe(200);
  });
});
