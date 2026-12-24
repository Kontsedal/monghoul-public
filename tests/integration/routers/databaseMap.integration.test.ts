import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient, ObjectId } from 'mongodb';

/**
 * The Database Map scan against a real MongoDB, over a small shop seeded with each case the
 * design names: a named reference, one inside an array, a self-reference, a reference found by
 * values alone, a string reference to a unique `code`, a field that is sometimes a string, a
 * reference with no index, a view, and GridFS.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'dbmap_shop';

const ids = (n: number) => Array.from({ length: n }, () => new ObjectId());

async function seed(): Promise<void> {
  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(DB);
  await db.dropDatabase();
  const customers = ids(40);
  const products = ids(30);
  const categories = ids(30);
  await db
    .collection('customers')
    .insertMany(customers.map((_id, i) => ({ _id, name: `c${i}`, email: `c${i}@x` })));
  await db.collection('categories').insertMany(
    categories.map((_id, i) => ({
      _id,
      name: `cat${i}`,
      ...(i > 0 ? { parentId: categories[i - 1] } : {})
    }))
  );
  await db
    .collection('products')
    .insertMany(products.map((_id, i) => ({ _id, name: `p${i}`, categoryId: categories[i % 30] })));
  await db
    .collection('coupons')
    .insertMany(Array.from({ length: 12 }, (_, i) => ({ code: `CODE${i}`, discount: i })));
  await db.collection('coupons').createIndex({ code: 1 }, { unique: true });
  const orders = ids(60);
  await db.collection('orders').insertMany(
    orders.map((_id, i) => ({
      _id,
      customerId: customers[i % 40],
      items: [
        { productId: products[i % 30], qty: 1 },
        { productId: products[(i + 7) % 30], qty: 2 }
      ],
      ...(i % 5 === 0 ? { couponCode: `CODE${i % 12}` } : {}),
      total: i
    }))
  );
  await db.collection('orders').createIndex({ customerId: 1 });
  // Sometimes a string: a finding, and still a reference.
  await db.collection('payments').insertMany(
    orders.slice(0, 40).map((orderId, i) => ({
      orderId: i % 10 === 0 ? orderId.toHexString() : orderId,
      amount: i
    }))
  );
  await db.collection('payments').createIndex({ orderId: 1 });
  // No name for customers, so found by values alone.
  await db.collection('sessions').insertMany(customers.map((userId) => ({ userId, token: 't' })));
  // No index on productId.
  await db
    .collection('reviews')
    .insertMany(products.map((productId, i) => ({ productId, rating: i % 5 })));
  await db.createCollection('bigOrders', {
    viewOn: 'orders',
    pipeline: [{ $match: { total: { $gt: 30 } } }]
  });
  const files = ids(3);
  await db.collection('fs.files').insertMany(files.map((_id) => ({ _id, length: 1 })));
  await db
    .collection('fs.chunks')
    .insertMany(files.map((files_id) => ({ files_id, n: 0, data: 'x' })));
  await client.close();
}

async function scanned(app: TestApp, connectionId: string, dbName = DB): Promise<DatabaseMap> {
  await app.caller.databaseMap.startScan({ connectionId, dbName, sampleSize: 100 });
  const started = Date.now();
  for (;;) {
    const map = await app.caller.databaseMap.get({ connectionId, dbName });
    if (map.scan && map.scan.status !== 'running') return map;
    if (Date.now() - started > 30_000) throw new Error('scan did not end');
    await Bun.sleep(100);
  }
}

const find = (map: DatabaseMap, from: string, to: string): DatabaseMapRelationship | undefined =>
  map.relationships.find(
    (r) =>
      `${r.source.collection}.${r.source.path}` === from &&
      `${r.target.collection}.${r.target.path}` === to
  );

describe.skipIf(!UP)('databaseMap router', () => {
  let app: TestApp;
  let connectionId: string;
  let map: DatabaseMap;

  beforeAll(seed);
  afterAll(async () => {
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client.close();
  });

  beforeEach(async () => {
    app = await createTestApp('database-map');
    connectionId = seedConnection(app, { name: 'plain', uri: URI });
    map = await scanned(app, connectionId);
  });

  afterEach(() => app.cleanup());

  it('finishes and lists every collection, the view unsampled', () => {
    expect(map.scan?.status).toBe('finished');
    const names = map.collections.map((c) => c.name);
    expect(names).toContain('orders');
    expect(map.collections.find((c) => c.name === 'bigOrders')).toMatchObject({
      kind: 'view',
      status: 'skipped'
    });
    expect(map.collections.find((c) => c.name === 'fs.chunks')?.status).toBe('skipped');
  });

  it('verifies a named, indexed reference and one inside an array', () => {
    expect(find(map, 'orders.customerId', 'customers._id')?.tier).toBe('verified');
    const items = find(map, 'orders.items.productId', 'products._id');
    expect(items?.tier).toBe('verified');
    expect(items?.evidence?.arrayShape).toEqual({ median: 2, max: 2 });
  });

  it('verifies a self-reference', () => {
    expect(find(map, 'categories.parentId', 'categories._id')?.tier).toBe('verified');
  });

  it('keeps a values-only reference at Likely', () => {
    const sessions = find(map, 'sessions.userId', 'customers._id');
    expect(sessions?.tier).toBe('likely');
    expect(sessions?.evidence?.nameMatch).toBe('none');
  });

  it('finds a string reference to a unique code, and does not verify it', () => {
    const coupon = find(map, 'orders.couponCode', 'coupons.code');
    expect(coupon).toBeDefined();
    expect(coupon?.tier).not.toBe('verified');
  });

  it('keeps a reference that is sometimes a string, and records the strings', () => {
    const payment = find(map, 'payments.orderId', 'orders._id');
    expect(payment).toBeDefined();
    expect(payment?.evidence?.sourceTypes['string']).toBeGreaterThan(0);
  });

  it('records a reference without an index as not indexed', () => {
    expect(find(map, 'reviews.productId', 'products._id')?.evidence?.sourceIndexed).toBe(false);
  });

  it('adds the GridFS convention', () => {
    expect(find(map, 'fs.chunks.files_id', 'fs.files._id')?.tier).toBe('verified');
  });

  it('a scan of a database the tree never listed adds it and announces it', async () => {
    const fresh = await createTestApp('database-map-tree');
    try {
      const id = seedConnection(fresh, { name: 'plain', uri: URI });
      const events: { type: string; payload?: unknown }[] = [];
      const stop = subscribe((event) => {
        events.push(event as { type: string; payload?: unknown });
      });
      try {
        await scanned(fresh, id);
      } finally {
        stop();
      }
      // The scan does not wait for the tree's refresh: wait for it here.
      for (let i = 0; i < 100; i++) {
        if (fresh.mcpModels.catalogModel.getListing(id, 'collections', DB).state === 'complete') {
          break;
        }
        await Bun.sleep(50);
      }
      expect((await fresh.mcpModels.catalogModel.getDatabases(id)).map((d) => d.name)).toEqual([
        DB
      ]);
      expect(
        events.find(
          (e) =>
            e.type === 'providerCatalog:invalidate' &&
            (e.payload as { listing?: string }).listing === 'databases'
        )?.payload
      ).toEqual({ connectionId: id, listing: 'databases' });
      // The scan wrote no databases listing of its own: the tree still lists them on expand.
      expect(fresh.mcpModels.catalogModel.getListing(id, 'databases').state).toBe('never');
      expect(fresh.mcpModels.catalogModel.getListing(id, 'collections', DB).state).toBe('complete');
    } finally {
      await fresh.cleanup();
    }
  });

  it('a scan of a database the tree lists starts no refresh of it', async () => {
    // beforeEach's scan made the tree list DB; wait for that refresh to land first.
    for (let i = 0; i < 100; i++) {
      if (
        app.mcpModels.catalogModel.getListing(connectionId, 'collections', DB).state === 'complete'
      ) {
        break;
      }
      await Bun.sleep(50);
    }
    const before = app.mcpModels.catalogModel.getListing(connectionId, 'collections', DB);
    expect(before.state).toBe('complete');
    await scanned(app, connectionId);
    await Bun.sleep(300);
    expect(app.mcpModels.catalogModel.getListing(connectionId, 'collections', DB)).toEqual(before);
  });

  it('writes the stored schema, so the boxes have fields', () => {
    expect(map.collections.find((c) => c.name === 'orders')?.fields.map((f) => f.path)).toContain(
      'items.productId'
    );
  });

  it('keeps a verdict across a rescan', async () => {
    const sessions = find(map, 'sessions.userId', 'customers._id');
    await app.caller.databaseMap.setVerdict({
      connectionId,
      dbName: DB,
      relationshipId: sessions?.id ?? '',
      verdict: 'confirmed'
    });
    const again = await scanned(app, connectionId);
    const after = find(again, 'sessions.userId', 'customers._id');
    expect(after?.verdict).toBe('confirmed');
    expect(after?.id).toBe(sessions?.id);
  });

  it('adds a relationship by hand, confirmed and checked', async () => {
    const added = await app.caller.databaseMap.addRelationship({
      connectionId,
      dbName: DB,
      source: { collection: 'reviews', path: 'productId' },
      target: { collection: 'products', path: '_id' }
    });
    expect(added.verdict).toBe('confirmed');
    expect(added.evidence?.values?.matched).toBeGreaterThan(0);
  });

  it('stops a scan and resumes it from the checkpoint, with the options of the Resume', async () => {
    await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 100 });
    await app.caller.databaseMap.stopScan({ connectionId, dbName: DB });
    let stopped: DatabaseMap;
    for (;;) {
      stopped = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      if (stopped.scan?.status !== 'running') break;
      await Bun.sleep(50);
    }
    expect(['stopped', 'finished']).toContain(stopped.scan?.status ?? '');
    expect(stopped.scan?.options).toMatchObject({ sampleSize: 100, deadlineSeconds: 120 });
    await app.caller.databaseMap.startScan({
      connectionId,
      dbName: DB,
      sampleSize: 250,
      deadlineSeconds: 0,
      resume: true
    });
    const finished = async () => {
      for (;;) {
        const read = await app.caller.databaseMap.get({ connectionId, dbName: DB });
        if (read.scan?.status === 'finished') return read;
        await Bun.sleep(100);
      }
    };
    const resumed = await finished();
    expect(resumed.scan?.id).toBe(stopped.scan?.id ?? '');
    // The row keeps the Resume's options, so the next map tab opens with them.
    expect(resumed.scan?.options).toEqual({ sampleSize: 250, deadlineSeconds: 0, verify: true });
    // A one-collection retry with a smaller sample is not the database's setting.
    await app.caller.databaseMap.startScan({
      connectionId,
      dbName: DB,
      sampleSize: 20,
      only: ['coupons']
    });
    expect((await finished()).scan?.options).toEqual({
      sampleSize: 250,
      deadlineSeconds: 0,
      verify: true
    });
    // After a failed scan a retry writes a fresh row, which keeps the last row's options.
    app.sqlite.run("UPDATE database_map_scans SET status = 'failed'");
    await app.caller.databaseMap.startScan({
      connectionId,
      dbName: DB,
      sampleSize: 20,
      only: ['coupons']
    });
    expect((await finished()).scan?.options).toEqual({
      sampleSize: 250,
      deadlineSeconds: 0,
      verify: true
    });
  });

  it('starts one scan when two starts arrive together', async () => {
    const second = await createTestApp('database-map-race');
    try {
      const id = seedConnection(second, { name: 'plain', uri: URI });
      const input = { connectionId: id, dbName: DB, sampleSize: 100 };
      const [a, b] = await Promise.all([
        second.caller.databaseMap.startScan(input),
        second.caller.databaseMap.startScan(input)
      ]);
      expect(a.scanId).toBe(b.scanId);
      expect([a.alreadyRunning, b.alreadyRunning].sort()).toEqual([false, true]);
    } finally {
      await second.cleanup();
    }
  });

  it('scans with no time limit to the end, and refuses a limit under ten seconds', async () => {
    await app.caller.databaseMap.startScan({
      connectionId,
      dbName: DB,
      sampleSize: 100,
      deadlineSeconds: 0
    });
    let map: DatabaseMap;
    for (;;) {
      map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      if (map.scan?.status !== 'running') break;
      await Bun.sleep(50);
    }
    expect(map.scan?.status).toBe('finished');
    expect(map.scan?.options.deadlineSeconds).toBe(0);
    expect(map.scan?.gaps.some((gap) => gap.kind === 'deadline')).toBe(false);
    const refused = await rejection(
      app.caller.databaseMap.startScan({ connectionId, dbName: DB, deadlineSeconds: 5 })
    );
    expect(refused.message).toContain('at least 10 seconds');
  });

  it('gives the editors the drawn relationships as hints, with their words written', async () => {
    const hints = await app.caller.databaseMap.getHints({ connectionId, dbName: DB });
    const customer = hints.relationships.find(
      (h) => h.source.collection === 'orders' && h.source.path === 'customerId'
    );
    expect(customer).toMatchObject({
      target: { collection: 'customers', path: '_id' },
      shown: 'verified',
      many: false,
      as: 'customer'
    });
    expect(customer?.summary).toMatch(
      /^Verified: \d+ of \d+ sampled ObjectIds found in customers\.$/
    );
    // The relationship's own id, which a result's Confirm Reference sends back.
    expect(customer?.id).toBe(find(map, 'orders.customerId', 'customers._id')?.id);
    expect(hints.relationships.find((h) => h.source.path === 'items.productId')?.many).toBe(true);
    expect(hints.scannedAt).toBeDefined();
  });

  it('follows a reference to the one document it names, and says when none matches', async () => {
    const client = new MongoClient(URI);
    await client.connect();
    const order = await client.db(DB).collection('orders').findOne({});
    await client.close();
    const customerId = order?.['customerId'] as ObjectId | undefined;
    if (!customerId) throw new Error('the seed has no order');
    const value = { $oid: customerId.toHexString() };
    const found = await app.caller.databaseMap.followReference({
      connectionId,
      dbName: DB,
      collection: 'customers',
      path: '_id',
      value
    });
    expect(found.document?.['_id']).toEqual(value);
    const missing = await app.caller.databaseMap.followReference({
      connectionId,
      dbName: DB,
      collection: 'customers',
      path: '_id',
      value: { $oid: new ObjectId().toHexString() }
    });
    expect(missing.document).toBeNull();
  });

  it('lists what the newest scan shows that the one before did not', async () => {
    // The scan of beforeEach is the one before.
    const client = new MongoClient(URI);
    await client.connect();
    const db = client.db(DB);
    try {
      await db.collection('customers').updateMany({}, { $set: { loyalty: 'gold' } });
      await db.collection('flags').insertOne({ name: 'dark-mode' });
      const newer = await scanned(app, connectionId);
      const found = newer.findings.map((f) => f.id);
      expect(found).toContain('new-field:customers:loyalty');
      expect(found).toContain('new-collection:flags');
      expect(newer.history?.snapshots.length).toBe(2);
      expect(newer.history?.baseline?.scanId).toBe(newer.history?.snapshots[1]?.scanId);
      const compared = await app.caller.databaseMap.compare({
        connectionId,
        dbName: DB,
        baseline: newer.history?.snapshots[1]?.scanId ?? ''
      });
      expect(compared.findings.map((f) => f.id).sort()).toEqual(
        newer.findings
          .filter((f) => f.kind.startsWith('new-'))
          .map((f) => f.id)
          .sort()
      );
    } finally {
      await db.collection('customers').updateMany({}, { $unset: { loyalty: '' } });
      await db
        .collection('flags')
        .drop()
        .catch(() => {});
      await client.close();
    }
  });

  it('lists what the sample shows as findings', () => {
    const found = map.findings.map((f) => f.id);
    expect(found).toContain('no-index:reviews:productId');
    // Four of the forty payments hold the order id as a hex string.
    expect(found).toContain('string-object-id:payments:orderId');
    expect(found).toContain('mixed-types:payments:orderId');
    const strings = map.findings.find((f) => f.id === 'string-object-id:payments:orderId');
    expect(strings).toMatchObject({ strings: 4, sampled: 40, target: 'orders' });
  });

  it('keeps a hidden finding hidden across a rescan', async () => {
    const findingId = 'no-index:reviews:productId';
    await app.caller.databaseMap.setFindingHidden({
      connectionId,
      dbName: DB,
      findingId,
      hidden: true
    });
    const again = await scanned(app, connectionId);
    expect(again.findings.find((f) => f.id === findingId)?.hidden).toBe(true);
  });

  describe('Delete Map', () => {
    const findingId = 'no-index:reviews:productId';

    /** A confirmed and a dismissed scan reference, one added by hand, and a hidden finding. */
    async function decide() {
      const customer = find(map, 'orders.customerId', 'customers._id');
      const session = find(map, 'sessions.userId', 'customers._id');
      if (!customer || !session) throw new Error('The seeded references are missing');
      const input = { connectionId, dbName: DB };
      await app.caller.databaseMap.setVerdict({
        ...input,
        relationshipId: customer.id,
        verdict: 'confirmed'
      });
      await app.caller.databaseMap.setVerdict({
        ...input,
        relationshipId: session.id,
        verdict: 'dismissed'
      });
      const added = await app.caller.databaseMap.addRelationship({
        ...input,
        source: { collection: 'orders', path: 'cust' },
        target: { collection: 'customers', path: '_id' }
      });
      await app.caller.databaseMap.setFindingHidden({ ...input, findingId, hidden: true });
      return [customer.id, session.id, added.id].sort();
    }

    it('deletes the scans and every reference, and the tab is back on its first run', async () => {
      await decide();
      const deleted = await app.caller.databaseMap.deleteMap({
        connectionId,
        dbName: DB,
        keepDecisions: false
      });
      expect(deleted.scans).toBe(1);
      expect(deleted.relationships).toBe(map.relationships.length + 1);
      const after = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      expect(after.scan).toBeNull();
      expect(after.relationships).toEqual([]);
      const again = await scanned(app, connectionId);
      expect(again.findings.find((f) => f.id === findingId)?.hidden).toBe(false);
    });

    it('keeps the decisions when asked, and the next scan uses them again', async () => {
      const decided = await decide();
      await app.caller.databaseMap.deleteMap({ connectionId, dbName: DB, keepDecisions: true });
      const after = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      expect(after.scan).toBeNull();
      expect(after.relationships.map((r) => r.id).sort()).toEqual(decided);

      const again = await scanned(app, connectionId);
      expect(find(again, 'sessions.userId', 'customers._id')?.verdict).toBe('dismissed');
      expect(again.findings.find((f) => f.id === findingId)?.hidden).toBe(true);
    });

    it('refuses while a scan of the database runs', async () => {
      await app.caller.databaseMap.startScan({ connectionId, dbName: DB, sampleSize: 100 });
      const refused = await rejection(
        app.caller.databaseMap.deleteMap({ connectionId, dbName: DB, keepDecisions: false })
      );
      expect(refused.message).toContain('Stop it, then delete the map');
      await app.caller.databaseMap.stopScan({ connectionId, dbName: DB });
      for (;;) {
        const now = await app.caller.databaseMap.get({ connectionId, dbName: DB });
        if (now.scan?.status !== 'running') break;
        await Bun.sleep(50);
      }
    });
  });
});

