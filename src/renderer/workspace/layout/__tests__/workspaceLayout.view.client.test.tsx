import { act, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface GroupProbeProps {
  orientation: string;
  onLayoutChange: (layout: Record<string, number>) => void;
  children?: React.ReactNode;
}

interface PanelProbeProps {
  id: string;
  defaultSize: string;
  minSize: string;
  children?: React.ReactNode;
}

interface TabPanelProbeProps {
  panelId: string;
  tabs: Array<Record<string, unknown>>;
  activeTabId?: string;
  isActivePanel: boolean;
  useExternalDnd: boolean;
  showTrafficLightInset?: boolean;
}

interface ProviderProbeProps {
  onTabReorder: (...args: unknown[]) => unknown;
  onTabMove: (...args: unknown[]) => unknown;
  getTabsForPanel: (...args: unknown[]) => unknown;
  children?: React.ReactNode;
}

const mocks = vi.hoisted(() => ({
  groupProps: [] as GroupProbeProps[],
  panelProps: [] as PanelProbeProps[],
  tabPanelProps: [] as TabPanelProbeProps[],
  providerProps: null as null | ProviderProbeProps,
  setLayout: vi.fn(),
  prefetch: vi.fn()
}));

vi.mock('react-resizable-panels', () => ({
  useGroupRef: () => ({ current: { setLayout: mocks.setLayout } }),
  Group: (props: GroupProbeProps) => {
    mocks.groupProps.push(props);
    return React.createElement(
      'div',
      { 'data-testid': 'panel-group', 'data-orientation': props.orientation },
      props.children
    );
  },
  Panel: (props: PanelProbeProps) => {
    mocks.panelProps.push(props);
    return React.createElement(
      'section',
      {
        'data-testid': `resizable-panel-${props.id}`,
        'data-default-size': props.defaultSize,
        'data-min-size': props.minSize
      },
      props.children
    );
  }
}));

vi.mock('@renderer/workspace/tabPanel', () => ({
  TabPanel: (props: TabPanelProbeProps) => {
    mocks.tabPanelProps.push(props);
    return React.createElement('div', { 'data-testid': `tab-panel-${props.panelId}` });
  }
}));

vi.mock('@renderer/contexts/tabDragContext', () => ({
  TabDragProvider: (props: ProviderProbeProps) => {
    mocks.providerProps = props;
    return React.createElement('div', { 'data-testid': 'tab-drag-provider' }, props.children);
  }
}));

vi.mock('@renderer/primitives/layout/resizablePanel', () => ({
  ResizablePanelHandle: ({ direction }: { direction: string }) =>
    React.createElement('div', {
      'data-testid': 'resize-handle',
      'data-direction': direction
    })
}));

vi.mock('@renderer/data/queries/tab', () => ({
  tabGetQuery: { prefetch: mocks.prefetch }
}));

import { WorkspaceLayoutView } from '@renderer/workspace/layout/workspaceLayout.view';

const tabMeta = {
  'tab-1': { type: 'query', title: 'Orders', connectionId: 'connection-1' },
  'tab-2': { type: 'markdown', title: 'Notes' },
  'tab-3': { type: 'json-viewer', title: 'Response' }
};

const panels = {
  'panel-1': {
    id: 'panel-1',
    name: 'Main',
    tabIds: ['tab-1', 'missing-tab', 'tab-2'],
    activeTabId: 'tab-1'
  },
  'panel-2': {
    id: 'panel-2',
    name: 'Side',
    tabIds: ['tab-3'],
    activeTabId: 'tab-3'
  }
};

function makeController(overrides: Record<string, unknown> = {}) {
  return {
    layout: { type: 'panel', panelId: 'panel-1' },
    panels,
    tabMeta,
    onLayoutSizesChange: vi.fn(),
    activePanelId: 'panel-1',
    showTrafficLightInset: true,
    getTabsForPanel: vi.fn(),
    handleTabReorder: vi.fn(),
    handleTabMove: vi.fn(),
    handleTabSplit: vi.fn(),
    ...overrides
  };
}

function renderView(overrides: Record<string, unknown> = {}) {
  const controller = makeController(overrides);
  const result = render(<WorkspaceLayoutView controller={controller as never} />);
  return { ...result, controller };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.groupProps.length = 0;
  mocks.panelProps.length = 0;
  mocks.tabPanelProps.length = 0;
  mocks.providerProps = null;
  mocks.prefetch.mockResolvedValue(undefined);
});

