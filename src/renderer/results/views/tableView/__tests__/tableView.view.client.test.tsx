import { runEvent } from '@renderer/keybindings/runEvent';
import { CurrentResultViewer, RESULT_COMMAND_IDS } from '@renderer/results/views/resultCommands';
import type {
  ContextData,
  RowEntry,
  TableViewController
} from '@renderer/results/views/tableView/tableView.types';
import { TableViewView } from '@renderer/results/views/tableView/tableView.view';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { fakeResultActions } from '@tests/helpers/client/fakeResultActions';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface MenuItemProbe {
  id: string;
  label: string;
  disabled?: boolean;
  onClick?: () => void;
  children?: MenuItemProbe[];
}

interface MenuSectionProbe {
  id: string;
  title?: string;
  items: MenuItemProbe[];
}

interface MenuProbeProps {
  sections: MenuSectionProbe[];
  open: boolean;
  onClose: () => void;
}

interface VirtualRowProbeProps {
  index: number;
  displayIndex: number;
  document: Record<string, unknown>;
  focusedCol: number | null;
  isSelected: boolean;
  isDimmed: boolean;
  matchingCols?: Set<number>;
  matchingColsKey: string;
  onCellClick: (column: string, value: unknown) => void;
  onCellMouseDown: (displayIndex: number, colIndex: number) => void;
  onRowMouseDown: (event: React.MouseEvent, originalIndex: number, displayIndex: number) => void;
  onCellContextMenu: (event: React.MouseEvent, data: ContextData) => void;
  onRowContextMenu: (event: React.MouseEvent, data: ContextData) => void;
  onCellHover: (column: string, value: unknown, rect: DOMRect, originalIndex: number) => void;
  onCellHoverEnd: () => void;
  onCheckboxClick: (index: number) => void;
  checkboxTabStop?: boolean;
  onCheckboxFocus?: (displayIndex: number) => void;
}

interface NestedProbeProps {
  rowIndex: number;
  document?: Record<string, unknown>;
  field: string;
  value: unknown;
  searchTerm: string;
  onClose: () => void;
  resultActions?: unknown;
}

const mocks = vi.hoisted(() => ({
  contextHookCalls: 0,
  contextMenu: {
    data: null as ContextData | null,
    position: { x: 10, y: 20 },
    isOpen: false,
    open: vi.fn(),
    close: vi.fn()
  },
  headerMenu: {
    data: null as { column: string } | null,
    position: { x: 30, y: 40 },
    isOpen: false,
    open: vi.fn(),
    close: vi.fn()
  },
  selectionOptions: [] as unknown[],
  selection: {
    selected: new Set<number>(),
    count: 0,
    allOnPageSelected: false,
    canDelete: true,
    clear: vi.fn(),
    add: vi.fn(),
    toggle: vi.fn(),
    onRowGesture: vi.fn(),
    selectAllOnPage: vi.fn(),
    copySelected: vi.fn(),
    showDiff: vi.fn(),
    deleteSelected: vi.fn()
  },
  rows: [] as VirtualRowProbeProps[],
  nested: [] as NestedProbeProps[],
  menus: [] as MenuProbeProps[],
  virtualizerOptions: null as null | { count: number; estimateSize: (index: number) => number },
  virtualItems: null as null | Array<{ index: number; key: number; size: number; start: number }>,
  measure: vi.fn(),
  scrollToIndex: vi.fn(),
  /**
   * `getOffsetForIndex(i, 'auto')` is how `centreIfOffScreen` asks whether the row is already on
   * screen: the virtualizer leaves `align` as `'auto'` only when no scroll is needed. The default
   * here reports OFF screen, which is the case the navigation cares about.
   */
  getOffsetForIndex: vi.fn(() => [0, 'center'] as const),
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn()
  },
  clipboardWrite: vi.fn(() => Promise.resolve()),
  scrollColumnIntoView: vi.fn(),
  rafCallbacks: [] as FrameRequestCallback[]
}));

vi.mock('@renderer/components/menu', () => ({
  useContextMenu: () => {
    const result = mocks.contextHookCalls % 2 === 0 ? mocks.contextMenu : mocks.headerMenu;
    mocks.contextHookCalls += 1;
    return result;
  },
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
  useDocumentSelection: (options: unknown) => {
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
      `${props.count} rows selected`,
      React.createElement('button', { onClick: () => props.onSelectAll(true) }, 'Select page'),
      React.createElement('button', { onClick: props.onCopy }, 'Copy selected'),
      React.createElement('button', { onClick: props.onDiff }, 'Diff selected'),
      props.onDelete
        ? React.createElement('button', { onClick: props.onDelete }, 'Delete selected')
        : null,
      React.createElement('button', { onClick: props.onCancel }, 'Cancel selection')
    )
}));

vi.mock('@renderer/results/views/tableView/virtualRow', () => ({
  VirtualRow: (props: VirtualRowProbeProps) => {
    mocks.rows.push(props);
    return React.createElement('div', {
      'data-testid': `virtual-row-${props.displayIndex}`,
      'data-focused': props.focusedCol ?? '',
      'data-selected': props.isSelected,
      'data-dimmed': props.isDimmed
    });
  }
}));

vi.mock('@renderer/results/views/tableView/nestedDataViewer', () => ({
  NestedDataViewer: (props: NestedProbeProps) => {
    mocks.nested.push(props);
    return React.createElement('div', { 'data-testid': `nested-${props.rowIndex}` }, props.field);
  }
}));