/**
 * Nested and wide documents, in a database of their own so the 300 fields do not spend the budget
 * the shop's cases above are measured with. The sampler must not stop at the first 64 paths in
 * silence, and an embedded `customer: { _id }` has a name to read.
 */
const NESTED_DB = 'dbmap_nested';

async function seedNested(): Promise<void> {
  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(NESTED_DB);
  await db.dropDatabase();
  const customers = ids(40);
  await db.collection('customers').insertMany(customers.map((_id, i) => ({ _id, name: `c${i}` })));
  // An embedded reference: the key above the id names the collection.
  await db
    .collection('shipments')
    .insertMany(customers.map((_id, i) => ({ customer: { _id, name: `c${i}` }, weight: i })));
  // A named reference after 300 unnamed ObjectId fields, past where the old cap stopped. `audit`
  // sorts first, so its values-only probes run before every other check of the scan.
  await db.collection('audit').insertMany(
    customers.slice(0, 20).map((customerId) => {
      const doc: Record<string, unknown> = {};
      for (let f = 0; f < 300; f++) doc[`f${f}`] = new ObjectId();
      doc['customerId'] = customerId;
      return doc;
    })
  );
  await client.close();
}

describe.skipIf(!UP)('databaseMap router, nested and wide documents', () => {
  let app: TestApp;
  let map: DatabaseMap;

  beforeAll(async () => {
    await seedNested();
    app = await createTestApp('database-map-nested');
    map = await scanned(app, seedConnection(app, { name: 'plain', uri: URI }), NESTED_DB);
  });
  afterAll(async () => {
    app.cleanup();
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(NESTED_DB).dropDatabase();
    await client.close();
  });

  it('verifies an embedded reference by the key above its id', () => {
    const shipped = find(map, 'shipments.customer._id', 'customers._id');
    expect(shipped?.tier).toBe('verified');
    expect(shipped?.evidence?.nameMatch).toBe('exact');
  });

  it('checks a named reference first, however many fields come before it', () => {
    expect(find(map, 'audit.customerId', 'customers._id')?.tier).toBe('verified');
  });

  it('says which collection had more fields that could be references than it checked', () => {
    expect(map.scan?.status).toBe('finished');
    const gap = map.scan?.gaps.find((g) => g.kind === 'fields');
    expect(gap?.collection).toBe('audit');
    expect(gap?.message).toContain('It has 301 fields that could be references');
    expect(map.scan?.gaps.filter((g) => g.kind === 'fields')).toHaveLength(1);
  });
});

