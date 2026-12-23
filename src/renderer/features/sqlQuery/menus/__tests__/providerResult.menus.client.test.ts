import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  CARRIAGE_RETURN_TEXT,
  createProviderEdit
} from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  BUSY_DRAFT_TEXT,
  createProviderMutation
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { ProviderFilter } from '@renderer/features/sqlQuery/menus/providerQuery.filter';
import {
  cellCopyText,
  partHasBytes,
  partHasCut,
  partJson,
  partTsv,
  tsvField
} from '@renderer/features/sqlQuery/menus/providerResult.copy';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { createAppEvents } from '@renderer/platform/events';
import {
  EXPORT_BUTTON_HIDDEN_TEXT,
  type ExportResultDropdownApi
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import { headerMenu } from '@renderer/results/resultViewer.headerActions';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import {
  type SqlCell,
  type SqlColumn,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

const openProviderDraft = vi.hoisted(() => vi.fn(async () => 'browse-tab'));
vi.mock('@renderer/workspace/providers/openProviderDraft', () => ({ openProviderDraft }));

/**
 * The result menus of a PostgreSQL draft: the copy texts, the sections of each target, the
 * selection rules and the target bound to its result.
 */

const col = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeOid: 20,
  typeName: category,
  format: 'postgres-text',
  category
});

const COLUMNS = [col(0, 'id', 'integer'), col(1, 'id', 'text'), col(2, 'note', 'text')];
const ROWS: SqlCell[][] = [
  ['9007199254740993', 'a', null],
  ['2', '', 'tab\there'],
  ['10', 'null', { kind: 'truncated', prefix: 'long', originalBytes: 9_000_000 }]
];

function resultOf(operationId = 'op-1', rows = ROWS): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId,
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
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: false,
        reason: 'value-limit',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

