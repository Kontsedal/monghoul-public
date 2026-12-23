/**
 * A **bridge** test: the real `TableView` rendered through the real `useTableViewBridge`,
 * `createAppRoot` and `useSession`: the only place the bridge's memo-dep seams and input pushes
 * break loudly. The full memo-dep enumeration and solo-mover taxonomy live in
 * `tableView.bridge.ts`; this file owns the reactivity gates.
 *
 * The view's virtualizer and its context-bound machinery are stubbed so the file tests the
 * BRIDGE's own seams in isolation. `VirtualRow` becomes a prop-echoing stub, `useVirtualizer`
 * renders every row, and `useDocumentSelection`, `useToast` and `useKeybindings` (all
 * provider-bound and throwing) are stubbed. `deps.searchWorker` is the REAL service, which in the
 * test env (no `Worker`) never replies, so the synchronous `deepMatchesSearch` fallback drives
 * matching (the same path the TreeView bridge test relies on).
 *
 * Gates:
 * - **Push seam `data`** (layout): an empty to non-empty data push renders rows. Red with the
 *   `setData` layout push deleted.
 * - **Push seam `currentPage`** (layout, PRE-PAINT reset): a page change clears search (flag
 *   unset). Red with the `setCurrentPage` layout push deleted.
 * - **Push seam `onTableConfigChange`** (passive): a sort and a 500ms settle call the pushed
 *   persist command. Red with the `setOnTableConfigChange` push deleted.
 * - **Solo `searchInput`**: a keystroke echoes into the controlled input alone. Red dropped.
 * - **Solo `showSearch`**: toggling reveals the search bar alone. Red dropped.
 * - **Debounce settle and searchIndex integration**: a settled term dims non-matching rows via
 *   the synchronous fallback. Carried by `searchMode`/`dimmedOriginalIndices`.
 * - **Callback identity**: every command is stable across a re-render, so `VirtualRow`'s
 *   callback-omitting comparator never holds a broken closure.
 * - **Push phase and the shared-ref ordering (source scan)**: the render-time pushes are
 *   `useLayoutEffect`, the handler-only pushes `useEffect`, and `setSearchNavPending` is pushed
 *   IMMEDIATELY BEFORE `setCurrentPage` (so the nav flag lands before the reset transition).
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type StubRowProps = { index: number; displayIndex: number; isDimmed?: boolean };

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, i) => ({ index: i, key: i, size: 26, start: i * 26 })),
    getTotalSize: () => opts.count * 26,
    scrollToIndex: () => {},
    getOffsetForIndex: () => [0, 'auto'] as const,
    measure: () => {}
  })
}));

vi.mock('@renderer/results/views/tableView/virtualRow', () => ({
  VirtualRow: ({ index, displayIndex, isDimmed }: StubRowProps) => (
    <div
      data-testid="virtual-row"
      data-index={index}
      data-display={displayIndex}
      data-dimmed={isDimmed ? 'true' : 'false'}
    />
  )
}));

vi.mock('@renderer/results/hooks/useDocumentSelection', () => ({
  useDocumentSelection: () => ({
    selected: new Set<number>(),
    count: 0,
    allOnPageSelected: false,
    canDelete: false,
    clear: () => {},
    add: () => {},
    toggle: () => {},
    selectAllOnPage: () => {},
    onRowGesture: () => false,
    copySelected: () => {},
    deleteSelected: async () => {},
    showDiff: () => {}
  })
}));

vi.mock('@renderer/components/toast', async (orig) => ({
  ...(await orig<typeof import('@renderer/components/toast')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() })
}));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [] as string[], registerCommand: () => () => {} })
}));

import { TableView } from '@renderer/results/views/tableView/index';
import { useTableViewBridge } from '@renderer/results/views/tableView/tableView.bridge';
import { tableViewController } from '@renderer/results/views/tableView/tableView.controller';
import { useSession } from '@tests/helpers/client/useSession';

/**
 * The mount point takes its `api` as a prop; in the app `resultViewerController`'s `views`
 * collection owns the member and the hub's view hands it down. This harness stands in for that
 * owner with a session of its own (the `resultViewer.bridge.client.test.tsx` shape), seeding what the
 * collection factory peeks. The gate is the same: a real bridge over a real controller under a
 * real root.
 */
