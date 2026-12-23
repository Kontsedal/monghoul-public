import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { installMenuKey } from '@renderer/components/menu/menuKey';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { ProviderPagination } from '@renderer/features/sqlQuery/resultArea/providerResultParts';
import {
  createRunSubmissions,
  type RunSubmissions
} from '@renderer/workspace/providers/runSubmissions';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import {
  columnSignatureKey,
  type SqlColumn,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regression cases for the SQL grid's menus, saved column widths, selection, keyboard menus and
 * copy: each one failed before its fix.
 */

vi.mock('@renderer/primitives/display/jsonViewer', () => ({
  JSONViewer: ({ value }: { value: string }) => <pre>{value}</pre>
}));
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [] as string[], registerCommand: () => () => {} })
}));
// happy-dom computes no layout: every row of the page is a virtual item.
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
    scrollToIndex: () => {},
    getOffsetForIndex: () => [0, 'auto'] as const
  })
}));
// The window's Shift+F10 and Menu key (`main.tsx` installs it).
let uninstallMenuKey = () => {};
beforeEach(() => {
  uninstallMenuKey = installMenuKey(document);
});
afterEach(() => {
  uninstallMenuKey();
  cleanup();
  vi.useRealTimers();
});

/** The grid's keyboard host. */
const host = () => screen.getByTestId('table-view-container');
/** The row number cell of the row at a place in the shown order. */
const rowNumberAt = (place: number) =>
  within(
    screen.getByTestId(`cell id #1, row ${place}`).closest('[role="row"]') as HTMLElement
  ).getAllByRole('gridcell')[0]!;

const COLUMNS = [0, 1].map(
  (i) =>
    ({
      id: `c${i}`,
      ordinal: i,
      name: 'id',
      typeOid: 25,
      typeName: 'text',
      format: 'postgres-text',
      category: 'text'
    }) as SqlColumn
);

function result(operationId = 'old'): SqlResult {
  return {
    operationId,
    status: 'success',
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns: COLUMNS,
      rows: [
        ['a', 'b'],
        ['c', 'd']
      ],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  } as unknown as SqlResult;
}

function setup(
  initial = result(),
  options: {
    /** This window's run placements (`runs.placed`). */
    placed?: Map<string, unknown>;
    /** Every view save fails. */
    failSave?: boolean;
  } = {}
) {
  const current = signal(initial);
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
  const openRegistry = vi.fn();
  const table = {
    columnOrder: [],
    columnWidths: {},
    pinnedColumns: [],
    pageSize: 100,
    columnSignature: columnSignatureKey(COLUMNS)
  };
  const tab = signal({ table, view: 'table' } as unknown as ProviderQueryTab);
  const writes: Array<ProviderQueryTab['table']> = [];
  const copied: string[] = [];
  const runs = {
    placed: signal(options.placed ?? new Map()),
    execute: vi.fn(async () => 'ran')
  } as unknown as RunSubmissions;
  const c = createTestController(
    defineController((ctx) => {
      const grid = createProviderGrid(ctx, {
        tabId: 't',
        record: tab,
        result: current,
        previous: signal(false),
        runs
      });
      return {
        grid,
        menus: createResultMenus(ctx, {
          result: current,
          grid,
          tabId: 't1',
          connectionId: signal('pg')
        })
      };
    }),
    {
      props: undefined as never,
      deps: {
        trpc: {
          providerTabs: {
            updateView: {
              mutate: async (v: { patch: { table: ProviderQueryTab['table'] } }) => {
                writes.push(v.patch.table);
                if (options.failSave) throw new Error('Provider tab t not found');
              }
            }
          }
        },
        toast,
        clipboard: {
          writeText: async (t: string) => {
            copied.push(t);
          }
        },
        modals: { openRegistry }
      } as never
    }
  );
  const element = (r: SqlResult) => (
    <>
      <ProviderResultGrid {...c.api} result={r} />
      <ProviderPagination grid={c.api.grid} hasMore={false} isSmall={false} />
    </>
  );
  return { ...c.api, c, current, tab, writes, copied, element, toast, openRegistry, runs };
}

