import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import type { MenuSection } from '@renderer/components/menu';
import { useOptionalToast } from '@renderer/components/toast';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { trpcClient } from '@renderer/platform/client';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import {
  type ActionHandlers,
  type ActionMenuRow,
  type ActionMenuSection,
  createActionMenu
} from '@renderer/workspace/providers/actionMenu';
import { queryTabRevealTarget } from '@renderer/workspace/queryCollectionTarget';
import { redisRevealTarget } from '@renderer/workspace/tabStrip/redisRevealTarget';
import { sqlRevealTarget } from '@renderer/workspace/tabStrip/sqlRevealTarget';
import {
  TAB_ACTION_REGISTRY,
  type TabMenuTarget
} from '@renderer/workspace/tabStrip/tabStrip.actions';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import type { LayoutNode, TabStripItem } from '@shared/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { useTabActions } from './useTabActions';

function getPanelLayoutOrder(layout: LayoutNode): string[] {
  if (layout.type === 'panel') return [layout.panelId];
  return layout.children.flatMap((child) => getPanelLayoutOrder(child));
}

interface UseTabContextMenuProps {
  panelId: string;
  /** Identity-only strip entries; bodies are fetched on demand. */
  tabs: TabStripItem[];
  actions: ReturnType<typeof useTabActions>;
  onRenamePanel?: () => void;
}

/** What the handlers of the tab strip's actions call: the hook's own functions and reads. */
export interface TabActionEnv {
  actions: ReturnType<typeof useTabActions>;
  /** The panel's tabs, read at the click. */
  tabs: () => readonly TabStripItem[];
  /** Every AI tab of the main window, read at the click. */
  aiTabIds: () => readonly string[];
  closeMenu: () => void;
  onRenamePanel?: () => void;
  /** Reveal the query tab's collection or database in the sidebar. */
  reveal: (tabId: string) => void;
}

/**
 * The handler of each tab-strip action ID. A parity case holds that
 * every registered ID has one.
 */
export function tabActionHandlers(env: TabActionEnv): ActionHandlers<TabMenuTarget> {
  const { actions } = env;
  return {
    'query.execute': (t) => actions.handleExecuteQuery(t.tabId),
    'query.stop': (t) => actions.handleStopQuery(t.tabId),
    'query.explain': (t) => actions.handleExplainQuery(t.tabId),
    'query.runScript': (t) => actions.handleRunScript(t.tabId),
    'tab.clone': (t) => actions.handleCloneTab(t.tabId, env.closeMenu),
    'tab.revealInSidebar': (t) => {
      env.closeMenu();
      env.reveal(t.tabId);
    },
    'tab.rename': (t) => {
      const title = env.tabs().find((tab) => tab.id === t.tabId)?.title ?? '';
      actions.handleStartRename(t.tabId, title);
      env.closeMenu();
    },
    'panel.splitRight': (t) => actions.splitAndMoveTab(t.tabId, 'horizontal'),
    'panel.splitDown': (t) => actions.splitAndMoveTab(t.tabId, 'vertical'),
    'tab.moveToPanel': (t, panelId) => actions.handleMoveToPanel(t.tabId, String(panelId)),
    'panel.rename': () => {
      env.onRenamePanel?.();
      env.closeMenu();
    },
    'tab.detach': (t) => actions.detachTab(t.tabId),
    'tab.close': (t) => actions.closeTab(t.tabId),
    // The batch write, not N optimistic ones: see `closeManyTabs`.
    'tab.closeOthers': (t) =>
      actions.closeManyTabs(
        env
          .tabs()
          .filter((tab) => tab.id !== t.tabId)
          .map((tab) => tab.id)
      ),
    'tab.closeAiTabs': () => actions.closeManyTabs([...env.aiTabIds()])
  };
}

