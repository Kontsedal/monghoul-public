import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createRedisTable } from '@renderer/features/redis/redisTable';
import type { ResultTarget } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * The menus of a table no SQL result holds, on a Redis value's table: what a copy of a row, a
 * selection or the whole table writes and the notes its toast adds, Show Diff of the selected
 * rows, the header's Copy Column Name, and the target a right-click on a selected row gives.
 */

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const KEY = 'a:hash';

function payloadOf(rows: SqlCell[][]): TabularPayload {
  return {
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
  };
}

const CUT: SqlCell = { kind: 'truncated', prefix: 'long va', originalBytes: 40_000 };
const BYTES: SqlCell = { kind: 'bytes', hex: 'ff00', originalBytes: 2 };

function setup(rows: SqlCell[][]) {
  const writeText = vi.fn(async (_text: string) => undefined);
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const openRegistry = vi.fn();
  const def = defineController((ctx) =>
    createRedisTable(ctx, {
      tabId: 't1',
      payload: signal(payloadOf(rows)),
      resultKey: signal<string | null>(KEY)
    })
  );
  const c = createTestController(def, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => undefined } } },
      clipboard: { writeText },
      toast,
      modals: { openRegistry }
    } as never,
    props: undefined as never
  });
  const { grid, menus } = c.api;
  const target = (kind: ResultTarget['kind'], patch: Partial<ResultTarget> = {}) =>
    ({ kind, operationId: KEY, ...patch }) as ResultTarget;
  const labels = (t: ResultTarget) =>
    menus.sectionsFor(t).flatMap((section) => section.items.map((item) => item.label));
  return { c, grid, menus, writeText, toast, openRegistry, target, labels };
}

describe('copies of the table', () => {
  it('a selection copied as TSV says which values are cut, are bytes and are empty', async () => {
    const t = setup([
      ['f0', CUT],
      ['f1', BYTES],
      ['f2', null]
    ]);
    t.grid.selectRow(0);
    t.grid.selectRow(2, { shift: true });
    expect(t.labels(t.target('selection'))).toEqual([
      'Copy 3 Rows as TSV',
      'Copy 3 Rows as JSON',
      'Show Diff',
      'Clear Selection'
    ]);
    t.menus.dispatch('result.copySelectionTsv', t.target('selection'));
    await settle();
    // The header and the three rows.
    expect(t.writeText.mock.calls[0]![0].trimEnd().split('\n')).toHaveLength(4);
    expect(t.toast.success).toHaveBeenLastCalledWith(
      'Copied. Some values are cut: the copy holds their start. Some values are bytes that are not UTF-8 text: the copy writes them as \\x and their hex. Empty cells are empty fields.'
    );
  });

  it('the same selection as JSON says only what is cut, and one row only what that row holds', async () => {
    const t = setup([
      ['f0', CUT],
      ['f1', BYTES]
    ]);
    t.grid.selectRow(0);
    t.grid.selectRow(1, { shift: true });
    t.menus.dispatch('result.copySelectionJson', t.target('selection'));
    t.menus.dispatch('result.copyRowTsv', t.target('row', { rowIndex: 1 }));
    t.menus.dispatch('result.copyRowJson', t.target('row', { rowIndex: 1 }));
    await settle();
    expect(t.toast.success.mock.calls.map(([message]) => message)).toEqual([
      'Copied. Some values are cut: the copy holds their start.',
      'Copied. Some values are bytes that are not UTF-8 text: the copy writes them as \\x and their hex.',
      'Copied to clipboard'
    ]);
  });

  it('Copy Table as JSON writes every row, and a clipboard that refuses says so', async () => {
    const t = setup([
      ['f0', 'a'],
      ['f1', 'b']
    ]);
    t.menus.dispatch('result.copyResultJson', t.target('background'));
    await settle();
    expect(JSON.parse(t.writeText.mock.calls[0]![0]).rows).toEqual([
      ['f0', 'a'],
      ['f1', 'b']
    ]);
    t.writeText.mockRejectedValueOnce(new Error('denied'));
    t.menus.dispatch('result.copyResultJson', t.target('background'));
    await settle();
    expect(t.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
  });

  it("a cut cell's copy is named Copy Prefix and says it holds the start", async () => {
    const t = setup([['f0', CUT]]);
    const cell = t.target('cell', { rowIndex: 0, columnId: 'c1' });
    expect(t.labels(cell)).toContain('Copy Prefix');
    t.menus.dispatch('result.copyValue', cell);
    await settle();
    expect(t.toast.success).toHaveBeenCalledWith(
      'Copied. The value is cut: the copy holds its start.'
    );
  });

  it("the header copies its column's name", async () => {
    const t = setup([['f0', 'a']]);
    const sections = t.menus.sectionsFor(t.target('header', { columnId: 'c1' }));
    const copyName = sections.flatMap((s) => s.items).find((item) => item.id === 'copy-key');
    copyName!.onClick!();
    await settle();
    expect(t.writeText).toHaveBeenCalledWith('value');
  });
});

describe('Show Diff and the selection', () => {
  it('Show Diff opens the diff of the selected rows, labelled by row; one row offers none', () => {
    const t = setup([
      ['f0', 'a'],
      ['f1', 'b'],
      ['f2', 'c']
    ]);
    t.grid.selectRow(1);
    expect(t.labels(t.target('selection'))).not.toContain('Show Diff');
    t.grid.selectRow(2, { shift: true });
    t.menus.dispatch('result.diffRows', t.target('selection'));
    expect(t.openRegistry).toHaveBeenCalledOnce();
    const [id, props] = t.openRegistry.mock.calls[0]!;
    expect(id).toBe('document-diff');
    expect(props.rows).toHaveLength(2);
    expect(props.defaultLabel).toBe('__row__');
    t.menus.dispatch('result.clearSelection', t.target('selection'));
    expect(t.grid.selectionCount.peek()).toBe(0);
  });

  it('a right-click on a row of a selection of many is a selection; elsewhere it selects that row', () => {
    const t = setup([
      ['f0', 'a'],
      ['f1', 'b'],
      ['f2', 'c']
    ]);
    t.grid.selectRow(0);
    t.grid.selectRow(1, { shift: true });
    expect(t.menus.cellTarget(KEY, 1, 'c0')).toEqual({ kind: 'selection', operationId: KEY });
    expect(t.menus.rowTarget(KEY, 0)).toEqual({ kind: 'selection', operationId: KEY });
    expect(t.menus.rowTarget(KEY, 2)).toEqual({ kind: 'row', operationId: KEY, rowIndex: 2 });
    expect(t.grid.selectionPart()).toEqual({ rows: [2] });
    expect(t.menus.cellTarget(KEY, 0, 'c1')).toEqual({
      kind: 'cell',
      operationId: KEY,
      rowIndex: 0,
      columnId: 'c1'
    });
    expect(t.grid.selectionPart()).toEqual({ rows: [0] });
    // Select Row from a menu selects that row.
    t.menus.dispatch('result.selectRow', t.target('row', { rowIndex: 2 }));
    expect(t.grid.selectionPart()).toEqual({ rows: [2] });
  });
});