vi.mock('@renderer/results/values/extendedJSONDisplay', () => ({
  getRawValue: (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value)),
  SyntaxHighlightedJSON: ({ value }: { value: unknown }) =>
    React.createElement('pre', { 'data-testid': 'hover-json' }, JSON.stringify(value))
}));

vi.mock('@renderer/results/views/tableView/tableView.controller', () => ({
  estimateExpandedHeight: vi.fn(() => 180),
  getCellDisplayText: (value: unknown) =>
    typeof value === 'string' ? value : JSON.stringify(value),
  isComplexValue: (value: unknown) => typeof value === 'object' && value !== null
}));

vi.mock('@renderer/results/values/searchUtils', () => ({
  scrollColumnIntoView: mocks.scrollColumnIntoView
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
    getKeys: (id: string) =>
      ({
        'result.selectAll': ['Ctrl+A'],
        'result.search': ['Ctrl+F'],
        'result.editDocument': ['Ctrl+E'],
        'result.togglePreview': ['Ctrl+I'],
        'result.copy': ['Ctrl+C']
      })[id] ?? []
  })
}));

vi.mock('@renderer/components/toast', () => ({
  useToast: () => mocks.toast
}));

vi.mock('@renderer/utils/dateDisplayFormat', () => ({
  useDateDisplayFormat: vi.fn()
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => {
    mocks.virtualizerOptions = options;
    return {
      getVirtualItems: () =>
        mocks.virtualItems ??
        Array.from({ length: options.count }, (_, index) => ({
          index,
          key: index,
          size: options.estimateSize(index),
          start: index * 26
        })),
      getTotalSize: () => options.count * 26,
      measure: mocks.measure,
      scrollToIndex: mocks.scrollToIndex,
      getOffsetForIndex: mocks.getOffsetForIndex
    };
  }
}));

/** Real result actions over fakes: the menus the view draws. */
let fake = fakeResultActions();

const VALID_ID = { $oid: '0123456789abcdef01234567' };
const DOCS = [
  { _id: VALID_ID, name: 'Alpha', meta: { score: 1 } },
  { _id: { $oid: 'abcdef0123456789abcdef01' }, name: 'Beta', meta: [1, 2] }
];

function dataEntries(docs = DOCS, startIndex = 0): RowEntry[] {
  return docs.map((doc, pageOffset) => ({
    type: 'data',
    doc,
    originalIndex: startIndex + pageOffset,
    displayIndex: startIndex + pageOffset
  }));
}

function makeController(overrides: Partial<TableViewController> = {}): TableViewController {
  const columns = ['_id', 'name', 'meta'];
  return {
    documents: DOCS,
    paginatedDocs: DOCS,
    sortedIndexedDocs: DOCS.map((doc, pageOffset) => ({ doc, pageOffset })),
    sortedDocs: DOCS,
    startIndex: 0,
    columns,
    columnWidths: new Map([
      ['_id', 220],
      ['name', 160],
      ['meta', 160]
    ]),
    setColumnWidths: vi.fn(),
    pinnedColumns: new Set(),
    pinnedLeftOffsets: new Map(),
    lastPinnedColumn: null,
    togglePinColumn: vi.fn(),
    columnOrder: columns,
    setColumnOrder: vi.fn(),
    sortState: null,
    handleSort: vi.fn(),
    setSort: vi.fn(),
    wasDraggingRef: { current: false },
    searchInput: '',
    searchTerm: '',
    showSearch: false,
    searchMode: { mode: 'none' },
    handleSearchInput: vi.fn(),
    toggleSearch: vi.fn(),
    setSearchInput: vi.fn(),
    setSearchTerm: vi.fn(),
    setShowSearch: vi.fn(),
    searchInputRef: { current: null },
    searchDebounceRef: { current: undefined },
    dimmedOriginalIndices: null,
    matchingDisplayIndices: [],
    cellMatchMap: new Map(),
    cellMatchKeys: new Map(),
    searchMatchCount: 0,
    matchesBefore: 0,
    currentSearchMatchIndex: -1,
    findMatchCol: vi.fn(() => 1),
    findPageWithMatchCb: vi.fn(() => null),
    navigateSearchMatch: vi.fn(),
    pendingSearchNavRef: { current: null },
    rowEntries: dataEntries(),
    displayToVirtualIndex: new Map([
      [0, 0],
      [1, 1]
    ]),
    displayToOriginalIndex: new Map([
      [0, 0],
      [1, 1]
    ]),
    expandedRows: new Map(),
    setExpandedRows: vi.fn(),
    expandedHeights: new Map(),
    setExpandedHeights: vi.fn(),
    toggleRowExpansion: vi.fn(),
    pageDocumentIndices: [0, 1],
    getSelectedDocs: vi.fn(() => DOCS),
    selection: {} as never,
    rowHeight: 26,
    idxWidth: 40,
    totalRowWidth: 580,
    maxDisplayIndex: 1,
    computePopoverPosition: vi.fn(() => ({ top: 10, left: 20 })),
    data: DOCS,
    isEditable: true,
    editingPath: null,
    isSmall: false,
    currentPage: 1,
    pageSize: 50,
    onValueEdit: vi.fn(),
    onEditDocument: vi.fn(),
    onPinnedColumnsChange: vi.fn(),
    totalPages: 3,
    onPageChange: vi.fn(),
    onFocusedDocChange: vi.fn(),
    onTogglePreview: vi.fn(),
    previewOpen: false,
    resultActions: fake.actions,
    resultGeneration: 'op-1',
    ...overrides
  };
}

