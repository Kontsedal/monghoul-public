import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { runEscapeClaims } from '@renderer/keybindings/escapeClaims';
import { isRunEvent } from '@renderer/keybindings/runEvent';
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { type LogCommandId, openLogsCommand } from '@renderer/platform/logCommands';
import type { LogsPresetFilter } from '@renderer/workspace/modals/modalProps';
import type { LayoutNode, TabType, WorkspaceShell } from '@shared/types';

export interface UseGlobalCommandsOptions {
  /**
   * The owned workspace STRUCTURE. Commands read panels/activePanelId/tabMeta off it; the one body
   * dependency — `query.execute`'s connection/db target check — lives in `onExecuteQuery`, which
   * fetches the body via `tabGetQuery`.
   */
  shell: WorkspaceShell | null;
  /**
   * The four tab-lifecycle writes as plain callbacks, not mutation objects: nothing here reads a
   * mutation's `isPending` or `data`.
   */
  onCloseTab: (tabId: string) => void;
  onCloneTab: (tabId: string) => void;
  onRestoreTab: (panelId?: string) => void;
  /** The window's Run action: the code flush, the write confirm and the no-target guard. */
  onExecuteQuery: (tabId: string) => void;
  /** The window's Stop of the tab's run. Optional, as the two below. */
  onStopQuery?: (tabId: string) => void;
  /** Explain of a PostgreSQL draft: a run of `EXPLAIN` of its statement. */
  onExplainQuery?: (tabId: string) => void;
  /** Run script of a SQL draft. */
  onRunScript?: (tabId: string) => void;
  onActivateTab: (tabId: string) => void;
  closeAllModals: () => void;
  openAddConnectionModal: () => void;
  /**
   * `query.refreshCollection` (Cmd/Ctrl+Shift+R). Registered here — in the always-mounted App
   * bridge's command set — rather than in the sidebar bridge, which unmounts when the sidebar is
   * hidden, so the hotkey works while hidden. Optional: absent in the minimal-opts tests, where it
   * registers a no-op.
   */
  onRefreshCollection?: (options?: { tabOnly?: boolean }) => void;
  /** `databaseMap.open`: the map of the active tab's database. Optional, like the one above. */
  onOpenDatabaseMap?: () => void;
  /**
   * The four log commands: the Operation Logs window with a closed filter.
   * Optional: without it each log command declines (its handler answers false), so the key goes on.
   */
  onOpenLogs?: (initialFilter: LogsPresetFilter) => void;
}

/** Collect panel IDs from the layout tree in visual order (left-to-right DFS). */
function collectPanelIds(node: LayoutNode): string[] {
  if (node.type === 'panel') return [node.panelId];
  return node.children.flatMap(collectPanelIds);
}

/** Switch to an adjacent panel in the given direction. */
function switchPanel(
  shell: WorkspaceShell,
  direction: 1 | -1,
  onActivateTab: (tabId: string) => void
): void {
  const mainWindow = shell.windows.find((w) => w.type === 'main');
  if (mainWindow?.type !== 'main') return;

  const panelIds = collectPanelIds(mainWindow.layout);
  if (panelIds.length <= 1) return;

  const currentIdx = shell.activePanelId ? panelIds.indexOf(shell.activePanelId) : -1;
  const nextIdx = (currentIdx + direction + panelIds.length) % panelIds.length;
  const nextPanel = shell.panels[panelIds[nextIdx]!];
  if (!nextPanel) return;

  const tabToActivate = nextPanel.activeTabId ?? nextPanel.tabIds[0];
  if (tabToActivate) onActivateTab(tabToActivate);
}

/**
 * Registers every global keyboard command with the central dispatcher. Matching, context gating
 * and customization live in the keybinding system; this hook only supplies the action handlers.
 */
