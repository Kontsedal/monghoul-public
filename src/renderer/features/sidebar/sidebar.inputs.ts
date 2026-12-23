/**
 * Everything the Sidebar reads: the olas-owned reads, the values and commands the bridge pushes
 * in, and the values derived straight from them.
 *
 * It takes nothing but `ctx`, and declares the `createQuery` subscriptions, one more for the
 * active tab's body, the pushed values, the pushed commands and the computeds over them. Nothing
 * in it reads the tree, the expansion, the menu or a write. The consumers are spread across the
 * whole feature, so the return object is wide where the input is empty: it is a read surface, as
 * `sidebar.writes.ts` is a write surface.
 *
 * `openQueryTab` is here because it is the controller's writer of `addTabPending`, the pushed
 * value it raises around the `tab.addQuery` call.
 *
 * The controller calls it first, so each subscription is created at the same point relative to
 * the other modules' subscriptions and effects.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { computed, createQuery, signal } from '@kontsedal/olas-core';
import type { PinnedCollections } from '@renderer/data/queries/connections/connectionTree';
import {
  type ConnectionStatusMap,
  connectionStatusesQuery,
  pinnedCollectionsQuery
} from '@renderer/data/queries/connections/connectionTree';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import {
  hasListedProfile,
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import type { FavoriteQueries } from '@renderer/data/queries/favoriteQueries';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import {
  type SidebarSection,
  type SidebarTreeNode,
  sidebarTreeQuery
} from '@renderer/data/queries/sidebarTree';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getUiStateQuery } from '@renderer/data/queries/uiState';
import { addQueryTab } from '@renderer/data/writes/tabs';
import { getDefaultCodeFor } from '@renderer/workspace/snippetCode';
import type { WorkspaceShell } from '@shared/types';
import type { CollapsedSections, CollectionRef, MenuModalRequest } from './sidebar.types';

/** Stable empties, so a section with no data keeps one array identity forever. */
const NO_NODES: SidebarTreeNode[] = [];
const NO_STATUSES: ConnectionStatusMap = {};
const NO_PROFILES: ProfileRecord[] = [];
const NO_PINS: PinnedCollections = [];
const NO_FAVORITES: FavoriteQueries = [];

/** Every section starts expanded until `uiState.get` says otherwise. */
const DEFAULT_COLLAPSED_SECTIONS: CollapsedSections = {
  favorites: false,
  pinned: false,
  connections: false
};

/** A connection as a favorite's row shows it: a name and a color. */
export interface NamedConnection {
  id: string;
  name: string;
  color?: string | undefined;
}

/** What `createSidebarInputs` answers, for the modules that take a part of it. */
export type SidebarInputs = ReturnType<typeof createSidebarInputs>;

