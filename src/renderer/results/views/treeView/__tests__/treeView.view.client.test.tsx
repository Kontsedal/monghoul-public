import { runEvent } from '@renderer/keybindings/runEvent';
import { CurrentResultViewer, RESULT_COMMAND_IDS } from '@renderer/results/views/resultCommands';
import type {
  ContextData,
  FlatRow,
  TreeViewController
} from '@renderer/results/views/treeView/treeView.types';
import { TreeViewView } from '@renderer/results/views/treeView/treeView.view';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fakeResultActions } from '@tests/helpers/client/fakeResultActions';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface MenuItemProbe {
  id: string;
  label: string;
  onClick?: () => void;
  children?: MenuItemProbe[];
}

interface MenuSectionProbe {
  id: string;
  items: MenuItemProbe[];
}

interface MenuProbeProps {
  sections: MenuSectionProbe[];
  open: boolean;
  onClose: () => void;
}

interface TreeRowProbeProps {
  row: FlatRow;
  rowIndex: number;
  isFocused: boolean;
  isCurrentMatch: boolean;
  hideType: boolean;
  indent: number;
  selectionMode: boolean;
  isSelected: boolean;
  onClick: (index: number) => void;
  onDoubleClick?: (path: string, value: unknown) => void;
  onContextMenu: (event: React.MouseEvent, data: ContextData) => void;
  onSelectGesture: (event: React.MouseEvent, documentIndex: number) => boolean;
  onCheckboxClick: (documentIndex: number) => void;
}

interface SearchBarProbeProps {
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  searchInput: string;
  onSearchInput: (value: string) => void;
  onFlushSearch: () => void;
  onToggleSearch: () => void;
  currentMatchIndex: number;
  navigateToMatch: (direction: 'next' | 'prev') => void;
}

interface HeaderProbeProps {
  isNarrow: boolean;
  selectionMode: boolean;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onToggleSearch: () => void;
  onToggleStickyHeaders: () => void;
  onResizeStart: (event: React.MouseEvent) => void;
  onResizeKey: (event: React.KeyboardEvent) => void;
  keyColMin: number;
  keyColMax: number;
}

const mocks = vi.hoisted(() => ({
  contextMenu: {
    data: null as ContextData | null,
    position: { x: 10, y: 20 },
    isOpen: false,
    open: vi.fn(),
    close: vi.fn()
  },
  selectionOptions: [] as Array<{
    resolveRange: (fromOrder: number, toOrder: number) => number[];
  }>,
  selection: {
    selected: new Set<number>(),
    count: 0,
    allOnPageSelected: false,
    canDelete: true,
    clear: vi.fn(),
    add: vi.fn(),
    toggle: vi.fn(),
    onRowGesture: vi.fn(() => false),
    selectAllOnPage: vi.fn(),
    copySelected: vi.fn(),
    showDiff: vi.fn(),
    deleteSelected: vi.fn()
  },
  rows: [] as TreeRowProbeProps[],
  headers: [] as HeaderProbeProps[],
  searches: [] as SearchBarProbeProps[],
  menus: [] as MenuProbeProps[],
  virtualItems: null as null | Array<{ index: number; key: number; size: number; start: number }>,
  scrollToIndex: vi.fn(),
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn()
  },
  clipboardWrite: vi.fn(() => Promise.resolve()),
  resizeCallbacks: [] as ResizeObserverCallback[],
  resizeDisconnect: vi.fn()
}));

vi.mock('@renderer/components/menu', () => ({
  useContextMenu: () => mocks.contextMenu,
  Menu: (props: MenuProbeProps) => {
    mocks.menus.push(props);
    if (!props.open) return null;
    const flatten = (items: MenuItemProbe[]): MenuItemProbe[] =>
      items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
    return React.createElement(
      'div',
      { 'data-testid': 'menu-probe' },
      props.sections.flatMap((section) =>
        flatten(section.items).map((item, index) =>
          item.onClick
            ? React.createElement(
                'button',
                { key: `${section.id}-${item.id}-${index}`, onClick: item.onClick },
                item.label
              )
            : null
        )
      )
    );
  }
}));

vi.mock('@renderer/results/hooks/useDocumentSelection', () => ({
  useDocumentSelection: (options: {
    resolveRange: (fromOrder: number, toOrder: number) => number[];
  }) => {
    mocks.selectionOptions.push(options);
    return mocks.selection;
  }
}));

vi.mock('@renderer/results/components/selectionBar', () => ({
  SelectionBar: (props: {
    count: number;
    onSelectAll: (checked: boolean) => void;
    onCopy: () => void;
    onDiff: () => void;
    onDelete?: () => void;
    onCancel: () => void;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'selection-bar' },
      `${props.count} documents selected`,
      React.createElement('button', { onClick: () => props.onSelectAll(true) }, 'Select page'),
      React.createElement('button', { onClick: props.onCopy }, 'Copy selected'),
      React.createElement('button', { onClick: props.onDiff }, 'Diff selected'),
      props.onDelete
        ? React.createElement('button', { onClick: props.onDelete }, 'Delete selected')
        : null,
      React.createElement('button', { onClick: props.onCancel }, 'Cancel selection')
    )
}));