describe('the copy texts', () => {
  it('TSV: a header row, ordinal order, NULL empty, a tab quoted, exact int8 text', () => {
    expect(partTsv(resultOf(), { rows: [0, 1] })).toBe(
      'id\tid\tnote\n9007199254740993\ta\t\n2\t\t"tab\there"\n'
    );
    expect(tsvField('say "hi"')).toBe('"say ""hi"""');
    expect(tsvField('line\nbreak')).toBe('"line\nbreak"');
    expect(tsvField(null)).toBe('');
  });

  it('JSON: the columns, rows and completeness of the copied part; duplicate names stay apart', () => {
    const json = JSON.parse(partJson(resultOf(), { rows: [2], columnIds: ['c2', 'c0'] }));
    expect(json.columns.map((c: SqlColumn) => c.id)).toEqual(['c0', 'c2']);
    expect(json.rows).toEqual([
      ['10', { kind: 'truncated', prefix: 'long', originalBytes: 9_000_000 }]
    ]);
    expect(json.completeness).toEqual({
      rowsComplete: false,
      valuesComplete: false,
      reason: 'value-limit'
    });
    const whole = JSON.parse(partJson(resultOf(), { rows: [0, 1] }));
    expect(whole.columns.map((c: SqlColumn) => c.name)).toEqual(['id', 'id', 'note']);
    expect(whole.completeness.valuesComplete).toBe(true);
  });

  it('a bytes cell in the part is named, and copies as \\x and its hex', () => {
    const rows: SqlCell[][] = [['1', { kind: 'bytes', hex: 'ff41', originalBytes: 2 }, null]];
    expect(partHasBytes(resultOf('op-1', rows), { rows: [0] })).toBe(true);
    expect(partHasBytes(resultOf('op-1', rows), { rows: [0], columnIds: ['c0'] })).toBe(false);
    expect(partHasBytes(resultOf(), { rows: [0, 1, 2] })).toBe(false);
    expect(cellCopyText({ kind: 'bytes', hex: 'ff41', originalBytes: 2 })).toBe('\\xff41');
    // JSON keeps the typed cell, so it needs no note.
    expect(JSON.parse(partJson(resultOf('op-1', rows), { rows: [0] })).rows[0][1]).toEqual({
      kind: 'bytes',
      hex: 'ff41',
      originalBytes: 2
    });
  });

  it('a cut cell in the part is named; Copy value of NULL copies NULL', () => {
    expect(partHasCut(resultOf(), { rows: [2] })).toBe(true);
    expect(partHasCut(resultOf(), { rows: [2], columnIds: ['c0'] })).toBe(false);
    expect(cellCopyText(null)).toBe('NULL');
    expect(cellCopyText('')).toBe('');
    expect(cellCopyText({ kind: 'truncated', prefix: 'p', originalBytes: 9 })).toBe('p');
  });

  it("a ClickHouse result copies each value's exact text, and names a cut", () => {
    const ch = (ordinal: number, name: string, typeName: string, category: SqlColumn['category']) =>
      ({
        id: `c${ordinal}`,
        ordinal,
        name,
        typeName,
        format: 'clickhouse-json',
        category
      }) as SqlColumn;
    const result: SqlResult = {
      ...resultOf(),
      providerId: 'clickhouse',
      payload: {
        kind: 'tabular',
        columns: [
          ch(0, 'u', 'UInt256', 'integer'),
          ch(1, 'd', 'Decimal(38, 10)', 'decimal'),
          ch(2, 'at', "DateTime64(3, 'Asia/Kolkata')", 'timestamp'),
          ch(3, 'a', 'Array(Int64)', 'json'),
          ch(4, 'b', 'String', 'text')
        ],
        rows: [
          [
            '115792089237316195423570985008687907853269984665640564039457584007913129639935',
            '1.2500000000',
            '2026-10-24 08:05:00.123',
            '[9223372036854775807,-1]',
            '\\xff41'
          ],
          [
            null,
            '0.0000000000',
            '1970-01-01 05:30:00.000',
            '[]',
            { kind: 'truncated', prefix: 'big', originalBytes: 2_000_000 }
          ]
        ],
        completeness: {
          rowsComplete: true,
          valuesComplete: false,
          reason: 'value-limit',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    expect(partTsv(result, { rows: [0] })).toBe(
      'u\td\tat\ta\tb\n115792089237316195423570985008687907853269984665640564039457584007913129639935\t1.2500000000\t2026-10-24 08:05:00.123\t[9223372036854775807,-1]\t\\xff41\n'
    );
    const json = JSON.parse(partJson(result, { rows: [0, 1], columnIds: ['c1', 'c3'] }));
    expect(json.rows).toEqual([
      ['1.2500000000', '[9223372036854775807,-1]'],
      ['0.0000000000', '[]']
    ]);
    expect(partHasCut(result, { rows: [1] })).toBe(true);
    expect(partHasCut(result, { rows: [1], columnIds: ['c0', 'c1'] })).toBe(false);
  });
});

function setup(
  options: {
    placed?: boolean;
    sourceRelation?: (input: unknown) => Promise<unknown>;
    filter?: ProviderFilter;
    exportMenu?: ExportResultDropdownApi;
  } = {}
) {
  const copied: string[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const opened: Array<{ id: string; props: unknown }> = [];
  const executed: unknown[] = [];
  const views: unknown[] = [];
  const result = signal(resultOf());
  const tab = signal({
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
    view: 'table'
  } as unknown as ProviderQueryTab);
  const runs = {
    placed: signal(
      new Map(
        options.placed
          ? [
              [
                't1',
                {
                  operationId: 'op-1',
                  executedText: 'x',
                  sourceStartUtf16: 0,
                  sourceEndUtf16: 9,
                  prefixUtf16: 0
                }
              ]
            ]
          : []
      )
    ),
    execute: vi.fn(async (...args: unknown[]) => {
      executed.push(args);
      return 'ran';
    })
  } as unknown as RunSubmissions;
  // Any tRPC call fails the case: a menu reads only the loaded result.
  const trpc = new Proxy(
    {},
    {
      get: (_t, route) =>
        route === 'providerTabs'
          ? {
              updateView: { mutate: async (vars: unknown) => views.push(vars) },
              // Open table's route, called only by its handler.
              sourceRelation: {
                query:
                  options.sourceRelation ??
                  (async () => {
                    throw new Error('sourceRelation was called');
                  })
              }
            }
          : new Proxy(
              {},
              {
                get: () => {
                  throw new Error(`tRPC ${String(route)} was called`);
                }
              }
            )
    }
  );
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: tab,
      result,
      previous: signal(false),
      runs
    });
    return {
      grid,
      menus: createResultMenus(ctx, {
        result,
        grid,
        tabId: 't1',
        connectionId: signal('pg-1'),
        ...(options.filter ? { filter: options.filter } : {}),
        ...(options.exportMenu ? { exportMenu: options.exportMenu } : {})
      })
    };
  });
  const c = createTestController(host, {
    deps: {
      trpc,
      toast,
      clipboard: { writeText: async (text: string) => copied.push(text) },
      modals: { openRegistry: (id: string, props: unknown) => opened.push({ id, props }) }
    } as never,
    props: undefined as never
  });
  return { ...c.api, result, copied, toast, opened, executed, views, c };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const ids = (sections: ReturnType<ReturnType<typeof setup>['menus']['sectionsFor']>) =>
  sections.flatMap((section) => section.items.map((item) => item.id));
const labelOf = (
  sections: ReturnType<ReturnType<typeof setup>['menus']['sectionsFor']>,
  id: string
) => sections.flatMap((s) => s.items).find((item) => item.id === id);

describe('the menus of each target', () => {
  it('a cell: inspect, copy (NULL and Prefix labels), column name, select row; no database call', async () => {
    const { menus, copied, opened, toast } = setup();
    const cell = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' } as const;
    expect(ids(menus.sectionsFor(cell))).toEqual([
      'result.inspectValue',
      'result.copyValue',
      'result.copyFieldName',
      'result.selectRow'
    ]);
    expect(labelOf(menus.sectionsFor(cell), 'result.copyValue')?.label).toBe('Copy Value');
    expect(labelOf(menus.sectionsFor({ ...cell, columnId: 'c2' }), 'result.copyValue')?.label).toBe(
      'Copy NULL'
    );
    expect(
      labelOf(menus.sectionsFor({ ...cell, rowIndex: 2, columnId: 'c2' }), 'result.copyValue')
        ?.label
    ).toBe('Copy Prefix');
    menus.dispatch('result.copyValue', cell);
    menus.dispatch('result.copyFieldName', { ...cell, columnId: 'c1' });
    menus.dispatch('result.copyValue', { ...cell, rowIndex: 2, columnId: 'c2' });
    await flush();
    expect(copied).toEqual(['9007199254740993', 'id', 'long']);
    expect(toast.success).toHaveBeenLastCalledWith(
      'Copied. Some values are cut: the copy holds their start.'
    );
    menus.dispatch('result.inspectValue', cell);
    expect(opened[0]?.id).toBe('postgresql-value-inspector');
  });

  it('a target of an older result is gone and runs nothing', async () => {
    const { menus, result, copied } = setup();
    result.set(resultOf('op-2'));
    const old = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' } as const;
    expect(menus.dispatch('result.copyValue', old)).toBe(false);
    expect(labelOf(menus.sectionsFor(old), 'result.copyValue')?.disabledReason).toBe(
      'This item is no longer there'
    );
    await flush();
    expect(copied).toEqual([]);
  });

  it("a cell's and a row's sections come in MongoDB's order", () => {
    const { menus } = setup();
    const sections = (target: Parameters<typeof menus.sectionsFor>[0]) =>
      menus.sectionsFor(target).map((section) => [section.id, section.items.map((i) => i.id)]);
    // MongoDB's cell: the value (its Edit), copy, then Select Row and the document's actions.
    expect(sections({ kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' })).toEqual([
      ['inspect', ['result.inspectValue']],
      ['copy', ['result.copyValue', 'result.copyFieldName']],
      ['document-actions', ['result.selectRow']]
    ]);
    // MongoDB's row: Select Row, then copy.
    expect(sections({ kind: 'row', operationId: 'op-1', rowIndex: 0 })).toEqual([
      ['select', ['result.selectRow']],
      ['copy', ['result.copyRowJson', 'result.copyRowTsv']]
    ]);
    // Each row draws its icon, as MongoDB's do; Copy Column Name is MongoDB's, feature and all.
    const rows = menus
      .sectionsFor({ kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' })
      .flatMap((section) => section.items);
    expect(rows.every((row) => row.icon !== undefined)).toBe(true);
    expect(rows.find((row) => row.id === 'result.copyFieldName')).toMatchObject({
      icon: 'key',
      featureId: 'ctx.result.copyExtras'
    });
  });

  it("a header has MongoDB's menu, bound to its column ID", () => {
    const { menus, grid, views } = setup();
    const header = { kind: 'header', operationId: 'op-1', columnId: 'c1' } as const;
    const shape = (sections: ReturnType<typeof menus.sectionsFor>) =>
      sections.map((section) => ({
        id: section.id,
        items: section.items.map(({ id, label, actionId, icon }) => ({ id, label, actionId, icon }))
      }));
    // The rows, labels, icons and order of MongoDB's header menu.
    expect(shape(menus.sectionsFor(header))).toEqual(
      shape(
        headerMenu(
          { column: 'c1', pinned: false, sort: null },
          { copyName: () => {}, togglePin: () => {}, fitWidth: () => {}, sort: () => {} }
        )
      )
    );
    labelOf(menus.sectionsFor(header), 'toggle-pin')?.onClick?.();
    expect(grid.pinned.peek()).toEqual(['c1']);
    expect(grid.displayColumns.peek().map((c) => c.id)).toEqual(['c1', 'c0', 'c2']);
    expect(labelOf(menus.sectionsFor(header), 'toggle-pin')?.label).toBe('Unpin Column');
    expect(views).toContainEqual(
      expect.objectContaining({
        patch: { table: expect.objectContaining({ pinnedColumns: ['c1'] }) }
      })
    );
    // The other `id` column keeps its own state.
    expect(labelOf(menus.sectionsFor({ ...header, columnId: 'c0' }), 'toggle-pin')?.label).toBe(
      'Pin Column'
    );
    labelOf(menus.sectionsFor({ ...header, columnId: 'c0' }), 'fit-width')?.onClick?.();
    // `9007199254740993` is the longest value: 16 characters.
    expect(grid.widths.peek()['c0']).toBe(Math.round(16 * 7.2 + 24));
    // A header menu of another result runs nothing.
    const gone = labelOf(menus.sectionsFor({ ...header, operationId: 'op-0' }), 'toggle-pin');
    expect(gone?.disabledReason).toBe('This item is no longer there');
  });

  it("a header copies its column's name and sorts the loaded rows, not the query", async () => {
    const { menus, grid, copied } = setup();
    const header = { kind: 'header', operationId: 'op-1', columnId: 'c1' } as const;
    labelOf(menus.sectionsFor(header), 'copy-key')?.onClick?.();
    await flush();
    // The column's name, not its ID: two columns are named `id`.
    expect(copied).toEqual(['id']);
    expect(labelOf(menus.sectionsFor(header), 'clear-sort')?.disabled).toBe(true);
    labelOf(menus.sectionsFor(header), 'sort-desc')?.onClick?.();
    expect(grid.sort.peek()).toEqual({ columnId: 'c1', direction: 'desc' });
    // Rows 0, 1, 2 hold 'a', '' and 'null' in c1: the descending text order.
    expect(grid.pageIndexes.peek()).toEqual([2, 0, 1]);
    expect(labelOf(menus.sectionsFor(header), 'sort-desc')).toMatchObject({
      disabled: true,
      disabledReason: 'The loaded rows are sorted descending by this column'
    });
    // Another column's menu has no sort to clear.
    expect(labelOf(menus.sectionsFor({ ...header, columnId: 'c0' }), 'clear-sort')?.disabled).toBe(
      true
    );
    labelOf(menus.sectionsFor(header), 'clear-sort')?.onClick?.();
    expect(grid.sort.peek()).toBeNull();
  });

  it("the result's menu opens MongoDB's export menu on Loaded; Ctrl+K opens it as it is", () => {
    const refusal = signal<string | null>(null);
    const exportMenu = {
      openRefusal: refusal,
      openMenu: vi.fn((_scope?: string) => refusal.peek())
    } as unknown as ExportResultDropdownApi;
    const { menus, toast } = setup({ exportMenu });
    const background = { kind: 'background', operationId: 'op-1' } as const;
    const row = labelOf(menus.sectionsFor(background), 'result.exportLoaded');
    expect(row).toMatchObject({
      label: 'Export Loaded Results',
      icon: 'export',
      featureId: 'resultHeader.export'
    });
    row?.onClick?.();
    expect(exportMenu.openMenu).toHaveBeenCalledWith('loaded');
    menus.exportFromCommand();
    expect(vi.mocked(exportMenu.openMenu).mock.calls.at(-1)).toEqual([]);
    expect(toast.info).not.toHaveBeenCalled();
    // The menu cannot open: the row is off with the reason, and Ctrl+K says it.
    refusal.set('No results to export');
    expect(labelOf(menus.sectionsFor(background), 'result.exportLoaded')).toMatchObject({
      disabled: true,
      disabledReason: 'No results to export'
    });
    menus.exportFromCommand();
    expect(toast.info).toHaveBeenCalledWith('Export unavailable', {
      detail: 'No results to export'
    });
    // A draft with no export menu (a script's kept grid) says the button is not there.
    const none = setup();
    expect(labelOf(none.menus.sectionsFor(background), 'result.exportLoaded')).toMatchObject({
      disabled: true,
      disabledReason: EXPORT_BUTTON_HIDDEN_TEXT
    });
  });

  it('a row copies as JSON or TSV; the result copies as JSON', async () => {
    const { menus, copied } = setup();
    menus.dispatch('result.copyRowTsv', { kind: 'row', operationId: 'op-1', rowIndex: 1 });
    menus.dispatch('result.copyResultJson', { kind: 'background', operationId: 'op-1' });
    await flush();
    expect(copied[0]).toBe('id\tid\tnote\n2\t\t"tab\there"\n');
    expect(JSON.parse(copied[1]!).rows).toHaveLength(3);
  });

  it('Refresh results reruns a current read of this window only', () => {
    const plain = setup();
    const background = { kind: 'background', operationId: 'op-1' } as const;
    expect(labelOf(plain.menus.sectionsFor(background), 'result.refresh')?.disabled).toBe(true);
    expect(plain.menus.dispatch('result.refresh', background)).toBe(false);
    const placed = setup({ placed: true });
    expect(placed.menus.dispatch('result.refresh', background)).toBe(true);
    expect(placed.executed).toEqual([
      ['t1', { resultLimit: 1000, statement: { startUtf16: 0, endUtf16: 9 } }]
    ]);
  });

  it("a RETURNING write's rows copy as a read's do, and nothing reruns the write", async () => {
    const { menus, result, copied, executed } = setup({ placed: true });
    result.set({
      ...resultOf(),
      statementClass: 'dml',
      command: 'UPDATE',
      affectedRows: '3',
      writeOutcome: 'committed',
      commitAcknowledgedAt: 'y'
    });
    const background = { kind: 'background', operationId: 'op-1' } as const;
    // The menus open on the loaded rows: the tRPC proxy throws on any call.
    const sections = menus.sectionsFor(background);
    expect(labelOf(sections, 'result.refresh')?.disabled).toBe(true);
    expect(menus.dispatch('result.refresh', background)).toBe(false);
    menus.dispatch('result.copyRowTsv', { kind: 'row', operationId: 'op-1', rowIndex: 1 });
    menus.dispatch('result.copyResultJson', background);
    await flush();
    expect(copied[0]).toBe('id\tid\tnote\n2\t\t"tab\there"\n');
    expect(JSON.parse(copied[1]!).rows).toHaveLength(3);
    expect(executed).toEqual([]);
  });
});

describe('Open table', () => {
  const background = { kind: 'background', operationId: 'op-1' } as const;
  const sourced = (oids: Array<string | undefined>): SqlResult => {
    const result = resultOf();
    return {
      ...result,
      payload: {
        ...tabularOf(result)!,
        columns: COLUMNS.map((column, index) => {
          const oid = oids[index];
          return oid
            ? { ...column, source: { relationOid: oid, attributeNumber: index + 1 } }
            : column;
        })
      }
    };
  };

  it('shows only when every column has the same source table; a menu calls nothing', () => {
    const { menus, result } = setup();
    expect(ids(menus.sectionsFor(background))).not.toContain('result.openTable');
    result.set(sourced(['42', '42', undefined]));
    expect(ids(menus.sectionsFor(background))).not.toContain('result.openTable');
    result.set(sourced(['42', '43', '42']));
    expect(ids(menus.sectionsFor(background))).not.toContain('result.openTable');
    result.set(sourced(['42', '42', '42']));
    expect(ids(menus.sectionsFor(background))).toEqual([
      'result.refresh',
      'result.openTable',
      'result.copyResultJson',
      'result.exportLoaded'
    ]);
    // The cell's menu has Open Table too, in its own section after Select Row.
    const cell = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' } as const;
    expect(menus.sectionsFor(cell).map((section) => section.id)).toEqual([
      'inspect',
      'copy',
      'document-actions',
      'result'
    ]);
    expect(ids(menus.sectionsFor(cell))).toContain('result.openTable');
  });

  it("opens the relation the sidecar names for the target's result, with no run", async () => {
    openProviderDraft.mockClear();
    const relation = { kind: 'table', schema: 'public', name: 'orders' };
    const asked: unknown[] = [];
    const { menus, result } = setup({
      sourceRelation: async (input) => {
        asked.push(input);
        return relation;
      }
    });
    result.set(sourced(['42', '42', '42']));
    expect(menus.dispatch('result.openTable', background)).toBe(true);
    await flush();
    expect(asked).toEqual([{ tabId: 't1', operationId: 'op-1' }]);
    expect(openProviderDraft).toHaveBeenCalledWith(expect.anything(), 'pg-1', relation);
  });

  it('a refusal is a toast, and nothing opens', async () => {
    openProviderDraft.mockClear();
    const { menus, result, toast } = setup({
      sourceRelation: async () => {
        throw new Error('The result does not come from one table.');
      }
    });
    result.set(sourced(['42', '42', '42']));
    menus.dispatch('result.openTable', background);
    await flush();
    expect(toast.error).toHaveBeenCalledWith('Could not open the table', {
      detail: 'The result does not come from one table.'
    });
    expect(openProviderDraft).not.toHaveBeenCalled();
  });
});

describe('the selection of rows', () => {
  it("a right-click follows MongoDB's rule: inside a selection of rows its menu, outside the row", () => {
    const { menus, grid } = setup();
    // No selection: the cell's menu, and nothing is selected.
    expect(menus.cellTarget('op-1', 2, 'c2')).toEqual({
      kind: 'cell',
      operationId: 'op-1',
      rowIndex: 2,
      columnId: 'c2'
    });
    expect(grid.selectionCount.peek()).toBe(0);
    grid.selectRow(0);
    grid.selectRow(1, { shift: true });
    expect(grid.selectionCount.peek()).toBe(2);
    expect(menus.cellTarget('op-1', 1, 'c0')).toEqual({ kind: 'selection', operationId: 'op-1' });
    expect(grid.selectionCount.peek()).toBe(2);
    expect(
      labelOf(
        menus.sectionsFor({ kind: 'selection', operationId: 'op-1' }),
        'result.copySelectionTsv'
      )?.label
    ).toBe('Copy 2 Rows as TSV');
    // Outside: that row becomes the selection, and the cell's menu opens.
    expect(menus.cellTarget('op-1', 2, 'c2')).toEqual({
      kind: 'cell',
      operationId: 'op-1',
      rowIndex: 2,
      columnId: 'c2'
    });
    expect([...(grid.selection.peek()?.rows ?? [])]).toEqual([2]);
    // With no Shift anchor, as MongoDB's `selectForMenu`.
    expect(grid.rowSelection.anchor.peek()).toBeNull();
    // A row number follows the same rule, with the row's menu.
    grid.clearSelection();
    expect(menus.rowTarget('op-1', 1)).toEqual({ kind: 'row', operationId: 'op-1', rowIndex: 1 });
    expect(grid.selectionCount.peek()).toBe(0);
    grid.selectRow(0);
    menus.rowTarget('op-1', 1);
    expect([...(grid.selection.peek()?.rows ?? [])]).toEqual([1]);
  });

  it('rows: Ctrl adds, Shift extends in the shown order, and the copy follows the sort', async () => {
    const { menus, grid, copied } = setup();
    grid.setSort('c0', 'desc');
    // Shown order by id descending: 9007199254740993 (0), 10 (2), 2 (1).
    grid.selectRow(0);
    grid.selectRow(1, { shift: true });
    expect(grid.selectionCount.peek()).toBe(3);
    grid.selectRow(2, { toggle: true });
    expect(grid.selectionCount.peek()).toBe(2);
    expect(menus.rowTarget('op-1', 0)).toEqual({ kind: 'selection', operationId: 'op-1' });
    menus.dispatch('result.copySelectionTsv', { kind: 'selection', operationId: 'op-1' });
    await flush();
    expect(copied[0]).toBe('id\tid\tnote\n9007199254740993\ta\t\n2\t\t"tab\there"\n');
    menus.dispatch('result.clearSelection', { kind: 'selection', operationId: 'op-1' });
    expect(grid.selection.peek()).toBeNull();
  });

  it("a selection of two rows offers Show Diff, which opens MongoDB's diff in the shown order", () => {
    const { menus, grid, opened } = setup();
    grid.setSort('c0', 'desc');
    grid.selectRow(0);
    expect(
      labelOf(menus.sectionsFor({ kind: 'selection', operationId: 'op-1' }), 'result.diffRows')
    ).toBeUndefined();
    grid.selectRow(1, { shift: true });
    expect(
      labelOf(menus.sectionsFor({ kind: 'selection', operationId: 'op-1' }), 'result.diffRows')
        ?.label
    ).toBe('Show Diff');
    menus.dispatch('result.diffRows', { kind: 'selection', operationId: 'op-1' });
    const diff = opened.find((entry) => entry.id === 'document-diff');
    expect(diff).toBeDefined();
    const rows = (diff!.props as { rows: { json: string }[] }).rows;
    // The first in the shown order is the largest id, with every digit.
    expect(rows[0]!.json).toContain('9007199254740993');
  });

  it('a selection copies in the sort order, not the order it was picked in', async () => {
    const { menus, grid, copied } = setup();
    grid.setSort('c0', 'desc');
    // Picked 2 first, then 9007199254740993; the sort shows 9007199254740993 first.
    grid.selectRow(1);
    grid.selectRow(0, { toggle: true });
    menus.dispatch('result.copySelectionJson', { kind: 'selection', operationId: 'op-1' });
    await flush();
    expect(JSON.parse(copied[0]!).rows.map((row: SqlCell[]) => row[0])).toEqual([
      '9007199254740993',
      '2'
    ]);
  });

  it('a new result clears the selection', async () => {
    const { grid, result } = setup();
    grid.selectRow(0);
    result.set(resultOf('op-2'));
    await flush();
    expect(grid.selection.peek()).toBeNull();
  });
});

describe('click-to-filter rows', () => {
  const fakeFilter = (reason?: string) =>
    ({
      availability: vi.fn(() => (reason ? { ok: false, reason } : { ok: true })),
      apply: vi.fn(() => true)
    }) as unknown as ProviderFilter & { apply: ReturnType<typeof vi.fn> };

  it("a cell's filter rows follow inspect; a NULL cell's say NULL; a header gets the query sorts", () => {
    const filter = fakeFilter();
    const { menus } = setup({ filter });
    const cell = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' } as const;
    const sections = menus.sectionsFor(cell);
    expect(sections.map((s) => s.id).slice(0, 2)).toEqual(['inspect', 'filter']);
    expect(labelOf(sections, 'grid.filterByValue')?.label).toBe('Filter by This Value');
    expect(labelOf(sections, 'grid.excludeValue')?.label).toBe('Exclude This Value');
    const nullCell = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c2' } as const;
    expect(labelOf(menus.sectionsFor(nullCell), 'grid.filterByValue')?.label).toBe(
      'Filter by NULL'
    );
    expect(labelOf(menus.sectionsFor(nullCell), 'grid.excludeValue')?.label).toBe('Exclude NULL');
    const header = menus.sectionsFor({ kind: 'header', operationId: 'op-1', columnId: 'c0' });
    expect(header.at(-1)).toMatchObject({ id: 'sort' });
    expect(ids(header).slice(-2)).toEqual(['grid.sortQueryAsc', 'grid.sortQueryDesc']);
  });

  it('a row runs the filter; a row the filter refuses is off with its reason; no filter, no rows', () => {
    const filter = fakeFilter();
    const { menus } = setup({ filter });
    const cell = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' } as const;
    expect(menus.dispatch('grid.filterByValue', cell)).toBe(true);
    expect(filter.apply).toHaveBeenCalledWith(
      { operationId: 'op-1', columnId: 'c0', rowIndex: 0 },
      'filter'
    );
    const off = setup({ filter: fakeFilter('A run is on.') });
    expect(labelOf(off.menus.sectionsFor(cell), 'grid.excludeValue')).toMatchObject({
      disabled: true,
      disabledReason: 'A run is on.'
    });
    const none = setup();
    expect(ids(none.menus.sectionsFor(cell))).not.toContain('grid.filterByValue');
  });

  it('a write result has no filter rows', () => {
    const filter = fakeFilter();
    const { menus, result } = setup({ filter });
    result.set({ ...resultOf(), statementClass: 'write' } as never);
    const cell = { kind: 'cell', operationId: 'op-1', rowIndex: 0, columnId: 'c0' } as const;
    expect(ids(menus.sectionsFor(cell))).not.toContain('grid.filterByValue');
  });
});

describe("the edit rows of a draft's menus", () => {
  const FACTS: PgResultEdit = {
    editable: true,
    snapshotId: 's1',
    relation: { schema: 'sales', name: 'orders' },
    columns: [
      { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
      { columnId: 'c1', name: 'name', attnum: 2, type: 'text', refusal: null },
      {
        columnId: 'c2',
        name: 'note',
        attnum: 3,
        type: 'text',
        refusal: null,
        hasDefault: true
      }
    ],
    rowTokens: ['r0', 'r1', 'r2'],
    insert: { fields: [], refusal: 'no-insert-privilege' },
    canDelete: true
  };

  async function withEdits(options: { copyFails?: boolean } = {}) {
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
    const copied: string[] = [];
    // The first name holds a lone carriage return, which a text field would change.
    const result = signal<SqlResult | null>(
      resultOf('op-1', [
        ['1', 'a\rb', null],
        ['2', 'b', 'x'],
        ['3', 'c', 'y']
      ])
    );
    const host = defineController((ctx) => {
      const grid = createProviderGrid(ctx, {
        tabId: 't1',
        record: signal({
          table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
          view: 'table'
        } as unknown as ProviderQueryTab),
        result,
        previous: signal(false),
        runs: { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions
      });
      const mutation = createProviderMutation(ctx, {
        tabId: 't1',
        connectionId: signal('pg1'),
        database: signal('shop'),
        revision: signal(1),
        result
      });
      const edit = createProviderEdit(ctx, {
        mutation,
        result,
        displayColumns: grid.displayColumns,
        pageIndexes: grid.pageIndexes
      });
      const menus = createResultMenus(ctx, {
        result,
        grid,
        tabId: 't1',
        connectionId: signal('pg1'),
        edit,
        mutation
      });
      return { grid, mutation, edit, menus };
    });
    const c = createTestController(host, {
      deps: {
        trpc: { providerMutations: { editState: { query: async () => FACTS } } },
        events: createAppEvents(),
        toast,
        clipboard: {
          writeText: async (text: string) => {
            if (options.copyFails) throw new Error('denied');
            copied.push(text);
          }
        }
      } as never,
      props: undefined as never
    });
    for (let i = 0; i < 5; i++) await flush();
    return { ...c.api, toast, copied };
  }

  const cell = (rowIndex: number, columnId: string) =>
    ({ kind: 'cell', operationId: 'op-1', rowIndex, columnId }) as const;
  const row = (rowIndex: number) => ({ kind: 'row', operationId: 'op-1', rowIndex }) as const;

  it('Edit Value opens the editor, and a cell the editor refuses says why in a toast', async () => {
    const m = await withEdits();
    // A key cell's row is off; a lone carriage return passes the menu and the editor refuses it.
    expect(m.menus.dispatch('grid.editValue', cell(0, 'c0'))).toBe(false);
    m.menus.dispatch('grid.editValue', cell(0, 'c1'));
    expect(m.toast.info).toHaveBeenCalledWith('Editing unavailable', {
      detail: CARRIAGE_RETURN_TEXT
    });
    expect(m.edit.editing.peek()).toBeNull();
    m.menus.dispatch('grid.editValue', cell(1, 'c1'));
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1, columnId: 'c1' });
  });

  it('Set NULL and Set DEFAULT stage the cell; Revert takes it back', async () => {
    const m = await withEdits();
    m.menus.dispatch('grid.setNull', cell(1, 'c1'));
    expect(m.edit.stagedOf(1, 'c1')).toEqual({ kind: 'null' });
    m.menus.dispatch('grid.setDefault', cell(1, 'c2'));
    expect(m.edit.stagedOf(1, 'c2')).toEqual({ kind: 'default' });
    m.menus.dispatch('grid.revertCell', cell(1, 'c1'));
    expect(m.edit.stagedOf(1, 'c1')).toBeUndefined();
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('Delete Row marks the row and Undo Row Deletion takes it back', async () => {
    const m = await withEdits();
    m.menus.dispatch('grid.deleteRow', row(1));
    expect(m.edit.markOf(1, 'c1').deleted).toBe(true);
    m.menus.dispatch('grid.undoDelete', row(1));
    expect(m.edit.markOf(1, 'c1').deleted).toBe(false);
  });

  it('Delete Selected Rows marks the selected rows only', async () => {
    const m = await withEdits();
    m.grid.selectRow(0);
    m.grid.selectRow(2, { toggle: true });
    m.menus.dispatch('grid.deleteRows', {
      kind: 'selection',
      operationId: 'op-1'
    } as never);
    expect([...m.mutation.draft.peek().deletes].sort()).toEqual(['r0', 'r2']);
  });

  it('a held draft turns Revert, Undo Row Deletion and Discard off, and they change nothing', async () => {
    const m = await withEdits();
    m.menus.dispatch('grid.setNull', cell(1, 'c1'));
    m.menus.dispatch('grid.deleteRow', row(2));
    m.mutation.setBusy(true);
    const background = { kind: 'background', operationId: 'op-1' } as never;
    expect(labelOf(m.menus.sectionsFor(cell(1, 'c1')), 'grid.revertCell')?.disabledReason).toBe(
      BUSY_DRAFT_TEXT
    );
    expect(m.menus.dispatch('grid.revertCell', cell(1, 'c1'))).toBe(false);
    expect(m.menus.dispatch('grid.undoDelete', row(2))).toBe(false);
    expect(m.menus.dispatch('grid.discard', background)).toBe(false);
    expect(m.mutation.count.peek()).toBe(2);
    m.mutation.setBusy(false);
    expect(m.menus.dispatch('grid.discard', background)).toBe(true);
    expect(m.mutation.count.peek()).toBe(0);
  });

  it('Insert Row on a login that may not add rows says why', async () => {
    const m = await withEdits();
    expect(
      labelOf(
        m.menus.sectionsFor({ kind: 'background', operationId: 'op-1' } as never),
        'grid.addRow'
      )?.disabledReason
    ).toBe('Rows cannot be added here.');
  });

  it('Copy Draft copies the draft with no row token, and says so', async () => {
    const m = await withEdits();
    m.menus.dispatch('grid.setNull', cell(1, 'c1'));
    m.menus.dispatch('grid.copyDraft', { kind: 'background', operationId: 'op-1' } as never);
    for (let i = 0; i < 3; i++) await flush();
    expect(m.copied[0]).toContain('Changes to sales.orders:');
    expect(m.copied[0]).toContain('id = 2');
    expect(m.copied[0]).not.toContain('r1');
    expect(m.toast.success).toHaveBeenCalledWith('The draft was copied, with no row token');
  });

  it('a copy the clipboard refuses says it failed', async () => {
    const m = await withEdits({ copyFails: true });
    m.menus.dispatch('result.copyValue', cell(0, 'c1'));
    for (let i = 0; i < 3; i++) await flush();
    expect(m.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    expect(m.toast.success).not.toHaveBeenCalled();
  });
});
