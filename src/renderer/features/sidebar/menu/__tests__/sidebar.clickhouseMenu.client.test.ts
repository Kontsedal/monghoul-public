import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createClickhouseMenu } from '@renderer/features/sidebar/menu/sidebar.clickhouseMenuActions';
import {
  buildContextMenuSections,
  type ContextMenuActions,
  isMenuTargetLive
} from '@renderer/features/sidebar/menu/sidebar.menu';
import { pinnedResourceTarget } from '@renderer/features/sidebar/menu/sidebar.postgresqlMenuActions';
import { clickhousePreviewData } from '@renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhousePreview';
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import type {
  ClickhouseMenuTarget,
  ContextMenuTarget
} from '@renderer/features/sidebar/sidebar.targets';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import type { ClickhouseCatalogItem } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseDatabaseLocator,
  clickhousePinId
} from '@shared/providers/clickhouse/clickhouseNavigation';
import { describe, expect, it, vi } from 'vitest';

/**
 * The ClickHouse rows' menus, their handlers, the Pinned section's ClickHouse rows and the hover
 * cards: PostgreSQL's menus and cards for ClickHouse's targets.
 */

const DB = clickhouseDatabaseLocator('events');
const TABLE: Exclude<ClickhouseLocator, { kind: 'database' }> = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'events',
  name: 'odd`name'
};
const base = { connectionId: 'ch1', configRevision: 2 };

const ACTIONS = new Proxy({} as ContextMenuActions, {
  get: (_, name) =>
    name === 'postgresql' || name === 'clickhouse' ? new Proxy({}, { get: () => vi.fn() }) : vi.fn()
});

const INPUTS = (pinIds: string[] = []) => ({
  isOnline: false,
  isPinned: false,
  snippets: [],
  clickhouse: { pinIds: new Set(pinIds), canReveal: true }
});

const ids = (target: ContextMenuTarget, pinIds: string[] = []) =>
  buildContextMenuSections(target, INPUTS(pinIds), ACTIONS).flatMap((section) =>
    section.items.map((row: ActionMenuRow) => row.id)
  );

const OBJECT: ClickhouseMenuTarget = {
  type: 'clickhouseObject',
  ...base,
  rowId: 'pr:o',
  locator: TABLE,
  label: 'odd`name'
};

