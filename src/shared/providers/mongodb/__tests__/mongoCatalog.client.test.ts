import { encodeTreeId } from '@renderer/utils/treeIds';
import { type MongoLocator, mongoCatalogItemId } from '@shared/providers/mongodb/mongoCatalog';
import { describe, expect, it } from 'vitest';

/**
 * The catalog item ID: it is the sidebar's node ID, so saved expansion of databases and collections
 * keeps its meaning with no map.
 */

const NAMES = [
  'plain',
  'with.dots',
  'a.b.c',
  '$weird',
  'Ünïcödé-名前',
  'x:schema',
  'a:index:0',
  'with space',
  'emoji-🦉'
];

const database = (name: string): MongoLocator => ({
  providerId: 'mongodb',
  version: 1,
  kind: 'database',
  database: name
});

const collection = (db: string, name: string): MongoLocator => ({
  providerId: 'mongodb',
  version: 1,
  kind: 'collection',
  database: db,
  collection: name
});

describe('mongoCatalogItemId', () => {
  it("equals the sidebar's database node ID for every fixture name", () => {
    for (const name of NAMES) {
      expect(mongoCatalogItemId('conn-1', database(name))).toBe(encodeTreeId('db', 'conn-1', name));
    }
  });

  it("equals the sidebar's collection node ID for every fixture pair", () => {
    for (const db of NAMES) {
      for (const name of NAMES) {
        expect(mongoCatalogItemId('conn-1', collection(db, name))).toBe(
          encodeTreeId('collection', 'conn-1', db, name)
        );
      }
    }
  });

  it('collides for names that hold the separator, as v1 does', () => {
    const rs = '\x1E';
    expect(mongoCatalogItemId('c', collection(`a${rs}b`, 'c'))).toBe(
      mongoCatalogItemId('c', collection('a', `b${rs}c`))
    );
    expect(encodeTreeId('collection', 'c', `a${rs}b`, 'c')).toBe(
      encodeTreeId('collection', 'c', 'a', `b${rs}c`)
    );
  });

  it('gives a database and a collection of the same names different IDs', () => {
    expect(mongoCatalogItemId('c', database('a'))).not.toBe(
      mongoCatalogItemId('c', collection('a', 'a'))
    );
    expect(mongoCatalogItemId('c', collection('a.b', 'c'))).not.toBe(
      mongoCatalogItemId('c', collection('a', 'b.c'))
    );
  });
});
