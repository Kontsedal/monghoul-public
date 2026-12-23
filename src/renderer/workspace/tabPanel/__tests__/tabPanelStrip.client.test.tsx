/**
 * `TabPanelView` with the real `Tabs` inside it, the one composition nothing else covers.
 * `tabPanel.view.client.test.tsx` mocks `@renderer/components/tabs` so it can read the props the view
 * builds, and `components/tabs/*` renders `Tabs` with hand-written items. Between them sits the
 * pair as it ships: the view's `label`/`trailing` JSX inside the strip's own `role="tab"` button,
 * the panel wrappers the tabs point at, and the ids that have to match across the two files.
 *
 * The re-renders matter for the last case. A hook-order fault does not show up on a first mount;
 * it shows up when the same instance renders again with different state, which for this pair
 * means starting a rename, closing a tab or switching the active one.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

vi.mock('@renderer/workspace/tabContent', () => ({
  TabContent: ({ tab }: Record<string, any>) =>
    React.createElement('div', { 'data-testid': `content-${tab.id}` })
}));

vi.mock('@renderer/components/menu', () => ({
  Menu: () => null
}));

vi.mock('@renderer/features/mongodbQuery/queryToolbar', () => ({
  QueryToolbar: () => null
}));

vi.mock('@renderer/workspace/tabPanel/emptyTabState', () => ({
  EmptyTabState: () => React.createElement('div', { 'data-testid': 'empty-tab-state' })
}));

const windowMocks = vi.hoisted(() => ({ startDragging: vi.fn(async () => undefined) }));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ startDragging: windowMocks.startDragging })
}));

import { tabDomId, tabPanelDomId } from '@renderer/components/tabs/domIds';
import { TabPanelView } from '@renderer/workspace/tabPanel/tabPanel.view';
import { startsWindowDrag } from './tauriDragRegion';

const TABS = [
  { id: 'q1', type: 'query', title: 'Orders', connectionId: 'c1' },
  { id: 'm1', type: 'markdown', title: 'Notes' },
  { id: 'q2', type: 'query', title: 'Users', connectionId: 'c1' }
];

function makeController(overrides: Record<string, unknown> = {}) {
  const actions = {
    renamingTabId: null as string | null,
    renamingValue: '',
    setRenamingValue: vi.fn(),
    closeTab: vi.fn(),
    handleCloseTab: vi.fn(),
    handleStartRename: vi.fn(),
    handleCommitRename: vi.fn(),
    handleCancelRename: vi.fn(),
    ...((overrides['actions'] as object) ?? {})
  };
  return {
    panelId: 'panel-1',
    useExternalDnd: false,
    isActivePanel: true,
    showTrafficLightInset: false,
    multiPanel: false,
    isDraggedOver: false,
    dropInsertIndex: null,
    showDropLabel: true,
    tabs: TABS,
    activeTab: TABS[0],
    localActiveTabId: 'q1',
    stableContentTabs: TABS,
    executingTabIds: new Set<string>(),
    unsavedTabs: new Map<string, string>(),
    handleTabChange: vi.fn(),
    handleReorder: vi.fn(),
    renameInputRef: { current: null as HTMLInputElement | null },
    renameCancelledRef: { current: false },
    getConnection: vi.fn(() => ({ color: '#123456' })),
    contextMenuAnchor: null,
    contextMenuSections: [],
    handleContextMenu: vi.fn(),
    handleContextMenuClose: vi.fn(),
    addMenuAnchor: null,
    addMenuSections: [],
    handleAddMenuClick: vi.fn(),
    handleAddMenuClose: vi.fn(),
    ...overrides,
    actions
  };
}

const renderPanel = (overrides: Record<string, unknown> = {}) => {
  const controller = makeController(overrides);
  const result = render(<TabPanelView controller={controller as never} />);
  return {
    ...result,
    controller,
    rerenderWith: (next: Record<string, unknown>) =>
      result.rerender(<TabPanelView controller={makeController(next) as never} />)
  };
};

describe('TabPanelView + Tabs — the pair as it ships', () => {
  it('wires each tab to the panel wrapper it controls', () => {
    // The whole reason `domIds.ts` exists: these two attributes are written by two different
    // components in two different folders, and a mismatch is invisible everywhere but a screen
    // reader. Asserted against the real DOM of both halves at once.
    renderPanel();

    const tab = screen.getByRole('tab', { name: 'Orders' });
    expect(tab).toHaveAttribute('id', tabDomId('q1'));
    expect(tab).toHaveAttribute('aria-controls', tabPanelDomId('q1'));

    const panel = document.getElementById(tabPanelDomId('q1'));
    expect(panel).toHaveAttribute('role', 'tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', tabDomId('q1'));
    expect(within(panel!).getByTestId('content-q1')).toBeInTheDocument();
  });

  it('marks only the active panel as reachable', () => {
    renderPanel();

    expect(document.getElementById(tabPanelDomId('q1'))).not.toHaveAttribute('inert');
    expect(document.getElementById(tabPanelDomId('m1'))).toHaveAttribute('inert');
    expect(document.getElementById(tabPanelDomId('q2'))).toHaveAttribute('inert');
  });

  it('gives the strip one tab stop and moves it with the arrows', () => {
    renderPanel();

    expect(screen.getByRole('tab', { name: 'Orders' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('tabindex', '-1');

    screen.getByRole('tab', { name: 'Orders' }).focus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Orders' }), { key: 'ArrowRight' });

    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveFocus();
  });

  it('routes Delete and F2 to the view’s own close and rename actions', () => {
    const { controller } = renderPanel();

    screen.getByRole('tab', { name: 'Notes' }).focus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Notes' }), { key: 'F2' });
    expect(controller.actions.handleStartRename).toHaveBeenCalledWith('m1', 'Notes');

    screen.getByRole('tab', { name: 'Notes' }).focus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Notes' }), { key: 'Delete' });
    expect(controller.actions.closeTab).toHaveBeenCalledWith('m1');
  });

  it('survives the re-renders the strip actually goes through', () => {
    // Start a rename, switch the active tab, drop a tab: three state changes that each rebuild
    // every tab's label and swap the rename `<input>` in and out of the tab it belongs to. React
    // throws "Should have a queue" when a component's hook count moves between two renders of the
    // same instance, and nothing but a second render can catch it.
    const { rerenderWith } = renderPanel();

    rerenderWith({ actions: { renamingTabId: 'q1', renamingValue: 'Orders' } });
    expect(screen.getByRole('textbox', { name: 'Tab name' })).toBeInTheDocument();

    rerenderWith({ activeTab: TABS[2], localActiveTabId: 'q2' });
    expect(screen.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('textbox', { name: 'Tab name' })).not.toBeInTheDocument();

    const fewer = [TABS[0]!, TABS[2]!];
    rerenderWith({
      tabs: fewer,
      stableContentTabs: fewer,
      activeTab: TABS[2],
      localActiveTabId: 'q2'
    });
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(document.getElementById(tabPanelDomId('m1'))).toBeNull();
  });
});

/**
 * Which presses on the strip drag the window.
 *
 * Tauri decides it from the DOM path of the press (`tauriDragRegion.ts`), and no renderer code
 * runs. A test that presses the tab bar element itself proves nothing, because no pointer can
 * reach that element: its children cover it.
 *
 * 1. A press on a row of the All tabs menu must not drag the window. The menu is a portal, so it
 *    is outside the tab bar in the DOM, but React passes the events of a portal to its React
 *    parents, so a React `onMouseDown` on the tab bar that called `startDragging` would catch it.
 * 2. A press on the empty space after the last tab must drag the window. That space is inside the
 *    strip, so the strip as a whole must not be exempt from the drag.
 */