describe('the rows of each ClickHouse row kind', () => {
  it('root, database, object and pin (no group row)', () => {
    expect(
      ids({ type: 'clickhouseRoot', ...base, connectionName: 'Events', rowId: 'connection:ch1' })
      // Connect first, as on a MongoDB connection.
    ).toEqual(['connect', 'refresh', 'refresh-all', 'cluster-monitor', 'edit', 'delete']);
    const online = buildContextMenuSections(
      { type: 'clickhouseRoot', ...base, connectionName: 'Events', rowId: 'connection:ch1' },
      { ...INPUTS(), isOnline: true },
      ACTIONS
    );
    expect(online[0]?.items[0]?.id).toBe('disconnect');
    // The database's map, as PostgreSQL's and MongoDB's database menus have it.
    // Create Table opens its dialog, first in the structure section.
    expect(ids({ type: 'clickhouseDatabase', ...base, rowId: 'pr:d', locator: DB })).toEqual([
      'refresh',
      'export-database',
      'database-map',
      'copy-name',
      'create-table',
      'rename',
      'drop'
    ]);
    // A table's dialogs, then Rename.
    const structure = ['rename', 'new'];
    // Import into Table before Export, as PostgreSQL's.
    expect(ids(OBJECT)).toEqual([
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
      'maintenance',
      ...structure,
      'clear-rows',
      'drop'
    ]);
    expect(ids(OBJECT, [clickhousePinId('ch1', TABLE)])).toEqual([
      'browse',
      'details',
      'import-table',
      'generate-data',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'copy-as',
      'unpin',
      'refresh',
      'maintenance',
      ...structure,
      'clear-rows',
      'drop'
    ]);
    // A view has Rename, and none of a table's dialogs.
    const view = ids({ ...OBJECT, locator: { ...TABLE, kind: 'view' } });
    expect(view).toContain('rename');
    expect(view.filter((id) => id === 'new' || id.startsWith('create-'))).toEqual([]);
    expect(view).not.toContain('maintenance');
    // Import is for a table of the tree, never a view or a table in a system database.
    expect(view).not.toContain('import-table');
    expect(ids({ ...OBJECT, locator: { ...TABLE, database: 'system' } })).not.toContain(
      'import-table'
    );
    // Generate Data follows Import's rule: a table only, no system database.
    expect(view).not.toContain('generate-data');
    expect(
      ids({ ...OBJECT, locator: { ...TABLE, kind: 'materialized-view' } as typeof TABLE })
    ).not.toContain('generate-data');
    expect(ids({ ...OBJECT, locator: { ...TABLE, database: 'system' } })).not.toContain(
      'generate-data'
    );
    // A dictionary's rows come from its source: no Export Table.
    expect(ids({ ...OBJECT, locator: { ...TABLE, kind: 'dictionary' } })).not.toContain(
      'export-table'
    );
    // A dictionary has Drop and no Clear All Rows; a system database has neither.
    const dictionary = ids({ ...OBJECT, locator: { ...TABLE, kind: 'dictionary' } });
    expect(dictionary).toContain('drop');
    expect(dictionary).not.toContain('clear-rows');
    expect(dictionary).toContain('rename');
    const system = ids({ ...OBJECT, locator: { ...TABLE, database: 'system' } });
    expect(system).not.toContain('drop');
    expect(system).not.toContain('clear-rows');
    expect(system).not.toContain('rename');
    expect(
      ids({
        type: 'clickhouseDatabase',
        ...base,
        rowId: 'pr:s',
        locator: clickhouseDatabaseLocator('system')
      })
    ).not.toContain('create-table');
    expect(
      ids({
        type: 'clickhousePin',
        ...base,
        pinId: 'pp:x',
        locator: TABLE,
        displayName: 'events.odd`name',
        unavailable: false
      })
    ).toEqual([
      'browse',
      'details',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'unpin',
      'reveal'
    ]);
  });

  it('the dispatch reaches the ClickHouse handlers', () => {
    const sections = buildContextMenuSections(OBJECT, INPUTS(), ACTIONS);
    const pin = sections.flatMap((section) => section.items).find((row) => row.id === 'pin');
    expect(pin?.label).toBe('Pin');
    const sql = isMenuTargetLive(
      OBJECT,
      [],
      () => false,
      undefined,
      () => true
    );
    expect(sql).toBe(true);
  });
});

