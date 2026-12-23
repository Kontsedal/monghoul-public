import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { computed } from '@kontsedal/olas-core';
import type { ConnectionStatusMap } from '@renderer/data/queries/connections/connectionTree';
import type { SidebarSection, SidebarTreeNode } from '@renderer/data/queries/sidebarTree';
import type { TreeConnection } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import type { SidebarInputs } from '@renderer/features/sidebar/sidebar.inputs';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { queryTabCollectionTarget } from '@renderer/workspace/queryCollectionTarget';
import { redisRevealTarget } from '@renderer/workspace/tabStrip/redisRevealTarget';
import { clickhouseRevealPath } from '@shared/providers/clickhouse/clickhouseNavigation';
import { postgresqlRevealPath } from '@shared/providers/postgresql/postgresqlNavigation';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { redisRevealPath } from '@shared/providers/redis/redisNavigation';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { sqliteRevealPath } from '@shared/providers/sqlite/sqliteNavigation';
import type { ContextMenuActions } from '../menu/sidebar.menu';
import type { SqlRootRows } from '../providerTrees/sidebar.sqlRows';
import type { ListProblem } from '../sidebar.freshness';
import { buildTreeNodes, type TreeRowActions } from '../sidebar.helpers';
import { isCollectionLeafId } from '../utils/treeIdHelpers';
import type { FolderActions, SidebarRow } from './sidebar.rows';

/**
 * The tree the view renders, derived from the connection list and the `connections` section rows.
 *
 * Three things hang off it and are here for that reason: the folder-rename callbacks the rows
 * carry, the server `isCollapsed` → local expansion reconcile, and the search behaviour that
 * expands everything a filter matched and puts it back when the filter clears. All four read the
 * same projection, and separating them would mean recomputing it.
 */
export interface SidebarTreeProjectionCollaborators {
  connections: ReadSignal<TreeConnection[]>;
  connectionsTree: ReadSignal<SidebarTreeNode[]>;
  connectionStatuses: ReadSignal<ConnectionStatusMap>;
  loadingKeys: ReadSignal<Set<string>>;
  searchTerm: ReadSignal<string>;
  expandedItems: ReadSignal<string[]>;
  setExpandedItems: (ids: string[]) => void;
  /** Holds the expansion saves while a search term is set. */
  holdPersist: (held: boolean) => void;
  editingFolderId: Signal<string | null>;
  activeTabId: ReadSignal<string | undefined>;
  activeTabSub: Pick<SidebarInputs['activeTabSub'], 'data'>;
  renameFolderWrite: (vars: { id: string; name: string }) => void;
  /** Asks first, then writes — see `sidebar.controller.ts`. */
  removeFolder: (id: string) => void;
  createFolderWrite: (vars: {
    name: string;
    section: SidebarSection;
    parentId?: string | null;
  }) => void;
  /** `sidebar.freshness.ts`: when each list was checked, and its last failure. */
  checkedAt: ReadSignal<Record<string, number>>;
  listProblems: ReadSignal<Record<string, ListProblem>>;
  /** F5's dispatch (`onRefreshRow`), so a row's button and the key cannot disagree. */
  refreshRow: (treeId: string) => void;
  /** A getter, because the controller builds the menu actions after this projection. */
  menuActions: () => ContextMenuActions;
  /** The SQL roots with their rows (`sidebar.sqlTrees.ts`). */
  sqlRoots?: ReadSignal<ReadonlyMap<string, SqlRootRows>>;
  /** A MongoDB hidden child's Show Again (`sidebar.visibility.ts`); no hidden row without it. */
  showAgain?: TreeRowActions['showAgain'];
}

