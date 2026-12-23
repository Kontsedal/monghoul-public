import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface TabProbe {
  id: string;
  label: React.ReactNode;
  /** Rendered as a sibling of `label` — the close ✕ lives here, outside the tab's own button. */
  trailing: React.ReactNode;
  /** Also a sibling of `label`, and unset unless this tab is being renamed. The rename box lives
   *  here, for the same reason the ✕ does: an <input> may not sit inside a <button> either. */
  renaming?: React.ReactNode;
  text: string;
  color?: string;
  /** Execution rides the tab's top edge, which `Tabs` owns — so it arrives as a flag, not markup. */
  busy?: boolean;
  onClose: (tabId: string) => void;
  onContextMenu: (event: React.MouseEvent | MouseEvent, tabId: string) => void;
  onRename: (tabId: string) => void;
}

interface TabsProbeProps {
  tabs: TabProbe[];
  value: string | false;
  panelId: string;
  useExternalDnd: boolean;
}

interface MenuProbeProps {
  sections?: Array<{ id: string; items?: unknown[] }>;
  anchorEl?: HTMLElement | null;
  open: boolean;
  portal?: boolean;
}

const mocks = vi.hoisted(() => ({
  droppableArgs: null as null | { id: string },
  setNodeRef: vi.fn(),
  tabsProps: null as null | TabsProbeProps,
  menuProps: [] as MenuProbeProps[],
  startDragging: vi.fn()
}));

vi.mock('@dnd-kit/core', () => ({
  useDroppable: (args: { id: string }) => {
    mocks.droppableArgs = args;
    return { setNodeRef: mocks.setNodeRef };
  }
}));

vi.mock('@renderer/components/tabs', () => ({
  Tabs: (props: TabsProbeProps) => {
    mocks.tabsProps = props;
    return React.createElement(
      'div',
      { 'data-testid': 'tabs-probe' },
      props.tabs.map((tab) =>
        React.createElement(
          'div',
          {
            key: tab.id,
            'data-testid': `tab-probe-${tab.id}`,
            onContextMenu: (event: React.MouseEvent) => tab.onContextMenu(event, tab.id),
            onDoubleClick: () => tab.onRename(tab.id)
          },
          // `trailing` and `renaming` are rendered too, as siblings of the label: the real Tabs
          // puts both outside the tab's own <button>, because the close ✕ and the rename box are
          // interactive and a <button> may not contain interactive content. A probe that nested
          // them would pass while the real strip failed the rule. They are wrapped in fragments
          // with keys, because an array child without them is a React warning.
          [
            React.createElement(React.Fragment, { key: 'label' }, tab.label),
            React.createElement(React.Fragment, { key: 'trailing' }, tab.trailing),
            React.createElement(React.Fragment, { key: 'renaming' }, tab.renaming)
          ]
        )
      )
    );
  }
}));

vi.mock('@renderer/workspace/tabContent', () => ({
  TabContent: ({ tab, isActive }: Record<string, any>) =>
    React.createElement('div', {
      'data-testid': `content-${tab.id}`,
      'data-active': String(isActive)
    })
}));

vi.mock('@renderer/components/menu', () => ({
  Menu: (props: MenuProbeProps) => {
    mocks.menuProps.push(props);
    return React.createElement('div', {
      'data-testid': `menu-${props.sections?.[0]?.id ?? 'empty'}`,
      'data-open': String(props.open)
    });
  }
}));

vi.mock('@renderer/features/mongodbQuery/queryToolbar', () => ({
  QueryToolbar: ({ tabId }: { tabId: string }) =>
    React.createElement('div', { 'data-testid': `query-toolbar-${tabId}` })
}));

vi.mock('@renderer/workspace/tabPanel/emptyTabState', () => ({
  EmptyTabState: () => React.createElement('div', { 'data-testid': 'empty-tab-state' })
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ startDragging: mocks.startDragging })
}));

import { tabDomId, tabPanelDomId } from '@renderer/components/tabs/domIds';
import { TabPanelView } from '@renderer/workspace/tabPanel/tabPanel.view';

