import { describe, expect, it } from 'bun:test';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';

/**
 * The mongo-shell helpers on `db`. The editor declares them, so each is autocompleted. The cases
 * keep the two sides from drifting apart: the names here must match `SHELL_DB_HELPERS` in
 * `dbProxyShell.ts` and the block that emits them in the editor's `schemaTypes.ts`.
 *
 * A missing helper would fail confusingly, because the collection shorthand answers an unknown
 * property with a Collection, so `db.getCollection('users')` would say "not a function" rather
 * than "not defined".
 */

function fakeDb() {
  const calls: string[] = [];
  const collection = (name: string) => ({
    name,
    find: (...args: unknown[]) => {
      calls.push(`${name}.find(${args.length})`);
      return { toArray: async () => [] };
    }
  });
  const db: any = {
    databaseName: 'shop',
    collection: (name: string) => collection(name),
    command: async (doc: Record<string, unknown>) => {
      calls.push(`command:${Object.keys(doc)[0]}`);
      return { version: '8.0.4', ok: 1 };
    },
    listCollections: (_filter: unknown, options?: { nameOnly?: boolean }) => {
      calls.push(`listCollections:${options?.nameOnly ? 'names' : 'infos'}`);
      return {
        toArray: async () => [
          { name: 'orders', type: 'collection' },
          { name: 'users', type: 'collection' }
        ]
      };
    },
    admin: () => ({
      command: async (doc: Record<string, unknown>) => {
        calls.push(`admin:${Object.keys(doc)[0]}`);
        return { ok: 1 };
      }
    })
  };
  return { db, calls };
}

function unguarded(openSiblingDb?: (name: string) => any) {
  const { db, calls } = fakeDb();
  const { proxy, settlePending } = createDbProxy(db, undefined, { openSiblingDb });
  return { db: proxy as any, calls, settlePending };
}

describe('db shell helpers', () => {
  it('getName() answers the database name', () => {
    const { db } = unguarded();
    expect(db.getName()).toBe('shop');
  });

  it('getCollection() is db.collection() — including the tracking that goes with it', () => {
    const { db, calls } = unguarded();
    db.getCollection('orders').find({});
    expect(calls).toEqual(['orders.find(1)']);
  });

  it('getCollectionNames() resolves to bare names, not info documents', async () => {
    const { db, calls } = unguarded();
    await expect(db.getCollectionNames()).resolves.toEqual(['orders', 'users']);
    // `nameOnly` matters: without it the server ships the full info document for every
    // collection to build a list of strings.
    expect(calls).toEqual(['listCollections:names']);
  });

  it('getCollectionInfos() resolves to the info documents', async () => {
    const { db } = unguarded();
    await expect(db.getCollectionInfos()).resolves.toEqual([
      { name: 'orders', type: 'collection' },
      { name: 'users', type: 'collection' }
    ]);
  });

  it('version() unwraps buildInfo rather than handing back the whole document', async () => {
    const { db, calls } = unguarded();
    await expect(db.version()).resolves.toBe('8.0.4');
    expect(calls).toEqual(['command:buildInfo']);
  });

  it('runCommand() forwards to db.command()', async () => {
    const { db, calls } = unguarded();
    await db.runCommand({ ping: 1 });
    expect(calls).toEqual(['command:ping']);
  });

  it('adminCommand() forwards to the admin database', async () => {
    const { db, calls } = unguarded();
    await db.adminCommand({ serverStatus: 1 });
    expect(calls).toEqual(['admin:serverStatus']);
  });

  it('getSiblingDB() hands back a proxy, not the raw Db', () => {
    const sibling = fakeDb();
    const { db } = unguarded(() => sibling.db);
    const other = db.getSiblingDB('warehouse');
    // The shorthand is the tell: a raw Db has no `facts` property.
    other.facts.find({});
    expect(sibling.calls).toEqual(['facts.find(1)']);
  });

  it('a real Db member still wins over the shorthand', () => {
    // `command` is a driver method, so `db.command` must not resolve to a collection named
    // "command" — exactly as it does not in mongosh.
    const { db } = unguarded();
    expect(typeof db.command).toBe('function');
  });

  it('leaves `await db` alone — the helpers did not make it thenable', async () => {
    const { db } = unguarded();
    await expect(Promise.resolve(db)).resolves.toBe(db);
  });
});
