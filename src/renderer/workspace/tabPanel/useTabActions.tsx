import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import {
  activateTabOptimistically,
  addMarkdownTab as addMarkdownTabWrite,
  moveTabToPanel,
  reorderTabs,
  splitAndMoveTab as splitAndMoveTabWrite,
  updateTabTitle
} from '@renderer/data/writes/tabs';
import { trpcClient } from '@renderer/platform/client';
import { useCallback, useMemo, useState } from 'react';

export const useTabActions = (panelId: string) => {
  const app = useRoot<AppApi>();
  const runs = app.runs();
  /** Each tab's live run, from the window's Run action. */
  const running = useValue(runs.running);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');

  /**
   * `tab.activate` / `tab.remove` / `tab.clone` are shared module writes (`data/writes/tabs.ts`)
   * — the same implementation the App bridge's hotkeys call, so the optimistic patch and the
   * closed-tabs invalidation exist once. This hook is React, so it passes the **vanilla** client
   * where a controller passes `ctx.deps.trpc`. None of the three rejects.
   */
  const handleChange = useCallback((_event: React.SyntheticEvent, newValue: string) => {
    void activateTabOptimistically(trpcClient, { id: newValue });
  }, []);

  /**
   * Every close and the detach go through the root: the tab leaves only
   * after its text is saved, and a failed save keeps it with a toast.
   */
  const handleCloseTab = useCallback(
    (e: React.MouseEvent, tabId: string) => {
      e.stopPropagation();
      void app.closeTab(tabId);
    },
    [app]
  );

  /**
   * Middle-click and the context menu's "Close Tab" — the same close as the ✕, so it paints the
   * same way.
   *
   * **"Close Other Tabs" deliberately does NOT**, and that is `closeManyTabs` below.
   */
  const closeTab = useCallback(
    (tabId: string) => {
      void app.closeTab(tabId);
    },
    [app]
  );

  /**
   * "Close Other Tabs" — optimistic like every other close, through ONE shell patch.
   *
   * N optimistic closes would mean N snapshots in flight, where a late rollback restores a shell
   * from before its siblings' successful closes. The answer is not to find out whether olas's
   * snapshots compose; it is to stop taking N of them. See `removeTabsOptimistically`, which also
   * explains why a partial failure refetches the shell instead of rolling back.
   */
  const closeManyTabs = useCallback(
    (tabIds: string[]) => {
      void app.closeTabs(tabIds);
    },
    [app]
  );

  /**
   * "New Markdown Tab" in the strip's + menu. `Failed to create tab` is this call site's own
   * prefix — the sidebar's copy of the same write words it as an *open* instead.
   * Fire-and-forget.
   */
  const addMarkdownTab = useCallback((targetPanelId: string) => {
    void addMarkdownTabWrite(
      trpcClient,
      { content: '', title: 'Untitled', panelId: targetPanelId },
      { errorPrefix: 'Failed to create tab' }
    ).catch(() => {});
  }, []);

  const handleReorder = useCallback(
    (tabIds: string[]) => {
      void reorderTabs(trpcClient, { panelId, tabIds });
    },
    [panelId]
  );

  /**
   * The tab strip's Run and Stop are the window's Run action:
   * the Run waits for the tab's code to save and asks the write confirm, and the spinner and Stop
   * follow the run's operation until its own answer or completion event.
   */
  const handleExecuteQuery = useCallback(
    (tabId: string) => {
      void runs.execute(tabId);
    },
    [runs]
  );

  const handleStopQuery = useCallback(
    (tabId: string) => {
      runs.stop(tabId);
    },
    [runs]
  );

  /** A PostgreSQL draft's Explain: a run of `EXPLAIN` of its statement. */
  const handleExplainQuery = useCallback(
    (tabId: string) => {
      if (runs.running.peek().has(tabId)) return;
      void runs.execute(tabId, { explain: true });
    },
    [runs]
  );

  /** Run script of a SQL draft: no second run while one is on, as Explain. */
  const handleRunScript = useCallback(
    (tabId: string) => {
      if (runs.running.peek().has(tabId)) return;
      void runs.execute(tabId, { script: true });
    },
    [runs]
  );

  const isTabExecuting = useCallback((tabId: string) => running.has(tabId), [running]);

  const handleStartRename = useCallback((tabId: string, currentTitle: string) => {
    setRenamingTabId(tabId);
    setRenamingValue(currentTitle);
  }, []);

  const handleCommitRename = useCallback(() => {
    if (renamingTabId && renamingValue.trim()) {
      const title = renamingValue.trim();
      void updateTabTitle(trpcClient, { id: renamingTabId, title });
      setRenamingTabId(null);
      setRenamingValue('');
    } else {
      setRenamingTabId(null);
      setRenamingValue('');
    }
  }, [renamingTabId, renamingValue]);

  const handleCancelRename = useCallback(() => {
    setRenamingTabId(null);
    setRenamingValue('');
  }, []);

  const handleMoveToPanel = useCallback((tabId: string, targetPanelId: string) => {
    void moveTabToPanel(trpcClient, { tabId, targetPanelId });
  }, []);

  /**
   * The three placement writes, as actions rather than as the mutation OBJECTS a view would
   * otherwise be handed and call `.mutate(...)` on from the context menu.
   */
  const splitAndMoveTab = useCallback(
    (tabId: string, direction: 'horizontal' | 'vertical') => {
      void splitAndMoveTabWrite(trpcClient, {
        panelId,
        tabId,
        direction,
        newPanelId: crypto.randomUUID()
      });
    },
    [panelId]
  );

  const detachTab = useCallback(
    (tabId: string) => {
      void app.detachTab(tabId);
    },
    [app]
  );

  const handleCloneTab = useCallback(
    (tabId: string, onClose?: () => void) => {
      // Defer to the server clone — it places the new tab at the end of the *source* panel and
      // preserves all tab metadata (viewType, pinnedColumns, tableConfig, chartConfig, …). An
      // `addQuery` path puts it at the end of the default panel, which reads as "next to the
      // source" only when panels happen to be visually adjacent.
      // It waits for the tab's code to save.
      void app.cloneTab(tabId);
      onClose?.();
    },
    [app]
  );

  return useMemo(
    () => ({
      renamingTabId,
      renamingValue,
      setRenamingValue,
      handleChange,
      handleCloseTab,
      handleReorder,
      handleExecuteQuery,
      handleStopQuery,
      handleExplainQuery,
      handleRunScript,
      isTabExecuting,
      handleStartRename,
      handleCommitRename,
      handleCancelRename,
      handleCloneTab,
      splitAndMoveTab,
      detachTab,
      handleMoveToPanel,
      closeTab,
      closeManyTabs,
      addMarkdownTab
    }),
    [
      renamingTabId,
      renamingValue,
      // `setRenamingValue` is returned above but not listed: a `useState` setter's identity
      // is stable for the life of the component, so it can never invalidate this memo.
      handleChange,
      handleCloseTab,
      handleReorder,
      handleExecuteQuery,
      handleStopQuery,
      handleExplainQuery,
      handleRunScript,
      isTabExecuting,
      handleStartRename,
      handleCommitRename,
      handleCancelRename,
      handleCloneTab,
      splitAndMoveTab,
      detachTab,
      handleMoveToPanel,
      closeTab,
      closeManyTabs,
      addMarkdownTab
    ]
  );
};
