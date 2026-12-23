import type { LayoutNode, MainWindow, SplitPlacement, WorkspaceShell } from '@shared/types';

/**
 * Optimistic patches against the olas `getShell` structure (`WorkspaceShell`: panels with ids,
 * order and `activeTabId`, window layouts, `activePanelId`, and the `tabMeta` map), which holds no
 * tab bodies. So rename patches `tabMeta[id].title`; close and move edit `panels[…].tabIds` (and
 * `tabMeta` on close); move and split find the source panel by scanning, since there is no
 * `panelId` back-reference. Body patches (favoriteId, target, read preference) use
 * `tabGetQuery.setData` at their call sites.
 */

/**
 * Remove a panel node from a layout tree, collapsing single-child splits.
 */
export function removePanelFromLayout(node: LayoutNode, panelId: string): LayoutNode {
  if (node.type === 'panel') return node;
  const filtered = node.children
    .filter((c) => !(c.type === 'panel' && c.panelId === panelId))
    .map((c) => removePanelFromLayout(c, panelId));
  if (filtered.length === 1) return filtered[0]!;
  const removedIdx = node.children.findIndex((c) => c.type === 'panel' && c.panelId === panelId);
  const remainIdx = node.sizes.map((_, i) => i).filter((i) => i !== removedIdx);
  const total = remainIdx.reduce((s, i) => s + node.sizes[i]!, 0);
  const newSizes = remainIdx.map(
    (i) => (node.sizes[i]! / total) * node.sizes.reduce((s, v) => s + v, 0)
  );
  return { ...node, children: filtered, sizes: newSizes };
}

/** Find the panel that currently holds a tab id (the shell has no `tab.panelId`). */
function findPanelIdForTab(shell: WorkspaceShell, tabId: string): string | undefined {
  for (const [pId, panel] of Object.entries(shell.panels)) {
    if (panel.tabIds.includes(tabId)) return pId;
  }
  return undefined;
}

/**
 * Optimistically close a tab. Handles empty-panel cleanup and layout restructuring.
 */
export function closeTabOptimistic(shell: WorkspaceShell, tabId: string): WorkspaceShell {
  const updatedPanels = { ...shell.panels };
  const updatedTabMeta = { ...shell.tabMeta };
  delete updatedTabMeta[tabId];
  let emptyPanelId: string | undefined;
  for (const [pId, panel] of Object.entries(updatedPanels)) {
    const idx = panel.tabIds.indexOf(tabId);
    if (idx !== -1) {
      const newTabIds = panel.tabIds.filter((tid) => tid !== tabId);
      const newActiveTabId =
        panel.activeTabId === tabId
          ? newTabIds[Math.min(idx, newTabIds.length - 1)]
          : panel.activeTabId;
      updatedPanels[pId] = { ...panel, tabIds: newTabIds, activeTabId: newActiveTabId };
      if (newTabIds.length === 0 && Object.keys(updatedPanels).length > 1) {
        emptyPanelId = pId;
      }
      break;
    }
  }
  let updatedWindows = shell.windows;
  let activePanelId = shell.activePanelId;
  if (emptyPanelId) {
    delete updatedPanels[emptyPanelId];
    if (activePanelId === emptyPanelId) {
      activePanelId =
        Object.keys(updatedPanels).find((id) => updatedPanels[id]!.tabIds.length > 0) ||
        Object.keys(updatedPanels)[0];
    }
    updatedWindows = shell.windows.map((w) =>
      w.type === 'main' ? { ...w, layout: removePanelFromLayout(w.layout, emptyPanelId!) } : w
    );
  }
  return {
    ...shell,
    windows: updatedWindows,
    panels: updatedPanels,
    tabMeta: updatedTabMeta,
    activePanelId
  };
}

export function activateTabOptimistic(shell: WorkspaceShell, tabId: string): WorkspaceShell {
  const updatedPanels = { ...shell.panels };
  for (const [pId, panel] of Object.entries(updatedPanels)) {
    if (panel.tabIds.includes(tabId)) {
      updatedPanels[pId] = { ...panel, activeTabId: tabId };
      return { ...shell, panels: updatedPanels, activePanelId: pId };
    }
  }
  return shell;
}

export function reorderTabsOptimistic(
  shell: WorkspaceShell,
  panelId: string,
  tabIds: string[]
): WorkspaceShell {
  if (!shell.panels[panelId]) return shell;
  return {
    ...shell,
    panels: {
      ...shell.panels,
      [panelId]: { ...shell.panels[panelId], tabIds }
    }
  };
}

/** The strip's title lives in `tabMeta`. */
export function renameTabOptimistic(
  shell: WorkspaceShell,
  tabId: string,
  title: string
): WorkspaceShell {
  const meta = shell.tabMeta[tabId];
  if (!meta) return shell;
  return {
    ...shell,
    tabMeta: { ...shell.tabMeta, [tabId]: { ...meta, title } }
  };
}