function setupMenu(pins: PinnedResource[] = []) {
  const resourcePins = signal<readonly PinnedResource[]>(pins);
  const tree = {
    profileOf: vi.fn(() => ({ configRevision: 2, name: 'Events' })),
    refresh: vi.fn(() => true),
    revealOf: vi.fn(async () => ({ open: ['connection:ch1'], row: 'pr:o' })),
    isLive: vi.fn(() => true)
  };
  const deps = {
    clipboard: { writeText: vi.fn(async () => {}) },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
    modals: { openRegistry: vi.fn() },
    editorBuffer: { requestFocus: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    trpc: {
      providerCatalog: {
        pin: { mutate: vi.fn(async () => ({ pinId: 'pp:x' })) },
        ddl: { query: vi.fn(async () => ({ text: 'CREATE TABLE events.hits', truncated: false })) }
      },
      tab: {
        openDatabaseMap: { mutate: vi.fn(async () => ({ tab: null, existed: true })) },
        addClusterMonitor: { mutate: vi.fn(async () => ({ id: 'monitor-1' })) }
      },
      providerTabs: { create: { mutate: vi.fn(async () => ({ id: 'tab-1' })) } },
      // The tree's Drop and Clear All Rows.
      providerActions: {
        prepare: {
          mutate: vi.fn(async () => ({
            token: '00000000-0000-4000-8000-000000000001',
            expiresAt: 0,
            text: 'DROP TABLE IF EXISTS `events`.`hits`',
            command: 'DROP TABLE',
            statementClass: 'ddl',
            reasons: ['drop'],
            reasonLabels: ['DROP'],
            writeProtected: false,
            connectionName: 'Events',
            database: 'events',
            schema: null
          }))
        },
        execute: { mutate: vi.fn(async () => ({ operationId: 'op', status: 'success' })) }
      }
    }
  };
  const unpinResource = vi.fn(async () => {});
  const expandItems = vi.fn();
  const setFocused = vi.fn();
  const closeMenu = vi.fn();
  const editConnection = vi.fn();
  const deleteConnection = vi.fn();
  const def = defineController((ctx) =>
    createClickhouseMenu(ctx, {
      tree,
      resourcePins,
      unpinResource,
      closeMenu,
      editConnection,
      deleteConnection,
      expandedItems: signal([]),
      setExpandedItems: vi.fn(),
      expandItems,
      setFocused
    })
  );
  const c = createTestController(def, { deps: deps as never, props: undefined as never });
  return {
    menu: c.api,
    deps,
    tree,
    unpinResource,
    expandItems,
    setFocused,
    closeMenu,
    editConnection,
    deleteConnection,
    c
  };
}

describe('what the ClickHouse rows do', () => {
  it('Drop and Clear All Rows ask with the statement and run with the token', async () => {
    const { menu, deps, c } = setupMenu();
    menu.actions.dropObject(OBJECT as never);
    await vi.waitFor(() => expect(deps.trpc.providerActions.execute.mutate).toHaveBeenCalled());
    expect(deps.trpc.providerActions.prepare.mutate).toHaveBeenCalledWith({
      connectionId: 'ch1',
      action: 'drop',
      locator: OBJECT.locator
    });
    expect(deps.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete Table', confirmLabel: 'Delete' })
    );
    expect(deps.trpc.providerActions.execute.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'drop',
        writeReviewToken: '00000000-0000-4000-8000-000000000001'
      })
    );
    menu.actions.truncate(OBJECT as never);
    await vi.waitFor(() =>
      expect(deps.trpc.providerActions.prepare.mutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'truncate' })
      )
    );
    c.dispose();
  });

  it("a database's Rename names the database; its Drop asks with Drop Database", async () => {
    const { menu, deps, c } = setupMenu();
    const target = { type: 'clickhouseDatabase', ...base, rowId: 'pr:d', locator: DB } as const;
    menu.actions.rename(target as never);
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('rename-collection', {
      connectionId: 'ch1',
      connectionName: 'Events',
      dbName: 'events',
      currentCollectionName: 'events',
      sql: { locator: DB }
    });
    menu.actions.dropObject(target as never);
    await vi.waitFor(() => expect(deps.trpc.providerActions.execute.mutate).toHaveBeenCalled());
    expect(deps.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Drop Database', confirmLabel: 'Drop Database' })
    );
    c.dispose();
  });

  it("Rename opens MongoDB's rename window with the locator", () => {
    const { menu, deps, c } = setupMenu();
    menu.actions.rename(OBJECT as never);
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('rename-collection', {
      connectionId: 'ch1',
      connectionName: 'Events',
      dbName: 'events',
      currentCollectionName: 'odd`name',
      sql: { locator: TABLE }
    });
    c.dispose();
  });

  it('Copy writes the backtick-quoted name, and a database its bare name', async () => {
    const { menu, deps, c } = setupMenu();
    menu.actions.copyIdentifier(OBJECT);
    menu.actions.copyIdentifier({
      type: 'clickhouseDatabase',
      ...base,
      rowId: 'pr:d',
      locator: DB
    });
    expect(deps.clipboard.writeText.mock.calls).toEqual([['`events`.`odd\\`name`'], ['events']]);
    c.dispose();
  });

  it("Database Map opens the database's map tab", async () => {
    const { menu, deps, c } = setupMenu();
    menu.actions.openDatabaseMap({
      type: 'clickhouseDatabase',
      ...base,
      rowId: 'pr:d',
      locator: DB
    });
    await Promise.resolve();
    expect(deps.trpc.tab.openDatabaseMap.mutate).toHaveBeenCalledWith({
      connectionId: 'ch1',
      dbName: 'events',
      title: 'Map: events'
    });
    c.dispose();
  });

  it('Pin sends the locator; Unpin removes the pin the sidecar names', async () => {
    const { menu, deps, unpinResource, c } = setupMenu();
    menu.actions.pin(OBJECT);
    expect(deps.trpc.providerCatalog.pin.mutate).toHaveBeenCalledWith({
      connectionId: 'ch1',
      locator: TABLE
    });
    menu.actions.unpin(OBJECT);
    expect(unpinResource).toHaveBeenCalledWith(clickhousePinId('ch1', TABLE));
    c.dispose();
  });

  it('Reveal opens the path and focuses the row', async () => {
    const { menu, expandItems, setFocused, c } = setupMenu();
    menu.actions.reveal({
      type: 'clickhousePin',
      ...base,
      pinId: 'pp:x',
      locator: TABLE,
      displayName: 'x',
      unavailable: false
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(expandItems).toHaveBeenCalledWith(['connection:ch1']);
    expect(setFocused).toHaveBeenCalledWith('pr:o');
    c.dispose();
  });

  it('a ClickHouse pin gives its own target, and lives while the pin list holds it', () => {
    const pin: PinnedResource = {
      id: 'pp:x',
      providerId: 'clickhouse',
      connectionId: 'ch1',
      connectionName: 'Events',
      displayName: 'events.hits',
      kind: 'table',
      unavailable: false,
      locator: TABLE
    };
    const { menu, tree, c } = setupMenu([pin]);
    const target = pinnedResourceTarget('pp:x', [pin], tree) as ClickhouseMenuTarget;
    expect(target).toMatchObject({ type: 'clickhousePin', locator: TABLE, configRevision: 2 });
    expect(menu.isLive(target)).toBe(true);
    expect(menu.isLive({ ...target, pinId: 'pp:gone' } as ClickhouseMenuTarget)).toBe(false);
    c.dispose();
  });
});

