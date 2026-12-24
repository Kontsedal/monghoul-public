import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { OperationInfo } from '@shared/operations';
import { subscribe } from '@sidecar/platform/eventBus';
import { activityRows } from '@tests/helpers/app/activityRows';
import {
  refreshCollections,
  refreshDatabases,
  refreshIndexes
} from '@tests/helpers/app/catalogRefresh';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/** The cached listing through the v2 route. */
async function listed(app: TestApp, connectionId: string, dbName?: string) {
  const page = await app.caller.providerCatalog.listChildren({
    connectionId,
    parent: dbName
      ? { providerId: 'mongodb', version: 1, kind: 'database', database: dbName }
      : null,
    refresh: false,
    pageSize: 500
  });
  return page.items;
}

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_conn_ops_test';

/**
 * Everything the connection tree DOES to a server, as opposed to what it stores about one:
 * create and drop databases and collections, rename them, build and rebuild indexes, read and
 * write validation rules, analyse a schema, calculate sizes, and open and close the pooled
 * connection. `connectionTree.integration.test.ts` covers the CRUD half against no server at all; none of
 * this is observable that way, because the interesting behaviour is the round trip — what
 * MongoDB ends up holding, and what the local mirror says about it afterwards.
 */
describe('connection tree operations', () => {
  let app: TestApp;
  let client: MongoClient;
  let connectionId: string;

  beforeAll(async () => {
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    // Sweep leftovers first: the names are deterministic, so a run that died before its
    // teardown (Bun segfaults on this platform now and then) would otherwise leave databases
    // that make the NEXT run's "already exists" guards fire on the wrong thing.
    await dropTestDatabases();
    app = await createTestApp('connection-operations');
    connectionId = seedConnection(app, { name: 'ops-conn', uri: URI });
  });

  afterAll(async () => {
    await app?.cleanup();
    await dropTestDatabases();
    await client.close();
  });

  /** Drop every database this suite may have created — it does not have to name them. */
  async function dropTestDatabases(): Promise<void> {
    const { databases } = await client.db('admin').admin().listDatabases();
    for (const { name } of databases) {
      if (!name.startsWith(DB)) continue;
      await client
        .db(name)
        .dropDatabase()
        .catch(() => {});
    }
  }

  let counter = 0;
  /** A database name nothing else in the suite touches. */
  const freshDb = () => {
    counter += 1;
    return `${DB}_${counter}`;
  };

  /**
   * Mirror a database and its collections locally.
   *
   * Required before anything that re-syncs as its last step — `createIndex`, `dropIndex`,
   * `rebuildIndex` and `deleteCollection` all call the sync service once the server work is
   * done, and an index listing writes nothing when there is no local row to write into (the
   * model throws `Collection <name> not found`). The tree always syncs before it offers these actions, so this stands in for
   * the user having expanded the node.
   */
  async function mirror(dbName: string): Promise<void> {
    await refreshDatabases(app.caller, { connectionId });
    await refreshCollections(app.caller, { connectionId, dbName });
  }

  /** See `databaseTransfer.integration.test.ts` — a settled row lingers, then disappears; both are terminal. */
  async function waitForOperation(operationId: string, timeoutMs = 30_000): Promise<OperationInfo> {
    const deadline = Date.now() + timeoutMs;
    let lastSeen: OperationInfo | undefined;

    while (Date.now() < deadline) {
      const operations = await app.caller.operations.listOperations();
      const current = operations.find((o) => o.id === operationId);

      if (current) {
        lastSeen = current;
        if (current.status !== 'running') return current;
      } else if (lastSeen) {
        return lastSeen;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `Operation ${operationId} did not settle in ${timeoutMs}ms (last seen: ${JSON.stringify(lastSeen)})`
    );
  }

  /**
   * Rename a database and wait for its operation row to settle.
   *
   * `renameDatabase` copies every collection and then drops the source, so since 1.12.3 it runs
   * as a tracked background operation: the mutation returns the moment the row is registered and
   * the copy happens in a detached IIFE. Awaiting the mutation alone says nothing about the two
   * databases, which is why every case below goes through here.
   *
   * It throws on any settled status other than `completed`, so a case's own assertions can never
   * read a half-finished copy and report the wrong reason for it.
   */
  async function rename(oldDbName: string, newDbName: string): Promise<OperationInfo> {
    counter += 1;
    const operationId = `rename-op-${counter}`;
    await app.caller.connectionTree.renameDatabase({
      connectionId,
      oldDbName,
      newDbName,
      operationId
    });
    const operation = await waitForOperation(operationId);
    if (operation.status !== 'completed') {
      throw new Error(
        `Rename ${oldDbName} → ${newDbName} settled as ${operation.status}: ${operation.progressDescription}`
      );
    }
    return operation;
  }

  /** The log row is written by the operation's own success hook, a beat after the row settles. */
  async function renameLog(newDbName: string) {
    await new Promise((r) => setTimeout(r, 300));
    const logs = await activityRows(app.caller.operationLogs, {
      categories: ['administration'],
      actions: ['rename'],
      connectionId
    });
    return logs.find((l) => l.renamedTo?.database === newDbName);
  }

  /**
   * One collection's FULL `listCollections` entry. The bare overload is typed as a union with
   * the `nameOnly` shape, which has no `options` — so reading `info.options` off it does not
   * compile. `nameOnly: false` selects the overload that answers the whole record.
   */
  async function collectionInfo(dbName: string, name: string) {
    const entries = await client.db(dbName).listCollections({}, { nameOnly: false }).toArray();
    return entries.find((c) => c.name === name);
  }

  // Databases and collections

  describe('creating and dropping', () => {
    it('creates a database with its seed collection and mirrors it locally', async () => {
      const dbName = freshDb();

      await app.caller.connectionTree.createDatabase({
        connectionId,
        dbName,
        collectionName: 'seed'
      });

      const names = (await client.db(dbName).listCollections().toArray()).map((c) => c.name);
      expect(names).toEqual(['seed']);
      const mirrored = await app.caller.providerCatalog.listChildren({
        connectionId,
        parent: null,
        refresh: false,
        pageSize: 500
      });
      expect(mirrored.items.map((d) => d.name)).toContain(dbName);
    });

    it('creates a collection and mirrors it locally', async () => {
      const dbName = freshDb();
      await app.caller.connectionTree.createDatabase({
        connectionId,
        dbName,
        collectionName: 'seed'
      });

      await app.caller.connectionTree.createCollection({
        connectionId,
        dbName,
        collectionName: 'orders'
      });

      const mirrored = await app.caller.providerCatalog.listChildren({
        connectionId,
        parent: { providerId: 'mongodb', version: 1, kind: 'database', database: dbName },
        refresh: false,
        pageSize: 500
      });
      expect(mirrored.items.map((c) => c.name).sort()).toEqual(['orders', 'seed']);
    });

    it('empties a collection without dropping it', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('rows')
        .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }] as never[]);

      const result = await app.caller.connectionTree.clearCollection({
        connectionId,
        dbName,
        collectionName: 'rows'
      });

      expect(result).toEqual({ deletedCount: 3 });
      expect(await client.db(dbName).collection('rows').countDocuments()).toBe(0);
      const names = (await client.db(dbName).listCollections().toArray()).map((c) => c.name);
      expect(names).toContain('rows');
    });

    it('drops a collection and takes it out of the local mirror', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('keep');
      await client.db(dbName).createCollection('doomed');
      await mirror(dbName);

      await app.caller.connectionTree.deleteCollection({
        connectionId,
        dbName,
        collectionName: 'doomed'
      });

      const mirrored = await listed(app, connectionId, dbName);
      expect(mirrored.map((c) => c.name)).toEqual(['keep']);
    });

    /**
     * The driver swallows `NamespaceNotFound` on `drop()`, so this is a silent success rather
     * than an error — worth pinning, because the toast the tree shows afterwards says the
     * collection was dropped either way, and someone reading only the router would expect a
     * throw. The collections that DO exist are left alone, which is the part that matters.
     */
    it('treats dropping a collection that is not there as a no-op', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('real');
      await mirror(dbName);

      await app.caller.connectionTree.deleteCollection({
        connectionId,
        dbName,
        collectionName: 'imaginary'
      });

      const names = (await client.db(dbName).listCollections().toArray()).map((c) => c.name);
      expect(names).toEqual(['real']);
    });

    it('drops a database and takes it out of the local mirror', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('c');
      await refreshDatabases(app.caller, { connectionId });
      expect((await listed(app, connectionId)).map((d) => d.name)).toContain(dbName);

      await app.caller.connectionTree.dropDatabase({ connectionId, dbName });

      const mirrored = await listed(app, connectionId);
      expect(mirrored.map((d) => d.name)).not.toContain(dbName);
    });
  });

  // Renaming

  describe('renaming', () => {
    it('renames a collection and mirrors the new name', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('before')
        .insertOne({ n: 1 } as never);
      await mirror(dbName);

      await app.caller.connectionTree.renameCollection({
        connectionId,
        dbName,
        oldCollectionName: 'before',
        newCollectionName: 'after'
      });

      const mirrored = await listed(app, connectionId, dbName);
      expect(mirrored.map((c) => c.name)).toEqual(['after']);
      expect(await client.db(dbName).collection('after').countDocuments()).toBe(1);
      // The log row names the new name.
      await new Promise((r) => setTimeout(r, 300));
      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['administration'],
        actions: ['rename'],
        connectionId,
        target: { database: dbName }
      });
      expect(logs.map((l) => l.renamedTo)).toEqual([{ collection: 'after' }]);
    });

    it('refuses to rename a collection onto one that exists', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('a');
      await client.db(dbName).createCollection('b');

      const error = await rejection(
        app.caller.connectionTree.renameCollection({
          connectionId,
          dbName,
          oldCollectionName: 'a',
          newCollectionName: 'b'
        })
      );
      expect(error.message).toBe('Collection "b" already exists');
      const names = (await client.db(dbName).listCollections().toArray()).map((c) => c.name).sort();
      expect(names).toEqual(['a', 'b']);
    });

    it('renames a database by copying its documents and indexes over', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client
        .db(source)
        .collection('rows')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);
      await client.db(source).collection('rows').createIndex({ n: 1 }, { name: 'n_idx' });

      await rename(source, target);

      expect(await client.db(target).collection('rows').countDocuments()).toBe(2);
      const indexes = await client.db(target).collection('rows').indexes();
      expect(indexes.map((i) => i.name)).toContain('n_idx');
      const dbs = (await client.db('admin').admin().listDatabases()).databases.map((d) => d.name);
      expect(dbs).not.toContain(source);
    });

    it('refuses to rename a database onto one that exists', async () => {
      const source = freshDb();
      const target = freshDb();
      await client
        .db(source)
        .collection('a')
        .insertOne({ n: 1 } as never);
      await client
        .db(target)
        .collection('b')
        .insertOne({ n: 1 } as never);

      const operationId = 'rename-op-exists';
      const error = await rejection(
        app.caller.connectionTree.renameDatabase({
          connectionId,
          oldDbName: source,
          newDbName: target,
          operationId
        })
      );
      expect(error.message).toBe(`Database "${target}" already exists`);
      expect(await client.db(source).collection('a').countDocuments()).toBe(1);
      // And it is the MUTATION that rejects, not a background row that fails. A taken name is
      // something the dialog has to act on: it stays open with the name to fix, where a failed
      // operation would leave a toast over a form that already reset.
      const operations = await app.caller.operations.listOperations();
      expect(operations.some((o) => o.id === operationId)).toBe(false);
    });

    /**
     * MongoDB has no rename-database command, so this is a copy, and a copy has to carry every
     * property of a collection that is not its documents: a validated collection keeps its
     * validator and a capped one stays capped. Both would otherwise be reported as a success with
     * the source already dropped, so there would be nothing left to compare against.
     */
    it('carries a collection validator across the rename', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client.db(source).createCollection('validated', {
        validator: { $jsonSchema: { bsonType: 'object', required: ['n'] } },
        validationLevel: 'strict',
        validationAction: 'error'
      });
      await client
        .db(source)
        .collection('validated')
        .insertOne({ n: 1 } as never);

      await rename(source, target);

      const info = await collectionInfo(target, 'validated');
      expect(info?.options?.['validator']).toEqual({
        $jsonSchema: { bsonType: 'object', required: ['n'] }
      });
      expect(info?.options?.['validationLevel']).toBe('strict');
      // Still enforcing on the copy: the write the original refused is refused here too.
      const error = await rejection(
        client
          .db(target)
          .collection('validated')
          .insertOne({ somethingElse: 1 } as never)
      );
      expect(error.message).toMatch(/validation/i);
      expect(await client.db(target).collection('validated').countDocuments()).toBe(1);
    });

    it('carries a capped collection across as a capped collection', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client.db(source).createCollection('ring', { capped: true, size: 4096, max: 3 });
      await client
        .db(source)
        .collection('ring')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);

      await rename(source, target);

      const info = await collectionInfo(target, 'ring');
      expect(info?.options?.['capped']).toBe(true);
      expect(info?.options?.['max']).toBe(3);
      expect(await client.db(target).collection('ring').countDocuments()).toBe(2);
    });

    it('counts what it copied, not what listCollections returned', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client
        .db(source)
        .collection('orders')
        .insertOne({ n: 1 } as never);
      await client.db(source).createCollection('all_orders', {
        viewOn: 'orders',
        pipeline: []
      });

      const operation = await rename(source, target);

      // Two real collections; `system.views` rides along in the listing and is not one. The
      // mutation does not return the count: the operation row and its log row carry it, which are
      // also the two places a user can see it.
      expect(operation.progressDescription).toContain('2 collections copied');
      expect((await renameLog(target))?.transfer).toMatchObject({ collections: '2' });
    });

    it('recreates a view as a view rather than freezing its rows', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client
        .db(source)
        .collection('orders')
        .insertMany([
          { n: 1, big: false },
          { n: 9, big: true }
        ] as never[]);
      await client.db(source).createCollection('big_orders', {
        viewOn: 'orders',
        pipeline: [{ $match: { big: true } }]
      });

      await rename(source, target);

      const info = await collectionInfo(target, 'big_orders');
      expect(info?.type).toBe('view');
      expect(info?.options?.['viewOn']).toBe('orders');
      // Live, not a snapshot: a row added after the rename shows up through the view.
      await client
        .db(target)
        .collection('orders')
        .insertOne({ n: 10, big: true } as never);
      expect(await client.db(target).collection('big_orders').countDocuments()).toBe(2);
    });

    it('carries index options across, not just the keys', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      const collection = client.db(source).collection('rows');
      await collection.insertMany([{ n: 1, live: true }, { n: 2 }] as never[]);
      await collection.createIndex({ n: 1 }, { name: 'uniq', unique: true });
      await collection.createIndex(
        { n: -1 },
        { name: 'partial', partialFilterExpression: { live: true } }
      );
      await collection.createIndex({ n: 1, live: 1 }, { name: 'sparse_hidden', sparse: true });

      await rename(source, target);

      const indexes = await client.db(target).collection('rows').indexes();
      expect(indexes.find((i) => i.name === 'uniq')?.unique).toBe(true);
      expect(indexes.find((i) => i.name === 'partial')?.partialFilterExpression).toEqual({
        live: true
      });
      expect(indexes.find((i) => i.name === 'sparse_hidden')?.sparse).toBe(true);
      // And the copy really enforces the uniqueness it claims.
      const error = await rejection(
        client
          .db(target)
          .collection('rows')
          .insertOne({ n: 1 } as never)
      );
      expect(error.message).toMatch(/duplicate key/i);
    });

    it('copies a collection larger than one batch', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client
        .db(source)
        .collection('many')
        .insertMany(Array.from({ length: 2500 }, (_, i) => ({ n: i })) as never[]);

      await rename(source, target);

      expect(await client.db(target).collection('many').countDocuments()).toBe(2500);
      // Every document, not just the first batch — and no duplicates from a re-read.
      const distinct = await client.db(target).collection('many').distinct('n');
      expect(distinct).toHaveLength(2500);
    });

    it('carries an empty collection across as an empty collection', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client.db(source).createCollection('empty');
      await client
        .db(source)
        .collection('other')
        .insertOne({ n: 1 } as never);

      await rename(source, target);

      const names = (await client.db(target).listCollections().toArray()).map((c) => c.name).sort();
      expect(names).toEqual(['empty', 'other']);
    });

    /**
     * The rename is a tracked, cancellable background operation, not a request-path call: a copy on
     * the request path has no progress and no cancel, and holds the dialog shut for the whole copy.
     */
    it('reports progress through the copy and names both databases when it finishes', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client
        .db(source)
        .collection('rows')
        .insertOne({ n: 1 } as never);

      const operation = await rename(source, target);

      expect(operation.kind).toBe('copy');
      // Cancel while it copies; the row drops it when the source drop is sent.
      expect(operation.cancellable).toBe(false);
      expect(operation.progress).toBe(100);
      expect(operation.progressDescription).toBe(
        `Renamed "${source}" to "${target}" — 1 collections copied`
      );
      expect((await renameLog(target))?.state).toBe('success');
    });

    /**
     * **The source has to survive a cancel**, and that is the whole invariant of stopping a
     * rename: the drop is the last step, so a run the user stopped never reaches it. What is left
     * behind is a partial copy under the new name, which the dialog says before the user starts —
     * dropping it here would make Cancel fire a destructive command of its own.
     */
    it('leaves the source database alone when the rename is cancelled', async () => {
      const source = freshDb();
      const target = `${source}_renamed`;
      await client
        .db(source)
        .collection('rows')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);

      counter += 1;
      const operationId = `rename-cancel-${counter}`;
      await app.caller.connectionTree.renameDatabase({
        connectionId,
        oldDbName: source,
        newDbName: target,
        operationId
      });
      // The IIFE is still opening its client, so the abort lands before the copy loop starts —
      // the same window `databaseTransfer.integration.test.ts` cancels a duplication in.
      const { stopped } = await app.caller.operations.cancelTask({ operationId });
      expect(stopped).toBe(true);

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('cancelled');

      // The source, with its documents, exactly as it was.
      expect(await client.db(source).collection('rows').countDocuments()).toBe(2);
      const dbs = (await client.db('admin').admin().listDatabases()).databases.map((d) => d.name);
      expect(dbs).toContain(source);

      // And the run is filed as cancelled rather than as a rename that succeeded.
      expect((await renameLog(target))?.state).toBe('cancelled');
    });
  });

  // Indexes

  describe('indexes', () => {
    it('creates an index, mirrors it, and drops it again', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await mirror(dbName);

      const created = await app.caller.connectionTree.createIndex({
        connectionId,
        dbName,
        collectionName: 'c',
        keys: { n: 1 },
        options: { name: 'n_idx', unique: true }
      });
      expect(created).toEqual({ indexName: 'n_idx' });

      const mirrored = await app.caller.connectionTree.getIndexes({
        connectionId,
        dbName,
        collectionName: 'c'
      });
      expect(mirrored.map((i) => i.name).sort()).toEqual(['_id_', 'n_idx']);

      await app.caller.connectionTree.dropIndex({
        connectionId,
        dbName,
        collectionName: 'c',
        indexName: 'n_idx'
      });
      const after = await app.caller.connectionTree.getIndexes({
        connectionId,
        dbName,
        collectionName: 'c'
      });
      expect(after.map((i) => i.name)).toEqual(['_id_']);
    });

    it('rebuilds an index, keeping its name and its uniqueness', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await client
        .db(dbName)
        .collection('c')
        .createIndex({ n: 1 }, { name: 'n_idx', unique: true });
      await mirror(dbName);

      await app.caller.connectionTree.rebuildIndex({
        connectionId,
        dbName,
        collectionName: 'c',
        indexName: 'n_idx'
      });

      const indexes = await client.db(dbName).collection('c').indexes();
      const rebuilt = indexes.find((i) => i.name === 'n_idx');
      expect(rebuilt).toBeDefined();
      expect(rebuilt?.unique).toBe(true);
      // Still enforcing: the duplicate has to be refused.
      const error = await rejection(
        client
          .db(dbName)
          .collection('c')
          .insertOne({ n: 1 } as never)
      );
      expect(error.message).toMatch(/duplicate key/i);
    });

    it('rebuilds a partial index without losing its filter', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertMany([{ n: 1, live: true }, { n: 2 }] as never[]);
      await client
        .db(dbName)
        .collection('c')
        .createIndex({ n: 1 }, { name: 'live_idx', partialFilterExpression: { live: true } });
      await mirror(dbName);

      await app.caller.connectionTree.rebuildIndex({
        connectionId,
        dbName,
        collectionName: 'c',
        indexName: 'live_idx'
      });

      const rebuilt = (await client.db(dbName).collection('c').indexes()).find(
        (i) => i.name === 'live_idx'
      );
      expect(rebuilt?.partialFilterExpression).toEqual({ live: true });
    });

    it('reports rebuilding an index that is not there, and leaves the others alone', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await client.db(dbName).collection('c').createIndex({ n: 1 }, { name: 'n_idx' });
      await mirror(dbName);

      const error = await rejection(
        app.caller.connectionTree.rebuildIndex({
          connectionId,
          dbName,
          collectionName: 'c',
          indexName: 'imaginary'
        })
      );
      expect(error.message).toBe('Index imaginary not found');
      expect((await client.db(dbName).collection('c').indexes()).map((i) => i.name)).toContain(
        'n_idx'
      );
    });

    it('describe with refresh mirrors the indexes the server holds', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await client.db(dbName).collection('c').createIndex({ n: -1 }, { name: 'made_outside' });
      await mirror(dbName);

      await refreshIndexes(app.caller, { connectionId, dbName, collectionName: 'c' });

      const mirrored = await app.caller.connectionTree.getIndexes({
        connectionId,
        dbName,
        collectionName: 'c'
      });
      expect(mirrored.map((i) => i.name).sort()).toEqual(['_id_', 'made_outside']);
    });
  });

  // Validation rules

  describe('validation rules', () => {
    it('reports no validation on a plain collection', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('c');

      expect(
        await app.caller.connectionTree.getCollectionValidation({
          connectionId,
          dbName,
          collectionName: 'c'
        })
      ).toEqual({ validator: null, validationLevel: 'off', validationAction: 'error' });
    });

    it('writes a validator and reads it back', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('c');

      await app.caller.connectionTree.updateCollectionValidation({
        connectionId,
        dbName,
        collectionName: 'c',
        validator: { $jsonSchema: { bsonType: 'object', required: ['n'] } },
        validationLevel: 'strict',
        validationAction: 'warn'
      });

      const read = await app.caller.connectionTree.getCollectionValidation({
        connectionId,
        dbName,
        collectionName: 'c'
      });
      expect(read.validationLevel).toBe('strict');
      expect(read.validationAction).toBe('warn');
      expect(read.validator).toEqual({ $jsonSchema: { bsonType: 'object', required: ['n'] } });
    });

    it('removes the validator entirely', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('c', {
        validator: { $jsonSchema: { bsonType: 'object', required: ['n'] } },
        validationLevel: 'strict'
      });

      await app.caller.connectionTree.removeCollectionValidation({
        connectionId,
        dbName,
        collectionName: 'c'
      });

      const read = await app.caller.connectionTree.getCollectionValidation({
        connectionId,
        dbName,
        collectionName: 'c'
      });
      expect(read.validator).toBeNull();
      expect(read.validationLevel).toBe('off');
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ somethingElse: 1 } as never);
      expect(await client.db(dbName).collection('c').countDocuments()).toBe(1);
    });

    /**
     * `updateCollectionValidation` only sends `validator` when it is a non-empty object, so an
     * empty one changes the LEVEL and leaves the rule in place. That is deliberate — clearing
     * is `removeCollectionValidation`'s job, and the modal routes an emptied editor there
     * (see `release-logs/1.9.0.md` → Fixed → Databases and Collections) — but it is worth
     * pinning, because from the API alone "save an empty validator" reads like "clear it".
     */
    it('leaves the rule standing when handed an empty validator', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('c', {
        validator: { $jsonSchema: { bsonType: 'object', required: ['n'] } },
        validationLevel: 'strict'
      });

      await app.caller.connectionTree.updateCollectionValidation({
        connectionId,
        dbName,
        collectionName: 'c',
        validator: {},
        validationLevel: 'moderate',
        validationAction: 'error'
      });

      const read = await app.caller.connectionTree.getCollectionValidation({
        connectionId,
        dbName,
        collectionName: 'c'
      });
      expect(read.validationLevel).toBe('moderate');
      expect(read.validator).toEqual({ $jsonSchema: { bsonType: 'object', required: ['n'] } });
    });
  });

  // Schema and stats

  describe('schema analysis', () => {
    it('analyses a collection and stores the schema against it', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('people')
        .insertMany([
          { name: 'a', age: 30, tags: ['x'] },
          { name: 'b', age: 40, tags: ['y'] }
        ] as never[]);
      await mirror(dbName);

      const schema = await app.caller.connectionTree.analyzeSchema({
        connectionId,
        dbName,
        collectionName: 'people',
        sampleSize: 100
      });

      // `fields` is an ordered LIST, `_id` first and the rest by name.
      expect(schema.fields.map((f) => f.name)).toEqual(['_id', 'age', 'name', 'tags']);
      const stored = await app.caller.connectionTree.getDbSchemas({ connectionId, dbName });
      expect(stored.map((s) => s.collectionName)).toEqual(['people']);
    });

    it('registers a cancellable operation when given an operation id', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertMany(Array.from({ length: 50 }, (_, i) => ({ n: i, tag: `t${i % 3}` })) as never[]);
      await mirror(dbName);
      const operationId = 'op-schema-1';

      const schema = await app.caller.connectionTree.analyzeSchema({
        connectionId,
        dbName,
        collectionName: 'c',
        sampleSize: 50,
        operationId
      });

      expect(schema.fields.map((f) => f.name).sort()).toEqual(['_id', 'n', 'tag']);
      // The row lingers with its verdict rather than vanishing, so the footer can show it.
      const operation = (await app.caller.operations.listOperations()).find(
        (o) => o.id === operationId
      );
      expect(operation?.kind).toBe('schemaAnalysis');
    });

    it('reports an empty collection as having nothing to analyse', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('empty');
      await mirror(dbName);

      const error = await rejection(
        app.caller.connectionTree.analyzeSchema({
          connectionId,
          dbName,
          collectionName: 'empty',
          sampleSize: 100
        })
      );
      expect(error.message).toBe('No documents found in collection');
    });

    it('keeps a value the user added through the next analysis', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertMany(
          Array.from({ length: 30 }, (_, i) => ({
            status: i % 3 === 0 ? 'closed' : 'open'
          })) as never[]
        );
      await mirror(dbName);
      const ref = { connectionId, dbName, collectionName: 'c' };

      const first = await app.caller.connectionTree.analyzeSchema({ ...ref, sampleSize: 30 });
      expect(first.fields.find((f) => f.name === 'status')?.enumValues).toEqual(['open', 'closed']);
      await app.caller.connectionTree.editSchemaCuration({
        ...ref,
        edit: { kind: 'addValue', path: ['status'], value: 'on-hold' }
      });
      // A writer that replaced the whole schema would drop this analysis's value.
      const again = await app.caller.connectionTree.analyzeSchema({ ...ref, sampleSize: 30 });

      expect(again.fields.find((f) => f.name === 'status')?.enumValues).toEqual([
        'open',
        'closed',
        'on-hold'
      ]);
      const stored = await app.caller.connectionTree.getDbSchemas({ connectionId, dbName });
      expect(stored.find((s) => s.collectionName === 'c')?.schema.fields[1]?.enumValues).toContain(
        'on-hold'
      );
    });

    it('does not move analyzedAt when only the curation changes', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertMany(Array.from({ length: 10 }, () => ({ kind: 'a' })) as never[]);
      await mirror(dbName);
      const ref = { connectionId, dbName, collectionName: 'c' };
      const analyzed = await app.caller.connectionTree.analyzeSchema({ ...ref, sampleSize: 10 });

      const { schema } = await app.caller.connectionTree.editSchemaCuration({
        ...ref,
        edit: { kind: 'setMode', path: ['kind'], mode: 'never' }
      });

      expect(schema?.analyzedAt).toBe(analyzed.analyzedAt);
      expect(schema?.fields.find((f) => f.name === 'kind')?.enumValues).toBeUndefined();
      expect(await app.caller.connectionTree.getSchemaCuration(ref)).toMatchObject({
        fields: [{ path: ['kind'], mode: 'never' }]
      });
    });
  });

  describe('sizes and stats', () => {
    it('calculates a database size', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertMany(Array.from({ length: 20 }, (_, i) => ({ n: i })) as never[]);
      await refreshDatabases(app.caller, { connectionId });

      const size = await app.caller.connectionTree.calculateDbSize({ connectionId, dbName });

      expect(size.dataSize).toBeGreaterThan(0);
      expect(size.storageSize).toBeGreaterThan(0);
      expect(size.calculatedAt).toBeString();
      // Recorded against the database so the tree can show it without asking again.
      const described = await app.caller.providerCatalog.describe({
        connectionId,
        locator: { providerId: 'mongodb', version: 1, kind: 'database', database: dbName }
      });
      // A MongoDB locator answers a MongoDB description; the route's output is the union.
      expect((described as { stats?: { dataSize?: number } }).stats?.dataSize).toBe(size.dataSize);
    });

    it('calculates collection statistics', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertMany(Array.from({ length: 20 }, (_, i) => ({ n: i })) as never[]);
      await mirror(dbName);

      const stats = await app.caller.connectionTree.calculateCollectionStats({
        connectionId,
        dbName,
        collectionName: 'c'
      });

      expect(stats.documentCount).toBe(20);
      expect(stats.dataSize).toBeGreaterThan(0);
      expect(stats.indexCount).toBe(1);
    });

    it('reports empty statistics for a collection that is not there', async () => {
      const dbName = freshDb();
      await client.db(dbName).createCollection('real');
      await mirror(dbName);

      const stats = await app.caller.connectionTree.calculateCollectionStats({
        connectionId,
        dbName,
        collectionName: 'imaginary'
      });

      expect(stats.documentCount).toBe(0);
      expect(stats.dataSize).toBe(0);
      expect(stats.indexCount).toBe(0);
    });

    it('reports a standalone server as having no replica set', async () => {
      expect(await app.caller.connectionTree.getReplicaSetStatus({ connectionId })).toBeNull();
    });
  });

  // Pool lifecycle

  describe('connect and disconnect', () => {
    it('walks a connection from offline to online and back', async () => {
      const solo = seedConnection(app, { name: 'solo', uri: URI });

      expect((await app.caller.connectionTree.getConnectionStatuses())[solo]).toBe('offline');

      await app.caller.connectionTree.connect({ connectionId: solo });
      expect((await app.caller.connectionTree.getConnectionStatuses())[solo]).toBe('online');

      await app.caller.providerProfiles.disconnect({ connectionId: solo });
      expect((await app.caller.connectionTree.getConnectionStatuses())[solo]).toBe('offline');
    });

    it('refuses to connect to a connection that does not exist', async () => {
      const error = await rejection(app.caller.connectionTree.connect({ connectionId: 'nope' }));
      expect(error.message).toBe('Connection not found');
    });

    it('refuses to disconnect a connection that does not exist', async () => {
      const error = await rejection(
        app.caller.providerProfiles.disconnect({ connectionId: 'nope' })
      );
      expect(error.message).toMatch(/not found/i);
    });
  });

  // What the other windows are told

  /**
   * `SyncService` is the one place the cached tree changes, and its three
   * `connectionTree:*-invalidate` pushes were declared and handled but emitted by nobody. The
   * index one mattered most: it is `indexesQuery`'s ONLY invalidator, so an index list stayed on
   * its old rows after a create or a drop — in the window that did it, not just the others
   * (fixed 2026-08-19).
   */
  describe('sync broadcasts', () => {
    /** Collect the events a block of work broadcasts. */
    async function eventsDuring(
      work: () => Promise<unknown>
    ): Promise<{ type: string; payload?: unknown }[]> {
      const seen: { type: string; payload?: unknown }[] = [];
      const stop = subscribe((event) => {
        seen.push(event as { type: string; payload?: unknown });
      });
      try {
        await work();
      } finally {
        stop();
      }
      return seen;
    }

    const typesOf = (events: { type: string }[]): string[] => events.map((e) => e.type);

    it('announces a database sync', async () => {
      const events = await eventsDuring(() => refreshDatabases(app.caller, { connectionId }));

      // One event, and no v1 per-list event.
      expect(typesOf(events).filter((type) => type.startsWith('connectionTree:'))).toEqual([]);
      const pushed = events.find((e) => e.type === 'providerCatalog:invalidate');
      expect(pushed?.payload).toEqual({ connectionId, listing: 'databases' });
    });

    it('announces a collection sync, naming the database', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await refreshDatabases(app.caller, { connectionId });

      const events = await eventsDuring(() =>
        refreshCollections(app.caller, { connectionId, dbName })
      );

      const pushed = events.find((e) => e.type === 'providerCatalog:invalidate');
      expect(pushed?.payload).toEqual({ connectionId, listing: 'collections', database: dbName });
    });

    it('announces an index sync, naming the collection', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await mirror(dbName);

      const events = await eventsDuring(() =>
        refreshIndexes(app.caller, { connectionId, dbName, collectionName: 'c' })
      );

      const pushed = events.find((e) => e.type === 'providerCatalog:invalidate');
      expect(pushed?.payload).toEqual({
        connectionId,
        listing: 'indexes',
        database: dbName,
        collection: 'c'
      });
    });

    it('announces the index change a createIndex makes, through its own re-sync', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await mirror(dbName);

      const events = await eventsDuring(() =>
        app.caller.connectionTree.createIndex({
          connectionId,
          dbName,
          collectionName: 'c',
          keys: { n: 1 },
          options: { name: 'broadcast_idx' }
        })
      );

      const pushed = events.find(
        (e) =>
          e.type === 'providerCatalog:invalidate' &&
          (e.payload as { listing?: string }).listing === 'indexes'
      );
      expect(pushed?.payload).toEqual({
        connectionId,
        listing: 'indexes',
        database: dbName,
        collection: 'c'
      });
    });

    it('announces it again when the index is dropped', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('c')
        .insertOne({ n: 1 } as never);
      await mirror(dbName);
      await app.caller.connectionTree.createIndex({
        connectionId,
        dbName,
        collectionName: 'c',
        keys: { n: 1 },
        options: { name: 'gone_idx' }
      });

      const events = await eventsDuring(() =>
        app.caller.connectionTree.dropIndex({
          connectionId,
          dbName,
          collectionName: 'c',
          indexName: 'gone_idx'
        })
      );

      expect(events.map((e) => (e.payload as { listing?: string } | undefined)?.listing)).toContain(
        'indexes'
      );
    });

    /** A sync that never wrote anything has nothing to announce. */
    it('stays quiet when the sync fails', async () => {
      const dead = seedConnection(app, {
        name: 'unreachable',
        uri: 'mongodb://localhost:1/?serverSelectionTimeoutMS=200'
      });

      const events = await eventsDuring(async () => {
        try {
          await refreshDatabases(app.caller, { connectionId: dead });
        } catch {
          // The point is the silence, not the error.
        }
      });

      expect(typesOf(events)).not.toContain('providerCatalog:invalidate');
    });
  });
});
