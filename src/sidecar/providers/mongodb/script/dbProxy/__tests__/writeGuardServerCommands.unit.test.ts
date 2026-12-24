import { describe, expect, it } from 'bun:test';
import type { WriteProtectionInput } from '@shared/writeProtection';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import { adminHelperCommand } from '@sidecar/providers/mongodb/script/dbProxy/dbProxyCalls';
import {
  createWriteGuard,
  isReadOnlyCommand,
  WriteProtectionError
} from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';
import { Admin } from 'mongodb';

/**
 * A command that changes the server, not the documents of a database, is refused on a connection
 * with any protection, wherever it runs. The classes follow the command list of MongoDB 7.0.
 */

const SOME_DATABASES: WriteProtectionInput = { enabled: true, protectedDatabases: ['warehouse'] };
const SOME_COLLECTIONS: WriteProtectionInput = { enabled: true, protectedCollections: ['ledger'] };

function proxyFor(writeProtection: WriteProtectionInput) {
  const calls: string[] = [];
  const db = (dbName: string): any => ({
    databaseName: dbName,
    command: (doc: unknown) => {
      calls.push(`${dbName}:${Object.keys(doc as object)[0]}`);
      return {};
    },
    admin: () => ({
      command: (doc: unknown) => {
        calls.push(`admin:${Object.keys(doc as object)[0]}`);
        return {};
      },
      removeUser: (name: string) => calls.push(`removeUser:${name}`),
      validateCollection: (name: string) => calls.push(`validateCollection:${name}`),
      listDatabases: () => calls.push('listDatabases'),
      laterDriverHelper: () => calls.push('laterDriverHelper')
    }),
    removeUser: (name: string) => calls.push(`${dbName}.removeUser:${name}`)
  });
  const { proxy } = createDbProxy(db('shop'), undefined, {
    writeGuard: createWriteGuard({ connectionName: 'prod', writeProtection, dbName: 'shop' }),
    openSiblingDb: db
  });
  return { proxy: proxy as any, calls };
}

const SERVER_COMMANDS: Record<string, Record<string, unknown>[]> = {
  'server state': [
    { shutdown: 1 },
    { setParameter: 1, logLevel: 0 },
    { setFeatureCompatibilityVersion: '7.0' },
    { fsync: 1, lock: true },
    { logRotate: 1 }
  ],
  'running operations': [{ killOp: 1, op: 12345 }, { killSessions: [] }, { killAllSessions: [] }],
  replication: [{ replSetStepDown: 60 }, { replSetFreeze: 0 }, { replSetReconfig: {} }],
  'users and roles': [
    { createUser: 'u', pwd: 'p', roles: [] },
    { updateUser: 'u', roles: [] },
    { dropUser: 'u' },
    { grantRolesToUser: 'u', roles: ['read'] },
    { createRole: 'r', privileges: [], roles: [] },
    { dropAllUsersFromDatabase: 1 }
  ],
  maintenance: [{ compact: 'orders' }, { reIndex: 'orders' }]
};

describe('a server command on a connection with some databases protected', () => {
  for (const [kind, documents] of Object.entries(SERVER_COMMANDS)) {
    it(`refuses ${kind} from every entry point, on an unprotected database`, () => {
      const { proxy, calls } = proxyFor(SOME_DATABASES);
      for (const doc of documents) {
        for (const [route, run] of [
          ['db.command', () => proxy.command(doc)],
          ['db.adminCommand', () => proxy.adminCommand(doc)],
          ['db.admin().command', () => proxy.admin().command(doc)]
        ] as const) {
          let refused = false;
          try {
            run();
          } catch (error) {
            refused = error instanceof WriteProtectionError;
          }
          expect({ route, doc, refused }).toEqual({ route, doc, refused: true });
        }
      }
      expect(calls).toEqual([]);
    });
  }

  it('says the command changes the server', () => {
    const { proxy } = proxyFor(SOME_DATABASES);
    expect(() => proxy.adminCommand({ shutdown: 1 })).toThrow('which changes the server');
  });

  it('still runs the reads the screens and scripts use', () => {
    const { proxy, calls } = proxyFor(SOME_DATABASES);
    const reads = [
      { hello: 1 },
      { ping: 1 },
      { buildInfo: 1 },
      { serverStatus: 1 },
      { collStats: 'orders' },
      { dbStats: 1 },
      { listCollections: 1 },
      { listIndexes: 'orders' },
      { listDatabases: 1 },
      { explain: { find: 'orders' } },
      { count: 'orders' },
      { distinct: 'orders', key: 'a' },
      { find: 'orders' },
      { getMore: 1, collection: 'orders' },
      { currentOp: 1 },
      { top: 1 }
    ];
    for (const doc of reads) proxy.command(doc);
    for (const doc of reads) proxy.adminCommand(doc);
    expect(calls).toHaveLength(reads.length * 2);
  });

  it('still runs a data command on an unprotected database', () => {
    const { proxy, calls } = proxyFor(SOME_DATABASES);
    for (const doc of [
      { insert: 'orders', documents: [{}] },
      { update: 'orders', updates: [] },
      { delete: 'orders', deletes: [] },
      { findAndModify: 'orders', remove: true },
      { create: 'scratch' },
      { drop: 'scratch' },
      { createIndexes: 'orders', indexes: [] }
    ]) {
      proxy.command(doc);
    }
    expect(calls).toHaveLength(7);
  });
});

