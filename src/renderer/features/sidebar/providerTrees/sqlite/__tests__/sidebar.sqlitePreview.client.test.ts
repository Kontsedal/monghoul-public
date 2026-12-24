import { isPreviewableNode } from '@renderer/features/sidebar/preview/sidebar.previewData';
import { sqlitePreviewData } from '@renderer/features/sidebar/providerTrees/sqlite/sidebar.sqlitePreview';
import type { SqlitePreviewRow } from '@renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteTree';
import type {
  SqliteCatalogItem,
  SqliteItemMetadata,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteObjectKind } from '@shared/providers/sqlite/sqliteLocator';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import { describe, expect, it } from 'vitest';

/**
 * The SQLite tree's hover cards: MongoDB's connection and collection cards in SQLite's words, from
 * the tree's rows, the profile's view and the table's cached description. No row count and no
 * size: SQLite has no cheap read of them.
 */

const item = (
  kind: SqliteObjectKind,
  name: string,
  metadata: SqliteItemMetadata
): SqliteCatalogItem =>
  ({
    id: `pr:${name}`,
    locator: { version: 1, providerId: 'sqlite', kind, name },
    kind,
    name,
    parentKey: 'root',
    hasChildren: false,
    metadata
  }) as SqliteCatalogItem;

const row = (target?: SqliteCatalogItem): SqlitePreviewRow => ({
  connectionId: 'sq1',
  connectionName: 'Inventory',
  configRevision: 3,
  ...(target ? { item: target } : {}),
  listings: new Map()
});

const TABLE = item('table', 'orders', {
  kind: 'table',
  tableType: 'table',
  columnCount: 4,
  withoutRowid: true,
  strict: true
});

const VIEW = {
  id: 'sq1',
  providerId: 'sqlite',
  availability: 'available',
  configRevision: 3,
  name: 'Inventory',
  color: null,
  config: {
    version: 1,
    path: 'C:/data/shop.sqlite',
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'on', writeProtection: false }
} as unknown as SqliteProfileView;

const DESCRIPTION = {
  tableFacts: {
    tableType: 'table',
    withoutRowid: true,
    strict: true,
    primaryKey: ['id'],
    indexes: [{ name: 'a' }, { name: 'b' }],
    foreignKeys: [],
    triggers: ['orders_audit']
  }
} as unknown as SqliteObjectDescription;

describe('the SQLite hover cards', () => {
  it("draws the root's connection card from the profile: the file, one database, the limits, the access", () => {
    expect(sqlitePreviewData(row(), { view: VIEW, online: true })).toEqual({
      type: 'connection',
      data: {
        connectionName: 'Inventory',
        engine: 'SQLite',
        host: 'C:/data/shop.sqlite',
        databaseCount: 1,
        resultCap: 1000,
        timeout: 30_000,
        isOnline: true,
        extraRows: [{ label: 'Access', value: 'Read-only' }]
      }
    });
  });

  it('draws no root card without an available SQLite view, also for another engine view', () => {
    expect(sqlitePreviewData(row())).toBeNull();
    expect(
      sqlitePreviewData(row(), { view: { ...VIEW, availability: 'unsupported' } as never })
    ).toBeNull();
    expect(sqlitePreviewData(row(), { view: { ...VIEW, providerId: 'postgresql' } as never })).toBe(
      null
    );
  });

  it("draws a table's card with its kind words and columns, then its indexes and triggers", () => {
    const before = sqlitePreviewData(row(TABLE));
    expect(before).toEqual({
      type: 'collection',
      data: {
        collectionName: 'orders',
        connectionName: 'Inventory',
        dbName: 'main',
        kindLabel: 'table · WITHOUT ROWID · STRICT',
        columnCount: 4,
        suggestions: []
      }
    });
    const after = sqlitePreviewData(row(TABLE), { description: DESCRIPTION });
    expect(after?.data).toMatchObject({ indexCount: 2, triggerCount: 1 });
    // No row count and no size: SQLite keeps no cheap read of them.
    expect(after?.data).not.toHaveProperty('documentCount');
    expect(after?.data).not.toHaveProperty('storageSize');
  });

  it('names a virtual table and a view, and shows an empty name as the row does', () => {
    const virtual = item('table', '', {
      kind: 'table',
      tableType: 'virtual',
      columnCount: 2,
      withoutRowid: false,
      strict: false
    });
    expect(sqlitePreviewData(row(virtual))?.data).toMatchObject({
      collectionName: '""',
      kindLabel: 'virtual table'
    });
    const view = item('view', 'recent', { kind: 'view', columnCount: 2 });
    // A view reads no description, so a stray one adds nothing.
    expect(sqlitePreviewData(row(view), { description: DESCRIPTION })?.data).toEqual({
      collectionName: 'recent',
      connectionName: 'Inventory',
      dbName: 'main',
      kindLabel: 'view',
      columnCount: 2,
      suggestions: []
    });
  });

  it('draws no card for an index or a trigger, as PostgreSQL and ClickHouse draw none', () => {
    expect(
      sqlitePreviewData(row(item('index', 'orders_by_day', { kind: 'index', table: 'orders' })))
    ).toBeNull();
    expect(
      sqlitePreviewData(row(item('trigger', 'orders_audit', { kind: 'trigger', table: 'orders' })))
    ).toBeNull();
  });

  it('starts a hover on a SQLite root and object row', () => {
    expect(isPreviewableNode('connection:sq1')).toBe(true);
    expect(isPreviewableNode('pr:abc')).toBe(true);
  });
});
