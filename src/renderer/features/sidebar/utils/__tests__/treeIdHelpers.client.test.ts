import type { ContextMenuTarget } from '@renderer/features/sidebar/sidebar.types';
import {
  isCollectionLeafId,
  resolveContextMenuTarget,
  resolveDragCopySource,
  resolveDragCopyTarget,
  statusRowId
} from '@renderer/features/sidebar/utils/treeIdHelpers';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { describe, expect, it } from 'vitest';

const collId = (conn: string, db: string, coll: string) =>
  encodeTreeId('collection', conn, db, coll);
const dbId = (conn: string, db: string) => encodeTreeId('db', conn, db);
const connId = (conn: string) => `connection:${conn}`;

describe('isCollectionLeafId', () => {
  it('returns true for collection leaf', () => {
    expect(isCollectionLeafId(collId('c', 'd', 'u'))).toBe(true);
  });

  it('returns false for indexes/schema/validation/index nodes', () => {
    expect(isCollectionLeafId(`indexes:${collId('c', 'd', 'u')}`)).toBe(false);
    expect(isCollectionLeafId(`schema:${collId('c', 'd', 'u')}`)).toBe(false);
    expect(isCollectionLeafId(`validation:${collId('c', 'd', 'u')}`)).toBe(false);
    expect(isCollectionLeafId(`index:_id_:${collId('c', 'd', 'u')}`)).toBe(false);
  });

  it('returns false for non-collection prefixes', () => {
    expect(isCollectionLeafId(dbId('c', 'd'))).toBe(false);
    expect(isCollectionLeafId(connId('c'))).toBe(false);
  });

  it('a collection whose name ends like a child row is a leaf', () => {
    for (const name of ['x:schema', 'y:indexes', 'v:validation', 'z:index:1']) {
      expect(isCollectionLeafId(collId('c', 'd', name))).toBe(true);
    }
  });
});

/** Rows with only the fields a case reads. */
type Rows = Parameters<typeof resolveContextMenuTarget>[1];

const mockConns = [
  {
    id: 'c1',
    name: 'Local',
    databases: [
      {
        name: 'db1',
        sizeStats: {
          dataSize: 1000,
          storageSize: 2000,
          indexSize: 500,
          calculatedAt: '2024-01-01'
        },
        collections: [
          {
            name: 'users',
            schema: { sampleSize: 100, analyzedAt: '2024-01-01' },
            sizeStats: {
              dataSize: 500,
              documentCount: 50,
              avgDocumentSize: 10,
              totalIndexSize: 100,
              calculatedAt: '2024-01-01'
            },
            indexes: [{ name: 'email_1', key: { email: 1 } }]
          },
          {
            name: 'x:schema',
            schema: { sampleSize: 7, analyzedAt: '2024-02-02' },
            indexes: [{ name: 'x_1', key: { x: 1 } }]
          },
          { name: 'z:index:0', indexes: [{ name: 'z_1', key: { z: 1 } }] }
        ]
      }
    ]
  }
] as unknown as Rows;

