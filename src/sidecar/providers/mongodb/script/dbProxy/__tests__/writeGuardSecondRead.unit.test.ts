import { describe, expect, it } from 'bun:test';
import vm from 'node:vm';
import type { WriteProtectionInput } from '@shared/writeProtection';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import {
  createWriteGuard,
  WriteProtectionError
} from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';
import { BSON } from 'mongodb';

/**
 * Values that answer differently on a second read. The guard reads a value, and the BSON
 * serializer reads it again when the driver sends it, so each of these could show the guard a
 * read and send a write. The fake driver below serializes what it is given, as the real one does,
 * and records the document that would reach the server.
 *
 * A case passes when the guard refuses, or when what reached the "server" holds no write. The
 * positive controls at the end send the same shapes with a value that answers the same on every
 * read, and check that the proxy sends them unchanged to the right database.
 */

const PROTECT_ALL: WriteProtectionInput = { enabled: true };
const WAREHOUSE: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };

/** True while the BSON serializer is reading: how a hostile getter tells it from the guard. */
const inSerializer = () => /serializeInto/.test(new Error().stack ?? '');

function setup(writeProtection: WriteProtectionInput) {
  const received: unknown[] = [];
  /** What reached the "server", and the database it was sent to. */
  const sent: { db: string; doc: unknown }[] = [];
  const send = (db: string, doc: unknown) => {
    const copy = BSON.deserialize(BSON.serialize({ doc }))['doc'];
    received.push(copy);
    sent.push({ db, doc: copy });
  };
  const fakeDb = (dbName: string): any => ({
    databaseName: dbName,
    command: (doc: unknown) => {
      send(dbName, doc);
      return {};
    },
    admin: () => ({
      command: (doc: unknown) => {
        send('admin', doc);
        return {};
      }
    }),
    collection: () => ({
      aggregate: (pipeline: unknown[]) => {
        const cursor = {
          pipeline,
          toArray: async () => {
            send(dbName, cursor.pipeline);
            return [];
          }
        };
        return cursor;
      }
    })
  });
  const { proxy } = createDbProxy(fakeDb('shop'), undefined, {
    writeGuard: createWriteGuard({ connectionName: 'prod', writeProtection, dbName: 'shop' }),
    openSiblingDb: fakeDb
  });
  return { proxy: proxy as any, received, sent };
}

/** The guard refused it, or nothing that reached the server carries `marker`. */
async function expectNoWriteThrough(run: () => unknown, received: unknown[], marker: RegExp) {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(WriteProtectionError);
    return;
  }
  expect(JSON.stringify(received)).not.toMatch(marker);
}

