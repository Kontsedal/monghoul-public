/**
 * The sidebar context menu's **model**: the pure projection from a menu target to the rows the
 * view draws.
 *
 * Each row is built from its action's descriptor (`sidebar.actions.ts`) by the `ActionMenu` of
 * `workspace/providers/actionMenu.ts`, so the row's label, feature ID, danger flag and action ID are
 * the descriptor's. A row's click dispatches its action ID, and the dispatch checks again, at the
 * click, that the target is still in the tree and the action still available, and then calls the
 * handler `sidebarActionHandlers` registers for the ID. The rows are data: the app layer draws
 * the icon of the Customize row.
 *
 * It has no test file of its own for the menus' rows: `sidebar.controller.client.test.ts` reaches them
 * through the real `onContextMenu`, resolver and computed path. `sidebar.actions.client.test.ts` holds
 * the parity of rows, descriptors and handlers.
 *
 * - **No handler carries an `if (target?.type !== 'x') return` guard of its own.** The dispatch
 *   refuses a target of a kind the descriptor does not name, and `sidebarActionHandlers` narrows.
 * - **`addTabPending` is not an input.** It is read inside the snippet handler, at click time.
 */

import type { ToastService } from '@renderer/platform/services';
import {
  type ActionHandlers,
  type ActionMenu,
  type ActionMenuRow,
  type ActionMenuSection,
  createActionMenu
} from '@renderer/workspace/providers/actionMenu';
import type { RowVisibility } from '../rows/sidebar.hiddenRows';
import type {
  CollectionMenuTarget,
  CollectionRef,
  ConnectionMenuTarget,
  ContextMenuTarget,
  DatabaseMenuTarget,
  FavoriteMenuTarget,
  IndexesMenuTarget,
  IndexMenuTarget,
  ValidationMenuTarget
} from '../sidebar.types';
import { SIDEBAR_ACTION_REGISTRY, type SidebarTargetKind } from './sidebar.actions';
import { catalogActionHandlers, on } from './sidebar.catalogHandlers';
import {
  type ClickhouseMenuActions,
  clickhouseMenuSections,
  isClickhouseTarget
} from './sidebar.clickhouseMenu';
import {
  CONNECTS_FIRST,
  isPostgresqlTarget,
  type PostgresqlMenuActions,
  type PostgresqlMenuInputs,
  postgresqlMenuSections
} from './sidebar.postgresqlMenu';
import { isRedisTarget, type RedisMenuActions, redisMenuSections } from './sidebar.redisMenu';
import { isSqliteTarget, type SqliteMenuActions, sqliteMenuSections } from './sidebar.sqliteMenu';
import type { TableDesignMenuActions } from './sidebar.tableDesignMenu';
import { visibilitySection, withVisibilitySection } from './sidebar.visibilityMenu';

// Re-exported for the callers that import the liveness check from here.
export { isMenuTargetLive } from './sidebar.menuLiveness';

/** One row of `getSnippetListFor(...)` (`workspace/snippetCode.ts`), as the submenu needs it. */
export interface SnippetTemplate {
  id: string;
  name: string;
  code: string;
}

/** A SQL engine's root row: its menu has Connect or Disconnect. */
export type SqlRootTarget = Extract<
  ContextMenuTarget,
  { type: 'postgresqlRoot' | 'clickhouseRoot' | 'sqliteRoot' | 'redisRoot' }
>;

/** Whether a target is a SQL engine's root row. */
export function isSqlRootTarget(target: ContextMenuTarget): target is SqlRootTarget {
  return (
    target.type === 'postgresqlRoot' ||
    target.type === 'clickhouseRoot' ||
    target.type === 'sqliteRoot' ||
    target.type === 'redisRoot'
  );
}

/**
 * Whether a menu's target is an open connection: a MongoDB connection or a SQL root whose status
 * is `online`. Its menu then has Disconnect, else Connect.
 */
export function isMenuTargetOnline(
  target: ContextMenuTarget,
  statuses: Readonly<Record<string, string | undefined>>
): boolean {
  if (target.type !== 'connection' && !isSqlRootTarget(target)) return false;
  return statuses[target.connectionId] === 'online';
}

