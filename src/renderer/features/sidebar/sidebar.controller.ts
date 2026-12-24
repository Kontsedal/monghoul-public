/**
 * The Sidebar's controller; each `sidebar.*.ts` module is built from here with explicit
 * collaborators, and React-owned parts live in `sidebar.bridge.tsx`. `menuSections` is a `computed`
 * over `activeMenu`, since pushing a fresh array into a signal the bridge reads loops render.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { computed, defineController, signal } from '@kontsedal/olas-core';
import { createNavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { noConnectionsController } from './components/noConnections/noConnections.controller';
import { createSidebarContextMenu } from './menu/sidebar.contextMenu';
import { createSidebarCatalog, treeConnectionsOf } from './providerTrees/mongodb/sidebar.catalog';
import { createSidebarListActions } from './providerTrees/sidebar.listActions';
import { buildSqlTrees } from './providerTrees/sidebar.sqlTrees';
import type { RowVisibility } from './rows/sidebar.hiddenRows';
import { createSidebarTreeProjection } from './rows/sidebar.treeProjection';
import { createTreeVisibility } from './rows/sidebar.visibility';
import { createSidebarDragDrop } from './sidebar.dragDrop';
import { createSidebarExpansionState } from './sidebar.expansion';
import { createSidebarFolders } from './sidebar.folders';
import { createSidebarFreshness } from './sidebar.freshness';
import { createSidebarInputs } from './sidebar.inputs';
import { createSidebarNavigation } from './sidebar.navigation';
import { createResourcePinActions } from './sidebar.resourcePinActions';
import { createSidebarResourcePins } from './sidebar.resourcePins';
import { createSidebarRowInteraction } from './sidebar.rowInteraction';

export type { ActiveMenu, MenuModalRequest, MenuPosition } from './sidebar.types';

import type { ActiveMenu, ContextMenuTarget, MenuPosition } from './sidebar.types';
import { createUserDisconnects } from './sidebar.userDisconnects';
import { createSidebarWrites } from './sidebar.writes';

/** Module constants, so the `computed` keeps one identity per state. */
const NO_EMPTY_STATE: readonly string[] = [];
const EMPTY_STATE_MEMBER: readonly string[] = ['no-connections'];

const SEARCH_TERM_KEY = 'monghoul-collections-filter';