export const useTabContextMenu = ({
  panelId,
  tabs,
  actions,
  onRenamePanel
}: UseTabContextMenuProps) => {
  const [contextMenuAnchor, setContextMenuAnchor] = useState<HTMLElement | null>(null);
  const [contextMenuTabId, setContextMenuTabId] = useState<string | null>(null);

  const events = useAppEvents();
  // `allPanels` / `panelLayoutOrder` read the owned structure signal.
  const shell = useValue(useRoot<AppApi>().shell);

  // `profilesQuery`, read off the root that owns the subscription — this is a React hook, so
  // there is no standalone subscribe API. It feeds `getConnection` only, which `TabPanel` calls
  // for a tab's connection colour.
  const root = useRoot<AppApi>();
  const connections = useValue(root.connections);
  // Every engine's summaries: a PostgreSQL draft's color is its profile's.
  const summaries = useValue(root.profileSummaries);

  const handleContextMenu = useCallback((e: React.MouseEvent, tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenuAnchor(e.currentTarget as HTMLElement);
    setContextMenuTabId(tabId);
  }, []);

  const handleContextMenuClose = useCallback(() => {
    setContextMenuAnchor(null);
    setContextMenuTabId(null);
  }, []);

  const getConnection = useCallback(
    (connectionId: string) => {
      const mongo = connections?.find((conn) => conn.id === connectionId);
      if (mongo) return mongo;
      const summary = summaries?.find((row) => row.id === connectionId);
      return summary
        ? { id: summary.id, name: summary.name, color: summary.color ?? undefined }
        : undefined;
    },
    [connections, summaries]
  );

  const allPanels = useMemo(() => {
    if (!shell) return [];
    return Object.values(shell.panels).filter((p) => p.id !== panelId);
  }, [shell, panelId]);

  const panelLayoutOrder = useMemo(() => {
    if (!shell) return [];
    const mainWindow = shell.windows.find((w) => w.type === 'main');
    if (mainWindow?.type !== 'main') return [];
    return getPanelLayoutOrder(mainWindow.layout);
  }, [shell]);

  /**
   * Every tab an MCP client opened, across the whole main window, not this panel: the item means
   * "clean up after the AI", and a panel-scoped sweep would miss AI tabs in panels out of view, so
   * the label carries the count. `shell.tabMeta` is the right set: it is built from panel rows
   * (`sidecar/workspace/workspaceAssembly.ts`), and detaching nulls a tab's `panelId`, so a detached
   * tab is not in it.
   */
  const aiTabIds = useMemo(() => {
    if (!shell) return [];
    return Object.entries(shell.tabMeta)
      .filter(([, meta]) => meta.origin === 'mcp')
      .map(([id]) => id);
  }, [shell]);

  /** The latest reads, for a dispatch that checks the tab at the click. */
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const aiTabIdsRef = useRef(aiTabIds);
  aiTabIdsRef.current = aiTabIds;

  // A menu whose tab left the panel closes: another window closed it, or a move took it.
  useEffect(() => {
    if (contextMenuTabId && !tabs.some((t) => t.id === contextMenuTabId)) {
      handleContextMenuClose();
    }
  }, [tabs, contextMenuTabId, handleContextMenuClose]);

  const reveal = useCallback(
    (tabId: string) => {
      /*
       * The target (collection or database) depends on the tab BODY, which the strip does not
       * carry, so the click fetches the body and then emits. `queryTabRevealTarget`, not
       * `queryTabCollectionTarget`: the CODE leads here, so an edited collection that has not
       * been run yet is still the one the user means.
       */
      void (async () => {
        // The body through its one definition, which the tab's own member keeps warm.
        const body = await bindFor(trpcClient, tabGetQuery).prefetch(tabId);
        // A SQL draft: its table, else its database.
        if (body?.type === 'provider-query') {
          const target = sqlRevealTarget(body);
          if (target) events.revealSqlObject.emit(target);
          return;
        }
        // A Redis tab: its database row.
        if (body?.type === 'redis') {
          const target = redisRevealTarget(body as RedisTab);
          if (target) events.revealSqlObject.emit(target);
          return;
        }
        if (body?.type !== 'query') return;
        const target = queryTabRevealTarget(body);
        if (target) {
          events.navigateToCollection.emit(target);
        } else {
          events.navigateToDatabase.emit({ connectionId: body.connectionId, dbName: body.dbName });
        }
      })();
    },
    [events]
  );

  // Says why a row's click ran nothing, such as a tab an assistant closed.
  const toast = useOptionalToast();
  const menu = useMemo(
    () =>
      createActionMenu({
        registry: TAB_ACTION_REGISTRY,
        handlers: tabActionHandlers({
          actions,
          tabs: () => tabsRef.current,
          aiTabIds: () => aiTabIdsRef.current,
          closeMenu: handleContextMenuClose,
          ...(onRenamePanel ? { onRenamePanel } : {}),
          reveal
        }),
        kindOf: (target) => target.type,
        isLive: (target) => tabsRef.current.some((t) => t.id === target.tabId),
        ...(toast ? { toast } : {})
      }),
    [actions, handleContextMenuClose, onRenamePanel, reveal, toast]
  );

  const contextMenuSections: MenuSection[] = useMemo(() => {
    if (!contextMenuTabId) return [];

    const tab = tabs.find((t) => t.id === contextMenuTabId);
    if (!tab) return [];

    const target: TabMenuTarget = { tabId: tab.id, type: tab.type, panelTabCount: tabs.length };
    const row = (id: string, rowId: string, options: { label?: string; arg?: unknown } = {}) =>
      menu.row(id, target, { rowId, icon: true, ...options });
    const sections: ActionMenuSection[] = [];

    if (tab.type === 'query') {
      const isExecuting = actions.isTabExecuting(tab.id);
      sections.push({
        id: 'query-actions',
        items: [
          row(isExecuting ? 'query.stop' : 'query.execute', 'execute'),
          row('tab.clone', 'clone'),
          row('tab.revealInSidebar', 'reveal')
        ]
      });
    } else if (tab.type === 'provider-query') {
      // A PostgreSQL draft: Run or Stop, Explain, and Clone.
      const isExecuting = actions.isTabExecuting(tab.id);
      sections.push({
        id: 'provider-query-actions',
        items: [
          row(isExecuting ? 'query.stop' : 'query.execute', 'execute'),
          // No Explain and no Run script while a run is on.
          ...(isExecuting
            ? []
            : [row('query.explain', 'explain'), row('query.runScript', 'runScript')]),
          row('tab.clone', 'clone'),
          row('tab.revealInSidebar', 'reveal')
        ]
      });
    } else if (tab.type === 'markdown') {
      sections.push({ id: 'markdown-actions', items: [row('tab.clone', 'clone')] });
    } else if (tab.type === 'redis') {
      sections.push({ id: 'redis-actions', items: [row('tab.revealInSidebar', 'reveal')] });
    }

    sections.push({ id: 'tab-management', items: [row('tab.rename', 'rename')] });

    // A panel with one tab shows the splits disabled with the reason.
    const panelActions: ActionMenuRow[] = [
      row('panel.splitRight', 'split-right'),
      row('panel.splitDown', 'split-down')
    ];
    for (const panel of allPanels) {
      const position = panelLayoutOrder.indexOf(panel.id) + 1;
      const displayName = panel.name || `Panel ${position || '?'}`;
      panelActions.push(
        row('tab.moveToPanel', `move-to-panel-${panel.id}`, {
          label: `Move to ${displayName}`,
          arg: panel.id
        })
      );
    }
    panelActions.push(row('panel.rename', 'rename-panel'));
    panelActions.push(row('tab.detach', 'detach'));
    sections.push({ id: 'panel-operations', items: panelActions });

    const closeActions: ActionMenuRow[] = [
      row('tab.close', 'close'),
      row('tab.closeOthers', 'close-others')
    ];
    /*
     * Offered only when it would do something "Close Tab" above it does not: an AI tab that is
     * not this one. It also keeps the row away from a workspace nobody has pointed an MCP client
     * at. The count is in the label, because the row closes AI tabs in every panel.
     */
    if (aiTabIds.some((id) => id !== tab.id)) {
      closeActions.push(
        row('tab.closeAiTabs', 'close-ai', {
          label: `Close ${aiTabIds.length} AI ${aiTabIds.length === 1 ? 'Tab' : 'Tabs'}`
        })
      );
    }
    sections.push({ id: 'close-actions', items: closeActions });

    return toMenuSections(sections);
  }, [contextMenuTabId, tabs, actions, aiTabIds, allPanels, panelLayoutOrder, menu]);

  return {
    contextMenuAnchor,
    handleContextMenu,
    handleContextMenuClose,
    contextMenuSections,
    getConnection // Exporting this as TabPanel needs it for colors
  };
};
