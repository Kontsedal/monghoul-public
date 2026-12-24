import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createRedisTable } from '@renderer/features/redis/redisTable';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * One table of a Redis value: the result grid over a payload with no tab record, so nothing is
 * saved; the header has no type; the copy-only menus; a new key starts on the first page.
 */

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const payloadOf = (rows: SqlCell[][]): TabularPayload => ({
  kind: 'tabular',
  columns: ['field', 'value'].map((name, ordinal) => ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName: 'bulk',
    format: 'redis-text',
    category: 'text' as const
  })),
  rows,
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
});

function setup() {
  const payload = signal<TabularPayload | null>(
    payloadOf(
      Array.from({ length: 150 }, (_, i) => [
        `f${i}`,
        i === 1 ? { kind: 'bytes', hex: 'ff00', originalBytes: 2 } : `v${i}`
      ])
    )
  );
  const resultKey = signal<string | null>('a:hash');
  const updateView = vi.fn(async () => undefined);
  const writeText = vi.fn(async (_text: string) => undefined);
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const def = defineController((ctx) => createRedisTable(ctx, { tabId: 't1', payload, resultKey }));
  const c = createTestController(def, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: updateView } } },
      clipboard: { writeText },
      toast,
      modals: { openRegistry: vi.fn() }
    } as never,
    props: undefined as never
  });
  return { c, payload, resultKey, updateView, writeText, toast };
}

describe('createRedisTable', () => {
  it('draws the payload with no header type, and saves nothing while the user sorts, pages and sizes', async () => {
    const t = setup();
    const { grid } = t.c.api;
    expect(grid.columns.peek().map((column) => [column.name, column.typeName])).toEqual([
      ['field', ''],
      ['value', '']
    ]);
    grid.setSort('c0', 'desc');
    grid.setPage(2);
    grid.setPageSize(50);
    grid.togglePin('c0');
    // Fullscreen too stays in this window: a console's result fills the tab.
    grid.setFullscreen('tab');
    expect(grid.fullscreen.peek()).toBe('tab');
    await settle();
    // No tab record and no run behind the table: no providerTabs route.
    expect(t.updateView).not.toHaveBeenCalled();
    expect(grid.rerunAvailable.peek()).toBe(false);
    t.c.dispose();
  });

  it('keeps a page size in this window and pages the loaded rows by it', () => {
    const t = setup();
    const { grid } = t.c.api;
    expect(grid.pageSize.peek()).toBe(100);
    expect(grid.pageCount.peek()).toBe(2);
    grid.setPageSize(50);
    expect(grid.pageSize.peek()).toBe(50);
    expect(grid.pageCount.peek()).toBe(3);
    expect(grid.pageIndexes.peek()).toHaveLength(50);
    // A size over the loaded rows is one page.
    grid.setPageSize(500);
    expect(grid.pageCount.peek()).toBe(1);
    expect(t.updateView).not.toHaveBeenCalled();
    t.c.dispose();
  });

  it('a new key starts on the first page; Load more under the same key keeps it', () => {
    const t = setup();
    const { grid } = t.c.api;
    grid.setPage(2);
    t.payload.set(payloadOf(Array.from({ length: 250 }, (_, i) => [`f${i}`, 'v'])));
    expect(grid.page.peek()).toBe(2);
    t.resultKey.set('b:hash');
    expect(grid.page.peek()).toBe(1);
    t.c.dispose();
  });

  it('copies a bytes cell as base64 with its byte count, and a row as JSON', async () => {
    const t = setup();
    const { menus } = t.c.api;
    menus.dispatch('result.copyValue', {
      kind: 'cell',
      operationId: 'a:hash',
      rowIndex: 1,
      columnId: 'c1'
    });
    menus.dispatch('result.copyRowJson', { kind: 'row', operationId: 'a:hash', rowIndex: 0 });
    // A target of another key is gone.
    expect(
      menus.dispatch('result.copyRowJson', { kind: 'row', operationId: 'old:key', rowIndex: 0 })
    ).toBe(false);
    await settle();
    expect(t.writeText.mock.calls[0]).toEqual(['/wA=']);
    expect(t.toast.success.mock.calls[0]?.[0]).toBe(
      'Copied. The value is not UTF-8 text: the copy is the base64 of its 2 bytes.'
    );
    // The row's JSON is the lossless table form, as a SQL result's is.
    expect(JSON.parse(t.writeText.mock.calls[1]?.[0] as string).rows).toEqual([['f0', 'v0']]);
    t.c.dispose();
  });

  it('an empty cell copies empty text under Copy Value, not SQL NULL', async () => {
    const t = setup();
    t.payload.set(payloadOf([['f0', null]]));
    const target = { kind: 'cell' as const, operationId: 'a:hash', rowIndex: 0, columnId: 'c1' };
    const labels = t.c.api.menus
      .sectionsFor(target)
      .flatMap((section) => section.items.map((item) => item.label));
    expect(labels).toContain('Copy Value');
    expect(labels).not.toContain('Copy NULL');
    t.c.api.menus.dispatch('result.copyValue', target);
    await settle();
    expect(t.writeText.mock.calls[0]).toEqual(['']);
    t.c.dispose();
  });

  it('the menus hold copy rows only: no edit, filter, refresh, open table or export', () => {
    const t = setup();
    const ids = (kind: 'cell' | 'row' | 'background' | 'selection') =>
      t.c.api.menus
        .sectionsFor({ kind, operationId: 'a:hash', rowIndex: 0, columnId: 'c0' })
        .flatMap((section) => section.items.map((item) => item.id));
    // No Copy Column Name in a cell: the column names are fixed words.
    expect(ids('cell')).toEqual(['result.inspectValue', 'result.copyValue', 'result.selectRow']);
    expect(ids('row')).toEqual(['result.selectRow', 'result.copyRowJson', 'result.copyRowTsv']);
    expect(ids('background')).toEqual(['result.copyResultJson']);
    expect(t.c.api.menus.node.sectionsFor({} as never)).toEqual([]);
    t.c.dispose();
  });

  it("extras end a cell's and a row's menu only", () => {
    const sectionsFor = vi.fn((target: { rowIndex?: number }) => [
      { id: 'redis-edit', items: [{ id: `edit:${target.rowIndex}`, label: 'Edit Value' }] }
    ]);
    const def = defineController((ctx) =>
      createRedisTable(ctx, {
        tabId: 't1',
        payload: signal(payloadOf([['f0', 'v0']])),
        resultKey: signal('a:hash'),
        extras: { sectionsFor }
      })
    );
    const c = createTestController(def, {
      deps: {
        trpc: { providerTabs: { updateView: { mutate: async () => undefined } } },
        clipboard: { writeText: async () => undefined },
        toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
        modals: { openRegistry: vi.fn() }
      } as never,
      props: undefined as never
    });
    const sections = (kind: 'cell' | 'row' | 'header' | 'selection' | 'background') =>
      c.api.menus
        .sectionsFor({ kind, operationId: 'a:hash', rowIndex: 0, columnId: 'c0' })
        .map((section) => section.id);
    expect(sections('cell')).toEqual(['inspect', 'copy', 'document-actions', 'redis-edit']);
    expect(sections('row')).toEqual(['select', 'copy', 'redis-edit']);
    expect(sections('header')).not.toContain('redis-edit');
    expect(sections('selection')).not.toContain('redis-edit');
    expect(sections('background')).not.toContain('redis-edit');
    // The extras get the target, with its row.
    expect(sectionsFor.mock.calls.map(([target]) => target.rowIndex)).toEqual([0, 0]);
    c.dispose();
  });
});