describe('a server command under a collection filter', () => {
  it('is refused, as every non-read command already was there', () => {
    const { proxy, calls } = proxyFor(SOME_COLLECTIONS);
    expect(() => proxy.adminCommand({ setParameter: 1, logLevel: 0 })).toThrow(
      WriteProtectionError
    );
    expect(() => proxy.command({ killOp: 1, op: 1 })).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });
});

describe('the guard judges what crosses databases', () => {
  it('refuses even a read adminCommand on a protected database: admin commands cross databases', () => {
    const { proxy, calls } = proxyFor({ enabled: true });
    expect(() => proxy.adminCommand({ ping: 1 })).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('judges an adminCommand by the admin database, not the one it is run from', () => {
    // `shop` is not protected and `admin` is: an insert sent through adminCommand lands in admin.
    const { proxy, calls } = proxyFor({ enabled: true, protectedDatabases: ['admin'] });
    expect(() => proxy.adminCommand({ insert: 'users', documents: [{}] })).toThrow(
      WriteProtectionError
    );
    expect(calls).toEqual([]);
  });

  it('refuses an aggregate command with a write stage on a protected database, whatever its target', () => {
    // The $out lands in an unprotected database, but the command runs in the protected one.
    const guard = createWriteGuard({
      connectionName: 'prod',
      writeProtection: { enabled: true, protectedDatabases: ['shop'] },
      dbName: 'shop'
    });
    expect(() =>
      guard?.assertCommand({
        aggregate: 'orders',
        pipeline: [{ $out: { db: 'scratch', coll: 'copy' } }],
        cursor: {}
      })
    ).toThrow(WriteProtectionError);
    expect(() =>
      guard?.assertCommand({ aggregate: 'orders', pipeline: [], cursor: {} })
    ).not.toThrow();
  });

  it('refuses a write stage that reads a protected collection, though its target is not protected', () => {
    const guard = createWriteGuard({
      connectionName: 'prod',
      writeProtection: SOME_COLLECTIONS,
      dbName: 'shop'
    });
    expect(() => guard?.assertPipelineWrites([{ $out: 'copy' }], 'ledger')).toThrow(
      WriteProtectionError
    );
    expect(() => guard?.assertPipelineWrites([{ $out: 'copy' }], 'orders')).not.toThrow();
  });
});

describe('the helpers of db.admin() and db under write protection', () => {
  it('refuses removeUser from each handle, on an unprotected database', () => {
    const { proxy, calls } = proxyFor(SOME_DATABASES);
    expect(() => proxy.admin().removeUser('app')).toThrow(WriteProtectionError);
    expect(() => proxy.removeUser('app')).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('refuses a helper it does not know', () => {
    const { proxy, calls } = proxyFor(SOME_DATABASES);
    expect(() => proxy.admin().laterDriverHelper()).toThrow(WriteProtectionError);
    expect(calls).toEqual([]);
  });

  it('still runs the helpers that read', () => {
    const { proxy, calls } = proxyFor(SOME_DATABASES);
    proxy.admin().listDatabases();
    proxy.admin().validateCollection('orders', { full: true });
    expect(calls).toEqual(['listDatabases', 'validateCollection:orders']);
  });

  it('knows every helper the installed driver has', () => {
    const helpers = Object.getOwnPropertyNames(Admin.prototype).filter(
      (name) => name !== 'constructor' && name !== 'command'
    );
    expect(helpers.filter((name) => adminHelperCommand(name, ['x']) === null)).toEqual([]);
  });
});

describe('validate with a repair option', () => {
  const PROTECTED: WriteProtectionInput = { enabled: true, protectedDatabases: ['shop', 'admin'] };

  it.each([
    ['repair', { repair: true }],
    ['repair as a number', { repair: 1 }],
    ['fixMultikey', { fixMultikey: true }]
  ])('refuses %s', (_name, options) => {
    const { proxy, calls } = proxyFor(PROTECTED);
    expect(() => proxy.command({ validate: 'orders', ...options })).toThrow(WriteProtectionError);
    expect(isReadOnlyCommand({ validate: 'orders', ...options })).toBe(false);
    expect(calls).toEqual([]);
  });

  it('is judged in validateCollection too, on the document the driver sends', () => {
    const guard = createWriteGuard({
      connectionName: 'prod',
      writeProtection: PROTECTED,
      dbName: 'admin'
    });
    const sent = (options: object) => adminHelperCommand('validateCollection', ['orders', options]);
    expect(() => guard?.assertCommand(sent({ full: true, repair: true }))).toThrow(
      WriteProtectionError
    );
    expect(() => guard?.assertCommand(sent({ full: true }))).not.toThrow();
  });

  it('still runs a plain validate', () => {
    const { proxy, calls } = proxyFor(PROTECTED);
    proxy.command({ validate: 'orders', full: true });
    proxy.command({ validate: 'orders', repair: false });
    expect(calls).toEqual(['shop:validate', 'shop:validate']);
  });
});