describe('the result grid: menus, saved widths and selection', () => {
  it('a result menu opened before a newer result acts on nothing of it', async () => {
    const s = setup();
    const ui = render(s.element(s.current.peek()));
    // The result's menu, from the grid's empty area.
    fireEvent.contextMenu(screen.getByTestId('table-scroll'));
    expect(await screen.findByText('Copy Result as JSON')).toBeInTheDocument();
    const next = result('new');
    tabularOf(next)!.rows = [['NEW', 'RESULT']];
    act(() => s.current.set(next));
    ui.rerender(s.element(next));
    // The grid's menu closes with its result, or its row acts on nothing of the new one.
    const stale = screen.queryByText('Copy Result as JSON');
    if (stale) fireEvent.click(stale);
    await act(async () => {});
    expect(s.copied).toEqual([]);
    s.c.dispose();
  });

  it('a dispose sends the pending width save', () => {
    vi.useFakeTimers();
    const s = setup();
    s.grid.resizeColumn('c0', 333);
    s.c.dispose();
    expect(s.writes.map((t) => t.columnWidths)).toEqual([{ c0: 333 }]);
  });

  it("another window's saved widths and pins replace this window's", () => {
    vi.useFakeTimers();
    const s = setup();
    s.grid.resizeColumn('c0', 333);
    s.grid.togglePin('c0');
    vi.advanceTimersByTime(501);
    s.tab.set({
      table: { ...s.tab.peek().table, columnWidths: { c0: 444 }, pinnedColumns: [] },
      view: 'table'
    } as unknown as ProviderQueryTab);
    expect(s.grid.widths.peek()['c0']).toBe(444);
    expect(s.grid.pinned.peek()).toEqual([]);
    s.c.dispose();
  });

  it('a page-size save after a pin keeps the pin', () => {
    const s = setup();
    s.grid.togglePin('c0');
    s.grid.setPageSize(200);
    expect(s.writes.map((t) => t.pinnedColumns)).toEqual([['c0'], ['c0']]);
    s.c.dispose();
  });

  it('the grid is one tab stop, whatever the search', () => {
    const s = setup();
    render(s.element(s.current.peek()));
    act(() => s.grid.setSearch('a'));
    expect(host()).toHaveAttribute('tabindex', '0');
    // No cell is a stop. The row numbers have one stop of their own.
    expect([...screen.getByRole('grid').querySelectorAll('[tabindex="0"]')]).toEqual([
      screen.getByRole('button', { name: 'Select row 1' })
    ]);
    s.c.dispose();
  });

  it('a new result closes an open menu; the focus stays in the grid', async () => {
    const s = setup();
    const ui = render(s.element(s.current.peek()));
    fireEvent.mouseDown(screen.getByTestId('cell id #2, row 2'));
    act(() => host().focus());
    fireEvent.keyDown(host(), { key: 'F10', shiftKey: true });
    await screen.findByText('Inspect Value');
    const next = result('new');
    act(() => s.current.set(next));
    ui.rerender(s.element(next));
    await act(async () => {});
    expect(screen.queryByText('Inspect Value')).toBeNull();
    expect(document.activeElement).toBe(host());
    s.c.dispose();
  });

  it('a right-click in a one-row selection keeps it; outside, the row becomes the selection', () => {
    const s = setup();
    s.grid.selectRow(0);
    // MongoDB's rule: the cell's menu, and the selection stays.
    expect(s.menus.cellTarget('old', 0, 'c0')).toEqual({
      kind: 'cell',
      operationId: 'old',
      rowIndex: 0,
      columnId: 'c0'
    });
    expect([...(s.grid.selection.peek()?.rows ?? [])]).toEqual([0]);
    s.menus.cellTarget('old', 1, 'c0');
    expect([...(s.grid.selection.peek()?.rows ?? [])]).toEqual([1]);
    s.c.dispose();
  });

  it('a rerun place of an older revision runs nothing', async () => {
    const sent: unknown[] = [];
    const toastError = vi.fn();
    const tab = {
      id: 't',
      type: 'provider-query',
      connectionId: 'p',
      request: { text: 'SELECT 1; SELECT 9' },
      requestRevision: 5,
      resultLimit: 1000
    };
    const runs = createRunSubmissions({
      record: async () => tab,
      providerProfile: async () => ({ availability: 'available' }),
      lanes: {
        flush: async () => {},
        requestSettled: () => true,
        requestBase: () => 5,
        requestMove: () => undefined
      },
      code: () => tab.request.text,
      sqlOffsets: () => undefined,
      executeProvider: async (v: unknown) => {
        sent.push(v);
        return { statement: { sourceStartUtf16: 10, sourceEndUtf16: 18, prefixUtf16: 0 } };
      },
      toastError
    } as never);
    expect(
      await runs.execute('t', { statement: { startUtf16: 10, endUtf16: 18, requestRevision: 4 } })
    ).toBe('notRun');
    expect(sent).toEqual([]);
    expect(toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query changed since that run; run it again'
    );
  });

  it('a cut value with an empty prefix is drawn as cut', () => {
    const r = result();
    tabularOf(r)!.rows = [[{ kind: 'truncated', prefix: '', originalBytes: 9 }, 'x']];
    const s = setup(r);
    render(s.element(r));
    expect(
      screen.getByTestId('cell id #1, row 1').querySelector('[data-truncated]')
    ).not.toBeNull();
    s.c.dispose();
  });
});