describe('the dialogs and reads each ClickHouse row opens', () => {
  const VIEW = { ...OBJECT, locator: { ...TABLE, kind: 'view' } } as ClickhouseMenuTarget;
  const DICTIONARY = {
    ...OBJECT,
    locator: { ...TABLE, kind: 'dictionary' }
  } as ClickhouseMenuTarget;
  const DATABASE = { type: 'clickhouseDatabase', ...base, rowId: 'pr:d', locator: DB } as const;
  const DATABASE_PIN = {
    type: 'clickhousePin',
    ...base,
    pinId: 'pp:db',
    locator: DB,
    displayName: 'events',
    unavailable: false
  } as const;
  const onTable = { connectionId: 'ch1', dbName: 'events', collectionName: 'odd`name' };
  type Action = keyof ReturnType<typeof setupMenu>['menu']['actions'];

  it.each<[Action, string, ClickhouseMenuTarget, string | null, object | null]>([
    [
      'openDetails',
      'table',
      OBJECT,
      'clickhouse-resource-details',
      { connectionId: 'ch1', connectionName: 'Events', locator: TABLE }
    ],
    ['openDetails', 'database pin', DATABASE_PIN, null, null],
    ['exportTable', 'table', OBJECT, 'export-collection', { ...onTable, sql: { locator: TABLE } }],
    ['exportTable', 'dictionary', DICTIONARY, null, null],
    ['exportTable', 'database pin', DATABASE_PIN, null, null],
    [
      'importTable',
      'table',
      OBJECT,
      'import-into-collection',
      { ...onTable, sql: { locator: TABLE } }
    ],
    ['importTable', 'view', VIEW, null, null],
    ['generateData', 'table', OBJECT, 'generate-data', { ...onTable, sql: { locator: TABLE } }],
    ['generateData', 'view', VIEW, null, null],
    ['openSchema', 'table', OBJECT, 'analyze-schema', { ...onTable, sql: { locator: TABLE } }],
    ['openSchema', 'dictionary', DICTIONARY, null, null],
    ['openSchema', 'database pin', DATABASE_PIN, null, null],
    [
      'exportDatabase',
      'database',
      DATABASE,
      'export-database',
      { connectionId: 'ch1', dbName: 'events', sql: { providerId: 'clickhouse' } }
    ]
  ])('%s on a %s', (action, _row, target, modal, props) => {
    const { menu, deps, closeMenu, c } = setupMenu();
    (menu.actions[action] as (target: ClickhouseMenuTarget) => void)(target);
    expect(closeMenu).toHaveBeenCalledOnce();
    expect(deps.modals.openRegistry.mock.calls).toEqual(modal ? [[modal, props]] : []);
    c.dispose();
  });

  it('Browse opens a draft of the object, and nothing for a database pin', async () => {
    const { menu, deps, c } = setupMenu();
    menu.actions.browse(DATABASE_PIN);
    menu.actions.browse(OBJECT);
    await vi.waitFor(() => expect(deps.editorBuffer.requestFocus).toHaveBeenCalledWith('tab-1'));
    expect(deps.trpc.providerTabs.create.mutate.mock.calls).toEqual([
      [{ connectionId: 'ch1', browse: TABLE, format: true }]
    ]);
    c.dispose();
  });

  it('Copy DDL reads the object’s CREATE text and copies it; a database pin has none', async () => {
    const { menu, deps, c } = setupMenu();
    menu.actions.copyDdl(DATABASE_PIN);
    menu.actions.copyDdl(OBJECT);
    await vi.waitFor(() => expect(deps.toast.success).toHaveBeenCalledWith('Copied DDL'));
    expect(deps.trpc.providerCatalog.ddl.query.mock.calls).toEqual([
      [{ connectionId: 'ch1', providerId: 'clickhouse', locator: TABLE }]
    ]);
    expect(deps.clipboard.writeText).toHaveBeenCalledWith('CREATE TABLE events.hits');
    c.dispose();
  });

  it('Refresh refreshes the row; Cluster Monitor opens a tab named for the connection', async () => {
    const { menu, deps, tree, c } = setupMenu();
    menu.actions.refresh(DATABASE);
    expect(tree.refresh).toHaveBeenCalledWith('pr:d');
    menu.actions.openClusterMonitor({
      type: 'clickhouseRoot',
      ...base,
      connectionName: 'Events',
      rowId: 'connection:ch1'
    });
    await vi.waitFor(() => expect(deps.trpc.tab.addClusterMonitor.mutate).toHaveBeenCalled());
    expect(deps.trpc.tab.addClusterMonitor.mutate).toHaveBeenCalledWith({
      connectionId: 'ch1',
      title: 'Monitor: Events'
    });
    c.dispose();
  });

  it('Edit and Delete hand the profile on as a connection, named when the tree knows it', () => {
    const { menu, tree, editConnection, deleteConnection, c } = setupMenu();
    const root = {
      type: 'clickhouseRoot',
      ...base,
      connectionName: 'Events',
      rowId: 'connection:ch1'
    } as const;
    menu.actions.editProfile(root);
    tree.profileOf.mockReturnValueOnce(undefined as never);
    menu.actions.deleteProfile(root);
    expect(editConnection).toHaveBeenCalledWith({
      type: 'connection',
      connectionId: 'ch1',
      connectionName: 'Events'
    });
    expect(deleteConnection).toHaveBeenCalledWith({
      type: 'connection',
      connectionId: 'ch1',
      connectionName: ''
    });
    c.dispose();
  });

  it('a failed Pin and a failed Unpin each say why', async () => {
    const { menu, deps, unpinResource, c } = setupMenu();
    deps.trpc.providerCatalog.pin.mutate.mockRejectedValueOnce(new Error('pin list is full'));
    unpinResource.mockRejectedValueOnce('gone');
    menu.actions.pin(OBJECT);
    menu.actions.unpin(DATABASE_PIN);
    await vi.waitFor(() => expect(deps.toast.error).toHaveBeenCalledTimes(2));
    expect(unpinResource).toHaveBeenCalledWith('pp:db');
    expect(deps.toast.error.mock.calls).toEqual(
      expect.arrayContaining([
        ['Could not pin', { detail: 'pin list is full' }],
        ['Could not unpin', { detail: 'gone' }]
      ])
    );
    c.dispose();
  });

  it('Reveal of a row the options hide says where to change them, and opens nothing', async () => {
    const { menu, deps, tree, expandItems, c } = setupMenu();
    tree.revealOf.mockResolvedValueOnce({
      hidden: "The connection's database filter hides the database events."
    } as never);
    menu.actions.reveal({ ...DATABASE_PIN, displayName: 'events.hits' });
    await vi.waitFor(() => expect(deps.toast.info).toHaveBeenCalled());
    expect(deps.toast.info).toHaveBeenCalledWith('events.hits is hidden in the tree', {
      detail:
        "The connection's database filter hides the database events. Change it in the connection's options."
    });
    expect(expandItems).not.toHaveBeenCalled();
    c.dispose();
  });

  it("the menu's facts: the pins it holds, and Reveal only with the profile there", () => {
    const pin: PinnedResource = {
      id: 'pp:x',
      providerId: 'clickhouse',
      connectionId: 'ch1',
      connectionName: 'Events',
      displayName: 'events.hits',
      kind: 'table',
      unavailable: false,
      locator: TABLE
    };
    const { menu, tree, c } = setupMenu([pin]);
    expect(menu.inputsOf(OBJECT)).toEqual({ pinIds: new Set(['pp:x']), canReveal: true });
    tree.profileOf.mockReturnValueOnce(undefined as never);
    expect(menu.inputsOf(OBJECT).canReveal).toBe(false);
    // A row that is not a pin lives while the tree draws it.
    tree.isLive.mockReturnValueOnce(false);
    expect(menu.isLive(OBJECT)).toBe(false);
    expect(menu.isLive(OBJECT)).toBe(true);
    c.dispose();
  });
});

