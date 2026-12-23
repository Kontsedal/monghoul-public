/**
 * Opens a database's Redis key browser, as `openProviderDraft.ts` opens a SQL draft. The sidecar
 * focuses the database's open
 * keys tab, or adds one. A new tab from Browse keys runs one Scan action when it shows; a tab a
 * pin opens reads its key only; a tab that was open already is shown as it was.
 *
 * The sidecar sends that first action to every window (`redisBrowser:intent`), and the window
 * that shows the tab marks it (`serverPush.controller.ts`). So a pin's Open of a tab in a detached
 * window reads the key there, and that window comes forward. The window comes from the sidecar's
 * answer, never from this window's shell, which can be stale right after a detach or a reattach.
 */
import type { AppDeps } from '@renderer/platform/deps';

/** The opened tab, and the detached window that holds it, or null for the main window. */
export interface OpenedRedisBrowser {
  tabId: string;
  windowId: string | null;
}

export async function openRedisBrowser(
  deps: Pick<AppDeps, 'trpc' | 'toast' | 'platform'>,
  target: { connectionId: string; database: number; key?: string }
): Promise<OpenedRedisBrowser | null> {
  try {
    const answer = await deps.trpc.redisTabs.open.mutate({
      connectionId: target.connectionId,
      database: target.database,
      ...(target.key === undefined ? {} : { key: target.key })
    });
    const tab = answer.tab;
    const windowId = answer.windowId ?? null;
    if (windowId !== null) await deps.platform.focusWindow(windowId).catch(() => {});
    return { tabId: tab.id, windowId };
  } catch (error) {
    deps.toast.error('Could not open the key browser', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}