/**
 * Everything a menu item can do. Each method takes the target it was built for, so the
 * controller's methods read `connections` (for the connection *name*) at click time rather than
 * at menu-build time.
 */
export interface ContextMenuActions {
  connect(target: ConnectionMenuTarget): void;
  disconnect(target: ConnectionMenuTarget): void;
  /** A MONGODB-OIDC connection's Sign Out (`sidebar.oidcSignOut.ts`). */
  signOutOidc(target: ConnectionMenuTarget): void;
  /** A SQL root's Connect: one client of the engine, with the password and key prompts. */
  connectSqlRoot(target: SqlRootTarget): void;
  createDatabase(target: ConnectionMenuTarget): void;
  refreshConnection(target: ConnectionMenuTarget): void;
  /** Refresh All of a connection of any engine. */
  refreshAll(target: { connectionId: string }): void;
  openClusterMonitor(target: ConnectionMenuTarget): void;
  openUserManagement(target: ConnectionMenuTarget): void;
  importDatabase(target: ConnectionMenuTarget): void;
  /** `section: 'filter'` opens the form at what the tree shows. */
  editConnection(target: ConnectionMenuTarget, section?: 'filter'): void;
  deleteConnection(target: ConnectionMenuTarget): void;

  createCollection(target: DatabaseMenuTarget): void;
  refreshDatabase(target: DatabaseMenuTarget): void;
  importCollectionToDatabase(target: DatabaseMenuTarget): void;
  exportDatabase(target: DatabaseMenuTarget): void;
  calculateDbSize(target: DatabaseMenuTarget): void;
  openDatabaseMap(target: DatabaseMenuTarget): void;
  renameDatabase(target: DatabaseMenuTarget): void;
  dropDatabase(target: DatabaseMenuTarget): void;

  openCollection(target: CollectionMenuTarget): void;
  openSnippet(target: CollectionMenuTarget, code: string): void;
  openSnippetSettings(): void;
  calculateCollectionStats(target: CollectionMenuTarget): void;
  showOnDatabaseMap(target: CollectionMenuTarget): void;
  pinCollection(target: CollectionMenuTarget): void;
  unpinCollection(target: CollectionMenuTarget): void;
  importIntoCollection(target: CollectionMenuTarget): void;
  exportCollection(target: CollectionMenuTarget): void;
  generateData(target: CollectionMenuTarget): void;
  renameCollection(target: CollectionMenuTarget): void;
  clearCollection(target: CollectionMenuTarget): void;
  deleteCollection(target: CollectionMenuTarget): void;

  /** `catalog.copyIdentifier`: the database's or the collection's name to the clipboard. */
  copyName(target: DatabaseMenuTarget | CollectionMenuTarget): void;

  // Shared by two menus each.
  /** `analyze-schema`, from the collection menu and from the schema child row. */
  openSchema(ref: CollectionRef): void;
  /** `validation-rules`, from the collection menu and from the validation child row. */
  openValidationRules(ref: CollectionRef): void;
  /** `create-index`, from the collection menu and from the indexes child row. */
  createIndex(ref: CollectionRef): void;

  removeValidation(target: ValidationMenuTarget): void;

  refreshIndexes(target: IndexesMenuTarget): void;

  rebuildIndex(target: IndexMenuTarget): void;
  dropIndex(target: IndexMenuTarget): void;

  openFavorite(target: FavoriteMenuTarget): void;
  /** Opens the connection picker; the pick assigns, and runs nothing. */
  assignFavoriteConnection(target: FavoriteMenuTarget): void;
  copyFavoriteQuery(target: FavoriteMenuTarget): void;
  /** The name and description modal, as the row's Edit button. */
  editFavorite(target: FavoriteMenuTarget): void;
  deleteFavorite(target: FavoriteMenuTarget): void;

  postgresql: PostgresqlMenuActions;
  clickhouse: ClickhouseMenuActions;
  sqlite: SqliteMenuActions;
  /** The SQL table dialogs' rows. */
  tableDesign: TableDesignMenuActions;
  redis: RedisMenuActions;
  /** The tree's Hide and Show Again (`sidebar.visibility.ts`). */
  changeVisibility(target: ContextMenuTarget, action: 'hide' | 'show'): void;
}

