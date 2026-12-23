import { TabDragProvider } from '@renderer/contexts/tabDragContext';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { trpcClient } from '@renderer/platform/client';
import { ResizablePanelHandle } from '@renderer/primitives/layout/resizablePanel';
import { TabPanel } from '@renderer/workspace/tabPanel';
import type { LayoutNode, Panel as PanelData, TabMeta, TabStripItem } from '@shared/types';
import { memo, useCallback, useEffect } from 'react';
import { Group, Panel, useGroupRef } from 'react-resizable-panels';
import type { useWorkspaceLayoutController } from './useWorkspaceLayoutController';

export const WorkspaceLayoutView = memo(function WorkspaceLayoutView({
  controller
}: {
  controller: ReturnType<typeof useWorkspaceLayoutController>;
}) {
  const {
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
  } = controller;

  /**
   * One drag path for every layout: `TabDragProvider` always mounts (two `DndContext`s must not
   * nest, and `useExternalDnd` tells `Tabs` one exists). A single panel needs it most, because the
   * provider owns the panel drop targets that split a one-panel workspace. `Tabs` keeps its own
   * context only for its stories and tests.
   */
  return (
    <TabDragProvider
      onTabReorder={handleTabReorder}
      onTabMove={handleTabMove}
      onTabSplit={handleTabSplit}
      getTabsForPanel={getTabsForPanel}
    >
      <LayoutNodeRenderer
        node={layout}
        panels={panels}
        tabMeta={tabMeta}
        onLayoutSizesChange={onLayoutSizesChange}
        activePanelId={activePanelId}
        useExternalDnd={true}
        showTrafficLightInset={showTrafficLightInset}
      />
    </TabDragProvider>
  );
});

interface LayoutNodeRendererProps {
  node: LayoutNode;
  panels: Record<string, PanelData>;
  tabMeta: Record<string, TabMeta>;
  onLayoutSizesChange?: (panelIds: string[], sizes: number[]) => void;
  activePanelId?: string;
  useExternalDnd?: boolean;
  showTrafficLightInset?: boolean;
}

