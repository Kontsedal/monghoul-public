import type { LayoutNode, MainWindow, SplitPlacement } from '@shared/types';
import { broadcastEvent } from '../../platform/eventBus';
import type { WorkspaceRepository } from '../workspaceRepository';
import { getDefaultPanelId, getMainWindow, readWorkspace } from '../workspaceState';
import { applySizes, insertSplit, layoutContainsPanel, withoutPanel } from './layoutTree';

/*
 * Every exported write here runs under the workspace write lock, which `WorkspaceModel` takes
 * (`workspaceWrites.ts`). The read-modify-write of the layout and the
 * "is this panel empty" checks depend on it: no other structural write runs between the read and
 * the write.
 */

export async function renamePanelName(
  repository: WorkspaceRepository,
  panelId: string,
  name: string
): Promise<void> {
  await repository.updatePanelName(panelId, name.trim());
  broadcastEvent({ type: 'workspace:invalidate' });
}

export async function removePanel(repository: WorkspaceRepository, panelId: string): Promise<void> {
  // The default panel is RESOLVED, not the constant: `DEFAULT_PANEL_ID` (`'default-panel'`) is a
  // real row only in a workspace the app bootstrapped. A workspace whose root panel is a UUID has
  // no such row, and moving tabs onto it fails with `FOREIGN KEY constraint failed`.
  const workspace = await readWorkspace(repository);
  // The same rule as `cleanupEmptyPanel`, for every panel id: a panel closes when another panel is
  // in the main layout, so the layout never loses its last panel. An old store's `default-panel`
  // closes like a UUID panel.
  const mainWindow = workspace.windows.find((w): w is MainWindow => w.type === 'main');
  const others = Object.keys(workspace.panels).filter(
    (id) => id !== panelId && (!mainWindow || layoutContainsPanel(mainWindow.layout, id))
  );
  if (others.length === 0) return;

  // The tabs go to the default panel, unless that is the panel closing (or one no layout names).
  const defaultPanelId = await getDefaultPanelId(repository);
  const fallbackPanelId = others.includes(defaultPanelId) ? defaultPanelId : others[0]!;

  const panelTabs = await repository.getPanelTabs(panelId);
  const closingActiveTabId = workspace.panels[panelId]?.activeTabId;

  for (const tab of panelTabs) {
    await repository.moveTabToPanel(tab.id, fallbackPanelId);
  }

  // A tab must be selected in the panel that just received them, or it shows a tab strip over a
  // blank body.
  if (panelTabs.length > 0 && !workspace.panels[fallbackPanelId]?.activeTabId) {
    const arriving = panelTabs.some((t) => t.id === closingActiveTabId)
      ? closingActiveTabId
      : panelTabs[0]?.id;
    if (arriving) await repository.updatePanelActiveTab(fallbackPanelId, arriving);
  }

  // The layout, the `activePanelId` reset and the row delete are one transaction. The panel that
  // received the tabs becomes the active one when the closed panel was.
  await repository.deletePanel(panelId, {
    layout: await layoutWithout(repository, panelId),
    activeFallback: fallbackPanelId
  });

  broadcastEvent({ type: 'workspace:invalidate' });
}

/**
 * Move a tab into another panel.
 *
 * The panel id is checked BEFORE anything is written. Unvalidated, a move to an unknown panel
 * writes `activePanelId` to that id and only then throws on the tab's foreign key, leaving the
 * workspace pointing at a row that does not exist. `getDefaultPanelId()` would then return the
 * dangling id and every new tab would fail with `FOREIGN KEY constraint failed`. Two windows
 * racing, one moving into a panel the other just closed, can reach it.
 */
export async function moveTabToPanel(
  repository: WorkspaceRepository,
  tabId: string,
  targetPanelId: string,
  insertIndex?: number
): Promise<void> {
  const tab = await repository.getTab(tabId);
  if (!tab) return;

  const sourcePanelId = tab.panelId;
  if (sourcePanelId === targetPanelId) return;

  if (!(await repository.panelExists(targetPanelId))) {
    throw new Error(`Panel ${targetPanelId} not found`);
  }

  const { sourceActive, wasLastTab } = await planSourceHandover(repository, tabId, sourcePanelId);

  await repository.applyTabMove({
    tabId,
    targetPanelId,
    sourcePanelId: sourceActive?.panelId,
    sourceActiveTabId: sourceActive?.activeTabId,
    insertIndex
  });

  if (sourcePanelId && wasLastTab) {
    await cleanupEmptyPanel(repository, sourcePanelId);
  }

  broadcastEvent({ type: 'workspace:invalidate' });
}

/** Who the source panel selects once this tab leaves it, and whether it empties in the process. */
async function planSourceHandover(
  repository: WorkspaceRepository,
  tabId: string,
  sourcePanelId: string | null | undefined
): Promise<{
  sourceActive: { panelId: string; activeTabId: string | null } | undefined;
  wasLastTab: boolean;
}> {
  if (!sourcePanelId) return { sourceActive: undefined, wasLastTab: false };

  const workspace = await readWorkspace(repository);
  const sourcePanel = workspace.panels[sourcePanelId];
  const sourceActive =
    sourcePanel?.activeTabId === tabId
      ? {
          panelId: sourcePanelId,
          activeTabId: sourcePanel.tabIds.find((id) => id !== tabId) || null
        }
      : undefined;

  return {
    sourceActive,
    wasLastTab: sourcePanel?.tabIds.length === 1 && sourcePanel.tabIds[0] === tabId
  };
}