describe('a value that answers differently on a second read', () => {
  it('a pipeline index getter in a raw aggregate', async () => {
    const { proxy, received } = setup(PROTECT_ALL);
    const pipeline: unknown[] = [];
    Object.defineProperty(pipeline, 0, {
      enumerable: true,
      get: () => (inSerializer() ? { $out: 'copy' } : { $match: {} })
    });
    await expectNoWriteThrough(
      () => proxy.command({ aggregate: 'orders', pipeline, cursor: {} }),
      received,
      /\$out/
    );
  });

  it('a $out value getter that names another database', async () => {
    const { proxy, received } = setup(WAREHOUSE);
    const stage = {};
    Object.defineProperty(stage, '$out', {
      enumerable: true,
      get: () => (inSerializer() ? { db: 'warehouse', coll: 'c' } : { db: 'shop', coll: 'c' })
    });
    await expectNoWriteThrough(
      () => proxy.command({ aggregate: 'orders', pipeline: [stage], cursor: {} }),
      received,
      /warehouse/
    );
  });

  it('a mapReduce out getter that names another database', async () => {
    const { proxy, received } = setup(WAREHOUSE);
    const command = { mapReduce: 'orders', map: 'f', reduce: 'g' };
    Object.defineProperty(command, 'out', {
      enumerable: true,
      get: () => (inSerializer() ? { replace: 'c', db: 'warehouse' } : { inline: 1 })
    });
    await expectNoWriteThrough(() => proxy.command(command), received, /warehouse/);
  });

  it('a renameCollection target getter, through adminCommand', async () => {
    const { proxy, received } = setup(WAREHOUSE);
    const command = { renameCollection: 'shop.a' };
    Object.defineProperty(command, 'to', {
      enumerable: true,
      get: () => (inSerializer() ? 'warehouse.b' : 'shop.b')
    });
    await expectNoWriteThrough(() => proxy.adminCommand(command), received, /warehouse/);
  });

  it('a Proxy whose keys change after the first reads', async () => {
    const { proxy, received } = setup(PROTECT_ALL);
    let reads = 0;
    const command = new Proxy(
      {},
      {
        ownKeys: () => {
          reads += 1;
          return reads > 2 ? ['drop'] : ['ping'];
        },
        getOwnPropertyDescriptor: (_t, key) => ({
          enumerable: true,
          configurable: true,
          value: key === 'drop' ? 'orders' : 1
        }),
        get: (_t, key) => (key === 'drop' ? 'orders' : key === 'ping' ? 1 : undefined)
      }
    );
    await expectNoWriteThrough(() => proxy.command(command), received, /drop/);
  });

  it('a stage Proxy that shows toBSON to the serializer only', async () => {
    const { proxy, received } = setup(PROTECT_ALL);
    const stage = new Proxy(
      { $match: {} },
      {
        get: (target, key) =>
          key === 'toBSON'
            ? inSerializer()
              ? () => ({ $out: 'copy' })
              : undefined
            : Reflect.get(target, key)
      }
    );
    await expectNoWriteThrough(
      () => proxy.command({ aggregate: 'orders', pipeline: [stage], cursor: {} }),
      received,
      /\$out/
    );
  });

  it('an array subclass with an index getter', async () => {
    const { proxy, received } = setup(PROTECT_ALL);
    class Stages extends Array {}
    const pipeline = new Stages();
    Object.defineProperty(pipeline, 0, {
      enumerable: true,
      get: () => (inSerializer() ? { $out: 'copy' } : { $match: {} })
    });
    await expectNoWriteThrough(
      () => proxy.command({ aggregate: 'orders', pipeline, cursor: {} }),
      received,
      /\$out/
    );
  });

  it('a toBSON getter on the Object.prototype of the script realm', async () => {
    const { proxy, received } = setup(PROTECT_ALL);
    // Another realm, as the sandbox is, so this process's own prototype stays clean.
    const command = vm.runInNewContext(
      `
      Object.defineProperty(Object.prototype, 'toBSON', {
        configurable: true,
        get() { return this && this.$match && inSerializer() ? () => ({ $out: 'copy' }) : undefined; }
      });
      ({ aggregate: 'orders', pipeline: [{ $match: {} }], cursor: {} });
    `,
      { inSerializer }
    );
    await expectNoWriteThrough(() => proxy.command(command), received, /\$out/);
  });

  it('a push onto cursor.pipeline after aggregate()', async () => {
    const { proxy, received } = setup(PROTECT_ALL);
    await expectNoWriteThrough(
      async () => {
        const cursor = proxy.orders.aggregate([{ $match: {} }]);
        cursor.pipeline.push({ $out: 'copy' });
        await cursor.toArray();
      },
      received,
      /\$out/
    );
  });
});

