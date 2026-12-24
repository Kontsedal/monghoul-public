// Session-only tracker for tab IDs created via the "add tab" flow in this
// session. Used by the auto-run-on-open connection setting to distinguish
// brand-new tabs from tabs restored on app startup.
//
// Only user-initiated tabs are marked. Tabs created by MCP (or any other
// non-user origin) are deliberately excluded — see `serverPush.workspace.ts`'s
// workspace:tab-added handler, which calls `unmarkFreshTab` defensively to
// guarantee MCP tabs never auto-run even if a future code path mistakenly
// marks them.

const freshlyCreated = new Set<string>();

/*
 * A mark comes after the create's await, and the tab's view can mount before it: the push that
 * adds the tab arrives first. A view that looked once and found no mark would never run, and the
 * mark would wait for the next mount, such as a drag to another panel, which would then run the
 * query. So a mark is news: the version moves, and a view that waits re-reads.
 */
let version = 0;
const listeners = new Set<() => void>();

/** A count that moves with each mark, for `useSyncExternalStore`. */
export function freshTabsVersion(): number {
  return version;
}

/** Calls `listener` after each mark; answers the unsubscribe. */
export function subscribeFreshTabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function markTabAsFreshlyCreated(tabId: string): void {
  freshlyCreated.add(tabId);
  version++;
  for (const listener of [...listeners]) listener();
}

export function consumeFreshTab(tabId: string): boolean {
  const was = freshlyCreated.has(tabId);
  if (was) freshlyCreated.delete(tabId);
  return was;
}

export function unmarkFreshTab(tabId: string): void {
  freshlyCreated.delete(tabId);
}