const queryTab = {
  id: 'query-1',
  type: 'query',
  title: 'Orders',
  connectionId: 'connection-1'
};
const markdownTab = { id: 'markdown-1', type: 'markdown', title: 'Notes' };
const usersTab = {
  id: 'users-1',
  type: 'user-management',
  title: 'Users',
  connectionId: 'connection-1'
};

function makeActions(overrides: Record<string, unknown> = {}) {
  return {
    renamingTabId: null,
    renamingValue: '',
    setRenamingValue: vi.fn(),
    closeTab: vi.fn(),
    handleCloseTab: vi.fn(),
    handleStartRename: vi.fn(),
    handleCommitRename: vi.fn(),
    handleCancelRename: vi.fn(),
    ...overrides
  };
}

function makeController(overrides: Record<string, unknown> = {}) {
  const actions = makeActions();
  return {
    panelId: 'panel-1',
    useExternalDnd: false,
    isActivePanel: true,
    showTrafficLightInset: false,
    multiPanel: true,
    isDraggedOver: false,
    splitEdge: null,
    tabs: [queryTab, markdownTab, usersTab],
    activeTab: queryTab,
    localActiveTabId: queryTab.id,
    stableContentTabs: [markdownTab, queryTab, usersTab],
    executingTabIds: new Set([queryTab.id]),
    unsavedTabs: new Map<string, string>(),
    handleTabChange: vi.fn(),
    handleReorder: vi.fn(),
    actions,
    renameInputRef: { current: null as HTMLInputElement | null },
    renameCancelledRef: { current: false },
    getConnection: vi.fn(() => ({ color: '#123456' })),
    contextMenuAnchor: null,
    contextMenuSections: [{ id: 'context-actions', items: [] }],
    handleContextMenu: vi.fn(),
    handleContextMenuClose: vi.fn(),
    addMenuAnchor: null,
    addMenuSections: [{ id: 'add-actions', items: [] }],
    handleAddMenuClick: vi.fn(),
    handleAddMenuClose: vi.fn(),
    ...overrides
  };
}

function renderView(overrides: Record<string, unknown> = {}) {
  const controller = makeController(overrides);
  const result = render(<TabPanelView controller={controller as never} />);
  return { ...result, controller };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.droppableArgs = null;
  mocks.tabsProps = null;
  mocks.menuProps.length = 0;
  mocks.startDragging.mockResolvedValue(undefined);
});

