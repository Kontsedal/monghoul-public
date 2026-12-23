/**
 * The `query.refreshCollection` (Cmd/Ctrl+Shift+R) handler. Registered by `useGlobalCommands` on
 * the always-mounted App bridge, because the sidebar bridge unmounts while the sidebar is hidden,
 * while its controller (and the sync mutations) persists.
 *
 * The target comes from `app.shell` and the shared `tabGetQuery` cache, not the sidebar. A hidden
 * sidebar's view of the active tab is stale: its pushed workspace data is frozen, and a suspended
 * subscription keeps its last value. The active tab's member keeps its `tab.get` warm. A focused
 * sidebar row still wins inside `refreshFocusedCollection`.
 */

import type { AppApi } from '@renderer/app.controller';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { TrpcClient } from '@renderer/platform/deps';
import type { CollectionTarget } from '@renderer/platform/events';
import { queryTabCollectionTarget } from '@renderer/workspace/queryCollectionTarget';
import { tabGetQuery } from './queries/tab';

export function makeRefreshCollectionHandler(
  app: AppApi,
  trpc: TrpcClient
): (options?: { tabOnly?: boolean }) => Promise<void> {
  return async (options) => {
    const sidebar = app.sidebar;
    // The sidebar was never shown → no persistent controller, nothing to refresh.
    if (!sidebar) return;

    // The active tab of the active panel, off the always-owned shell.
    const shell = app.shell.peek();
    const panel = shell?.activePanelId ? shell.panels[shell.activePanelId] : undefined;
    const activeTabId = panel?.activeTabId;

    let fallback: CollectionTarget | null = null;
    if (activeTabId) {
      // Warm read from the shared cache (the active member holds a live subscription);
      // `.catch` guards the never-fetched / errored case, matching `onExecuteQuery`.
      const body = await bindFor(trpc, tabGetQuery)
        .prefetch(activeTabId)
        .catch(() => null);
      fallback = queryTabCollectionTarget(body ?? null);
    }

    // The palette names the current tab on its row, so a run from it refreshes that tab's
    // collection and never the sidebar's focused row.
    if (options?.tabOnly) {
      if (fallback) app.events.refreshActiveCollection.emit(fallback);
      return;
    }
    // A focused sidebar collection row wins inside `refreshFocusedCollection`; otherwise
    // it uses this always-active fallback.
    sidebar.refreshFocusedCollection(fallback);
  };
}