vi.mock('@renderer/results/views/treeView/treeRow', () => ({
  TreeRow: (props: TreeRowProbeProps) => {
    mocks.rows.push(props);
    const contextData: ContextData =
      props.row.kind === 'field'
        ? {
            type: 'field',
            keyName: props.row.keyName,
            value: props.row.value,
            path: props.row.path,
            documentIndex: props.row.documentIndex,
            document: props.row.document
          }
        : {
            type: 'document',
            documentIndex: props.row.documentIndex,
            document: props.row.document
          };
    return React.createElement('div', {
      'data-testid': `tree-row-${props.rowIndex}`,
      'data-focused': props.isFocused,
      'data-current-match': props.isCurrentMatch,
      'data-narrow': props.hideType,
      'data-indent': props.indent,
      'data-selected': props.isSelected,
      onClick: () => props.onClick(props.rowIndex),
      onDoubleClick: () => props.onDoubleClick?.(props.row.path, props.row.value),
      onContextMenu: (event: React.MouseEvent) => props.onContextMenu(event, contextData),
      onMouseDown: (event: React.MouseEvent) =>
        props.onSelectGesture(event, props.row.documentIndex)
    });
  }
}));

vi.mock('@renderer/results/views/treeView/treeHeader', () => ({
  TreeHeader: (props: HeaderProbeProps) => {
    mocks.headers.push(props);
    return React.createElement(
      'div',
      { 'data-testid': 'tree-header', 'data-narrow': props.isNarrow },
      React.createElement('button', { onClick: props.onExpandAll }, 'Expand all'),
      React.createElement('button', { onClick: props.onCollapseAll }, 'Collapse all'),
      React.createElement('button', { onClick: props.onToggleSearch }, 'Toggle search'),
      React.createElement('button', { onClick: props.onToggleStickyHeaders }, 'Toggle sticky'),
      React.createElement('span', {
        role: 'separator',
        onMouseDown: props.onResizeStart,
        onKeyDown: props.onResizeKey,
        'data-min': props.keyColMin,
        'data-max': props.keyColMax
      })
    );
  }
}));

vi.mock('@renderer/results/views/treeView/treeSearchBar', () => ({
  TreeSearchBar: (props: SearchBarProbeProps) => {
    mocks.searches.push(props);
    return React.createElement(
      'div',
      { 'data-testid': 'tree-search' },
      React.createElement('input', {
        ref: props.searchInputRef,
        value: props.searchInput,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          props.onSearchInput(event.target.value),
        onBlur: props.onFlushSearch
      }),
      React.createElement('span', { 'data-testid': 'match-index' }, props.currentMatchIndex),
      React.createElement('button', { onClick: () => props.navigateToMatch('prev') }, 'Previous'),
      React.createElement('button', { onClick: () => props.navigateToMatch('next') }, 'Next'),
      React.createElement('button', { onClick: props.onToggleSearch }, 'Close search')
    );
  }
}));

vi.mock('@renderer/results/views/treeView/treeStickyOverlay', () => ({
  StickyOverlay: (props: {
    hideType: boolean;
    indent: number;
    selectionMode: boolean;
    onHeaderClick?: (rowIdx: number) => void;
  }) =>
    React.createElement(
      'div',
      {
        'data-testid': 'sticky-overlay',
        'data-narrow': props.hideType,
        'data-indent': props.indent,
        'data-selection': props.selectionMode
      },
      // Stands in for a pinned header. Row 2 on purpose: it is not the row a click in that band
      // would have fallen through to, which is the whole point of the case below.
      React.createElement('button', {
        type: 'button',
        'data-testid': 'sticky-header',
        onClick: () => props.onHeaderClick?.(2)
      })
    )
}));

vi.mock('@renderer/results/values/extendedJSONDisplay', () => ({
  getRawValue: (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value)),
  isExpandable: (value: unknown) => typeof value === 'object' && value !== null
}));

/**
 * The keymap the view resolves its five result-viewer chords through. Mutable so a case can
 * REBIND one and prove the view is reading the keymap rather than matching `e.key`.
 *
 * `chord` is stubbed the way the sibling `tableView.view.client.test.tsx` stubs it: the real module is
 * covered by `chord.client.test.ts`, and stubbing keeps the fixtures free of `event.code` and
 * of `isMac()`.
 */
const keymap = vi.hoisted(() => ({
  defaults: {
    'result.selectAll': ['Ctrl+A'],
    'result.search': ['Ctrl+F'],
    'result.editDocument': ['Ctrl+E'],
    'result.togglePreview': ['Ctrl+I'],
    'result.copy': ['Ctrl+C']
  } as Record<string, string[]>,
  current: {} as Record<string, string[]>
}));

vi.mock('@renderer/keybindings/chord', () => ({
  parseChord: (value: string) => value,
  eventToChord: (event: KeyboardEvent) =>
    `${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.key.toUpperCase()}`,
  chordsEqual: (left: string, right: string) => left === right
}));

/** The `result.*` handlers the current tab's view registers for the palette. */
const registered = vi.hoisted(() => new Map<string, (e: KeyboardEvent) => unknown>());
const register = (id: string, fn: (e: KeyboardEvent) => unknown) => {
  registered.set(id, fn);
  return () => registered.delete(id);
};

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({
    registerCommand: register,
    getKeys: (id: string) => keymap.current[id] ?? []
  })
}));

vi.mock('@renderer/components/toast', () => ({
  useToast: () => mocks.toast
}));