/**
 * A database never scanned, which is where a result's Add Relationship makes the first link
 * (2026-09-30). The save needs no scan, and the hints the result reads carry it at once.
 */
describe.skipIf(!UP)('databaseMap router, a database never scanned', () => {
  let app: TestApp;
  let connectionId: string;

  beforeAll(async () => {
    await seed();
    app = await createTestApp('database-map-unscanned');
    connectionId = seedConnection(app, { name: 'plain', uri: URI });
  });
  afterAll(async () => {
    app.cleanup();
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client.close();
  });

  it('adds a relationship, checks it, and hands it to the result as a confirmed hint', async () => {
    const before = await app.caller.databaseMap.getHints({ connectionId, dbName: DB });
    expect(before.relationships).toEqual([]);

    const added = await app.caller.databaseMap.addRelationship({
      connectionId,
      dbName: DB,
      source: { collection: 'orders', path: 'customerId' },
      target: { collection: 'customers', path: '_id' }
    });
    expect(added.verdict).toBe('confirmed');
    expect(added.evidence?.values?.matched).toBeGreaterThan(0);

    const after = await app.caller.databaseMap.getHints({ connectionId, dbName: DB });
    expect(after.relationships).toEqual([
      expect.objectContaining({
        id: added.id,
        source: { collection: 'orders', path: 'customerId' },
        target: { collection: 'customers', path: '_id' },
        shown: 'confirmed'
      })
    ]);
    expect(after.scannedAt).toBeUndefined();
  });

  it('adds a field no document has, and says so in its evidence', async () => {
    const added = await app.caller.databaseMap.addRelationship({
      connectionId,
      dbName: DB,
      source: { collection: 'orders', path: 'cust' },
      target: { collection: 'customers', path: '_id' }
    });
    // What an aggregation's `$project: { cust: '$customerId' }` would hand the result's menu.
    expect(added.evidence?.values).toBeUndefined();
    expect(added.evidence?.presence?.documents).toBe(0);
  });
});