export function useGlobalCommands(opts: UseGlobalCommandsOptions): void {
  const events = useAppEvents();
  const {
    shell,
    onCloseTab,
    onCloneTab,
    onRestoreTab,
    onExecuteQuery,
    onStopQuery = () => {},
    onExplainQuery = () => {},
    onRunScript = () => {},
    onActivateTab,
    closeAllModals,
    openAddConnectionModal,
    onRefreshCollection,
    onOpenDatabaseMap,
    onOpenLogs
  } = opts;

  const getActivePanel = () => {
    if (!shell?.activePanelId) return undefined;
    return shell.panels[shell.activePanelId];
  };

  // Use `panel.tabIds` order (which stays correct after a DnD reorder) rather than `tab.order`,
  // which can be stale until the server round-trip completes. Identity only: consumers read `.id`,
  // and `tabMeta` presence is the "loaded" gate.
  const getTabsInActivePanel = (): Array<{ id: string }> => {
    const panel = getActivePanel();
    if (!shell || !panel) return [];
    return panel.tabIds.filter((id) => shell.tabMeta[id]).map((id) => ({ id }));
  };

  /**
   * The active tab's id, but only if its type is one of `types` — otherwise `null`.
   *
   * The tab-type-scoped commands below decline the chord (`return false`) on a `null`,
   * rather than consuming the key and doing nothing: a command is registered once for the
   * whole app, and the dispatcher `preventDefault`s in the capture phase, so a silent
   * no-op handler swallows the key everywhere it does not apply. See `CommandHandler`.
   */
  const activeTabIdOfType = (...types: TabType[]): string | null => {
    const activeTabId = getActivePanel()?.activeTabId;
    if (!shell || !activeTabId) return null;
    const type = shell.tabMeta[activeTabId]?.type;
    return type && types.includes(type) ? activeTabId : null;
  };

  /*
   * Escape. The innermost open surface gets it first (`keybindings/escapeClaims.ts`); a claim that
   * takes it stops the event here. With no claim, the command closes an open modal and lets the key
   * reach local handlers, which is why it keeps propagation (`commands.ts`); since every `Modal`
   * claims Escape, this closes only shell-less entries such as the crash fallback. A claim
   * answering `'target'` gives the key to its element (an open Monaco widget): the command declines
   * and the event goes on untouched.
   */
  useCommand('app.closeDialog', (e) => {
    const answer = runEscapeClaims(e);
    if (answer === 'target') return false;
    if (answer) {
      e.stopPropagation();
      return true;
    }
    closeAllModals();
    return true;
  });

  useCommand('connection.new', () => openAddConnectionModal());

  // The log commands. A scoped one acts on the active tab's connection and declines with
  // none, so the key goes on. Each opens the window and nothing else.
  const activeConnectionId = (): string | null => {
    const tabId = getActivePanel()?.activeTabId;
    return (tabId ? shell?.tabMeta[tabId]?.connectionId : undefined) ?? null;
  };
  const openLogs = (id: LogCommandId) =>
    onOpenLogs ? openLogsCommand(onOpenLogs, id, activeConnectionId()) : false;
  useCommand('logs.open', () => openLogs('logs.open'));
  useCommand('logs.forConnection', () => openLogs('logs.forConnection'));
  useCommand('logs.attemptsForConnection', () => openLogs('logs.attemptsForConnection'));
  useCommand('logs.failedAttempts', () => openLogs('logs.failedAttempts'));

  // With no tab, a key press is still taken, so Mod+W never reaches the WebView; a run from the
  // palette declines (`runEvent.ts`).
  useCommand('tab.close', (e) => {
    const panel = getActivePanel();
    if (!panel) return !isRunEvent(e);
    // Spamming close can leave activeTabId on an already-removed tab; fall back
    // to the panel's first remaining tab so mass-close keeps working.
    const target =
      panel.activeTabId && panel.tabIds.includes(panel.activeTabId)
        ? panel.activeTabId
        : panel.tabIds[0];
    if (!target) return !isRunEvent(e);
    onCloseTab(target);
    return true;
  });

  useCommand('tab.restore', () => onRestoreTab(shell?.activePanelId));

  // The same types the context menu offers Clone on (`useTabContextMenu.tsx`), a PostgreSQL
  // draft too. A cluster monitor or user-management clone is a second view of
  // one connection with no state of its own to duplicate, so the chord is declined there.
  useCommand('tab.clone', () => {
    const tabId = activeTabIdOfType('query', 'markdown', 'provider-query');
    if (!tabId) return false;
    onCloneTab(tabId);
    return true;
  });

  useCommand('tab.goToNumber', (e) => {
    const match = e.code.match(/^Digit([1-9])$/);
    if (!match?.[1]) return;
    const idx = Number.parseInt(match[1], 10) - 1;
    const tab = getTabsInActivePanel()[idx];
    if (tab) onActivateTab(tab.id);
  });

  useCommand('tab.next', () => {
    const tabs = getTabsInActivePanel();
    if (!tabs.length) return;
    const panel = getActivePanel();
    if (!panel?.activeTabId) {
      onActivateTab(tabs[0]!.id);
      return;
    }
    const cur = tabs.findIndex((t) => t.id === panel.activeTabId);
    const next = cur === -1 ? 0 : (cur + 1) % tabs.length;
    onActivateTab(tabs[next]!.id);
  });

  useCommand('tab.previous', () => {
    const tabs = getTabsInActivePanel();
    if (!tabs.length) return;
    const panel = getActivePanel();
    if (!panel?.activeTabId) {
      onActivateTab(tabs[tabs.length - 1]!.id);
      return;
    }
    const cur = tabs.findIndex((t) => t.id === panel.activeTabId);
    const prev = cur === -1 ? tabs.length - 1 : (cur - 1 + tabs.length) % tabs.length;
    onActivateTab(tabs[prev]!.id);
  });

  useCommand('panel.next', () => {
    if (shell) switchPanel(shell, 1, onActivateTab);
  });

  useCommand('panel.previous', () => {
    if (shell) switchPanel(shell, -1, onActivateTab);
  });

  // On a tab of another type a run declines, so the palette reports that nothing ran, and a key
  // press is taken, so Mod+R does not reload the window. The
  // connection/db no-target guard lives in `onExecuteQuery`, which fetches the body.
  useCommand('query.execute', (e) => {
    const tabId = activeTabIdOfType('query', 'provider-query');
    if (!tabId) return !isRunEvent(e);
    onExecuteQuery(tabId);
    return true;
  });

  // Stop and Explain of the active query tab or PostgreSQL draft. A
  // draft's Explain is a run of the window's Run action; a MongoDB tab's is its toolbar's.
  useCommand('query.stop', () => {
    const tabId = activeTabIdOfType('query', 'provider-query');
    if (!tabId) return false;
    onStopQuery(tabId);
    return true;
  });

  useCommand('query.explain', (e) => {
    const tabId = activeTabIdOfType('query', 'provider-query');
    if (!tabId) return false;
    if (e.repeat) return true;
    if (shell?.tabMeta[tabId]?.type === 'provider-query') onExplainQuery(tabId);
    else events.explainHotkey.emit({ tabId });
    return true;
  });

  // Run script of the active SQL draft.
  useCommand('query.runScript', (e) => {
    const tabId = activeTabIdOfType('provider-query');
    if (!tabId) return false;
    if (!e.repeat) onRunScript(tabId);
    return true;
  });

  // Review pending changes of the active SQL draft or MongoDB result.
  useCommand('query.reviewChanges', (e) => {
    const tabId = activeTabIdOfType('query', 'provider-query');
    if (!tabId) return false;
    if (!e.repeat) events.reviewChangesHotkey.emit({ tabId });
    return true;
  });

  // The export menu of the active tab's result, in both engines.
  useCommand('result.export', (e) => {
    const tabId = activeTabIdOfType('query', 'provider-query');
    if (!tabId) return false;
    if (!e.repeat) events.exportResultHotkey.emit({ tabId });
    return true;
  });

  // Formatting is an editor action: a query tab's and a SQL draft's. Cmd+S is
  // DECLINED on every other tab type.
  // The theme editor's own save listener (`themeEditorPanel.bridge.ts`) is a bubble-phase
  // `window` listener, so it runs only when no command took the key. The command's
  // `notWhen: ['themeEditor']` (`commands.ts`) is what keeps Cmd+S away from a query tab
  // while the focus is in the theme editor, or nowhere with the theme editor open.
  useCommand('editor.format', (e) => {
    const tabId = activeTabIdOfType('query', 'provider-query');
    if (!tabId) return false;
    // A held key still counts as HANDLED — declining a repeat would hand every frame
    // after the first back to the platform, which is the swallow bug in reverse.
    if (!e.repeat) events.editorFormatCode.emit({ tabId });
    return true;
  });

  // Markdown tabs ship the same favorite/update buttons a query tab does
  // (`useMarkdownViewerController.ts`), so the hotkey covers both types.
  useCommand('favorite.save', (e) => {
    // A SQL draft's toolbar listens on the same event.
    const tabId = activeTabIdOfType('query', 'markdown', 'provider-query');
    if (!tabId) return false;
    if (!e.repeat) events.saveFavoriteHotkey.emit({ tabId });
    return true;
  });

  // Toggle visibility through the typed bus — the root controller owns sidebar visibility, so the
  // hotkey and the MCP server drive it through the same `sidebarToggle` emitter.
  useCommand('sidebar.toggle', () => events.sidebarToggle.emit());

  // Refresh the focused / active-tab collection. Owned by the persistent sidebar controller
  // (suspended when hidden, but its listener survives), dispatched here so the hotkey fires while
  // the sidebar is hidden. The handler is built by the App bridge (it needs the root + `tab.get`);
  // a no-op if none is supplied.
  // A run from the palette refreshes the current tab's collection, which its row names; the
  // chord keeps the sidebar's focused row first.
  useCommand('query.refreshCollection', (e) => {
    if (isRunEvent(e)) onRefreshCollection?.({ tabOnly: true });
    else onRefreshCollection?.();
  });
  useCommand('databaseMap.open', () => onOpenDatabaseMap?.());
}