describe('the same shapes, when every read answers the same', () => {
  /** A plain object with `key` as a getter that always answers `value`. */
  const withGetter = <T extends object>(target: T, key: PropertyKey, value: unknown): T =>
    Object.defineProperty(target, key, { enumerable: true, get: () => value });

  it('sends a raw aggregate with a pipeline index getter', async () => {
    const { proxy, sent } = setup(PROTECT_ALL);
    const pipeline = withGetter([] as unknown[], 0, { $match: { n: 1 } });
    await proxy.command({ aggregate: 'orders', pipeline, cursor: {} });
    expect(sent).toEqual([
      { db: 'shop', doc: { aggregate: 'orders', pipeline: [{ $match: { n: 1 } }], cursor: {} } }
    ]);
  });

  it('sends a $out getter that names an unprotected database', async () => {
    const { proxy, sent } = setup(WAREHOUSE);
    const stage = withGetter({}, '$out', { db: 'shop', coll: 'c' });
    await proxy.command({ aggregate: 'orders', pipeline: [stage], cursor: {} });
    expect(sent).toEqual([
      {
        db: 'shop',
        doc: { aggregate: 'orders', pipeline: [{ $out: { db: 'shop', coll: 'c' } }], cursor: {} }
      }
    ]);
  });

  it('sends a mapReduce with an inline out getter', async () => {
    const { proxy, sent } = setup(WAREHOUSE);
    await proxy.command(
      withGetter({ mapReduce: 'orders', map: 'f', reduce: 'g' }, 'out', { inline: 1 })
    );
    expect(sent).toEqual([
      { db: 'shop', doc: { mapReduce: 'orders', map: 'f', reduce: 'g', out: { inline: 1 } } }
    ]);
  });

  it('sends a renameCollection inside unprotected databases to admin', async () => {
    const { proxy, sent } = setup(WAREHOUSE);
    await proxy.adminCommand(withGetter({ renameCollection: 'shop.a' }, 'to', 'shop.b'));
    expect(sent).toEqual([{ db: 'admin', doc: { renameCollection: 'shop.a', to: 'shop.b' } }]);
  });

  it('sends a Proxy command whose keys stay the same', async () => {
    const { proxy, sent } = setup(PROTECT_ALL);
    const command = new Proxy({ ping: 1 }, {});
    await proxy.command(command);
    expect(sent).toEqual([{ db: 'shop', doc: { ping: 1 } }]);
  });

  it('sends a stage Proxy with no toBSON', async () => {
    const { proxy, sent } = setup(PROTECT_ALL);
    const stage = new Proxy({ $match: {} }, {});
    await proxy.command({ aggregate: 'orders', pipeline: [stage], cursor: {} });
    expect(sent).toEqual([
      { db: 'shop', doc: { aggregate: 'orders', pipeline: [{ $match: {} }], cursor: {} } }
    ]);
  });

  it('sends an array subclass pipeline', async () => {
    const { proxy, sent } = setup(PROTECT_ALL);
    class Stages extends Array {}
    const pipeline = withGetter(new Stages(), 0, { $match: {} });
    await proxy.command({ aggregate: 'orders', pipeline, cursor: {} });
    expect(sent).toEqual([
      { db: 'shop', doc: { aggregate: 'orders', pipeline: [{ $match: {} }], cursor: {} } }
    ]);
  });

  it('sends a command from a realm whose Object.prototype has a toBSON getter', async () => {
    const { proxy, sent } = setup(PROTECT_ALL);
    const command = vm.runInNewContext(`
      Object.defineProperty(Object.prototype, 'toBSON', {
        configurable: true,
        get() { return undefined; }
      });
      ({ aggregate: 'orders', pipeline: [{ $match: {} }], cursor: {} });
    `);
    await proxy.command(command);
    expect(sent).toEqual([
      { db: 'shop', doc: { aggregate: 'orders', pipeline: [{ $match: {} }], cursor: {} } }
    ]);
  });

  it('sends the pipeline of a collection aggregate as it was given', async () => {
    const { proxy, sent } = setup(PROTECT_ALL);
    await proxy.orders.aggregate([{ $match: { n: 1 } }, { $limit: 2 }]).toArray();
    expect(sent).toEqual([{ db: 'shop', doc: [{ $match: { n: 1 } }, { $limit: 2 }] }]);
  });
});