describe('the ClickHouse hover cards', () => {
  const tableItem: ClickhouseCatalogItem = {
    id: 'pr:t',
    locator: TABLE,
    kind: 'table',
    name: 'hits',
    parentKey: 'k',
    hasChildren: false,
    metadata: {
      kind: 'table',
      engine: 'ReplacingMergeTree',
      comment: '',
      totalRows: '1200',
      totalBytes: '4096'
    }
  };

  it('a table draws the collection card with its engine, its rows and its bytes', () => {
    expect(
      clickhousePreviewData({
        connectionId: 'ch1',
        connectionName: 'Events',
        item: tableItem,
        listings: new Map()
      })
    ).toEqual({
      type: 'collection',
      data: {
        collectionName: 'hits',
        connectionName: 'Events',
        dbName: 'events',
        kindLabel: 'ReplacingMergeTree table',
        documentCount: 1200,
        countNoun: 'rows',
        storageSize: 4096,
        suggestions: []
      }
    });
  });

  it("the root draws the connection card from the profile's view", () => {
    const card = clickhousePreviewData(
      { connectionId: 'ch1', connectionName: 'Events', listings: new Map() },
      {
        online: true,
        view: {
          id: 'ch1',
          providerId: 'clickhouse',
          availability: 'available',
          config: {
            host: 'ch.example',
            port: 8443,
            database: 'events',
            tls: { mode: 'verify-system' },
            resultCap: 1000,
            queryTimeoutMs: 30_000,
            accessMode: 'read-only',
            username: 'analyst'
          },
          settings: { storeResultDocs: 'on', writeProtection: false }
        } as never
      }
    );
    expect(card).toMatchObject({
      type: 'connection',
      data: {
        engine: 'ClickHouse',
        host: 'ch.example:8443/events',
        sslEnabled: true,
        sshEnabled: false,
        isOnline: true,
        extraRows: [
          { label: 'Access', value: 'Read-only' },
          { label: 'User', value: 'analyst' }
        ]
      }
    });
  });
});
