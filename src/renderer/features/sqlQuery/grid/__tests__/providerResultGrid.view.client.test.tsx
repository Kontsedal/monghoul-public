import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { installMenuKey } from '@renderer/components/menu/menuKey';
import { sqlCellRuns } from '@renderer/features/sqlQuery/grid/providerCell';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import {
  ProviderPagination,
  ProviderRawView
} from '@renderer/features/sqlQuery/resultArea/providerResultParts';
import { ProviderRowPreview } from '@renderer/features/sqlQuery/resultArea/providerRowPreview';
import { HEADER_DETAIL_ATTR } from '@renderer/results/views/tableView/columnAutoFit';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The PostgreSQL result grid, which is the MongoDB table's grid: headers with name, type and the
 * ordinal of a repeated name; NULL, empty text, the text `null` and a cut value drawn apart; the
 * sort of the loaded rows; the find bar that marks and dims; local pages; the inspector on a
 * double-click, F2 and Enter; row selection by the row number; the raw view; an empty result
 * keeps its headers.
 */

vi.mock('@renderer/primitives/display/jsonViewer', () => ({
  JSONViewer: ({ value }: { value: string }) => <pre data-testid="json-viewer">{value}</pre>
}));
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({
    getKeys: (id: string) =>
      ({
        'result.selectAll': ['ctrl+KeyA'],
        'result.search': ['ctrl+KeyF'],
        'result.copy': ['ctrl+KeyC'],
        'result.togglePreview': ['ctrl+KeyI']
      })[id] ?? [],
    registerCommand: () => () => {}
  })
}));
// happy-dom computes no layout: every row of the page is a virtual item. `scrolledTo` keeps the
// virtual indexes the grid scrolled to.
const { scrolledTo } = vi.hoisted(() => ({ scrolledTo: [] as number[] }));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(index),
        start: index * 26
      })),
    getTotalSize: () => options.count * 26,
    measure: () => {},
    scrollToIndex: (index: number) => scrolledTo.push(index),
    getOffsetForIndex: () => [0, 'auto'] as const
  })
}));

// The window's Shift+F10 and Menu key (`main.tsx` installs it).
let uninstallMenuKey = () => {};
beforeEach(() => {
  uninstallMenuKey = installMenuKey(document);
});
afterEach(() => uninstallMenuKey());

/** The row at a place in the shown order, by its first cell. */
const rowAt = (place: number) =>
  screen.getByTestId(`cell id #1, row ${place}`).closest('[role="row"]') as HTMLElement;
/** The row number cell of a row: a mouse-down selects the row, a right-click opens its menu. */
const rowNumberAt = (place: number) => within(rowAt(place)).getAllByRole('gridcell')[0]!;
/** The grid's keyboard host. */
const host = () => screen.getByTestId('table-view-container');

const col = (ordinal: number, name: string, typeName: string, category: SqlColumn['category']) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: 20,
    typeName,
    format: 'postgres-text',
    category
  }) as SqlColumn;

const COLUMNS = [col(0, 'id', 'int8', 'integer'), col(1, 'id', 'text', 'text')];

function resultOf(rows: SqlCell[][], columns = COLUMNS): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns,
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

function mount(result: SqlResult, view: 'table' | 'raw' = 'table') {
  const opened: Array<{ id: string; props: unknown }> = [];
  const copied: string[] = [];
  const tab = signal({
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 2 },
    view
  } as unknown as ProviderQueryTab);
  const runs = {
    placed: signal(new Map()),
    execute: vi.fn()
  } as unknown as RunSubmissions;
  const toast = { error: vi.fn(), success: vi.fn(), warning: vi.fn() };
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: tab,
      result: signal(result),
      previous: signal(false),
      runs
    });
    return {
      grid,
      menus: createResultMenus(ctx, {
        result: signal(result),
        grid,
        tabId: 't1',
        connectionId: signal('pg')
      })
    };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast,
      modals: { openRegistry: (id: string, props: unknown) => opened.push({ id, props }) },
      clipboard: { writeText: async (text: string) => copied.push(text) }
    } as never,
    props: undefined as never
  });
  // The parts the shared frame places: the grid or the JSON view, the actions menu,
  // the pagination bar.
  render(
    <>
      {view === 'raw' ? (
        <ProviderRawView result={result} />
      ) : (
        <ProviderResultGrid grid={c.api.grid} menus={c.api.menus} result={result} />
      )}
      {view === 'table' && <ProviderPagination grid={c.api.grid} hasMore={false} isSmall={false} />}
    </>
  );
  return { grid: c.api.grid, menus: c.api.menus, opened, copied, toast };
}