/** "Scan this collection" on a database with no earlier scan reads that collection alone. */
describe.skipIf(!UP)('databaseMap router, one collection of a database never scanned', () => {
  let app: TestApp;
  let connectionId: string;

  beforeAll(async () => {
    await seed();
    app = await createTestApp('database-map-only');
    connectionId = seedConnection(app, { name: 'plain', uri: URI });
  });
  afterAll(async () => {
    app.cleanup();
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client.close();
  });

  it('scans only the collection asked for', async () => {
    await app.caller.databaseMap.startScan({
      connectionId,
      dbName: DB,
      sampleSize: 100,
      only: ['orders']
    });
    let map: DatabaseMap;
    for (;;) {
      map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      if (map.scan && map.scan.status !== 'running') break;
      await Bun.sleep(100);
    }
    expect(map.scan?.progress.collectionsTotal).toBe(1);
    expect(map.scan?.progress.collectionsDone).toBe(1);
    expect(map.relationships.every((r) => r.source.collection === 'orders')).toBe(true);
  });
});

/**
 * The budget, over two scans. A values-only reference found by the first scan is kept by the
 * second, when a wide collection scanned before it leaves no budget to probe it again: a check the
 * budget left undone must not lose what an earlier scan had found.
 */
const BUDGET_DB = 'dbmap_budget';

