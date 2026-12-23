import { describe, expect, it } from 'bun:test';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import { createWriteGuard } from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';
import { MongoClient } from 'mongodb';

/*
 * One test per way a query could reach the driver around the proxy. Each one fails against a
 * proxy that hands back an unwrapped handle.
 */

/** A `Db` shaped enough for the proxy, with a `client` the driver really does expose. */
function fakeDb(onWrite?: (options: unknown) => unknown) {
  const writes: Array<{ method: string; options: unknown }> = [];
  const collection = {
    insertOne: (_doc: unknown, options: unknown) => {
      writes.push({ method: 'insertOne', options });
      return onWrite ? onWrite(options) : Promise.resolve({ acknowledged: true });
    },
    deleteMany: (_filter: unknown, options: unknown) => {
      writes.push({ method: 'deleteMany', options });
      return onWrite ? onWrite(options) : Promise.resolve({ deletedCount: 1 });
    },
    find: () => ({
      next: async () => null,
      toArray: async () => [],
      clone: () => ({ explain: async () => ({ queryPlanner: {} }) })
    })
  };
  const db = {
    databaseName: 'shop',
    collection: () => collection,
    // The real driver's `Db` carries this: mongodb 7.6.0 declares `readonly client: MongoClient`,
    // and the proxy must not hand it straight back.
    client: { db: () => ({ databaseName: 'shop', collection: () => collection }) },
    s: { client: {} }
  };
  return { db, writes };
}

describe('a query cannot reach the driver around the proxy', () => {
  it('refuses db.client', () => {
    const { db } = fakeDb();
    const { proxy } = createDbProxy(db as never);

    expect(() => (proxy as unknown as { client: unknown }).client).toThrow(/db.client/);
  });

  it('refuses db.s, which reaches the same client through the driver internals', () => {
    const { db } = fakeDb();
    const { proxy } = createDbProxy(db as never);

    expect(() => (proxy as unknown as { s: unknown }).s).toThrow(/db.s/);
  });

  it('refuses it with no write protection configured, not only under it', () => {
    // The refusal must not depend on write protection: a boundary that appears only under one
    // setting is a defect.
    const { db } = fakeDb();
    const { proxy } = createDbProxy(db as never);

    expect(() => (proxy as unknown as { client: unknown }).client).toThrow();
  });

  it('still resolves an ordinary collection shorthand', () => {
    const { db } = fakeDb();
    const { proxy } = createDbProxy(db as never);

    expect((proxy as unknown as { orders: { find: unknown } }).orders.find).toBeInstanceOf(
      Function
    );
  });
});