function TableViewHarness(props: TableViewProps) {
  const api = useSession(tableViewController, {
    data: props.data,
    currentPage: props.currentPage ?? 1,
    pageSize: props.pageSize ?? 50,
    isSmall: props.isSmall ?? false,
    initialPinnedColumns: props.initialPinnedColumns,
    initialTableConfig: props.initialTableConfig
  });
  return <TableView api={api} {...props} />;
}

import type { TableViewProps } from '@renderer/results/views/tableView/tableView.types';
import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';

const SIX_DOCS = [0, 1, 2, 3, 4, 5].map((i) => ({
  _id: { $oid: String(i) },
  name: `alpha${i}`
}));

function rowCount() {
  return screen.queryAllByTestId('virtual-row').length;
}

async function renderTable(props: Partial<TableViewProps> & { data: unknown }) {
  const harness = testHarness();
  const view = render(<TableViewHarness {...(props as TableViewProps)} />, {
    wrapper: harness.wrapper
  });
  await act(async () => {}); // build the controller + fire the input pushes
  return { view, harness };
}

beforeEach(() => {
  vi.useFakeTimers();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TableView bridge — the data push (layout)', () => {
  it('renders rows only once non-empty data is pushed', async () => {
    // Red with the `setData` layout push deleted: the controller keeps its empty seed and the
    // empty-state placeholder never gives way to rows.
    const { view } = await renderTable({ data: [] });
    expect(rowCount()).toBe(0);
    expect(screen.queryByText('No tabular data to display')).not.toBeNull();

    await act(async () => {
      view.rerender(<TableViewHarness data={SIX_DOCS} />);
    });
    expect(rowCount()).toBeGreaterThan(0);
  });
});

describe('TableView bridge — the currentPage push (layout, pre-paint reset)', () => {
  it('clears search on a user page change (nav flag unset)', async () => {
    // Red with the `setCurrentPage` layout push deleted: stays on page 1, search intact.
    const { view } = await renderTable({ data: SIX_DOCS, pageSize: 3, currentPage: 1 });

    fireEvent.click(screen.getByTestId('result-search-btn'));
    fireEvent.change(screen.getByTestId('result-search-input'), { target: { value: 'alpha' } });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.queryByTestId('result-search-input')).not.toBeNull();

    await act(async () => {
      view.rerender(<TableViewHarness data={SIX_DOCS} pageSize={3} currentPage={2} />);
    });

    // A user page change (flag unset) clears search — the bar is gone.
    expect(screen.queryByTestId('result-search-input')).toBeNull();
  });
});

describe('TableView bridge — the onTableConfigChange push (passive)', () => {
  it('a sort persists the table config after 500ms', async () => {
    // Red with `setOnTableConfigChange` deleted: the persist never lands.
    const onTableConfigChange = vi.fn();
    await renderTable({ data: SIX_DOCS, onTableConfigChange });

    fireEvent.click(screen.getByText('name')); // sort by the 'name' column header
    expect(onTableConfigChange).not.toHaveBeenCalled(); // still debouncing

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(onTableConfigChange).toHaveBeenCalledTimes(1);
    expect(onTableConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ sortColumn: 'name', sortDirection: 'asc' })
    );
  });
});