describe('WorkspaceLayoutView', () => {
  it('mounts the drag provider for a single panel too, and filters missing tab metadata', () => {
    // The provider is mounted for one panel too. Without it `Tabs` would run its own `DndContext`
    // inside the tab bar: two implementations of one gesture, and a panel body outside the tree the
    // context covers. A single panel needs the provider most, because the provider owns the panel
    // drop targets, and dropping a tab on a panel's edge is how a one-panel workspace becomes a
    // two-panel one.
    renderView();

    expect(screen.getByTestId('tab-panel-panel-1')).toBeInTheDocument();
    expect(screen.getByTestId('tab-drag-provider')).toBeInTheDocument();
    expect(mocks.tabPanelProps).toHaveLength(1);
    expect(mocks.tabPanelProps[0]).toMatchObject({
      panelId: 'panel-1',
      activeTabId: 'tab-1',
      isActivePanel: true,
      useExternalDnd: true,
      showTrafficLightInset: true,
      tabs: [
        { id: 'tab-1', type: 'query', title: 'Orders', connectionId: 'connection-1' },
        { id: 'tab-2', type: 'markdown', title: 'Notes' }
      ]
    });
    expect(mocks.prefetch).toHaveBeenCalledWith('tab-1');
  });

  it('renders a harmless blank leaf when its panel no longer exists', () => {
    const { container } = renderView({
      layout: { type: 'panel', panelId: 'deleted-panel' },
      panels: {}
    });

    expect(mocks.tabPanelProps).toHaveLength(0);
    expect(mocks.prefetch).not.toHaveBeenCalled();
    // Inside the provider, which wraps every layout rather than only a split one.
    const leaf = container.querySelector('[data-testid="tab-drag-provider"] > div');
    expect((leaf as HTMLElement).style.backgroundColor).toBe('var(--color-background-secondary)');
  });

  it('wraps split layouts in cross-panel drag support and reports resized panel order', async () => {
    const layout = {
      type: 'split',
      direction: 'horizontal',
      sizes: [60, 40],
      children: [
        { type: 'panel', panelId: 'panel-1' },
        { type: 'panel', panelId: 'panel-2' }
      ]
    };
    const { controller } = renderView({ layout, hasMultiplePanels: true });

    expect(screen.getByTestId('tab-drag-provider')).toBeInTheDocument();
    expect(mocks.providerProps).toMatchObject({
      onTabReorder: controller.handleTabReorder,
      onTabMove: controller.handleTabMove,
      getTabsForPanel: controller.getTabsForPanel
    });
    expect(screen.getByTestId('panel-group')).toHaveAttribute('data-orientation', 'horizontal');
    expect(screen.getAllByTestId('resize-handle')).toHaveLength(1);
    expect(screen.getByTestId('resize-handle')).toHaveAttribute('data-direction', 'horizontal');
    expect(screen.getByTestId('resizable-panel-panel-1')).toHaveAttribute(
      'data-default-size',
      '60%'
    );
    expect(screen.getByTestId('resizable-panel-panel-2')).toHaveAttribute(
      'data-default-size',
      '40%'
    );
    expect(mocks.tabPanelProps.map((props) => props.useExternalDnd)).toEqual([true, true]);
    expect(mocks.tabPanelProps.map((props) => props.isActivePanel)).toEqual([true, false]);

    await waitFor(() =>
      expect(mocks.setLayout).toHaveBeenCalledWith({ 'panel-1': 60, 'panel-2': 40 })
    );
    act(() => mocks.groupProps[0]?.onLayoutChange({ 'panel-2': 45, 'panel-1': 55 }));
    expect(controller.onLayoutSizesChange).toHaveBeenCalledWith(['panel-2', 'panel-1'], [45, 55]);
  });

  it('renders nested vertical splits with fallback sizes and stable synthetic split ids', () => {
    const layout = {
      type: 'split',
      direction: 'unexpected-direction',
      sizes: [],
      children: [
        { type: 'panel', panelId: 'panel-1' },
        {
          type: 'split',
          direction: 'horizontal',
          sizes: [25, 75],
          children: [
            { type: 'panel', panelId: 'panel-2' },
            { type: 'panel', panelId: 'panel-3' }
          ]
        }
      ]
    };
    const nestedPanels = {
      ...panels,
      'panel-3': { id: 'panel-3', name: 'Third', tabIds: [], activeTabId: undefined }
    };
    renderView({ layout, panels: nestedPanels, hasMultiplePanels: true });

    expect(
      screen.getAllByTestId('panel-group').map((group) => group.dataset['orientation'])
    ).toEqual(['vertical', 'horizontal']);
    expect(screen.getByTestId('resizable-panel-panel-1')).toHaveAttribute(
      'data-default-size',
      '50%'
    );
    expect(screen.getByTestId('resizable-panel-split-1')).toHaveAttribute(
      'data-default-size',
      '50%'
    );
    expect(screen.getByTestId('resizable-panel-panel-2')).toHaveAttribute(
      'data-default-size',
      '25%'
    );
    expect(screen.getAllByTestId('resize-handle')).toHaveLength(2);
  });

  it('reapplies server-provided sizes and prefetches a newly active tab after rerender', async () => {
    const initial = makeController({
      layout: {
        type: 'split',
        direction: 'horizontal',
        sizes: [50, 50],
        children: [
          { type: 'panel', panelId: 'panel-1' },
          { type: 'panel', panelId: 'panel-2' }
        ]
      },
      hasMultiplePanels: true
    });
    const { rerender } = render(<WorkspaceLayoutView controller={initial as never} />);
    await waitFor(() =>
      expect(mocks.setLayout).toHaveBeenCalledWith({ 'panel-1': 50, 'panel-2': 50 })
    );

    const nextPanels = {
      ...panels,
      'panel-1': { ...panels['panel-1'], activeTabId: 'tab-2' }
    };
    const next = makeController({
      layout: {
        type: 'split',
        direction: 'horizontal',
        sizes: [35, 65],
        children: [
          { type: 'panel', panelId: 'panel-1' },
          { type: 'panel', panelId: 'panel-2' }
        ]
      },
      panels: nextPanels,
      hasMultiplePanels: true
    });
    rerender(<WorkspaceLayoutView controller={next as never} />);

    await waitFor(() =>
      expect(mocks.setLayout).toHaveBeenCalledWith({ 'panel-1': 35, 'panel-2': 65 })
    );
    expect(mocks.prefetch).toHaveBeenCalledWith('tab-2');
  });

  it('ignores resize notifications when no persistence callback was supplied', () => {
    renderView({
      layout: {
        type: 'split',
        direction: 'horizontal',
        sizes: [100],
        children: [{ type: 'panel', panelId: 'panel-1' }]
      },
      onLayoutSizesChange: undefined
    });

    expect(() => mocks.groupProps[0]?.onLayoutChange({ 'panel-1': 100 })).not.toThrow();
  });
});