describe('ProviderResultGrid', () => {
  it('names each column with its type, and a repeated name with its ordinal', () => {
    mount(resultOf([['1', 'a']]));
    // One line: the name, `#n` for a repeated name, the type as a faint suffix.
    expect(screen.getByTestId('table-header-c0')).toHaveTextContent('id #1int8');
    expect(screen.getByTestId('table-header-c1')).toHaveTextContent('id #2text');
    expect(screen.getByTestId('table-sort-c0')).toHaveAttribute(
      'title',
      'id (int8). Sort the loaded rows: Exact number order.'
    );
    // The type is the detail: it gives way before the name, and a fit measures the name only.
    const sort = screen.getByTestId('table-sort-c0');
    expect(sort.querySelector('span')).toHaveTextContent(/^id #1$/);
    const detail = sort.querySelector(`[${HEADER_DETAIL_ATTR}]`) as HTMLElement;
    expect(detail).toHaveTextContent(/^int8$/);
    expect(detail.className).toContain('flex-1');
    expect(detail.className).toContain('max-w-fit');
    expect(detail.className).toContain('truncate');
    // A number column right-aligns, as a MongoDB number column; a cell's title is its text.
    expect(screen.getByTestId('cell id #1, row 1')).toHaveClass('tv-cell--numeric');
    expect(screen.getByTestId('cell id #2, row 1')).not.toHaveClass('tv-cell--numeric');
    expect(screen.getByTestId('cell id #2, row 1')).toHaveAttribute('title', 'a');
    // The theme's type colors: an int8 as MongoDB's Int64, text as a string.
    const content = (id: string) =>
      screen.getByTestId(id).querySelector('.tv-cell__content') as HTMLElement;
    expect(content('cell id #1, row 1').style.color).toContain('mongo-type-long');
    expect(content('cell id #2, row 1').style.color).toContain('mongo-type-string');
  });

  it('draws NULL, empty text, the text null and a cut value apart', () => {
    mount(
      resultOf([
        ['1', null],
        ['2', ''],
        ['3', 'null'],
        ['4', { kind: 'truncated', prefix: 'abc', originalBytes: 2_000_000 }]
      ])
    );
    // The page size is 2: the first page.
    const grid = screen.getByRole('grid');
    // Every loaded row and the header, not the page's.
    expect(grid).toHaveAttribute('aria-rowcount', '5');
    expect(grid.querySelector('[data-null="true"]')).toHaveTextContent('NULL');
    // A screen reader hears what it is; nothing shows.
    expect(within(grid).getByTestId('cell id #2, row 2')).toHaveTextContent('Empty text');
    expect(within(grid).getByText('Empty text')).toHaveClass('sr-only');
    // Empty text says what it is on hover.
    expect(within(grid).getByTestId('cell id #2, row 2')).toHaveAttribute('title', 'Empty text');
    fireEvent.click(screen.getByTestId('pagination-next'));
    expect(within(grid).getByTestId('cell id #2, row 3')).toHaveTextContent('null');
    expect(grid.querySelector('[data-null="true"]')).toBeNull();
    const cutCell = within(grid).getByTestId('cell id #2, row 4');
    expect(cutCell.querySelector('[data-truncated="true"]')).toHaveTextContent('cut');
    expect(cutCell).toHaveTextContent('abc');
  });

  it('sorts the loaded rows from the header; the row number is the place in that order', () => {
    mount(
      resultOf([
        ['10', 'b'],
        ['9', 'a'],
        ['11', 'c']
      ])
    );
    fireEvent.click(screen.getByTestId('table-sort-c0'));
    expect(screen.getByTestId('table-header-c0')).toHaveAttribute('aria-sort', 'ascending');
    // Ascending by id: 9, 10, 11, numbered 1, 2, 3.
    expect(screen.getByTestId('cell id #1, row 1')).toHaveTextContent('9');
    expect(rowNumberAt(1)).toHaveTextContent('1');
  });

  it('the find bar marks and dims, and Enter goes to the next page with a match', async () => {
    const { grid } = mount(
      resultOf([
        ['10', 'b'],
        ['9', 'a'],
        ['11', 'c']
      ])
    );
    fireEvent.click(screen.getByTestId('table-sort-c0'));
    fireEvent.click(screen.getByTestId('result-search-btn'));
    const input = screen.getByTestId('result-search-input');
    expect(input).toHaveAttribute('placeholder', 'Search loaded rows...');
    fireEvent.change(input, { target: { value: 'C' } });
    // The search follows the input 250 ms later.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    fireEvent.keyDown(input, { key: 'Enter' });
    // No row is hidden: the page still shows 9 and 10, dimmed.
    expect(rowAt(1)).toHaveClass('tv-row--dimmed');
    expect(rowAt(2)).toHaveClass('tv-row--dimmed');
    expect(screen.getByText('0/1')).toBeInTheDocument();
    // The next match is on page 2 (the find bar moves a tick after Enter); the search stays.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(grid.page.peek()).toBe(2);
    expect(grid.search.peek()).toBe('C');
    expect(screen.getByTestId('cell id #2, row 3')).toHaveClass('tv-cell--match');
    expect(rowAt(3)).not.toHaveClass('tv-row--dimmed');
    // The match has the focus.
    expect(screen.getByTestId('cell id #2, row 3')).toHaveClass('tv-cell--focused');
  });

  it('a page change by hand and a sort clear the search; no match says so', () => {
    const { grid } = mount(
      resultOf([
        ['10', 'b'],
        ['9', 'a'],
        ['11', 'c']
      ])
    );
    fireEvent.click(screen.getByTestId('result-search-btn'));
    act(() => grid.setSearch('zzz'));
    expect(screen.getByText('No matches')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('pagination-next'));
    expect(grid.search.peek()).toBe('');
    expect(screen.queryByTestId('result-search-input')).toBeNull();
  });

  // MongoDB's preview drawer of the focused row, opened and closed with Ctrl or Cmd+I. It
  // lists each column in its order with its name, its type and its exact value.
  it('Ctrl+I opens the preview drawer of the focused row, with each column exact', () => {
    const columns = [
      ...COLUMNS,
      col(2, 'note', 'text', 'text'),
      col(3, 'big', 'numeric', 'decimal')
    ];
    const result = resultOf(
      [
        ['1', 'a', null, '12345678901234567890.000000001'],
        ['2', '', 'two\nlines', { kind: 'truncated', prefix: 'abc', originalBytes: 9000 }]
      ],
      columns
    );
    const { grid } = mount(result);
    render(<ProviderRowPreview grid={grid} result={result} containerRef={{ current: null }} />);
    expect(screen.queryByTestId('row-preview')).toBeNull();
    fireEvent.keyDown(host(), { key: 'i', code: 'KeyI', ctrlKey: true });
    expect(grid.layout.previewOpen.peek()).toBe(true);
    const drawer = screen.getByTestId('row-preview');
    expect(drawer).toHaveTextContent('Focus a row to preview');
    expect(screen.getByRole('separator', { name: 'Resize row preview' })).toBeInTheDocument();
    // A click on a cell of the second row focuses it; the drawer lists that row.
    fireEvent.mouseDown(screen.getByTestId('cell id #1, row 2'));
    expect(grid.layout.focusedRow.peek()).toEqual({ rowIndex: 1, rowNumber: 2 });
    expect(drawer).toHaveTextContent('Row 2');
    const item = (name: string) => within(drawer).getByTestId(`row-preview ${name}`);
    expect(item('id #1')).toHaveTextContent('id #1int82');
    expect(item('id #2')).toHaveTextContent('empty text');
    expect(item('note')).toHaveTextContent('two lines');
    expect(item('big')).toHaveTextContent('abccut');
    // The first row: NULL is the keyword, and a numeric keeps every digit.
    fireEvent.mouseDown(screen.getByTestId('cell id #1, row 1'));
    expect(item('note')).toHaveTextContent('SQL NULL');
    expect(item('big')).toHaveTextContent('12345678901234567890.000000001');
    // The drawer's Close and Ctrl+I close it.
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close the row preview' }));
    expect(screen.queryByTestId('row-preview')).toBeNull();
    fireEvent.keyDown(host(), { key: 'i', code: 'KeyI', ctrlKey: true });
    expect(screen.getByTestId('row-preview')).toBeInTheDocument();
    fireEvent.keyDown(host(), { key: 'i', code: 'KeyI', ctrlKey: true });
    expect(screen.queryByTestId('row-preview')).toBeNull();
  });

  it('a double-click, F2 and Enter on a cell that cannot be edited warn and open nothing', () => {
    const { opened, toast } = mount(resultOf([['1', 'a']]));
    fireEvent.doubleClick(screen.getByTestId('cell id #2, row 1'));
    fireEvent.mouseDown(screen.getByTestId('cell id #1, row 1'));
    fireEvent.keyDown(host(), { key: 'F2' });
    fireEvent.keyDown(host(), { key: 'Enter' });
    // Space does nothing on a SQL cell.
    fireEvent.keyDown(host(), { key: ' ' });
    expect(opened).toEqual([]);
    // No editor: the result's own reason, once a gesture.
    expect(toast.warning).toHaveBeenCalledTimes(3);
    expect(toast.warning).toHaveBeenCalledWith('This value cannot be edited', {
      detail: 'This result cannot be edited.'
    });
  });

  it("the menu's Inspect Value still opens the value window", () => {
    const { grid, opened } = mount(resultOf([['1', 'a']]));
    grid.inspect(0, 'c1');
    expect(opened.map((entry) => (entry.props as { cell: SqlCell }).cell)).toEqual(['a']);
  });

  it('an empty result keeps its headers', () => {
    mount(resultOf([]));
    expect(screen.getByTestId('table-header-c1')).toBeInTheDocument();
    // The header row only.
    expect(screen.getAllByRole('row')).toHaveLength(1);
  });

  it('the raw view shows the lossless text', () => {
    mount(resultOf([['9007199254740993', null]]), 'raw');
    expect(screen.getByTestId('json-viewer')).toHaveTextContent('"9007199254740993"');
    expect(screen.queryByRole('grid')).toBeNull();
  });
});

describe('the grid keyboard, search and resize', () => {
  it('Tab leaves the grid with no focused cell and past its last cell; a header button keeps Enter and Tab', () => {
    mount(resultOf([['1', 'a']]));
    act(() => host().focus());
    // fireEvent answers false when a handler called preventDefault.
    expect(fireEvent.keyDown(host(), { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(host(), { key: 'Tab', shiftKey: true })).toBe(true);
    const sort = screen.getByTestId('table-sort-c1');
    act(() => sort.focus());
    expect(fireEvent.keyDown(sort, { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(sort, { key: 'Enter' })).toBe(true);
    // Inside the grid Tab moves the cell; past the last cell of the page it goes on.
    fireEvent.mouseDown(screen.getByTestId('cell id #1, row 1'));
    expect(fireEvent.keyDown(host(), { key: 'Tab' })).toBe(false);
    expect(screen.getByTestId('cell id #2, row 1')).toHaveClass('tv-cell--focused');
    expect(fireEvent.keyDown(host(), { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(host(), { key: 'Tab', shiftKey: true })).toBe(false);
    expect(screen.getByTestId('cell id #1, row 1')).toHaveClass('tv-cell--focused');
    expect(fireEvent.keyDown(host(), { key: 'Tab', shiftKey: true })).toBe(true);
    // With a focused cell too, the sort button keeps Enter and Tab.
    act(() => sort.focus());
    expect(fireEvent.keyDown(sort, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(sort, { key: 'Tab' })).toBe(true);
    expect(screen.getByTestId('cell id #1, row 1')).toHaveClass('tv-cell--focused');
  });

  it('a result with no rows draws the column row, then the empty block it is given', () => {
    const result = resultOf([]);
    const c = createTestController(
      defineController((ctx) => {
        const grid = createProviderGrid(ctx, {
          tabId: 't1',
          record: signal({
            table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 2 },
            view: 'table'
          } as unknown as ProviderQueryTab),
          result: signal(result),
          previous: signal(false),
          runs: { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions
        });
        return {
          grid,
          menus: createResultMenus(ctx, {
            result: signal(result),
            grid,
            tabId: 't1',
            connectionId: signal('pg')
          })
        };
      }),
      { deps: {} as never, props: undefined as never }
    );
    render(
      <ProviderResultGrid
        grid={c.api.grid}
        menus={c.api.menus}
        result={result}
        emptyBlock={<p>nothing here</p>}
      />
    );
    expect(screen.getByTestId('table-header-c1')).toBeInTheDocument();
    expect(screen.getByTestId('provider-result-grid')).toHaveTextContent('nothing here');
  });

  it('the counter counts the matches of every loaded row, the pages before included', async () => {
    const { grid } = mount(
      resultOf([
        ['1', 'x'],
        ['2', 'b'],
        ['3', 'x'],
        ['4', 'b'],
        ['5', 'x'],
        ['6', 'b']
      ])
    );
    fireEvent.click(screen.getByTestId('result-search-btn'));
    act(() => grid.setSearch('x'));
    const input = screen.getByTestId('result-search-input');
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('1/3')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(grid.page.peek()).toBe(2);
    expect(screen.getByText('2/3')).toBeInTheDocument();
  });

  it('Enter less than 250 ms after the last key searches and goes to the first match', async () => {
    const { grid } = mount(
      resultOf([
        ['1', 'b'],
        ['2', 'x'],
        ['3', 'x']
      ])
    );
    fireEvent.click(screen.getByTestId('result-search-btn'));
    const input = screen.getByTestId('result-search-input');
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(grid.search.peek()).toBe('x');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('1/2')).toBeInTheDocument();
    expect(screen.getByTestId('cell id #2, row 2')).toHaveClass('tv-cell--focused');
  });

  it('the row numbers are one Tab stop; Up and Down move between them', () => {
    mount(
      resultOf([
        ['1', 'a'],
        ['2', 'b']
      ])
    );
    const first = screen.getByRole('button', { name: 'Select row 1' });
    const second = screen.getByRole('button', { name: 'Select row 2' });
    // The first row in view takes Tab; the others are out of the Tab order.
    expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
    act(() => first.focus());
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    // The button that had the focus is the stop now, so Tab comes back to it.
    expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
    // Down past the last row stays; Up goes back.
    fireEvent.keyDown(second, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
  });

  it('a resize drag back to its start width ends at the start width', () => {
    const { grid } = mount(resultOf([['1', 'a']]));
    const handle = screen
      .getByTestId('table-header-c0')
      .querySelector('.tv-resize-handle') as HTMLElement;
    fireEvent.mouseDown(handle, { clientX: 100 });
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 200 }));
    });
    expect(grid.widths.peek()['c0']).toBe(260);
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100 }));
    });
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 100 }));
    });
    expect(grid.widths.peek()['c0']).toBe(160);
  });

  it('a sort clears the focused cell; Shift+Down adds the row to the selection', () => {
    mount(
      resultOf([
        ['1', 'a'],
        ['2', 'b']
      ])
    );
    fireEvent.mouseDown(screen.getByTestId('cell id #1, row 1'));
    fireEvent.keyDown(host(), { key: 'ArrowDown', shiftKey: true });
    expect(rowAt(2)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('cell id #1, row 2')).toHaveClass('tv-cell--focused');
    fireEvent.click(screen.getByTestId('table-sort-c0'));
    expect(screen.getByRole('grid').querySelector('.tv-cell--focused')).toBeNull();
  });

  it('Fit Column Width measures a value in the face its category draws in', () => {
    expect(sqlCellRuns({ cell: 'paid', category: 'text' })[0]).toMatchObject({ face: 'cell' });
    expect(sqlCellRuns({ cell: '10', category: 'integer' })[0]).toMatchObject({ face: 'cell' });
    expect(sqlCellRuns({ cell: '2026-10-22', category: 'date' })[0]).toMatchObject({
      face: 'mono'
    });
    expect(sqlCellRuns({ cell: null, category: 'text' })[0]).toMatchObject({ text: 'NULL' });
  });

  it('a text title holds its whole text; NULL and the text NULL have different titles', () => {
    const long = 'a text of more than twenty characters';
    mount(
      resultOf([
        ['1', long],
        ['2', null]
      ])
    );
    expect(screen.getByTestId('cell id #2, row 1')).toHaveAttribute('title', long);
    expect(screen.getByTestId('cell id #2, row 2')).toHaveAttribute('title', 'SQL NULL');
  });
});