/** The live facts a menu's *labels and item choice* depend on. */
export interface ContextMenuInputs {
  /**
   * `connectionStatuses[connectionId] === 'online'` for a connection or a SQL root: Connect or
   * Disconnect, and the connect-first hint.
   */
  isOnline: boolean;
  /** A connection that signs in with MONGODB-OIDC (`profileUsesOidc`): Sign Out. */
  usesOidc?: boolean;
  /** Whether the target collection is in `providerCatalog.listPins`: Pin or Unpin. */
  isPinned: boolean;
  /** `getSnippetList(collectionName)`, already resolved for this target. */
  snippets: SnippetTemplate[];
  /** A PostgreSQL target's facts; absent for every other target. */
  postgresql?: PostgresqlMenuInputs;
  /** A ClickHouse target's facts, PostgreSQL's in shape; absent for every other target. */
  clickhouse?: PostgresqlMenuInputs;
  /** A SQLite target's facts, PostgreSQL's in shape. */
  sqlite?: PostgresqlMenuInputs;
  /** A Redis target's facts, PostgreSQL's in shape. */
  redis?: PostgresqlMenuInputs;
  /** A database's, collection's, schema's or relation's Hide or Show Again (`sidebar.visibilityMenu.ts`). */
  visibility?: RowVisibility;
}

/**
 * The handler of each sidebar action ID. A parity case holds that every registered ID has
 * one, and a dispatch case that each ID reaches its own.
 */