export const sidebarController = defineController((ctx) => {
  /** Reads, bridge inputs and derived values (`sidebar.inputs.ts`); runs first. */
  const {
    snippetsSub,
    uiStateSub,
    summariesSub,
    getDefaultCode,
    connectionStatuses,
    favoritesTree,
    pinnedTree,
    connectionsTree,
    workspaceData,
    needsTitleBarTopPadding,
    addTabPending,
    activeTabId,
    activeTabSub,
    openQueryTab,
    openSchemaModalCommand,
    openMenuModalCommand,
    openCollectionCopyCommand,
    openDatabaseCopyCommand,
    openAddConnectionModalCommand,
    connections,
    pinnedCollections,
    favoriteQueries,
    collapsedSections,
    isLoading,
    hasConnections,
    favoriteConnections
  } = createSidebarInputs(ctx);
  // Order-independent: `activeTabSub` waits for the bridge's `workspaceData`.
  const userDisconnects = createUserDisconnects(ctx, connectionStatuses);
  /** The PostgreSQL, ClickHouse, SQLite and Redis pins of the Pinned section. */
  const { resourcePins, unpinResource } = createSidebarResourcePins(ctx);

  /** Every sidecar write this feature owns. */
  const writes = createSidebarWrites(ctx, { uiStateSub, userDisconnects });

  /** The tree state: the 500 ms persist timer flushes on dispose; expansion is seeded once. */
  const expansion = createSidebarExpansionState(ctx, {
    uiStateSub,
    persistExpandedItems: writes.persistExpandedItemsWrite
  });

  /** One navigation member per connection, built on first expand and suspended while collapsed. */
  const navigation = createNavigationHost(ctx, {
    expandedItems: expansion.expandedItems,
    profiles: summariesSub.data,
    expandItems: expansion.expandItems
  });
  ctx.effect(() => {
    const rows = summariesSub.data.value;
    if (rows) expansion.pruneProfiles(new Set(rows.map((row) => row.id)));
  });
  const catalog = createSidebarCatalog(ctx, { navigation });
  /** Open lists show listing rows with details; closed ones cached rows only. */
  const treeConnections = computed(() =>
    treeConnectionsOf(
      connections.value,
      catalog.pages.value,
      catalog.descriptions.value,
      catalog.cachedResources.value
    )
  );

  /** Last check, last failure and the one refresh per list (`sidebar.freshness.ts`). */
  const freshness = createSidebarFreshness(ctx, {
    connections,
    connectionStatuses,
    ...expansion,
    catalog,
    connectMutation: writes.connectMutation,
    needsConnectPrompt: (error: unknown) => needsConnectPrompt(error),
    connectWithPrompts: (...args: Parameters<typeof connectWithPrompts>) =>
      connectWithPrompts(...args)
  });

  const activeMenu = signal<ActiveMenu | null>(null);
  const editingFolderId = signal<string | null>(null);

  // The context menu's target and position. The anchor is the bridge's.
  function openMenu(target: ContextMenuTarget, position: MenuPosition): void {
    activeMenu.set({ target, position });
  }

  function closeMenu(): void {
    activeMenu.set(null);
  }

  const isMenuOpen = computed(() => activeMenu.value !== null);
  const menuTarget = computed(() => activeMenu.value?.target ?? null);

  // `kv` removes a key set to null and answers null for a missing one.
  const searchTerm = signal(ctx.deps.kv.get(SEARCH_TERM_KEY) ?? '');
  const searchVisible = signal(searchTerm.peek().length > 0);

  function setSearchTerm(value: string): void {
    searchTerm.set(value);
    ctx.deps.kv.set(SEARCH_TERM_KEY, value || null);
  }

  function setSearchVisible(visible: boolean): void {
    searchVisible.set(visible);
  }

  const folders = createSidebarFolders(ctx, {
    favoritesTree,
    pinnedTree,
    connectionsTree,
    writes
  });

  const treeVisibility = createTreeVisibility(ctx, { treeConnections });

  const sqlTrees = buildSqlTrees(ctx, {
    navigation,
    searchTerm,
    expandItems: expansion.expandItems,
    connectionStatuses,
    changeVisibility: (visibility: RowVisibility, action: 'hide' | 'show') =>
      void treeVisibility.change(visibility, action)
  });

  const {
    treeNodes,
    matchCount,
    statusActions,
    sortableIds,
    activeCollectionTreeId,
    activeSqlTreeId
  } = createSidebarTreeProjection(ctx, {
    connections: treeConnections,
    connectionsTree,
    connectionStatuses,
    ...expansion,
    searchTerm,
    editingFolderId,
    activeTabId,
    activeTabSub,
    renameFolderWrite: writes.renameFolderWrite,
    // The confirming wrapper, not the raw write: the tree's hover button deletes in one click.
    removeFolder: folders.removeFolder,
    createFolderWrite: writes.createFolderWrite,
    checkedAt: freshness.checkedAt,
    listProblems: freshness.problems,
    // Both read at click time: the row interaction and the menu actions are built below.
    refreshRow: (treeId: string) => onRefreshRow(treeId),
    menuActions: () => menuActions,
    showAgain: treeVisibility.showMongo,
    sqlRoots: sqlTrees.roots
  });

  const {
    expandWithSync,
    onExpandedItemsChange,
    onItemClick,
    onItemActivate,
    onItemDoubleClick,
    onContextMenu,
    onRefreshRow,
    refreshAll
  } = createSidebarRowInteraction(ctx, {
    // The tree's rows: the context menu's target takes its details from them.
    connections: treeConnections,
    ...expansion,
    addTabPending,
    editingFolderId,
    openSchemaModalCommand,
    openQueryTab,
    getDefaultCode,
    openMenu,
    toggleCollapsedWrite: writes.toggleCollapsedWrite,
    catalog,
    ...freshness,
    refreshCollection: (target, options) => refreshCollection(target, options),
    runStatusAction: (id: string) => statusActions.peek().get(id)?.(),
    needsConnectPrompt: (error: unknown) => needsConnectPrompt(error),
    connectWithPrompts: (...args: Parameters<typeof connectWithPrompts>) =>
      connectWithPrompts(...args),
    sqlTrees,
    connectionStatuses,
    userDisconnects
  });

  /** Copy a collection or database across connections, or reorder a connection or folder. */
  const { overrideDropZone, onDragEnd } = createSidebarDragDrop({
    connectionsTree,
    moveNodeWrite: writes.moveNodeWrite,
    openCollectionCopyCommand,
    openDatabaseCopyCommand,
    isCopyTarget: (id) => !sqlTrees.owns(`connection:${id}`)
  });

  // The flat lists below the tree.
  const listActions = createSidebarListActions(ctx, {
    // The tree's rows: the hover card takes its details from them.
    connections: treeConnections,
    connectionStatuses,
    collapsedSections,
    updateCollapsedSectionsWrite: writes.updateCollapsedSectionsWrite,
    addTabPending,
    openQueryTab,
    getDefaultCode,
    openMenu,
    unpinCollectionMutation: writes.unpinCollectionMutation,
    openAddConnectionModalCommand,
    postgresql: sqlTrees.postgresql,
    clickhouse: sqlTrees.clickhouse,
    sqlite: sqlTrees.sqlite,
    redis: sqlTrees.redis
  });

  /**
   * A 0-or-1 collection, so it dies with the first connection and drops its optimistic override.
   */
  const noConnectionsItems = computed<readonly string[]>(() =>
    hasConnections.value ? NO_EMPTY_STATE : EMPTY_STATE_MEMBER
  );

  const noConnections = ctx.collection({
    source: noConnectionsItems,
    keyOf: (key: string) => key,
    controller: noConnectionsController,
    propsOf: () => undefined
  });

  /** The menu model: the handlers in `sidebar.menuActions.ts`, and `menuSections`. */
  const { menuActions, menuSections, needsConnectPrompt, connectWithPrompts } =
    createSidebarContextMenu(ctx, {
      menuTarget,
      treeConnections,
      connectionStatuses,
      snippetsSub,
      favoriteQueries,
      onOpenQuery: listActions.onOpenQuery,
      onEditFavorite: listActions.onEditFavorite,
      onRemoveFavorite: listActions.onRemoveFavorite,
      connections,
      pinnedCollections,
      closeMenu,
      openMenuModalCommand,
      openSchemaModalCommand,
      openQueryTab,
      getDefaultCode,
      addTabPending,
      addLoadingKey: expansion.addLoadingKey,
      removeLoadingKey: expansion.removeLoadingKey,
      onUnpin: listActions.onUnpin,
      refreshListing: catalog.refreshListing,
      rereadList: catalog.rereadList,
      ...writes,
      refreshList: freshness.refreshList,
      recheckAfterConnect: freshness.recheckAfterConnect,
      refreshAllOf: (connectionId: string) => void refreshAll.connection(connectionId),
      // The SQL rows' menus.
      sql: {
        tree: sqlTrees,
        resourcePins,
        unpinResource,
        ...expansion
      },
      treeVisibility
    });

  /** Bus listeners that drive the tree, and `refreshFocusedCollection` (Cmd/Ctrl+Shift+R). */
  const { scrollRequest, refreshFocusedCollection, refreshCollection } = createSidebarNavigation(
    ctx,
    {
      catalog,
      ...expansion,
      markChecked: freshness.markChecked,
      refreshList: freshness.refreshList,
      // The tree's own expand path, so failures report and passwords prompt (`sidebar.sync.ts`).
      expandWithSync,
      activeCollectionTreeId,
      calculateCollectionStatsMutation: writes.calculateCollectionStatsMutation,
      sqlTrees,
      mongoHiddenRows: treeVisibility.mongoHiddenRows
    }
  );

  return {
    workspaceData,
    needsTitleBarTopPadding,
    addTabPending,

    openSchemaModalCommand,
    openMenuModalCommand,
    openCollectionCopyCommand,
    openDatabaseCopyCommand,
    openAddConnectionModalCommand,

    connectionStatuses,
    favoritesTree,
    pinnedTree,
    connectionsTree,

    isLoading,
    hasConnections,
    connections,
    pinnedCollections,
    resourcePins,
    unpinResource,
    // A SQL pin's menu and its click (`sidebar.resourcePinActions.ts`).
    ...createResourcePinActions({
      resourcePins,
      sqlTrees,
      openMenu,
      menuActions: () => menuActions
    }),
    sqlProfileCount: sqlTrees.profileCount,
    favoriteQueries,
    favoriteConnections,
    /** `NoConnections` attaches to `items[0]` by identity. */
    noConnections,

    searchTerm,
    searchVisible,
    matchCount,
    setSearchTerm,
    setSearchVisible,

    collapsedSections,
    // The sections' folds, the favorite and pin rows, the hover card and Add Connection.
    ...listActions,
    ...folders,

    treeNodes,
    expandedItems: expansion.expandedItems,
    /** Exposed so tests can drive the one-shot seed per instance. */
    seedExpandedItems: expansion.seedExpandedItems,
    onExpandedItemsChange,
    onItemClick,
    onItemActivate,
    onItemDoubleClick,
    onContextMenu,
    /** F5 on the tree's cursor (`sidebar.rowInteraction.ts`). */
    onRefreshRow,
    /** Refresh All of a connection, of a row's connection, and of every open one. */
    refreshAll,
    focusedItemId: expansion.focusedItemId,
    activeCollectionTreeId,
    activeSqlTreeId,
    sortableIds,
    onDragEnd,
    overrideDropZone,
    setFocused: expansion.setFocused,
    clearFocusAfterDelay: expansion.clearFocusAfterDelay,
    scrollRequest,
    refreshFocusedCollection,

    activeMenu,
    menuTarget,
    menuSections,
    isMenuOpen,
    closeMenu
  };
});

export type SidebarApi = CtrlApi<typeof sidebarController>;
