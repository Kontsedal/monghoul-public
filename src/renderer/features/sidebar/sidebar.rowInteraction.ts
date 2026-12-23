import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { collectionTabTitle } from '@renderer/data/writes/tabs';
import type { TreeConnection } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import type { SidebarInputs } from '@renderer/features/sidebar/sidebar.inputs';
import { decodeTreeId } from '@renderer/utils/treeIds';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { parseCollectionChildId } from '@shared/tree/treeChildIds';
import { isRelation } from './menu/sidebar.postgresqlMenu';
import {
  indexListKeyOf,
  listingKeyOf,
  type SidebarCatalog
} from './providerTrees/mongodb/sidebar.catalog';

/** A SQLite object with rows to browse: a table or a view. */
const hasRows = (locator: SqliteLocator): locator is SqliteLocator & { kind: 'table' | 'view' } =>
  locator.kind === 'table' || locator.kind === 'view';

import { createSidebarListLoading } from './providerTrees/mongodb/sidebar.listLoading';
import { createSidebarRefreshAll } from './providerTrees/sidebar.refreshAll';
import type { SqlTrees } from './providerTrees/sidebar.sqlTrees';
import { createSidebarSync } from './sidebar.sync';
import type {
  CollectionRef,
  ConnectOutcome,
  ContextMenuTarget,
  MenuPosition
} from './sidebar.types';
import type { UserDisconnects } from './sidebar.userDisconnects';
import { hiddenRowParentId, isHiddenRowId } from './utils/hiddenRowIds';
import {
  isCollectionLeafId,
  isStatusRowId,
  ownerRowOf,
  resolveContextMenuTarget
} from './utils/treeIdHelpers';

/** What a row does on click, double-click, keyboard activation, right-click and expansion. */
export interface SidebarRowInteractionCollaborators {
  connections: ReadSignal<TreeConnection[]>;
  expandedItems: ReadSignal<string[]>;
  setExpandedItems: (ids: string[]) => void;
  expandItem: (id: string) => void;
  setFocused: (id: string | null) => void;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  addTabPending: ReadSignal<boolean>;
  editingFolderId: Signal<string | null>;
  openSchemaModalCommand: ReadSignal<((ref: CollectionRef) => void) | null>;
  openQueryTab: SidebarInputs['openQueryTab'];
  getDefaultCode: (collectionName: string) => string;
  openMenu: (target: ContextMenuTarget, position: MenuPosition) => void;
  toggleCollapsedWrite: (vars: { id: string; collapsed: boolean }) => void;
  /** The listings of the open lists and their details (`sidebar.catalog.ts`). */
  catalog: SidebarCatalog;
  isPageFresh: (page: { listing: CatalogListing } | undefined) => boolean;
  /** `sidebar.freshness.ts`. */
  markChecked: (listId: string) => void;
  markProblem: (listId: string, error: unknown) => void;
  revalidateIfStale: (listId: string) => void;
  refreshList: (listId: string) => Promise<void>;
  /** `sidebar.navigation.ts`, passed as a wrapper because it is constructed later. */
  refreshCollection: (
    target: { connectionId: string; dbName: string; collectionName: string },
    options: { announce: boolean }
  ) => Promise<void>;
  /** What Enter does on a status line (`TreeNodesResult.statusActions`). */
  runStatusAction: (statusRowId: string) => void;
  /** Wrappers, since the menu actions are created later and only called after. */
  needsConnectPrompt: (error: unknown) => boolean;
  connectWithPrompts: (
    connectionId: string,
    connectionName: string,
    treeItemId: string,
    cause?: unknown
  ) => Promise<ConnectOutcome>;
  /** Each connection's status: the palette's Refresh All skips one that is not online. */
  connectionStatuses: ReadSignal<Readonly<Record<string, string | undefined>>>;
  /** The connections the user disconnected: the palette's Refresh All skips them. */
  userDisconnects: Pick<UserDisconnects, 'has'>;
  /** SQL rows read their own members on expansion. */
  sqlTrees?: Pick<
    SqlTrees,
    | 'owns'
    | 'isExpandable'
    | 'refresh'
    | 'targetOf'
    | 'openEntry'
    | 'profileOf'
    | 'refreshAll'
    | 'connectionOf'
  >;
}