describe('the result menus in the grid', () => {
  it('a right-click on a cell opens its menu, whose Copy Value copies the exact value', async () => {
    const { copied } = mount(resultOf([['9007199254740993', 'a']]));
    fireEvent.contextMenu(screen.getByTestId('cell id #1, row 1'));
    fireEvent.click(await screen.findByText('Copy Value'));
    await act(async () => {});
    expect(copied).toEqual(['9007199254740993']);
  });

  it('Shift+F10 and the menu key open the menu of the focused cell; Escape returns the focus', async () => {
    mount(resultOf([['1', 'a']]));
    fireEvent.mouseDown(screen.getByTestId('cell id #2, row 1'));
    expect(screen.getByTestId('cell id #2, row 1')).toHaveAttribute('data-menu-key-target');
    act(() => host().focus());
    fireEvent.keyDown(host(), { key: 'F10', shiftKey: true });
    expect(await screen.findByText('Inspect Value')).toBeInTheDocument();
    // The menu takes the focus; its key listeners attach a tick later.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByText('Inspect Value')).toBeNull();
    expect(document.activeElement).toBe(host());
    fireEvent.keyDown(host(), { key: 'ContextMenu' });
    expect(await screen.findByText('Inspect Value')).toBeInTheDocument();
  });

  it('a header click sorts; a row number selects its row and its menu copies the row', async () => {
    const { copied } = mount(
      resultOf([
        ['10', 'b'],
        ['9', 'a']
      ])
    );
    fireEvent.click(screen.getByTestId('table-sort-c0'));
    expect(screen.getByTestId('table-header-c0')).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.mouseDown(rowNumberAt(2), { button: 0 });
    expect(rowAt(2)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('selection-bar')).toHaveTextContent('1 row selected');
    fireEvent.contextMenu(rowNumberAt(2));
    fireEvent.click(await screen.findByText('Copy Row as TSV'));
    await act(async () => {});
    expect(copied).toEqual(['id\tid\n10\tb\n']);
  });

  it('the selection bar copies the selected rows as TSV, with no Delete', async () => {
    const { copied } = mount(
      resultOf([
        ['1', 'a'],
        ['2', 'b']
      ])
    );
    fireEvent.mouseDown(rowNumberAt(1), { button: 0 });
    fireEvent.mouseDown(rowNumberAt(2), { button: 0, shiftKey: true });
    const bar = screen.getByTestId('selection-bar');
    expect(bar).toHaveTextContent('2 rows selected');
    expect(within(bar).queryByText('Delete')).toBeNull();
    fireEvent.click(within(bar).getByText('Copy'));
    await act(async () => {});
    expect(copied).toEqual(['id\tid\n1\ta\n2\tb\n']);
  });

  it("Diff opens MongoDB's diff window on the selected rows, with their exact values", () => {
    const { opened } = mount(
      resultOf([
        ['9223372036854775807', 'a'],
        ['2', 'b']
      ])
    );
    fireEvent.mouseDown(rowNumberAt(1), { button: 0 });
    // One row: no Diff.
    expect(screen.queryByTestId('selection-diff-btn')).toBeNull();
    fireEvent.mouseDown(rowNumberAt(2), { button: 0, shiftKey: true });
    fireEvent.click(screen.getByTestId('selection-diff-btn'));
    expect(opened.map((entry) => entry.id)).toEqual(['document-diff']);
    const props = opened[0]!.props as { rows: { json: string }[]; defaultLabel: string };
    expect(props.rows).toHaveLength(2);
    expect(props.rows[0]!.json).toContain('"id #1": 9223372036854775807');
    expect(props.defaultLabel).toBe('__row__');
  });

  it('Ctrl+F opens the find bar; Ctrl+A selects the page; Ctrl+C copies the selection, else the value', async () => {
    const { copied } = mount(
      resultOf([
        ['9007199254740993', 'a'],
        ['2', 'b']
      ])
    );
    fireEvent.keyDown(host(), { key: 'f', code: 'KeyF', ctrlKey: true });
    expect(screen.getByTestId('result-search-input')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('cell id #1, row 1'));
    fireEvent.keyDown(host(), { key: 'c', code: 'KeyC', ctrlKey: true });
    await act(async () => {});
    expect(copied).toEqual(['9007199254740993']);
    fireEvent.keyDown(host(), { key: 'a', code: 'KeyA', ctrlKey: true });
    expect(screen.getByTestId('selection-bar')).toHaveTextContent('2 rows selected');
    fireEvent.keyDown(host(), { key: 'c', code: 'KeyC', ctrlKey: true });
    await act(async () => {});
    expect(copied.at(-1)).toBe('id\tid\n9007199254740993\ta\n2\tb\n');
  });

  it("a right-click on the grid's empty area opens the result's menu; a cell opens its own", async () => {
    mount(resultOf([['1', 'a']]));
    expect(screen.queryByTestId('result-actions')).toBeNull();
    fireEvent.contextMenu(screen.getByTestId('table-scroll'));
    expect(await screen.findByText('Copy Result as JSON')).toBeInTheDocument();
    expect(screen.getByText('Refresh Results')).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    // A cell's right-click is the cell's menu, not the result's.
    fireEvent.contextMenu(screen.getByTestId('cell id #2, row 1'));
    expect(await screen.findByText('Copy Value')).toBeInTheDocument();
    expect(screen.queryByText('Copy Result as JSON')).toBeNull();
  });

  it("the fillers right of the columns and the corner's icon open the result's menu", async () => {
    // A fresh grid for each target: the header's filler, the row's filler and the corner's icon.
    const targets: (() => Element | null)[] = [
      () => document.querySelectorAll('[data-grid-empty]')[0] ?? null,
      () => document.querySelectorAll('[data-grid-empty]')[1] ?? null,
      () => document.querySelector('[role="columnheader"] svg')
    ];
    for (const targetOf of targets) {
      mount(resultOf([['1', 'a']]));
      expect(document.querySelectorAll('[data-grid-empty]')).toHaveLength(2);
      const target = targetOf();
      expect(target).not.toBeNull();
      fireEvent.contextMenu(target as Element);
      expect(await screen.findByText('Copy Result as JSON')).toBeInTheDocument();
      cleanup();
    }
  });
});

