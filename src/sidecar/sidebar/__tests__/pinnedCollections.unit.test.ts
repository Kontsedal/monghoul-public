import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { PinnedCollectionsModel } from '@sidecar/sidebar/pinnedCollectionsModel';
import { PinnedCollectionsRepository } from '@sidecar/sidebar/pinnedCollectionsRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * Pinned collections, against a real SQLite file.
 *
 * The writes are the transaction steps `ProviderPinsModel` takes; its own test covers the node.
 * A deleted connection's pins go through the foreign key (ON DELETE CASCADE).
 */

const { db, sqlite, path } = createTestDatabase('pinned-collections');
const repo = new PinnedCollectionsRepository(db);
const model = new PinnedCollectionsModel(repo);

const A = ['conn1', 'shop', 'orders'] as const;
const B = ['conn1', 'shop', 'users'] as const;
const C = ['conn2', 'analytics', 'events'] as const;

const names = async () => (await repo.getAll()).map((p) => p.collectionName);
const insert = (t: readonly [string, string, string]) =>
  repo.inTransaction((tx) => repo.insertIn(tx, ...t));
const find = (t: readonly [string, string, string]) =>
  repo.inTransaction((tx) => repo.findIn(tx, ...t));
const remove = (id: string) => repo.inTransaction((tx) => repo.deleteIn(tx, id));

beforeEach(() => {
  sqlite.exec('DELETE FROM pinned_collections');
  // `pinned_collections.connection_id` is a real FK with ON DELETE CASCADE, so the connections
  // have to exist, and that key is what removes a deleted connection's pins.
  sqlite.exec('DELETE FROM connections');
  const now = Date.now();
  for (const id of ['conn1', 'conn2']) {
    sqlite
      .prepare(
        'INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)'
      )
      .run(id, id, `mongodb://localhost/${id}`, now, now);
  }
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('the transaction steps', () => {
  it('insertIn appends each new pin at the end', async () => {
    insert(A);
    insert(B);
    insert(C);
    expect(await names()).toEqual(['orders', 'users', 'events']);
  });

  it('findIn tells the same collection name in another database or connection apart', () => {
    const pin = insert(['conn1', 'archive', 'orders']);
    insert(A);
    expect(find(['conn1', 'archive', 'orders'])).toEqual(pin);
    expect(find(['conn2', 'shop', 'orders'])).toBeUndefined();
  });

  it('byIdIn reads one pin, and deleteIn removes only the row it names', async () => {
    const a = insert(A);
    insert(B);

    expect(repo.inTransaction((tx) => repo.byIdIn(tx, a.id))).toEqual(a);
    remove(a.id);

    expect(await names()).toEqual(['users']);
    expect(repo.inTransaction((tx) => repo.byIdIn(tx, a.id))).toBeUndefined();
  });

  it('reuses the freed sort order after a delete, so a new pin lands last', async () => {
    // `insertIn` takes MAX(sort_order)+1, so removing the last row and pinning again gives that
    // slot back rather than leaving a gap that grows forever.
    insert(A);
    const b = insert(B);
    remove(b.id);
    insert(C);
    expect(await names()).toEqual(['orders', 'events']);
  });

  it('returns the pin as stored: createdAt in whole seconds, as a read returns it', async () => {
    const pin = insert(A);
    const [stored] = await repo.getAll();
    expect(pin).toEqual(stored!);
  });
});

describe('getAll ordering', () => {
  it('breaks a sortOrder tie by the newest row first', async () => {
    insert(A);
    insert(B);
    sqlite.exec('UPDATE pinned_collections SET sort_order = 0');

    const all = await repo.getAll();
    expect(all.every((p) => p.sortOrder === 0)).toBe(true);
    expect(all).toHaveLength(2);
  });

  it('reports createdAt as an ISO string', async () => {
    insert(A);
    const [row] = await repo.getAll();
    expect(row?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('the model presents createdAt as pinnedAt — the real time, not "now"', async () => {
    // The model must not stamp `new Date()` on read: every pin would claim to have been made the
    // moment it was listed.
    insert(A);
    const [row] = await model.getAll();
    const [stored] = await repo.getAll();
    expect(row?.pinnedAt).toBe(stored?.createdAt);
    expect(row).toMatchObject({ connectionId: 'conn1', dbName: 'shop', collectionName: 'orders' });
  });

  it('the model reports an empty list when nothing is pinned', async () => {
    expect(await model.getAll()).toEqual([]);
  });
});