export function createSidebarRowInteraction(ctx: Ctx, deps: SidebarRowInteractionCollaborators) {
  const {
    connections,
    expandedItems,
    setExpandedItems,
    expandItem,
    setFocused,
    addLoadingKey,
    removeLoadingKey,
    addTabPending,
    editingFolderId,
    openSchemaModalCommand,
    openQueryTab,
    getDefaultCode,
    openMenu,
    toggleCollapsedWrite,
    catalog,
    isPageFresh,
    markChecked,
    markProblem,
    revalidateIfStale,
    refreshList,
    refreshCollection,
    runStatusAction,
    needsConnectPrompt,
    connectWithPrompts,
    sqlTrees,
    connectionStatuses,
    userDisconnects
  } = deps;

  /** Shared with the palette, deep links and MCP reveals, so they behave the same. */
  const { expandWithSync } = createSidebarSync(ctx, {
    connections,
    addLoadingKey,
    removeLoadingKey,
    rereadDetails: catalog.rereadDetails,
    expandItem,
    markChecked,
    markProblem,
    needsConnectPrompt: (error) => needsConnectPrompt(error),
    connectWithPrompts: (connectionId, connectionName, treeItemId, cause) =>
      connectWithPrompts(connectionId, connectionName, treeItemId, cause)
  });

  const { openListing, openIndexList } = createSidebarListLoading(ctx, {
    catalog,
    expandedItems,
    expandWithSync,
    isPageFresh,
    revalidateIfStale
  });

  function onExpandedItemsChange(itemIds: string[]): void {
    const current = expandedItems.peek();
    const oldSet = new Set(current);
    const newSet = new Set(itemIds);
    const addedItem = itemIds.find((id) => !oldSet.has(id));
    const removedItem = current.find((id) => !newSet.has(id));
    const toggledItem = addedItem || removedItem;
    const isExpanding = !!addedItem;

    if (!toggledItem) return;
    setExpandedItems(itemIds);

    if (toggledItem.startsWith('folder:')) {
      const folderId = toggledItem.replace('folder:', '');
      toggleCollapsedWrite({ id: folderId, collapsed: !isExpanding });
      return;
    }
    if (!isExpanding) return;
    // A SQL row's member lists it when it opens.
    if (sqlTrees?.owns(toggledItem)) return;

    void (async () => {
      const listing = listingKeyOf(toggledItem);
      const indexList = indexListKeyOf(toggledItem);
      if (listing) await openListing(toggledItem, listing.connectionId);
      else if (indexList) await openIndexList(toggledItem, indexList.connectionId);
    })();
  }

  /** Guards against a second tab creation while the first is still in flight. */
  let creatingTab: string | null = null;

  function onItemClick(itemId: string): void {
    // A hidden row ("3 hidden") opens and closes on a click, as a database row does.
    if (isHiddenRowId(itemId)) {
      const current = expandedItems.peek();
      setExpandedItems(
        current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId]
      );
      return;
    }
    // Single-click focuses a collection so the refresh hotkey can target it. A
    // document mousedown listener (bridge-side) clears it when clicking elsewhere.
    if (isCollectionLeafId(itemId)) setFocused(itemId);
    // A SQL database, schema or group opens or closes; an object only selects.
    if (sqlTrees?.isExpandable(itemId)) {
      const current = expandedItems.peek();
      onExpandedItemsChange(
        current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId]
      );
      return;
    }

    const child = parseCollectionChildId(itemId);
    if (child?.kind === 'schema') {
      const decoded = decodeTreeId(child.collectionId, 'collection');
      openSchemaModalCommand.value?.({
        connectionId: decoded[0]!,
        dbName: decoded[1]!,
        collectionName: decoded[2]!
      });
      return;
    }
    if (itemId.startsWith('connection:') || itemId.startsWith('db:') || child?.kind === 'indexes') {
      const current = expandedItems.peek();
      const next = current.includes(itemId)
        ? current.filter((id) => id !== itemId)
        : [...current, itemId];
      onExpandedItemsChange(next);
    }
  }

  /** Enter expands a collection, which a click only focuses; other rows use `onItemClick`. */
  function onItemActivate(itemId: string): void {
    // A status line's links are mouse shortcuts. Enter runs the first one.
    if (isStatusRowId(itemId)) {
      runStatusAction(itemId);
      return;
    }
    // A Redis entry row opens what it names, as its double-click does.
    if (sqlTrees?.openEntry(itemId)) return;
    // A SQL table opens from its chevron, so Enter opens it, as a collection's.
    const sqlTarget = sqlTrees?.owns(itemId) ? sqlTrees.targetOf(itemId) : null;
    const sqlRelation =
      (sqlTarget?.type === 'postgresqlObject' && isRelation(sqlTarget.locator)) ||
      sqlTarget?.type === 'clickhouseObject' ||
      (sqlTarget?.type === 'sqliteObject' && hasRows(sqlTarget.locator));
    if (!isCollectionLeafId(itemId) && !sqlRelation) {
      onItemClick(itemId);
      return;
    }
    if (!sqlRelation) setFocused(itemId);
    const current = expandedItems.peek();
    onExpandedItemsChange(
      current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId]
    );
  }

  async function onItemDoubleClick(itemId: string): Promise<void> {
    if (itemId.startsWith('folder:')) {
      editingFolderId.set(itemId.replace('folder:', ''));
      return;
    }
    // A PostgreSQL relation opens its SELECT draft, or the one already open; nothing runs.
    // Another PostgreSQL row opens nothing.
    if (sqlTrees?.owns(itemId)) {
      if (sqlTrees.openEntry(itemId)) return;
      const target = sqlTrees.targetOf(itemId);
      if (target?.type === 'postgresqlObject' && isRelation(target.locator)) {
        void openProviderDraft(
          ctx.deps,
          target.connectionId,
          target.locator as PostgresqlRelationLocator
        );
      }
      // Every ClickHouse object can be browsed.
      if (target?.type === 'clickhouseObject') {
        void openProviderDraft(ctx.deps, target.connectionId, target.locator);
      }
      // A SQLite table or view opens its Browse draft.
      if (target?.type === 'sqliteObject' && hasRows(target.locator)) {
        const { locator } = target;
        void openProviderDraft(ctx.deps, target.connectionId, { ...locator, kind: locator.kind });
      }
      return;
    }
    // A run opens a tab on a collection only: a status or virtual row opens none.
    if (!isCollectionLeafId(itemId)) return;
    if (creatingTab !== null || addTabPending.value) {
      ctx.deps.log.debug('Tab creation already in progress, ignoring duplicate click', {
        currentOperation: creatingTab,
        isPending: addTabPending.value,
        itemId
      });
      return;
    }
    const decoded = decodeTreeId(itemId, 'collection');
    if (decoded.length < 3) {
      ctx.deps.log.error('Invalid collection itemId format', undefined, { itemId });
      return;
    }
    const connectionId = decoded[0]!;
    const dbName = decoded[1]!;
    const collectionName = decoded[2]!;
    if (!connectionId || !dbName || !collectionName) {
      ctx.deps.log.error('Missing required values from itemId', undefined, {
        connectionId,
        dbName,
        collectionName,
        itemId
      });
      return;
    }
    creatingTab = itemId;
    const connection = connections.value.find((c) => c.id === connectionId);
    const title = collectionTabTitle(connection?.name, dbName, collectionName);
    try {
      await openQueryTab({
        connectionId,
        dbName,
        code: getDefaultCode(collectionName),
        title,
        allowAutorun: true
      });
      creatingTab = null;
    } catch (error) {
      creatingTab = null;
      throw error;
    }
    // Schema analysis is handled by the QueryTab editor when the tab opens
  }

  function onContextMenu(itemId: string, position: MenuPosition): void {
    // A hidden row's menu names its connection, which its container's row gives.
    if (isHiddenRowId(itemId)) {
      const parent = hiddenRowParentId(itemId);
      const owner =
        sqlTrees?.targetOf(parent) ?? resolveContextMenuTarget(parent, connections.value);
      const connectionId = (owner as { connectionId?: string } | null)?.connectionId;
      if (connectionId) openMenu({ type: 'hiddenRow', connectionId }, position);
      return;
    }
    // A SQL row's target holds its locator and the revision seen now.
    const target =
      sqlTrees?.targetOf(itemId) ?? resolveContextMenuTarget(itemId, connections.value);
    if (target) openMenu(target, position);
  }

  /**
   * F5 and the refresh button: a list row relists, a collection refreshes stats. The tree stops the
   * key.
   */
  function onRefreshRow(itemId: string): void {
    // A SQL row refreshes through its tree, even when nothing is open to refresh: the
    // MongoDB refresh would connect a profile it cannot read.
    const owner = ownerRowOf(itemId);
    if (sqlTrees?.owns(owner)) {
      sqlTrees.refresh(isHiddenRowId(itemId) ? owner : itemId);
      return;
    }
    if (isCollectionLeafId(itemId)) {
      const [connectionId, dbName, collectionName] = decodeTreeId(itemId, 'collection');
      if (connectionId && dbName && collectionName) {
        void refreshCollection({ connectionId, dbName, collectionName }, { announce: false });
      }
      return;
    }
    void refreshList(owner);
  }

  const refreshAll = createSidebarRefreshAll(ctx, {
    connections,
    expandedItems,
    refreshList,
    sqlTrees,
    connectionStatuses,
    userDisconnects
  });

  return {
    expandWithSync,
    onExpandedItemsChange,
    onItemClick,
    onItemActivate,
    onItemDoubleClick,
    onContextMenu,
    onRefreshRow,
    refreshAll
  };
}
