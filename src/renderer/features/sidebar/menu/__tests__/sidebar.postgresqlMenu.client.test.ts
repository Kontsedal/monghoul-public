import { computed, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  buildContextMenuSections,
  type ContextMenuActions
} from '@renderer/features/sidebar/menu/sidebar.menu';
import {
  type PostgresqlMenuInputs,
  postgresqlPinIdOf
} from '@renderer/features/sidebar/menu/sidebar.postgresqlMenu';
import {
  createPostgresqlMenu,
  pinnedResourceTarget
} from '@renderer/features/sidebar/menu/sidebar.postgresqlMenuActions';
import type { PostgresqlTree } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlTree';
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import type {
  ContextMenuTarget,
  PostgresqlMenuTarget
} from '@renderer/features/sidebar/sidebar.targets';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import { qualifiedName } from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  navigationGroupId,
  postgresqlResourceRowId,
  postgresqlRevealPath
} from '@shared/providers/postgresql/postgresqlNavigation';
import { describe, expect, it, vi } from 'vitest';

/**
 * PostgreSQL's menus: each row kind's rows, the checked setting, Pin or Unpin by the pin list,
 * Reveal, the handlers' captured targets, and the names Copy writes.
 */

const DB = { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' } as const;
const SCHEMA = { ...DB, kind: 'schema', schema: 'sales' } as const;
const TABLE = { ...DB, kind: 'table', schema: 'sales', name: 'orders' } as const;
const ROUTINE: PostgresqlLocator = {
  ...DB,
  kind: 'function',
  schema: 'sales',
  name: 'area',
  inputTypes: [
    { schema: 'pg_catalog', name: 'int4' },
    { schema: 'geo', name: 'Point "2D"' }
  ]
};
const base = { connectionId: 'pg1', configRevision: 3 };

const ACTIONS = new Proxy({} as ContextMenuActions, {
  get: (_, name) => (name === 'postgresql' ? new Proxy({}, { get: () => vi.fn() }) : vi.fn())
});

const INPUTS = (patch: Partial<PostgresqlMenuInputs> = {}) => ({
  isOnline: false,
  isPinned: false,
  snippets: [],
  postgresql: {
    pinIds: new Set<string>(),
    canReveal: true,
    ...patch
  }
});

const rows = (target: ContextMenuTarget, patch: Partial<PostgresqlMenuInputs> = {}) =>
  buildContextMenuSections(target, INPUTS(patch), ACTIONS).flatMap((section) =>
    section.items.map((row: ActionMenuRow) => row)
  );
const ids = (target: ContextMenuTarget, patch: Partial<PostgresqlMenuInputs> = {}) =>
  rows(target, patch).map((row) => row.id);

describe('the rows of each PostgreSQL row kind', () => {
  it('the root connects when offline and disconnects when online', () => {
    const root: ContextMenuTarget = {
      type: 'postgresqlRoot',
      ...base,
      connectionName: 'A',
      rowId: 'connection:pg1'
    };
    expect(rows(root)[0]).toMatchObject({ id: 'connect', label: 'Connect' });
    const online = buildContextMenuSections(root, { ...INPUTS(), isOnline: true }, ACTIONS);
    expect(online[0]?.items[0]).toMatchObject({ id: 'disconnect', label: 'Disconnect' });
  });

  it('root, database, schema, group, object, pin and status rows', () => {
    expect(
      ids({ type: 'postgresqlRoot', ...base, connectionName: 'A', rowId: 'connection:pg1' })
      // `Show System Schemas` moved into the connection's options. The Cluster
      // Monitor beside Refresh, as on a MongoDB connection. Connect first.
    ).toEqual(['connect', 'refresh', 'refresh-all', 'cluster-monitor', 'edit', 'delete']);
    // The Database Map, in MongoDB's analysis section; Export Database in MongoDB's data section.
    // Create Table opens its dialog, beside Refresh as MongoDB's Create Collection.
    expect(ids({ type: 'postgresqlDatabase', ...base, rowId: 'pr:d', locator: DB })).toEqual([
      'refresh',
      'create-table',
      'export-database',
      'database-map',
      'copy-name'
    ]);
    expect(ids({ type: 'postgresqlSchema', ...base, rowId: 'pr:s', locator: SCHEMA })).toEqual([
      'copy-name',
      'refresh',
      'create-table',
      'rename',
      'drop'
    ]);
    expect(
      ids({
        type: 'postgresqlGroup',
        ...base,
        rowId: 'nav:g',
        schema: SCHEMA,
        groupId: 'tables',
        label: 'Tables'
      })
    ).toEqual(['refresh', 'collapse']);
    const object = {
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:o',
      locator: TABLE,
      label: 'orders'
    } as const;
    // A relation opens its SELECT draft first; a table imports.
    expect(ids(object)).toEqual([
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
      // The Maintenance submenu and the table dialogs' rows (2.1.0).
      'maintenance',
      // Rename, then the New submenu of the table dialogs (2.1.0).
      'rename',
      'new',
      'clear-rows',
      'drop'
    ]);
    const pin = {
      type: 'postgresqlPin',
      ...base,
      pinId: 'pp:x',
      locator: TABLE,
      displayName: 'sales.orders',
      unavailable: true
    } as const;
    expect(ids(pin)).toEqual([
      'browse',
      'details',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'unpin',
      'reveal'
    ]);
    // No profile to reveal in: no Reveal row.
    expect(ids(pin, { canReveal: false })).toEqual([
      'browse',
      'details',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'unpin'
    ]);
    const status = { type: 'catalogStatus', ...base, rowId: 'status:x', listId: 'x' } as const;
    expect(ids({ ...status, action: 'retry' })).toEqual(['retry']);
    expect(ids({ ...status, action: 'loadMore' })).toEqual(['load-more']);
  });

  it.each([
    ['table', true],
    ['view', true],
    ['materialized-view', true],
    ['foreign-table', true],
    ['sequence', false],
    ['type', false]
  ] as const)('a %s offers Browse: %s', (kind, offered) => {
    const object = {
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:o',
      locator: { ...TABLE, kind } as unknown as typeof TABLE,
      label: 'orders'
    } as const;
    expect(ids(object).includes('browse')).toBe(offered);
    // A relation exports; a sequence or a type has no rows.
    expect(ids(object).includes('export-table')).toBe(offered);
    expect(ids(object).includes('analyze-schema')).toBe(offered);
    // Only a table takes an import; a pin has none (above).
    expect(ids(object).includes('import-table')).toBe(kind === 'table');
    // Generate Data follows Import's rule: a table only.
    expect(ids(object).includes('generate-data')).toBe(kind === 'table');
  });

  it('a table of a system schema offers no import', () => {
    const object = {
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:o',
      locator: { ...TABLE, schema: 'pg_catalog' },
      label: 'pg_class'
    } as const;
    expect(ids(object).includes('import-table')).toBe(false);
    expect(ids(object).includes('generate-data')).toBe(false);
  });

  it.each([
    ['table', ['clear-rows', 'drop'], 'Drop Table'],
    ['view', ['drop'], 'Drop View'],
    ['materialized-view', ['drop'], 'Drop Materialized View'],
    ['foreign-table', [], ''],
    ['sequence', [], '']
  ] as const)('a %s has the destructive rows %j', (kind, destructive, label) => {
    const object = {
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:o',
      locator: { ...TABLE, kind } as unknown as typeof TABLE,
      label: 'orders'
    } as const;
    const all = rows(object);
    expect(all.map((row) => row.id).filter((id) => id === 'clear-rows' || id === 'drop')).toEqual([
      ...destructive
    ]);
    if (label) expect(all.find((row) => row.id === 'drop')?.label).toBe(label);
    // A pin has no destructive row (plan SD-E).
    const pin = {
      type: 'postgresqlPin',
      ...base,
      pinId: 'pp:x',
      locator: object.locator,
      displayName: 'x',
      unavailable: false
    } as const;
    expect(ids(pin)).not.toContain('drop');
  });

  it.each([
    // The Create rows are gone: the filter below shows none comes back.
    ['table', ['rename', 'new']],
    ['view', ['rename']],
    ['materialized-view', ['rename', 'create-index']],
    ['foreign-table', []],
    ['sequence', []],
    ['type', []]
  ] as const)('a %s has the structure rows %j, before the destructive ones', (kind, rowIds) => {
    const object = {
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:o',
      locator: { ...TABLE, kind } as unknown as typeof TABLE,
      label: 'orders'
    } as const;
    const all = ids(object);
    const structure = ['new', 'create-index', 'rename'];
    expect(all.filter((id) => structure.includes(id))).toEqual([...rowIds]);
    if (rowIds.length > 0 && all.includes('drop')) {
      expect(all.indexOf('rename')).toBeLessThan(all.indexOf('drop'));
    }
    // A pin has no structure row.
    const pin = {
      type: 'postgresqlPin',
      ...base,
      pinId: 'pp:x',
      locator: object.locator,
      displayName: 'x',
      unavailable: false
    } as const;
    expect(ids(pin).filter((id) => structure.includes(id))).toEqual([]);
  });

  it('a system schema and its objects offer no row that writes', () => {
    const writes = ['create-table', 'create-view', 'create-index', 'rename', 'clear-rows', 'drop'];
    for (const schema of ['pg_catalog', 'information_schema', 'pg_toast']) {
      const schemaRow = {
        type: 'postgresqlSchema',
        ...base,
        rowId: 'pr:s',
        locator: { ...SCHEMA, schema }
      } as const;
      expect(ids(schemaRow).filter((id) => writes.includes(id))).toEqual([]);
      const table = {
        type: 'postgresqlObject',
        ...base,
        rowId: 'pr:o',
        locator: { ...TABLE, schema },
        label: 'pg_class'
      } as const;
      expect(ids(table).filter((id) => writes.includes(id))).toEqual([]);
      // Reading stays: Browse and the details.
      expect(ids(table)).toContain('browse');
    }
  });

  it('offers the Cluster Monitor', () => {
    const root: ContextMenuTarget = {
      type: 'postgresqlRoot',
      ...base,
      connectionName: 'A',
      rowId: 'connection:pg1'
    };
    const monitor = rows(root).find((row) => row.id === 'cluster-monitor');
    expect(monitor).toMatchObject({ label: 'Cluster Monitor' });
  });

  it('labels name their scope and carry F5', () => {
    const root = rows({ type: 'postgresqlRoot', ...base, connectionName: 'A', rowId: 'r' });
    expect(root[1]).toMatchObject({ label: 'Refresh Databases', shortcut: 'F5' });
    const group = rows({
      type: 'postgresqlGroup',
      ...base,
      rowId: 'nav:g',
      schema: SCHEMA,
      groupId: 'views',
      label: 'Views'
    });
    expect(group[0]).toMatchObject({ label: 'Refresh Views', shortcut: 'F5' });
    // A database's Refresh names the schemas.
    const database = rows({ type: 'postgresqlDatabase', ...base, rowId: 'pr:db', locator: DB });
    expect(database.find((row) => row.id === 'refresh')).toMatchObject({
      label: 'Refresh Schemas',
      shortcut: 'F5'
    });
    const routine = rows({
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:f',
      locator: ROUTINE,
      label: 'area'
    } as ContextMenuTarget);
    expect(routine.find((row) => row.id === 'copy-name')?.label).toBe('Copy Signature');
  });

  it('Pin or Unpin by the pin list', () => {
    const object = {
      type: 'postgresqlObject',
      ...base,
      rowId: 'pr:o',
      locator: TABLE,
      label: 'orders'
    } as const;
    const pinned = new Set([postgresqlPinIdOf('pg1', TABLE)]);
    expect(ids(object, { pinIds: pinned })).toContain('unpin');
    expect(ids(object)).toContain('pin');
  });
});

describe('names and paths', () => {
  it('qualifiedName quotes each part, and a routine names its input types', () => {
    expect(qualifiedName(DB)).toBe('"shop"');
    expect(qualifiedName(SCHEMA)).toBe('"sales"');
    expect(qualifiedName({ ...TABLE, schema: 'a.b', name: 'x "y"' })).toBe('"a.b"."x ""y"""');
    // Every type part quoted: `"char"` and `"any"` stay themselves.
    expect(qualifiedName(ROUTINE)).toBe(
      '"sales"."area"("pg_catalog"."int4", "geo"."Point ""2D""")'
    );
    const charout = {
      ...ROUTINE,
      name: 'charout',
      inputTypes: [{ schema: 'pg_catalog', name: 'char' }]
    };
    expect(qualifiedName(charout)).toBe('"sales"."charout"("pg_catalog"."char")');
  });

  it('a reveal opens the root, the database and the schema; another kind its Other objects row', () => {
    expect(postgresqlRevealPath('pg1', TABLE)).toEqual({
      open: [
        'connection:pg1',
        postgresqlResourceRowId('pg1', DB),
        postgresqlResourceRowId('pg1', SCHEMA)
      ],
      row: postgresqlResourceRowId('pg1', TABLE)
    });
    expect(postgresqlRevealPath('pg1', ROUTINE).open.at(-1)).toBe(
      navigationGroupId('pg1', SCHEMA, 'other')
    );
    expect(postgresqlRevealPath('pg1', SCHEMA).open).toEqual([
      'connection:pg1',
      postgresqlResourceRowId('pg1', DB)
    ]);
  });
});

/** Reveal reads the options first: its answer comes a few ticks later. */
const settleReveal = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the handlers', () => {
  function setup(
    pins: PinnedResource[] = [],
    options: {
      reveal?: { open: string[]; row: string } | { hidden: string };
    } = {}
  ) {
    const tree = {
      refresh: vi.fn(() => true),
      loadMore: vi.fn(),
      profileOf: vi.fn((id: string) =>
        id === 'pg1' ? { configRevision: 3, name: 'Analytics' } : undefined
      ),
      memberOf: vi.fn(() => undefined),
      isLive: vi.fn(() => true),
      revealOf: vi.fn(
        async (connectionId: string, locator: PostgresqlLocator) =>
          options.reveal ?? postgresqlRevealPath(connectionId, locator)
      )
    } as unknown as PostgresqlTree;
    const expanded = signal<readonly string[]>(['nav:g']);
    const calls = {
      clipboard: [] as string[],
      modals: [] as [string, unknown][],
      unpinned: [] as string[],
      expanded: [] as string[][],
      focused: [] as (string | null)[],
      edited: [] as unknown[]
    };
    const deps = {
      clipboard: { writeText: async (text: string) => calls.clipboard.push(text) },
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
      modals: { openRegistry: (id: string, props: unknown) => calls.modals.push([id, props]) },
      trpc: {}
    };
    const resourcePins = signal(pins);
    const def = defineController((ctx) =>
      createPostgresqlMenu(ctx, {
        tree,
        resourcePins,
        unpinResource: async (pinId) => {
          calls.unpinned.push(pinId);
        },
        closeMenu: vi.fn(),
        editConnection: (t) => calls.edited.push(t),
        deleteConnection: vi.fn(),
        expandedItems: expanded,
        setExpandedItems: (ids) => expanded.set(ids),
        expandItems: (ids) => calls.expanded.push(ids),
        setFocused: (id) => calls.focused.push(id)
      })
    );
    const c = createTestController(def, { deps: deps as never, props: undefined as never });
    return { menu: c.api, tree, calls, deps, expanded, resourcePins, c };
  }

  const object: PostgresqlMenuTarget = {
    type: 'postgresqlObject',
    ...base,
    rowId: 'pr:o',
    locator: TABLE,
    label: 'orders'
  };

  it("Rename opens MongoDB's window with the locator", () => {
    const { menu, calls } = setup();
    menu.actions.rename(object as never);
    expect(calls.modals).toEqual([
      [
        'rename-collection',
        {
          connectionId: 'pg1',
          connectionName: 'Analytics',
          dbName: TABLE.database,
          currentCollectionName: 'orders',
          sql: { locator: TABLE }
        }
      ]
    ]);
  });

  it("Cluster Monitor opens the connection's monitor tab with MongoDB's title", async () => {
    const { menu, deps, c } = setup();
    const addClusterMonitor = vi.fn(async (input: { connectionId: string; title: string }) => ({
      id: 'tab-monitor',
      type: 'cluster-monitor',
      order: 0,
      active: true,
      pollIntervalMs: 5000,
      ...input
    }));
    Object.assign(deps, { trpc: { tab: { addClusterMonitor: { mutate: addClusterMonitor } } } });
    menu.actions.openClusterMonitor({
      type: 'postgresqlRoot',
      ...base,
      connectionName: 'Analytics',
      rowId: 'connection:pg1'
    });
    await vi.waitFor(() =>
      expect(addClusterMonitor).toHaveBeenCalledWith({
        connectionId: 'pg1',
        title: 'Monitor: Analytics'
      })
    );
    c.dispose();
  });

  it('Copy writes the qualified name; Refresh is the tree refresh; Unpin finds the pin by its ID', async () => {
    const { menu, tree, calls, c } = setup();
    menu.actions.copyIdentifier(object as never);
    await Promise.resolve();
    expect(calls.clipboard).toEqual(['"sales"."orders"']);
    // A database's Copy Name is its bare name, as MongoDB's.
    menu.actions.copyIdentifier({
      type: 'postgresqlDatabase',
      ...base,
      rowId: 'pr:db',
      locator: DB
    });
    await Promise.resolve();
    expect(calls.clipboard.at(-1)).toBe('shop');
    menu.actions.refresh(object as never);
    expect(tree.refresh).toHaveBeenCalledWith('pr:o');
    menu.actions.unpin(object as never);
    await Promise.resolve();
    expect(calls.unpinned).toEqual([postgresqlPinIdOf('pg1', TABLE)]);
    c.dispose();
  });

  it('Open details opens the modal with the captured locator; Edit takes the profile by its ID', () => {
    const { menu, calls, c } = setup();
    menu.actions.openDetails(object as never);
    expect(calls.modals).toEqual([
      [
        'postgresql-resource-details',
        { connectionId: 'pg1', connectionName: 'Analytics', locator: TABLE }
      ]
    ]);
    menu.actions.editProfile({
      type: 'postgresqlRoot',
      ...base,
      connectionName: 'Analytics',
      rowId: 'connection:pg1'
    });
    expect(calls.edited).toEqual([
      { type: 'connection', connectionId: 'pg1', connectionName: 'Analytics' }
    ]);
    c.dispose();
  });

  it('Collapse closes the group; Reveal opens the path and focuses the row', async () => {
    const { menu, calls, expanded, c } = setup();
    menu.actions.collapse({
      type: 'postgresqlGroup',
      ...base,
      rowId: 'nav:g',
      schema: SCHEMA,
      groupId: 'tables',
      label: 'Tables'
    });
    expect(expanded.peek()).toEqual([]);
    menu.actions.reveal({
      type: 'postgresqlPin',
      ...base,
      pinId: 'pp:x',
      locator: TABLE,
      displayName: 'sales.orders',
      unavailable: false
    });
    await settleReveal();
    expect(calls.expanded).toEqual([postgresqlRevealPath('pg1', TABLE).open]);
    expect(calls.focused).toEqual([postgresqlRevealPath('pg1', TABLE).row]);
    c.dispose();
  });

  it('Reveal of a row the tree options hide says why, and opens nothing', async () => {
    const { menu, calls, deps, c } = setup([], {
      reveal: { hidden: "The connection's tree options hide system schemas." }
    });
    menu.actions.reveal({
      type: 'postgresqlPin',
      ...base,
      pinId: 'pp:x',
      locator: TABLE,
      displayName: 'sales.orders',
      unavailable: false
    });
    await settleReveal();
    expect(calls.expanded).toEqual([]);
    expect(calls.focused).toEqual([]);
    expect(deps.toast.info).toHaveBeenCalledWith('sales.orders is hidden in the tree', {
      detail:
        "The connection's tree options hide system schemas. Change it in the connection's options."
    });
    c.dispose();
  });

  it('a pin target lives while the pin is in the list and its profile is there', () => {
    const pin: PinnedResource = {
      id: 'pp:x',
      providerId: 'postgresql',
      connectionId: 'pg1',
      connectionName: 'Analytics',
      displayName: 'sales.orders',
      kind: 'table',
      unavailable: true,
      locator: TABLE
    };
    const { menu, tree, c } = setup([pin]);
    const target = pinnedResourceTarget('pp:x', [pin], tree) as PostgresqlMenuTarget;
    expect(target).toMatchObject({ type: 'postgresqlPin', configRevision: 3, unavailable: true });
    expect(menu.isLive(target)).toBe(true);
    expect(menu.isLive({ ...target, pinId: 'pp:gone' } as PostgresqlMenuTarget)).toBe(false);
    expect(pinnedResourceTarget('pp:none', [pin], tree)).toBeNull();
    c.dispose();
  });

  it('a pin target dies with a new revision of its profile', () => {
    const pin: PinnedResource = {
      id: 'pp:x',
      providerId: 'postgresql',
      connectionId: 'pg1',
      connectionName: 'Analytics',
      displayName: 'sales.orders',
      kind: 'table',
      unavailable: false,
      locator: TABLE
    };
    const { menu, tree, c } = setup([pin]);
    const target = pinnedResourceTarget('pp:x', [pin], tree) as PostgresqlMenuTarget;
    vi.mocked(tree.isLive).mockReturnValue(false);
    expect(menu.isLive(target)).toBe(false);
    c.dispose();
  });

  it('the inputs follow the pin list', () => {
    const { menu, resourcePins, c } = setup([]);
    const pinned = computed(() =>
      menu.inputsOf(object).pinIds.has(postgresqlPinIdOf('pg1', TABLE))
    );
    expect(pinned.value).toBe(false);
    resourcePins.set([
      {
        id: postgresqlPinIdOf('pg1', TABLE),
        providerId: 'postgresql',
        connectionId: 'pg1',
        connectionName: 'Analytics',
        displayName: 'sales.orders',
        kind: 'table',
        unavailable: false,
        locator: TABLE
      }
    ]);
    expect(pinned.value).toBe(true);
    c.dispose();
  });

  it('a status line runs its own action', () => {
    const { menu, tree, c } = setup();
    const status = { type: 'catalogStatus', ...base, rowId: 'status:x', listId: 'x' } as const;
    menu.actions.runStatus({ ...status, action: 'loadMore' });
    expect(tree.loadMore).toHaveBeenCalledWith('x');
    expect(tree.refresh).not.toHaveBeenCalled();
    menu.actions.runStatus({ ...status, action: 'retry' });
    expect(tree.refresh).toHaveBeenCalledWith('x');
    c.dispose();
  });
});