describe('the tab bar as the window drag region', () => {
  it('drags the window from the empty space of the strip', () => {
    renderPanel();
    expect(startsWindowDrag(screen.getByTestId('tabs-scroller'))).toBe(true);
    expect(startsWindowDrag(screen.getByRole('tablist'))).toBe(true);
  });

  it('does not drag from a tab, its row, its close button, or the two strip buttons', () => {
    renderPanel();
    const tab = screen.getByRole('tab', { name: 'Notes' });
    expect(startsWindowDrag(tab)).toBe(false);
    // The row holds the tab and its close button. A press in the gap between them is a tab drag.
    expect(startsWindowDrag(tab.parentElement as HTMLElement)).toBe(false);
    expect(startsWindowDrag(screen.getByRole('button', { name: 'Close tab Notes' }))).toBe(false);
    for (const name of ['All tabs', 'Add tab']) {
      const button = screen.getByRole('button', { name });
      expect(startsWindowDrag(button)).toBe(false);
      expect(startsWindowDrag(button.parentElement as HTMLElement)).toBe(false);
    }
  });

  it('does not drag from the rename field', () => {
    renderPanel({ actions: { renamingTabId: 'q1', renamingValue: 'Orders' } });
    expect(startsWindowDrag(screen.getByRole('textbox', { name: 'Tab name' }))).toBe(false);
  });

  it('leaves a press on a row of the All tabs menu to the menu', async () => {
    const { controller } = renderPanel();
    windowMocks.startDragging.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'All tabs' }));
    const row = screen.getByTestId('tab-switcher-row-m1');

    expect(startsWindowDrag(row)).toBe(false);
    expect(screen.getByTestId('tab-bar').contains(row)).toBe(false);

    // The whole gesture: no renderer code starts a drag on the press, and the click selects.
    fireEvent.mouseDown(row, { button: 0 });
    fireEvent.mouseUp(row, { button: 0 });
    fireEvent.click(row);
    // A handler that loads the window module first would call `startDragging` after an await.
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(windowMocks.startDragging).not.toHaveBeenCalled();
    expect(controller.handleTabChange).toHaveBeenCalledWith(expect.anything(), 'm1');
  });
});