vi.mock('@renderer/utils/dateDisplayFormat', () => ({
  useDateDisplayFormat: vi.fn()
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: () => number }) => ({
    getVirtualItems: () =>
      mocks.virtualItems ??
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(),
        start: index * 24
      })),
    getTotalSize: () => options.count * 24,
    scrollToIndex: mocks.scrollToIndex
  })
}));

const VALID_DOC = { _id: { $oid: '0123456789abcdef01234567' }, name: 'Alpha', meta: { score: 1 } };
const SECOND_DOC = { _id: { $oid: 'abcdef0123456789abcdef01' }, name: 'Beta' };

function row(overrides: Partial<FlatRow> = {}): FlatRow {
  return {
    id: 'doc[0]',
    kind: 'document-header',
    level: 0,
    keyName: 0,
    value: VALID_DOC,
    path: 'doc[0]',
    expandable: true,
    expanded: false,
    documentIndex: 0,
    document: VALID_DOC,
    highlighted: false,
    dimmed: false,
    ...overrides
  };
}

/** Real result actions over fakes: the menus the view draws. */
let fake = fakeResultActions();

function makeRows(): FlatRow[] {
  return [
    row(),
    row({
      id: 'doc[0].name',
      kind: 'field',
      level: 1,
      keyName: 'name',
      value: 'Alpha',
      path: 'doc[0].name',
      expandable: false
    }),
    row({
      id: 'doc[1]',
      path: 'doc[1]',
      keyName: 1,
      value: SECOND_DOC,
      documentIndex: 1,
      document: SECOND_DOC,
      expanded: true
    })
  ];
}

function makeController(overrides: Partial<TreeViewController> = {}): TreeViewController {
  return {
    flatRows: makeRows(),
    startIndex: 0,
    pageDocumentIndices: [0, 1],
    getSelectedDocs: vi.fn(() => [VALID_DOC, SECOND_DOC]),
    selection: {} as never,
    expandedPaths: new Set(),
    onToggle: vi.fn(),
    onExpandAll: vi.fn(),
    onCollapseAll: vi.fn(),
    searchInput: '',
    onSearchInput: vi.fn(),
    onFlushSearch: vi.fn(),
    showSearch: false,
    onToggleSearch: vi.fn(),
    searchMode: { mode: 'none' },
    highlightTerm: '',
    matchingFieldIndices: [],
    matchCount: 0,
    otherPageMatches: 0,
    stickyHeaders: true,
    onToggleStickyHeaders: vi.fn(),
    keyColWidth: 280,
    onKeyColWidthChange: vi.fn(),
    findPageWithMatchCb: vi.fn(() => null),
    data: [VALID_DOC, SECOND_DOC],
    currentPage: 1,
    pageSize: 50,
    totalPages: 1,
    onPageChange: vi.fn(),
    onValueEdit: vi.fn(),
    isEditable: true,
    editingPath: null,
    onEditDocument: vi.fn(),
    onFocusedDocChange: vi.fn(),
    onTogglePreview: vi.fn(),
    previewOpen: false,
    resultActions: fake.actions,
    resultGeneration: 'op-1',
    ...overrides
  };
}

/** Open a row's menu the way a right-click does, and draw it. */
function openMenu(
  view: ReturnType<typeof render>,
  controller: TreeViewController,
  data: ContextData
) {
  act(() => mocks.rows.at(-1)!.onContextMenu({} as React.MouseEvent, data));
  mocks.contextMenu.data = mocks.contextMenu.open.mock.calls.at(-1)?.[1] as ContextData;
  mocks.contextMenu.isOpen = true;
  view.rerender(<TreeViewView controller={{ ...controller }} />);
}