/** Open the cell or row menu the way a right-click does, and draw it. */
function openMenu(
  view: ReturnType<typeof render>,
  controller: TableViewController,
  data: Exclude<ContextData, { type: 'background' }>
) {
  act(() =>
    data.type === 'cell'
      ? latestRow(data.rowIndex).onCellContextMenu({} as React.MouseEvent, data)
      : latestRow(data.rowIndex).onRowContextMenu({} as React.MouseEvent, data)
  );
  mocks.contextMenu.data = mocks.contextMenu.open.mock.calls.at(-1)?.[1] as ContextData;
  mocks.contextMenu.isOpen = true;
  view.rerender(<TableViewView controller={{ ...controller }} />);
}

function latestRow(displayIndex: number): VirtualRowProbeProps {
  const row = [...mocks.rows]
    .reverse()
    .find((candidate) => candidate.displayIndex === displayIndex);
  if (!row) throw new Error(`Missing row ${displayIndex}`);
  return row;
}

function flushAnimationFrame() {
  const callback = mocks.rafCallbacks.shift();
  if (callback) act(() => callback(0));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  fake = fakeResultActions({ value: DOCS });
  mocks.contextHookCalls = 0;
  mocks.contextMenu.data = null;
  mocks.contextMenu.isOpen = false;
  mocks.headerMenu.data = null;
  mocks.headerMenu.isOpen = false;
  mocks.selectionOptions = [];
  mocks.selection.selected = new Set();
  mocks.selection.count = 0;
  mocks.selection.allOnPageSelected = false;
  mocks.selection.canDelete = true;
  mocks.rows = [];
  mocks.nested = [];
  mocks.menus = [];
  mocks.virtualItems = null;
  mocks.rafCallbacks = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    mocks.rafCallbacks.push(callback);
    return mocks.rafCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.clipboardWrite }
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TableViewView', () => {
  // The result table announces its structure: rows and cells have roles, so a screen reader can say
  // which row or column it is on, how many there are, and how the table is sorted. Each assertion
  // here is a separate attribute: drop any one of them and exactly one line fails.
  // The count is every loaded row, not this page's, because a row's index is its place in every
  // row (a row on page 2 must not say `52 of 51`).
  it('counts every loaded document in aria-rowcount, on any page', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ _id: String(i), name: `n${i}` }));
    render(
      <TableViewView
        controller={makeController({ documents: many, startIndex: 50, currentPage: 2 })}
      />
    );
    const grid = screen.getByRole('grid', { name: 'Query results' });
    expect(grid).toHaveAttribute('aria-rowcount', '61');
  });

  it('exposes the table as a grid, with row, column and sort position', () => {
    const controller = makeController({ sortState: { column: 'name', direction: 'desc' } });
    render(<TableViewView controller={controller} />);

    const grid = screen.getByRole('grid', { name: 'Query results' });
    // Two data columns in the fixture plus the index gutter, and one header row plus the data.
    expect(grid).toHaveAttribute('aria-colcount', String(controller.columns.length + 1));
    expect(grid).toHaveAttribute('aria-rowcount', String(controller.documents.length + 1));

    const headerRow = within(grid).getAllByRole('row')[0]!;
    expect(headerRow).toHaveAttribute('aria-rowindex', '1');
    const nameHeader = within(headerRow).getByText('name').closest('[role="columnheader"]')!;
    expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    const idHeader = within(headerRow).getByText('_id').closest('[role="columnheader"]')!;
    expect(idHeader).toHaveAttribute('aria-sort', 'none');

    // The data rows are VirtualRow, which this file stubs out — their row/cell roles are asserted
    // in virtualRow.client.test.tsx instead.
    expect(within(grid).getByRole('rowgroup')).toBeInTheDocument();
  });

  it('one row number is the Tab stop, and a focused one takes it', () => {
    render(<TableViewView controller={makeController()} />);
    expect([latestRow(0).checkboxTabStop, latestRow(1).checkboxTabStop]).toEqual([true, false]);
    act(() => latestRow(1).onCheckboxFocus?.(1));
    expect([latestRow(0).checkboxTabStop, latestRow(1).checkboxTabStop]).toEqual([false, true]);
  });

  it('renders the empty state and wires selection, search, and row presentation', () => {
    const empty = render(
      <TableViewView controller={makeController({ documents: [], rowEntries: [] })} />
    );
    expect(screen.getByText('No tabular data to display')).toBeInTheDocument();
    empty.unmount();

    mocks.selection.count = 2;
    mocks.selection.allOnPageSelected = true;
    const debounce = setTimeout(() => {}, 100);
    const controller = makeController({
      showSearch: true,
      searchInput: 'alp',
      searchTerm: 'alp',
      searchMode: { mode: 'text', term: 'alp' },
      searchMatchCount: 2,
      matchingDisplayIndices: [0, 1],
      dimmedOriginalIndices: new Set([1]),
      cellMatchMap: new Map([[0, new Set([1])]]),
      cellMatchKeys: new Map([[0, '1']]),
      searchDebounceRef: { current: debounce }
    });
    render(<TableViewView controller={controller} />);

    expect(screen.getByTestId('selection-bar')).toHaveTextContent('2 rows selected');
    fireEvent.click(screen.getByRole('button', { name: 'Select page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Diff selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }));
    expect(mocks.selection.selectAllOnPage).toHaveBeenCalledWith(true);
    expect(mocks.selection.copySelected).toHaveBeenCalledOnce();
    expect(mocks.selection.showDiff).toHaveBeenCalledOnce();
    expect(mocks.selection.deleteSelected).toHaveBeenCalledOnce();
    expect(mocks.selection.clear).toHaveBeenCalledOnce();

    expect(latestRow(0)).toMatchObject({
      isSelected: false,
      isDimmed: false,
      matchingColsKey: '1'
    });
    expect(latestRow(0).matchingCols).toEqual(new Set([1]));
    expect(latestRow(1).isDimmed).toBe(true);

    act(() => latestRow(0).onCellMouseDown(0, 1));
    expect(controller.onFocusedDocChange).toHaveBeenLastCalledWith(DOCS[0], 0);
    expect(latestRow(0).focusedCol).toBe(1);
    expect(screen.getByText('1/2')).toBeInTheDocument();

    const search = screen.getByTestId('result-search-input');
    fireEvent.change(search, { target: { value: 'beta' } });
    expect(controller.handleSearchInput).toHaveBeenCalledWith('beta');
    fireEvent.keyDown(search, { key: 'Enter', shiftKey: true });
    act(() => vi.runOnlyPendingTimers());
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(controller.setSearchTerm).toHaveBeenCalledWith('alp');
    expect(controller.setSearchInput).toHaveBeenCalledWith('');
    expect(controller.setSearchTerm).toHaveBeenCalledWith('');
    expect(controller.setShowSearch).toHaveBeenCalledWith(false);
    // By testid rather than "the last button": the index gutter's search toggle is a real <button>,
    // so "last button" does not name it.
    fireEvent.click(screen.getByTestId('result-search-btn'));
    expect(controller.toggleSearch).toHaveBeenCalled();

    const selectionOptions = mocks.selectionOptions.at(-1) as {
      resolveRange: (from: number, to: number) => number[];
      plainClickSelects: boolean;
    };
    expect(selectionOptions.resolveRange(1, 0)).toEqual([0, 1]);
    expect(selectionOptions.resolveRange(0, 3)).toEqual([0, 1]);
    expect(selectionOptions.plainClickSelects).toBe(true);
  });

  it('handles cell focus, hover previews, expanded rows, and expanded-panel resizing', () => {
    const controller = makeController();
    const view = render(<TableViewView controller={controller} />);
    const row = latestRow(0);
    const rect = {
      top: 10,
      bottom: 30,
      left: 20,
      right: 80,
      width: 60,
      height: 20,
      x: 20,
      y: 10,
      toJSON: () => ({})
    } as DOMRect;

    act(() => row.onCellHover('meta', DOCS[0]!.meta, rect, 0));
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByTestId('hover-json')).toHaveTextContent('{"score":1}');
    expect(controller.computePopoverPosition).toHaveBeenCalledWith(rect);
    act(() => latestRow(0).onCellHoverEnd());
    expect(screen.queryByTestId('hover-json')).not.toBeInTheDocument();

    act(() => latestRow(0).onCellClick('meta', DOCS[0]!.meta));
    expect(controller.toggleRowExpansion).toHaveBeenCalledWith(0, 'meta', DOCS[0]!.meta);

    const expanded: RowEntry = {
      type: 'expanded',
      originalIndex: 0,
      column: 'meta',
      value: DOCS[0]!.meta
    };
    mocks.virtualItems = [
      { index: 0, key: 0, size: 26, start: 0 },
      { index: 1, key: 1, size: 180, start: 26 }
    ];
    const expandedController = makeController({
      rowEntries: [dataEntries()[0]!, expanded],
      expandedRows: new Map([[0, { column: 'meta', value: DOCS[0]!.meta }]]),
      expandedHeights: new Map([[0, 180]]),
      searchMode: { mode: 'text', term: 'score' }
    });
    view.rerender(<TableViewView controller={expandedController} />);

    expect(mocks.virtualizerOptions?.estimateSize(0)).toBe(26);
    expect(mocks.virtualizerOptions?.estimateSize(1)).toBe(180);
    const nested = mocks.nested.at(-1)!;
    expect(nested).toMatchObject({
      rowIndex: 0,
      document: DOCS[0],
      searchTerm: 'score',
      resultActions: fake.actions
    });
    act(() => nested.onClose());
    expect(expandedController.toggleRowExpansion).toHaveBeenCalledWith(0, 'meta', DOCS[0]!.meta);

    act(() => latestRow(0).onCellHover('meta', DOCS[0]!.meta, rect, 0));
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByTestId('hover-json')).not.toBeInTheDocument();

    const resizeHandle = document.querySelector('.tv-expand-resize-handle') as HTMLElement;
    fireEvent.mouseDown(resizeHandle, { clientY: 100 });
    expect(document.body.querySelector('[style*="ns-resize"]')).toBeInTheDocument();
    fireEvent.mouseMove(document, { clientY: 160 });
    fireEvent.mouseUp(document, { clientY: 160 });
    expect(document.body.querySelector('[style*="ns-resize"]')).not.toBeInTheDocument();
    const heightUpdater = vi
      .mocked(expandedController.setExpandedHeights)
      .mock.calls.at(-1)?.[0] as (value: Map<number, number>) => Map<number, number>;
    expect(heightUpdater(new Map()).get(0)).toBe(240);
  });

  it('navigates search matches locally, across pages, by wrapping, and after a page change', () => {
    const findPage = vi.fn(() => null as number | null);
    const pendingRef = { current: null as 'next' | 'prev' | null };
    const controller = makeController({
      showSearch: true,
      searchInput: 'a',
      searchTerm: 'a',
      searchMode: { mode: 'text', term: 'a' },
      searchMatchCount: 2,
      matchingDisplayIndices: [0, 1],
      findPageWithMatchCb: findPage,
      pendingSearchNavRef: pendingRef
    });
    const view = render(<TableViewView controller={controller} />);

    fireEvent.click(screen.getByTitle('Next match (Enter)'));
    expect(latestRow(0).focusedCol).toBe(1);
    fireEvent.click(screen.getByTitle('Next match (Enter)'));
    expect(latestRow(1).focusedCol).toBe(1);

    findPage.mockReturnValueOnce(2);
    fireEvent.click(screen.getByTitle('Next match (Enter)'));
    expect(pendingRef.current).toBe('next');
    expect(controller.onPageChange).toHaveBeenCalledWith(2);

    pendingRef.current = null;
    fireEvent.click(screen.getByTitle('Previous match (Shift+Enter)'));
    expect(latestRow(0).focusedCol).toBe(1);
    fireEvent.click(screen.getByTitle('Previous match (Shift+Enter)'));
    expect(latestRow(1).focusedCol).toBe(1);

    pendingRef.current = 'next';
    view.rerender(<TableViewView controller={{ ...controller, matchingDisplayIndices: [1] }} />);
    flushAnimationFrame();
    expect(pendingRef.current).toBeNull();
    expect(mocks.scrollToIndex).toHaveBeenCalledWith(1, { align: 'center' });
    expect(mocks.scrollColumnIntoView).toHaveBeenCalled();

    view.rerender(
      <TableViewView
        controller={{
          ...controller,
          searchMode: { mode: 'none' },
          matchingDisplayIndices: [],
          searchMatchCount: 0,
          pendingSearchNavRef: { current: 'prev' }
        }}
      />
    );
    expect(screen.queryByTitle('Next match (Enter)')).not.toBeInTheDocument();
  });

  // The bar counts every page, and the focused match's place counts the pages before.
  it("says which match of every page's matches is focused", () => {
    const controller = makeController({
      showSearch: true,
      searchInput: 'a',
      searchTerm: 'a',
      searchMode: { mode: 'text', term: 'a' },
      searchMatchCount: 7,
      matchesBefore: 4,
      matchingDisplayIndices: [0, 1]
    });
    render(<TableViewView controller={controller} />);
    expect(screen.getByText('0/7')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Next match (Enter)'));
    expect(screen.getByText('5/7')).toBeInTheDocument();
  });

  it('handles local keyboard shortcuts, navigation, editing, expansion, and clipboard outcomes', async () => {
    const controller = makeController({ showSearch: true });
    const view = render(<TableViewView controller={controller} />);
    const container = screen.getByTestId('table-view-container');

    fireEvent.keyDown(screen.getByTestId('result-search-input'), { key: 'a', ctrlKey: true });
    expect(mocks.selection.selectAllOnPage).not.toHaveBeenCalled();

    fireEvent.keyDown(container, { key: 'e', ctrlKey: true });
    expect(mocks.toast.info).toHaveBeenCalledWith('Focus a row first (arrow keys or click)');
    fireEvent.keyDown(container, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(container, { key: 'f', ctrlKey: true });
    fireEvent.keyDown(container, { key: 'i', ctrlKey: true });
    expect(mocks.selection.selectAllOnPage).toHaveBeenCalledWith(true);
    expect(controller.setShowSearch).toHaveBeenCalledWith(true);
    expect(controller.onTogglePreview).toHaveBeenCalledOnce();

    fireEvent.keyDown(container, { key: 'ArrowDown' });
    expect(latestRow(0).focusedCol).toBe(0);
    fireEvent.keyDown(container, { key: 'ArrowRight' });
    fireEvent.keyDown(container, { key: 'Enter' });
    expect(controller.onValueEdit).toHaveBeenCalledWith('doc[0].name', 'Alpha');

    act(() => latestRow(0).onCellMouseDown(0, 2));
    fireEvent.keyDown(container, { key: ' ' });
    expect(controller.toggleRowExpansion).toHaveBeenCalledWith(0, 'meta', DOCS[0]!.meta);

    act(() => latestRow(0).onCellMouseDown(0, 1));
    fireEvent.keyDown(container, { key: 'e', ctrlKey: true });
    expect(controller.onEditDocument).toHaveBeenCalledWith(0, DOCS[0]);

    // Copy Value, as the cell's menu runs it.
    fireEvent.keyDown(container, { key: 'c', ctrlKey: true });
    await act(async () => Promise.resolve());
    expect(fake.copies).toEqual([{ text: 'Alpha', success: 'Value copied to clipboard' }]);

    mocks.selection.count = 1;
    view.rerender(<TableViewView controller={{ ...controller }} />);
    fireEvent.keyDown(screen.getByTestId('table-view-container'), { key: 'c', ctrlKey: true });
    expect(mocks.selection.copySelected).toHaveBeenCalled();

    mocks.selection.count = 0;
    view.rerender(<TableViewView controller={{ ...controller }} />);
    const root = screen.getByTestId('table-view-container');
    for (const event of [
      { key: 'ArrowUp', shiftKey: true },
      { key: 'ArrowDown', shiftKey: true },
      { key: 'ArrowLeft' },
      { key: 'ArrowRight' },
      { key: 'Tab' },
      { key: 'Tab', shiftKey: true },
      { key: 'Home', ctrlKey: true },
      { key: 'End', ctrlKey: true }
    ]) {
      fireEvent.keyDown(root, event);
    }
    expect(mocks.scrollToIndex).toHaveBeenCalled();
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(mocks.selection.clear).toHaveBeenCalled();

    view.rerender(<TableViewView controller={{ ...controller, columns: [] }} />);
    fireEvent.keyDown(screen.getByTestId('table-view-container'), { key: 'ArrowDown' });
  });

  it('gives the bulk menu from a row a memoized draw kept the handler of', () => {
    // The row of the first selected document was last drawn when it alone was selected; the
    // rows' memo compares no callback, so its handler is the one of that draw. The documents
    // come by index, so a menu given the clicked row's alone fails.
    const controller = makeController({
      getSelectedDocs: vi.fn((selected: ReadonlySet<number>) => [...selected].map((i) => DOCS[i]!))
    });
    mocks.selection = { ...mocks.selection, count: 1, selected: new Set([0]) };
    const view = render(<TableViewView controller={controller} />);
    const firstDrawn = latestRow(0).onRowContextMenu;

    mocks.selection = { ...mocks.selection, count: 2, selected: new Set([0, 1]) };
    view.rerender(<TableViewView controller={{ ...controller }} />);
    act(() => firstDrawn({} as React.MouseEvent, { type: 'row', rowIndex: 0, document: DOCS[0]! }));

    expect(mocks.contextMenu.open.mock.calls.at(-1)?.[1]).toMatchObject({
      target: { kind: 'bulk', documents: DOCS }
    });
  });

  it('draws cell, row, bulk, and header menus from the result actions', async () => {
    const controller = makeController();
    const cellData: ContextData = {
      type: 'cell',
      column: 'name',
      value: 'Alpha',
      rowIndex: 0,
      document: DOCS[0]!
    };
    const view = render(<TableViewView controller={controller} />);
    openMenu(view, controller, cellData);

    // The view captured the target when the menu opened: the generation, the row, the cell.
    expect(mocks.contextMenu.data?.target).toMatchObject({
      kind: 'cell',
      generation: 'op-1',
      row: { index: 0, document: DOCS[0] },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Alpha' }
    });
    for (const label of [
      'Edit Value',
      'Filter by This Value',
      'This Document',
      'All Documents',
      'Copy Value',
      'Copy Column Name',
      'Copy Document',
      'Select Row',
      'Clone Document',
      'Edit Document',
      'Delete Document'
    ]) {
      fireEvent.click(screen.getByRole('button', { name: label }));
    }
    await act(async () => Promise.resolve());
    expect(fake.handlers.handleValueEdit).toHaveBeenCalledWith('doc[0].name', 'Alpha');
    expect(fake.handlers.handleFilterByValue).toHaveBeenCalledWith('name', 'Alpha');
    expect(fake.handlers.handleUnsetField).toHaveBeenCalledWith(DOCS[0], 'name');
    expect(fake.handlers.handleUnsetFieldAll).toHaveBeenCalledWith('name');
    expect(fake.copies.map((copy) => copy.text)).toEqual([
      'Alpha',
      'name',
      JSON.stringify(DOCS[0], null, 2)
    ]);
    expect(fake.selection.selected.peek().has(0)).toBe(true);
    expect(fake.handlers.handleCloneDocument).toHaveBeenCalledWith(0, DOCS[0]);
    expect(fake.handlers.handleEditDocument).toHaveBeenCalledWith(0, DOCS[0]);
    expect(fake.handlers.handleDeleteDocument).toHaveBeenCalledWith(0, DOCS[0]);

    fake.selection.clear();
    openMenu(view, controller, { ...cellData, column: 'meta', value: DOCS[0]!.meta });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Field in New Tab' }));
    expect(fake.handlers.handleEditField).toHaveBeenCalledWith(DOCS[0], 'meta', DOCS[0]!.meta);

    // The row menu lists Insert Document once.
    openMenu(view, controller, { type: 'row', rowIndex: 1, document: DOCS[1]! });
    expect(screen.getAllByRole('button', { name: 'Insert Document' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Insert Document' }));
    expect(fake.handlers.handleInsertDocument).toHaveBeenCalledWith(1, DOCS[1]);

    // Inside a selection of several rows, the menu acts on the selection.
    mocks.selection = { ...mocks.selection, count: 2, selected: new Set([0, 1]) };
    view.rerender(<TableViewView controller={{ ...controller }} />);
    openMenu(view, controller, cellData);
    expect(mocks.contextMenu.data?.target).toMatchObject({ kind: 'bulk', documents: DOCS });
    fireEvent.click(screen.getByRole('button', { name: 'Copy 2 Documents' }));
    expect(fake.copies.at(-1)?.success).toBe('Copied 2 documents');

    // Outside a non-empty selection, the clicked row becomes the selection.
    mocks.selection = { ...mocks.selection, count: 1, selected: new Set([0]) };
    fake.selection.replace([0]);
    view.rerender(<TableViewView controller={{ ...controller }} />);
    openMenu(view, controller, { type: 'row', rowIndex: 1, document: DOCS[1]! });
    expect([...fake.selection.selected.peek()]).toEqual([1]);
    expect(mocks.selection.clear).not.toHaveBeenCalled();

    mocks.contextMenu.isOpen = false;
    mocks.headerMenu.data = { column: 'name' };
    mocks.headerMenu.isOpen = true;
    view.rerender(<TableViewView controller={{ ...controller }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pin Column' }));
    expect(controller.togglePinColumn).toHaveBeenCalledWith('name');
  });

  it("a right-click on the grid's empty place opens the result's menu with its export", () => {
    const controller = makeController();
    const view = render(<TableViewView controller={controller} />);
    fireEvent.contextMenu(screen.getByTestId('table-scroll'));
    expect(mocks.contextMenu.open.mock.calls.at(-1)?.[1]).toMatchObject({
      type: 'background',
      target: { kind: 'background', generation: 'op-1' }
    });
    mocks.contextMenu.data = mocks.contextMenu.open.mock.calls.at(-1)?.[1] as ContextData;
    mocks.contextMenu.isOpen = true;
    view.rerender(<TableViewView controller={{ ...controller }} />);
    const rows = mocks.menus
      .findLast((menu) => menu.open)!
      .sections.flatMap((section) => section.items);
    // The fake has no export menu: the row is there, off with its reason.
    expect(rows.map((row) => [row.label, row.disabled])).toEqual([['Export Loaded Results', true]]);
  });

  it("the header menu copies the column's name and sorts the loaded rows", async () => {
    const controller = makeController({ sortState: { column: 'name', direction: 'asc' } });
    mocks.headerMenu.data = { column: 'name' };
    mocks.headerMenu.isOpen = true;
    render(<TableViewView controller={controller} />);
    const sections = mocks.menus.findLast((menu) => menu.open)!.sections;
    expect(sections.map((section) => section.title)).toContain('Loaded rows');
    fireEvent.click(screen.getByRole('button', { name: 'Copy Column Name' }));
    await act(async () => Promise.resolve());
    expect(fake.copies.at(-1)).toEqual({
      text: 'name',
      success: 'Column name copied to clipboard'
    });
    // The rows are sorted ascending by this column: that row says so, and the others sort.
    expect(
      sections.flatMap((section) => section.items).find((item) => item.label === 'Sort Ascending')
    ).toMatchObject({ disabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Sort Descending' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear Sort' }));
    expect(vi.mocked(controller.setSort).mock.calls).toEqual([
      ['name', 'desc'],
      ['name', null]
    ]);
  });

  it('closes an open menu when a new result lands', () => {
    const controller = makeController();
    const view = render(<TableViewView controller={controller} />);
    mocks.contextMenu.close.mockClear();
    view.rerender(<TableViewView controller={{ ...controller, resultGeneration: 'op-2' }} />);
    expect(mocks.contextMenu.close).toHaveBeenCalledOnce();
  });

  it('supports header sorting, resizing, reordering, pin styling, and scroll shadows', () => {
    const setColumnWidths = vi.fn();
    const setColumnOrder = vi.fn();
    const controller = makeController({
      sortState: { column: 'name', direction: 'desc' },
      pinnedColumns: new Set(['_id']),
      pinnedLeftOffsets: new Map([['_id', 40]]),
      lastPinnedColumn: '_id',
      setColumnWidths,
      setColumnOrder
    });
    const view = render(<TableViewView controller={controller} />);
    const nameHeader = screen.getByText('name').closest('.tv-header-cell') as HTMLElement;
    const idHeader = screen.getByText('_id').closest('.tv-header-cell') as HTMLElement;
    expect(idHeader).toHaveClass('tv-header-cell--sticky', 'tv-frozen-shadow');
    // Sorting is a <button> inside the columnheader, not an onClick on the cell: the cell still
    // owns drag-to-reorder and the resize handle, and the sort is reachable from the keyboard.
    fireEvent.click(within(nameHeader).getByRole('button', { name: 'name' }));
    fireEvent.contextMenu(nameHeader);
    expect(controller.handleSort).toHaveBeenCalledWith('name');
    expect(mocks.headerMenu.open).toHaveBeenCalledWith(expect.anything(), { column: 'name' });

    const resize = nameHeader.querySelector('.tv-resize-handle') as HTMLElement;
    fireEvent.mouseDown(resize, { clientX: 100 });
    expect(resize).toHaveClass('tv-resize-handle--active');
    fireEvent.mouseMove(document, { clientX: 40 });
    fireEvent.mouseUp(document);
    expect(resize).not.toHaveClass('tv-resize-handle--active');
    const resizeUpdater = setColumnWidths.mock.calls.at(-1)?.[0] as (
      value: Map<string, number>
    ) => Map<string, number>;
    expect(resizeUpdater(new Map([['name', 160]])).get('name')).toBe(100);

    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValueOnce(null)
      .mockReturnValue({
        font: '',
        measureText: (text: string) => ({ width: text.length * 10 })
      } as never);
    fireEvent.doubleClick(resize);
    expect(getContext).toHaveBeenCalledOnce();
    fireEvent.doubleClick(resize);
    const fitUpdater = setColumnWidths.mock.calls.at(-1)?.[0] as (
      value: Map<string, number>
    ) => Map<string, number>;
    expect(fitUpdater(new Map()).get('name')).toBeGreaterThanOrEqual(60);
    fireEvent.click(resize);

    Object.defineProperty(nameHeader, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 200, right: 300, width: 100 })
    });
    fireEvent.mouseDown(idHeader, { clientX: 0 });
    fireEvent.mouseMove(document, { clientX: 2 });
    fireEvent.mouseUp(document);
    expect(controller.wasDraggingRef.current).toBe(false);

    const unpinnedSource = screen.getByText('meta').closest('.tv-header-cell') as HTMLElement;
    fireEvent.mouseDown(unpinnedSource, { clientX: 0 });
    fireEvent.mouseMove(document, { clientX: 220 });
    fireEvent.mouseUp(document);
    const orderUpdater = setColumnOrder.mock.calls.at(-1)?.[0] as (
      value: string[] | null
    ) => string[] | null;
    expect(orderUpdater(['_id', 'name', 'meta'])).toEqual(['_id', 'meta', 'name']);
    act(() => vi.runOnlyPendingTimers());
    expect(controller.wasDraggingRef.current).toBe(false);

    const scroll = view.container.querySelector('.overflow-auto') as HTMLElement;
    const shadow = view.container.querySelector('.pointer-events-none') as HTMLElement;
    const header = view.container.querySelector('.tv-header') as HTMLElement;
    Object.defineProperties(scroll, {
      scrollLeft: { configurable: true, writable: true, value: 20 },
      scrollTop: { configurable: true, writable: true, value: 10 },
      scrollWidth: { configurable: true, value: 1000 },
      clientWidth: { configurable: true, value: 400 }
    });
    fireEvent.scroll(scroll);
    flushAnimationFrame();
    expect(shadow).toHaveClass('tv-scroll-shadow--both');
    expect(header).toHaveClass('tv-header--scrolled');

    Object.defineProperty(scroll, 'scrollLeft', { configurable: true, writable: true, value: 700 });
    fireEvent.scroll(scroll);
    flushAnimationFrame();
    expect(shadow).toHaveClass('tv-scroll-shadow--left');
  });
});

describe('TableViewView — the palette runs the result commands', () => {
  it('registers the five only in the current tab, and a run acts on this table', () => {
    registered.clear();
    const controller = makeController();
    const outside = render(<TableViewView controller={controller} />);
    expect(registered.size).toBe(0);
    outside.unmount();

    render(
      <CurrentResultViewer.Provider value={true}>
        <TableViewView controller={controller} />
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
    expect(controller.setShowSearch).toHaveBeenCalledWith(true);
    expect(run('result.togglePreview')).toBe(true);
    expect(controller.onTogglePreview).toHaveBeenCalledOnce();
    // No selection and no focused cell: nothing to copy, and the palette says so.
    mocks.selection.count = 0;
    expect(run('result.copy')).toBe(false);
    expect(run('result.editDocument')).toBe(true);
    expect(mocks.toast.info).toHaveBeenCalledWith('Focus a row first (arrow keys or click)');
    expect(controller.onEditDocument).not.toHaveBeenCalled();

    // A key press goes to the table's own key handler instead.
    expect(registered.get('result.selectAll')?.(new KeyboardEvent('keydown'))).toBe(false);
  });
});

describe('TableViewView — a result command with nothing to act on', () => {
  const runIn = (controller: TableViewController) => {
    registered.clear();
    render(
      <CurrentResultViewer.Provider value={true}>
        <TableViewView controller={controller} />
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

  it('answers false with no preview drawer, and with no columns', () => {
    const noDrawer = runIn(makeController({ onTogglePreview: undefined }));
    expect(noDrawer('result.togglePreview')).toBe(false);
    cleanup();

    const empty = runIn(makeController({ columns: [] }));
    expect(empty('result.selectAll')).toBe(false);
    expect(mocks.selection.selectAllOnPage).not.toHaveBeenCalled();
  });

  it('leaves Mod+C to the browser when nothing is selected or focused', () => {
    mocks.selection.count = 0;
    render(<TableViewView controller={makeController()} />);
    const grid = screen.getAllByRole('grid')[0]!;

    const notPrevented = fireEvent.keyDown(grid, { key: 'c', ctrlKey: true });

    expect(notPrevented).toBe(true);
  });
});

describe('TableViewView — the focus after a MongoDB edit', () => {
  // Enter or Escape must not leave the focus on the body, where no grid key works.
  it('gives the grid the focus, on the edited cell, when the edit closes', () => {
    const controller = makeController({ editingPath: 'doc[1].name' });
    const view = render(<TableViewView controller={controller} />);
    view.rerender(<TableViewView controller={{ ...controller, editingPath: null }} />);
    act(() => vi.advanceTimersByTime(0));
    expect(document.activeElement).toBe(view.container.querySelector('[data-kb-context="table"]'));
    expect(latestRow(1).focusedCol).toBe(1);
  });
});