describe('resolveContextMenuTarget', () => {
  it('resolves connection', () => {
    const r = resolveContextMenuTarget(connId('c1'), mockConns);
    expect(r?.type).toBe('connection');
    expect(r?.type === 'connection' ? r.connectionId : undefined).toBe('c1');
  });

  it('returns null for unknown connection', () => {
    expect(resolveContextMenuTarget(connId('x'), mockConns)).toBeNull();
  });

  it('resolves database', () => {
    const r = resolveContextMenuTarget(dbId('c1', 'db1'), mockConns);
    expect(r?.type).toBe('database');
    expect((r as Extract<ContextMenuTarget, { type: 'database' }>).dbName).toBe('db1');
  });

  it('resolves collection', () => {
    const r = resolveContextMenuTarget(collId('c1', 'db1', 'users'), mockConns);
    expect(r?.type).toBe('collection');
    const rc = r as Extract<ContextMenuTarget, { type: 'collection' }>;
    expect(rc.collectionName).toBe('users');
    expect(rc.schema).toBeTruthy();
  });

  it('resolves schema node', () => {
    const r = resolveContextMenuTarget(`schema:${collId('c1', 'db1', 'users')}`, mockConns);
    expect(r?.type).toBe('schema');
  });

  it('resolves validation node', () => {
    const r = resolveContextMenuTarget(`validation:${collId('c1', 'db1', 'users')}`, mockConns);
    expect(r?.type).toBe('validation');
    const rv = r as Extract<ContextMenuTarget, { type: 'validation' }>;
    expect(rv.connectionId).toBe('c1');
    expect(rv.dbName).toBe('db1');
    expect(rv.collectionName).toBe('users');
  });

  it('resolves indexes node', () => {
    const r = resolveContextMenuTarget(`indexes:${collId('c1', 'db1', 'users')}`, mockConns);
    expect(r?.type).toBe('indexes');
    const ri = r as Extract<ContextMenuTarget, { type: 'indexes' }>;
    expect(ri.connectionId).toBe('c1');
    expect(ri.dbName).toBe('db1');
    expect(ri.collectionName).toBe('users');
  });

  it('resolves index node', () => {
    const r = resolveContextMenuTarget(`index:email_1:${collId('c1', 'db1', 'users')}`, mockConns);
    expect(r?.type).toBe('index');
    expect((r as Extract<ContextMenuTarget, { type: 'index' }>).indexName).toBe('email_1');
  });

  it('returns null for invalid ID', () => {
    expect(resolveContextMenuTarget('random', mockConns)).toBeNull();
  });

  it('a collection named x:schema is that collection, and its rows are its own', () => {
    const r = resolveContextMenuTarget(collId('c1', 'db1', 'x:schema'), mockConns);
    expect(r).toMatchObject({ type: 'collection', collectionName: 'x:schema' });
    expect((r as Extract<ContextMenuTarget, { type: 'collection' }>).schema?.sampleSize).toBe(7);
    expect(
      resolveContextMenuTarget(`schema:${collId('c1', 'db1', 'x:schema')}`, mockConns)
    ).toEqual({ type: 'schema', connectionId: 'c1', dbName: 'db1', collectionName: 'x:schema' });
    expect(
      resolveContextMenuTarget(`index:z_1:${collId('c1', 'db1', 'z:index:0')}`, mockConns)
    ).toMatchObject({ type: 'index', collectionName: 'z:index:0', indexName: 'z_1' });
    expect(resolveContextMenuTarget(collId('c1', 'db1', 'z:index:0'), mockConns)).toMatchObject({
      type: 'collection',
      collectionName: 'z:index:0'
    });
  });

  it('binds an index row to its name when a refresh reorders the list', () => {
    const conns = (indexes: { name: string }[]) =>
      [
        { id: 'c1', databases: [{ name: 'db1', collections: [{ name: 'users', indexes }] }] }
      ] as unknown as Rows;
    const id = `index:b_1:${collId('c1', 'db1', 'users')}`;
    expect(resolveContextMenuTarget(id, conns([{ name: 'a_1' }, { name: 'b_1' }]))).toMatchObject({
      indexName: 'b_1'
    });
    expect(resolveContextMenuTarget(id, conns([{ name: 'b_1' }, { name: 'a_1' }]))).toMatchObject({
      indexName: 'b_1'
    });
  });

  it('an index row whose name the list does not hold resolves to nothing', () => {
    expect(
      resolveContextMenuTarget(`index:gone_1:${collId('c1', 'db1', 'users')}`, mockConns)
    ).toBeNull();
  });
});

describe('resolveDragCopyTarget', () => {
  it('resolves db target', () => {
    expect(resolveDragCopyTarget(dbId('c1', 'db1'))).toEqual({ connectionId: 'c1', dbName: 'db1' });
  });

  it('resolves connection target', () => {
    expect(resolveDragCopyTarget(connId('c1'))).toEqual({ connectionId: 'c1' });
  });

  it('resolves collection as db target', () => {
    const r = resolveDragCopyTarget(collId('c1', 'db1', 'users'));
    expect(r?.connectionId).toBe('c1');
    expect(r?.dbName).toBe('db1');
  });

  it('returns null for non-droppable', () => {
    expect(resolveDragCopyTarget('random')).toBeNull();
  });
});

describe('resolveDragCopySource', () => {
  it('a collection named like a child row drags as a collection', () => {
    expect(resolveDragCopySource(collId('c1', 'db1', 'y:indexes'))).toEqual({
      kind: 'collection',
      connectionId: 'c1',
      dbName: 'db1',
      collectionName: 'y:indexes'
    });
    expect(resolveDragCopySource(`indexes:${collId('c1', 'db1', 'users')}`)).toBeNull();
  });
});

describe('virtual and status rows: the prefix gates refuse them', () => {
  const conn = encodeTreeId('connection', 'c1');
  const db = encodeTreeId('db', 'c1', 'shop');
  const coll = encodeTreeId('collection', 'c1', 'shop', 'orders');
  const VIRTUAL = ['folder:f1', statusRowId(conn), statusRowId(db), statusRowId(`indexes:${coll}`)];

  it('gives a status or virtual row no menu, no drag source and no drop target', () => {
    const connections = [{ id: 'c1', name: 'Local', databases: [] }];
    for (const id of VIRTUAL) {
      expect(resolveContextMenuTarget(id, connections)).toBeNull();
      expect(resolveDragCopySource(id)).toBeNull();
      expect(resolveDragCopyTarget(id)).toBeNull();
    }
  });
});
