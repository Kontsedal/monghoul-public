/**
 * The sidebar hover card's payload builder, and the guard that decides whether to build one.
 *
 * `sidebar.controller.client.test.ts` reads the computed that calls `buildPreviewData`, so only the node
 * those cases hover is covered there. The builder is the whole content of the card that appears
 * on every sidebar hover: six node kinds, each reached by a string test on the tree id, and each
 * returning `null` when the thing it names is no longer in the tree. Getting a branch order wrong
 * is silent: the card renders the wrong kind, or nothing at all, and nothing throws.
 *
 * Tree ids use an ASCII Record Separator between parts (`utils/treeIds.ts`), which is why these
 * fixtures build them with `encodeTreeId` rather than with `:`-joined strings: a hand-written id
 * decodes to one part and every lookup misses.
 */

import type { PreviewData } from '@renderer/features/sidebar/preview/sidebar.previewTypes';
import {
  buildPreviewData,
  type HoveredNode,
  isPreviewableNode
} from '@renderer/features/sidebar/sidebar.helpers';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { describe, expect, it } from 'vitest';

const rect = {} as DOMRect;
const at = (itemId: string): HoveredNode => ({ itemId, rect });

const COLLECTION_ID = encodeTreeId('collection', 'c1', 'shop', 'orders');
const DB_ID = encodeTreeId('db', 'c1', 'shop');

const INDEXES = [
  { name: '_id_', key: { _id: 1 }, size: 4096 },
  {
    name: 'email_1',
    key: { email: 1 },
    unique: true,
    sparse: false,
    partialFilterExpression: { active: true },
    expireAfterSeconds: 3600,
    size: 8192,
    accessOps: 42,
    accessSince: '2026-08-01T00:00:00.000Z'
  }
];

const SCHEMA = {
  sampleSize: 500,
  analyzedAt: '2026-08-23T10:00:00.000Z',
  fields: [{ name: '_id', types: ['ObjectId'], count: 500 }]
};

const CONNECTION = {
  id: 'c1',
  name: 'Production',
  uri: 'mongodb+srv://user:secret@cluster0.abcde.mongodb.net/shop?retryWrites=true',
  serverVersion: '7.0.5',
  authMethod: 'scram',
  connectionType: 'replica-set',
  replicaSetName: 'rs0',
  readPreference: 'primaryPreferred',
  sshConfig: { enabled: true },
  sslConfig: { enabled: false },
  resultCap: 1000,
  timeout: 30000,
  autoExplain: true,
  databases: [
    {
      name: 'shop',
      sizeStats: { dataSize: 1000, storageSize: 2000, indexSize: 300, calculatedAt: 'then' },
      collections: [
        {
          name: 'orders',
          schema: SCHEMA,
          indexes: INDEXES,
          validation: { validator: { $jsonSchema: {} } },
          sizeStats: {
            documentCount: 120,
            dataSize: 900,
            storageSize: 1800,
            avgDocumentSize: 7,
            totalIndexSize: 250
          }
        },
        { name: 'customers' }
      ]
    },
    { name: 'analytics', sizeStats: { dataSize: 50, storageSize: 60 }, collections: [] }
  ]
};

const withProtection = (writeProtection: unknown) => [{ ...CONNECTION, writeProtection }] as never;
const CONNECTIONS = [CONNECTION] as never;

type Card = NonNullable<PreviewData>;

/** The card's data, after a check that the card is of the kind the case expects. */
function dataOf<Kind extends Card['type']>(preview: PreviewData, kind: Kind) {
  expect(preview?.type).toBe(kind);
  return preview?.data as { [K in Kind]: Extract<Card, { type: K }>['data'] }[Kind];
}

describe('isPreviewableNode', () => {
  it('previews the six node kinds that have a card', () => {
    expect(isPreviewableNode('connection:c1')).toBe(true);
    expect(isPreviewableNode(DB_ID)).toBe(true);
    expect(isPreviewableNode(COLLECTION_ID)).toBe(true);
    expect(isPreviewableNode(`indexes:${COLLECTION_ID}`)).toBe(true);
    expect(isPreviewableNode(`schema:${COLLECTION_ID}`)).toBe(true);
    expect(isPreviewableNode(`index:email_1:${COLLECTION_ID}`)).toBe(true);
  });

  it('does NOT preview a validation node, which has its own modal', () => {
    expect(isPreviewableNode(`validation:${COLLECTION_ID}`)).toBe(false);
  });

  it('does not preview anything it has no card for', () => {
    expect(isPreviewableNode('favorite:abc')).toBe(false);
    expect(isPreviewableNode('folder:root')).toBe(false);
    expect(isPreviewableNode('')).toBe(false);
  });
});

