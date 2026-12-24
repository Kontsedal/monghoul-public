/**
 * The six `workspace:*` events: each patches the cached shell and tab records directly.
 *
 * @returns whether the event was one of them.
 */

import { bindFor } from '@renderer/data/queries/rootQueries';
import { closedTabsQuery, tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import type { TrpcClient } from '@renderer/platform/deps';
import type { EditorBufferService } from '@renderer/platform/services/platform';
import { markTabAsFreshlyCreated, unmarkFreshTab } from '@renderer/utils/freshTabs';
import type { Tab } from '@shared/types';

export function applyWorkspaceEvent(
  type: string,
  payload: unknown,
  editorBuffer: EditorBufferService,
  trpc: TrpcClient,
  /** The main window marks a tab fresh that another window's palette opened. */
  isMainWindow = true
): boolean {
  switch (type) {
    case 'workspace:tab-added': {
      const { tab, panelId, insertAfterTabId, source, autorun, background } = payload as {
        tab: Tab;
        panelId: string;
        insertAfterTabId?: string;
        source?: 'user' | 'mcp';
        autorun?: true;
        /** The tab joined its panel and nothing was focused. */
        background?: true;
      };
      // A non-user tab never auto-runs on open.
      if (source && source !== 'user') {
        unmarkFreshTab(tab.id);
      } else if (autorun === true && isMainWindow && !('origin' in tab && tab.origin === 'mcp')) {
        // Marked before the shell write, so the view finds it on mount; covers a detached window's
        // palette.
        markTabAsFreshlyCreated(tab.id);
      }
      // Seed the body before the structure write, or the tab collection would fetch it.
      // `replace`, not `write`: the whole record supersedes an outstanding `tab.get`.
      bindFor(trpc, tabGetQuery).replace(tab.id, tab);
      // The structure.
      const shell = bindFor(trpc, getShellQuery).peek();
      if (!shell?.panels[panelId]) {
        bindFor(trpc, getShellQuery).invalidateAll();
      } else {
        writeShell(bindFor(trpc, getShellQuery), (s) => {
          const panel = s.panels[panelId];
          if (!panel) return s;
          // A clone goes right after its source, else at the end.
          let newTabIds: string[];
          if (insertAfterTabId) {
            const idx = panel.tabIds.indexOf(insertAfterTabId);
            if (idx === -1) {
              newTabIds = [...panel.tabIds, tab.id];
            } else {
              newTabIds = [
                ...panel.tabIds.slice(0, idx + 1),
                tab.id,
                ...panel.tabIds.slice(idx + 1)
              ];
            }
          } else {
            newTabIds = [...panel.tabIds, tab.id];
          }
          return {
            ...s,
            tabMeta: {
              ...s.tabMeta,
              [tab.id]: {
                type: tab.type,
                title: tab.title,
                connectionId: 'connectionId' in tab ? tab.connectionId : undefined,
                // Write-once, so the AI badge shows in the first frame.
                origin: 'origin' in tab ? tab.origin : undefined
              }
            },
            panels: {
              ...s.panels,
              [panelId]: {
                ...panel,
                tabIds: newTabIds,
                activeTabId: background ? panel.activeTabId : tab.id
              }
            },
            activePanelId: background ? s.activePanelId : panelId
          };
        });
      }
      return true;
    }

    case 'workspace:tab-removed': {
      const detail = payload as {
        tabId: string;
        panelId: string;
        newActiveTabId?: string;
        newActivePanelId?: string;
      };
      // Structure → `getShellQuery` (drop from the panel + tabMeta).
      const shell = bindFor(trpc, getShellQuery).peek();
      if (!shell) {
        bindFor(trpc, getShellQuery).invalidateAll();
      } else {
        writeShell(bindFor(trpc, getShellQuery), (s) => {
          const updatedTabMeta = { ...s.tabMeta };
          delete updatedTabMeta[detail.tabId];
          const panel = s.panels[detail.panelId];
          const updatedPanels = panel
            ? {
                ...s.panels,
                [detail.panelId]: {
                  ...panel,
                  tabIds: panel.tabIds.filter((id) => id !== detail.tabId),
                  activeTabId: detail.newActiveTabId ?? panel.activeTabId
                }
              }
            : s.panels;
          return {
            ...s,
            tabMeta: updatedTabMeta,
            panels: updatedPanels,
            activePanelId: detail.newActivePanelId ?? s.activePanelId
          };
        });
      }
      // Through the deps seam, so tests need no DOM.
      editorBuffer.clear(detail.tabId);
      // Closes from other origins must reach the palette's recents.
      bindFor(trpc, closedTabsQuery).invalidateAll();
      return true;
    }

    case 'workspace:tab-activated': {
      const { tabId, panelId } = payload as { tabId: string; panelId: string };
      // Activation refreshes the structure's `activeTabId`.
      const shell = bindFor(trpc, getShellQuery).peek();
      if (!shell?.panels[panelId]) {
        bindFor(trpc, getShellQuery).invalidateAll();
        return true;
      }
      writeShell(bindFor(trpc, getShellQuery), (s) => {
        const panel = s.panels[panelId];
        if (!panel) return s;
        return {
          ...s,
          panels: { ...s.panels, [panelId]: { ...panel, activeTabId: tabId } },
          activePanelId: panelId
        };
      });
      return true;
    }

    case 'workspace:tab-updated': {
      const { tabId, changes } = payload as {
        tabId: string;
        changes: Record<string, unknown>;
      };
      // Title and connection live in `tabMeta`.
      const shell = bindFor(trpc, getShellQuery).peek();
      if (shell?.tabMeta[tabId]) {
        const hasTitle = 'title' in changes;
        const hasConn = 'connectionId' in changes;
        if (hasTitle || hasConn) {
          writeShell(bindFor(trpc, getShellQuery), (s) => {
            const meta = s.tabMeta[tabId];
            if (!meta) return s;
            return {
              ...s,
              tabMeta: {
                ...s.tabMeta,
                [tabId]: {
                  ...meta,
                  ...(hasTitle ? { title: changes['title'] as string } : {}),
                  ...(hasConn
                    ? { connectionId: changes['connectionId'] as string | undefined }
                    : {})
                }
              }
            };
          });
        }
      }
      // Merge only into an entry with data: an empty key would bind "Tab not found".
      if (bindFor(trpc, tabGetQuery).peek(tabId) !== undefined) {
        bindFor(trpc, tabGetQuery).write(tabId, (prev) =>
          prev ? ({ ...prev, ...changes } as Tab) : prev
        );
      }
      return true;
    }

    case 'workspace:tabs-reordered': {
      const { panelId, tabIds } = payload as { panelId: string; tabIds: string[] };
      // Structure → `getShellQuery`.
      const shell = bindFor(trpc, getShellQuery).peek();
      if (!shell?.panels[panelId]) {
        bindFor(trpc, getShellQuery).invalidateAll();
        return true;
      }
      writeShell(bindFor(trpc, getShellQuery), (s) => {
        const panel = s.panels[panelId];
        if (!panel) return s;
        return { ...s, panels: { ...s.panels, [panelId]: { ...panel, tabIds } } };
      });
      return true;
    }

    // Layout changes: invalidate the always-subscribed shell.
    case 'workspace:invalidate': {
      // `removeTab`'s panel-emptying branch sends the closed id here.
      const { closedTabId, reattachedTabId } =
        (payload as { closedTabId?: string; reattachedTabId?: string } | undefined) ?? {};
      if (closedTabId) editorBuffer.clear(closedTabId);
      // A reattached tab was saved in its window: reread it.
      if (reattachedTabId) void bindFor(trpc, tabGetQuery).invalidate(reattachedTabId);
      bindFor(trpc, getShellQuery).invalidateAll();
      // A restore emits only this event, so the palette's recents refresh here.
      bindFor(trpc, closedTabsQuery).invalidateAll();
      return true;
    }
  }
  return false;
}
