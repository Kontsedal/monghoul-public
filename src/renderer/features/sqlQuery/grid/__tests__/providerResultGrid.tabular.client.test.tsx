import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { redisColumnLook } from '@renderer/features/redis/redisColumnLook';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { TabularGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { ProviderRawView } from '@renderer/features/sqlQuery/resultArea/providerResultParts';
import { HEADER_DETAIL_ATTR } from '@renderer/results/views/tableView/columnAutoFit';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import {
  type ColumnLookOf,
  neutralColumnLook
} from '@renderer/workspace/providers/sql/sqlColumnLook';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult, TabularPayload } from '@shared/providers/sql/sqlResult';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The grid of a table that no SQL result holds: a payload with no engine draws its headers with no
 * type detail, each cell kind by its category (a number, text, NULL, bytes, a cut value) with no
 * engine colour, and the raw view prints its exact JSON. Its copies are the payload copy functions'
 * (`tabularNoEngine.client.test.ts`).
 */

vi.mock('@renderer/primitives/display/jsonViewer', () => ({
  JSONViewer: ({ value }: { value: string }) => <pre data-testid="json-viewer">{value}</pre>
}));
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

afterEach(() => cleanup());

const col = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName: '',
  category,
  format: ''
});

const PAYLOAD: TabularPayload = {
  kind: 'tabular',
  columns: [col(0, 'field', 'text'), col(1, 'value', 'integer')],
  rows: [
    ['f1', '18446744073709551617'],
    [null, { kind: 'bytes', hex: '00ff', originalBytes: 2 }],
    [{ kind: 'truncated', prefix: 'lo', originalBytes: 9000 }, '1']
  ],
  completeness: {
    rowsComplete: true,
    valuesComplete: false,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
};

function mount(look: ColumnLookOf = neutralColumnLook) {
  const result = signal<SqlResult | null>(null);
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: signal({
        table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 10 },
        view: 'table'
      } as unknown as ProviderQueryTab),
      result,
      tabular: { payload: signal(PAYLOAD), resultKey: signal('redis:k1') },
      previous: signal(false),
      runs: { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions
    });
    return {
      grid,
      menus: createResultMenus(ctx, { result, grid, tabId: 't1', connectionId: signal('rd1') })
    };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast: { error: vi.fn(), success: vi.fn() },
      clipboard: { writeText: async () => {} }
    } as never,
    props: undefined as never
  });
  render(
    <TabularGrid
      grid={c.api.grid}
      menus={c.api.menus}
      payload={PAYLOAD}
      operationId="redis:k1"
      look={look}
    />
  );
}

describe('TabularGrid', () => {
  it('names each column with no type detail, and draws each cell kind by its category', () => {
    mount();
    expect(screen.getByTestId('table-header-c0')).toHaveTextContent(/^field$/);
    expect(
      screen.getByTestId('table-sort-c1').querySelector(`[${HEADER_DETAIL_ATTR}]`)
    ).toHaveTextContent(/^$/);
    const grid = screen.getByRole('grid');
    // The big number keeps every digit and right-aligns, with no engine's type colour.
    const big = within(grid).getByTestId('cell value, row 1');
    expect(big).toHaveTextContent('18446744073709551617');
    expect(big).toHaveClass('tv-cell--numeric');
    expect((big.querySelector('.tv-cell__content') as HTMLElement).style.color).not.toContain(
      'mongo-type-long'
    );
    expect(grid.querySelector('[data-null="true"]')).toHaveTextContent('NULL');
    expect(
      within(grid).getByTestId('cell value, row 2').querySelector('[data-bytes]')
    ).not.toBeNull();
    expect(
      within(grid).getByTestId('cell field, row 3').querySelector('[data-truncated="true"]')
    ).toHaveTextContent('cut');
  });

  it('a look with a display draws it, with no bytes badge; the SQL look keeps the badge', () => {
    mount(redisColumnLook);
    const grid = screen.getByRole('grid');
    const bytes = within(grid).getByTestId('cell value, row 2');
    expect(bytes.querySelector('[data-display="true"]')).toHaveTextContent('\\x00\\xff');
    expect(bytes.querySelector('[data-bytes]')).toBeNull();
    // A null cell of the Redis look is dim words, not SQL NULL.
    expect(grid.querySelector('[data-null="true"]')).toBeNull();
    expect(within(grid).getByTestId('cell field, row 2')).toHaveTextContent('(none)');
  });

  it('the raw view prints the exact JSON of the payload', () => {
    render(<ProviderRawView result={PAYLOAD} />);
    const json = JSON.parse(screen.getByTestId('json-viewer').textContent ?? '');
    expect(json.rows[0]).toEqual(['f1', '18446744073709551617']);
    expect(json.columns.map((column: SqlColumn) => column.name)).toEqual(['field', 'value']);
  });
});