describe('buildPreviewData — nothing to show', () => {
  it('answers null with no node hovered', () => {
    expect(buildPreviewData(null, CONNECTIONS)).toBeNull();
  });

  it('answers null for a node kind it has no card for', () => {
    expect(buildPreviewData(at('favorite:abc'), CONNECTIONS)).toBeNull();
  });

  it('answers null when the connection is gone from the tree', () => {
    // Every branch looks the target up rather than trusting the id, because the tree can be
    // refetched out from under a hover.
    expect(buildPreviewData(at('connection:vanished'), CONNECTIONS)).toBeNull();
    expect(buildPreviewData(at(encodeTreeId('db', 'vanished', 'shop')), CONNECTIONS)).toBeNull();
    expect(
      buildPreviewData(at(encodeTreeId('collection', 'vanished', 'shop', 'orders')), CONNECTIONS)
    ).toBeNull();
  });

  it('answers null when the database or collection is gone', () => {
    expect(buildPreviewData(at(encodeTreeId('db', 'c1', 'gone')), CONNECTIONS)).toBeNull();
    expect(
      buildPreviewData(at(encodeTreeId('collection', 'c1', 'shop', 'gone')), CONNECTIONS)
    ).toBeNull();
  });

  it('answers null for a collection id missing its parts', () => {
    expect(buildPreviewData(at('collection:orders'), CONNECTIONS)).toBeNull();
  });
});

describe('buildPreviewData — collection', () => {
  it('reports the stats, schema, index count and validation', () => {
    const preview = buildPreviewData(at(COLLECTION_ID), CONNECTIONS);
    expect(preview?.type).toBe('collection');
    expect(preview?.data).toMatchObject({
      collectionName: 'orders',
      dbName: 'shop',
      connectionName: 'Production',
      documentCount: 120,
      dataSize: 900,
      storageSize: 1800,
      avgDocumentSize: 7,
      totalIndexSize: 250,
      indexCount: 2,
      schema: SCHEMA,
      writeProtected: false
    });
  });

  it('leaves the numbers undefined rather than 0 for a collection never measured', () => {
    // The card renders "unknown" for undefined and "0 B" for zero, and a collection whose stats
    // were never calculated has not been measured as empty.
    const preview = buildPreviewData(
      at(encodeTreeId('collection', 'c1', 'shop', 'customers')),
      CONNECTIONS
    );
    expect(preview?.data).toMatchObject({ collectionName: 'customers' });
    expect(dataOf(preview, 'collection').documentCount).toBeUndefined();
    expect(dataOf(preview, 'collection').indexCount).toBeUndefined();
  });
});

describe('buildPreviewData — the write-protection flag', () => {
  const flagFor = (writeProtection: unknown, itemId = COLLECTION_ID) => {
    const preview = buildPreviewData(at(itemId), withProtection(writeProtection));
    if (preview?.type !== 'collection' && preview?.type !== 'database') return undefined;
    return preview.data.writeProtected;
  };

  it('is false when protection is off', () => {
    expect(flagFor(undefined)).toBe(false);
    expect(flagFor({ enabled: false, protectedCollections: ['orders'] })).toBe(false);
  });

  it('is true for everything when protection is on with no list', () => {
    expect(flagFor({ enabled: true })).toBe(true);
    expect(flagFor({ enabled: true, protectedDatabases: [], protectedCollections: [] })).toBe(true);
    expect(flagFor({ enabled: true }, DB_ID)).toBe(true);
  });

  it('is true for a listed database, and for its collections', () => {
    expect(flagFor({ enabled: true, protectedDatabases: ['shop'] })).toBe(true);
    expect(flagFor({ enabled: true, protectedDatabases: ['shop'] }, DB_ID)).toBe(true);
  });

  it('is true for a listed collection, but leaves its DATABASE card unprotected', () => {
    // A database card marked protected because one collection under it is would overstate the
    // setting — dropping the database is a different action with a different check.
    expect(flagFor({ enabled: true, protectedCollections: ['orders'] })).toBe(true);
    expect(flagFor({ enabled: true, protectedCollections: ['orders'] }, DB_ID)).toBe(false);
  });

  it('is false for a target outside the lists', () => {
    expect(flagFor({ enabled: true, protectedDatabases: ['other'] })).toBe(false);
    expect(flagFor({ enabled: true, protectedCollections: ['other'] })).toBe(false);
  });
});