/**
 * A `json` or `jsonb` cell that holds an object or an array draws MongoDB's preview and expands as
 * a MongoDB nested value does, with no SQL run.
 */
describe('JSON cells expand as MongoDB nested values', () => {
  const JSON_COLUMNS = [col(0, 'id', 'int8', 'integer'), col(1, 'doc', 'jsonb', 'json')];
  const panel = () => document.querySelector('[data-expanded-for]');

  it('draws an object as MongoDB previews it, with MongoDB title', () => {
    mount(resultOf([['1', '{"city": "Lviv", "big": 9007199254740993}']], JSON_COLUMNS));
    const cell = screen.getByTestId('cell doc, row 1');
    expect(cell).toHaveTextContent('{ city : "Lviv", big : 9007199254740993 }');
    expect(cell).toHaveAttribute('title', 'Object · Click to expand');
    expect(cell.className).toContain('cursor-pointer');
  });

  it('a click opens the panel under the row with every digit, and a second click closes it', () => {
    const { opened } = mount(
      resultOf([['1', '{"items": [{"price": 19.90}], "n": 9007199254740993}']], JSON_COLUMNS)
    );
    fireEvent.click(screen.getByTestId('cell doc, row 1'));
    expect(panel()).toHaveAttribute('data-expanded-for', '0');
    expect(panel()).toHaveTextContent('19.90');
    expect(panel()).toHaveTextContent('9007199254740993');
    fireEvent.click(screen.getByTestId('cell doc, row 1'));
    expect(panel()).toBeNull();
    // No inspector, and nothing ran.
    expect(opened).toEqual([]);
  });

  it('Enter and Space open and close the panel; F2 warns that the value cannot be edited', () => {
    const { opened, toast } = mount(resultOf([['1', '[1, 2]']], JSON_COLUMNS));
    fireEvent.mouseDown(screen.getByTestId('cell doc, row 1'));
    fireEvent.keyDown(host(), { key: 'Enter' });
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(host(), { key: ' ' });
    expect(panel()).toBeNull();
    fireEvent.keyDown(host(), { key: 'F2' });
    expect(opened).toEqual([]);
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('a double-click on an expandable cell opens no inspector, as on a MongoDB tab', () => {
    const { opened } = mount(resultOf([['1', '{"a": 1}']], JSON_COLUMNS));
    fireEvent.doubleClick(screen.getByTestId('cell doc, row 1'));
    expect(opened).toEqual([]);
  });

  it('a scalar draws as MongoDB draws the value, and does not expand', () => {
    mount(
      resultOf(
        [
          ['1', '"only text"'],
          ['2', 'null']
        ],
        JSON_COLUMNS
      )
    );
    const scalar = screen.getByTestId('cell doc, row 1');
    fireEvent.click(scalar);
    expect(panel()).toBeNull();
    expect(scalar).toHaveTextContent('"only text"');
    expect(scalar.getAttribute('title')).toBe('"only text"');
    // MongoDB's string, in MongoDB's string color, not the cell's plain text.
    expect(scalar.querySelector('[style*="color"]')).toHaveTextContent('"only text"');
    // JSON null is MongoDB's `null` in italics, not SQL NULL.
    const jsonNull = screen.getByTestId('cell doc, row 2');
    expect(jsonNull).toHaveTextContent(/^null$/);
    expect(jsonNull.querySelector('.italic')).toHaveTextContent('null');
    expect(jsonNull.querySelector('[data-null]')).toBeNull();
  });

  it('a repeated key and a cut value do not expand, and say why', () => {
    mount(
      resultOf(
        [
          ['1', '{"k": 1, "k": 2}'],
          ['2', { kind: 'truncated', prefix: '{"a": [', originalBytes: 2_000_000 }]
        ],
        JSON_COLUMNS
      )
    );
    const repeated = screen.getByTestId('cell doc, row 1');
    const cut = screen.getByTestId('cell doc, row 2');
    for (const cell of [repeated, cut]) fireEvent.click(cell);
    expect(panel()).toBeNull();
    expect(repeated).toHaveTextContent('{"k": 1, "k": 2}');
    expect(repeated.getAttribute('title')).toMatch(/one key two times/);
    expect(cut.getAttribute('title')).toMatch(/^Cut at .*\n\nA cut value does not expand\.$/s);
  });

  it('the keyboard scrolls to a row past an open panel by its place in the virtual list', () => {
    mount(
      resultOf(
        [
          ['1', '{"a": 1}'],
          ['2', '{"b": 2}']
        ],
        JSON_COLUMNS
      )
    );
    fireEvent.click(screen.getByTestId('cell doc, row 1'));
    fireEvent.mouseDown(screen.getByTestId('cell doc, row 1'));
    scrolledTo.length = 0;
    fireEvent.keyDown(host(), { key: 'ArrowDown' });
    // Row 2 is the third entry: row 1, its panel, row 2.
    expect(scrolledTo).toEqual([2]);
  });

  it('a new page closes the panel', () => {
    const { grid } = mount(
      resultOf(
        [
          ['1', '{"a": 1}'],
          ['2', '{"b": 2}'],
          ['3', '{"c": 3}']
        ],
        JSON_COLUMNS
      )
    );
    fireEvent.click(screen.getByTestId('cell doc, row 1'));
    expect(panel()).not.toBeNull();
    act(() => grid.setPage(2));
    expect(panel()).toBeNull();
  });

  it('Fit Column Width measures the preview MongoDB draws', () => {
    const runs = sqlCellRuns({
      cell: '{"a": 1}',
      category: 'json',
      json: { kind: 'expandable', value: { a: 1 } }
    });
    expect(runs.map((run) => run.text).join('')).toBe('{ a : 1 }');
  });
});
