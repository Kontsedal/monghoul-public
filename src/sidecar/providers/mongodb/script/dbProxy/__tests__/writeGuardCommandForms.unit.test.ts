import { describe, expect, it } from 'bun:test';
import type { WriteProtectionInput } from '@shared/writeProtection';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import {
  createWriteGuard,
  WriteProtectionError
} from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';
import { Binary, ObjectId } from 'mongodb';

/**
 * The spellings of a command the server takes, and the values the BSON serializer sends as
 * something else. Measured on MongoDB 7.0: the server takes `mapreduce` for `mapReduce` and no
 * other case form of the commands the guard reads, and it takes the first key as the command, so
 * `{ $comment, drop }` fails there as "no such command". The driver sends what a `toBSON` function
 * returns, and the entries of a `Map`: `{ ping: 1, toBSON: () => ({ drop, $db }) }` dropped a
 * collection, and a stage `{ toBSON: () => ({ $out }) }` wrote one.
 */

const WAREHOUSE: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };
const PROTECT_ALL: WriteProtectionInput = { enabled: true };

function proxyFor(writeProtection: WriteProtectionInput) {
  const calls: string[] = [];
  const db = (dbName: string): any => ({
    databaseName: dbName,
    command: (doc: unknown) => {
      calls.push(`${dbName}:${Object.keys(doc as object)[0]}`);
      return {};
    },
    collection: (name: string) => ({
      aggregate: () => {
        calls.push(`${name}.aggregate`);
        return { toArray: async () => [] };
      }
    }),
    admin: () => ({
      command: (doc: unknown) => {
        calls.push(`admin:${Object.keys(doc as object)[0]}`);
        return {};
      }
    })
  });
  const { proxy } = createDbProxy(db('shop'), undefined, {
    writeGuard: createWriteGuard({ connectionName: 'prod', writeProtection, dbName: 'shop' }),
    openSiblingDb: db
  });
  return { proxy: proxy as any, calls };
}

describe('the spellings the server takes', () => {
  it('reads mapreduce, the lower-case alias of mapReduce', () => {
    const { proxy, calls } = proxyFor(WAREHOUSE);
    const doc = {
      mapreduce: 'orders',
      map: 'f',
      reduce: 'g',
      out: { db: 'warehouse', replace: 'c' }
    };
    expect(() => proxy.command(doc)).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('sends mapreduce whose out stays in unprotected databases', () => {
    const { proxy, calls } = proxyFor(WAREHOUSE);
    proxy.command({
      mapreduce: 'orders',
      map: 'f',
      reduce: 'g',
      out: { db: 'shop', replace: 'c' }
    });
    proxy.adminCommand({ renameCollection: 'shop.a', to: 'shop.b' });
    expect(calls).toEqual(['shop:mapreduce', 'admin:renameCollection']);
  });

  it('reads other case forms too, which the server refuses anyway', () => {
    const { proxy, calls } = proxyFor(WAREHOUSE);
    expect(() => proxy.adminCommand({ RenameCollection: 'warehouse.a', to: 'shop.b' })).toThrow(
      WriteProtectionError
    );
    expect(() => proxy.adminCommand({ applyops: [{ op: 'i', ns: 'warehouse.c', o: {} }] })).toThrow(
      WriteProtectionError
    );
    expect(() => proxy.adminCommand({ CloneCollection: 'warehouse.c' })).toThrow(
      WriteProtectionError
    );
    expect(calls).toEqual([]);
  });

  it('takes the first key as the command, as the server does', () => {
    // The first key names no command the guard knows, so any protection refuses it. The server
    // would answer "no such command: '$comment'".
    const open = proxyFor(WAREHOUSE);
    expect(() => open.proxy.command({ $comment: 'x', drop: 'orders' })).toThrow(
      WriteProtectionError
    );
    expect(open.calls).toEqual([]);
    const guarded = proxyFor(PROTECT_ALL);
    expect(() => guarded.proxy.command({ $comment: 'x', drop: 'orders' })).toThrow(
      WriteProtectionError
    );
    expect(() => guarded.proxy.command({ comment: 'x', drop: 'orders' })).toThrow(
      WriteProtectionError
    );
  });
});

describe('a value the serializer sends as something else', () => {
  it('refuses a read command whose toBSON sends a drop', () => {
    const { proxy, calls } = proxyFor(PROTECT_ALL);
    const doc = { ping: 1, toBSON: () => ({ drop: 'orders', $db: 'shop' }) };
    expect(() => proxy.command(doc)).toThrow(WriteProtectionError);
    expect(() => proxy.runCommand(doc)).toThrow(WriteProtectionError);
    expect(() => proxy.adminCommand(doc)).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('judges what toBSON returns, and a $db key in it does not move the command', () => {
    // The driver sets `$db` to the database it runs on (measured), so this drops `shop`, which
    // is not protected.
    const { proxy, calls } = proxyFor(WAREHOUSE);
    proxy.command({ ping: 1, toBSON: () => ({ dropDatabase: 1, $db: 'warehouse' }) });
    expect(calls).toEqual(['shop:dropDatabase']);
  });

  it('refuses a toBSON or a Map inside a raw aggregate', () => {
    const { proxy, calls } = proxyFor(WAREHOUSE);
    const stage = { toBSON: () => ({ $out: { db: 'warehouse', coll: 'c' } }) };
    const into = { toBSON: () => ({ db: 'warehouse', coll: 'c' }) };
    for (const pipeline of [
      [stage],
      [{ $out: into }],
      [new Map([['$out', { db: 'warehouse', coll: 'c' }]])]
    ]) {
      expect(() => proxy.command({ aggregate: 'orders', pipeline, cursor: {} })).toThrow(
        WriteProtectionError
      );
    }
    expect(calls).toEqual([]);
  });

  it('refuses a collection aggregate stage with its own toBSON', () => {
    const { proxy, calls } = proxyFor(PROTECT_ALL);
    expect(() => proxy.orders.aggregate([{ toBSON: () => ({ $out: 'copy' }) }])).toThrow(
      WriteProtectionError
    );
    expect(calls).toEqual([]);
  });

  it('lets BSON values and binary data through', () => {
    const { proxy, calls } = proxyFor(PROTECT_ALL);
    proxy.command({
      find: 'orders',
      filter: { _id: new ObjectId(), blob: new Binary(new Uint8Array(200_000)) }
    });
    proxy.orders.aggregate([{ $match: { _id: new ObjectId() } }]);
    expect(calls).toEqual(['shop:find', 'orders.aggregate']);
  });
});
