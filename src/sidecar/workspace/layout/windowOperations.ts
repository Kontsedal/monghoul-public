import type { DetachedWindow } from '@shared/types';
import { broadcastEvent } from '../../platform/eventBus';
import { forgetProviderResult } from '../tabs/providerSessionResults';
import { forgetSessionResult } from '../tabs/sessionResults';
import { rejectPendingApproval, type TabReviews } from '../tabs/tabLifecycle';
import { DEFAULT_DETACHED_WINDOW_BOUNDS, type WorkspaceRepository } from '../workspaceRepository';
import { getDefaultPanelId, readWorkspace } from '../workspaceState';
import { cleanupEmptyPanel } from './panelOperations';

export async function getDetachedWindows(
  repository: WorkspaceRepository
): Promise<DetachedWindow[]> {
  const workspace = await readWorkspace(repository);
  return workspace.windows.filter((w): w is DetachedWindow => w.type === 'detached');
}

/*
 * Every write here runs under the workspace write lock, which `WorkspaceModel` takes
 * (`workspaceWrites.ts`). Each one changes its rows in one transaction, and a
 * step that awaits (the approval rejection) runs before the rows change.
 */

export async function detachTab(
  repository: WorkspaceRepository,
  tabId: string
): Promise<DetachedWindow | null> {
  const tab = await repository.getTab(tabId);
  if (!tab) return null;
  // A closed tab, or one that is already in a window, has nothing to detach:
  // a detach of a closed tab made a window for it.
  if (await repository.getClosedTab(tabId)) throw new Error(`Tab ${tabId} is closed`);
  if (!tab.panelId) throw new Error(`Tab ${tabId} is not in a panel`);

  const panelId = tab.panelId;
  let sourceActive: { panelId: string; activeTabId: string | null } | undefined;

  if (panelId) {
    const panelTabs = await repository.getPanelTabs(panelId);
    const workspace = await readWorkspace(repository);
    const panel = workspace.panels[panelId];

    if (panel?.activeTabId === tabId && panelTabs.length > 1) {
      const newActiveId = panelTabs.find((t) => t.id !== tabId)?.id;
      if (newActiveId) sourceActive = { panelId, activeTabId: newActiveId };
    } else if (panelTabs.length === 1) {
      sourceActive = { panelId, activeTabId: null };
    }
  }

  const bounds = { ...DEFAULT_DETACHED_WINDOW_BOUNDS };
  // The panel's new active tab, the tab's row and the window row are one transaction.
  const windowId = await repository.detachTab(tabId, bounds, sourceActive);

  if (panelId) await cleanupEmptyPanel(repository, panelId);

  broadcastEvent({ type: 'workspace:invalidate' });
  return { id: windowId, type: 'detached', tabId, bounds };
}

/**
 * Put a detached tab back into a panel. The tab and the panel are checked before anything is
 * written, so a wrong or stale `targetPanelId` (an MCP `window_reattach` call can send any
 * string) is refused and nothing changes. A late failure on the tab's foreign key would leave the
 * tab in no panel and no window. The tab must be open and in a window: a reattach of a tab in a
 * panel would leave that panel empty, and one of a closed tab would give a panel a closed active
 * tab.
 */
export async function reattachTab(
  repository: WorkspaceRepository,
  tabId: string,
  targetPanelId?: string
): Promise<void> {
  const tab = await repository.getTab(tabId);
  if (!tab) throw new Error(`Tab ${tabId} not found`);
  if (await repository.getClosedTab(tabId)) throw new Error(`Tab ${tabId} is closed`);
  const windows = await getDetachedWindows(repository);
  if (tab.panelId || !windows.some((w) => w.tabId === tabId)) {
    throw new Error(`Tab ${tabId} is not detached`);
  }
  const panelId = targetPanelId || (await getDefaultPanelId(repository));
  if (!(await repository.panelExists(panelId))) throw new Error(`Panel ${panelId} not found`);

  await repository.reattachTab(tabId, panelId);

  // The main window may hold the tab's record from before the detach; it reads it again.
  broadcastEvent({ type: 'workspace:invalidate', payload: { reattachedTabId: tabId } });
}

export async function closeDetachedWindow(
  repository: WorkspaceRepository,
  windowId: string,
  reviews?: TabReviews
): Promise<void> {
  const detachedWindows = await getDetachedWindows(repository);
  const dw = detachedWindows.find((w) => w.id === windowId);

  // The tab is orphaned once its window is gone (`panelId` is already null), so it has to be
  // closed — but SOFT, exactly as `removeTab` closes an ordinary tab. A hard DELETE would make
  // the window's own close button the one close in the app that cannot be undone: the tab never
  // reaches the closed-tab list and `restoreTab` cannot find it.
  if (dw?.tabId) {
    // The same rejection `removeTab` performs. This path cannot go through it — a detached tab
    // has no `panelId`, and `removeTab` returns early on that — so the hook is shared rather than
    // the method, and closing the window a review tab was detached into declines it exactly as
    // closing it in the main window does.
    // It runs BEFORE the rows change: when it throws, the window and its tab stay as they were,
    // and the tab is never left open in no window.
    await rejectPendingApproval(reviews, dw.tabId);
    // The session copies go with the stored result, as `removeTab` drops them.
    forgetSessionResult(dw.tabId);
    forgetProviderResult(dw.tabId);
    await repository.closeDetachedTab(dw.tabId);
    await repository.purgeOldClosedTabs(100);
  } else {
    await repository.closeDetachedWindow(windowId);
  }

  broadcastEvent({ type: 'workspace:invalidate' });
}

/**
 * Close a detached monitor, user-management or map tab of a deleted profile. The tab closes soft, with no purge, and its window row goes. The detached webview
 * closes itself when its window leaves the shell. The delete stopped the profile's work and
 * rejects its approvals itself, and these tab types hold no result, so nothing else is closed.
 * The window row and the tab close are one transaction.
 */
export async function closeDetachedTab(
  repository: WorkspaceRepository,
  tabId: string
): Promise<void> {
  await repository.closeDetachedTab(tabId);
  broadcastEvent({ type: 'workspace:invalidate', payload: { closedTabId: tabId } });
}