export function sidebarActionHandlers(
  actions: ContextMenuActions
): ActionHandlers<ContextMenuTarget> {
  const a = actions;
  return {
    'profile.connect': (t) => {
      if (t.type === 'connection') return a.connect(t);
      return isSqlRootTarget(t) ? a.connectSqlRoot(t) : undefined;
    },
    // A SQL root disconnects through the shared route, as MongoDB's does.
    'profile.disconnect': (t) => {
      if (t.type === 'connection') return a.disconnect(t);
      if (!isSqlRootTarget(t)) return undefined;
      return a.disconnect({
        type: 'connection',
        connectionId: t.connectionId,
        connectionName: t.connectionName
      });
    },
    'mongodb.oidc.signOut': on('connection', (t) => a.signOutOidc(t)),
    'profile.edit': (t) => {
      if (t.type === 'connection') return a.editConnection(t);
      if (t.type === 'postgresqlRoot') return a.postgresql.editProfile(t);
      if (t.type === 'clickhouseRoot') return a.clickhouse.editProfile(t);
      if (t.type === 'sqliteRoot') return a.sqlite.editProfile(t);
      if (t.type === 'redisRoot') return a.redis.editProfile(t);
      return undefined;
    },
    'profile.editFilter': (t) =>
      t.type === 'hiddenRow'
        ? a.editConnection(
            { type: 'connection', connectionId: t.connectionId, connectionName: '' },
            'filter'
          )
        : undefined,
    'profile.delete': (t) => {
      if (t.type === 'connection') return a.deleteConnection(t);
      if (t.type === 'postgresqlRoot') return a.postgresql.deleteProfile(t);
      if (t.type === 'clickhouseRoot') return a.clickhouse.deleteProfile(t);
      if (t.type === 'sqliteRoot') return a.sqlite.deleteProfile(t);
      if (t.type === 'redisRoot') return a.redis.deleteProfile(t);
      return undefined;
    },
    ...catalogActionHandlers(a),
    'pins.revealInTree': (t) => {
      if (t.type === 'postgresqlPin') return a.postgresql.reveal(t);
      if (t.type === 'clickhousePin') return a.clickhouse.reveal(t);
      if (t.type === 'sqlitePin') return a.sqlite.reveal(t);
      if (t.type === 'redisPin') return a.redis.reveal(t);
      return undefined;
    },
    'redis.keys.open': (t) =>
      t.type === 'redisDatabase' || t.type === 'redisPin' ? a.redis.browse(t) : undefined,
    'redis.keys.export': on('redisDatabase', (t) => a.redis.exportKeys(t)),
    'redis.keys.import': on('redisDatabase', (t) => a.redis.importKeys(t)),
    'mongodb.clusterMonitor.open': on('connection', (t) => a.openClusterMonitor(t)),
    'clusterMonitor.open': (t) => {
      if (t.type === 'postgresqlRoot') return a.postgresql.openClusterMonitor(t);
      if (t.type === 'clickhouseRoot') return a.clickhouse.openClusterMonitor(t);
      if (t.type === 'redisRoot') return a.redis.openClusterMonitor(t);
      return undefined;
    },
    'mongodb.users.open': on('connection', (t) => a.openUserManagement(t)),
    'mongodb.database.create': on('connection', (t) => a.createDatabase(t)),
    'mongodb.database.import': on('connection', (t) => a.importDatabase(t)),
    'mongodb.collection.create': on('database', (t) => a.createCollection(t)),
    'mongodb.database.importCollection': on('database', (t) => a.importCollectionToDatabase(t)),
    'mongodb.database.export': on('database', (t) => a.exportDatabase(t)),
    'databaseMap.open': (t) => {
      if (t.type === 'database') return a.openDatabaseMap(t);
      if (t.type === 'postgresqlDatabase') return a.postgresql.openDatabaseMap(t);
      if (t.type === 'clickhouseDatabase') return a.clickhouse.openDatabaseMap(t);
      if (t.type === 'sqliteRoot') return a.sqlite.openDatabaseMap(t);
      return undefined;
    },
    'mongodb.database.calculateSize': on('database', (t) => a.calculateDbSize(t)),
    'mongodb.database.rename': on('database', (t) => a.renameDatabase(t)),
    'mongodb.database.drop': on('database', (t) => a.dropDatabase(t)),
    'mongodb.collection.open': on('collection', (t) => a.openCollection(t)),
    'mongodb.collection.openSnippet': on('collection', (t, code) =>
      a.openSnippet(t, String(code ?? ''))
    ),
    'snippets.customize': () => a.openSnippetSettings(),
    'mongodb.schema.open': (t) =>
      t.type === 'collection' || t.type === 'schema' ? a.openSchema(t) : undefined,
    'mongodb.databaseMap.showCollection': on('collection', (t) => a.showOnDatabaseMap(t)),
    'mongodb.collection.calculateSize': on('collection', (t) => a.calculateCollectionStats(t)),
    'pins.pin': (t) => {
      if (t.type === 'collection') return a.pinCollection(t);
      if (t.type === 'postgresqlObject') return a.postgresql.pin(t);
      if (t.type === 'clickhouseObject') return a.clickhouse.pin(t);
      if (t.type === 'sqliteObject') return a.sqlite.pin(t);
      return undefined;
    },
    'pins.unpin': (t) => {
      if (t.type === 'collection') return a.unpinCollection(t);
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlPin') return a.postgresql.unpin(t);
      if (t.type === 'clickhouseObject' || t.type === 'clickhousePin') return a.clickhouse.unpin(t);
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.unpin(t);
      if (t.type === 'redisPin') return a.redis.unpin(t);
      return undefined;
    },
    'mongodb.collection.import': on('collection', (t) => a.importIntoCollection(t)),
    'mongodb.collection.export': on('collection', (t) => a.exportCollection(t)),
    'mongodb.collection.generateData': on('collection', (t) => a.generateData(t)),
    'mongodb.index.create': (t) =>
      t.type === 'collection' || t.type === 'indexes' ? a.createIndex(t) : undefined,
    'mongodb.validation.open': (t) =>
      t.type === 'collection' || t.type === 'validation' ? a.openValidationRules(t) : undefined,
    'mongodb.validation.remove': on('validation', (t) => a.removeValidation(t)),
    'mongodb.collection.rename': on('collection', (t) => a.renameCollection(t)),
    'mongodb.collection.clear': on('collection', (t) => a.clearCollection(t)),
    'mongodb.collection.drop': on('collection', (t) => a.deleteCollection(t)),
    'mongodb.index.rebuild': on('index', (t) => a.rebuildIndex(t)),
    'favorite.open': on('favorite', (t) => a.openFavorite(t)),
    'favorite.assignConnection': on('favorite', (t) => a.assignFavoriteConnection(t)),
    'favorite.copyQuery': on('favorite', (t) => a.copyFavoriteQuery(t)),
    'favorite.edit': on('favorite', (t) => a.editFavorite(t)),
    'favorite.delete': on('favorite', (t) => a.deleteFavorite(t)),
    'mongodb.index.drop': on('index', (t) => a.dropIndex(t))
  };
}

