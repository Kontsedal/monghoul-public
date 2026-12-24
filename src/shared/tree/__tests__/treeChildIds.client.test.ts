import { encodeTreeId } from '@renderer/utils/treeIds';
import {
  collectionChildId,
  indexRowId,
  isCollectionId,
  parseCollectionChildId
} from '@shared/tree/treeChildIds';
import { describe, expect, it } from 'vitest';

/**
 * The IDs of the rows under a collection: a prefix before the collection's ID, so no collection or
 * database name can read as a child row.
 */

/** Fixture names: the names that end like a v1 child row, a newline and RS. */
const NAMES = [
  'plain',
  'with.dots',
  '$weird',
  'Ünïcödé-名前',
  'with space',
  'emoji-🦉',
  'x:schema',
  'y:indexes',
  'v:validation',
  'z:index:1',
  'a:index:0',
  'schema:collection:x',
  'line\nbreak',
  'a\x1Eb'
];

const coll = (db: string, name: string) => encodeTreeId('collection', 'conn-1', db, name);

describe('collectionChildId, indexRowId and parseCollectionChildId', () => {
  it('builds the prefix shape', () => {
    const id = coll('shop', 'orders');
    expect(collectionChildId('indexes', id)).toBe(`indexes:${id}`);
    expect(collectionChildId('schema', id)).toBe(`schema:${id}`);
    expect(collectionChildId('validation', id)).toBe(`validation:${id}`);
    expect(indexRowId(id, 'name_1')).toBe(`index:name_1:${id}`);
    // A colon and a percent sign in an index name are encoded.
    expect(indexRowId(id, 'a:b%c')).toBe(`index:a%3Ab%25c:${id}`);
  });

  it('round-trips every child row of every fixture name', () => {
    for (const db of NAMES) {
      for (const name of NAMES) {
        const id = coll(db, name);
        for (const kind of ['indexes', 'schema', 'validation'] as const) {
          expect(parseCollectionChildId(collectionChildId(kind, id))).toEqual({
            kind,
            collectionId: id
          });
        }
        for (const indexName of NAMES) {
          expect(parseCollectionChildId(indexRowId(id, indexName))).toEqual({
            kind: 'index',
            collectionId: id,
            indexName
          });
        }
      }
    }
  });

  it('a collection whose name ends like a v1 child row is a collection, not a child', () => {
    for (const name of ['x:schema', 'y:indexes', 'v:validation', 'z:index:1']) {
      const id = coll('shop', name);
      expect(parseCollectionChildId(id)).toBeUndefined();
      expect(isCollectionId(id)).toBe(true);
    }
  });

  it('a database named foo:schema is no child row, and no collection', () => {
    for (const name of ['foo:schema', 'foo:indexes', 'foo:index:0']) {
      const id = encodeTreeId('db', 'conn-1', name);
      expect(parseCollectionChildId(id)).toBeUndefined();
      expect(isCollectionId(id)).toBe(false);
    }
  });

  it('a child row is no collection', () => {
    const id = coll('shop', 'orders');
    expect(isCollectionId(collectionChildId('schema', id))).toBe(false);
    expect(isCollectionId(indexRowId(id, '_id_'))).toBe(false);
  });

  it('reads any encoded index name, the empty one included', () => {
    const id = coll('shop', 'orders');
    for (const [raw, indexName] of [
      ['abc', 'abc'],
      ['', ''],
      ['-1', '-1'],
      ['a%3Ab', 'a:b']
    ]) {
      expect(parseCollectionChildId(`index:${raw}:${id}`)).toEqual({
        kind: 'index',
        collectionId: id,
        indexName
      });
    }
  });

  it('answers undefined for every other ID', () => {
    const id = coll('shop', 'orders');
    for (const other of [
      id,
      `${id}:indexes`,
      `${id}:index:0`,
      // A `%` that starts no escape.
      `index:%zz:${id}`,
      `index:a:b:${id}`,
      `indexes${id}`,
      `schema:${encodeTreeId('db', 'conn-1', 'shop')}`,
      'schema:connection:conn-1',
      `status:indexes:${id}`,
      `Schema:${id}`,
      'connection:conn-1',
      'folder:f1',
      ''
    ]) {
      expect(parseCollectionChildId(other)).toBeUndefined();
    }
  });
});