/**
 * Splice a tab into a strip at `index`, or append when there isn't one.
 *
 * The clamp mirrors `workspaceRepository.applyTabMove` on purpose: this runs optimistically and
 * the server's answer arrives afterwards, so the two have to agree on what an out-of-range index
 * means or the strip visibly jumps when the real workspace lands.
 */
function insertTabAt(tabIds: string[], tabId: string, index?: number): string[] {
  const without = tabIds.filter((id) => id !== tabId);
  if (index === undefined) return [...without, tabId];
  const next = [...without];
  next.splice(Math.max(0, Math.min(index, without.length)), 0, tabId);
  return next;
}

/**
 * Optimistically move a tab to a different panel. Handles empty-panel cleanup.
 * The source panel is derived by scanning `panels` (the shell has no `tab.panelId`).
 */
export function moveTabToPanelOptimistic(
  shell: WorkspaceShell,
  tabId: string,
  targetPanelId: string,
  /** Where in the target strip the tab lands. Omitted appends. Clamped, like the server's. */
  insertIndex?: number
): WorkspaceShell {
  const srcPanelId = findPanelIdForTab(shell, tabId);
  if (!srcPanelId || srcPanelId === targetPanelId) return shell;

  const sourcePanel = shell.panels[srcPanelId];
  const targetPanel = shell.panels[targetPanelId];
  if (!sourcePanel || !targetPanel) return shell;

  const newSrcTabIds = sourcePanel.tabIds.filter((id) => id !== tabId);
  const newSrcActiveTabId =
    sourcePanel.activeTabId === tabId ? newSrcTabIds[0] : sourcePanel.activeTabId;
  const wasLastTab = newSrcTabIds.length === 0;

  const updatedPanels: typeof shell.panels = {
    ...shell.panels,
    [srcPanelId]: { ...sourcePanel, tabIds: newSrcTabIds, activeTabId: newSrcActiveTabId },
    [targetPanelId]: {
      ...targetPanel,
      tabIds: insertTabAt(targetPanel.tabIds, tabId, insertIndex),
      activeTabId: tabId
    }
  };

  let updatedWindows = shell.windows;
  if (wasLastTab) {
    delete updatedPanels[srcPanelId];
    updatedWindows = shell.windows.map((w) =>
      w.type === 'main' ? { ...w, layout: removePanelFromLayout(w.layout, srcPanelId) } : w
    );
  }

  return {
    ...shell,
    windows: updatedWindows,
    panels: updatedPanels,
    activePanelId: targetPanelId
  };
}

export function splitAndMoveTabOptimistic(
  shell: WorkspaceShell,
  params: {
    srcPanelId: string;
    tabId: string;
    direction: 'horizontal' | 'vertical';
    newPanelId: string;
    /** Which half the new panel takes. Must match what the server is being told. */
    placement?: SplitPlacement;
  }
): WorkspaceShell {
  const { srcPanelId, tabId, direction, newPanelId, placement = 'after' } = params;
  const sourcePanel = shell.panels[srcPanelId];
  if (!sourcePanel) return shell;

  const newTabIds = sourcePanel.tabIds.filter((id) => id !== tabId);
  const newActiveTabId = sourcePanel.activeTabId === tabId ? newTabIds[0] : sourcePanel.activeTabId;

  const updatedPanels = {
    ...shell.panels,
    [srcPanelId]: { ...sourcePanel, tabIds: newTabIds, activeTabId: newActiveTabId },
    [newPanelId]: { id: newPanelId, tabIds: [tabId], activeTabId: tabId }
  };

  const insertSplit = (node: LayoutNode): LayoutNode => {
    if (node.type === 'panel') {
      if (node.panelId === srcPanelId) {
        if (newTabIds.length === 0) {
          return { type: 'panel', panelId: newPanelId };
        }
        const newNode: LayoutNode = { type: 'panel', panelId: newPanelId };
        return {
          type: 'split',
          direction,
          children: placement === 'before' ? [newNode, node] : [node, newNode],
          sizes: [50, 50]
        };
      }
      return node;
    }
    return { ...node, children: node.children.map(insertSplit) };
  };

  const mainWindow = shell.windows.find((w) => w.type === 'main') as MainWindow | undefined;
  const updatedWindows = mainWindow
    ? shell.windows.map((w) => (w.type === 'main' ? { ...w, layout: insertSplit(w.layout) } : w))
    : shell.windows;

  const finalPanels = { ...updatedPanels };
  if (newTabIds.length === 0) {
    delete finalPanels[srcPanelId];
  }

  return {
    ...shell,
    windows: updatedWindows,
    panels: finalPanels,
    activePanelId: newPanelId
  };
}