/**
 * The layout is the only thing a split can attach to, so a source it does not contain has to be
 * rejected BEFORE the new panel row is created.
 *
 * Unchecked, `insertSplit` finds no source node and returns the layout unchanged, leaving a real
 * panel row that no layout references. In `splitAndMoveTab` that compounds: the tab moves into the
 * invisible panel, the now-empty source is cleaned up, and the layout is left pointing at a panel
 * that has been deleted.
 */
async function assertPanelIsInLayout(
  repository: WorkspaceRepository,
  panelId: string
): Promise<void> {
  const mainWindow = await getMainWindow(repository);
  if (!mainWindow) throw new Error('Main window not found');
  if (!layoutContainsPanel(mainWindow.layout, panelId)) {
    throw new Error(`Panel ${panelId} is not in the layout`);
  }
}

/** Create the new panel and graft it into the layout beside `sourcePanelId`. */
async function splitLayout(
  repository: WorkspaceRepository,
  sourcePanelId: string,
  direction: 'horizontal' | 'vertical',
  newPanelId: string | undefined,
  placement: SplitPlacement
): Promise<string> {
  await assertPanelIsInLayout(repository, sourcePanelId);
  const mainWindow = await getMainWindow(repository);
  if (!mainWindow) throw new Error('Main window not found');
  const panelId = newPanelId || crypto.randomUUID();
  // The panel row and the layout that names it are one transaction.
  await repository.createPanelInLayout(
    panelId,
    insertSplit(mainWindow.layout, sourcePanelId, panelId, direction, placement)
  );
  return panelId;
}

export async function splitPanel(
  repository: WorkspaceRepository,
  sourcePanelId: string,
  direction: 'horizontal' | 'vertical',
  newPanelId?: string,
  placement: SplitPlacement = 'after'
): Promise<{ newPanelId: string }> {
  const created = await splitLayout(repository, sourcePanelId, direction, newPanelId, placement);
  broadcastEvent({ type: 'workspace:invalidate' });
  return { newPanelId: created };
}

export async function splitAndMoveTab(
  repository: WorkspaceRepository,
  sourcePanelId: string,
  direction: 'horizontal' | 'vertical',
  tabId: string,
  newPanelId?: string,
  placement: SplitPlacement = 'after'
): Promise<{ newPanelId: string }> {
  const created = await splitLayout(repository, sourcePanelId, direction, newPanelId, placement);

  // Inlined rather than calling `moveTabToPanel`, which would broadcast a second time.
  const tab = await repository.getTab(tabId);
  if (tab && tab.panelId !== created) {
    const srcPanelId = tab.panelId;
    const { sourceActive } = await planSourceHandover(repository, tabId, srcPanelId);

    await repository.applyTabMove({
      tabId,
      targetPanelId: created,
      sourcePanelId: sourceActive?.panelId,
      sourceActiveTabId: sourceActive?.activeTabId
    });

    if (srcPanelId) {
      const srcTabs = await repository.getPanelTabs(srcPanelId);
      if (srcTabs.length === 0) await cleanupEmptyPanel(repository, srcPanelId);
    }
  }

  broadcastEvent({ type: 'workspace:invalidate' });
  return { newPanelId: created };
}

/**
 * Remove a panel if it is empty and another panel is in the main layout. The rule is the same for
 * every panel id, so an old store's `default-panel` goes like a UUID panel. It counts the panels
 * the layout holds, not the panel rows: a row that no layout names does not keep an empty panel.
 * The layout then never names a panel that is gone, and it never loses its last panel.
 */
export async function cleanupEmptyPanel(
  repository: WorkspaceRepository,
  panelId: string
): Promise<void> {
  const panelTabs = await repository.getPanelTabs(panelId);
  if (panelTabs.length > 0) return;

  const workspace = await readWorkspace(repository);
  const mainWindow = workspace.windows.find((w): w is MainWindow => w.type === 'main');
  if (!mainWindow) return;
  const inLayout = Object.keys(workspace.panels).filter(
    (id) => id !== panelId && layoutContainsPanel(mainWindow.layout, id)
  );
  if (inLayout.length === 0) return;

  await repository.deletePanel(panelId, {
    layout: withoutPanel(mainWindow.layout, panelId),
    activeFallback: inLayout.find((id) => workspace.panels[id]!.tabIds.length > 0) ?? inLayout[0]!
  });
}

/** The main window's layout without the panel, or undefined when there is no main window. */
async function layoutWithout(
  repository: WorkspaceRepository,
  panelId: string
): Promise<LayoutNode | undefined> {
  const mainWindow = await getMainWindow(repository);
  return mainWindow ? withoutPanel(mainWindow.layout, panelId) : undefined;
}

/**
 * @returns whether a split node matching `panelIds` was found and resized. It is false when the
 * panels are not the children of one split, so the caller can report that nothing moved.
 */
export async function updateLayoutSizes(
  repository: WorkspaceRepository,
  panelIds: string[],
  sizes: number[]
): Promise<boolean> {
  const mainWindow = await getMainWindow(repository);
  if (!mainWindow) return false;

  const updatedLayout = JSON.parse(JSON.stringify(mainWindow.layout)) as LayoutNode;
  const applied = applySizes(updatedLayout, panelIds, sizes);
  if (applied) await repository.updateLayout(updatedLayout);
  return applied;
}
