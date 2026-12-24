import { describe, expect, it } from 'bun:test';
import { checkWriteProtection, type WriteProtectionInput } from '@shared/writeProtection';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import {
  createWriteGuard,
  WriteProtectionError
} from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';

/**
 * The adversarial half of write protection.
 *
 * `detectDestructiveOperations` matches the SOURCE TEXT against a list of regular expressions,
 * which is a good warning and a bad boundary: the text of a program is not the program. Each
 * `passes the text scan` case below is a spelling that reaches the driver with the scan seeing
 * nothing — and each is paired with the proxy refusing it, which is the whole point of moving
 * enforcement to `writeGuard.ts`.
 *
 * The scan is asserted too, not assumed. A case claiming "the regex misses this" is worth
 * nothing if the regex actually catches it: the pairing is what makes these contract tests
 * rather than two independent opinions.
 */

const PROTECT_ALL: WriteProtectionInput = { enabled: true };

/** A `Db` stand-in that records what the driver was actually asked to do. */
function fakeDb(): { db: any; calls: string[] } {
  const calls: string[] = [];
  const collection = (name: string) =>
    new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'then') return undefined;
          return (...args: unknown[]) => {
            calls.push(`${name}.${prop}(${args.length})`);
            return prop === 'find' || prop === 'aggregate' ? { toArray: async () => [] } : {};
          };
        }
      }
    );

  const db: any = {
    collection: (name: string) => collection(name),
    command: (doc: unknown) => {
      calls.push(`command:${Object.keys(doc as object)[0]}`);
      return {};
    },
    dropDatabase: () => {
      calls.push('dropDatabase');
      return {};
    },
    dropCollection: (name: string) => {
      calls.push(`dropCollection:${name}`);
      return {};
    },
    admin: () => {
      calls.push('admin');
      return { command: () => ({}) };
    }
  };
  return { db, calls };
}

function protectedProxy(writeProtection: WriteProtectionInput = PROTECT_ALL) {
  const { db, calls } = fakeDb();
  const { proxy } = createDbProxy(db, undefined, {
    writeGuard: createWriteGuard({
      connectionName: 'prod',
      writeProtection,
      dbName: 'shop'
    })
  });
  return { proxy: proxy as any, calls };
}