describe('buildPreviewData — database', () => {
  it('reports the collection count and the size stats', () => {
    const preview = buildPreviewData(at(DB_ID), CONNECTIONS);
    expect(preview?.type).toBe('database');
    expect(preview?.data).toMatchObject({
      dbName: 'shop',
      connectionName: 'Production',
      collectionCount: 2,
      dataSize: 1000,
      storageSize: 2000,
      indexSize: 300,
      calculatedAt: 'then'
    });
  });

  it("counts the database's cached collections from its details, also for a closed list", () => {
    const closed = [
      { ...CONNECTION, databases: [{ name: 'shop', collectionCount: 7, collections: [] }] }
    ] as never;
    expect(dataOf(buildPreviewData(at(DB_ID), closed), 'database').collectionCount).toBe(7);
  });

  it('counts zero collections for a database whose list is empty', () => {
    const preview = buildPreviewData(at(encodeTreeId('db', 'c1', 'analytics')), CONNECTIONS);
    expect(dataOf(preview, 'database').collectionCount).toBe(0);
  });
});

describe('buildPreviewData — indexes, one index, and schema', () => {
  it('lists the collection indexes with their total size', () => {
    const preview = buildPreviewData(at(`indexes:${COLLECTION_ID}`), CONNECTIONS);
    expect(preview?.type).toBe('indexes');
    expect(preview?.data).toMatchObject({
      collectionName: 'orders',
      dbName: 'shop',
      connectionName: 'Production',
      totalIndexSize: 250
    });
    expect(dataOf(preview, 'indexes').indexes).toHaveLength(2);
  });

  it('reports an empty index list rather than null for a collection with none', () => {
    const preview = buildPreviewData(
      at(`indexes:${encodeTreeId('collection', 'c1', 'shop', 'customers')}`),
      CONNECTIONS
    );
    expect(dataOf(preview, 'indexes').indexes).toEqual([]);
  });

  it('reports one index, by its position in the list', () => {
    const preview = buildPreviewData(at(`index:email_1:${COLLECTION_ID}`), CONNECTIONS);
    expect(preview?.type).toBe('index');
    expect(preview?.data).toMatchObject({
      indexName: 'email_1',
      collectionName: 'orders',
      dbName: 'shop',
      key: { email: 1 },
      unique: true,
      sparse: false,
      partialFilterExpression: { active: true },
      expireAfterSeconds: 3600,
      size: 8192,
      accessOps: 42,
      accessSince: '2026-08-01T00:00:00.000Z'
    });
  });

  it('answers null for an index position the collection does not have', () => {
    expect(buildPreviewData(at(`index:99:${COLLECTION_ID}`), CONNECTIONS)).toBeNull();
  });

  it('answers null for an index id it cannot read a position out of', () => {
    expect(buildPreviewData(at(`index:abc:${COLLECTION_ID}`), CONNECTIONS)).toBeNull();
  });

  it('reports the analysed schema, its fields from the stored schemas read', () => {
    const reads = { dbSchemas: [{ collectionName: 'orders', schema: SCHEMA }] };
    const preview = buildPreviewData(at(`schema:${COLLECTION_ID}`), CONNECTIONS, {}, reads);
    expect(preview?.type).toBe('schema');
    expect(preview?.data).toMatchObject({
      collectionName: 'orders',
      dbName: 'shop',
      connectionName: 'Production',
      sampleSize: 500,
      analyzedAt: '2026-08-23T10:00:00.000Z'
    });
    expect(dataOf(preview, 'schema').fields).toEqual(SCHEMA.fields);
  });

  it('waits for the stored schemas read: no card until it lands', () => {
    expect(buildPreviewData(at(`schema:${COLLECTION_ID}`), CONNECTIONS)).toBeNull();
    const other = { dbSchemas: [{ collectionName: 'customers', schema: SCHEMA }] };
    expect(buildPreviewData(at(`schema:${COLLECTION_ID}`), CONNECTIONS, {}, other)).toBeNull();
  });

  it('answers null for a collection whose schema was never analysed', () => {
    const preview = buildPreviewData(
      at(`schema:${encodeTreeId('collection', 'c1', 'shop', 'customers')}`),
      CONNECTIONS
    );
    expect(preview).toBeNull();
  });
});

