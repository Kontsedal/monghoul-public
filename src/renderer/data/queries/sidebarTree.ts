/**
 * The `sidebarTree` read side. `getBySection` is the Sidebar's tree model (folders merged with
 * their items on the server). The Sidebar is its only reader and writer; its invalidators are many:
 * the favourite writes, the tab title write, the push cases in `data/serverPush/serverPush.controller.ts` and
 * the sidebar's menu. Root defaults (5 min `staleTime`, retry 1).
 *
 * `refreshSidebarSection` is the one refresh helper: most writers await the refresh, and olas's
 * `invalidate()` resolves when the refetch settles and never rejects. With nothing subscribed (the
 * sidebar hidden), it marks the entry stale and resolves at once.
 */

import { defineQuery } from '@kontsedal/olas-core';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { TrpcClient } from '@renderer/platform/deps';

export type SidebarSection = 'favorites' | 'pinned' | 'connections';

/** Every section, for a caller that refreshes them all. */
export const SIDEBAR_SECTIONS: readonly SidebarSection[] = ['favorites', 'pinned', 'connections'];

/** One row of the merged folder/item tree, as the procedure returns it. */
export type SidebarTreeNode = Awaited<
  ReturnType<TrpcClient['sidebarTree']['getBySection']['query']>
>[number];

/**
 * Keyed by section, so the three subscriptions are three independent cache entries, and a
 * scoped invalidation (`'pinned'` after an unpin, and so on) refreshes one of them.
 */
export const sidebarTreeQuery = defineQuery({
  id: 'sidebarTree.getBySection',
  key: (section: SidebarSection) => [section],
  fetcher: ({ signal, deps }, section: SidebarSection) =>
    deps.trpc.sidebarTree.getBySection.query({ section }, { signal })
});

/**
 * Refresh one section and resolve when its data has landed. Resolves after the refetch settles
 * for a subscribed section, immediately (marks stale only) when the sidebar is hidden. Never
 * rejects.
 */
export function refreshSidebarSection(trpc: TrpcClient, section: SidebarSection): Promise<void> {
  return bindFor(trpc, sidebarTreeQuery).invalidate(section);
}