describe('a write the guard permits is still cancellable and tracked', () => {
  const protectingAnotherDb = () =>
    createWriteGuard({
      connectionName: 'Sample',
      dbName: 'shop',
      writeProtection: { enabled: true, protectedDatabases: ['prod'] }
    });

  it('injects the abort signal into a permitted destructive write', async () => {
    const { db, writes } = fakeDb();
    const controller = new AbortController();
    const { proxy } = createDbProxy(db as never, controller.signal, {
      writeGuard: protectingAnotherDb()
    });

    await (proxy as never as { collection: (n: string) => { deleteMany: (f: unknown) => unknown } })
      .collection('orders')
      .deleteMany({});

    expect(writes).toHaveLength(1);
    expect((writes[0]!.options as { signal?: unknown }).signal).toBe(controller.signal);
  });

  it('waits for a permitted write the user never awaited', async () => {
    let finish: ((value: unknown) => void) | undefined;
    let completed = false;
    const { db } = fakeDb(
      () =>
        new Promise((resolve) => {
          finish = (value) => {
            completed = true;
            resolve(value);
          };
        })
    );
    const { proxy, settlePending } = createDbProxy(db as never, new AbortController().signal, {
      writeGuard: protectingAnotherDb()
    });

    (proxy as never as { collection: (n: string) => { deleteMany: (f: unknown) => unknown } })
      .collection('orders')
      .deleteMany({});

    // Whether `settlePending` resolves before the write does is the whole question. A permitted
    // write must be in `pending`, or settlement returns at once while the delete is in flight.
    let settledEarly = false;
    const settled = settlePending().then(() => {
      settledEarly = !completed;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settledEarly).toBe(false);

    finish?.({ deletedCount: 1 });
    await settled;
    expect(completed).toBe(true);
    expect(settledEarly).toBe(false);
  });

  it('still refuses a write the guard does not permit', () => {
    const { db, writes } = fakeDb();
    const { proxy } = createDbProxy(db as never, new AbortController().signal, {
      writeGuard: createWriteGuard({
        connectionName: 'Sample',
        dbName: 'shop',
        writeProtection: { enabled: true, protectedDatabases: ['shop'] }
      })
    });

    expect(() =>
      (proxy as never as { collection: (n: string) => { deleteMany: (f: unknown) => unknown } })
        .collection('orders')
        .deleteMany({})
    ).toThrow();
    expect(writes).toHaveLength(0);
  });
});

describe('every proxy boundary refuses the same escape', () => {
  /*
   * Against the REAL driver, because a hand-written fixture hides these routes. `Collection`
   * assigns `this.client = db.client` and keeps the unwrapped `Db` at `this.s.db`, and
   * `AbstractCursor` declares `get client()`, so each is a route around the proxy.
   *
   * This client is never connected. Taking a handle issues no database call.
   */
  const realDbProxy = () => {
    const client = new MongoClient('mongodb://127.0.0.1:1');
    const { proxy } = createDbProxy(client.db('shop'), new AbortController().signal, {
      writeGuard: createWriteGuard({
        connectionName: 'Sample',
        dbName: 'shop',
        writeProtection: { enabled: true, protectedDatabases: ['shop'] }
      })
    });
    return { client, proxy: proxy as unknown as Record<string, any> };
  };

  it('refuses db.client on a real Db', () => {
    const { proxy } = realDbProxy();
    expect(() => proxy['client']).toThrow(/db.client/);
  });

  it('refuses collection.client, which is the same MongoClient', () => {
    const { proxy } = realDbProxy();
    const collection = proxy['collection']('orders');
    expect(() => collection.client).toThrow(/not available inside a query/);
  });

  it('refuses collection.s, which holds the unwrapped Db', () => {
    const { proxy } = realDbProxy();
    const collection = proxy['collection']('orders');
    expect(() => collection.s).toThrow(/not available inside a query/);
  });

  it('refuses cursor.client', () => {
    const { proxy } = realDbProxy();
    const cursor = proxy['collection']('orders').find({});
    expect(() => cursor.client).toThrow(/not available inside a query/);
  });

  it('refuses db.admin().s, which holds the unwrapped Db', () => {
    // `admin()` is allowed here because `shop` is not protected; its handle must still not open.
    const client = new MongoClient('mongodb://127.0.0.1:1');
    const { proxy } = createDbProxy(client.db('shop'), new AbortController().signal, {
      writeGuard: createWriteGuard({
        connectionName: 'Sample',
        dbName: 'shop',
        writeProtection: { enabled: true, protectedDatabases: ['warehouse'] }
      })
    });
    const admin = (proxy as unknown as { admin(): Record<string, unknown> }).admin();
    expect(() => admin['s']).toThrow(/db.admin\(\).s is not available inside a query/);
  });

  describe('a cursor or change stream the proxy does not wrap', () => {
    /** Each hands out a raw `Db` or `Collection` in driver 7.9. */
    const HANDLES: Array<[string, (db: Record<string, any>) => Record<string, any>, string]> = [
      ['db.runCursorCommand()', (db) => db['runCursorCommand']({ find: 'orders' }), 'db'],
      ['db.listCollections()', (db) => db['listCollections'](), 'parent'],
      ['db.watch()', (db) => db['watch'](), 'parent'],
      ['collection.listIndexes()', (db) => db['collection']('orders').listIndexes(), 'parent'],
      ['collection.watch()', (db) => db['collection']('orders').watch(), 'parent'],
      ['a chained call on such a cursor', (db) => db['listCollections']().batchSize(10), 'parent'],
      ['a clone of such a cursor', (db) => db['listCollections']().clone(), 'parent']
    ];

    for (const [label, open, field] of HANDLES) {
      it(`refuses ${field} and client on ${label}`, () => {
        const { proxy } = realDbProxy();
        const handle = open(proxy);
        expect(() => handle[field]).toThrow(/not available inside a query/);
        expect(() => handle['client']).toThrow(/not available inside a query/);
      });
    }

    it('wraps a Collection a Db method resolves to', async () => {
      const client = new MongoClient('mongodb://127.0.0.1:1');
      const raw = client.db('shop');
      const orders = raw.collection('orders');
      // Stands in for the server's answer: the driver resolves both to real `Collection` objects.
      Object.assign(raw, {
        createCollection: async () => orders,
        collections: async () => [orders]
      });
      const { proxy } = createDbProxy(raw, new AbortController().signal, {});
      const made = await (proxy as any).createCollection('orders');
      const [listed] = await (proxy as any).collections();
      for (const collection of [made, listed]) {
        expect(() => collection.s).toThrow(/not available inside a query/);
        expect(collection.collectionName).toBe('orders');
      }
    });

    it('wraps the Collection a guarded rename resolves to', async () => {
      const client = new MongoClient('mongodb://127.0.0.1:1');
      const raw = client.db('shop');
      const renamed = raw.collection('archive');
      const orders = raw.collection('orders');
      Object.assign(orders, { rename: async () => renamed });
      Object.assign(raw, { collection: () => orders });
      const { proxy } = createDbProxy(raw, new AbortController().signal, {
        writeGuard: createWriteGuard({
          connectionName: 'Sample',
          dbName: 'shop',
          writeProtection: { enabled: true, protectedDatabases: ['warehouse'] }
        })
      });
      const result = await (proxy as any).collection('orders').rename('archive');
      expect(() => result.s).toThrow(/not available inside a query/);
      expect(result.collectionName).toBe('archive');
    });

    it('leaves such a cursor usable', () => {
      const { proxy } = realDbProxy();
      const cursor = proxy['listCollections']();
      expect(typeof cursor.toArray).toBe('function');
      expect(cursor.batchSize(5)).toBe(cursor);
      expect(typeof cursor[Symbol.asyncIterator]).toBe('function');
    });
  });

  it('leaves the ordinary collection and cursor surface working', () => {
    const { proxy } = realDbProxy();
    const collection = proxy['collection']('orders');
    expect(collection.collectionName).toBe('orders');
    expect(typeof collection.find).toBe('function');
    expect(typeof proxy['collection']('orders').find({}).toArray).toBe('function');
  });
});

describe('the proxy does not break the driver it wraps', () => {
  /*
   * Against the real driver: a hand-written object with no getters, no `resolveOptions` and no
   * cursor registry cannot show these cases.
   *
   * A proxy `get` that returns a driver method UNBOUND leaves `this` to the call site. Then
   * `db.listCollections()` runs the driver's body with `this` set to the proxy, the driver reads
   * `this.s`, and the refusal fires from inside the driver on a query that does nothing wrong.
   */
  const realProxy = () => {
    const client = new MongoClient('mongodb://127.0.0.1:1');
    const { proxy } = createDbProxy(client.db('shop'), new AbortController().signal);
    return proxy as unknown as Record<string, any>;
  };

  const refusedByUs = (call: () => any): boolean => {
    try {
      const result = call();
      // These never connect. Swallow the connection rejection; only our own refusal counts.
      if (result && typeof result.toArray === 'function') result.toArray().catch(() => {});
      else if (result && typeof result.catch === 'function') result.catch(() => {});
      return false;
    } catch (err) {
      return /not available inside a query/.test((err as Error).message);
    }
  };

  it('leaves the database methods a query can call', () => {
    const db = realProxy();
    const broken = (
      ['listCollections', 'watch', 'stats', 'collections', 'profilingLevel'] as const
    ).filter((name) => refusedByUs(() => db[name]()));

    expect(broken).toEqual([]);
  });

  it('leaves the collection methods a query can call', () => {
    const db = realProxy();
    const broken = (
      ['listIndexes', 'indexes', 'count', 'indexInformation', 'watch'] as const
    ).filter((name) => refusedByUs(() => db['collection']('users')[name]()));

    expect(broken).toEqual([]);
  });

  it('leaves the driver getters readable', () => {
    const db = realProxy();
    expect(db['databaseName']).toBe('shop');
    expect(db['collection']('users').collectionName).toBe('users');
  });

  it('refuses the escape on a CLONED cursor too', () => {
    // `clone()` answers a new cursor, which must be wrapped again: otherwise
    // `find({}).clone().client` hands back the real MongoClient. The explain path uses `clone()`.
    const db = realProxy();
    const cursor = db['collection']('users').find({});

    expect(() => cursor.clone().client).toThrow(/not available inside a query/);
  });

  it('keeps a cloned cursor chainable and observed', () => {
    const db = realProxy();
    const clone = db['collection']('users').find({}).clone();

    expect(typeof clone.limit).toBe('function');
    expect(typeof clone.toArray).toBe('function');
  });
});