describe('the text scan misses these, and the proxy does not', () => {
  it('bracket notation', () => {
    const code = "db.orders['deleteMany']({})";
    expect(checkWriteProtection(PROTECT_ALL, 'shop', code)).toEqual([]);

    const { proxy, calls } = protectedProxy();
    expect(() => proxy.orders['deleteMany']({})).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('a method name computed at runtime', () => {
    const code = "const c = db.orders; const f = 'dro' + 'p'; c[f]()";
    expect(checkWriteProtection(PROTECT_ALL, 'shop', code)).toEqual([]);

    const { proxy, calls } = protectedProxy();
    const c = proxy.orders;
    const f = `dro${'p'}`;
    expect(() => c[f]()).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('a raw command document that never names a destructive method', () => {
    const code = "db.command({ drop: 'orders' })";
    expect(checkWriteProtection(PROTECT_ALL, 'shop', code)).toEqual([]);

    const { proxy, calls } = protectedProxy();
    expect(() => proxy.command({ drop: 'orders' })).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('a collection reached by the shell shorthand, on a collection-scoped protection', () => {
    // `extractCollectionNames` only sees `db.collection('name')`, so the shorthand yields no name
    // to match. A collection-scoped protection must still engage.
    const scoped: WriteProtectionInput = { enabled: true, protectedCollections: ['orders'] };
    expect(checkWriteProtection(scoped, 'shop', 'db.orders.deleteMany({})')).toEqual([]);

    const { proxy, calls } = protectedProxy(scoped);
    expect(() => proxy.orders.deleteMany({})).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('an aggregation whose $out stage the code assembled at runtime', () => {
    const stage = { [`$${'out'}`]: 'copy' };
    const { proxy, calls } = protectedProxy();
    expect(() => proxy.orders.aggregate([{ $match: {} }, stage])).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });
});

describe('the proxy refuses every destructive shape', () => {
  const cases: Array<[string, (proxy: any) => unknown]> = [
    ['insertOne', (p) => p.orders.insertOne({})],
    ['insertMany', (p) => p.orders.insertMany([{}])],
    ['updateOne', (p) => p.orders.updateOne({}, {})],
    ['updateMany', (p) => p.orders.updateMany({}, {})],
    ['replaceOne', (p) => p.orders.replaceOne({}, {})],
    ['deleteOne', (p) => p.orders.deleteOne({})],
    ['deleteMany', (p) => p.orders.deleteMany({})],
    ['findOneAndUpdate', (p) => p.orders.findOneAndUpdate({}, {})],
    ['findOneAndDelete', (p) => p.orders.findOneAndDelete({})],
    ['bulkWrite', (p) => p.orders.bulkWrite([])],
    ['initializeOrderedBulkOp', (p) => p.orders.initializeOrderedBulkOp()],
    ['drop', (p) => p.orders.drop()],
    ['rename', (p) => p.orders.rename('other')],
    ['createIndex', (p) => p.orders.createIndex({ a: 1 })],
    ['dropIndex', (p) => p.orders.dropIndex('a_1')],
    ['db.dropDatabase', (p) => p.dropDatabase()],
    ['db.dropCollection', (p) => p.dropCollection('orders')],
    ['db.admin', (p) => p.admin()]
  ];

  for (const [label, run] of cases) {
    it(`refuses ${label}`, () => {
      const { proxy, calls } = protectedProxy();
      expect(() => run(proxy)).toThrow(WriteProtectionError);
      expect(calls).toEqual([]);
    });
  }

  it('names the operation and the target in the message', () => {
    const { proxy } = protectedProxy();
    let message = '';
    try {
      proxy.collection('orders').deleteMany({});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('deleteMany');
    expect(message).toContain('shop.orders');
    expect(message).toContain('prod');
  });
});

describe('the proxy lets reads through', () => {
  it('allows find, aggregate without a write stage, and a read command', async () => {
    const { proxy, calls } = protectedProxy();

    await proxy.orders.find({}).toArray();
    proxy.orders.aggregate([{ $match: {} }, { $group: { _id: null } }]);
    proxy.command({ ping: 1 });
    proxy.command({ collStats: 'orders' });

    expect(calls).toEqual([
      'orders.find(1)',
      'orders.aggregate(1)',
      'command:ping',
      'command:collStats'
    ]);
  });

  it('refuses a command it does not recognise, rather than guessing it is a read', () => {
    // The allowlist direction: `db.command` forwards anything to the server, so a blocklist
    // would only ever list the destructive commands somebody thought of.
    const { proxy } = protectedProxy();
    expect(() => proxy.command({ someNewCommandNobodyListed: 1 })).toThrow(WriteProtectionError);
  });

  it('refuses a raw aggregate command carrying $out', () => {
    const { proxy } = protectedProxy();
    expect(() =>
      proxy.command({ aggregate: 'orders', pipeline: [{ $out: 'copy' }], cursor: {} })
    ).toThrow(WriteProtectionError);
  });
});

describe('the guard is absent when it should be', () => {
  it('is undefined for an unprotected connection', () => {
    expect(
      createWriteGuard({ connectionName: 'dev', writeProtection: undefined, dbName: 'shop' })
    ).toBeUndefined();
    expect(
      createWriteGuard({
        connectionName: 'dev',
        writeProtection: { enabled: false },
        dbName: 'shop'
      })
    ).toBeUndefined();
  });

  it('is undefined once the user has confirmed', () => {
    expect(
      createWriteGuard({
        connectionName: 'prod',
        writeProtection: PROTECT_ALL,
        dbName: 'shop',
        bypass: true
      })
    ).toBeUndefined();
  });

  it('lets a write through on a database outside the protected list', () => {
    const scoped: WriteProtectionInput = { enabled: true, protectedDatabases: ['prod-db'] };
    const { db, calls } = fakeDb();
    const { proxy } = createDbProxy(db, undefined, {
      writeGuard: createWriteGuard({
        connectionName: 'prod',
        writeProtection: scoped,
        dbName: 'scratch'
      })
    });
    (proxy as any).orders.deleteMany({});
    expect(calls).toEqual(['orders.deleteMany(1)']);
  });

  it('lets a write through on a collection outside the protected list', () => {
    const scoped: WriteProtectionInput = { enabled: true, protectedCollections: ['orders'] };
    const { proxy, calls } = protectedProxy(scoped);
    proxy.audit.insertOne({});
    expect(calls).toEqual(['audit.insertOne(1)']);
  });
});

/**
 * Ways to write that never call a destructive method on a protected collection, so neither the
 * text scan nor the method blocklist can see them: a database-level pipeline, a write stage
 * naming its own destination, a stage appended to a cursor after the pipeline was read, and a
 * second database reached through `getSiblingDB`.
 */
describe('write paths that used to go around the guard', () => {
  /** A `Db` stand-in rich enough for the database-level surface. */
  function fakeDbWithAggregate() {
    const calls: string[] = [];
    const cursor = {
      out(name: string) {
        calls.push(`cursor.out:${name}`);
        return this;
      },
      addStage(stage: unknown) {
        calls.push(`cursor.addStage:${Object.keys(stage as object)[0]}`);
        return this;
      },
      async toArray() {
        return [];
      }
    };
    const collection = (name: string) => ({
      aggregate: (pipeline: unknown) => {
        calls.push(`${name}.aggregate(${(pipeline as unknown[]).length})`);
        return cursor;
      },
      deleteMany: (...args: unknown[]) => {
        calls.push(`${name}.deleteMany(${args.length})`);
        return {};
      }
    });
    const db: any = {
      databaseName: 'shop',
      collection: (name: string) => collection(name),
      aggregate: (pipeline: unknown) => {
        calls.push(`db.aggregate(${(pipeline as unknown[]).length})`);
        return cursor;
      },
      command: (doc: unknown) => {
        calls.push(`command:${Object.keys(doc as object)[0]}`);
        return {};
      },
      admin: () => ({ command: () => ({}) })
    };
    return { db, calls };
  }

  function guardedProxy(
    writeProtection: WriteProtectionInput = PROTECT_ALL,
    dbName = 'shop',
    openSiblingDb?: (name: string) => any
  ) {
    const { db, calls } = fakeDbWithAggregate();
    const { proxy, getObservations, isUserLimited } = createDbProxy(db, undefined, {
      writeGuard: createWriteGuard({ connectionName: 'prod', writeProtection, dbName }),
      openSiblingDb
    });
    return { proxy: proxy as any, calls, getObservations, isUserLimited };
  }

  it('refuses a $out in a DATABASE-level pipeline, which reached the driver untouched', () => {
    const { proxy, calls } = guardedProxy();
    expect(() => proxy.aggregate([{ $documents: [{ a: 1 }] }, { $out: 'archive' }])).toThrow(
      WriteProtectionError
    );
    expect(calls).toEqual([]);
  });

  it('still runs a read-only database-level pipeline', () => {
    const { proxy, calls } = guardedProxy();
    proxy.aggregate([{ $documents: [{ a: 1 }] }]);
    expect(calls).toEqual(['db.aggregate(1)']);
  });

  it('refuses $out into a PROTECTED collection read from an unprotected one', () => {
    // The source is `public` and only `ledger` is protected. A check that asked about the source
    // alone would let this write.
    const scoped: WriteProtectionInput = { enabled: true, protectedCollections: ['ledger'] };
    const { proxy, calls } = guardedProxy(scoped);
    expect(() => proxy.public.aggregate([{ $match: {} }, { $out: 'ledger' }])).toThrow(
      WriteProtectionError
    );
    expect(calls).toEqual([]);
  });

  it('refuses $merge into a protected collection in ANOTHER database', () => {
    const scoped: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };
    const { proxy } = guardedProxy(scoped, 'shop');
    expect(() =>
      proxy.public.aggregate([{ $merge: { into: { db: 'warehouse', coll: 'facts' } } }])
    ).toThrow(WriteProtectionError);
  });

  it('allows $out to an unprotected collection when nothing in scope is touched', () => {
    const scoped: WriteProtectionInput = { enabled: true, protectedCollections: ['ledger'] };
    const { proxy, calls } = guardedProxy(scoped);
    proxy.public.aggregate([{ $match: {} }, { $out: 'scratch' }]);
    expect(calls).toEqual(['public.aggregate(2)']);
  });

  it('refuses .out() appended to an aggregation CURSOR after the pipeline was read', () => {
    const { proxy, calls } = guardedProxy();
    const cursor = proxy.orders.aggregate([{ $match: {} }]);
    expect(() => cursor.out('archive')).toThrow(WriteProtectionError);
    expect(calls).toEqual(['orders.aggregate(1)']);
  });

  it('refuses a $merge appended through .addStage()', () => {
    const { proxy } = guardedProxy();
    const cursor = proxy.orders.aggregate([{ $match: {} }]);
    expect(() => cursor.addStage({ $merge: { into: 'target' } })).toThrow(WriteProtectionError);
  });

  it('lets .addStage() through for a read stage', () => {
    const { proxy, calls } = guardedProxy();
    proxy.orders.aggregate([{ $match: {} }]).addStage({ $sort: { _id: 1 } });
    expect(calls).toEqual(['orders.aggregate(1)', 'cursor.addStage:$sort']);
  });

  it('refuses db.runCommand — the same door as db.command, under a shell name', () => {
    const { proxy, calls } = guardedProxy();
    expect(() => proxy.runCommand({ drop: 'orders' })).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('lets db.runCommand through for a known read', () => {
    const { proxy, calls } = guardedProxy();
    proxy.runCommand({ ping: 1 });
    expect(calls).toEqual(['command:ping']);
  });

  it('refuses db.adminCommand, on the same reasoning as db.admin()', () => {
    const { proxy } = guardedProxy();
    expect(() => proxy.adminCommand({ shutdown: 1 })).toThrow(WriteProtectionError);
  });

  it('gives db.getSiblingDB its OWN guard rather than a way around this one', () => {
    // Protection covers `warehouse`, the tab is on `shop`. One hop must not be a bypass.
    const scoped: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };
    const sibling = fakeDbWithAggregate();
    const { proxy } = guardedProxy(scoped, 'shop', () => sibling.db);
    expect(() => proxy.getSiblingDB('warehouse').facts.deleteMany({})).toThrow(
      WriteProtectionError
    );
    expect(sibling.calls).toEqual([]);
  });

  it('lets a sibling write through when that database is not protected', () => {
    const scoped: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };
    const sibling = fakeDbWithAggregate();
    const { proxy } = guardedProxy(scoped, 'shop', () => sibling.db);
    proxy.getSiblingDB('scratch').facts.deleteMany({});
    expect(sibling.calls).toEqual(['facts.deleteMany(1)']);
  });

  it('folds a sibling database into the SAME observations', () => {
    const sibling = fakeDbWithAggregate();
    const { proxy, getObservations, isUserLimited } = guardedProxy(
      { enabled: true, protectedDatabases: ['nothing-here'] },
      'shop',
      () => sibling.db
    );
    const cursor = proxy.getSiblingDB('other').facts.aggregate([{ $limit: 5 }, { $merge: 'x' }]);
    // Answered by the parent, or the result cap and the auto-explain suppression would both
    // answer for the wrong database.
    expect(isUserLimited(cursor)).toBe(true);
    expect(getObservations().hasWriteStage).toBe(true);
  });

  it('throws a clear error when getSiblingDB has no way to open one', () => {
    const { proxy } = guardedProxy(PROTECT_ALL, 'shop', undefined);
    expect(() => proxy.getSiblingDB('other')).toThrow(/not available/);
  });
});

describe('db.setProfilingLevel', () => {
  it('is refused under protection, because it changes the profiler of the database', () => {
    const calls: unknown[] = [];
    const db = {
      setProfilingLevel: (level: unknown) => {
        calls.push(level);
        return level;
      }
    };
    const { proxy } = createDbProxy(db as any, undefined, {
      writeGuard: createWriteGuard({
        connectionName: 'prod',
        writeProtection: PROTECT_ALL,
        dbName: 'shop'
      })
    });
    expect(() => (proxy as any).setProfilingLevel(2)).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('runs on an unprotected database', () => {
    const calls: unknown[] = [];
    const db = {
      setProfilingLevel: (level: unknown) => {
        calls.push(level);
        return level;
      }
    };
    const { proxy } = createDbProxy(db as any, undefined, {
      writeGuard: createWriteGuard({
        connectionName: 'prod',
        writeProtection: { enabled: true, protectedDatabases: ['other'] },
        dbName: 'shop'
      })
    });
    expect((proxy as any).setProfilingLevel(1)).toBe(1);
    expect(calls).toEqual([1]);
  });
});

describe('a collection hands back its guarded db', () => {
  it('db.<collection>.db is the wrapped Db, not the raw one', () => {
    const { proxy, calls } = protectedProxy();
    expect(proxy.orders.db).toBe(proxy);
    expect(() => proxy.orders.db.collection('orders').deleteMany({})).toThrow(WriteProtectionError);
    expect(() => proxy.orders.db.dropDatabase()).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });
});

describe('a database-wide method under a collection-scoped protection', () => {
  const SCOPED: WriteProtectionInput = { enabled: true, protectedCollections: ['orders'] };

  function scopedProxy() {
    const calls: string[] = [];
    const db = {
      setProfilingLevel: (level: unknown) => calls.push(`setProfilingLevel:${String(level)}`),
      removeUser: (name: unknown) => calls.push(`removeUser:${String(name)}`),
      dropCollection: (name: unknown) => calls.push(`dropCollection:${String(name)}`)
    };
    const { proxy } = createDbProxy(db as any, undefined, {
      writeGuard: createWriteGuard({
        connectionName: 'prod',
        writeProtection: SCOPED,
        dbName: 'shop'
      })
    });
    return { proxy: proxy as any, calls };
  }

  it('refuses setProfilingLevel, whose argument is a level and not a collection', () => {
    const { proxy, calls } = scopedProxy();
    expect(() => proxy.setProfilingLevel('all')).toThrow(WriteProtectionError);
    expect(() => proxy.setProfilingLevel('all')).toThrow('on "shop".');
    expect(calls).toEqual([]);
  });

  it('refuses removeUser, whose argument is a user name', () => {
    const { proxy, calls } = scopedProxy();
    expect(() => proxy.removeUser('orders_reader')).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('still reads the collection a dropCollection names', () => {
    const { proxy, calls } = scopedProxy();
    expect(() => proxy.dropCollection('orders')).toThrow(WriteProtectionError);
    proxy.dropCollection('scratch');
    expect(calls).toEqual(['dropCollection:scratch']);
  });
});

describe('a raw command that writes into another database', () => {
  // Only `warehouse` is protected, and the tab is on `shop`, which is not.
  const WAREHOUSE: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };

  function crossProxy() {
    const calls: string[] = [];
    const commandDb = (dbName: string): any => ({
      databaseName: dbName,
      command: (doc: unknown) => {
        calls.push(`${dbName}:${Object.keys(doc as object)[0]}`);
        return {};
      },
      admin: () => ({
        command: (doc: unknown) => {
          calls.push(`admin:${Object.keys(doc as object)[0]}`);
          return {};
        }
      })
    });
    const { proxy } = createDbProxy(commandDb('shop'), undefined, {
      writeGuard: createWriteGuard({
        connectionName: 'prod',
        writeProtection: WAREHOUSE,
        dbName: 'shop'
      }),
      openSiblingDb: commandDb
    });
    return { proxy: proxy as any, calls };
  }

  const outTo = (into: unknown) => ({
    aggregate: 'orders',
    pipeline: [{ $match: {} }, { $out: into }],
    cursor: {}
  });

  it.each([
    ['$out into { db, coll }', outTo({ db: 'warehouse', coll: 'facts' })],
    [
      '$merge into { db, coll }',
      {
        aggregate: 1,
        pipeline: [{ $merge: { into: { db: 'warehouse', coll: 'facts' } } }],
        cursor: {}
      }
    ],
    ['$out with a database and no collection', outTo({ db: 'warehouse' })],
    ['an explained aggregate', { explain: outTo({ db: 'warehouse', coll: 'facts' }) }],
    [
      'mapReduce with out.db',
      { mapReduce: 'orders', map: 'f', reduce: 'g', out: { replace: 'facts', db: 'warehouse' } }
    ]
  ])('refuses %s through db.command and db.runCommand', (_label, doc) => {
    const { proxy, calls } = crossProxy();
    expect(() => proxy.command(doc)).toThrow(WriteProtectionError);
    expect(() => proxy.runCommand(doc)).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('names the protected destination in the message', () => {
    const { proxy } = crossProxy();
    expect(() => proxy.command(outTo({ db: 'warehouse', coll: 'facts' }))).toThrow(
      'on "warehouse.facts"'
    );
  });

  it.each([
    ['renameCollection into it', { renameCollection: 'shop.a', to: 'warehouse.b' }],
    ['renameCollection out of it', { renameCollection: 'warehouse.a', to: 'shop.b' }],
    [
      'renameCollection with dropTarget',
      { renameCollection: 'warehouse.a', to: 'warehouse.b', dropTarget: true }
    ],
    ['applyOps', { applyOps: [{ op: 'i', ns: 'warehouse.facts', o: { _id: 1 } }] }],
    ['applyOps it cannot read', { applyOps: 'not a list' }],
    [
      'bulkWrite',
      { bulkWrite: 1, ops: [{ insert: 0, document: {} }], nsInfo: [{ ns: 'warehouse.facts' }] }
    ],
    ['cloneCollection', { cloneCollection: 'warehouse.facts', from: 'elsewhere' }]
  ])('refuses %s from the admin database, by every route to it', (_label, doc) => {
    const { proxy, calls } = crossProxy();
    expect(() => proxy.adminCommand(doc)).toThrow(WriteProtectionError);
    expect(() => proxy.admin().command(doc)).toThrow(WriteProtectionError);
    expect(() => proxy.getSiblingDB('admin').command(doc)).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it.each([
    ['copydb', { copydb: 1, fromdb: 'shop', todb: 'warehouse' }],
    ['clone', { clone: 'elsewhere:27017' }],
    ['cloneCollection', { cloneCollection: 'shop.facts', from: 'elsewhere' }]
  ])('refuses an explained %s, whose targets it does not read', (_label, inner) => {
    // `explain` passes the first checks, so the inner command is judged by its write targets.
    const { proxy, calls } = crossProxy();
    expect(() => proxy.command({ explain: inner })).toThrow('which can write to any database');
    expect(calls).toEqual([]);
  });

  it('lets the same commands through when no protected database is named', () => {
    const { proxy, calls } = crossProxy();
    proxy.command(outTo({ db: 'scratch', coll: 'facts' }));
    proxy.command({ mapReduce: 'orders', map: 'f', reduce: 'g', out: { inline: 1 } });
    proxy.adminCommand({ renameCollection: 'shop.a', to: 'shop.b' });
    proxy.admin().command({ applyOps: [{ op: 'i', ns: 'shop.facts', o: { _id: 1 } }] });
    proxy.getSiblingDB('admin').command({ listDatabases: 1 });
    expect(calls).toEqual([
      'shop:aggregate',
      'shop:mapReduce',
      'admin:renameCollection',
      'admin:applyOps',
      'admin:listDatabases'
    ]);
  });
});
