import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { subscribe } from '@sidecar/platform/eventBus';
import { ADMIN_WRITE_STOPPED_TEXT } from '@sidecar/providers/mongodb/catalog/adminWrite';
import type { MongoCollectionAdminFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { STALE_PROFILE_TEXT } from '@sidecar/providers/providerUnavailable';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';

/**
 * The collection, index and validation writes as the `collectionAdmin` feature. A fake feature
 * whose client waits for its signal stands in where a case needs a write that is still going.
 */
describe('collection admin feature', () => {
  let app: TestApp;
  let connectionId: string;
  let db: string;

  beforeEach(async () => {
    app = await createTestApp(`coll-admin-${Math.random().toString(36).slice(2, 8)}`);
    connectionId = (await app.runtime.profileService.create({ name: 'Admin', uri: URI })).profile
      .id;
    db = `monghoul_admin_${Math.random().toString(36).slice(2, 8)}`;
  });

  afterEach(async () => {
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(db).dropDatabase();
    await client.close();
    await app.cleanup();
  });

  const adminRows = () => app.operationsModel.getAll().filter((op) => op.kind === 'admin');
  const logs = () => activityRows(app.operationLogsModel, { connectionId });

  /** A collectionAdmin feature whose client waits until its signal aborts. */
  function waitingAdmin(): { started: Promise<void>; feature: MongoCollectionAdminFeature } {
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    return {
      started,
      feature: {
        withClient: (_connection, signal) =>
          new Promise<never>((_resolve, reject) => {
            markStarted();
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          })
      }
    };
  }

  it('an admin write registers one admin row with no Cancel and writes one log row', async () => {
    await app.caller.connectionTree.createCollection({
      connectionId,
      dbName: db,
      collectionName: 'orders'
    });
    const rows = adminRows();
    expect(rows.map((op) => [op.title, op.connectionId, op.cancellable, op.status])).toEqual([
      [`Create collection ${db}.orders`, connectionId, false, 'completed']
    ]);
    const written = await logs();
    expect(
      written.map((log) => [log.category, log.action, log.state, targetOf(log).collection])
    ).toEqual([['administration', 'create', 'success', 'orders']]);
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it("each admin write's row names its action and the surface it came from", async () => {
    const seen = new Set<string>();
    /** The activity of the one row the last write added. */
    const added = async () => {
      const fresh = (await logs()).filter((log) => !seen.has(log.logId));
      expect(fresh).toHaveLength(1);
      seen.add(fresh[0]!.logId);
      const { category, action, source, command } = activityOf(app.db, fresh[0]!.logId);
      return { category, action, source, command };
    };
    const coll = { connectionId, dbName: db, collectionName: 'orders' };
    await app.caller.connectionTree.createCollection(coll);
    await added();
    await app.caller.connectionTree.createIndex({ ...coll, keys: { sku: 1 } });
    await added();
    // An index view and a validation view are tabs; a collection drop starts in the sidebar.
    await app.caller.connectionTree.rebuildIndex({ ...coll, indexName: 'sku_1' });
    expect(await added()).toEqual({
      category: 'administration',
      action: 'index',
      source: 'tab',
      command: 'rebuildIndex("sku_1")'
    });
    await app.caller.connectionTree.removeCollectionValidation(coll);
    expect(await added()).toEqual({
      category: 'administration',
      action: 'other',
      source: 'tab',
      command: 'removeValidation()'
    });
    await app.caller.connectionTree.deleteCollection(coll);
    expect(await added()).toEqual({
      category: 'administration',
      action: 'drop',
      source: 'sidebar',
      command: undefined
    });
  });

  it('a failed admin write ends its row failed and writes an error log row', async () => {
    const error = await rejection(
      app.caller.connectionTree.dropIndex({
        connectionId,
        dbName: db,
        collectionName: 'missing',
        indexName: 'nope_1'
      })
    );
    expect(error).toBeTruthy();
    expect(adminRows()[0]?.status).toBe('failed');
    expect((await logs()).map((log) => log.state)).toEqual(['error']);
  });

  it('a disconnect during an admin write ends its row and its log row cancelled', async () => {
    const real = app.runtime.features.collectionAdmin;
    const { started, feature } = waitingAdmin();
    app.runtime.features.collectionAdmin = feature;
    try {
      const write = app.caller.connectionTree.deleteCollection({
        connectionId,
        dbName: db,
        collectionName: 'orders'
      });
      await started;
      await app.runtime.profileService.disconnect(connectionId);
      expect(((await rejection(write)) as Error).message).toBe(ADMIN_WRITE_STOPPED_TEXT);
      expect(adminRows()[0]?.status).toBe('cancelled');
      expect((await logs()).map((log) => log.state)).toEqual(['cancelled']);
    } finally {
      app.runtime.features.collectionAdmin = real;
    }
  });

  it('a delete or an edit of the client during an admin write ends it', async () => {
    const real = app.runtime.features.collectionAdmin;
    try {
      for (const end of ['edit', 'delete'] as const) {
        const { started, feature } = waitingAdmin();
        app.runtime.features.collectionAdmin = feature;
        const write = app.caller.connectionTree.dropDatabase({ connectionId, dbName: db });
        await started;
        if (end === 'edit') {
          const profile = await app.runtime.connectionService.getById(connectionId);
          if (!profile) throw new Error('no profile');
          await app.runtime.profileService.edit({ ...profile, timeout: 9000 });
        } else {
          await app.runtime.profileService.delete(connectionId, 'keep');
        }
        expect(((await rejection(write)) as Error).message).toBe(ADMIN_WRITE_STOPPED_TEXT);
      }
      expect(adminRows().map((op) => op.status)).toEqual(['cancelled', 'cancelled']);
    } finally {
      app.runtime.features.collectionAdmin = real;
    }
  });

  it('a Cancel request is refused for an admin row, on tRPC and MCP', async () => {
    const real = app.runtime.features.collectionAdmin;
    const { started, feature } = waitingAdmin();
    app.runtime.features.collectionAdmin = feature;
    try {
      const write = app.caller.connectionTree.deleteCollection({
        connectionId,
        dbName: db,
        collectionName: 'orders'
      });
      await started;
      const id = adminRows()[0]?.id ?? '';
      expect((await app.caller.operations.cancelTask({ operationId: id })).stopped).toBe(false);
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });
      const mcp = await app.connectMCP();
      const answer = (await mcp.callTool({
        name: 'operation_cancel',
        arguments: { operationId: id }
      })) as { content: { text: string }[] };
      expect(answer.content[0]?.text).toBe(
        'This task cannot be cancelled: the server is already running it'
      );
      expect(adminRows()[0]?.status).toBe('running');
      await app.runtime.profileService.disconnect(connectionId);
      await rejection(write);
    } finally {
      app.runtime.features.collectionAdmin = real;
    }
  });

  it('every admin write keeps its write guard, before any client', async () => {
    const guarded = seedConnection(app, {
      name: 'Protected',
      uri: URI,
      writeProtection: { enabled: true } as never
    });
    const base = { connectionId: guarded, dbName: db };
    const coll = { ...base, collectionName: 'orders' };
    const writes = [
      () => app.caller.connectionTree.deleteCollection(coll),
      () => app.caller.connectionTree.clearCollection(coll),
      () => app.caller.connectionTree.createDatabase(base),
      () => app.caller.connectionTree.createCollection(coll),
      () => app.caller.connectionTree.dropDatabase(base),
      () =>
        app.caller.connectionTree.renameCollection({
          ...base,
          oldCollectionName: 'orders',
          newCollectionName: 'orders2'
        }),
      () =>
        app.caller.connectionTree.renameDatabase({
          connectionId: guarded,
          oldDbName: db,
          newDbName: `${db}_x`,
          operationId: 'op-guarded'
        }),
      () => app.caller.connectionTree.createIndex({ ...coll, keys: { a: 1 } }),
      () => app.caller.connectionTree.dropIndex({ ...coll, indexName: 'a_1' }),
      () => app.caller.connectionTree.rebuildIndex({ ...coll, indexName: 'a_1' }),
      () =>
        app.caller.connectionTree.updateCollectionValidation({
          ...coll,
          validator: {},
          validationLevel: 'strict',
          validationAction: 'error'
        }),
      () => app.caller.connectionTree.removeCollectionValidation(coll)
    ];
    const codes: (string | undefined)[] = [];
    for (const write of writes) codes.push(((await rejection(write())) as { code?: string }).code);
    expect(codes).toEqual(writes.map(() => 'FORBIDDEN'));
    expect(app.operationsModel.getAll()).toEqual([]);
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('a rename past its source drop refuses Cancel, and a stop then logs an error, not a cancel', async () => {
    await app.caller.connectionTree.createCollection({
      connectionId,
      dbName: db,
      collectionName: 'orders'
    });
    const catalog = app.runtime.catalogService;
    const realRefresh = catalog.refreshAfterWrite.bind(catalog);
    let enteredRefresh: () => void = () => {};
    const inRefresh = new Promise<void>((resolve) => {
      enteredRefresh = resolve;
    });
    catalog.refreshAfterWrite = async (connection, target) => {
      if (target.listing === 'databases') {
        enteredRefresh();
        await Bun.sleep(300);
      }
      return realRefresh(connection, target);
    };
    try {
      await app.caller.connectionTree.renameDatabase({
        connectionId,
        oldDbName: db,
        newDbName: `${db}_renamed`,
        operationId: 'op-drop'
      });
      await inRefresh;
      const row = () => app.operationsModel.getAll().find((op) => op.id === 'op-drop');
      expect(row()?.cancellable).toBe(false);
      expect((await app.caller.operations.cancelTask({ operationId: 'op-drop' })).stopped).toBe(
        false
      );
      await app.runtime.profileService.disconnect(connectionId);
      for (let i = 0; i < 100 && row()?.status === 'running'; i++) await Bun.sleep(10);
      for (let i = 0; i < 100; i++) {
        if (
          (await logs()).some((log) => log.category === 'administration' && log.action === 'rename')
        )
          break;
        await Bun.sleep(10);
      }
      const renamed = (await logs()).find(
        (log) => log.category === 'administration' && log.action === 'rename'
      );
      expect(renamed?.state).toBe('error');
      expect(renamed?.error?.message).toContain('source drop was sent');
    } finally {
      catalog.refreshAfterWrite = realRefresh;
      const client = new MongoClient(URI);
      await client.connect();
      await client.db(`${db}_renamed`).dropDatabase();
      await client.close();
    }
  });

  it('a write that read a configuration an edit ended refuses with the stale text', async () => {
    // The edit's floor, as if it landed after the route read revision 1.
    app.runtime.connectionPool.raiseFloor(connectionId, 2);
    const error = await rejection(
      app.caller.connectionTree.createCollection({
        connectionId,
        dbName: db,
        collectionName: 'orders'
      })
    );
    expect((error as Error).message).toBe(STALE_PROFILE_TEXT);
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('a profile of a provider this build does not register is refused before any client', async () => {
    const other = seedConnection(app, { name: 'KV', uri: URI, providerId: 'test-kv' });
    const error = await rejection(
      app.caller.connectionTree.createCollection({
        connectionId: other,
        dbName: db,
        collectionName: 'orders'
      })
    );
    expect((error as { code?: string }).code).toBe('PRECONDITION_FAILED');
    expect(adminRows()).toEqual([]);
  });

  it('a missing profile answers not found', async () => {
    const error = await rejection(
      app.caller.connectionTree.dropDatabase({ connectionId: 'missing', dbName: db })
    );
    expect((error as { code?: string }).code).toBe('NOT_FOUND');
  });

  it('the validator read registers no operation', async () => {
    await app.caller.connectionTree.createCollection({
      connectionId,
      dbName: db,
      collectionName: 'orders'
    });
    const before = app.operationsModel.getAll().length;
    const rules = await app.caller.connectionTree.getCollectionValidation({
      connectionId,
      dbName: db,
      collectionName: 'orders'
    });
    expect(rules).toBeTruthy();
    expect(app.operationsModel.getAll()).toHaveLength(before);
  });

  it("a rename's cancel shows the footer's cancel toast, as v1 did", async () => {
    await app.caller.connectionTree.createCollection({
      connectionId,
      dbName: db,
      collectionName: 'orders'
    });
    const toasts: string[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push((event.payload as { message: string }).message);
    });
    try {
      await app.caller.connectionTree.renameDatabase({
        connectionId,
        oldDbName: db,
        newDbName: `${db}_renamed`,
        operationId: 'op-rename-cancel'
      });
      expect(
        (await app.caller.operations.cancelTask({ operationId: 'op-rename-cancel' })).stopped
      ).toBe(true);
      expect(toasts).toContain(`Rename database ${db} cancelled`);
    } finally {
      unsubscribe();
    }
  });

  it('a failed rename writes one error log row with no tally, as v1 did', async () => {
    const real = app.runtime.features.collectionAdmin;
    if (!real) throw new Error('no feature');
    let calls = 0;
    app.runtime.features.collectionAdmin = {
      // The name check runs on the real client; the copy fails.
      withClient: (connection, signal, run) =>
        ++calls === 1 ? real.withClient(connection, signal, run) : Promise.reject(new Error('boom'))
    };
    try {
      await app.caller.connectionTree.renameDatabase({
        connectionId,
        oldDbName: db,
        newDbName: `${db}_renamed`,
        operationId: 'op-fail'
      });
      for (let i = 0; i < 100; i++) {
        if (
          (await logs()).some((log) => log.category === 'administration' && log.action === 'rename')
        )
          break;
        await Bun.sleep(10);
      }
      const renamed = (await logs()).find(
        (log) => log.category === 'administration' && log.action === 'rename'
      );
      expect([renamed?.state, renamed?.error?.message]).toEqual(['error', 'boom']);
      expect(app.operationsModel.getAll().find((op) => op.id === 'op-fail')?.status).toBe('failed');
    } finally {
      app.runtime.features.collectionAdmin = real;
    }
  });

  it('the feature refuses a stopped signal before it opens a client', async () => {
    const feature = app.runtime.features.collectionAdmin;
    const connection = await app.runtime.connectionService.getById(connectionId);
    if (!feature || !connection) throw new Error('no feature or profile');
    const controller = new AbortController();
    controller.abort(new Error('Operation cancelled'));
    let ran = false;
    await rejection(
      feature.withClient(connection, controller.signal, async () => {
        ran = true;
      })
    );
    expect(ran).toBe(false);
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it("a rename's copy keeps its Cancel and the copy kind", async () => {
    await app.caller.connectionTree.createCollection({
      connectionId,
      dbName: db,
      collectionName: 'orders'
    });
    await app.caller.connectionTree.renameDatabase({
      connectionId,
      oldDbName: db,
      newDbName: `${db}_renamed`,
      operationId: 'op-rename'
    });
    // Cancel while it copies; none once the source drop is sent.
    expect(app.operationsModel.getAll().find((op) => op.id === 'op-rename')?.cancellable).toBe(
      true
    );
    for (let i = 0; i < 200; i++) {
      const status = app.operationsModel.getAll().find((op) => op.id === 'op-rename')?.status;
      if (status !== 'running') break;
      await Bun.sleep(10);
    }
    const row = app.operationsModel.getAll().find((op) => op.id === 'op-rename');
    expect([row?.kind, row?.cancellable, row?.status]).toEqual(['copy', false, 'completed']);
    const renamed = (await logs()).find(
      (log) => log.category === 'administration' && log.action === 'rename'
    );
    expect(renamed?.state).toBe('success');
    // The outer operation completed the row, so it leaves after the linger.
    await Bun.sleep(5_200);
    expect(app.operationsModel.has('op-rename')).toBe(false);
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(`${db}_renamed`).dropDatabase();
    await client.close();
  }, 15_000);

  it("the test connection stops on its operation's Cancel", async () => {
    const test = app.caller.providerProfiles.test({
      operationId: 'op-test',
      profile: toMongoProfileInput({
        name: 'Unreachable',
        uri: 'mongodb://10.255.255.1:27017/?serverSelectionTimeoutMS=30000',
        timeout: 30_000
      }),
      saved: null
    });
    for (let i = 0; i < 100 && !app.operationsModel.has('op-test'); i++) await Bun.sleep(5);
    const startedAt = Date.now();
    app.operationsModel.stop('op-test');
    await rejection(test);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});