describe('TabPanelView', () => {
  it('renders the empty state as an external drop target', () => {
    const { container } = renderView({
      tabs: [],
      activeTab: undefined,
      stableContentTabs: [],
      useExternalDnd: true,
      isDraggedOver: true
    });

    expect(screen.getByTestId('empty-tab-state')).toBeInTheDocument();
    expect(mocks.droppableArgs).toEqual({ id: 'panel-drop-panel-1' });
    // The CONTENT area, not the panel. With the tab strip inside the drop target's rect, the empty
    // half of a tab bar sits in the top edge band, so resting there would arm a split off a
    // gesture that means "append".
    expect(mocks.setNodeRef).toHaveBeenCalledWith(
      container.querySelector('.flex-1.overflow-hidden.relative')
    );
    expect(container.querySelectorAll('.pointer-events-none')).toHaveLength(1);
    expect(screen.queryByTestId('tabs-probe')).not.toBeInTheDocument();
  });

  it('maps tab metadata, execution state, toolbar, and stable content into the view', () => {
    const { controller } = renderView({ showTrafficLightInset: true });

    expect(screen.getByText('Orders')).toBeInTheDocument();
    expect(screen.getByText('Notes')).toBeInTheDocument();
    expect(screen.getByText('Users')).toBeInTheDocument();
    // Connection identity and execution are separate channels, and this is the assertion that
    // holds them apart. The connection's color is the type glyph's color and nothing else: a
    // separate dot that doubled as the execution spinner would erase the color coding from the one
    // tab you were watching while a query runs. Execution leaves the label entirely: it reaches
    // `Tabs` as `busy`, which draws the sweep on the tab's top edge, opposite the
    // selection underline.
    const glyph = screen.getByTestId('tab-probe-query-1').querySelector('svg');
    expect(glyph).toHaveStyle({ color: '#123456' });
    expect(
      screen.getByTestId('tab-probe-query-1').querySelector('.connection-dot')
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Executing')).not.toBeInTheDocument();
    expect(controller.getConnection).toHaveBeenCalledWith('connection-1');

    // A tab with no connection takes the tertiary tier. `markdown` has no `connectionId` at all,
    // so `getConnection` is never asked about it.
    // The style attribute rather than `toHaveStyle`: happy-dom resolves no custom property, so a
    // `var(--…)` value compares against an empty computed style and passes for anything.
    expect(
      screen.getByTestId('tab-probe-markdown-1').querySelector('svg')?.getAttribute('style')
    ).toContain('var(--color-foreground-tertiary)');

    // User management belongs to a connection, so its tab carries the connection's color.
    expect(screen.getByTestId('tab-probe-users-1').querySelector('svg')).toHaveStyle({
      color: '#123456'
    });

    const byId = Object.fromEntries(mocks.tabsProps!.tabs.map((t) => [t.id, t]));
    expect(byId['query-1']?.busy).toBe(true);
    expect(byId['markdown-1']?.busy).toBe(false);
    expect(byId['users-1']?.busy).toBe(false);

    expect(mocks.tabsProps).toMatchObject({
      value: 'query-1',
      panelId: 'panel-1',
      useExternalDnd: false
    });
    expect(mocks.tabsProps?.tabs[0]).toMatchObject({
      id: 'query-1',
      text: 'Orders',
      color: '#123456'
    });
    expect(screen.getByTestId('tabs-probe').parentElement).toHaveClass('pl-[70px]');

    expect(screen.getByTestId('query-toolbar-query-1')).toBeInTheDocument();
    expect(screen.getByTestId('content-query-1').parentElement).toHaveStyle({
      visibility: 'visible',
      zIndex: '1'
    });
    expect(screen.getByTestId('content-markdown-1').parentElement).toHaveStyle({
      visibility: 'hidden',
      zIndex: '0'
    });
    expect(screen.getByTestId('content-users-1')).toHaveAttribute('data-active', 'false');
  });

  it('previews a split as half the content area, on the side the tab will land', () => {
    // The shape is what says "split" rather than "move": the region stops where the divider will
    // be. Same surface and same outline as the move highlight on purpose — a split is still a drop
    // target, and a second vocabulary would make two related outcomes look unrelated.
    const { container } = renderView({ splitEdge: 'left' });

    const overlay = container.querySelector('.pointer-events-none') as HTMLElement;
    expect(overlay).toHaveClass('w-1/2', 'left-0');
    expect(overlay).not.toHaveClass('inset-0');
    expect(screen.getByText('Split Left')).toBeInTheDocument();
    expect(screen.queryByText('Move tab here')).not.toBeInTheDocument();
  });

  it('previews a split for a tab from THIS panel, which no drag highlight would', () => {
    // `isDraggedOver` is only true for a tab arriving from another panel, and splitting your own
    // panel is the case the feature exists for — that is how a one-panel workspace gets a second.
    const { container } = renderView({ isDraggedOver: false, splitEdge: 'bottom' });

    const overlay = container.querySelector('.pointer-events-none') as HTMLElement;
    expect(overlay).toHaveClass('h-1/2', 'bottom-0');
    expect(screen.getByText('Split Down')).toBeInTheDocument();
  });

  it('makes every content wrapper the tabpanel half of the APG pair', () => {
    // The tab side (`aria-controls`, the roving tabIndex) is pinned in
    // `tabsKeyboard.client.test.tsx`. This is the half that has to agree with it, and the
    // ids on both sides come from `domIds.ts` precisely so they cannot be typed differently:
    // `aria-controls` pointing at nothing throws nothing, renders nothing and fails nothing.
    renderView();

    const active = screen.getByTestId('content-query-1').parentElement!;
    const inactive = screen.getByTestId('content-markdown-1').parentElement!;

    expect(active).toHaveAttribute('id', tabPanelDomId('query-1'));
    expect(active).toHaveAttribute('role', 'tabpanel');
    expect(active).toHaveAttribute('aria-labelledby', tabDomId('query-1'));
    expect(active).not.toHaveAttribute('inert');

    // Every inactive tab is MOUNTED — a Monaco editor, a results grid, all of it still in the DOM
    // behind `visibility: hidden`. `inert` is what keeps a screen reader from walking through the
    // lot of them on the way to the one that is visible.
    expect(inactive).toHaveAttribute('inert');
    expect(inactive).toHaveAttribute('aria-labelledby', tabDomId('markdown-1'));
  });

  it('forwards tab, close, add-menu, and menu interactions', () => {
    const contextAnchor = document.createElement('div');
    const addAnchor = document.createElement('button');
    const { controller } = renderView({
      contextMenuAnchor: contextAnchor,
      addMenuAnchor: addAnchor
    });

    const queryItem = mocks.tabsProps?.tabs.find((tab: { id: string }) => tab.id === 'query-1');
    const contextEvent = new MouseEvent('contextmenu', { bubbles: true });
    expect(queryItem).toBeDefined();
    queryItem!.onClose('query-1');
    queryItem!.onContextMenu(contextEvent, 'query-1');
    queryItem!.onRename('query-1');

    expect(controller.actions.closeTab).toHaveBeenCalledWith('query-1');
    expect(controller.handleContextMenu).toHaveBeenCalledWith(contextEvent, 'query-1');
    expect(controller.actions.handleStartRename).toHaveBeenCalledWith('query-1', 'Orders');

    // The ✕ is a real <button>, so Enter and Space are the platform's and `fireEvent.keyDown` does
    // not produce their click. The test clicks it instead.
    const close = screen.getByRole('button', { name: 'Close tab Orders' });
    fireEvent.click(close);
    expect(controller.actions.handleCloseTab).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Add tab' }));
    expect(controller.handleAddMenuClick).toHaveBeenCalledTimes(1);

    const contextMenu = mocks.menuProps.find(
      (props) => props.sections === controller.contextMenuSections
    );
    const addMenu = mocks.menuProps.find((props) => props.sections === controller.addMenuSections);
    expect(contextMenu).toMatchObject({ anchorEl: contextAnchor, open: true, portal: true });
    expect(addMenu).toMatchObject({ anchorEl: addAnchor, open: true, portal: true });
  });

  it('commits a rename on blur and cancels an Escape rename without committing', () => {
    const actions = makeActions({ renamingTabId: 'query-1', renamingValue: 'Renamed' });
    const renameCancelledRef = { current: false };
    renderView({ actions, renameCancelledRef });

    const input = screen.getByRole('textbox', { name: 'Tab name' });
    fireEvent.change(input, { target: { value: 'Orders 2026' } });
    expect(actions.setRenamingValue).toHaveBeenCalledWith('Orders 2026');

    // The focus ring is a `focus:shadow-[...]` utility, and a class is the styling mechanism this
    // file's other cases deliberately do not pin.
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(actions.handleCommitRename).toHaveBeenCalledTimes(1);

    vi.mocked(actions.handleCommitRename).mockClear();
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    // Happy DOM does not dispatch React's blur event from HTMLElement.blur();
    // deliver the browser's follow-up event explicitly.
    fireEvent.blur(input);
    expect(actions.handleCancelRename).toHaveBeenCalledTimes(1);
    expect(actions.handleCommitRename).not.toHaveBeenCalled();
    expect(renameCancelledRef.current).toBe(false);
  });

  it('keeps the title in the row while renaming, so the strip cannot change height', () => {
    const actions = makeActions({ renamingTabId: 'query-1', renamingValue: 'Renamed' });
    renderView({ actions });

    // The input is painted over the title out of flow, and the title stays in the row and keeps
    // setting the row's height. An input that replaced the title is 6px taller than the text, so
    // every panel under the strip would jump 6px down.
    //
    // happy-dom computes no layout, so this pins the structure that makes the jump impossible
    // rather than the pixels, which were measured in a real browser. A change that swaps
    // one element for the other fails here.
    expect(screen.getByRole('textbox', { name: 'Tab name' })).toBeInTheDocument();
    expect(screen.getByText('Orders')).toBeInTheDocument();
  });

  it('names the tab bar a deep drag region and runs no drag of its own', async () => {
    // Tauri's script starts the drag from the attribute. A React handler here dragged the window
    // on a press inside a portal, so the view must not call `startDragging`.
    // `tabPanelStrip.client.test.tsx` holds which presses drag, against the real strip.
    renderView();
    const tabBar = screen.getByTestId('tab-bar');
    expect(tabBar).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(screen.getByRole('button', { name: 'Add tab' }).parentElement).toHaveAttribute(
      'data-tauri-drag-region',
      'false'
    );

    fireEvent.mouseDown(tabBar, { button: 0 });
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.startDragging).not.toHaveBeenCalled();
  });

  it('omits the query toolbar for a non-query tab, and the close ✕ stops the tab hearing its click', () => {
    renderView({ activeTab: markdownTab, localActiveTabId: markdownTab.id });

    expect(screen.queryByTestId('query-toolbar-query-1')).not.toBeInTheDocument();

    // The hover styles are `hover:` classes, and happy-dom does not apply CSS pseudo-classes, so an
    // assertion on `style.color` after `mouseEnter` would prove nothing. What is worth pinning is
    // the pair of stops that keep a click on the ✕ from also activating the tab underneath it.
    const close = screen.getByRole('button', { name: 'Close tab Orders' });
    const pointerDown = createEvent.pointerDown(close);
    fireEvent(close, pointerDown);
    expect(pointerDown.cancelBubble).toBe(true);

    const mouseDown = createEvent.mouseDown(close);
    fireEvent(close, mouseDown);
    expect(mouseDown.cancelBubble).toBe(true);
  });
});

