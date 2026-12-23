/**
 * The tab a window's commands act on: a detached window's own tab, or
 * the main window's active tab in its active panel. The palette names it on a command's row, and
 * the result viewer of that tab is the one that takes the `result.*` commands.
 */
import type { WorkspaceShell } from '@shared/types';

export function currentTabId(
  shell: WorkspaceShell | undefined,
  detachedTabId: string | null
): string | null {
  if (detachedTabId !== null) return detachedTabId;
  const panelId = shell?.activePanelId;
  return (panelId && shell.panels[panelId]?.activeTabId) || null;
}
