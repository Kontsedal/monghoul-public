import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  buildContextMenuSections,
  type ContextMenuActions,
  isMenuTargetLive
} from '@renderer/features/sidebar/menu/sidebar.menu';
import { createSqliteMenu } from '@renderer/features/sidebar/menu/sidebar.sqliteMenuActions';
import type {
  ContextMenuTarget,
  SqliteMenuTarget
} from '@renderer/features/sidebar/sidebar.targets';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { sqlitePinId } from '@shared/providers/sqlite/sqliteNavigation';
import { describe, expect, it, vi } from 'vitest';

/**
 * The SQLite rows' menus and their handlers: ClickHouse's menus for SQLite's targets, with no
 * database level. Browse is on a table and a view only.
 */

const base = { connectionId: 'sq1', configRevision: 1 };
const locatorOf = (kind: SqliteLocator['kind'], name: string): SqliteLocator => ({
  version: 1,
  providerId: 'sqlite',
  kind,
  name
});
const objectOf = (kind: SqliteLocator['kind'], name: string): SqliteMenuTarget => ({
  type: 'sqliteObject',
  ...base,
  rowId: `pr:${name}`,
  locator: locatorOf(kind, name),
  label: name
});
const ROOT: SqliteMenuTarget = {
  type: 'sqliteRoot',
  ...base,
  connectionName: 'Inventory',
  rowId: 'connection:sq1'
};

const ACTIONS = new Proxy({} as ContextMenuActions, {
  get: (_, name) =>
    name === 'postgresql' || name === 'clickhouse' || name === 'sqlite'
      ? new Proxy({}, { get: () => vi.fn() })
      : vi.fn()
});

const INPUTS = {
  isOnline: false,
  isPinned: false,
  snippets: []
};

const ids = (target: ContextMenuTarget) =>
  buildContextMenuSections(target, INPUTS, ACTIONS).flatMap((section) =>
    section.items.map((row: ActionMenuRow) => row.id)
  );

describe('the rows of each SQLite row kind', () => {
  it('the root: Connect, Create Table, Refresh, Export Database, Database Map, Edit, Delete', () => {
    // Create Table sits with Refresh, as Create Collection on a MongoDB database.
    // The Database Map is in its own section, as the other engines'.
    // Connect or Disconnect first, with Refresh, as on a MongoDB connection.
    expect(ids(ROOT)).toEqual([
      'connect',
      'create-table',
      'refresh',
      'refresh-all',
      'export-database',
      'database-map',
      'edit',
      'delete'
    ]);
    const online = buildContextMenuSections(ROOT, { ...INPUTS, isOnline: true }, ACTIONS);
    expect(online[0]?.items.map((row) => row.id)).toEqual([
      'disconnect',
      'create-table',
      'refresh',
      'refresh-all'
    ]);
  });

  it('a table and a view open with Browse; an index and a trigger have only their details', () => {
    // Every object has Pin in its copy section, as ClickHouse's.
    // A table has Rename and Clear All Rows; every object has its Drop last.
    // A table and a view have Export Table; a table Import into Table first.
    expect(ids(objectOf('table', 'orders'))).toEqual([
      'browse',
      'details',
      'import-table',
      'generate-data',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'copy-as',
      'pin',
      'refresh',
      // SQLite's one maintenance command is a plain row (2.1.0), then a table's dialogs.
      'maintenance-analyze',
      'rename',
      'new',
      'clear-rows',
      'drop'
    ]);
    expect(ids(objectOf('view', 'recent'))).toEqual([
      'browse',
      'details',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      // A view's Copy as is SELECT alone, with no submenu.
      'copy-as-select',
      'pin',
      'refresh',
      'drop'
    ]);
    expect(ids(objectOf('index', 'orders_by_day'))).toEqual([
      'details',
      'copy-name',
      'copy-ddl',
      'pin',
      'refresh',
      'drop'
    ]);
    expect(ids(objectOf('trigger', 'audit'))).toEqual([
      'details',
      'copy-name',
      'copy-ddl',
      'pin',
      'refresh',
      'drop'
    ]);
  });

  it('a virtual table has no Add Column and no Create Index, and keeps Table Like This as a plain row', () => {
    const sectionsOf = (target: ContextMenuTarget) =>
      buildContextMenuSections(target, INPUTS, ACTIONS);
    const newChildren = (target: ContextMenuTarget) =>
      sectionsOf(target)
        .flatMap((section) => section.items)
        .find((row) => row.id === 'new')
        ?.children?.map((row) => row.id);
    const virtual = { ...objectOf('table', 'notes_fts'), virtualTable: true as const };
    expect(newChildren(objectOf('table', 'orders'))).toEqual([
      'add-column',
      'create-index',
      'create-table-like'
    ]);
    // One row left makes no submenu: the row stands in the menu under its own full label.
    expect(newChildren(virtual)).toBeUndefined();
    const rows = sectionsOf(virtual).flatMap((section) => section.items);
    const likeThis = rows.find((row) => row.id === 'create-table-like');
    expect(likeThis?.label).toBe('Create Table Like This');
    // Every other row stays, and no section is empty.
    expect(ids(virtual)).toEqual(
      ids(objectOf('table', 'orders')).map((id) => (id === 'new' ? 'create-table-like' : id))
    );
    for (const section of sectionsOf(virtual)) expect(section.items.length).toBeGreaterThan(0);
  });

  it('a SQL target is live by its tree; with no tree, never', () => {
    expect(
      isMenuTargetLive(
        ROOT,
        [],
        () => false,
        () => true,
        () => true
      )
    ).toBe(true);
    expect(isMenuTargetLive(ROOT, [], () => false)).toBe(false);
  });
});

