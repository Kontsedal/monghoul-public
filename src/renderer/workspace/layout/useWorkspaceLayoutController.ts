import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { moveTabToPanel, reorderTabs, splitAndMoveTab } from '@renderer/data/writes/tabs';
import { trpcClient } from '@renderer/platform/client';
import type {
  LayoutNode,
  Panel as PanelData,
  SplitPlacement,
  TabMeta,
  TabType
} from '@shared/types';
import { useCallback } from 'react';

export interface WorkspaceLayoutProps {
  layout: LayoutNode;
  panels: Record<string, PanelData>;
  /**
   * The strip and the layout render off the structure's identity map: no tab bodies, which reach
   * their controllers through `tabGetQuery`. All fields the strip needs (`type`, `title`, and
   * `connectionId` for the colour dot) are here.
   */
  tabMeta: Record<string, TabMeta>;
  onLayoutSizesChange?: (panelIds: string[], sizes: number[]) => void;
  activePanelId?: string;
  showTrafficLightInset?: boolean;
}

export function useWorkspaceLayoutController(props: WorkspaceLayoutProps) {
  const { layout, panels, tabMeta, onLayoutSizesChange, activePanelId, showTrafficLightInset } =
    props;

  // `profilesQuery` is read off the root, which owns the subscription — this is a React hook,
  // and olas has no standalone subscribe API. The only thing it needs is the tab strip's per-tab
  // connection colour.
  const connections = useValue(useRoot<AppApi>().connections);

  /**
   * What a panel's tabs are, for the CROSS-PANEL drag: the title, and the two facts its preview
   * draws with — the tab's kind and its connection colour.
   *
   * The colour covers every type that has a `connectionId`, which is query, cluster-monitor and
   * user-management. This path is the only one a multi-panel drag takes, and the single-panel path
   * reads `TabItem.color`, which the strip sets for every connection tab: the two must agree, or
   * the same tab draws two different previews.
   */
  const getTabsForPanel = useCallback(
    (panelId: string): Array<{ id: string; text?: string; color?: string; tabType?: TabType }> => {
      const panel = panels[panelId];
      if (!panel) return [];

      const result: Array<{ id: string; text?: string; color?: string; tabType?: TabType }> = [];

      for (const tabId of panel.tabIds) {
        const meta = tabMeta[tabId];
        if (!meta) continue;

        const color = meta.connectionId
          ? connections?.find((c) => c.id === meta.connectionId)?.color
          : undefined;

        result.push({
          id: tabId,
          text: meta.title,
          color,
          tabType: meta.type
        });
      }

      return result;
    },
    [panels, tabMeta, connections]
  );

  // The shared optimistic write (`data/writes/tabs.ts`), the same one the tab strip's own drag
  // calls. Fire-and-forget — it toasts and rolls back itself.
  const handleTabReorder = useCallback((panelId: string, tabIds: string[]) => {
    void reorderTabs(trpcClient, { panelId, tabIds });
  }, []);

  const handleTabMove = useCallback(
    (tabId: string, _sourcePanelId: string, targetPanelId: string, insertIndex?: number) => {
      void moveTabToPanel(trpcClient, { tabId, targetPanelId, insertIndex });
    },
    []
  );

  /**
   * A tab dropped on a panel's edge: split THAT panel and land the tab in the new half.
   *
   * The same write the context menu's Split Right / Split Down calls, and it takes the panel to
   * split rather than the tab's own — `splitAndMoveTab` looks the tab up separately and moves it
   * from wherever it is, so a tab dragged out of panel A onto panel B's left edge splits B.
   */
  const handleTabSplit = useCallback(
    (
      tabId: string,
      targetPanelId: string,
      direction: 'horizontal' | 'vertical',
      placement: SplitPlacement
    ) => {
      void splitAndMoveTab(trpcClient, {
        panelId: targetPanelId,
        tabId,
        direction,
        placement,
        newPanelId: crypto.randomUUID()
      });
    },
    []
  );

  return {
    layout,
    panels,
    tabMeta,
    onLayoutSizesChange,
    activePanelId,
    showTrafficLightInset,
    getTabsForPanel,
    handleTabReorder,
    handleTabMove,
    handleTabSplit
  };
}
