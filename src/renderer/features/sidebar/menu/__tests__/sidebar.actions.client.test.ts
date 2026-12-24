import { SIDEBAR_ACTION_REGISTRY } from '@renderer/features/sidebar/menu/sidebar.actions';
import {
  buildContextMenuSections,
  type ContextMenuActions,
  type ContextMenuInputs,
  createSidebarActionMenu,
  isMenuTargetLive,
  isMenuTargetOnline,
  sidebarActionHandlers
} from '@renderer/features/sidebar/menu/sidebar.menu';
import {
  CONNECTS_FIRST,
  postgresqlPinIdOf
} from '@renderer/features/sidebar/menu/sidebar.postgresqlMenu';
import type { ContextMenuTarget } from '@renderer/features/sidebar/sidebar.types';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import { createActionMenu } from '@renderer/workspace/providers/actionMenu';
import { createActionRegistry } from '@renderer/workspace/providers/providerActions';
import { describe, expect, it, vi } from 'vitest';

/**
 * The action registry and MongoDB's sidebar actions. Every row of every connection-tree menu is
 * built from a registered action that acts on the row's target kind, with the action's feature ID,
 * so hiding a feature hides the same rows as before. Every action ID dispatches its own handler.
 */

const base = { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' };
const pg = { connectionId: 'pg1', configRevision: 1 };
const PG_DB = { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' } as const;
const PG_SCHEMA = { ...PG_DB, kind: 'schema', schema: 'sales' } as const;
const PG_TABLE = { ...PG_DB, kind: 'table', schema: 'sales', name: 'orders' } as const;
const TARGETS: ContextMenuTarget[] = [
  { type: 'connection', connectionId: 'c1', connectionName: 'Local' },
  { type: 'database', connectionId: 'c1', dbName: 'shop' },
  { type: 'collection', ...base },
  { type: 'indexes', ...base },
  { type: 'schema', ...base },
  { type: 'validation', ...base },
  { type: 'index', ...base, indexName: 'name_1' },
  { type: 'favorite', favoriteId: 'f1', favoriteType: 'query', name: 'Orders' },
  // PostgreSQL's rows.
  { type: 'postgresqlRoot', ...pg, connectionName: 'Analytics', rowId: 'connection:pg1' },
  { type: 'postgresqlDatabase', ...pg, rowId: 'pr:db', locator: PG_DB },
  { type: 'postgresqlSchema', ...pg, rowId: 'pr:schema', locator: PG_SCHEMA },
  {
    type: 'postgresqlGroup',
    ...pg,
    rowId: 'nav:tables',
    schema: PG_SCHEMA,
    groupId: 'tables',
    label: 'Tables'
  },
  { type: 'postgresqlObject', ...pg, rowId: 'pr:orders', locator: PG_TABLE, label: 'orders' },
  {
    type: 'postgresqlPin',
    ...pg,
    pinId: postgresqlPinIdOf('pg1', PG_TABLE),
    locator: PG_TABLE,
    displayName: 'sales.orders',
    unavailable: false
  },
  { type: 'catalogStatus', ...pg, rowId: 'status:pr:db', listId: 'pr:db', action: 'retry' },
  { type: 'catalogStatus', ...pg, rowId: 'status:pr:db', listId: 'pr:db', action: 'loadMore' },
  // A hidden row's menu: last, so the cases above keep their indexes.
  { type: 'hiddenRow', connectionId: 'c1' }
];

/** ClickHouse rows, for the actions only ClickHouse menus use. */
const CH_DB = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'database',
  database: 'events'
} as const;
const CH_TARGETS: ContextMenuTarget[] = [
  { type: 'clickhouseDatabase', ...pg, rowId: 'pr:ch', locator: CH_DB },
  {
    type: 'clickhouseObject',
    ...pg,
    rowId: 'pr:hits',
    locator: { ...CH_DB, kind: 'table', name: 'hits' },
    label: 'hits'
  }
];

/** A Redis root and database: Browse Keys and Export Keys are actions no other target has. */
const REDIS_TARGETS: ContextMenuTarget[] = [
  {
    type: 'redisRoot',
    connectionId: 'rd1',
    configRevision: 1,
    connectionName: 'Sessions',
    rowId: 'connection:rd1'
  },
  {
    type: 'redisDatabase',
    connectionId: 'rd1',
    configRevision: 1,
    rowId: 'pr:db0',
    locator: { version: 1, providerId: 'redis', kind: 'database', database: 0 }
  }
];

// SQLite's own action is the root's Create Table; its other rows are the shared catalog actions.
const SQLITE_TARGETS: ContextMenuTarget[] = [
  {
    type: 'sqliteRoot',
    connectionId: 'sq1',
    configRevision: 1,
    connectionName: 'Inventory',
    rowId: 'connection:sq1'
  }
];

/** Every handler a stub, so building a menu runs nothing. */
const ACTIONS = new Proxy({} as ContextMenuActions, {
  get: (_, name) => (name === 'postgresql' ? new Proxy({}, { get: () => vi.fn() }) : vi.fn())
});

/** Handlers that record the name of each method called and its arguments. */
function recordingActions(): { actions: ContextMenuActions; calls: [string, unknown[]][] } {
  const calls: [string, unknown[]][] = [];
  const record =
    (prefix: string) =>
    (_: unknown, name: string | symbol) =>
    (...args: unknown[]) => {
      calls.push([`${prefix}${String(name)}`, args]);
    };
  // The PostgreSQL handlers are one nested bag: `postgresql.refresh` and so on, and the
  // ClickHouse handlers another.
  const postgresql = new Proxy({}, { get: record('postgresql.') });
  const clickhouse = new Proxy({}, { get: record('clickhouse.') });
  // The SQL table dialogs' rows, one bag for the three engines.
  const tableDesign = new Proxy({}, { get: record('tableDesign.') });
  const actions = new Proxy({} as ContextMenuActions, {
    get: (target, name) =>
      name === 'postgresql'
        ? postgresql
        : name === 'clickhouse'
          ? clickhouse
          : name === 'tableDesign'
            ? tableDesign
            : record('')(target, name)
  });
  return { actions, calls };
}

function inputs(flag: boolean): ContextMenuInputs {
  return {
    isOnline: flag,
    // An online connection here signs in with MONGODB-OIDC: its menu has Sign Out.
    usesOidc: flag,
    isPinned: flag,
    snippets: [{ id: 'find', name: 'Find', code: 'db.c.find()' }],
    postgresql: {
      pinIds: new Set(flag ? [postgresqlPinIdOf('pg1', PG_TABLE)] : []),
      canReveal: flag
    },
    // A shown row offers Hide, and a hidden one Show Again.
    visibility: {
      providerId: 'mongodb',
      connectionId: 'c1',
      path: [],
      name: 'shop',
      hidden: !flag,
      everyDatabase: false,
      lastShown: false,
      listed: []
    }
  };
}

/**
 * Every row of a menu, submenu rows included, with no separator and no submenu parent. A submenu
 * row takes its parent's feature: hiding the parent hides it.
 */
function rowsOf(
  target: ContextMenuTarget,
  flag: boolean,
  actions: ContextMenuActions = ACTIONS
): ActionMenuRow[] {
  const out: ActionMenuRow[] = [];
  const walk = (inherited: string | undefined) => (item: ActionMenuRow) => {
    if (item.separator) return;
    const featureId = item.featureId ?? inherited;
    if (item.children?.length) {
      item.children.forEach(walk(featureId));
      return;
    }
    out.push({ ...item, ...(featureId ? { featureId } : {}) });
  };
  for (const section of buildContextMenuSections(target, inputs(flag), actions)) {
    section.items.forEach(walk(undefined));
  }
  return out;
}

describe('the action registry', () => {
  it('throws on an ID registered twice, and answers ok for an action with no rule', () => {
    const entry = { id: 'x.y.z', label: 'X', icon: 'open' as const, targets: ['a' as const] };
    expect(() => createActionRegistry([entry, entry])).toThrow('Action x.y.z is registered twice');

    const registry = createActionRegistry<'a', { live: boolean }>([
      entry,
      {
        id: 'x.y.off',
        label: 'Off',
        icon: 'edit',
        targets: ['a'],
        availability: (target) =>
          target.live ? { ok: true } : { ok: false, reason: 'Run the query again to edit' }
      }
    ]);
    expect(registry.ids).toEqual(['x.y.z', 'x.y.off']);
    expect(registry.availability('x.y.z', { live: false })).toEqual({ ok: true });
    expect(registry.availability('x.y.off', { live: false })).toEqual({
      ok: false,
      reason: 'Run the query again to edit'
    });
    // An ID the registry does not hold is not available.
    expect(registry.availability('unknown', { live: true }).ok).toBe(false);
  });

  it('names every MongoDB sidebar action in the v2 shape', () => {
    for (const id of SIDEBAR_ACTION_REGISTRY.ids) {
      expect(id).toMatch(/^[a-z][a-zA-Z]*(\.[a-zA-Z]+)+$/);
      expect(SIDEBAR_ACTION_REGISTRY.get(id)?.label).not.toBe('');
    }
  });
});

describe('an action menu', () => {
  type Target = { kind: 'a' | 'b'; live: boolean; open: boolean };
  const registry = createActionRegistry<'a' | 'b', Target>([
    { id: 'x.a.run', label: 'Run', icon: 'run', targets: ['a'], featureId: 'f.a', danger: true },
    {
      id: 'x.a.gated',
      label: 'Gated',
      icon: 'open',
      targets: ['a'],
      availability: (t) => (t.open ? { ok: true } : { ok: false, reason: 'It is closed' })
    }
  ]);
  const make = (run = vi.fn()) =>
    createActionMenu({
      registry,
      handlers: { 'x.a.run': run, 'x.a.gated': run },
      kindOf: (t) => t.kind,
      isLive: (t) => t.live
    });
  const live: Target = { kind: 'a', live: true, open: true };

  it('builds a row from the descriptor, and its click dispatches the handler with the target', () => {
    const run = vi.fn();
    const row = make(run).row('x.a.run', live, { rowId: 'run', shortcut: 'F5', arg: 7 });
    expect(row).toMatchObject({
      id: 'run',
      label: 'Run',
      actionId: 'x.a.run',
      shortcut: 'F5',
      danger: true,
      featureId: 'f.a'
    });
    expect(row.disabled).toBeUndefined();
    expect(row.icon).toBeUndefined();
    row.onClick?.();
    expect(run).toHaveBeenCalledWith(live, 7);
  });

  it('shows an unavailable action as a disabled row with its reason, and dispatches nothing', () => {
    const run = vi.fn();
    const menu = make(run);
    const closed = { ...live, open: false };
    expect(menu.row('x.a.gated', closed)).toMatchObject({
      disabled: true,
      disabledReason: 'It is closed'
    });
    expect(menu.dispatch('x.a.gated', closed)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('rechecks the target at the click: a target that left, or of another kind, runs nothing', () => {
    const run = vi.fn();
    const menu = make(run);
    const target = { ...live };
    const row = menu.row('x.a.run', target);
    target.live = false;
    row.onClick?.();
    expect(run).not.toHaveBeenCalled();
    expect(menu.availability('x.a.run', target)).toEqual({
      ok: false,
      reason: 'This item is no longer there'
    });
    expect(menu.dispatch('x.a.run', { ...live, kind: 'b' })).toBe(false);
    expect(menu.dispatch('unknown', live)).toBe(false);
    expect(() => menu.row('unknown', live)).toThrow('Action unknown is not registered');
  });

  it('says why a row ran nothing when its target left after the menu drew it (actions.md)', () => {
    const run = vi.fn();
    const toast = { info: vi.fn() };
    const menu = createActionMenu({
      registry,
      handlers: { 'x.a.run': run, 'x.a.gated': run },
      kindOf: (t: Target) => t.kind,
      isLive: (t: Target) => t.live,
      toast
    });
    const target = { ...live };
    const row = menu.row('x.a.run', target, { label: 'Run Query' });
    const gated = menu.row('x.a.gated', target);
    target.live = false;
    row.onClick?.();
    expect(run).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith('Run Query unavailable', {
      detail: 'This item is no longer there'
    });
    // The rule said no after the menu drew the row.
    target.live = true;
    target.open = false;
    gated.onClick?.();
    expect(toast.info).toHaveBeenLastCalledWith('Gated unavailable', { detail: 'It is closed' });
    // A key's dispatch reads its answer: no message.
    toast.info.mockClear();
    expect(menu.dispatch('x.a.gated', target)).toBe(false);
    expect(toast.info).not.toHaveBeenCalled();
    // A row that runs says nothing.
    target.open = true;
    gated.onClick?.();
    expect(run).toHaveBeenCalledOnce();
    expect(toast.info).not.toHaveBeenCalled();
  });
});

describe("MongoDB's sidebar menus are built from their actions", () => {
  for (const target of TARGETS) {
    for (const flag of [true, false]) {
      it(`every row of the ${target.type} menu (${flag ? 'online' : 'offline'}) names a registered action with its feature`, () => {
        const rows = rowsOf(target, flag);
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) {
          const descriptor = row.actionId ? SIDEBAR_ACTION_REGISTRY.get(row.actionId) : undefined;
          expect(descriptor, `${target.type}/${row.id}`).toBeDefined();
          expect(descriptor?.targets).toContain(target.type);
          expect(descriptor?.featureId, `${target.type}/${row.id}`).toBe(row.featureId);
          // A destructive row and its action agree.
          expect(!!descriptor?.danger, `${target.type}/${row.id} danger`).toBe(!!row.danger);
        }
      });
    }
  }

  it('uses every registered action in some menu', () => {
    const used = new Set<string>();
    for (const target of [...TARGETS, ...CH_TARGETS, ...REDIS_TARGETS, ...SQLITE_TARGETS]) {
      for (const flag of [true, false]) {
        for (const row of rowsOf(target, flag)) if (row.actionId) used.add(row.actionId);
      }
    }
    expect([...used].sort()).toEqual([...SIDEBAR_ACTION_REGISTRY.ids].sort());
  });

  it('registers a handler for every action ID, and none for an ID it does not hold', () => {
    expect(Object.keys(sidebarActionHandlers(ACTIONS)).sort()).toEqual(
      [...SIDEBAR_ACTION_REGISTRY.ids].sort()
    );
  });

  /** The method each action ID reaches, per target kind it acts on. */
  const DISPATCH: [string, ContextMenuTarget['type'], string][] = [
    ['profile.connect', 'connection', 'connect'],
    ['profile.disconnect', 'connection', 'disconnect'],
    ['mongodb.oidc.signOut', 'connection', 'signOutOidc'],
    ['profile.connect', 'postgresqlRoot', 'connectSqlRoot'],
    ['profile.disconnect', 'postgresqlRoot', 'disconnect'],
    ['profile.edit', 'connection', 'editConnection'],
    ['profile.delete', 'connection', 'deleteConnection'],
    ['catalog.refresh', 'connection', 'refreshConnection'],
    ['catalog.refreshAll', 'connection', 'refreshAll'],
    ['catalog.refresh', 'database', 'refreshDatabase'],
    ['catalog.refresh', 'indexes', 'refreshIndexes'],
    ['catalog.copyIdentifier', 'database', 'copyName'],
    ['catalog.copyIdentifier', 'collection', 'copyName'],
    ['profile.editFilter', 'hiddenRow', 'editConnection'],
    ['catalog.hide', 'database', 'changeVisibility'],
    ['catalog.hide', 'collection', 'changeVisibility'],
    ['catalog.hide', 'postgresqlDatabase', 'changeVisibility'],
    ['catalog.hide', 'postgresqlSchema', 'changeVisibility'],
    ['catalog.hide', 'postgresqlObject', 'changeVisibility'],
    ['catalog.show', 'database', 'changeVisibility'],
    ['catalog.show', 'collection', 'changeVisibility'],
    ['catalog.show', 'postgresqlDatabase', 'changeVisibility'],
    ['catalog.show', 'postgresqlSchema', 'changeVisibility'],
    ['catalog.show', 'postgresqlObject', 'changeVisibility'],
    ['mongodb.clusterMonitor.open', 'connection', 'openClusterMonitor'],
    ['mongodb.users.open', 'connection', 'openUserManagement'],
    ['mongodb.database.create', 'connection', 'createDatabase'],
    ['mongodb.database.import', 'connection', 'importDatabase'],
    ['mongodb.collection.create', 'database', 'createCollection'],
    ['mongodb.database.importCollection', 'database', 'importCollectionToDatabase'],
    ['mongodb.database.export', 'database', 'exportDatabase'],
    ['databaseMap.open', 'database', 'openDatabaseMap'],
    ['mongodb.database.calculateSize', 'database', 'calculateDbSize'],
    ['mongodb.database.rename', 'database', 'renameDatabase'],
    ['mongodb.database.drop', 'database', 'dropDatabase'],
    ['mongodb.collection.open', 'collection', 'openCollection'],
    ['mongodb.collection.openSnippet', 'collection', 'openSnippet'],
    ['snippets.customize', 'collection', 'openSnippetSettings'],
    ['mongodb.schema.open', 'collection', 'openSchema'],
    ['mongodb.schema.open', 'schema', 'openSchema'],
    ['mongodb.databaseMap.showCollection', 'collection', 'showOnDatabaseMap'],
    ['mongodb.collection.calculateSize', 'collection', 'calculateCollectionStats'],
    ['pins.pin', 'collection', 'pinCollection'],
    ['pins.unpin', 'collection', 'unpinCollection'],
    ['mongodb.collection.import', 'collection', 'importIntoCollection'],
    ['mongodb.collection.export', 'collection', 'exportCollection'],
    ['mongodb.collection.generateData', 'collection', 'generateData'],
    ['mongodb.index.create', 'collection', 'createIndex'],
    ['mongodb.index.create', 'indexes', 'createIndex'],
    ['mongodb.validation.open', 'collection', 'openValidationRules'],
    ['mongodb.validation.open', 'validation', 'openValidationRules'],
    ['mongodb.validation.remove', 'validation', 'removeValidation'],
    ['mongodb.collection.rename', 'collection', 'renameCollection'],
    ['mongodb.collection.clear', 'collection', 'clearCollection'],
    ['mongodb.collection.drop', 'collection', 'deleteCollection'],
    ['mongodb.index.rebuild', 'index', 'rebuildIndex'],
    ['mongodb.index.drop', 'index', 'dropIndex'],
    ['favorite.open', 'favorite', 'openFavorite'],
    ['favorite.assignConnection', 'favorite', 'assignFavoriteConnection'],
    ['favorite.copyQuery', 'favorite', 'copyFavoriteQuery'],
    ['favorite.edit', 'favorite', 'editFavorite'],
    ['favorite.delete', 'favorite', 'deleteFavorite'],
    // PostgreSQL's rows.
    ['profile.edit', 'postgresqlRoot', 'postgresql.editProfile'],
    ['profile.delete', 'postgresqlRoot', 'postgresql.deleteProfile'],
    ['catalog.refresh', 'postgresqlRoot', 'postgresql.refresh'],
    ['catalog.refreshAll', 'postgresqlRoot', 'refreshAll'],
    // A PostgreSQL connection's Cluster Monitor.
    ['clusterMonitor.open', 'postgresqlRoot', 'postgresql.openClusterMonitor'],
    ['catalog.refresh', 'postgresqlDatabase', 'postgresql.refresh'],
    ['catalog.refresh', 'postgresqlSchema', 'postgresql.refresh'],
    ['catalog.refresh', 'postgresqlGroup', 'postgresql.refresh'],
    ['catalog.refresh', 'postgresqlObject', 'postgresql.refresh'],
    ['catalog.copyIdentifier', 'postgresqlDatabase', 'postgresql.copyIdentifier'],
    // A PostgreSQL database's map.
    ['databaseMap.open', 'postgresqlDatabase', 'postgresql.openDatabaseMap'],
    ['catalog.copyIdentifier', 'postgresqlSchema', 'postgresql.copyIdentifier'],
    ['catalog.copyIdentifier', 'postgresqlObject', 'postgresql.copyIdentifier'],
    ['catalog.copyIdentifier', 'postgresqlPin', 'postgresql.copyIdentifier'],
    ['catalog.browse', 'postgresqlObject', 'postgresql.browse'],
    ['catalog.browse', 'postgresqlPin', 'postgresql.browse'],
    ['catalog.openDetails', 'postgresqlObject', 'postgresql.openDetails'],
    ['catalog.openDetails', 'postgresqlPin', 'postgresql.openDetails'],
    // A relation's CREATE text.
    ['catalog.copyDdl', 'postgresqlObject', 'postgresql.copyDdl'],
    ['catalog.copyDdl', 'postgresqlPin', 'postgresql.copyDdl'],
    ['sql.table.import', 'postgresqlObject', 'postgresql.importTable'],
    ['sql.table.generate', 'postgresqlObject', 'postgresql.generateData'],
    ['sql.table.export', 'postgresqlObject', 'postgresql.exportTable'],
    ['sql.table.export', 'postgresqlPin', 'postgresql.exportTable'],
    ['sql.database.export', 'postgresqlDatabase', 'postgresql.exportDatabase'],
    ['sql.table.schema', 'postgresqlObject', 'postgresql.openSchema'],
    ['catalog.truncate', 'postgresqlObject', 'postgresql.truncate'],
    ['catalog.drop', 'postgresqlObject', 'postgresql.dropObject'],
    ['catalog.drop', 'postgresqlSchema', 'postgresql.dropObject'],
    ['catalog.rename', 'postgresqlObject', 'postgresql.rename'],
    ['catalog.rename', 'postgresqlSchema', 'postgresql.rename'],
    ['sql.table.schema', 'postgresqlPin', 'postgresql.openSchema'],
    ['catalog.collapse', 'postgresqlGroup', 'postgresql.collapse'],
    ['catalog.retry', 'catalogStatus', 'postgresql.runStatus'],
    ['catalog.loadMore', 'catalogStatus', 'postgresql.runStatus'],
    ['pins.pin', 'postgresqlObject', 'postgresql.pin'],
    ['pins.unpin', 'postgresqlObject', 'postgresql.unpin'],
    ['pins.unpin', 'postgresqlPin', 'postgresql.unpin'],
    ['pins.revealInTree', 'postgresqlPin', 'postgresql.reveal'],
    // The SQL table dialogs: one action set for the three engines.
    ['sql.table.create', 'postgresqlSchema', 'tableDesign.createTable'],
    ['sql.table.create', 'postgresqlDatabase', 'tableDesign.createTable'],
    ['sql.table.addColumn', 'postgresqlObject', 'tableDesign.addColumn'],
    ['sql.table.createIndex', 'postgresqlObject', 'tableDesign.createIndex'],
    ['sql.table.createLike', 'postgresqlObject', 'tableDesign.createTableLike'],
    ['sql.table.maintenance', 'postgresqlObject', 'tableDesign.maintenance'],
    ['sql.table.copyAs', 'postgresqlObject', 'tableDesign.copyAs']
  ];

  it.each(DISPATCH)(
    'dispatches %s on a %s row to %s with the captured target',
    (id, kind, method) => {
      const { actions, calls } = recordingActions();
      const target = TARGETS.find((t) => t.type === kind)!;
      expect(createSidebarActionMenu(actions).dispatch(id, target, 'arg')).toBe(true);
      expect(calls.map(([name]) => name)).toEqual([method]);
      // A SQL root's Disconnect passes its connection: the cases below check it.
      // A hidden row's Edit Hidden Objects opens its connection's form.
      const ownTarget = (method !== 'disconnect' || kind === 'connection') && kind !== 'hiddenRow';
      if (method !== 'openSnippetSettings' && ownTarget) expect(calls[0]![1][0]).toBe(target);
      if (method === 'openSnippet') expect(calls[0]![1][1]).toBe('arg');
    }
  );

  // ClickHouse's Rename; the other ClickHouse rows are in
  // sidebar.clickhouseMenu.client.test.ts.
  it.each([
    ['catalog.rename', 'clickhouseObject', 'clickhouse.rename'],
    ['catalog.rename', 'clickhouseDatabase', 'clickhouse.rename'],
    ['catalog.drop', 'clickhouseDatabase', 'clickhouse.dropObject'],
    ['sql.table.import', 'clickhouseObject', 'clickhouse.importTable'],
    ['sql.table.generate', 'clickhouseObject', 'clickhouse.generateData'],
    ['catalog.copyDdl', 'clickhouseObject', 'clickhouse.copyDdl'],
    ['sql.table.create', 'clickhouseDatabase', 'tableDesign.createTable'],
    ['sql.table.addColumn', 'clickhouseObject', 'tableDesign.addColumn'],
    ['sql.table.createIndex', 'clickhouseObject', 'tableDesign.createIndex'],
    ['sql.table.createLike', 'clickhouseObject', 'tableDesign.createTableLike'],
    ['sql.table.maintenance', 'clickhouseObject', 'tableDesign.maintenance'],
    ['sql.table.copyAs', 'clickhouseObject', 'tableDesign.copyAs']
  ] as const)('dispatches %s on a %s row to %s', (id, kind, method) => {
    const { actions, calls } = recordingActions();
    const target = CH_TARGETS.find((t) => t.type === kind)!;
    expect(createSidebarActionMenu(actions).dispatch(id, target)).toBe(true);
    expect(calls.map(([name]) => name)).toEqual([method]);
    expect(calls[0]![1][0]).toBe(target);
  });

  it('covers every registered action ID and target kind in the dispatch table', () => {
    for (const id of SIDEBAR_ACTION_REGISTRY.ids) {
      const kinds = SIDEBAR_ACTION_REGISTRY.get(id)!.targets.filter((k) =>
        TARGETS.some((t) => t.type === k)
      );
      for (const kind of kinds) {
        expect(
          DISPATCH.some(([d, k]) => d === id && k === kind),
          `${id} on ${kind}`
        ).toBe(true);
      }
    }
  });

  it('reads a connection and a SQL root as online from the status, and nothing else', () => {
    const statuses = { c1: 'online', pg1: 'online' };
    const online = TARGETS.filter((t) => isMenuTargetOnline(t, statuses)).map((t) => t.type);
    expect(online).toEqual(['connection', 'postgresqlRoot']);
    expect(isMenuTargetOnline(TARGETS[0]!, { c1: 'offline' })).toBe(false);
    expect(isMenuTargetOnline(TARGETS[0]!, {})).toBe(false);
  });

  // A SQL root's Disconnect is MongoDB's, with the root's connection.
  it('disconnects a SQL root through the connection Disconnect', () => {
    const { actions, calls } = recordingActions();
    const root = TARGETS.find((t) => t.type === 'postgresqlRoot')!;
    expect(createSidebarActionMenu(actions).dispatch('profile.disconnect', root)).toBe(true);
    expect(calls).toEqual([
      ['disconnect', [{ type: 'connection', connectionId: 'pg1', connectionName: 'Analytics' }]]
    ]);
  });

  // No "Connection attempts" row on a connection: the Logs window's Connections view and Ctrl+K's
  // "Connection attempts for current connection" open them.
  it('offers no Connection attempts row on any connection', () => {
    const { actions } = recordingActions();
    expect(createSidebarActionMenu(actions).dispatch('profile.logs', TARGETS[0]!)).toBe(false);
  });

  it('refuses a target of a kind the action does not act on', () => {
    const { actions, calls } = recordingActions();
    const menu = createSidebarActionMenu(actions);
    expect(menu.dispatch('mongodb.index.drop', TARGETS[2]!)).toBe(false);
    expect(menu.dispatch('catalog.refresh', TARGETS[2]!)).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('the rows a menu shows', () => {
  const ids = (target: ContextMenuTarget, flag: boolean) => rowsOf(target, flag).map((r) => r.id);

  it('offers a saved query Open, Assign Connection, Copy Query, Edit and Delete', () => {
    const query = TARGETS.find((t) => t.type === 'favorite')!;
    expect(ids(query, true)).toEqual(['open', 'assign-connection', 'copy-query', 'edit', 'delete']);
    // A note has no connection to assign and no query to copy.
    expect(ids({ ...query, favoriteType: 'markdown' } as ContextMenuTarget, true)).toEqual([
      'open',
      'edit',
      'delete'
    ]);
  });

  it('says which rows of an offline connection connect first', () => {
    const offline = rowsOf(TARGETS[0]!, false);
    const hinted = offline.filter((row) => row.hint === CONNECTS_FIRST).map((row) => row.id);
    // Refresh All lists the databases first, so it connects first too.
    expect(hinted).toEqual([
      'create-database',
      'refresh',
      'refresh-all',
      'cluster-monitor',
      'user-management',
      'import-database'
    ]);
    expect(rowsOf(TARGETS[0]!, true).some((row) => row.hint)).toBe(false);
  });

  it('offers Sign Out beside Connect or Disconnect, for an OIDC connection only', () => {
    const connection = TARGETS[0]!;
    const rows = (over: Partial<ContextMenuInputs>) =>
      buildContextMenuSections(connection, { ...inputs(true), ...over }, ACTIONS)
        .flatMap((section) => section.items)
        .map((row) => row.id);
    expect(rows({ usesOidc: true }).slice(0, 2)).toEqual(['disconnect', 'sign-out']);
    expect(rows({ usesOidc: true, isOnline: false }).slice(0, 2)).toEqual(['connect', 'sign-out']);
    expect(rows({ usesOidc: false })).not.toContain('sign-out');
    const signOut = buildContextMenuSections(connection, inputs(true), ACTIONS)
      .flatMap((section) => section.items)
      .find((row) => row.id === 'sign-out');
    expect(signOut?.label).toBe('Sign Out');
  });

  it('says Pin and Unpin', () => {
    const pinnedRow = rowsOf(TARGETS[2]!, true).find((row) => row.id === 'unpin');
    expect(pinnedRow?.label).toBe('Unpin');
    const pinRow = buildContextMenuSections(
      TARGETS[2]!,
      { ...inputs(true), isPinned: false },
      ACTIONS
    )
      .flatMap((section) => section.items)
      .find((row) => row.id === 'pin');
    expect(pinRow?.label).toBe('Pin');
  });

  it('offers Copy Name on a database and a collection', () => {
    expect(ids(TARGETS[1]!, true)).toContain('copy-name');
    expect(ids(TARGETS[2]!, true)).toContain('copy-name');
  });

  it('offers only Copy Name and Unpin on a pin whose collection is gone', () => {
    const gone: ContextMenuTarget = {
      type: 'collection',
      ...base,
      pinned: true,
      unavailable: true
    };
    expect(ids(gone, true)).toEqual(['copy-name', 'unpin']);
    // A pin that is there gets the whole collection menu.
    const there: ContextMenuTarget = { type: 'collection', ...base, pinned: true };
    expect(ids(there, true)).toContain('open-collection');
  });
});

describe('isMenuTargetLive', () => {
  const connections = [
    {
      id: 'c1',
      databases: [
        {
          name: 'shop',
          collections: [{ name: 'orders', indexes: [{ name: '_id_' }, { name: 'name_1' }] }]
        }
      ]
    }
  ];
  const notPinned = () => false;

  it('holds each tree target while its rows are in the tree', () => {
    for (const target of TARGETS) {
      if (target.type.startsWith('postgresql') || target.type === 'catalogStatus') continue;
      expect(isMenuTargetLive(target, connections, notPinned), target.type).toBe(true);
    }
  });

  it('asks the PostgreSQL check for a PostgreSQL target, and none is live without it', () => {
    const pgTargets = TARGETS.filter(
      (t) => t.type.startsWith('postgresql') || t.type === 'catalogStatus'
    );
    expect(pgTargets).toHaveLength(8);
    for (const target of pgTargets) {
      expect(isMenuTargetLive(target, connections, notPinned), target.type).toBe(false);
      const seen: string[] = [];
      const live = isMenuTargetLive(target, [], notPinned, undefined, (t) => {
        seen.push(t.type);
        return true;
      });
      expect(live, target.type).toBe(true);
      expect(seen).toEqual([target.type]);
    }
  });

  it('drops a target whose connection, database, collection or index left', () => {
    expect(isMenuTargetLive(TARGETS[0]!, [], notPinned)).toBe(false);
    const noDb = [{ id: 'c1', databases: [] }];
    expect(isMenuTargetLive(TARGETS[1]!, noDb, notPinned)).toBe(false);
    const noColl = [{ id: 'c1', databases: [{ name: 'shop', collections: [] }] }];
    for (const target of TARGETS.slice(2, 7)) {
      expect(isMenuTargetLive(target, noColl, notPinned), target.type).toBe(false);
    }
    const otherIndex = [
      { id: 'c1', databases: [{ name: 'shop', collections: [{ name: 'orders', indexes: [] }] }] }
    ];
    expect(isMenuTargetLive(TARGETS[6]!, otherIndex, notPinned)).toBe(false);
    expect(isMenuTargetLive(TARGETS[2]!, otherIndex, notPinned)).toBe(true);
  });

  it('holds a pinned target while the pin is there, whatever the tree holds', () => {
    const pinned: ContextMenuTarget = { type: 'collection', ...base, pinned: true };
    const bare = [{ id: 'c1' }];
    expect(isMenuTargetLive(pinned, bare, () => true)).toBe(true);
    expect(isMenuTargetLive(pinned, bare, () => false)).toBe(false);
    expect(isMenuTargetLive(pinned, [], () => true)).toBe(false);
  });

  it('holds a favorite target while the favorite is there, whatever the tree holds', () => {
    const favorite = TARGETS[7]!;
    expect(isMenuTargetLive(favorite, [], notPinned, (id) => id === 'f1')).toBe(true);
    expect(isMenuTargetLive(favorite, [], notPinned, () => false)).toBe(false);
  });
});