export type SidebarActionMenu = ActionMenu<SidebarTargetKind, ContextMenuTarget>;

/** The sidebar's `ActionMenu` over the handlers; `isLive` answers whether a target is still there. */
export function createSidebarActionMenu(
  actions: ContextMenuActions,
  isLive?: (target: ContextMenuTarget) => boolean,
  toast?: Pick<ToastService, 'info'>
): SidebarActionMenu {
  return createActionMenu({
    registry: SIDEBAR_ACTION_REGISTRY,
    handlers: sidebarActionHandlers(actions),
    kindOf: (target) => target.type,
    ...(isLive ? { isLive } : {}),
    ...(toast ? { toast } : {})
  });
}

function connectionSections(
  menu: SidebarActionMenu,
  target: ConnectionMenuTarget,
  inputs: ContextMenuInputs
): ActionMenuSection[] {
  // An offline connection's rows that connect first say so.
  const hint = inputs.isOnline ? undefined : CONNECTS_FIRST;
  const connectsFirst = (id: string, rowId: string): ActionMenuRow =>
    menu.row(id, target, { rowId, ...(hint ? { hint } : {}) });
  return [
    {
      id: 'actions',
      items: [
        inputs.isOnline
          ? menu.row('profile.disconnect', target, { rowId: 'disconnect' })
          : menu.row('profile.connect', target, { rowId: 'connect' }),
        ...(inputs.usesOidc
          ? [menu.row('mongodb.oidc.signOut', target, { rowId: 'sign-out' })]
          : []),
        menu.row('mongodb.database.create', target, {
          rowId: 'create-database',
          ...(hint ? { hint } : {})
        }),
        menu.row('catalog.refresh', target, {
          rowId: 'refresh',
          label: 'Refresh Databases',
          // F5 on the tree's cursor does the same (`onRefreshRow`), so the menu says so.
          shortcut: 'F5',
          ...(hint ? { hint } : {})
        }),
        // Refresh All lists the databases first, so it connects first as Refresh does.
        menu.row('catalog.refreshAll', target, {
          rowId: 'refresh-all',
          shortcut: 'Shift+F5',
          ...(hint ? { hint } : {})
        }),
        connectsFirst('mongodb.clusterMonitor.open', 'cluster-monitor'),
        connectsFirst('mongodb.users.open', 'user-management')
      ]
    },
    {
      id: 'data-operations',
      items: [connectsFirst('mongodb.database.import', 'import-database')]
    },
    {
      id: 'settings',
      items: [menu.row('profile.edit', target, { rowId: 'edit' })]
    },
    { id: 'destructive', items: [menu.row('profile.delete', target, { rowId: 'delete' })] }
  ];
}

function databaseSections(
  menu: SidebarActionMenu,
  target: DatabaseMenuTarget
): ActionMenuSection[] {
  return [
    {
      id: 'actions',
      items: [
        menu.row('mongodb.collection.create', target, { rowId: 'create-collection' }),
        menu.row('catalog.refresh', target, {
          rowId: 'refresh',
          label: 'Refresh Collections',
          shortcut: 'F5'
        })
      ]
    },
    {
      id: 'data-operations',
      items: [
        menu.row('mongodb.database.importCollection', target, { rowId: 'import-collection' }),
        menu.row('mongodb.database.export', target, { rowId: 'export-database' })
      ]
    },
    {
      id: 'analysis',
      items: [
        menu.row('databaseMap.open', target, { rowId: 'database-map' }),
        menu.row('mongodb.database.calculateSize', target, {
          rowId: 'calculate-size',
          label: target.sizeStats ? 'Recalculate Size' : 'Calculate Size'
        })
      ]
    },
    {
      id: 'settings',
      items: [
        menu.row('catalog.copyIdentifier', target, { rowId: 'copy-name' }),
        menu.row('mongodb.database.rename', target, { rowId: 'rename-database' })
      ]
    },
    {
      id: 'destructive',
      items: [menu.row('mongodb.database.drop', target, { rowId: 'drop-database' })]
    }
  ];
}