function setup() {
  const tree = {
    profileOf: vi.fn(() => ({ configRevision: 1, name: 'Inventory' })),
    refresh: vi.fn(() => true),
    isLive: vi.fn(() => true),
    revealOf: vi.fn(async () => ({ open: ['connection:sq1'], row: 'pr:orders' }))
  };
  const unpinResource = vi.fn(async () => {});
  const expandItems = vi.fn();
  const setFocused = vi.fn();
  const pinMutate = vi.fn(async () => ({ pinId: 'pp:x', created: true }));
  const closeMenu = vi.fn();
  const editConnection = vi.fn();
  const deleteConnection = vi.fn();
  const writeText = vi.fn(async () => {});
  const ddl = vi.fn(async () => ({ text: 'CREATE TABLE "orders" (id INTEGER)', truncated: false }));
  const create = vi.fn(async () => ({ id: 'tab1' }));
  const openRegistry = vi.fn();
  // The prepare refuses, so a Drop or a Clear ends in a toast with no confirm.
  const prepare = vi.fn(async () => {
    throw new Error('This connection is read-only.');
  });
  const deps = {
    clipboard: { writeText },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
    trpc: {
      providerCatalog: {
        sqliteDdl: { query: ddl },
        ddl: { query: vi.fn() },
        sqlitePin: { mutate: pinMutate }
      },
      providerTabs: { create: { mutate: create } },
      providerActions: { prepare: { mutate: prepare } }
    },
    editorBuffer: { requestFocus: vi.fn() },
    passwordPrompt: vi.fn(),
    modals: { openRegistry }
  } as never;
  const def = defineController((ctx) =>
    createSqliteMenu(ctx, {
      tree,
      resourcePins: signal([]),
      unpinResource,
      closeMenu,
      editConnection,
      deleteConnection,
      expandItems,
      setFocused
    })
  );
  const menu = createTestController(def, { deps, props: undefined as never }).api;
  return {
    menu,
    tree,
    closeMenu,
    editConnection,
    deleteConnection,
    writeText,
    ddl,
    create,
    openRegistry,
    prepare,
    unpinResource,
    expandItems,
    setFocused,
    pinMutate
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('what the SQLite menu rows do', () => {
  it('Edit and Delete reuse the connection rows by the profile ID', () => {
    const t = setup();
    t.menu.actions.editProfile(ROOT as Extract<SqliteMenuTarget, { type: 'sqliteRoot' }>);
    t.menu.actions.deleteProfile(ROOT as Extract<SqliteMenuTarget, { type: 'sqliteRoot' }>);
    const connection = { type: 'connection', connectionId: 'sq1', connectionName: 'Inventory' };
    expect(t.editConnection).toHaveBeenCalledWith(connection);
    expect(t.deleteConnection).toHaveBeenCalledWith(connection);
  });

  it('Refresh lists the file again through the tree', () => {
    const t = setup();
    t.menu.actions.refresh(objectOf('table', 'orders') as never);
    expect(t.closeMenu).toHaveBeenCalled();
    expect(t.tree.refresh).toHaveBeenCalledWith('pr:orders');
  });

  it('Copy Name writes the bare name; Copy DDL reads sqliteDdl and copies its text', async () => {
    const t = setup();
    const table = objectOf('table', 'orders') as Extract<
      SqliteMenuTarget,
      { type: 'sqliteObject' }
    >;
    t.menu.actions.copyIdentifier(table);
    t.menu.actions.copyDdl(table);
    await settle();
    expect(t.ddl).toHaveBeenCalledWith({ connectionId: 'sq1', locator: table.locator });
    expect(t.writeText.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      'orders',
      'CREATE TABLE "orders" (id INTEGER)'
    ]);
  });

  it('Browse opens a table draft and never an index one', async () => {
    const t = setup();
    t.menu.actions.browse(objectOf('index', 'orders_by_day') as never);
    t.menu.actions.browse(objectOf('view', 'recent') as never);
    await settle();
    expect(t.create.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      { connectionId: 'sq1', browse: locatorOf('view', 'recent'), format: true }
    ]);
  });

  it("Drop and Clear All Rows prepare the sidecar's statement; Rename opens the rename window", async () => {
    const t = setup();
    const table = objectOf('table', 'orders') as Extract<
      SqliteMenuTarget,
      { type: 'sqliteObject' }
    >;
    const index = objectOf('index', 'orders_by_day') as Extract<
      SqliteMenuTarget,
      { type: 'sqliteObject' }
    >;
    t.menu.actions.truncate(table);
    t.menu.actions.dropObject(index);
    await settle();
    expect(t.prepare.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      { connectionId: 'sq1', action: 'truncate', locator: table.locator },
      { connectionId: 'sq1', action: 'drop', locator: index.locator }
    ]);
    t.menu.actions.rename(table);
    expect(t.openRegistry).toHaveBeenCalledWith('rename-collection', {
      connectionId: 'sq1',
      connectionName: 'Inventory',
      dbName: 'main',
      currentCollectionName: 'orders',
      sql: { locator: table.locator }
    });
  });

  it("Export Table and Export Database open MongoDB's export windows on `main`", () => {
    const t = setup();
    const table = objectOf('table', 'orders') as Extract<
      SqliteMenuTarget,
      { type: 'sqliteObject' }
    >;
    t.menu.actions.exportTable(objectOf('index', 'orders_by_day') as never);
    t.menu.actions.exportTable(table);
    t.menu.actions.exportDatabase(ROOT as Extract<SqliteMenuTarget, { type: 'sqliteRoot' }>);
    t.menu.actions.importTable(objectOf('view', 'recent') as never);
    t.menu.actions.importTable(table);
    t.menu.actions.generateData(objectOf('view', 'recent') as never);
    t.menu.actions.generateData(table);
    t.menu.actions.openSchema(objectOf('index', 'orders_by_day') as never);
    t.menu.actions.openSchema(table);
    expect(t.openRegistry.mock.calls).toEqual([
      [
        'export-collection',
        {
          connectionId: 'sq1',
          dbName: 'main',
          collectionName: 'orders',
          sql: { locator: table.locator }
        }
      ],
      ['export-database', { connectionId: 'sq1', dbName: 'main', sql: { providerId: 'sqlite' } }],
      // A view takes no import.
      [
        'import-into-collection',
        {
          connectionId: 'sq1',
          dbName: 'main',
          collectionName: 'orders',
          sql: { locator: table.locator }
        }
      ],
      // A view takes no generated rows.
      [
        'generate-data',
        {
          connectionId: 'sq1',
          dbName: 'main',
          collectionName: 'orders',
          sql: { locator: table.locator }
        }
      ],
      // An index has no Schema.
      [
        'analyze-schema',
        {
          connectionId: 'sq1',
          dbName: 'main',
          collectionName: 'orders',
          sql: { locator: table.locator }
        }
      ]
    ]);
  });

  it('Open Details opens the details window with the captured locator', () => {
    const t = setup();
    const index = objectOf('index', 'orders_by_day') as Extract<
      SqliteMenuTarget,
      { type: 'sqliteObject' }
    >;
    t.menu.actions.openDetails(index);
    expect(t.openRegistry).toHaveBeenCalledWith('sqlite-resource-details', {
      connectionId: 'sq1',
      connectionName: 'Inventory',
      locator: index.locator
    });
  });

  it('Pin sends the locator; Unpin removes the pin by its ID, from a row or from a pin', async () => {
    const t = setup();
    const table = objectOf('table', 'orders') as Extract<
      SqliteMenuTarget,
      { type: 'sqliteObject' }
    >;
    t.menu.actions.pin(table);
    t.menu.actions.unpin(table);
    t.menu.actions.unpin({
      type: 'sqlitePin',
      ...base,
      pinId: 'pp:given',
      locator: table.locator,
      displayName: 'orders',
      unavailable: false
    });
    await settle();
    expect(t.pinMutate).toHaveBeenCalledWith({ connectionId: 'sq1', locator: table.locator });
    expect(t.unpinResource.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      sqlitePinId('sq1', table.locator),
      'pp:given'
    ]);
  });

  it("Reveal opens the pin's path in the tree and focuses its row", async () => {
    const t = setup();
    t.menu.actions.reveal({
      type: 'sqlitePin',
      ...base,
      pinId: 'pp:given',
      locator: locatorOf('table', 'orders'),
      displayName: 'orders',
      unavailable: false
    });
    await settle();
    expect(t.expandItems).toHaveBeenCalledWith(['connection:sq1']);
    expect(t.setFocused).toHaveBeenCalledWith('pr:orders');
  });

  it("a pin's menu: Browse and details, copies, Unpin and Reveal", () => {
    expect(
      ids({
        type: 'sqlitePin',
        ...base,
        pinId: 'pp:given',
        locator: locatorOf('view', 'recent'),
        displayName: 'recent',
        unavailable: false
      })
    ).toEqual([
      'browse',
      'details',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'unpin'
    ]);
  });
});
