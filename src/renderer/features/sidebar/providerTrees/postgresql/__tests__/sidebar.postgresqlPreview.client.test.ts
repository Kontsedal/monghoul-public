import { isPreviewableNode } from '@renderer/features/sidebar/preview/sidebar.previewData';
import type { PostgresqlListingView } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlListing';
import { postgresqlPreviewData } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlPreview';
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import { describe, expect, it } from 'vitest';

/**
 * The PostgreSQL tree's hover cards: MongoDB's connection, database and collection cards in
 * PostgreSQL's words, from the tree's rows, the profile's view and one stats read.
 */

const base = { version: 1, providerId: 'postgresql', database: 'shop' } as const;
const item = (locator: PostgresqlLocator, metadata: object, id = 'pr:x'): PostgresqlCatalogItem =>
  ({
    id,
    locator,
    kind: locator.kind,
    name:
      'name' in locator
        ? locator.name
        : locator.kind === 'schema'
          ? locator.schema
          : locator.database,
    parentKey: 'p',
    hasChildren: locator.kind === 'database' || locator.kind === 'schema',
    metadata
  }) as PostgresqlCatalogItem;

const whole = (rows: PostgresqlCatalogItem[]): PostgresqlListingView => ({
  rowId: 'r',
  listing: { items: rows, hasMore: false, coverage: 'complete', listedAt: 1 },
  refreshing: false,
  refreshFor: null,
  problem: null,
  canLoadMore: false
});

const VIEW = {
  id: 'pg1',
  providerId: 'postgresql',
  availability: 'available',
  config: {
    version: 1,
    host: 'db.example.com',
    port: 5433,
    database: 'shop',
    username: 'ann',
    tls: { mode: 'verify-full' },
    ssh: { host: 'jump', port: 22, username: 'u', authMethod: 'password' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 500,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'on', writeProtection: true }
} as unknown as PostgresqlProfileView;

describe('the PostgreSQL hover cards', () => {
  it('every PostgreSQL row id starts a hover; a group row does not', () => {
    expect(isPreviewableNode('pr:abc')).toBe(true);
    expect(isPreviewableNode('connection:pg1')).toBe(true);
    expect(isPreviewableNode('nav:abc')).toBe(false);
  });

  it("the root: MongoDB's connection card, with the shared rows and Write protection", () => {
    const row = {
      connectionId: 'pg1',
      connectionName: 'Analytics',
      listings: new Map([['connection:pg1', whole([item({ ...base, kind: 'database' }, {})])]])
    };
    expect(postgresqlPreviewData(row, { online: true })).toBeNull();
    expect(postgresqlPreviewData(row, { view: VIEW, online: true })).toEqual({
      type: 'connection',
      data: {
        connectionName: 'Analytics',
        // The card names the engine; the row shows no type word.
        engine: 'PostgreSQL',
        host: 'db.example.com:5433/shop',
        databaseCount: 1,
        authMethod: 'username-password',
        sslEnabled: true,
        sshEnabled: true,
        resultCap: 500,
        timeout: 30_000,
        isOnline: true,
        extraRows: [
          { label: 'Access', value: 'Read-only' },
          { label: 'User', value: 'ann' }
        ],
        writeProtection: { enabled: true }
      }
    });
  });

  it('a database: its schemas when the listing is whole, and its size; no MongoDB hint', () => {
    const database = item({ ...base, kind: 'database' }, {}, 'pr:db');
    const listings = new Map([
      [
        'pr:db',
        whole([
          item({ ...base, kind: 'schema', schema: 'a' }, {}),
          item({ ...base, kind: 'schema', schema: 'b' }, {})
        ])
      ]
    ]);
    expect(
      postgresqlPreviewData(
        { connectionId: 'pg1', connectionName: 'A', item: database, listings },
        { stats: { kind: 'database', bytes: 8_000_000 } }
      )
    ).toEqual({
      type: 'database',
      data: {
        dbName: 'shop',
        connectionName: 'A',
        collectionCount: 2,
        childNoun: { one: 'schema', many: 'schemas' },
        storageSize: 8_000_000,
        suggestions: []
      }
    });
    // A partial listing gives no count, and a size the login may not read none.
    const partial = new Map([['pr:db', { ...whole([]), canLoadMore: true }]]);
    expect(
      postgresqlPreviewData(
        { connectionId: 'pg1', connectionName: 'A', item: database, listings: partial },
        { stats: { kind: 'database', bytes: null } }
      )?.data
    ).not.toHaveProperty('collectionCount');
  });

  it('a table: the kind, about N rows, the size and the indexes; a function: its kind only', () => {
    const table = item(
      { ...base, kind: 'table', schema: 'sales', name: 'orders' },
      { kind: 'table', estimatedRows: 10, partitioned: false, canSelectTable: true }
    );
    expect(
      postgresqlPreviewData(
        { connectionId: 'pg1', connectionName: 'A', item: table, listings: new Map() },
        {
          stats: {
            kind: 'relation',
            totalBytes: 2048,
            indexBytes: 1024,
            indexCount: 2,
            estimatedRows: 12_031.4
          }
        }
      )
    ).toEqual({
      type: 'collection',
      data: {
        collectionName: 'orders',
        connectionName: 'A',
        dbName: 'shop.sales',
        kindLabel: 'table',
        documentCount: 12_031,
        countEstimate: true,
        countNoun: 'rows',
        storageSize: 2048,
        indexCount: 2,
        totalIndexSize: 1024,
        suggestions: []
      }
    });
    // Before the stats land, the tree's own estimate.
    expect(
      postgresqlPreviewData({
        connectionId: 'pg1',
        connectionName: 'A',
        item: table,
        listings: new Map()
      })?.data
    ).toMatchObject({ documentCount: 10 });
    const fn = item(
      {
        ...base,
        kind: 'function',
        schema: 'sales',
        name: 'area',
        inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
      },
      { kind: 'function', signature: 'integer' }
    );
    const data = postgresqlPreviewData({
      connectionId: 'pg1',
      connectionName: 'A',
      item: fn,
      listings: new Map()
    })?.data;
    expect(data).toMatchObject({ collectionName: 'area(integer)', kindLabel: 'function' });
    expect(data).not.toHaveProperty('documentCount');
  });
});