describe.skipIf(!UP)('databaseMap router, a scan out of budget', () => {
  let app: TestApp;

  beforeAll(async () => {
    const client = new MongoClient(URI);
    await client.connect();
    const db = client.db(BUDGET_DB);
    await db.dropDatabase();
    const customers = ids(40);
    await db.collection('customers').insertMany(customers.map((_id) => ({ _id })));
    await db.collection('sessions').insertMany(customers.map((userId) => ({ userId })));
    await client.close();
    app = await createTestApp('database-map-budget');
  });
  afterAll(async () => {
    app.cleanup();
    const client = new MongoClient(URI);
    await client.connect();
    await client.db(BUDGET_DB).dropDatabase();
    await client.close();
  });

  it('keeps a values-only reference when the budget leaves its check undone', async () => {
    const connectionId = seedConnection(app, { name: 'plain', uri: URI });
    const first = await scanned(app, connectionId, BUDGET_DB);
    const found = find(first, 'sessions.userId', 'customers._id');
    expect(found?.tier).toBe('likely');

    const client = new MongoClient(URI);
    await client.connect();
    await client
      .db(BUDGET_DB)
      .collection('audit')
      .insertMany(
        Array.from({ length: 20 }, () => {
          const doc: Record<string, unknown> = {};
          for (let f = 0; f < 300; f++) doc[`f${f}`] = new ObjectId();
          return doc;
        })
      );
    await client.close();

    const second = await scanned(app, connectionId, BUDGET_DB);
    expect(second.scan?.budget.valuesChecked).toBeGreaterThanOrEqual(1000);
    const kept = find(second, 'sessions.userId', 'customers._id');
    expect(kept?.tier).toBe('likely');
    expect(kept?.evidence?.values).toEqual(found?.evidence?.values);
  });
});