describe('TableView bridge — the search solos', () => {
  it('showSearch solo: toggling reveals the search bar', async () => {
    // Red with `showSearch` dropped from the memo deps: the bar never appears.
    await renderTable({ data: SIX_DOCS });
    expect(screen.queryByTestId('result-search-input')).toBeNull();

    fireEvent.click(screen.getByTestId('result-search-btn'));
    expect(screen.queryByTestId('result-search-input')).not.toBeNull();
  });

  it('searchInput solo: a keystroke echoes into the controlled input', async () => {
    // Red with `searchInput` dropped: the controlled input freezes at '' (searchTerm and the
    // match cluster LAG behind the 250ms debounce, so nothing else moves on the keystroke).
    await renderTable({ data: SIX_DOCS });
    fireEvent.click(screen.getByTestId('result-search-btn'));

    const input = screen.getByTestId('result-search-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'xyz' } });
    expect(input.value).toBe('xyz');
  });

  it('debounce settle + searchIndex integration: a settled term dims non-matching rows', async () => {
    // The worker never replies in the test env → undefined-while-building → the synchronous
    // fallback drives dimming. After the 250ms settle, non-matching rows are dimmed.
    await renderTable({ data: SIX_DOCS });
    fireEvent.click(screen.getByTestId('result-search-btn'));
    fireEvent.change(screen.getByTestId('result-search-input'), { target: { value: 'alpha1' } });

    // Before the settle: nothing dimmed (searchMode still 'none').
    expect(screen.queryAllByTestId('virtual-row').some((r) => r.dataset['dimmed'] === 'true')).toBe(
      false
    );

    await act(async () => {
      vi.advanceTimersByTime(250);
    });

    const rows = screen.queryAllByTestId('virtual-row');
    // The 'alpha1' row is NOT dimmed; the other five ARE.
    expect(rows.some((r) => r.dataset['dimmed'] === 'true')).toBe(true);
    expect(rows.some((r) => r.dataset['dimmed'] === 'false')).toBe(true);
  });
});

describe('TableView bridge — Enter in the find bar', () => {
  it('Enter less than 250 ms after the last key searches and goes to the first match', async () => {
    await renderTable({ data: SIX_DOCS });
    fireEvent.click(screen.getByTestId('result-search-btn'));
    const input = screen.getByTestId('result-search-input');
    fireEvent.change(input, { target: { value: 'alpha1' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.getByText('1/1')).toBeInTheDocument();
  });
});

/**
 * `VirtualRow`'s hand-written comparator OMITS every callback prop, so a row holds its OLD
 * callback references and never re-renders when a callback's identity moves. That is only safe
 * because the bridge hands out IDENTITY-STABLE commands (each `useCallback` over the stable
 * `api`). This pins that directly: across a re-render (a benign prop change), every command's
 * identity is unchanged. Inlining any command (dropping its `useCallback`) churns the identity and
 * fails this test. `use(signal)` needs no provider, so the bridge is driven with a
 * `createTestController` api directly.
 */
describe('TableView bridge — callback identity is stable (comparator-safe)', () => {
  it('hands out identity-stable commands across re-renders', () => {
    const searchWorker = { build: () => () => {} };
    const c = createTestController(tableViewController, {
      deps: { searchWorker, pendingWrites: createPendingWrites() } as never,
      props: { data: SIX_DOCS, currentPage: 1, pageSize: 50, isSmall: false }
    });

    const { result, rerender } = renderHook(
      ({ p }: { p: TableViewProps }) => useTableViewBridge(c.api, p),
      { initialProps: { p: { data: SIX_DOCS, currentPage: 1 } as TableViewProps } }
    );
    const first = result.current;

    // A benign prop change forces a bridge re-render.
    rerender({ p: { data: SIX_DOCS, currentPage: 1, previewOpen: true } as TableViewProps });
    const second = result.current;

    const commandKeys = [
      'togglePinColumn',
      'handleSort',
      'toggleRowExpansion',
      'handleSearchInput',
      'toggleSearch',
      'setSearchInput',
      'setSearchTerm',
      'setShowSearch',
      'setColumnWidths',
      'setColumnOrder',
      'setExpandedRows',
      'setExpandedHeights',
      'findMatchCol',
      'findPageWithMatchCb',
      'getSelectedDocs',
      'navigateSearchMatch'
    ] as const;
    for (const key of commandKeys) {
      expect(second[key], `command ${key} must keep identity`).toBe(first[key]);
    }
    // Refs cross the contract with stable identity too.
    expect(second.wasDraggingRef).toBe(first.wasDraggingRef);
    expect(second.searchInputRef).toBe(first.searchInputRef);
    expect(second.pendingSearchNavRef).toBe(first.pendingSearchNavRef);

    c.dispose();
  });
});

/**
 * The view's `useEffect(() => virtualizer.measure(), [expandedHeights, virtualizer])` only re-runs
 * on a panel resize if `expandedHeights` reaches the view, i.e. if the bridge memo RE-MINTS when
 * it changes. `expandedHeights` is a CONDITIONAL solo (nothing else in the memo depends on it;
 * only the virtualizer reads it), and the real panel-resize drag can't be driven through the
 * stubbed virtualizer, so the gate is pinned at the bridge directly: `setExpandedHeights` must
 * produce a NEW controller object carrying the new heights. Red with `expandedHeights` dropped
 * from the memo deps: the memo returns its cached object with stale heights.
 */
describe('TableView bridge — expandedHeights re-mints the controller object', () => {
  it('a setExpandedHeights produces a fresh object with the new heights', () => {
    const searchWorker = { build: () => () => {} };
    const c = createTestController(tableViewController, {
      deps: { searchWorker, pendingWrites: createPendingWrites() } as never,
      props: { data: SIX_DOCS, currentPage: 1, pageSize: 50, isSmall: false }
    });
    const { result } = renderHook(() =>
      useTableViewBridge(c.api, { data: SIX_DOCS } as TableViewProps)
    );
    const before = result.current;
    expect(before.expandedHeights.get(0)).toBeUndefined();

    act(() => {
      c.api.setExpandedHeights((prev) => {
        const next = new Map(prev);
        next.set(0, 300);
        return next;
      });
    });

    const after = result.current;
    expect(after).not.toBe(before); // memo re-minted → the view re-renders → measure() re-runs
    expect(after.expandedHeights.get(0)).toBe(300);
    c.dispose();
  });
});

/**
 * `data`/`currentPage`/`pageSize`/`isSmall` feed render-time `rowEntries`/`columns`/layout values
 * and the pre-paint reset transition; the four handler-only pushes are passive. RTL cannot
 * observe paint (`act` flushes both phases in one tick), so the phase is pinned white-box by a
 * scan of the source. The scan ALSO pins the shared-ref ordering: `setSearchNavPending` must be
 * pushed IMMEDIATELY BEFORE `setCurrentPage` so the nav flag is in place when the reset
 * transition re-runs synchronously.
 */
describe('TableView bridge — what lands before paint', () => {
  it('registers each push in the phase its consumer needs', () => {
    const source = readRendererFile('results/views/tableView/tableView.bridge.ts');
    const phaseOf = (setter: string) => pushPhaseOf(source, `api.${setter}(`);

    for (const setter of [
      'setData',
      'setCurrentPage',
      'setPageSize',
      'setIsSmall',
      'setSearchNavPending'
    ]) {
      expect(phaseOf(setter), `${setter} must be pushed before paint`).toBe('layout');
    }
    for (const setter of [
      'setTotalPages',
      'setOnPageChange',
      'setOnPinnedColumnsChange',
      'setOnTableConfigChange'
    ]) {
      expect(phaseOf(setter), `${setter} is handler-only, so passive`).toBe('passive');
    }
  });

  it('pushes the nav flag immediately before currentPage (the shared-ref seam ordering)', () => {
    const source = readRendererFile('results/views/tableView/tableView.bridge.ts');
    const navAt = source.code.indexOf('api.setSearchNavPending(');
    const pageAt = source.code.indexOf('api.setCurrentPage(');
    expect(navAt).toBeGreaterThan(-1);
    expect(pageAt).toBeGreaterThan(-1);
    expect(navAt).toBeLessThan(pageAt);
  });
});
