import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult, TabularPayload } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The grid controller over a table that no SQL result holds: it draws the payload's columns and
 * rows, sorts and pages them, and starts again on a new key; with no result it has no rerun and no
 * Load more.
 */

const col = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName: '',
  category,
  format: ''
});

/** Numbers whose text order is not their number order. */
const VALUES = ['10', '9', '100', '2', '30'];

const payloadOf = (n: number): TabularPayload => ({
  kind: 'tabular',
  columns: [col(0, 'field', 'text'), col(1, 'value', 'integer')],
  rows: Array.from({ length: n }, (_, i) => [`f${i}`, VALUES[i % VALUES.length] as string]),
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
});

function setup(first: TabularPayload, providerId?: string) {
  const payload = signal<TabularPayload | null>(first);
  const resultKey = signal<string | null>('k1');
  const host = defineController((ctx) =>
    createProviderGrid(ctx, {
      tabId: 't1',
      record: signal({
        table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 2 },
        view: 'table',
        ...(providerId === undefined ? {} : { providerId })
      } as unknown as ProviderQueryTab),
      result: signal<SqlResult | null>(null),
      tabular: { payload, resultKey },
      previous: signal(false),
      runs: { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions
    })
  );
  const c = createTestController(host, { deps: {} as never, props: undefined as never });
  return { grid: c.api, payload, resultKey, c };
}

describe('a grid over a payload', () => {
  it('draws, sorts and pages the payload; no result means no rerun and no window', () => {
    const { grid, c } = setup(payloadOf(5));
    expect(grid.payload.peek()?.rows).toHaveLength(5);
    expect(grid.columns.peek().map((column) => column.name)).toEqual(['field', 'value']);
    expect(grid.pageCount.peek()).toBe(3);
    expect(grid.pageIndexes.peek()).toEqual([0, 1]);
    grid.setSort('c1', 'asc');
    // An integer column sorts by number: 2 and 9 first, where a text sort gives 10 and 100.
    expect(grid.pageIndexes.peek()).toEqual([3, 1]);
    expect(grid.rerunAvailable.peek()).toBe(false);
    expect(grid.pager.peek()).toBeNull();
    c.dispose();
  });

  it('a new key starts on the first page and clears the selection; the same key keeps them', () => {
    const { grid, payload, resultKey, c } = setup(payloadOf(5));
    grid.setPage(2);
    grid.rowSelection.toggle(2);
    // A new table under the same key, such as Load more of a hash, keeps the page.
    payload.set(payloadOf(6));
    expect(grid.page.peek()).toBe(2);
    expect(grid.rowSelection.selected.peek().size).toBe(1);
    resultKey.set('k2');
    expect(grid.page.peek()).toBe(1);
    expect(grid.rowSelection.selected.peek().size).toBe(0);
    c.dispose();
  });
});

describe('Find on a date column', () => {
  it('matches the text the cell draws in the date display format, so each match is highlighted', async () => {
    const { setCurrentDateDisplayFormat } = await import('@renderer/utils/dateDisplayText');
    setCurrentDateDisplayFormat('iso');
    const dates: TabularPayload = {
      ...payloadOf(0),
      columns: [col(0, 'day', 'date'), col(1, 'at', 'timestamp')],
      rows: [
        ['2026-10-01', '2026-10-01 07:43:00'],
        ['2026-10-02', '2026-10-02 08:00:00']
      ]
    };
    const { grid, c } = setup(dates);
    // ISO draws the T: the drawn text matches, the server's space does not.
    grid.setSearch('10-01t07');
    expect(grid.matchCount.peek()).toBe(1);
    expect([...(grid.pageMatches.peek().get(0) ?? [])]).toEqual([1]);
    grid.setSearch('10-01 07');
    expect(grid.matchCount.peek()).toBe(0);
    c.dispose();
  });

  it('matches the date an instant column draws, not the server text', async () => {
    const { dateDisplayParts, setCurrentDateDisplayFormat } = await import(
      '@renderer/utils/dateDisplayText'
    );
    setCurrentDateDisplayFormat('iso');
    const instants: TabularPayload = {
      ...payloadOf(0),
      // `timestamptz` (OID 1184): PostgreSQL's instant.
      columns: [{ ...col(0, 'at', 'timestamp'), typeOid: 1184 }],
      rows: [['2026-10-01 07:43:00+00'], ['2026-10-02 08:00:00+00']]
    };
    const { grid, c } = setup(instants, 'postgresql');
    const drawn = dateDisplayParts(new Date('2026-10-01T07:43:00Z')).main;
    grid.setSearch(drawn);
    expect(grid.matchCount.peek()).toBe(1);
    // The server's text with its zone is not what the cell draws.
    grid.setSearch('07:43:00+00');
    expect(grid.matchCount.peek()).toBe(0);
    // A format change redraws the cells, and Find follows it.
    grid.setSearch(drawn);
    expect(grid.matchCount.peek()).toBe(1);
    setCurrentDateDisplayFormat('unix');
    expect(grid.matchCount.peek()).toBe(0);
    setCurrentDateDisplayFormat('iso');
    c.dispose();
  });
});
