/**
 * The Sidebar's event-bus surface: the seven `ctx.on` listeners that drive the tree from elsewhere
 * (`navigateToCollection`, `navigateToDatabase`, `revealSqlObject`, `navigateToConnection`,
 * `sidebarExpand`, `sidebarCollapse`, `refreshActiveCollection`) and `refreshFocusedCollection`,
 * which emits onto it (Cmd/Ctrl+Shift+R). Each listener syncs what is missing behind a loading key,
 * refetches the tree, expands the path, then focuses and scrolls. `scrollRequest` and its `seq`
 * live here with their only writer (`focusAndScrollTo`); the controller re-exposes it for the
 * bridge's scroll poll.
 */

import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import type { CollectionTarget } from '@renderer/platform/events';
import { decodeTreeId, encodeTreeId } from '@renderer/utils/treeIds';
import { collectionChildId } from '@shared/tree/treeChildIds';
import { isListed, type SidebarCatalog } from './providerTrees/mongodb/sidebar.catalog';
import type { SqlTrees } from './providerTrees/sidebar.sqlTrees';
import { isCollectionLeafId } from './utils/treeIdHelpers';

/** What `focusAndScrollTo` asks the bridge for. `seq` makes a repeat request re-fire. */
export interface ScrollRequest {
  treeId: string;
  seq: number;
}

/** A `createMutation` / `trpcMutation` handle, as these listeners use it. */
type RunnableMutation<V> = { run: (vars: V) => Promise<unknown> };

export interface SidebarNavigationCollaborators {
  /**
   * The listings (`sidebar.catalog.ts`): a reveal loads a list that was never listed, or that
   * describes another server, before it opens the row.
   */
  catalog: SidebarCatalog;
  /** The expansion state (`sidebar.expansion.ts`). */
  expandedItems: ReadSignal<string[]>;
  setExpandedItems: (updater: string[] | ((prev: string[]) => string[])) => void;
  expandItem: (itemId: string) => void;
  expandItems: (itemIds: string[]) => void;
  setFocused: (itemId: string | null) => void;
  focusedItemId: ReadSignal<string | null>;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  /** `sidebar.freshness.ts`: a collection refresh re-checks its index list too. */
  markChecked: (listId: string) => void;
  /** `sidebar.freshness.ts`: the one refresh of a list, F5's and the menu's. */
  refreshList: (listId: string) => Promise<void>;
  /**
   * `sidebar.sync.ts`'s sync-behind-a-loading-key, shared with the tree's own expand.
   *
   * Running the syncs inline instead — `try { await syncX(); await refetch(); } finally
   * { removeLoadingKey(…) }` with no `catch` — makes a failure an unhandled rejection with no
   * message, because the loads are reported by their caller; and a `savePassword: false`
   * connection reached from the command palette or a deep link answers `PASSWORD_REQUIRED` with
   * nowhere to type it, while the same connection reached by clicking the row prompts correctly.
   */
  expandWithSync: (
    itemId: string,
    connectionId: string,
    needsSync: boolean,
    failureLabel: string,
    syncFn: () => Promise<unknown>
  ) => Promise<void>;
  /** The active query tab's collection, as a tree id — the no-focus fallback. */
  activeCollectionTreeId: ReadSignal<string | null>;
  /** The SQL trees' reveal: which rows open for a locator, or why it is hidden. */
  sqlTrees?: Pick<SqlTrees, 'revealOf'>;
  /** The hidden rows a reveal opens, so a hidden database or collection shows under its own. */
  mongoHiddenRows?: (connectionId: string, dbName: string, collectionName?: string) => string[];
  /** One of the writes in `sidebar.writes.ts`. */
  calculateCollectionStatsMutation: RunnableMutation<{
    connectionId: string;
    dbName: string;
    collectionName: string;
  }>;
}

export interface SidebarNavigation {
  /** The bridge's rAF scroll poll reads this; `focusAndScrollTo` is its only writer. */
  scrollRequest: Signal<ScrollRequest | null>;
  refreshFocusedCollection: (activeFallback?: CollectionTarget | null) => void;
  /** One collection's size and indexes. See the function for when it toasts. */
  refreshCollection: (target: CollectionTarget, options: { announce: boolean }) => Promise<void>;
}

