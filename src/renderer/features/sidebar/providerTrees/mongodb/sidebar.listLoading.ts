/**
 * Loads a MongoDB list when its row opens, and again when an edit of the connection turns its
 * listing `unverified`.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import type { SidebarSync } from '../../sidebar.sync';
import { indexListKeyOf, isListed, listingKeyOf, type SidebarCatalog } from './sidebar.catalog';

export interface SidebarListLoadingCollaborators {
  catalog: SidebarCatalog;
  expandedItems: ReadSignal<string[]>;
  expandWithSync: SidebarSync['expandWithSync'];
  /** `sidebar.freshness.ts`. */
  isPageFresh: (page: { listing: CatalogListing } | undefined) => boolean;
  revalidateIfStale: (listId: string) => void;
}

export function createSidebarListLoading(ctx: Ctx, deps: SidebarListLoadingCollaborators) {
  const { catalog, expandedItems, expandWithSync, isPageFresh, revalidateIfStale } = deps;

  /** The lists loading for an expand or a reload, so a second one for a list starts nothing. */
  const loadingLists = new Set<string>();

  /** Load one list behind its row, its failure on the row's status line. */
  async function loadListing(listId: string, connectionId: string): Promise<void> {
    if (loadingLists.has(listId)) return;
    loadingLists.add(listId);
    try {
      const isIndexes = indexListKeyOf(listId) !== undefined;
      const label = isIndexes
        ? 'Failed to sync indexes'
        : listId.startsWith('db:')
          ? 'Failed to sync collections'
          : 'Failed to sync databases';
      await expandWithSync(
        listId,
        connectionId,
        true,
        label,
        () => (isIndexes ? catalog.refreshIndexes(listId) : catalog.refreshListing(listId)),
        {
          reveal: false,
          report: 'inline'
        }
      );
    } finally {
      loadingLists.delete(listId);
    }
  }

  /**
   * Show a listed level and re-check it quietly when stale; load one never listed or `unverified`.
   */
  async function openListing(listId: string, connectionId: string): Promise<void> {
    const page = await catalog.readListing(listId).catch(() => undefined);
    if (isListed(page)) {
      if (!isPageFresh(page)) revalidateIfStale(listId);
      return;
    }
    await loadListing(listId, connectionId);
  }

  /**
   * Lists turned `unverified` while running reload as one queue per connection, stopping at the
   * first failure, so a prompt asks once. At startup they wait for the user.
   */
  const lastState = new Map<string, string>();
  /** The lists waiting to reload, by connection. A turn that lands later joins its queue. */
  const reloadQueues = new Map<string, Set<string>>();
  /** Lists deferred while their connection row was collapsed. */
  const deferred = new Set<string>();

  const isConnectionOpen = (connectionId: string) =>
    expandedItems.peek().includes(encodeTreeId('connection', connectionId));

  async function reloadConnection(connectionId: string): Promise<void> {
    const queue = reloadQueues.get(connectionId);
    while (queue && queue.size > 0) {
      // A collapse stops the queue; what is left waits for the row to open again.
      if (!isConnectionOpen(connectionId)) {
        for (const listId of queue) deferred.add(listId);
        queue.clear();
        break;
      }
      // The connection's own list (no `db:` prefix) goes first whenever it waits.
      const listId = [...queue].find((id) => !id.startsWith('db:')) ?? [...queue][0]!;
      queue.delete(listId);
      await loadListing(listId, connectionId);
      if (!isListed(await catalog.readListing(listId).catch(() => undefined))) {
        queue.clear();
      }
    }
    reloadQueues.delete(connectionId);
  }

  function enqueueReload(connectionId: string, listId: string): void {
    const queue = reloadQueues.get(connectionId);
    if (queue) {
      queue.add(listId);
      return;
    }
    reloadQueues.set(connectionId, new Set([listId]));
    void reloadConnection(connectionId);
  }

  ctx.effect(() => {
    // Tracked: a connection row that opens releases its deferred lists. The queue defers a list
    // of a collapsed connection again (`reloadConnection`).
    void expandedItems.value;
    for (const [listId, page] of catalog.pages.value) {
      const key = listingKeyOf(listId);
      if (!key) continue;
      const previous = lastState.get(listId);
      const state = page.listing.state;
      lastState.set(listId, state);
      if (state !== 'unverified') {
        deferred.delete(listId);
        continue;
      }
      const turned = previous !== undefined && previous !== 'unverified';
      if (!turned && !deferred.has(listId)) continue;
      deferred.delete(listId);
      enqueueReload(key.connectionId, listId);
    }
  });

  /** An `indexes` row by `openListing`'s rules; a row the user closed stays closed. */
  async function openIndexList(listId: string, connectionId: string): Promise<void> {
    const described = await catalog.readIndexList(listId).catch(() => undefined);
    if (isListed(described)) {
      if (!isPageFresh(described)) revalidateIfStale(listId);
      return;
    }
    await loadListing(listId, connectionId);
  }

  return { openListing, openIndexList };
}