export function createSidebarInputs(ctx: Ctx) {
  const statuses = createQuery(ctx, connectionStatusesQuery, { key: () => [] as [] });
  const favorites = createQuery(ctx, sidebarTreeQuery, {
    key: (): [SidebarSection] => ['favorites']
  });
  const pinned = createQuery(ctx, sidebarTreeQuery, { key: (): [SidebarSection] => ['pinned'] });
  const connectionsSection = createQuery(ctx, sidebarTreeQuery, {
    key: (): [SidebarSection] => ['connections']
  });
  const pinnedCollectionsSub = createQuery(ctx, pinnedCollectionsQuery, { key: () => [] as [] });
  const favoriteQueriesSub = createQuery(ctx, favoriteQueriesQuery, { key: () => [] as [] });
  const snippetsSub = createQuery(ctx, snippetsQuery, { key: () => [] as [] });
  // `uiState.get`: the Sidebar reads `collapsedSections` and the one-shot `expandedTreeItems`
  // seed off it. The App root `createQuery`s the SAME query — olas dedupes by `queryId` to ONE
  // fetch, and the root's never-suspended subscription keeps the entry warm across the
  // Sidebar's hide/suspend, so a resume re-acquires it synchronously.
  const uiStateSub = createQuery(ctx, getUiStateQuery, { key: () => [] });
  /**
   * The connection tree the sidebar renders. The App root subscribes to the SAME query, so the
   * entry stays warm across the Sidebar's hide/suspend exactly as `uiState.get` does — a re-show
   * re-acquires it synchronously instead of painting an empty tree.
   */
  const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
  /** Every engine's profile summary: `connectionsSub` holds MongoDB's records only. */
  const summariesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

  /**
   * The default query code for a new tab on `collectionName`. Read at click time (`.peek()`), so
   * it is NOT a reactive dependency of anything.
   */
  const getDefaultCode = (collectionName: string): string =>
    getDefaultCodeFor(snippetsSub.data.peek(), collectionName);

  // A computed caches, so each reader sees one stable identity between changes.
  const connectionStatuses = computed(() => statuses.data.value ?? NO_STATUSES);
  const favoritesTree = computed(() => favorites.data.value ?? NO_NODES);
  const pinnedTree = computed(() => pinned.data.value ?? NO_NODES);
  const connectionsTree = computed(() => connectionsSection.data.value ?? NO_NODES);

  // The values the bridge pushes in. Each is a procedure that stays react-query-owned, or a
  // React-only fact. See the bridge for the per-procedure reason.
  /**
   * The owned workspace STRUCTURE (`WorkspaceShell`), pushed by the bridge from `app.shell`.
   * Carries `panels`/`activePanelId`/`tabMeta` but NO tab bodies, so the active-tab highlight
   * (`activeCollectionTreeId`) reads the active tab's body from `tabGetQuery` below.
   */
  const workspaceData = signal<WorkspaceShell | undefined>(undefined);
  const needsTitleBarTopPadding = signal(false);
  /**
   * Set around the `tab.addQuery` calls **only** — the markdown / monitor / user-management opens
   * never raise it. Read by the double-click guard and by the two context-menu opens.
   */
  const addTabPending = signal(false);

  /**
   * `activeCollectionTreeId` (the tree's active-row highlight) needs the active tab's BODY —
   * `dbName`, `result.collectionName`, `code` — which the structure's `tabMeta` deliberately
   * omits. So the active tab id comes off the structure and its body is subscribed from the SAME
   * olas `tab.get` entry the editor reads. The active tab is always warm, so the gate is
   * identity-only.
   */
  const activeTabId = computed<string | undefined>(() => {
    const s = workspaceData.value;
    const panel = s?.activePanelId ? s.panels?.[s.activePanelId] : undefined;
    return panel?.activeTabId;
  });
  const activeTabSub = createQuery(ctx, tabGetQuery, {
    key: (): [string] => [activeTabId.value ?? ''],
    enabled: () => !!activeTabId.value
  });

  /**
   * Open a query tab, raising `addTabPending` for as long as the write is in flight.
   *
   * The shared write (`data/writes/tabs.ts`) formats the code and prefills the olas `tab.get`
   * entry. It **rejects** on a failure, and each caller decides whether to catch, rethrow or
   * ignore it.
   */
  function openQueryTab(vars: Parameters<typeof addQueryTab>[1]): Promise<unknown> {
    addTabPending.set(true);
    return addQueryTab(ctx.deps.trpc, vars).finally(() => addTabPending.set(false));
  }

  // The commands the bridge pushes in.
  const openSchemaModalCommand = signal<((ref: CollectionRef) => void) | null>(null);
  /** The eager-JSX modal opens. */
  const openMenuModalCommand = signal<((request: MenuModalRequest) => void) | null>(null);
  const openCollectionCopyCommand = signal<
    | ((args: {
        connectionId: string;
        dbName: string;
        collectionName: string;
        targetConnectionId: string;
        targetDbName: string;
      }) => void)
    | null
  >(null);
  const openDatabaseCopyCommand = signal<
    ((args: { connectionId: string; dbName: string; targetConnectionId: string }) => void) | null
  >(null);
  const openAddConnectionModalCommand = signal<(() => void) | null>(null);

  const connections = computed(() => connectionsSub.data.value || NO_PROFILES);
  const pinnedCollections = computed(() => pinnedCollectionsSub.data.value || NO_PINS);
  const favoriteQueries = computed(() => favoriteQueriesSub.data.value || NO_FAVORITES);
  // Reads straight off the `uiState.get` subscription: the optimistic
  // `updateCollapsedSectionsMutation.onMutate` `setData`s the same cache, so a toggle shows
  // instantly and rollback-on-error re-derives here for free.
  const collapsedSections = computed(
    () => uiStateSub.data.value?.collapsedSections ?? DEFAULT_COLLAPSED_SECTIONS
  );
  const isLoading = computed(() => connectionsSub.isLoading.value);
  /** A connection of any engine: the list, not the get-started panel (`hasListedProfile`). */
  const hasConnections = computed(() => hasListedProfile(summariesSub.data.value));
  /**
   * The connections a favorite names, of every engine: a PostgreSQL favorite
   * shows its connection's name and color, as a MongoDB one does.
   */
  const favoriteConnections = computed<NamedConnection[]>(() => [
    ...connections.value,
    ...(summariesSub.data.value ?? [])
      .filter((row) => row.providerId !== 'mongodb')
      .map((row) => ({ id: row.id, name: row.name, color: row.color ?? undefined }))
  ]);

  return {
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
  };
}