/** Wait for the menu: it takes the focus and adds its key listeners a tick after it opens. */
const menuTick = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

describe('the result grid: keyboard menus, cell names, drags and copy', () => {
  it('a menu the keyboard opens on a cell or a header takes the focus', async () => {
    const s = setup();
    render(s.element(s.current.peek()));
    fireEvent.mouseDown(screen.getByTestId('cell id #2, row 1'));
    act(() => host().focus());
    fireEvent.keyDown(host(), { key: 'F10', shiftKey: true });
    await screen.findByText('Inspect Value');
    await menuTick();
    expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await act(async () => {});
    expect(document.activeElement).toBe(host());
    const header = screen.getByTestId('table-sort-c0');
    act(() => header.focus());
    fireEvent.keyDown(header, { key: 'ContextMenu' });
    await screen.findByText('Fit Column Width');
    await menuTick();
    expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
    s.c.dispose();
  });

  it('a cell is named by its value; NULL and empty text say what they are', () => {
    const r = result();
    tabularOf(r)!.rows = [
      ['secret-value', null],
      ['', 'NULL']
    ];
    const s = setup(r);
    render(s.element(r));
    expect(screen.getByRole('gridcell', { name: 'secret-value' })).toBe(
      screen.getByTestId('cell id #1, row 1')
    );
    expect(screen.getByRole('gridcell', { name: 'SQL NULL' })).toBe(
      screen.getByTestId('cell id #2, row 1')
    );
    expect(screen.getByRole('gridcell', { name: 'NULL' })).toBe(
      screen.getByTestId('cell id #2, row 2')
    );
    expect(screen.getByRole('gridcell', { name: 'Empty text' })).toBe(
      screen.getByTestId('cell id #1, row 2')
    );
    // The row's selection button names its row.
    expect(screen.getByRole('button', { name: 'Select row 1' })).toBeInTheDocument();
    s.c.dispose();
  });

  it('a drag that waits when a result of other columns arrives goes, with its pins', () => {
    vi.useFakeTimers();
    const s = setup();
    s.grid.resizeColumn('c0', 333);
    s.grid.togglePin('c0');
    const writes = s.writes.length;
    const other = result('new');
    tabularOf(other)!.columns = COLUMNS.map((column) => ({ ...column, typeOid: 20, name: 'n' }));
    act(() => s.current.set(other));
    expect(s.grid.widths.peek()['c0']).toBeUndefined();
    expect(s.grid.pinned.peek()).toEqual([]);
    vi.advanceTimersByTime(501);
    // No save of the old columns' width under the new columns' key.
    expect(s.writes.slice(writes)).toEqual([]);
    s.c.dispose();
  });

  it('a stored table that arrives while a drag waits does not replace the drag', () => {
    vi.useFakeTimers();
    const s = setup();
    s.grid.resizeColumn('c0', 333);
    s.tab.set({
      table: { ...s.tab.peek().table, columnWidths: { c1: 99 } },
      view: 'table'
    } as unknown as ProviderQueryTab);
    expect(s.grid.widths.peek()['c0']).toBe(333);
    vi.advanceTimersByTime(501);
    expect(s.writes.at(-1)?.columnWidths).toMatchObject({ c0: 333 });
    s.c.dispose();
  });

  it('Refresh of an Explain is an Explain', () => {
    const placed = new Map([
      [
        't',
        {
          operationId: 'old',
          sourceStartUtf16: 0,
          sourceEndUtf16: 8,
          prefixUtf16: 8,
          requestRevision: 3
        }
      ]
    ]);
    const s = setup(result(), { placed });
    s.grid.refresh();
    expect(s.runs.execute).toHaveBeenCalledWith('t', {
      resultLimit: 1000,
      statement: { startUtf16: 0, endUtf16: 8, requestRevision: 3 },
      explain: true
    });
    s.c.dispose();
  });

  it('Enter on a cell that cannot be edited warns, and opens no value window', () => {
    const s = setup();
    render(s.element(s.current.peek()));
    fireEvent.mouseDown(screen.getByTestId('cell id #2, row 2'));
    fireEvent.keyDown(host(), { key: 'Enter' });
    expect(s.openRegistry).not.toHaveBeenCalledWith(
      'postgresql-value-inspector',
      expect.anything()
    );
    expect(s.toast.warning).toHaveBeenCalledWith('This value cannot be edited', {
      detail: expect.any(String)
    });
    s.c.dispose();
  });

  it('the menu key opens the row menu on a row number and the header menu', async () => {
    const s = setup();
    render(s.element(s.current.peek()));
    const row = screen.getByRole('button', { name: 'Select row 2' });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(await screen.findByText('Copy Row as JSON')).toBeInTheDocument();
    await menuTick();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await act(async () => {});
    const header = screen.getByTestId('table-sort-c1');
    act(() => header.focus());
    fireEvent.keyDown(header, { key: 'F10', shiftKey: true });
    expect(await screen.findByText('Fit Column Width')).toBeInTheDocument();
    s.c.dispose();
  });

  it('Copy Row as JSON copies that row only', async () => {
    const s = setup();
    render(s.element(s.current.peek()));
    fireEvent.contextMenu(rowNumberAt(2));
    fireEvent.click(await screen.findByText('Copy Row as JSON'));
    await act(async () => {});
    expect(JSON.parse(s.copied[0] ?? '{}').rows).toEqual([['c', 'd']]);
    s.c.dispose();
  });

  it('a TSV copy with a NULL says that NULL is an empty field', async () => {
    const r = result();
    tabularOf(r)!.rows = [['a', null]];
    const s = setup(r);
    s.menus.dispatch('result.copyRowTsv', { kind: 'row', operationId: 'old', rowIndex: 0 });
    await act(async () => {});
    expect(s.copied).toEqual(['id\tid\na\t\n']);
    expect(s.toast.success).toHaveBeenCalledWith(
      'Copied. NULL values are empty fields, as empty text is.'
    );
    s.c.dispose();
  });

  it('the save a dispose sends shows no toast when it fails; no drag, no save', async () => {
    vi.useFakeTimers();
    const quiet = setup(result(), { failSave: true });
    quiet.c.dispose();
    expect(quiet.writes).toEqual([]);
    const s = setup(result(), { failSave: true });
    s.grid.resizeColumn('c0', 333);
    s.c.dispose();
    await vi.runAllTimersAsync();
    expect(s.writes).toHaveLength(1);
    expect(s.toast.error).not.toHaveBeenCalled();
  });
});
