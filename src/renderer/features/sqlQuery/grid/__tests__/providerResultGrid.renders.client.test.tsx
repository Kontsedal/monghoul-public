import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The grid draws a memoized row (`SqlGridRow`) per virtual item, so a change that no row shows
 * must draw no row again. A callback or a map the grid passes that is new on each render would
 * draw every row on every keystroke in the find bar. This counts the row draws.
 */

const { draws } = vi.hoisted(() => ({ draws: new Map<number, number>() }));
vi.mock('@renderer/features/sqlQuery/grid/providerGridRow', async () => {
  const { memo } = await import('react');
  return {
    SqlGridRow: memo(function CountedRow({ rowIndex }: { rowIndex: number }) {
      draws.set(rowIndex, (draws.get(rowIndex) ?? 0) + 1);
      return <div data-testid={`counted-${rowIndex}`} />;
    })
  };
});
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));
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

afterEach(() => {
  cleanup();
  draws.clear();
});

const COLUMNS = [
  { id: 'c0', ordinal: 0, name: 'id', typeOid: 20, typeName: 'int8', category: 'integer' },
  { id: 'c1', ordinal: 1, name: 'name', typeOid: 25, typeName: 'text', category: 'text' }
] as unknown as SqlColumn[];

const RESULT: SqlResult = {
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
    columns: COLUMNS,
    rows: [
      ['1', 'a'],
      ['2', 'b'],
      ['3', 'c']
    ],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
} as SqlResult;

function mount() {
  const tab = signal({
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 50 },
    view: 'table'
  } as unknown as ProviderQueryTab);
  const runs = { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions;
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: tab,
      result: signal(RESULT),
      previous: signal(false),
      runs
    });
    return {
      grid,
      menus: createResultMenus(ctx, {
        result: signal(RESULT),
        grid,
        tabId: 't1',
        connectionId: signal('pg')
      })
    };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
      modals: { openRegistry: vi.fn() },
      clipboard: { writeText: async () => {} }
    } as never,
    props: undefined as never
  });
  render(<ProviderResultGrid grid={c.api.grid} menus={c.api.menus} result={RESULT} />);
  return c.api.grid;
}

describe('the SQL grid rows', () => {
  it('draw once, and not again when the find bar opens and takes typing', () => {
    const grid = mount();
    expect([...draws.values()]).toEqual([1, 1, 1]);

    act(() => grid.toggleSearch());
    act(() => grid.setSearchInput('zz'));

    expect([...draws.values()]).toEqual([1, 1, 1]);
  });
});