export function createSidebarNavigation(
  ctx: Ctx,
  collaborators: SidebarNavigationCollaborators
): SidebarNavigation {
  const {
    catalog,
    expandedItems,
    setExpandedItems,
    expandItems,
    setFocused,
    focusedItemId,
    addLoadingKey,
    removeLoadingKey,
    markChecked,
    refreshList,
    expandWithSync,
    activeCollectionTreeId,
    calculateCollectionStatsMutation,
    sqlTrees,
    mongoHiddenRows
  } = collaborators;

  const scrollRequest = signal<ScrollRequest | null>(null);
  let scrollSeq = 0;

  /**
   * The focus write is controller state; the rAF poll and `document.querySelector` are the
   * bridge's. `seq` makes a repeat request for the same row re-fire rather than dedupe.
   */
  function focusAndScrollTo(treeId: string): void {
    setFocused(treeId);
    scrollSeq += 1;
    scrollRequest.set({ treeId, seq: scrollSeq });
  }

  /**
   * Cmd/Ctrl+Shift+R: refresh the focused collection, else the active query tab's. Dispatched from
   * the always-mounted App bridge, so it works while the sidebar is hidden (the controller
   * persists, suspended). A focused row (a plain signal that survives suspend) wins. The fallback
   * cannot use `activeCollectionTreeId`, whose suspended `tab.get` subscription keeps its stale
   * last value, so the App bridge passes `activeFallback` from `app.shell`:
   * - a `CollectionTarget`: refresh it;
   * - `null`: the active tab has no collection, so do nothing;
   * - `undefined`: a direct, awake caller, so use `activeCollectionTreeId`.
   */
  function refreshFocusedCollection(activeFallback?: CollectionTarget | null): void {
    const focused = focusedItemId.peek();
    if (focused && isCollectionLeafId(focused)) {
      const [connectionId, dbName, collectionName] = decodeTreeId(focused, 'collection');
      if (connectionId && dbName && collectionName) {
        ctx.deps.events.refreshActiveCollection.emit({ connectionId, dbName, collectionName });
      }
      return;
    }

    let target: CollectionTarget | null;
    if (activeFallback !== undefined) {
      // The caller resolved the target from the always-live source (a real target, or an explicit
      // `null` meaning "no collection → no-op"). Honor it verbatim — do NOT fall through to the
      // stale self-target.
      target = activeFallback;
    } else {
      // No arg: a direct/awake caller. Use the self-computed active-tab collection.
      target = null;
      const selfId = activeCollectionTreeId.value;
      if (selfId) {
        const [connectionId, dbName, collectionName] = decodeTreeId(selfId, 'collection');
        if (connectionId && dbName && collectionName) {
          target = { connectionId, dbName, collectionName };
        }
      }
    }
    if (target) ctx.deps.events.refreshActiveCollection.emit(target);
  }

  /**
   * Load the list of `listId` first when its listing was never listed or describes another
   * server. A listed one, an empty one included, opens as it is: an empty list is known.
   */
  async function loadUnlisted(listId: string, connectionId: string, failureLabel: string) {
    const page = await catalog.readListing(listId).catch(() => undefined);
    if (isListed(page)) return;
    await expandWithSync(listId, connectionId, true, failureLabel, () =>
      catalog.refreshListing(listId)
    );
  }

  ctx.on(ctx.deps.events.navigateToCollection, async ({ connectionId, dbName, collectionName }) => {
    const connectionTreeId = encodeTreeId('connection', connectionId);
    const dbTreeId = encodeTreeId('db', connectionId, dbName);
    const collectionTreeId = encodeTreeId('collection', connectionId, dbName, collectionName);

    await loadUnlisted(connectionTreeId, connectionId, 'Failed to sync databases');
    await loadUnlisted(dbTreeId, connectionId, 'Failed to sync collections');

    expandItems([
      connectionTreeId,
      dbTreeId,
      ...(mongoHiddenRows?.(connectionId, dbName, collectionName) ?? [])
    ]);
    focusAndScrollTo(collectionTreeId);
  });

  ctx.on(ctx.deps.events.navigateToDatabase, async ({ connectionId, dbName, refresh }) => {
    const connectionTreeId = encodeTreeId('connection', connectionId);
    const dbTreeId = encodeTreeId('db', connectionId, dbName);

    await loadUnlisted(connectionTreeId, connectionId, 'Failed to sync databases');
    // The palette's Mod+Enter: the database's list refreshes as F5 refreshes it.
    if (refresh) await refreshList(dbTreeId);

    expandItems([connectionTreeId, ...(mongoHiddenRows?.(connectionId, dbName) ?? [])]);
    focusAndScrollTo(dbTreeId);
  });

  // A SQL tab's table or database, as a pin's Reveal: the engine's tree says
  // which rows open, or why the row is hidden.
  ctx.on(ctx.deps.events.revealSqlObject, async ({ connectionId, locator, label }) => {
    const path = await sqlTrees?.revealOf(connectionId, locator).catch(() => undefined);
    if (!path) return;
    if ('hidden' in path) {
      ctx.deps.toast.info(`${label} is hidden in the tree`, {
        detail: `${path.hidden} Change it in the connection's options.`
      });
      return;
    }
    expandItems(path.open);
    focusAndScrollTo(path.row);
  });

  ctx.on(ctx.deps.events.navigateToConnection, async ({ connectionId, refresh }) => {
    const connectionTreeId = encodeTreeId('connection', connectionId);
    // The palette's Mod+Enter: the connection's list refreshes as F5 refreshes it.
    if (refresh) await refreshList(connectionTreeId);
    focusAndScrollTo(connectionTreeId);
  });

  ctx.on(ctx.deps.events.sidebarExpand, async ({ connectionId, dbName, collectionName }) => {
    const connectionTreeId = encodeTreeId('connection', connectionId);
    const itemsToExpand = [connectionTreeId];

    if (dbName) {
      await loadUnlisted(connectionTreeId, connectionId, 'Failed to sync databases');
      const dbTreeId = encodeTreeId('db', connectionId, dbName);
      itemsToExpand.push(dbTreeId);

      if (collectionName) {
        await loadUnlisted(dbTreeId, connectionId, 'Failed to sync collections');
        itemsToExpand.push(encodeTreeId('collection', connectionId, dbName, collectionName));
      }
    }

    expandItems(itemsToExpand);
  });

  ctx.on(ctx.deps.events.sidebarCollapse, ({ connectionId, dbName, collectionName }) => {
    let targetId: string;
    if (collectionName && dbName) {
      targetId = encodeTreeId('collection', connectionId, dbName, collectionName);
    } else if (dbName) {
      targetId = encodeTreeId('db', connectionId, dbName);
    } else {
      targetId = encodeTreeId('connection', connectionId);
    }

    setExpandedItems(expandedItems.peek().filter((id: string) => id !== targetId));
  });

  /** Collections being refreshed, so a second click on a busy row starts nothing. */
  const collectionsInFlight = new Set<string>();

  /**
   * Refresh one collection's size and indexes, in parallel, with a spinner on its row and on its
   * `indexes` row.
   *
   * Two callers. Cmd/Ctrl+Shift+R reaches it through the bus for the focused or active
   * collection, and the collection row's refresh button and F5 call it directly. `announce` is
   * the hotkey's success toast: the hotkey is pressed from the editor, where the tree may be
   * hidden or scrolled away, so the toast is its only answer. The row's button is pressed on the
   * row, which spins and updates in place, so it shows no success toast, like every other row
   * refresh. Both toast a failure, because a collection row has no status line.
   */
  async function refreshCollection(
    { connectionId, dbName, collectionName }: CollectionTarget,
    { announce }: { announce: boolean }
  ): Promise<void> {
    const collectionTreeId = encodeTreeId('collection', connectionId, dbName, collectionName);
    const indexesTreeId = collectionChildId('indexes', collectionTreeId);
    if (collectionsInFlight.has(collectionTreeId)) return;
    collectionsInFlight.add(collectionTreeId);

    addLoadingKey(collectionTreeId);
    addLoadingKey(indexesTreeId);
    try {
      // The indexes refresh re-reads the database's details itself; the stats write is re-read
      // after it, so the row shows both before its spinner stops.
      await Promise.all([
        catalog.refreshIndexes(indexesTreeId),
        calculateCollectionStatsMutation.run({ connectionId, dbName, collectionName })
      ]);
      markChecked(collectionTreeId);
      markChecked(indexesTreeId);
      await catalog.rereadDetails(indexesTreeId);
      if (announce) ctx.deps.toast.success(`Refreshed "${collectionName}"`);
    } catch (error) {
      ctx.deps.toast.error('Failed to refresh collection', {
        detail: error instanceof Error ? error.message : 'Unknown error'
      });
    } finally {
      collectionsInFlight.delete(collectionTreeId);
      removeLoadingKey(collectionTreeId);
      removeLoadingKey(indexesTreeId);
    }
  }

  // Fired by the Cmd+Shift+R hotkey.
  ctx.on(ctx.deps.events.refreshActiveCollection, (target) =>
    refreshCollection(target, { announce: true })
  );

  return { scrollRequest, refreshFocusedCollection, refreshCollection };
}