const LayoutNodeRenderer = ({
  node,
  panels,
  tabMeta,
  onLayoutSizesChange,
  activePanelId,
  useExternalDnd,
  showTrafficLightInset
}: LayoutNodeRendererProps) => {
  const groupRef = useGroupRef();

  const handleResize = useCallback(
    (layout: { [panelId: string]: number }) => {
      if (node.type === 'split' && onLayoutSizesChange) {
        const panelIds = Object.keys(layout);
        const sizes = Object.values(layout);
        onLayoutSizesChange(panelIds, sizes);
      }
    },
    [node, onLayoutSizesChange]
  );

  // Imperatively apply layout sizes when they change from the server (e.g. MCP panel_resize)
  const sizesKey = node.type === 'split' ? node.sizes.join(',') : '';
  /**
   * `sizesKey` is the dependency on purpose: `node` is rebuilt every render, so depending on it (or
   * on `node.sizes`, which biome asks for) would call `setLayout` on every render, snapping the
   * divider back under a user's drag. The serialized sizes change only when the numbers do.
   * `groupRef.current` is read at effect time; listing a ref would claim it triggers re-runs.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the comment above — `sizesKey` is a value-identity key standing in for `node.sizes`, and the ref is deliberately untracked.
  useEffect(() => {
    if (node.type !== 'split' || !groupRef.current || !node.children) return;
    const layoutMap: Record<string, number> = {};
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      const panelId = child.type === 'panel' ? child.panelId : `split-${i}`;
      layoutMap[panelId] = node.sizes[i] ?? 100 / node.children.length;
    }
    groupRef.current.setLayout(layoutMap);
  }, [sizesKey]);

  if (node.type === 'panel') {
    return (
      <PanelNodeRenderer
        panelId={node.panelId}
        panels={panels}
        tabMeta={tabMeta}
        activePanelId={activePanelId}
        useExternalDnd={useExternalDnd}
        showTrafficLightInset={showTrafficLightInset}
      />
    );
  }

  const direction = node.direction === 'horizontal' ? 'horizontal' : 'vertical';
  const children = node.children ?? [];

  return (
    <Group
      groupRef={groupRef}
      orientation={direction}
      onLayoutChange={handleResize}
      style={{ height: '100%' }}
    >
      {children.map((child, index) => (
        <ChildNode
          key={index}
          child={child}
          index={index}
          totalChildren={children.length}
          sizes={node.sizes}
          direction={direction}
          panels={panels}
          tabMeta={tabMeta}
          onLayoutSizesChange={onLayoutSizesChange}
          activePanelId={activePanelId}
          useExternalDnd={useExternalDnd}
          showTrafficLightInset={showTrafficLightInset}
        />
      ))}
    </Group>
  );
};

interface ChildNodeProps {
  child: LayoutNode;
  index: number;
  totalChildren: number;
  sizes: number[];
  direction: 'horizontal' | 'vertical';
  panels: Record<string, PanelData>;
  tabMeta: Record<string, TabMeta>;
  onLayoutSizesChange?: (panelIds: string[], sizes: number[]) => void;
  activePanelId?: string;
  useExternalDnd?: boolean;
  showTrafficLightInset?: boolean;
}

const ChildNode = ({
  child,
  index,
  totalChildren,
  sizes,
  direction,
  panels,
  tabMeta,
  onLayoutSizesChange,
  activePanelId,
  useExternalDnd,
  showTrafficLightInset
}: ChildNodeProps) => {
  const defaultSize = sizes[index] ?? 100 / totalChildren;
  const panelId = child.type === 'panel' ? child.panelId : `split-${index}`;

  return (
    <>
      <Panel id={panelId} defaultSize={`${defaultSize}%`} minSize="10%">
        <LayoutNodeRenderer
          node={child}
          panels={panels}
          tabMeta={tabMeta}
          onLayoutSizesChange={onLayoutSizesChange}
          activePanelId={activePanelId}
          useExternalDnd={useExternalDnd}
          showTrafficLightInset={showTrafficLightInset}
        />
      </Panel>
      {index < totalChildren - 1 && <ResizablePanelHandle direction={direction} />}
    </>
  );
};

/**
 * Renders a single panel leaf. The strip renders off the structure's `tabMeta`, and each tab
 * view subscribes its own body through `tabGetQuery`. The active tab's body is warmed
 * with a `tabGetQuery.prefetch` so it is cached/in-flight before the view mounts (no-op
 * until a client has bound the query; harmless — the subscription fetches).
 */
const PanelNodeRenderer = ({
  panelId,
  panels,
  tabMeta,
  activePanelId,
  useExternalDnd,
  showTrafficLightInset
}: {
  panelId: string;
  panels: Record<string, PanelData>;
  tabMeta: Record<string, TabMeta>;
  activePanelId?: string;
  useExternalDnd?: boolean;
  showTrafficLightInset?: boolean;
}) => {
  const panel = panels[panelId];

  const activeTabId = panel?.activeTabId;
  useEffect(() => {
    if (activeTabId) {
      void bindFor(trpcClient, tabGetQuery).prefetch(activeTabId);
    }
  }, [activeTabId]);

  if (!panel) {
    return (
      <div className="flex-1" style={{ backgroundColor: 'var(--color-background-secondary)' }} />
    );
  }

  const panelTabs: TabStripItem[] = panel.tabIds
    .map((id) => {
      const meta = tabMeta[id];
      return meta ? { id, ...meta } : undefined;
    })
    .filter((t): t is TabStripItem => t !== undefined);

  return (
    <TabPanel
      panelId={panel.id}
      tabs={panelTabs}
      activeTabId={panel.activeTabId}
      isActivePanel={activePanelId === panel.id}
      useExternalDnd={useExternalDnd}
      showTrafficLightInset={showTrafficLightInset}
    />
  );
};