export function createSidebarTreeProjection(ctx: Ctx, deps: SidebarTreeProjectionCollaborators) {
  const {
    connections,
    connectionsTree,
    connectionStatuses,
    loadingKeys,
    searchTerm,
    expandedItems,
    setExpandedItems,
    holdPersist,
    editingFolderId,
    activeTabId,
    activeTabSub,
    renameFolderWrite,
    removeFolder,
    createFolderWrite,
    checkedAt,
    listProblems,
    refreshRow,
    menuActions,
    sqlRoots,
    showAgain
  } = deps;

  const folderActions: FolderActions = {
    onRenameFolder: (id) => editingFolderId.set(id),
    onCommitRenameFolder: (id, name) => {
      renameFolderWrite({ id, name });
      editingFolderId.set(null);
    },
    onCancelRenameFolder: () => editingFolderId.set(null),
    onRemoveFolder: (id) => removeFolder(id),
    onCreateSubfolder: (parentId) =>
      createFolderWrite({ name: 'New Folder', section: 'connections', parentId })
  };

  /** What the refresh buttons and the status lines call. The modal opens are the menu's own. */
  const connectionNameOf = (connectionId: string): string =>
    connections.peek().find((c) => c.id === connectionId)?.name ?? '';
  const rowActions: TreeRowActions = {
    refresh: (treeId) => refreshRow(treeId),
    connect: (connectionId) =>
      menuActions().connect({
        type: 'connection',
        connectionId,
        connectionName: connectionNameOf(connectionId)
      }),
    editConnection: (connectionId, section) =>
      menuActions().editConnection(
        { type: 'connection', connectionId, connectionName: connectionNameOf(connectionId) },
        section
      ),
    createDatabase: (connectionId) =>
      menuActions().createDatabase({
        type: 'connection',
        connectionId,
        connectionName: connectionNameOf(connectionId)
      }),
    createCollection: (connectionId, dbName) =>
      menuActions().createCollection({ type: 'database', connectionId, dbName }),
    ...(showAgain ? { showAgain } : {})
  };

  const treeProjection = computed(() =>
    buildTreeNodes(
      connections.value,
      loadingKeys.value,
      searchTerm.value,
      connectionsTree.value,
      connectionStatuses.value,
      folderActions,
      editingFolderId.value,
      {
        checkedAt: checkedAt.value,
        problems: listProblems.value,
        rowActions,
        ...(sqlRoots ? { providerRoots: sqlRoots.value } : {})
      }
    )
  );
  const treeNodes = computed(() => treeProjection.value.nodes);
  const matchCount = computed(() => treeProjection.value.matchCount);
  /** What Enter does on each status line. Read at key time, so it is never stale. */
  const statusActions = computed(() => treeProjection.value.statusActions);

  /**
   * Server `isCollapsed` to local expansion, reconciled one way (the server row is the truth for
   * folders). Two guards, each enough alone: `expandedItems` is read with `peek()` (this effect
   * writes it), and a previous-value guard on the rows. Drop both and collapsing a server-expanded
   * folder is undone at once, which the test file pins.
   */
  let previousFolderRows: SidebarTreeNode[] | undefined;
  ctx.effect(() => {
    const rows = connectionsTree.value;
    if (rows === previousFolderRows) return;
    previousFolderRows = rows;

    const folderNodes = rows.filter((n) => n.nodeType === 'folder');
    if (folderNodes.length === 0) return;
    const expandedFolderIds = folderNodes
      .filter((n) => !n.isCollapsed)
      .map((n) => `folder:${n.id}`);
    const collapsedFolderIds = folderNodes
      .filter((n) => n.isCollapsed)
      .map((n) => `folder:${n.id}`);
    const currentSet = new Set(expandedItems.peek());
    let changed = false;
    for (const id of expandedFolderIds) {
      if (!currentSet.has(id)) {
        currentSet.add(id);
        changed = true;
      }
    }
    for (const id of collapsedFolderIds) {
      if (currentSet.has(id)) {
        currentSet.delete(id);
        changed = true;
      }
    }
    if (changed) setExpandedItems([...currentSet]);
  });

  /**
   * Auto-expand while filtering, and show the user's expansion again when the filter clears.
   *
   * The read set is deliberately narrow: `searchTerm` and the projection (for `nodes` +
   * `matchCount`). While a term is set the expansion holds its saves: the filter's
   * rows show, and the user's own expansion is kept apart in `sidebar.expansion.ts`, which a
   * profile delete prunes and which comes back when the hold lifts.
   */
  /** Whether the filter's temporary expansion shows (the saves are held meanwhile). */
  let filtering = false;
  ctx.effect(() => {
    const term = searchTerm.value;
    const { nodes, matchCount: matches } = treeProjection.value;

    if (term) {
      if (!filtering) {
        filtering = true;
        // The filter's expansion is temporary: nothing is saved while a term is set.
        holdPersist(true);
      }
      const ids: string[] = [];
      const normalized = term.toLowerCase().trim();
      const collect = (items: readonly SidebarRow[]) => {
        for (const node of items) {
          if (!node.children || node.children.length === 0 || node.id.startsWith('collection:'))
            continue;
          if (node.id.startsWith('db:')) {
            const hasMatchingChild = node.children.some(
              (c) => c.id.startsWith('collection:') && c.title?.toLowerCase().includes(normalized)
            );
            if (!hasMatchingChild) continue;
          }
          ids.push(node.id);
          collect(node.children);
        }
      };
      collect(nodes);
      if (matches > 0 && ids.length > 0) setExpandedItems(ids);
    } else if (filtering) {
      filtering = false;
      // Lifting the hold shows the user's expansion again, pruned of any profile deleted
      // meanwhile; it was never changed, so nothing is written.
      holdPersist(false);
    }
  });

  const sortableIds = computed<string[]>(() => {
    if (searchTerm.value) return [];
    const ids: string[] = [];
    const collect = (nodes: readonly SidebarRow[]) => {
      for (const node of nodes) {
        if (
          node.id.startsWith('connection:') ||
          node.id.startsWith('folder:') ||
          node.id.startsWith('db:') ||
          isCollectionLeafId(node.id)
        ) {
          ids.push(node.id);
        }
        if (node.children) collect(node.children);
      }
    };
    collect(treeNodes.value);
    return ids;
  });

  const activeCollectionTreeId = computed<string | null>(() => {
    if (!activeTabId.value) return null;
    // The active tab's body from `tabGetQuery` (the structure's `tabMeta` has no
    // dbName/result/code); the three-strategy extraction is shared with the root's
    // refresh-collection dispatch (`workspace/queryCollectionTarget.ts`).
    const target = queryTabCollectionTarget(activeTabSub.data.value);
    if (!target) return null;
    return encodeTreeId('collection', target.connectionId, target.dbName, target.collectionName);
  });
  /**
   * The active SQL draft's table as a tree row, for the highlight: a Browse draft names its table
   * (`originResource`); a hand-written draft names none. A table's row is its plain reveal path:
   * only a schema's own row folds. A Redis tab names its database row.
   */
  const activeSqlTreeId = computed<string | null>(() => {
    if (!activeTabId.value) return null;
    const data = activeTabSub.data.value as { type?: string } | undefined;
    if (data?.type === 'redis') {
      const target = redisRevealTarget(data as RedisTab);
      return target ? redisRevealPath(target.connectionId, target.locator).row : null;
    }
    const body = data as ProviderQueryTab | undefined;
    if (body?.type !== 'provider-query' || body.unavailable || !body.originResource) return null;
    const locator = body.originResource;
    if (locator.providerId === 'clickhouse') {
      return clickhouseRevealPath(body.connectionId, locator).row;
    }
    if (locator.providerId === 'sqlite') return sqliteRevealPath(body.connectionId, locator).row;
    return postgresqlRevealPath(body.connectionId, locator).row;
  });
  return {
    treeNodes,
    matchCount,
    statusActions,
    sortableIds,
    activeCollectionTreeId,
    activeSqlTreeId
  };
}
