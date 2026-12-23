import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

/**
 * The cell under edit comes into view in its own grid: the virtualizer keeps the row under edit
 * drawn, and a second open grid's edit does not scroll the first grid's cell. The virtualizer is
 * a stand-in that draws `visible.count` rows.
 */

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));
const { visible, scrolled } = vi.hoisted(() => ({ visible: { count: 1 }, scrolled: vi.fn() }));
vi.mock('@tanstack/react-virtual', () => {
  const defaultRangeExtractor = (range: {
    startIndex: number;
    endIndex: number;
    overscan: number;
    count: number;
  }) =>
    Array.from({ length: range.endIndex - range.startIndex + 1 }, (_, i) => range.startIndex + i);
  return {
    defaultRangeExtractor,
    useVirtualizer: (options: { count: number; rangeExtractor?: (range: object) => number[] }) => ({
      // The drawn rows: the first `visible.count`, through the grid's own range extractor.
      getVirtualItems: () =>
        (options.rangeExtractor ?? defaultRangeExtractor)({
          startIndex: 0,
          endIndex: Math.min(visible.count, options.count) - 1,
          overscan: 0,
          count: options.count
        }).map((index) => ({
          index,
          key: index,
          size: 26,
          start: index * 26
        })),
      getTotalSize: () => options.count * 26,
      measure: () => {},
      scrollToIndex: scrolled,
      getOffsetForIndex: () => [0, 'auto']
    })
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  visible.count = 1;
});

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

function mount(id: string) {
  // A JSON node's edit: the cell carries the outline, and no layer covers it.
  const editing = signal<{ rowIndex: number; columnId: string; target: 'node' } | null>(null);
  const result: any = {
    version: 1,
    providerId: 'postgresql',
    operationId: id,
    status: 'success',
    statementClass: 'read',
    resultLimit: 1000,
    payload: {
      kind: 'tabular',
      columns: [
        { id: 'c0', ordinal: 0, name: 'value', typeName: 'text', category: 'text', format: 'x' }
      ],
      rows: [['a'], ['b'], ['c']],
      completeness: { rowsComplete: true, valuesComplete: true, reason: 'complete' }
    }
  };
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: id,
      record: signal<any>({
        table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 }
      }),
      result: signal(result),
      previous: signal(false),
      runs: { placed: signal(new Map()), execute: vi.fn() } as any
    });
    return {
      grid,
      menus: createResultMenus(ctx, {
        grid,
        result: signal(result),
        tabId: id,
        connectionId: signal('pg')
      })
    };
  });
  const controller = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
      modals: { openRegistry: vi.fn() },
      clipboard: { writeText: async () => {} }
    } as any,
    props: undefined as never
  });
  const edit: any = {
    editing: signal(null),
    // The grid outlines and scrolls to the cell under any edit.
    active: editing,
    node: { editing: signal(null) },
    draft: signal(null),
    facts: signal(null),
    conflictToken: signal(null),
    canDelete: signal(false),
    markOf: () => undefined,
    start: () => null
  };
  const view = render(
    <ProviderResultGrid
      result={result}
      grid={controller.api.grid}
      menus={controller.api.menus}
      edit={edit}
    />
  );
  return { view, editing };
}

// The virtualizer keeps the row under edit drawn, so its cell is there before the scroll reaches
// it.
it('scrolls to a row that is not on the screen, and keeps the row under edit drawn', async () => {
  const { editing, view } = mount('first');
  expect(view.container.querySelectorAll('[role="rowgroup"] [role="row"]')).toHaveLength(1);
  act(() => editing.set({ rowIndex: 2, columnId: 'c0', target: 'node' }));
  expect(scrolled).toHaveBeenCalledWith(2, { align: 'auto' });
  await frame();
  expect(view.container.querySelectorAll('[role="rowgroup"] [role="row"]')).toHaveLength(2);
  expect(view.container.querySelector('.tv-cell--editing')).not.toBeNull();
});

it("scrolls the edited cell in its own grid, never another grid's", async () => {
  const first = mount('first');
  act(() => first.editing.set({ rowIndex: 0, columnId: 'c0', target: 'node' }));
  await frame();
  const own = first.view.container.querySelector('.tv-cell--editing') as HTMLElement;
  const firstScroll = vi.fn();
  own.scrollIntoView = firstScroll;
  const second = mount('second');
  act(() => second.editing.set({ rowIndex: 0, columnId: 'c0', target: 'node' }));
  const theirs = second.view.container.querySelector('.tv-cell--editing') as HTMLElement;
  const secondScroll = vi.fn();
  theirs.scrollIntoView = secondScroll;
  await frame();
  expect(firstScroll).not.toHaveBeenCalled();
  expect(secondScroll).toHaveBeenCalledTimes(1);
});