describe('TabPanelView — attribution', () => {
  it('marks exactly the tabs an AI client opened', () => {
    renderView({
      tabs: [
        { ...queryTab, origin: 'mcp' },
        markdownTab,
        // Absent means the user opened it — every tab created before 1.10.0 reads this way.
        { ...usersTab, origin: 'user' }
      ]
    });

    // An icon carrying its meaning in the accessible name, not a two-letter "AI" pill: the pill
    // was the widest thing in a label whose title was already truncating.
    const marks = screen.getAllByLabelText('Opened by an AI client over MCP');
    expect(marks).toHaveLength(1);
    // Inside the marked tab's own label, not floating somewhere in the strip.
    const probe = screen.getByTestId('tab-probe-query-1');
    expect(probe).toContainElement(marks[0]!);

    // Ahead of the title, in the leading icon cluster. After the title it would sit in the slot
    // the close button occupies, wedged between the title and a control, on a different side
    // of the row from the type icons it matches in size and colour.
    expect(marks[0]!.compareDocumentPosition(screen.getByText('Orders'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('marks a tab whose save failed Not saved, with the reason as its title', () => {
    renderView({ unsavedTabs: new Map([[markdownTab.id, 'disk full']]) });
    const mark = screen.getByTestId(`tab-unsaved-${markdownTab.id}`);
    expect(mark).toHaveTextContent('Not saved');
    expect(mark).toHaveAttribute('title', 'disk full');
    expect(screen.getByTestId(`tab-probe-${markdownTab.id}`)).toContainElement(mark);
    expect(screen.queryByTestId(`tab-unsaved-${queryTab.id}`)).toBeNull();
  });

  it('renders no marker at all in an ordinary strip', () => {
    renderView();
    expect(screen.queryByLabelText('Opened by an AI client over MCP')).toBeNull();
  });
});