describe('a collection whose name ends like a child row', () => {
  const NAMES = ['x:schema', 'y:indexes', 'v:validation', 'z:index:1'];
  const NAMED = [
    {
      ...CONNECTION,
      databases: [
        {
          name: 'shop',
          collections: NAMES.map((name) => ({
            name,
            schema: SCHEMA,
            indexes: INDEXES,
            sizeStats: { documentCount: 3 }
          }))
        }
      ]
    }
  ] as never;
  const id = (name: string) => encodeTreeId('collection', 'c1', 'shop', name);

  it('previews as a collection', () => {
    for (const name of NAMES) {
      expect(isPreviewableNode(id(name))).toBe(true);
      const preview = buildPreviewData(at(id(name)), NAMED);
      expect(preview?.type).toBe('collection');
      expect(preview?.data).toMatchObject({ collectionName: name, documentCount: 3 });
    }
  });

  it('its own child rows preview against it', () => {
    for (const name of NAMES) {
      const reads = { dbSchemas: [{ collectionName: name, schema: SCHEMA }] };
      expect(buildPreviewData(at(`schema:${id(name)}`), NAMED, {}, reads)).toMatchObject({
        type: 'schema',
        data: { collectionName: name, sampleSize: 500 }
      });
      expect(buildPreviewData(at(`indexes:${id(name)}`), NAMED)).toMatchObject({
        type: 'indexes',
        data: { collectionName: name, indexes: INDEXES }
      });
      expect(buildPreviewData(at(`index:email_1:${id(name)}`), NAMED)).toMatchObject({
        type: 'index',
        data: { collectionName: name, indexName: 'email_1' }
      });
    }
  });
});

describe('buildPreviewData — connection', () => {
  it('sums the databases and reports the connection settings', () => {
    const preview = buildPreviewData(at('connection:c1'), CONNECTIONS, { c1: 'online' });
    expect(preview?.type).toBe('connection');
    expect(preview?.data).toMatchObject({
      connectionName: 'Production',
      databaseCount: 2,
      totalCollections: 2,
      totalDataSize: 1050,
      totalStorageSize: 2060,
      serverVersion: '7.0.5',
      authMethod: 'scram',
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'primaryPreferred',
      sshEnabled: true,
      sslEnabled: false,
      resultCap: 1000,
      timeout: 30000,
      autoExplain: true,
      isOnline: true
    });
  });

  it('strips credentials, scheme and path from the URI to get the host', () => {
    // The card is shown on hover; a password in it would be on screen for anyone watching.
    const preview = buildPreviewData(at('connection:c1'), CONNECTIONS);
    expect(dataOf(preview, 'connection').host).toBe('cluster0.abcde.mongodb.net');
    expect(dataOf(preview, 'connection').host).not.toContain('secret');
  });

  it('handles a plain mongodb:// URI with no credentials', () => {
    const local = [{ ...CONNECTION, uri: 'mongodb://127.0.0.1:27017/shop' }] as never;
    expect(dataOf(buildPreviewData(at('connection:c1'), local), 'connection').host).toBe(
      '127.0.0.1:27017'
    );
  });

  it('reports a zero total as unknown rather than as "0 B"', () => {
    const unmeasured = [{ ...CONNECTION, databases: [{ name: 'shop', collections: [] }] }] as never;
    const preview = buildPreviewData(at('connection:c1'), unmeasured);
    expect(dataOf(preview, 'connection').totalDataSize).toBeUndefined();
    expect(dataOf(preview, 'connection').totalStorageSize).toBeUndefined();
    expect(dataOf(preview, 'connection').totalCollections).toBe(0);
  });

  it("sums its databases' details when they are read, whatever the tree's rows hold", () => {
    const connectionDetails = {
      listing: { state: 'complete', listedAt: 1 },
      items: [
        { kind: 'database', stats: { dataSize: 5, storageSize: 6 }, collectionCount: 3 },
        { kind: 'database', stats: null, collectionCount: 4 }
      ]
    } as never;
    const closed = [{ ...CONNECTION, databases: [] }] as never;
    const preview = buildPreviewData(at('connection:c1'), closed, {}, { connectionDetails });
    expect(preview?.data).toMatchObject({
      databaseCount: 2,
      totalCollections: 7,
      totalDataSize: 5,
      totalStorageSize: 6
    });
  });

  it('is offline unless the status map says otherwise', () => {
    expect(dataOf(buildPreviewData(at('connection:c1'), CONNECTIONS), 'connection').isOnline).toBe(
      false
    );
    expect(
      dataOf(buildPreviewData(at('connection:c1'), CONNECTIONS, { c1: 'offline' }), 'connection')
        .isOnline
    ).toBe(false);
  });
});