beforeEach(() => {
  keymap.current = { ...keymap.defaults };
  vi.clearAllMocks();
  fake = fakeResultActions({ value: [VALID_DOC, SECOND_DOC] });
  mocks.contextMenu.data = null;
  mocks.contextMenu.isOpen = false;
  mocks.selectionOptions.length = 0;
  mocks.rows.length = 0;
  mocks.headers.length = 0;
  mocks.searches.length = 0;
  mocks.menus.length = 0;
  mocks.virtualItems = null;
  mocks.resizeCallbacks.length = 0;
  mocks.selection.selected = new Set();
  mocks.selection.count = 0;
  mocks.selection.allOnPageSelected = false;
  mocks.selection.canDelete = true;
  mocks.clipboardWrite.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.clipboardWrite }
  });
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      mocks.resizeCallbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      mocks.resizeDisconnect();
    }
  } as never;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TreeViewView', () => {
  it('wires selection, toolbar, rows, sticky layout, and responsive resizing', () => {
    mocks.selection.count = 1;
    mocks.selection.selected = new Set([0]);
    const controller = makeController();
    const view = render(<TreeViewView controller={controller} />);

    expect(screen.getByTestId('selection-bar')).toHaveTextContent('1 documents selected');
    expect(screen.getByTestId('sticky-overlay')).toHaveAttribute('data-selection', 'true');
    expect(mocks.rows).toHaveLength(3);
    expect(mocks.rows[0]).toMatchObject({ selectionMode: true, isSelected: true });
    expect(mocks.selectionOptions[0]!.resolveRange(3, 1)).toEqual([1, 2, 3]);
    expect(mocks.selectionOptions[0]!.resolveRange(1, 3)).toEqual([1, 2, 3]);
    fireEvent.click(screen.getByTestId('tree-row-1'));
    expect(controller.onFocusedDocChange).toHaveBeenLastCalledWith(VALID_DOC, 0);

    fireEvent.click(screen.getByRole('button', { name: 'Select page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Diff selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }));
    expect(mocks.selection.selectAllOnPage).toHaveBeenCalledWith(true);
    expect(mocks.selection.copySelected).toHaveBeenCalled();
    expect(mocks.selection.showDiff).toHaveBeenCalled();
    expect(mocks.selection.deleteSelected).toHaveBeenCalled();
    expect(mocks.selection.clear).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sticky' }));
    expect(controller.onExpandAll).toHaveBeenCalled();
    expect(controller.onCollapseAll).toHaveBeenCalled();
    expect(controller.onToggleSearch).toHaveBeenCalled();
    expect(controller.onToggleStickyHeaders).toHaveBeenCalled();

    act(() => {
      mocks.resizeCallbacks[0]!(
        [{ contentRect: { width: 200 } } as ResizeObserverEntry],
        {} as never
      );
    });
    expect(controller.onKeyColWidthChange).toHaveBeenCalledWith(124);
    expect(screen.getByTestId('tree-header')).toHaveAttribute('data-narrow', 'true');
    expect(screen.getByTestId('sticky-overlay')).toHaveAttribute('data-indent', '10');

    const separator = screen.getByRole('separator');
    fireEvent.mouseDown(separator, { clientX: 100 });
    expect(separator).toHaveClass('tree-resize-handle--active');
    fireEvent.mouseMove(document, { clientX: -100 });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(120);
    fireEvent.mouseUp(document);
    expect(separator).not.toHaveClass('tree-resize-handle--active');

    view.unmount();
    expect(mocks.resizeDisconnect).toHaveBeenCalled();
  });

  /**
   * The key-column resize handle is a tab stop, so it has to act on the keyboard. Every constant
   * here is asserted separately because each guards a different arm: 16 is the plain step, 48 the
   * Shift step, and 120/450 are the two clamps: `MIN_KEY_AREA_WIDTH` and
   * `containerWidth(600) - MIN_VALUE_WIDTH(60) - TYPE_COL_WIDTH(74) - 16`.
   */
  it('resizes the key column from the keyboard, clamped at both ends', () => {
    const onKeyColWidthChange = vi.fn();
    const controller = makeController({ onKeyColWidthChange });
    render(<TreeViewView controller={controller} />);
    const separator = screen.getByRole('separator');

    // The bounds reach the handle, so it can report them as aria-valuemin/max.
    expect(separator).toHaveAttribute('data-min', '120');
    expect(separator).toHaveAttribute('data-max', '450');

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(296);

    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(264);

    fireEvent.keyDown(separator, { key: 'ArrowRight', shiftKey: true });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(328);

    fireEvent.keyDown(separator, { key: 'Home' });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(120);

    fireEvent.keyDown(separator, { key: 'End' });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(450);

    // A key the handle does not own must not resize, or the arrow keys the tree itself
    // binds would move the column as a side effect.
    const before = onKeyColWidthChange.mock.calls.length;
    fireEvent.keyDown(separator, { key: 'ArrowDown' });
    fireEvent.keyDown(separator, { key: 'Enter' });
    expect(onKeyColWidthChange.mock.calls).toHaveLength(before);
  });

  it('clamps a keyboard resize that would cross a bound', () => {
    const controller = makeController({ keyColWidth: 130 });
    render(<TreeViewView controller={controller} />);
    const separator = screen.getByRole('separator');

    // 130 - 48 is 82, below the 120 floor.
    fireEvent.keyDown(separator, { key: 'ArrowLeft', shiftKey: true });
    expect(controller.onKeyColWidthChange).toHaveBeenLastCalledWith(120);
  });

  it('moves focus, expands rows, extends selection, and runs keyboard commands', async () => {
    mocks.selection.count = 1;
    mocks.selection.selected = new Set([0]);
    const controller = makeController();
    const firstView = render(<TreeViewView controller={controller} />);
    const container = screen.getByTestId('tree-view-container');

    fireEvent.keyDown(container, { key: 'ArrowDown' });
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(0, { align: 'auto' });
    expect(controller.onFocusedDocChange).toHaveBeenLastCalledWith(VALID_DOC, 0);
    fireEvent.keyDown(container, { key: 'ArrowRight' });
    fireEvent.keyDown(container, { key: 'Enter' });
    expect(controller.onToggle).toHaveBeenCalledTimes(2);
    expect(controller.onToggle).toHaveBeenCalledWith('doc[0]');

    fireEvent.keyDown(container, { key: 'ArrowDown', shiftKey: true });
    expect(mocks.selection.add).toHaveBeenCalledWith(0);
    fireEvent.keyDown(container, { key: 'ArrowUp', shiftKey: true });
    expect(mocks.selection.add).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(container, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(container, { key: 'c', ctrlKey: true });
    expect(mocks.selection.selectAllOnPage).toHaveBeenCalledWith(true);
    expect(mocks.selection.copySelected).toHaveBeenCalled();

    fireEvent.keyDown(container, { key: 'f', ctrlKey: true });
    fireEvent.keyDown(container, { key: 'i', ctrlKey: true });
    expect(controller.onToggleSearch).toHaveBeenCalled();
    expect(controller.onTogglePreview).toHaveBeenCalled();

    fireEvent.keyDown(container, { key: 'e', ctrlKey: true });
    expect(controller.onEditDocument).toHaveBeenCalledWith(0, VALID_DOC);
    fireEvent.keyDown(container, { key: 'Escape' });
    expect(mocks.selection.clear).toHaveBeenCalled();

    mocks.rows[1]!.onDoubleClick?.('doc[0].name', 'Alpha');
    expect(controller.onValueEdit).toHaveBeenCalledWith('doc[0].name', 'Alpha');
    const gesture = {} as React.MouseEvent;
    mocks.rows[1]!.onSelectGesture(gesture, 0);
    expect(mocks.selection.onRowGesture).toHaveBeenCalledWith(gesture, 0, 0);

    firstView.unmount();
    mocks.selection.count = 0;
    const noSelectionController = makeController();
    const second = render(<TreeViewView controller={noSelectionController} />);
    const secondContainer = second.getByTestId('tree-view-container');
    fireEvent.keyDown(secondContainer, { key: 'ArrowDown' });
    fireEvent.keyDown(secondContainer, { key: 'ArrowDown' });
    // Copy Value, as the field's menu runs it.
    fireEvent.keyDown(secondContainer, { key: 'c', ctrlKey: true });
    await waitFor(() =>
      expect(fake.copies).toEqual([{ text: 'Alpha', success: 'Value copied to clipboard' }])
    );
  });

  it('handles edit warnings, collapsed and expanded navigation, and clipboard success', async () => {
    const noId = { name: 'No id' };
    const rows = [
      row({ document: noId, value: noId }),
      row({
        id: 'doc[0].name',
        kind: 'field',
        path: 'doc[0].name',
        keyName: 'name',
        value: 'No id',
        expandable: false,
        document: noId
      }),
      row({ id: 'doc[1]', path: 'doc[1]', expanded: true, documentIndex: 1 })
    ];
    // The result holds these documents: the copy's dispatch finds its row there.
    fake = fakeResultActions({ value: [noId, VALID_DOC] });
    const controller = makeController({ flatRows: rows, showSearch: true });
    render(<TreeViewView controller={controller} />);
    const container = screen.getByTestId('tree-view-container');

    expect(screen.getByRole('textbox')).toHaveFocus();
    fireEvent.keyDown(container, { key: 'e', ctrlKey: true });
    expect(mocks.toast.info).toHaveBeenCalledWith('Focus a row first');
    fireEvent.keyDown(container, { key: 'ArrowDown' });
    // The handler checks the `_id` and says why it refuses.
    fireEvent.keyDown(container, { key: 'e', ctrlKey: true });
    expect(controller.onEditDocument).toHaveBeenCalledWith(0, noId);
    fireEvent.keyDown(container, { key: 'ArrowLeft' });
    expect(controller.onToggle).not.toHaveBeenCalled();

    fireEvent.keyDown(container, { key: 'ArrowDown' });
    fireEvent.keyDown(container, { key: 'c', ctrlKey: true });
    await waitFor(() => expect(fake.copies.at(-1)?.text).toBe('No id'));
    fireEvent.keyDown(container, { key: 'ArrowDown' });
    fireEvent.keyDown(container, { key: 'ArrowLeft' });
    expect(controller.onToggle).toHaveBeenCalledWith('doc[1]');
  });

  it('runs the result shortcuts from the keymap, so a rebound chord is the one that fires', () => {
    // Every one of the five moved off its default. A handler matching `e.key` against hardcoded
    // letters would do nothing here, and the Hotkeys modal would list chords the tree view never
    // honours.
    keymap.current = {
      'result.selectAll': ['Ctrl+1'],
      'result.copy': ['Ctrl+D'],
      'result.search': ['Ctrl+G'],
      'result.editDocument': ['Ctrl+2'],
      'result.togglePreview': ['Ctrl+3']
    };
    mocks.selection.count = 1;
    mocks.selection.selected = new Set([0]);
    const controller = makeController();
    render(<TreeViewView controller={controller} />);
    const container = screen.getByTestId('tree-view-container');
    fireEvent.keyDown(container, { key: 'ArrowDown' });

    fireEvent.keyDown(container, { key: '1', ctrlKey: true });
    expect(mocks.selection.selectAllOnPage).toHaveBeenCalledWith(true);
    fireEvent.keyDown(container, { key: 'd', ctrlKey: true });
    expect(mocks.selection.copySelected).toHaveBeenCalled();
    fireEvent.keyDown(container, { key: 'g', ctrlKey: true });
    expect(controller.onToggleSearch).toHaveBeenCalled();
    fireEvent.keyDown(container, { key: '2', ctrlKey: true });
    expect(controller.onEditDocument).toHaveBeenCalledWith(0, VALID_DOC);
    fireEvent.keyDown(container, { key: '3', ctrlKey: true });
    expect(controller.onTogglePreview).toHaveBeenCalled();
  });

  it('leaves the old default alone once it has been rebound', () => {
    keymap.current = { ...keymap.defaults, 'result.copy': ['Ctrl+D'] };
    mocks.selection.count = 1;
    mocks.selection.selected = new Set([0]);
    render(<TreeViewView controller={makeController()} />);
    const container = screen.getByTestId('tree-view-container');

    fireEvent.keyDown(container, { key: 'c', ctrlKey: true });
    expect(mocks.selection.copySelected).not.toHaveBeenCalled();
  });

  it('honours a chord rebound to a bare key, which the navigation switch would have swallowed', () => {
    // The chord checks run BEFORE the `switch (e.key)`, so a rebind to an
    // unmodified key still reaches its command. A modifier gate in front of them
    // would look like an optimisation and break exactly this.
    keymap.current = { ...keymap.defaults, 'result.togglePreview': ['P'] };
    const controller = makeController();
    render(<TreeViewView controller={controller} />);

    fireEvent.keyDown(screen.getByTestId('tree-view-container'), { key: 'p' });
    expect(controller.onTogglePreview).toHaveBeenCalled();
  });

  it('navigates search matches locally, across pages, after page changes, and by wrapping', () => {
    const findPageWithMatchCb = vi.fn((_page: number, direction: 'next' | 'prev') =>
      direction === 'next' ? 2 : null
    );
    const onPageChange = vi.fn();
    const controller = makeController({
      showSearch: true,
      searchInput: 'a',
      searchMode: { mode: 'text', term: 'a' },
      highlightTerm: 'a',
      matchingFieldIndices: [1, 2],
      matchCount: 2,
      findPageWithMatchCb,
      onPageChange
    });
    const view = render(<TreeViewView controller={controller} />);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(1, { align: 'center' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center' });
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(1, { align: 'center' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPageChange).toHaveBeenCalledWith(2);

    const pageTwoRows = [row({ id: 'doc[2]', path: 'doc[2]', documentIndex: 2 })];
    view.rerender(
      <TreeViewView
        controller={makeController({
          flatRows: pageTwoRows,
          currentPage: 2,
          showSearch: true,
          searchInput: 'a',
          searchMode: { mode: 'text', term: 'a' },
          highlightTerm: 'a',
          matchingFieldIndices: [0],
          matchCount: 1
        })}
      />
    );
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(0, { align: 'center' });

    view.unmount();
    const onPreviousPage = vi.fn();
    const previousPage = render(
      <TreeViewView
        controller={makeController({
          currentPage: 2,
          showSearch: true,
          searchMode: { mode: 'text', term: 'a' },
          matchingFieldIndices: [0],
          matchCount: 1,
          findPageWithMatchCb: vi.fn((_page, direction) => (direction === 'prev' ? 1 : null)),
          onPageChange: onPreviousPage
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(onPreviousPage).toHaveBeenCalledWith(1);
    previousPage.unmount();

    const wrapController = makeController({
      showSearch: true,
      searchMode: { mode: 'text', term: 'a' },
      matchingFieldIndices: [0, 2],
      matchCount: 2,
      findPageWithMatchCb: vi.fn(() => null)
    });
    const wrapped = render(<TreeViewView controller={wrapController} />);
    fireEvent.click(wrapped.getByRole('button', { name: 'Previous' }));
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center' });
    fireEvent.click(wrapped.getByRole('button', { name: 'Next' }));
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(0, { align: 'center' });
  });

  /**
   * An expand and a page change both arrive as a new `flatRows` identity, and the view has to tell
   * them apart: after a page change the focused row is gone, after an expand it has only MOVED.
   * `data` and `currentPage` identity are what separate them, so these two cases differ in exactly
   * that: the first keeps both, the second replaces `data`. Resetting the focus to -1 on an expand
   * would make the ring vanish and blank the preview drawer with it.
   */
  it('follows the focused row to its new index when an expand moves it', () => {
    const onFocusedDocChange = vi.fn();
    // ONE `data` array shared by both renders — a toggle does not touch the documents.
    const data = [VALID_DOC, SECOND_DOC];
    const view = render(
      <TreeViewView controller={makeController({ data, onFocusedDocChange, previewOpen: true })} />
    );

    fireEvent.click(screen.getByTestId('tree-row-1'));
    expect(screen.getByTestId('tree-row-1').getAttribute('data-focused')).toBe('true');

    // The expand: one row inserted ABOVE the focused one, so it moves from index 1 to index 2.
    const expanded = [
      row(),
      row({ id: 'doc[0]._id', kind: 'field', level: 1, keyName: '_id', path: 'doc[0]._id' }),
      row({
        id: 'doc[0].name',
        kind: 'field',
        level: 1,
        keyName: 'name',
        value: 'Alpha',
        path: 'doc[0].name',
        expandable: false
      })
    ];
    view.rerender(
      <TreeViewView
        controller={makeController({
          data,
          flatRows: expanded,
          onFocusedDocChange,
          previewOpen: true
        })}
      />
    );

    expect(screen.getByTestId('tree-row-2').getAttribute('data-focused')).toBe('true');
    expect(screen.getByTestId('tree-row-1').getAttribute('data-focused')).toBe('false');
    expect(onFocusedDocChange).toHaveBeenLastCalledWith(VALID_DOC, 0);
  });

  it('drops the focus when the documents themselves change', () => {
    const onFocusedDocChange = vi.fn();
    const view = render(
      <TreeViewView controller={makeController({ onFocusedDocChange, previewOpen: true })} />
    );
    fireEvent.click(screen.getByTestId('tree-row-1'));

    // Same page, NEW documents — a refetch. The focused row is not there any more to follow.
    view.rerender(
      <TreeViewView
        controller={makeController({ data: [SECOND_DOC], onFocusedDocChange, previewOpen: true })}
      />
    );

    expect(screen.getByTestId('tree-row-1').getAttribute('data-focused')).toBe('false');
    expect(onFocusedDocChange).toHaveBeenLastCalledWith(null, null);
  });

  it('collapses the row a pinned sticky header names, and brings it back into view', () => {
    const onToggle = vi.fn();
    const data = [VALID_DOC, SECOND_DOC];
    render(<TreeViewView controller={makeController({ data, onToggle })} />);

    fireEvent.click(screen.getByTestId('sticky-header'));

    // makeRows()[2] is the second document's header.
    expect(onToggle).toHaveBeenCalledWith('doc[1]');
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'start' });
    expect(screen.getByTestId('tree-row-2').getAttribute('data-focused')).toBe('true');
  });

  it('keeps preview focus and clears page-scoped selection when the page changes', () => {
    mocks.selection.count = 1;
    mocks.selection.selected = new Set([0]);
    const onFocusedDocChange = vi.fn();
    const first = makeController({ onFocusedDocChange });
    const view = render(<TreeViewView controller={first} />);

    const pageTwoRows = [
      row({ id: 'doc[2]', path: 'doc[2]', documentIndex: 2, document: SECOND_DOC })
    ];
    view.rerender(
      <TreeViewView
        controller={makeController({
          flatRows: pageTwoRows,
          currentPage: 2,
          previewOpen: true,
          onFocusedDocChange
        })}
      />
    );

    expect(mocks.selection.clear).toHaveBeenCalled();
    expect(onFocusedDocChange).toHaveBeenLastCalledWith(SECOND_DOC, 2);
  });

  it('draws field and document menus from the result actions', async () => {
    const controller = makeController();
    const view = render(<TreeViewView controller={controller} />);
    openMenu(view, controller, {
      type: 'field',
      keyName: 'name',
      value: 'Alpha',
      path: 'doc[0].name',
      documentIndex: 0,
      document: VALID_DOC
    });
    expect(mocks.contextMenu.data?.target).toMatchObject({
      kind: 'field',
      generation: 'op-1',
      row: { index: 0, document: VALID_DOC },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Alpha' }
    });

    for (const label of [
      'Edit Value',
      'Filter by This Value',
      'This Document',
      'All Documents',
      'Copy Value',
      'Copy Key',
      'Copy Path',
      'Copy Document',
      'Select Document',
      'Clone Document',
      'Insert Document',
      'Edit Document',
      'Delete Document'
    ]) {
      fireEvent.click(screen.getByRole('button', { name: label }));
    }
    await act(async () => Promise.resolve());

    expect(fake.handlers.handleValueEdit).toHaveBeenCalledWith('doc[0].name', 'Alpha');
    expect(fake.handlers.handleFilterByValue).toHaveBeenCalledWith('name', 'Alpha');
    expect(fake.handlers.handleUnsetField).toHaveBeenCalledWith(VALID_DOC, 'name');
    expect(fake.handlers.handleUnsetFieldAll).toHaveBeenCalledWith('name');
    expect(fake.copies.map((copy) => copy.text)).toEqual([
      'Alpha',
      'name',
      'name',
      JSON.stringify(VALID_DOC, null, 2)
    ]);
    expect(fake.selection.selected.peek().has(0)).toBe(true);
    expect(fake.handlers.handleCloneDocument).toHaveBeenCalledWith(0, VALID_DOC);
    expect(fake.handlers.handleInsertDocument).toHaveBeenCalledWith(0, VALID_DOC);
    expect(fake.handlers.handleEditDocument).toHaveBeenCalledWith(0, VALID_DOC);
    expect(fake.handlers.handleDeleteDocument).toHaveBeenCalledWith(0, VALID_DOC);

    fake.selection.clear();
    openMenu(view, controller, {
      type: 'field',
      keyName: 'meta',
      value: VALID_DOC.meta,
      path: 'doc[0].meta',
      documentIndex: 0,
      document: VALID_DOC
    });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Field in New Tab' }));
    expect(fake.handlers.handleEditField).toHaveBeenCalledWith(VALID_DOC, 'meta', VALID_DOC.meta);

    openMenu(view, controller, { type: 'document', documentIndex: 0, document: VALID_DOC });
    expect(screen.queryByRole('button', { name: 'Copy Value' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Document' })).toBeInTheDocument();
  });

  it('a single document: the field path loses its leading dot', () => {
    const controller = makeController();
    const view = render(<TreeViewView controller={controller} />);
    openMenu(view, controller, {
      type: 'field',
      keyName: 'name',
      value: 'Alpha',
      path: '.name',
      documentIndex: 0,
      document: VALID_DOC
    });
    expect(mocks.contextMenu.data?.target?.field).toMatchObject({
      path: 'name',
      editPath: '.name'
    });
  });

  it('gives the bulk menu from a row a memoized draw kept the handler of', () => {
    // A new selection object each draw, as the hook gives; the rows' memo compares no callback.
    mocks.selection = { ...mocks.selection, count: 1, selected: new Set([0]) };
    // The documents come by index, so a menu given the clicked row's alone fails.
    const byIndex = [VALID_DOC, SECOND_DOC];
    const controller = makeController({
      getSelectedDocs: vi.fn((selected: ReadonlySet<number>) =>
        [...selected].map((i) => byIndex[i]!)
      )
    });
    const view = render(<TreeViewView controller={controller} />);
    const firstDrawn = mocks.rows.at(-1)!.onContextMenu;

    mocks.selection = { ...mocks.selection, count: 2, selected: new Set([0, 1]) };
    view.rerender(<TreeViewView controller={{ ...controller }} />);
    act(() =>
      firstDrawn({} as React.MouseEvent, {
        type: 'document',
        documentIndex: 0,
        document: VALID_DOC
      })
    );

    expect(mocks.contextMenu.open.mock.calls.at(-1)?.[1]).toMatchObject({
      target: { kind: 'bulk', documents: [VALID_DOC, SECOND_DOC] }
    });
  });

  it('acts on the selection inside it, and selects the clicked document outside it', () => {
    mocks.selection.count = 2;
    mocks.selection.selected = new Set([0, 1]);
    const controller = makeController();
    const view = render(<TreeViewView controller={controller} />);
    openMenu(view, controller, { type: 'document', documentIndex: 0, document: VALID_DOC });
    expect(mocks.contextMenu.data?.target).toMatchObject({
      kind: 'bulk',
      documents: [VALID_DOC, SECOND_DOC]
    });
    expect(screen.getByRole('button', { name: 'Copy 2 Documents' })).toBeInTheDocument();

    mocks.selection.count = 1;
    mocks.selection.selected = new Set([0]);
    fake.selection.replace([0]);
    view.rerender(<TreeViewView controller={{ ...controller }} />);
    openMenu(view, controller, { type: 'document', documentIndex: 1, document: SECOND_DOC });
    expect([...fake.selection.selected.peek()]).toEqual([1]);
    expect(mocks.selection.clear).not.toHaveBeenCalled();

    mocks.virtualItems = [{ index: 99, key: 99, size: 24, start: 0 }];
    view.rerender(<TreeViewView controller={makeController()} />);
    expect(view.queryByTestId('tree-row-99')).not.toBeInTheDocument();
  });

  it('closes an open menu when a new result lands', () => {
    const controller = makeController();
    const view = render(<TreeViewView controller={controller} />);
    mocks.contextMenu.close.mockClear();
    view.rerender(<TreeViewView controller={{ ...controller, resultGeneration: 'op-2' }} />);
    expect(mocks.contextMenu.close).toHaveBeenCalledOnce();
  });
});

describe('TreeViewView — the palette runs the result commands', () => {
  it('registers the five only in the current tab, and a run acts on this tree', () => {
    registered.clear();
    const controller = makeController();
    const outside = render(<TreeViewView controller={controller} />);
    expect(registered.size).toBe(0);
    outside.unmount();

    render(
      <CurrentResultViewer.Provider value={true}>
        <TreeViewView controller={controller} />
      </CurrentResultViewer.Provider>
    );
    expect([...registered.keys()].sort()).toEqual([...RESULT_COMMAND_IDS].sort());
    const run = (id: string) => {
      let answer: unknown;
      act(() => {
        answer = registered.get(id)?.(runEvent());
      });
      return answer;
    };

    expect(run('result.selectAll')).toBe(true);
    expect(mocks.selection.selectAllOnPage).toHaveBeenCalledWith(true);
    expect(run('result.search')).toBe(true);
    expect(controller.onToggleSearch).toHaveBeenCalledOnce();
    expect(run('result.togglePreview')).toBe(true);
    expect(controller.onTogglePreview).toHaveBeenCalledOnce();
    // No focused row yet: the run says so, as the chord does.
    expect(run('result.editDocument')).toBe(true);
    expect(mocks.toast.info).toHaveBeenCalledWith('Focus a row first');

    expect(registered.get('result.copy')?.(new KeyboardEvent('keydown'))).toBe(false);
  });
});

describe('TreeViewView — a result command with nothing to act on', () => {
  const runIn = (controller: TreeViewController) => {
    registered.clear();
    render(
      <CurrentResultViewer.Provider value={true}>
        <TreeViewView controller={controller} />
      </CurrentResultViewer.Provider>
    );
    return (id: string) => {
      let answer: unknown;
      act(() => {
        answer = registered.get(id)?.(runEvent());
      });
      return answer;
    };
  };

  it('answers false with no focused field to copy, and with no rows', () => {
    mocks.selection.count = 0;
    const tree = runIn(makeController());
    expect(tree('result.copy')).toBe(false);
    cleanup();

    const empty = runIn(makeController({ flatRows: [] }));
    expect(empty('result.selectAll')).toBe(false);
  });
});

describe('TreeViewView — the focus after a MongoDB edit', () => {
  // Enter or Escape must not leave the focus on the body, where no tree key works.
  it('gives the tree the focus, on the edited row, when the edit closes', async () => {
    const controller = makeController({ editingPath: 'doc[0].name' });
    const view = render(<TreeViewView controller={controller} />);
    view.rerender(<TreeViewView controller={{ ...controller, editingPath: null }} />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(screen.getByTestId('tree-view-container'));
    expect(screen.getByTestId('tree-row-1')).toHaveAttribute('data-focused', 'true');
  });
});