function collectionSections(
  menu: SidebarActionMenu,
  target: CollectionMenuTarget,
  inputs: ContextMenuInputs
): ActionMenuSection[] {
  // A pin whose collection is gone keeps Copy Name and Unpin only.
  if (target.pinned && target.unavailable) {
    return [
      {
        id: 'unavailable',
        items: [
          menu.row('catalog.copyIdentifier', target, { rowId: 'copy-name' }),
          menu.row('pins.unpin', target, { rowId: 'unpin' })
        ]
      }
    ];
  }

  const snippetChildren: ActionMenuRow[] = inputs.snippets.map((template) =>
    menu.row('mongodb.collection.openSnippet', target, {
      rowId: `snippet-${template.id}`,
      label: template.name,
      arg: template.code
    })
  );
  snippetChildren.push({ id: 'snippet-sep-customize', label: '', separator: true });
  snippetChildren.push(
    menu.row('snippets.customize', target, {
      rowId: 'snippet-customize',
      label: 'Customize...',
      icon: true
    })
  );

  return [
    {
      id: 'actions',
      items: [
        menu.row('mongodb.collection.open', target, { rowId: 'open-collection' }),
        {
          id: 'snippets',
          label: 'Snippets',
          featureId: 'ctx.sidebar.snippets',
          children: snippetChildren
        }
      ]
    },
    {
      id: 'analysis',
      items: [
        menu.row('mongodb.schema.open', target, { rowId: 'analyze-schema' }),
        menu.row('mongodb.databaseMap.showCollection', target, { rowId: 'show-on-database-map' }),
        menu.row('mongodb.collection.calculateSize', target, {
          rowId: 'calculate-stats',
          label: target.sizeStats ? 'Recalculate Size' : 'Calculate Size'
        })
      ]
    },
    {
      id: 'favorites',
      items: [
        inputs.isPinned
          ? menu.row('pins.unpin', target, { rowId: 'unpin' })
          : menu.row('pins.pin', target, { rowId: 'pin' })
      ]
    },
    {
      id: 'data-operations',
      items: [
        menu.row('mongodb.collection.import', target, { rowId: 'import-collection' }),
        menu.row('mongodb.collection.export', target, { rowId: 'export-collection' }),
        menu.row('mongodb.collection.generateData', target, { rowId: 'generate-data' })
      ]
    },
    {
      id: 'settings',
      items: [
        menu.row('mongodb.index.create', target, { rowId: 'create-index' }),
        menu.row('mongodb.validation.open', target, { rowId: 'validation-rules' }),
        menu.row('catalog.copyIdentifier', target, { rowId: 'copy-name' }),
        menu.row('mongodb.collection.rename', target, { rowId: 'rename-collection' })
      ]
    },
    {
      id: 'destructive',
      items: [
        menu.row('mongodb.collection.clear', target, { rowId: 'clear-collection' }),
        menu.row('mongodb.collection.drop', target, { rowId: 'delete' })
      ]
    }
  ];
}

/**
 * A favorite's menu: Open, Assign Connection and Copy Query for a saved
 * query, then Edit and Delete. A note has no connection to assign and no query to copy.
 */
function favoriteSections(
  menu: SidebarActionMenu,
  target: FavoriteMenuTarget
): ActionMenuSection[] {
  const query = target.favoriteType === 'query';
  return [
    {
      id: 'actions',
      items: [
        menu.row('favorite.open', target, { rowId: 'open' }),
        ...(query
          ? [
              menu.row('favorite.assignConnection', target, { rowId: 'assign-connection' }),
              menu.row('favorite.copyQuery', target, { rowId: 'copy-query' })
            ]
          : [])
      ]
    },
    { id: 'settings', items: [menu.row('favorite.edit', target, { rowId: 'edit' })] },
    { id: 'destructive', items: [menu.row('favorite.delete', target, { rowId: 'delete' })] }
  ];
}

const NO_POSTGRESQL_INPUTS: PostgresqlMenuInputs = {
  pinIds: new Set(),
  canReveal: false
};

/**
 * The menu of `target`. `isLive` is the dispatch's check that the target is still there; the
 * menu model passes `isMenuTargetLive` over the tree's data.
 */
export function buildContextMenuSections(
  target: ContextMenuTarget | null,
  inputs: ContextMenuInputs,
  actions: ContextMenuActions,
  isLive?: (target: ContextMenuTarget) => boolean,
  /** Says why a row's click ran nothing. */
  toast?: Pick<ToastService, 'info'>
): ActionMenuSection[] {
  if (!target) return [];
  const menu = createSidebarActionMenu(actions, isLive, toast);
  return withVisibilitySection(
    targetSections(menu, target, inputs),
    visibilitySection(menu, target, inputs.visibility)
  );
}

/** The menu of `target`, before its Hide or Show Again. */
function targetSections(
  menu: SidebarActionMenu,
  target: ContextMenuTarget,
  inputs: ContextMenuInputs
): ActionMenuSection[] {
  if (isPostgresqlTarget(target)) {
    return postgresqlMenuSections(menu, target, {
      ...(inputs.postgresql ?? NO_POSTGRESQL_INPUTS),
      isOnline: inputs.isOnline
    });
  }
  if (isSqliteTarget(target)) {
    return sqliteMenuSections(menu, target, {
      ...(inputs.sqlite ?? NO_POSTGRESQL_INPUTS),
      isOnline: inputs.isOnline
    });
  }
  if (isRedisTarget(target)) {
    return redisMenuSections(menu, target, {
      ...(inputs.redis ?? NO_POSTGRESQL_INPUTS),
      isOnline: inputs.isOnline
    });
  }
  if (isClickhouseTarget(target)) {
    return clickhouseMenuSections(menu, target, {
      ...(inputs.clickhouse ?? NO_POSTGRESQL_INPUTS),
      isOnline: inputs.isOnline
    });
  }
  switch (target.type) {
    case 'hiddenRow':
      return [
        {
          id: 'actions',
          items: [menu.row('profile.editFilter', target, { rowId: 'edit-filter' })]
        }
      ];
    case 'favorite':
      return favoriteSections(menu, target);
    case 'connection':
      return connectionSections(menu, target, inputs);
    case 'database':
      return databaseSections(menu, target);
    case 'collection':
      return collectionSections(menu, target, inputs);
    case 'schema':
      return [
        {
          id: 'actions',
          items: [
            menu.row('mongodb.schema.open', target, { rowId: 'view-schema', label: 'Open Schema' })
          ]
        }
      ];
    case 'validation':
      return [
        {
          id: 'actions',
          items: [
            menu.row('mongodb.validation.open', target, {
              rowId: 'edit-validation',
              label: 'Edit Validation Rules'
            })
          ]
        },
        {
          id: 'destructive',
          items: [menu.row('mongodb.validation.remove', target, { rowId: 'remove-validation' })]
        }
      ];
    case 'indexes':
      return [
        {
          id: 'actions',
          items: [
            menu.row('mongodb.index.create', target, { rowId: 'create-index' }),
            menu.row('catalog.refresh', target, {
              rowId: 'refresh',
              label: 'Refresh Indexes',
              shortcut: 'F5'
            })
          ]
        }
      ];
    case 'index':
      return [
        { id: 'actions', items: [menu.row('mongodb.index.rebuild', target, { rowId: 'rebuild' })] },
        { id: 'destructive', items: [menu.row('mongodb.index.drop', target, { rowId: 'drop' })] }
      ];
    default:
      return [];
  }
}
