import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { installMenuKey } from '@renderer/components/menu/menuKey';
import { createProviderEdit } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  BUSY_DRAFT_TEXT,
  createProviderMutation
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import {
  type ApplyOutcome,
  CONFLICT_TEXT,
  type ProviderReview
} from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import {
  DraftStrip,
  ProviderAddRow
} from '@renderer/features/sqlQuery/resultArea/providerEditParts';
import { createAppEvents } from '@renderer/platform/events';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import {
  COLUMN_EDIT_REFUSAL_TEXT,
  type PgResultEdit
} from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The editable SQL grid: every value edits in the anchored editor's layer over its cell, and its
 * toolbar stages a value with Value, NULL and DEFAULT; a read-only cell keeps the inspector and
 * says why; staged cells and deleted rows draw their marks; Delete selected stages every
 * selected row or none; Add row opens a form with every field of the insert descriptor; nothing
 * writes.
 */

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));
const { scrolledTo } = vi.hoisted(() => ({ scrolledTo: vi.fn() }));
vi.mock('@tanstack/react-virtual', () => ({
  defaultRangeExtractor: (range: { startIndex: number; endIndex: number }) =>
    Array.from({ length: range.endIndex - range.startIndex + 1 }, (_, i) => range.startIndex + i),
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
    scrollToIndex: scrolledTo,
    getOffsetForIndex: () => [0, 'auto'] as const
  })
}));

let uninstallMenuKey = () => {};
beforeEach(() => {
  uninstallMenuKey = installMenuKey(document);
});
afterEach(() => uninstallMenuKey());

const col = (ordinal: number, name: string, typeName: string, typeOid: number) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid,
    typeName,
    format: 'postgres-text',
    category: typeOid === 16 ? 'boolean' : 'text'
  }) as SqlColumn;

const COLUMNS = [col(0, 'id', 'int4', 23), col(1, 'note', 'text', 25), col(2, 'done', 'bool', 16)];

function resultOf(
  rows: SqlCell[][],
  columns: SqlColumn[] = COLUMNS,
  providerId: SqlResult['providerId'] = 'postgresql'
): SqlResult {
  return {
    version: 1,
    providerId,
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

const EDITABLE: PgResultEdit = {
  editable: true,
  snapshotId: 's1',
  relation: { schema: 'sales', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null },
    { columnId: 'c2', name: 'done', attnum: 3, type: 'boolean', refusal: null }
  ],
  rowTokens: ['r0', 'r1'],
  insert: {
    fields: [
      {
        fieldId: 'a1',
        name: 'id',
        attnum: 1,
        type: 'integer',
        required: true,
        hasDefault: false,
        columnId: 'c0'
      },
      {
        fieldId: 'a2',
        name: 'note',
        attnum: 2,
        type: 'text',
        required: false,
        hasDefault: true,
        columnId: 'c1'
      },
      {
        fieldId: 'a3',
        name: 'internal',
        attnum: 4,
        type: 'text',
        required: false,
        hasDefault: false,
        columnId: null
      }
    ],
    refusal: null
  },
  canDelete: true
};

const flush = async () => {
  for (let i = 0; i < 5; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};

async function mount(
  facts: PgResultEdit = EDITABLE,
  rows: SqlCell[][] = [
    ['1', 'a', 't'],
    ['2', null, 'f']
  ],
  columns: SqlColumn[] = COLUMNS,
  providerId: SqlResult['providerId'] = 'postgresql'
) {
  const opened: Array<{ id: string; props: unknown }> = [];
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const result = signal(resultOf(rows, columns, providerId));
  const editState = vi.fn(async () => facts);
  const tab = signal({
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
    view: 'table'
  } as unknown as ProviderQueryTab);
  const runs = { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions;
  const writes = { mutate: vi.fn() };
  const parent = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: tab,
      result,
      previous: signal(false),
      runs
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
    // As the controller binds it: the JSON tree reads the staged text.
    grid.expansion.useStaged((rowIndex, columnId) => edit.stagedOf(rowIndex, columnId));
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
  const c = createTestController(parent, {
    deps: {
      trpc: {
        providerTabs: { updateView: { mutate: async () => {} } },
        providerMutations: { editState: { query: editState }, prepare: writes }
      },
      events: createAppEvents(),
      toast,
      modals: { openRegistry: (id: string, props: unknown) => opened.push({ id, props }) },
      clipboard: { writeText: async () => {} }
    } as never,
    props: undefined as never
  });
  await flush();
  const { grid, mutation, edit, menus } = c.api;
  render(
    <div style={{ position: 'relative' }}>
      <DraftStrip mutation={mutation} />
      <ProviderAddRow edit={edit} small={false} />
      <ProviderResultGrid grid={grid} menus={menus} result={result.peek()} edit={edit} />
    </div>
  );
  return { ...c.api, opened, toast, writes, editState };
}

const cell = (name: string, row: number) => screen.getByTestId(`cell ${name}, row ${row}`);

/**
 * The field of the open edit. It is in the layer over the cell, not inside the cell's DOM; the
 * cell under edit carries the outline.
 */
const editValue = () => screen.getByTestId('edit-value') as HTMLInputElement;

/** The open edit's field, after a check that the edit is on this cell. */
const fieldOf = (name: string, row: number) => {
  expect(cell(name, row).className).toContain('tv-cell--editing');
  return editValue();
};

/** Opens Insert Row from the result's menu on the grid's empty area, as a user does. */
async function openInsertRow(): Promise<void> {
  fireEvent.contextMenu(screen.getByTestId('table-scroll'));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Insert Row/ }));
}

describe('a ClickHouse grid edits as a PostgreSQL one', () => {
  const ch = (ordinal: number, name: string, typeName: string) =>
    ({
      id: `c${ordinal}`,
      ordinal,
      name,
      typeName,
      format: 'clickhouse-json',
      category: 'text'
    }) as SqlColumn;
  const CH_FACTS: PgResultEdit = {
    ...EDITABLE,
    columns: [
      { columnId: 'c0', name: 'id', attnum: 1, type: 'UInt64', refusal: 'key' },
      { columnId: 'c1', name: 'note', attnum: 2, type: 'String', refusal: null },
      { columnId: 'c2', name: 'done', attnum: 3, type: 'String', refusal: null }
    ],
    rowRefusals: { r0: 'duplicate-key' }
  } as PgResultEdit;
  const mountClickhouse = () =>
    mount(
      CH_FACTS,
      [
        ['1', 'a', 'x'],
        ['2', 'b', 'y']
      ],
      [ch(0, 'id', 'UInt64'), ch(1, 'note', 'String'), ch(2, 'done', 'String')],
      'clickhouse'
    );

  it('asks for the edit facts; a double-click opens the field in the cell, and Enter stages', async () => {
    const m = await mountClickhouse();
    expect(m.editState).toHaveBeenCalled();
    fireEvent.doubleClick(cell('note', 2));
    const field = fieldOf('note', 2);
    fireEvent.change(field, { target: { value: 'c' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.writes.mutate).not.toHaveBeenCalled();
  });

  // A DateTime cell opens MongoDB's calendar under the cell, as a PostgreSQL timestamp does, and
  // stages ClickHouse's own text, the wall clock with no offset.
  it("a DateTime cell opens the calendar and stages ClickHouse's text", async () => {
    const facts = {
      ...EDITABLE,
      columns: [
        { columnId: 'c0', name: 'id', attnum: 1, type: 'UInt64', refusal: 'key' },
        { columnId: 'c1', name: 'note', attnum: 2, type: 'String', refusal: null },
        { columnId: 'c2', name: 'at', attnum: 3, type: "DateTime('UTC')", refusal: null }
      ]
    } as PgResultEdit;
    const m = await mount(
      facts,
      [['1', 'a', '2026-10-28 11:00:00']],
      [ch(0, 'id', 'UInt64'), ch(1, 'note', 'String'), ch(2, 'at', "DateTime('UTC')")],
      'clickhouse'
    );
    fireEvent.doubleClick(cell('at', 1));
    expect(editValue().value).toBe('2026-10-28 11:00:00');
    expect(
      within(screen.getByTestId('anchored-editor')).getByTestId('edit-calendar')
    ).toBeVisible();
    // No form note on the toolbar: the calendar and the placeholder carry the form.
    expect(screen.queryByTestId('edit-note')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /October 15/ }));
    expect(editValue().value).toBe('2026-10-15 11:00:00');
    fireEvent.change(editValue(), { target: { value: '' } });
    expect(editValue().placeholder).toBe('YYYY-MM-DD HH:MM:SS');
    fireEvent.change(editValue(), { target: { value: '2026-10-15 11:00:00' } });
    fireEvent.click(screen.getByTestId('edit-save'));
    expect(m.mutation.changes()?.changes).toEqual([
      {
        kind: 'update',
        rowToken: 'r0',
        values: { c2: { kind: 'value', text: '2026-10-15 11:00:00' } }
      }
    ]);
  });

  it('a duplicate-key row warns with its reason on a double-click; its cells are tinted', async () => {
    const m = await mountClickhouse();
    const reason = 'Another row has the same key, so this row cannot be found again.';
    fireEvent.doubleClick(cell('note', 1));
    expect(screen.queryByTestId('edit-value')).toBeNull();
    expect(m.toast.warning).toHaveBeenCalledWith('This value cannot be edited', {
      detail: reason
    });
    expect(cell('note', 1).getAttribute('title')).toContain(reason);
    expect(cell('note', 1).className).toContain('color-mix');
    expect(cell('note', 2).getAttribute('title') ?? '').not.toContain(reason);
  });
});

describe('the editable SQL grid', () => {
  it('a double-click opens the field over the cell and no bar; Enter stages, writes nothing and gives the focus back', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    const input = fieldOf('note', 1);
    // The anchored editor: the field is in the layer over the cell, with the toolbar.
    expect(screen.getByTestId('anchored-editor')).toContainElement(input);
    expect(screen.getByRole('toolbar', { name: 'Edit actions' })).toBeInTheDocument();
    // The field is named by the column and its type, as the bar's group is.
    expect(input).toHaveAccessibleName('Edit note · text');
    expect(document.activeElement).toBe(input);
    // A double-click selects the text.
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 1]);
    expect(cell('note', 1).className).toContain('tv-cell--editing');
    expect(document.querySelectorAll('[role="rowgroup"] .tv-cell--editing')).toHaveLength(1);
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByTestId('edit-value')).toBeNull();
    expect(m.mutation.count.peek()).toBe(1);
    // The focus is back on the grid, on the edited cell: Enter does not move down. The check waits
    // one task.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(screen.getByTestId('table-view-container'));
    expect(cell('note', 1).className).toContain('tv-cell--focused');
    // The staged value shows in the cell with its mark and title.
    expect(cell('note', 1)).toHaveTextContent('changed');
    expect(cell('note', 1).className).toContain('color-warning');
    expect(cell('note', 1).getAttribute('title')).toContain('Staged change');
    expect(screen.getByTestId('draft-strip')).toHaveTextContent('1 pending change');
    expect(m.writes.mutate).not.toHaveBeenCalled();
    expect(m.opened).toEqual([]);
    // Copy draft is for a draft that cannot be applied: a stale one.
    expect(screen.queryByTestId('draft-copy')).toBeNull();
    // The field in the cell has no tooltip over it; the title comes back when it closes.
    fireEvent.doubleClick(cell('note', 1));
    expect(cell('note', 1).getAttribute('title')).toBeNull();
    fireEvent.keyDown(fieldOf('note', 1), { key: 'Escape' });
    expect(cell('note', 1).getAttribute('title')).toContain('Staged change');
    act(() => m.mutation.markStale());
    expect(screen.getByTestId('draft-copy')).toHaveTextContent('Copy draft');
    expect(screen.getByTestId('draft-discard')).toBeInTheDocument();
  });

  // Alt+Enter grows the field into the text box over the cell. The chip, Cancel and Stage are on
  // the layer's toolbar.
  it('Alt+Enter grows the field into the text box with the text and the caret; the toolbar has Value, NULL and DEFAULT', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    const input = fieldOf('note', 1);
    fireEvent.change(input, { target: { value: 'typed' } });
    input.setSelectionRange(2, 2);
    fireEvent.keyDown(input, { key: 'Enter', altKey: true });
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    const layer = screen.getByTestId('anchored-editor');
    // The field is named for a screen reader; the cell is marked.
    const area = within(layer).getByRole('textbox', { name: 'Edit note · text' });
    expect(cell('note', 1).className).toContain('tv-cell--editing');
    // The choice says Value, NULL or DEFAULT; the buttons are icons named by their words.
    expect(within(layer).getByTestId('edit-type')).toHaveTextContent('Value');
    expect(within(layer).getByRole('button', { name: 'Stage' })).toHaveAttribute(
      'title',
      'Stage (Ctrl+Enter)'
    );
    expect(area.tagName).toBe('TEXTAREA');
    expect((area as HTMLTextAreaElement).value).toBe('typed');
    expect(document.activeElement).toBe(area);
    expect([
      (area as HTMLTextAreaElement).selectionStart,
      (area as HTMLTextAreaElement).selectionEnd
    ]).toEqual([2, 2]);
    // In the text box Tab is the browser's: it stages nothing and the layer stays.
    fireEvent.keyDown(area, { key: 'Tab' });
    expect(screen.getByTestId('anchored-editor')).toBeInTheDocument();
    fireEvent.click(within(layer).getByTestId('edit-save'));
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'typed' } } }
    ]);
    expect(m.writes.mutate).not.toHaveBeenCalled();
  });

  // There is no Edit in the Bar: Alt+Enter grows the field instead.
  it('the anchored editor: Stage and Cancel on the toolbar; the chip only with a choice', async () => {
    const facts: PgResultEdit = {
      ...EDITABLE,
      columns: EDITABLE.columns.map((c) =>
        c.columnId === 'c2' ? { ...c, name: 'tag', type: 'text' } : c
      ),
      insert: {
        ...EDITABLE.insert,
        fields: [
          ...EDITABLE.insert.fields,
          {
            fieldId: 'a4',
            name: 'tag',
            attnum: 3,
            type: 'text',
            required: true,
            hasDefault: false,
            columnId: 'c2'
          }
        ]
      }
    } as PgResultEdit;
    const m = await mount(
      facts,
      [
        ['1', 'a', 'x'],
        ['2', 'b', 'y']
      ],
      [col(0, 'id', 'int4', 23), col(1, 'note', 'text', 25), col(2, 'tag', 'text', 25)]
    );
    // `note` takes NULL and has a default: the chip offers Value, NULL and DEFAULT.
    fireEvent.doubleClick(cell('note', 1));
    expect(screen.getByTestId('edit-type')).toHaveTextContent('Value');
    expect(fieldOf('note', 1)).toHaveAccessibleDescription(
      'Enter stages. Escape cancels. Alt Down changes the type.'
    );
    fireEvent.change(editValue(), { target: { value: 'canceled' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.count.peek()).toBe(0);
    // `tag` is NOT NULL with no default: no choice, so no chip.
    fireEvent.doubleClick(cell('tag', 2));
    expect(screen.queryByTestId('edit-type')).toBeNull();
    // The header names the column, so the SQL bar shows no "name · type" label.
    expect(screen.queryByTestId('edit-label')).toBeNull();
    expect(fieldOf('tag', 2)).toHaveAccessibleDescription('Enter stages. Escape cancels.');
    fireEvent.change(editValue(), { target: { value: 'staged' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }));
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r1', values: { c2: { kind: 'value', text: 'staged' } } }
    ]);
  });

  it('the anchored editor: Alt+Down opens the type list; a pick sets the kind and gives the focus back', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    fireEvent.keyDown(editValue(), { key: 'ArrowDown', altKey: true });
    const option = await screen.findByTestId('edit-type-option-null');
    fireEvent.click(option);
    await flush();
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'null' });
    expect(editValue().placeholder).toBe('NULL');
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(document.activeElement).toBe(editValue());
  });

  it('the anchored editor: Escape on a toolbar button cancels the edit', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    fireEvent.change(editValue(), { target: { value: 'x' } });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Stage' }), { key: 'Escape' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.count.peek()).toBe(0);
  });

  it('the cell menu offers Edit Value, which edits over the cell, and no Edit in the Bar', async () => {
    await mount();
    fireEvent.contextMenu(cell('note', 1));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Edit Value/ }));
    expect(fieldOf('note', 1).tagName).toBe('INPUT');
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    fireEvent.keyDown(fieldOf('note', 1), { key: 'Escape' });
    fireEvent.contextMenu(cell('note', 1));
    await screen.findByRole('menuitem', { name: /Edit Value/ });
    expect(screen.queryByRole('menuitem', { name: /Edit in the Bar/ })).toBeNull();
  });

  it('a double-click on the field or on its cell keeps the typed text', async () => {
    await mount();
    fireEvent.doubleClick(cell('note', 1));
    const field = () => fieldOf('note', 1);
    fireEvent.change(field(), { target: { value: 'typed' } });
    fireEvent.mouseDown(field());
    fireEvent.doubleClick(field());
    expect(field().value).toBe('typed');
    fireEvent.doubleClick(cell('note', 1));
    expect(field().value).toBe('typed');
  });

  it('Tab and Shift+Tab stage and move the field; before the first editable cell it closes', async () => {
    const facts: PgResultEdit = {
      ...EDITABLE,
      columns: EDITABLE.columns.map((c) =>
        c.columnId === 'c2' ? { ...c, name: 'tag', type: 'text' } : c
      )
    };
    const m = await mount(
      facts,
      [
        ['1', 'a', 'x'],
        ['2', 'b', 'y']
      ],
      [col(0, 'id', 'int4', 23), col(1, 'note', 'text', 25), col(2, 'tag', 'text', 25)]
    );
    const field = (name: string, row: number) => fieldOf(name, row);
    fireEvent.doubleClick(cell('tag', 1));
    fireEvent.change(field('tag', 1), { target: { value: 'x2' } });
    fireEvent.keyDown(field('tag', 1), { key: 'Tab' });
    // The next editable cell is row 2's note: the key column passes.
    expect(field('note', 2).value).toBe('b');
    expect(document.activeElement).toBe(field('note', 2));
    fireEvent.keyDown(field('note', 2), { key: 'Tab', shiftKey: true });
    // Back on row 1's tag, with the staged text.
    expect(field('tag', 1).value).toBe('x2');
    fireEvent.keyDown(field('tag', 1), { key: 'Tab', shiftKey: true });
    expect(field('note', 1).value).toBe('a');
    fireEvent.keyDown(field('note', 1), { key: 'Tab', shiftKey: true });
    expect(document.querySelector('.tv-cell__input')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c2: { kind: 'value', text: 'x2' } } }
    ]);
  });

  // The refusal shows under the field and Stage is off. A text this long is a text box, where
  // Ctrl+Enter stages.
  it('a value over 1 MiB keeps the edit open with the reason under the field, and Stage off', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    const big = 'x'.repeat(1024 * 1024 + 1);
    fireEvent.change(fieldOf('note', 1), { target: { value: big } });
    await flush();
    fireEvent.keyDown(editValue(), { key: 'Enter', ctrlKey: true });
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    const error = screen.getByRole('alert');
    expect(error).toHaveTextContent('A value is over 1 MiB.');
    expect(editValue()).toHaveAttribute('aria-invalid', 'true');
    expect(editValue()).toHaveAttribute('aria-errormessage', error.id);
    expect(editValue().value).toHaveLength(big.length);
    expect(screen.getByRole('button', { name: 'Stage' })).toBeDisabled();
    expect(m.mutation.count.peek()).toBe(0);
    // A new text clears the reason and turns Stage on.
    fireEvent.change(editValue(), { target: { value: 'short' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stage' })).toBeEnabled();
  });

  // The check waits one task for where the focus landed, so the test moves the focus for real; a
  // press on the toolbar is no click elsewhere.
  it('a click elsewhere stages the text of the cell; the toolbar is not elsewhere', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    const input = fieldOf('note', 1);
    fireEvent.change(input, { target: { value: 'left' } });
    // A press on Cancel keeps the focus in the field.
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Cancel' }))).toBe(false);
    act(() => input.blur());
    await flush();
    expect(document.querySelector('.tv-cell__input')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'left' } } }
    ]);
  });

  it('a read-only cell warns with its reason and opens nothing; a key column cannot be edited', async () => {
    const m = await mount();
    expect(cell('id', 1).getAttribute('title')).toContain(
      'A primary key value cannot be changed here.'
    );
    fireEvent.doubleClick(cell('id', 1));
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    expect(m.opened).toEqual([]);
    expect(m.toast.warning).toHaveBeenCalledWith('This value cannot be edited', {
      detail: expect.stringContaining('A primary key value cannot be changed here.')
    });
  });

  it('a result that cannot be edited keeps every cell read only, with the reason in the menu', async () => {
    const m = await mount({ editable: false, refusal: 'shape' });
    fireEvent.doubleClick(cell('note', 1));
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    expect(m.opened).toEqual([]);
    expect(m.toast.warning).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(cell('note', 1));
    const edit = await screen.findByRole('menuitem', { name: /Edit Value/ });
    expect(edit).toHaveAttribute('aria-disabled', 'true');
  });

  it('NULL and DEFAULT stage the keyword, never text; the cell shows them as its placeholder; Escape stages nothing', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 2));
    const input = () => fieldOf('note', 2);
    // The read showed NULL: the field is empty and shows NULL.
    expect(input().value).toBe('');
    expect(input().placeholder).toBe('NULL');
    // Enter on an untouched NULL keeps NULL: nothing changes.
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(m.mutation.count.peek()).toBe(0);
    fireEvent.doubleClick(cell('note', 2));
    act(() => m.edit.setKind('default'));
    expect(input().placeholder).toBe('DEFAULT');
    // The toolbar's chip says DEFAULT, then NULL.
    expect(screen.getByTestId('edit-type')).toHaveTextContent('DEFAULT');
    act(() => m.edit.setKind('null'));
    expect(screen.getByTestId('edit-type')).toHaveTextContent('NULL');
    act(() => m.edit.cancel());
    // A typed text makes a value.
    fireEvent.doubleClick(cell('note', 2));
    fireEvent.change(input(), { target: { value: 'typed' } });
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'typed' });
    fireEvent.keyDown(input(), { key: 'Escape' });
    await flush();
    // Escape closed the field and staged nothing; the cell's mark went with it.
    expect(screen.queryByTestId('edit-value')).toBeNull();
    expect(document.querySelectorAll('[role="rowgroup"] .tv-cell--editing')).toHaveLength(0);
    expect(m.mutation.count.peek()).toBe(0);
    m.edit.start(1, 'c1');
    m.edit.setKind('default');
    expect(m.edit.save()).toBe(true);
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r1', values: { c1: { kind: 'default' } } }
    ]);
  });

  it('Tab stages and opens the next editable cell', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    const input = screen.getByTestId('edit-value');
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    await flush();
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 0, columnId: 'c2', kind: 'boolean' });
  });

  it('Delete selected stages every selected row; a deleted row draws its mark and its menu undoes it', async () => {
    const m = await mount();
    m.grid.selectRow(0);
    m.grid.selectRow(1, { toggle: true });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    expect(m.mutation.changes()?.changes.map((c) => c.kind)).toEqual(['delete', 'delete']);
    expect(cell('note', 1).className).toContain('line-through');
    m.edit.undoDelete(0);
    await flush();
    expect(cell('note', 1).className).not.toContain('line-through');
    expect(m.mutation.count.peek()).toBe(1);
  });

  it('Add row opens a form with every field, the required one focused; Stage row adds one new row', async () => {
    const m = await mount();
    await openInsertRow();
    const panel = screen.getByTestId('add-row-panel');
    // The column the SELECT left out is there too.
    expect(within(panel).getByTestId('add-row-field internal')).toBeInTheDocument();
    const idInput = within(within(panel).getByTestId('add-row-field id')).getByTestId('edit-value');
    expect(document.activeElement).toBe(idInput);
    // The field with a default starts at DEFAULT, the other optional one at NULL.
    expect(
      within(within(panel).getByTestId('add-row-field note')).getByTestId('edit-default')
    ).toBeInTheDocument();
    expect(
      within(within(panel).getByTestId('add-row-field internal')).getByTestId('edit-null')
    ).toBeInTheDocument();
    fireEvent.change(idInput, { target: { value: '9' } });
    fireEvent.click(within(panel).getByTestId('add-row-stage'));
    expect(screen.queryByTestId('add-row-panel')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      {
        kind: 'insert',
        draftId: expect.any(String),
        values: {
          a1: { kind: 'value', text: '9' },
          a2: { kind: 'default' },
          a3: { kind: 'null' }
        }
      }
    ]);
    expect(screen.getByTestId('draft-strip')).toHaveTextContent('1 new row');
    fireEvent.click(screen.getByTestId('draft-discard'));
    expect(m.mutation.count.peek()).toBe(0);
  });

  it('an empty editable result still offers Insert Row in the result menu', async () => {
    const m = await mount({ ...EDITABLE, rowTokens: [] }, []);
    await openInsertRow();
    expect(screen.getByTestId('add-row-panel')).toBeInTheDocument();
    m.edit.cancelAddRow();
  });

  it("a cell's right-click offers Insert Row in its own section", async () => {
    const m = await mount();
    fireEvent.contextMenu(cell('note', 1));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Insert Row/ }));
    expect(screen.getByTestId('add-row-panel')).toBeInTheDocument();
    m.edit.cancelAddRow();
  });

  it('Insert Row lists the required fields first, and DEFAULT or NULL shows once', async () => {
    // The table puts the optional columns first; the form puts the required one first.
    const [id, note, internal] = EDITABLE.insert.fields;
    const m = await mount({
      ...EDITABLE,
      insert: { ...EDITABLE.insert, fields: [note!, internal!, id!] }
    });
    await openInsertRow();
    const panel = screen.getByTestId('add-row-panel');
    expect(
      within(panel)
        .getAllByTestId(/^add-row-field /)
        .map((f) => f.getAttribute('data-testid'))
    ).toEqual(['add-row-field id', 'add-row-field note', 'add-row-field internal']);
    // The type choice says DEFAULT; no second, visible box says it again.
    const noteField = within(panel).getByTestId('add-row-field note');
    expect(within(noteField).getByTestId('edit-type')).toHaveTextContent('DEFAULT');
    expect(within(noteField).getByTestId('edit-default')).toHaveClass('sr-only');
    m.edit.cancelAddRow();
  });

  it("Insert Row is MongoDB's: its own section with its icon in the row menu", async () => {
    const m = await mount();
    const sections = m.menus.sectionsFor({ kind: 'row', operationId: 'op', rowIndex: 0 });
    const insert = sections.find((section) => section.id === 'insert');
    expect(insert?.items.map((item) => [item.id, item.label, item.icon])).toEqual([
      ['grid.addRow', 'Insert Row', 'insert']
    ]);
    // No text button in the header: MongoDB's header has none.
    expect(screen.queryByTestId('grid-add-row')).toBeNull();
  });

  // The calendar opens under the cell with the edit.
  it("a timestamptz cell opens MongoDB's calendar under the cell and stages PostgreSQL's text", async () => {
    const facts: PgResultEdit = {
      ...EDITABLE,
      columns: EDITABLE.columns.map((c) =>
        c.columnId === 'c1' ? { ...c, type: 'timestamp with time zone' } : c
      )
    };
    const m = await mount(facts, [
      ['1', '2026-10-01 05:43:00+00', 't'],
      ['2', null, 'f']
    ]);
    fireEvent.doubleClick(cell('note', 1));
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    const input = fieldOf('note', 1);
    // The field holds PostgreSQL's text, not MongoDB's ISO rewrite of it.
    expect(input.value).toBe('2026-10-01 05:43:00+00');
    expect(
      within(screen.getByTestId('anchored-editor')).getByTestId('edit-calendar')
    ).toBeVisible();
    const day = await screen.findByRole('button', { name: /October 15/ });
    fireEvent.click(day);
    expect(editValue().value).toBe('2026-10-15 05:43:00+00');
    // Escape closes the calendar first, then the edit.
    fireEvent.keyDown(editValue(), { key: 'Escape' });
    expect(screen.queryByTestId('edit-calendar')).toBeNull();
    expect(screen.getByTestId('anchored-editor')).toBeInTheDocument();
    fireEvent.keyDown(editValue(), { key: 'ArrowDown' });
    expect(screen.getByTestId('edit-calendar')).toBeInTheDocument();
    // NULL shows the keyword; the form shows on an empty value.
    fireEvent.change(editValue(), { target: { value: '' } });
    expect(editValue().placeholder).toBe('YYYY-MM-DD HH:MM:SS+00');
    fireEvent.change(editValue(), { target: { value: '2026-10-15 05:43:00+00' } });
    fireEvent.click(screen.getByTestId('edit-save'));
    expect(m.mutation.changes()?.changes).toEqual([
      {
        kind: 'update',
        rowToken: 'r0',
        values: { c1: { kind: 'value', text: '2026-10-15 05:43:00+00' } }
      }
    ]);
  });

  // The labels drop under the cell, every label until the user types.
  it('an enum cell offers its labels under the cell and stages the one picked', async () => {
    const facts: PgResultEdit = {
      ...EDITABLE,
      columns: EDITABLE.columns.map((c) =>
        c.columnId === 'c1'
          ? { ...c, type: 'sales.order_status', enumLabels: ['pending', 'shipped'] }
          : c
      )
    };
    const m = await mount(facts, [
      ['1', 'pending', 't'],
      ['2', null, 'f']
    ]);
    fireEvent.doubleClick(cell('note', 1));
    expect(fieldOf('note', 1).value).toBe('pending');
    // Every label shows until the user types.
    expect(screen.getByTestId('edit-enum-option-pending')).toBeInTheDocument();
    expect(screen.getByTestId('edit-enum-option-shipped')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('edit-enum-option-shipped'));
    expect(editValue().value).toBe('shipped');
    fireEvent.click(screen.getByTestId('edit-save'));
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'shipped' } } }
    ]);
    // A typed text filters; the arrows move, and Enter picks the label and stages it.
    fireEvent.doubleClick(cell('note', 2));
    fireEvent.change(editValue(), { target: { value: 'pen' } });
    expect(screen.queryByTestId('edit-enum-option-shipped')).toBeNull();
    fireEvent.keyDown(editValue(), { key: 'ArrowDown' });
    fireEvent.keyDown(editValue(), { key: 'Enter' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.changes()?.changes).toContainEqual({
      kind: 'update',
      rowToken: 'r1',
      values: { c1: { kind: 'value', text: 'pending' } }
    });
    // Escape closes the list first, then the edit; a text that is no label stays allowed.
    fireEvent.doubleClick(cell('note', 1));
    fireEvent.keyDown(editValue(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByTestId('anchored-editor')).toBeInTheDocument();
    // No label has `lost`, so no list shows, and Enter stages the text.
    fireEvent.change(editValue(), { target: { value: 'lost' } });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(editValue(), { key: 'Enter' });
    expect(m.mutation.changes()?.changes).toContainEqual({
      kind: 'update',
      rowToken: 'r0',
      values: { c1: { kind: 'value', text: 'lost' } }
    });
  });

  it('a staged DEFAULT draws its keyword, and a staged JSON value draws in place of the read', async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    const m = await mount(
      EDITABLE,
      [
        ['1', '{"a": 1}', 't'],
        ['2', null, 'f']
      ],
      jsonColumns
    );
    expect(cell('note', 1)).toHaveTextContent('a');
    m.edit.start(0, 'c1');
    m.edit.setText('{"z": 9}');
    expect(m.edit.save()).toBe(true);
    await flush();
    expect(cell('note', 1)).toHaveTextContent('z');
    // The staged JSON expands, and its tree shows the staged value.
    m.grid.expansion.toggle(0, 'c1');
    expect(m.grid.expansion.entries.peek()[1]).toMatchObject({ type: 'expanded', value: { z: 9 } });
    m.grid.expansion.toggle(0, 'c1');
    m.edit.start(0, 'c1');
    m.edit.setKind('default');
    expect(m.edit.save()).toBe(true);
    await flush();
    expect(cell('note', 1)).toHaveTextContent('DEFAULT');
    expect(cell('note', 1).querySelector('[data-default="true"]')).not.toBeNull();
    expect(cell('note', 1).querySelector('[data-null="true"]')).toBeNull();
  });

  it('the anchored editor: a boolean is true and false over the cell; T, F, Enter, Escape, Tab and the chip', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('done', 1));
    const group = screen.getByRole('radiogroup', { name: 'Edit done · boolean' });
    expect(screen.getByTestId('anchored-editor')).toContainElement(group);
    const radio = screen.getByTestId('edit-boolean-true');
    expect(radio).toBeChecked();
    expect(document.activeElement).toBe(radio);
    fireEvent.keyDown(radio, { key: 'f' });
    expect(screen.getByTestId('edit-boolean-false')).toBeChecked();
    fireEvent.keyDown(screen.getByTestId('edit-boolean-false'), { key: 'Enter' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c2: { kind: 'value', text: 'false' } } }
    ]);
    // The chip sets NULL, which chooses neither; T picks true; Escape cancels.
    fireEvent.doubleClick(cell('done', 2));
    fireEvent.keyDown(screen.getByTestId('edit-boolean-false'), { key: 'ArrowDown', altKey: true });
    fireEvent.click(await screen.findByTestId('edit-type-option-null'));
    expect(screen.getByTestId('edit-boolean-false')).not.toBeChecked();
    fireEvent.keyDown(screen.getByTestId('edit-boolean-false'), { key: 't' });
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'boolean', text: 'true' });
    fireEvent.keyDown(screen.getByTestId('edit-boolean-true'), { key: 'Escape' });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.count.peek()).toBe(1);
    // Shift+Tab stages and opens the editable cell before: row 2's note.
    fireEvent.doubleClick(cell('done', 2));
    fireEvent.click(screen.getByTestId('edit-boolean-true'));
    fireEvent.keyDown(screen.getByTestId('edit-boolean-true'), { key: 'Tab', shiftKey: true });
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1, columnId: 'c1' });
    expect(m.mutation.changes()?.changes).toContainEqual({
      kind: 'update',
      rowToken: 'r1',
      values: { c2: { kind: 'value', text: 'true' } }
    });
  });

  it('the anchored editor: a JSON cell edits its text in the box; Ctrl+Enter stages, a click elsewhere too', async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    const m = await mount(
      EDITABLE,
      [
        ['1', '42', 't'],
        ['2', null, 'f']
      ],
      jsonColumns
    );
    fireEvent.doubleClick(cell('note', 1));
    const box = fieldOf('note', 1);
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.className).toContain('font-mono');
    fireEvent.change(box, { target: { value: '{"a": 1}' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: '{"a": 1}' } } }
    ]);
    // A NULL JSON cell shows the keyword; a typed text and a click elsewhere stage it.
    fireEvent.doubleClick(cell('note', 2));
    expect(editValue().placeholder).toBe('NULL');
    fireEvent.change(editValue(), { target: { value: '[1]' } });
    act(() => editValue().blur());
    await flush();
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.changes()?.changes).toContainEqual({
      kind: 'update',
      rowToken: 'r1',
      values: { c1: { kind: 'value', text: '[1]' } }
    });
  });

  it('a NULL boolean set to a value stages the false it shows', async () => {
    const m = await mount();
    act(() => {
      m.edit.start(1, 'c2');
      m.edit.setKind('null');
    });
    // NULL chooses neither.
    expect(screen.getByTestId('edit-boolean-true')).not.toBeChecked();
    expect(screen.getByTestId('edit-boolean-false')).not.toBeChecked();
    act(() => m.edit.setKind('boolean'));
    await flush();
    expect(screen.getByTestId('edit-boolean-false')).toBeChecked();
    expect(m.edit.save()).toBe(true);
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r1', values: { c2: { kind: 'value', text: 'false' } } }
    ]);
  });

  it('the strip lists each new row with its values, and Remove drops one', async () => {
    const m = await mount();
    m.edit.openAddRow();
    m.edit.setField('a1', { text: '9' });
    expect(m.edit.stageRow()).toBe(true);
    await flush();
    const list = screen.getByTestId('draft-new-rows');
    expect(list).toHaveTextContent('New row');
    expect(list).toHaveTextContent('id = 9, note = DEFAULT, internal = NULL');
    fireEvent.click(within(list).getByRole('button', { name: 'Remove' }));
    expect(m.mutation.count.peek()).toBe(0);
    expect(screen.queryByTestId('draft-new-rows')).toBeNull();
  });

  it('while the draft is held, Discard, Remove and the menu rows are off', async () => {
    const m = await mount();
    m.edit.openAddRow();
    m.edit.setField('a1', { text: '9' });
    m.edit.stageRow();
    expect(m.mutation.deleteRows(['r1'])).toBeNull();
    act(() => m.mutation.setBusy(true));
    await flush();
    expect(screen.getByTestId('draft-discard')).toBeDisabled();
    expect(
      within(screen.getByTestId('draft-new-rows')).getByRole('button', { name: 'Remove' })
    ).toBeDisabled();
    const rowMenu = m.menus.sectionsFor({ kind: 'row', operationId: 'op', rowIndex: 1 });
    const undo = rowMenu
      .flatMap((section) => section.items)
      .find((i) => i.id === 'grid.undoDelete');
    expect(undo).toMatchObject({ disabled: true, disabledReason: BUSY_DRAFT_TEXT });
    const background = m.menus.sectionsFor({ kind: 'background', operationId: 'op' });
    const discard = background
      .flatMap((section) => section.items)
      .find((i) => i.id === 'grid.discard');
    expect(discard).toMatchObject({ disabled: true });
    m.menus.dispatch('grid.discard', { kind: 'background', operationId: 'op' });
    expect(m.mutation.count.peek()).toBe(2);
    act(() => m.mutation.setBusy(false));
  });

  it('a rolled-back and an unknown outcome show beside the pending changes', async () => {
    const m = await mount();
    expect(m.mutation.setCell('r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    const outcome = signal<ApplyOutcome | null>({
      kind: 'rolled-back',
      message: CONFLICT_TEXT,
      conflict: true,
      row: 'id = 1'
    });
    const review = {
      outcome,
      flow: signal('idle'),
      committing: signal(false),
      applying: signal(null),
      review: vi.fn(),
      stop: vi.fn(),
      dismissOutcome: () => outcome.set(null)
    } as unknown as ProviderReview;
    const { container } = render(<DraftStrip mutation={m.mutation} review={review} />);
    const line = within(container).getByTestId('apply-outcome');
    expect(line).toHaveTextContent('Changes rolled back.');
    expect(line).toHaveTextContent('(id = 1)');
    expect(within(container).getByTestId('draft-strip')).toHaveTextContent('1 pending change');
    act(() => {
      outcome.set({ kind: 'unknown' });
      m.mutation.markStale();
    });
    expect(within(container).getByTestId('apply-outcome')).toHaveTextContent(
      'Write outcome unknown. The commit was not confirmed, so the changes may be saved. Check the database before you apply again.'
    );
    // The stale text would say to run the query again: the unknown line says otherwise.
    expect(within(container).getByTestId('draft-strip')).not.toHaveTextContent('run the query');
  });

  it('the strip offers Apply with the count, a quiet Review and Discard, all 20px', async () => {
    const m = await mount();
    expect(m.mutation.setCell('r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    const review = {
      outcome: signal(null),
      flow: signal('idle'),
      committing: signal(false),
      applying: signal(null),
      review: vi.fn(),
      applyNow: vi.fn(),
      stop: vi.fn(),
      dismissOutcome: vi.fn()
    } as unknown as ProviderReview;
    const { container } = render(<DraftStrip mutation={m.mutation} review={review} />);
    const apply = within(container).getByTestId('draft-apply');
    expect(apply).toHaveTextContent('Apply 1 change');
    // The band's main action is the header's active look, not a filled button.
    expect(apply.className).toContain('text-primary');
    expect(apply.className).not.toContain('bg-action');
    fireEvent.click(apply);
    expect(review.applyNow).toHaveBeenCalledTimes(1);
    const reviewButton = within(container).getByTestId('draft-review');
    expect(reviewButton.className).not.toContain('text-primary');
    fireEvent.click(reviewButton);
    expect(review.review).toHaveBeenCalledTimes(1);
    for (const id of ['draft-apply', 'draft-review', 'draft-discard']) {
      expect(within(container).getByTestId(id).className).toContain('h-5');
    }
  });

  it("an apply whose first stage went out says Committing, and ClickHouse's Writing", async () => {
    const applying = (committing: boolean) =>
      ({
        outcome: signal(null),
        flow: signal('applying'),
        committing: signal(committing),
        applying: signal('op-apply'),
        review: vi.fn(),
        applyNow: vi.fn(),
        stop: vi.fn(),
        dismissOutcome: vi.fn()
      }) as unknown as ProviderReview;
    const pg = await mount();
    expect(pg.mutation.setCell('r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    const first = render(<DraftStrip mutation={pg.mutation} review={applying(false)} />);
    expect(within(first.container).getByTestId('apply-state')).toHaveTextContent('Applying…');
    first.unmount();
    const second = render(<DraftStrip mutation={pg.mutation} review={applying(true)} />);
    expect(within(second.container).getByTestId('apply-state')).toHaveTextContent('Committing…');
    second.unmount();
    // ClickHouse has no COMMIT: each stage commits on its own.
    const ch = await mount(EDITABLE, undefined, COLUMNS, 'clickhouse');
    expect(ch.mutation.setCell('r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    const third = render(<DraftStrip mutation={ch.mutation} review={applying(true)} />);
    const state = within(third.container).getByTestId('apply-state');
    expect(state).toHaveTextContent('Writing…');
    expect(state).not.toHaveTextContent('Committing');
  });

  it('a read whose edit snapshot ended says so with Run again; a double-click warns', async () => {
    const m = await mount({ editable: false, refusal: 'expired' } as PgResultEdit);
    const onRunAgain = vi.fn();
    const { container } = render(<DraftStrip mutation={m.mutation} onRunAgain={onRunAgain} />);
    const line = within(container).getByTestId('edit-expired');
    expect(line).toHaveTextContent('its edit snapshot lasts 30 minutes');
    fireEvent.click(within(line).getByRole('button', { name: 'Run again' }));
    expect(onRunAgain).toHaveBeenCalledTimes(1);
    fireEvent.doubleClick(cell('note', 1));
    expect(m.opened).toEqual([]);
    expect(m.toast.warning).toHaveBeenCalledTimes(1);
  });

  it('a conflict offers Reload rows first, marks its row, and a stale draft offers it too', async () => {
    const m = await mount();
    expect(m.mutation.setCell('r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    const outcome = signal<ApplyOutcome | null>({
      kind: 'rolled-back',
      message: CONFLICT_TEXT,
      conflict: true,
      row: 'id = 1'
    });
    const review = {
      outcome,
      flow: signal('idle'),
      committing: signal(false),
      applying: signal(null),
      review: vi.fn(),
      stop: vi.fn(),
      dismissOutcome: () => outcome.set(null)
    } as unknown as ProviderReview;
    const onReload = vi.fn();
    const { container } = render(
      <DraftStrip mutation={m.mutation} review={review} onReload={onReload} />
    );
    fireEvent.click(within(container).getByTestId('outcome-reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    // A review of the same rows would conflict again: Review changes is not the primary action.
    expect(within(container).getByTestId('outcome-reload').className).toContain('text-primary');
    expect(within(container).getByTestId('draft-apply').className).not.toContain('text-primary');
    // The grid marks the row the conflict names.
    act(() => m.mutation.markConflict('r0'));
    await flush();
    expect(m.edit.markOf(0, 'c1')?.conflict).toBe(true);
    expect(m.edit.markOf(1, 'c1')?.conflict).toBeFalsy();
    expect(cell('note', 1).className).toContain('--color-error');
    // A stale draft keeps its changes through Reload rows too.
    act(() => {
      outcome.set(null);
      m.mutation.markStale();
    });
    fireEvent.click(within(container).getByTestId('draft-reload'));
    expect(onReload).toHaveBeenCalledTimes(2);
  });

  it('Tab passes a cut cell and a deleted row', async () => {
    const m = await mount({ ...EDITABLE, rowTokens: ['r0', 'r1', 'r2'] }, [
      ['1', 'a', 't'],
      ['2', { kind: 'truncated', prefix: 'x', originalBytes: 9000 }, 'f'],
      ['3', 'c', 't']
    ]);
    m.edit.start(0, 'c2');
    m.edit.saveAndNext();
    // Row 2's note is cut: Tab goes to its done.
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1, columnId: 'c2' });
    m.edit.cancel();
    expect(m.mutation.deleteRows(['r1'])).toBeNull();
    m.edit.start(0, 'c2');
    m.edit.saveAndNext();
    // Row 2 is marked for deletion: Tab goes to row 3.
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 2, columnId: 'c1' });
  });

  // The calendar is open under the cell.
  it('a calendar pick keeps the fraction and a year below 100', async () => {
    const facts: PgResultEdit = {
      ...EDITABLE,
      columns: EDITABLE.columns.map((c) =>
        c.columnId === 'c1' ? { ...c, type: 'timestamp with time zone' } : c
      )
    };
    await mount(facts, [
      ['1', '2026-10-01 05:43:00.123456+00', 't'],
      ['2', '0050-03-15 10:00:00+00', 'f']
    ]);
    fireEvent.doubleClick(cell('note', 1));
    fireEvent.click(await screen.findByRole('button', { name: /October 15/ }));
    expect(editValue().value).toBe('2026-10-15 05:43:00.123456+00');
    fireEvent.click(screen.getByTestId('edit-cancel'));
    fireEvent.doubleClick(cell('note', 2));
    fireEvent.click(await screen.findByRole('button', { name: /March 20/ }));
    expect(editValue().value).toBe('0050-03-20 10:00:00+00');
  });

  it('after a sort, an edit and a delete of display row 1 carry the token of its read row', async () => {
    const m = await mount();
    act(() => m.grid.setSort('c0', 'desc'));
    await flush();
    // Display row 1 is the read's second row now (id 2).
    expect(cell('id', 1)).toHaveTextContent('2');
    fireEvent.doubleClick(cell('note', 1));
    // The read showed NULL there: the field in the cell is empty, and a typed text is a value.
    const input = fieldOf('note', 1);
    fireEvent.change(input, { target: { value: 'sorted' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r1', values: { c1: { kind: 'value', text: 'sorted' } } }
    ]);
    m.menus.dispatch('grid.deleteRow', { kind: 'row', operationId: 'op', rowIndex: 0 });
    expect(m.edit.markOf(0, 'c0')?.deleted).toBe(true);
    expect(m.edit.markOf(1, 'c0')?.deleted).toBeFalsy();
  });

  it("after a sort, the row menu's Delete Row deletes the row it was opened on", async () => {
    const m = await mount();
    act(() => m.grid.setSort('c0', 'desc'));
    await flush();
    // Display row 1 holds the read's second row (id 2, token r1).
    expect(cell('id', 1)).toHaveTextContent('2');
    const row = cell('id', 1).parentElement!;
    fireEvent.contextMenu(row.querySelector('.tv-cell--sticky-idx')!);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete Row/ }));
    expect(m.mutation.changes()?.changes).toEqual([{ kind: 'delete', rowToken: 'r1' }]);
  });

  it('a refused insert turns off Insert Row only; Edit Value, Delete Row and Review stay', async () => {
    const m = await mount({ ...EDITABLE, insert: { fields: [], refusal: 'required-column' } });
    const rows = (target: Parameters<typeof m.menus.sectionsFor>[0]) =>
      m.menus.sectionsFor(target).flatMap((section) => section.items);
    const background = rows({ kind: 'background', operationId: 'op' });
    expect(background.find((r) => r.id === 'grid.addRow')).toMatchObject({ disabled: true });
    expect(
      rows({ kind: 'row', operationId: 'op', rowIndex: 0 }).find((r) => r.id === 'grid.deleteRow')
        ?.disabled
    ).toBeFalsy();
    expect(
      rows({ kind: 'cell', operationId: 'op', rowIndex: 0, columnId: 'c1' }).find(
        (r) => r.id === 'grid.editValue'
      )?.disabled
    ).toBeFalsy();
    // A change still stages: only the insert is refused.
    expect(m.mutation.setCell('r0', 'c1', { kind: 'value', text: 'x' })).toBeNull();
  });

  it('a selection with a row the read did not capture deletes nothing and says why', async () => {
    const m = await mount();
    expect(m.edit.deleteRows([0, 99])).toBe(false);
    expect(m.mutation.count.peek()).toBe(0);
    expect(m.toast.error).toHaveBeenCalledWith('Nothing was marked for deletion', {
      detail: 'A selected row cannot be deleted here. Run the query again to edit.'
    });
  });

  // F2 opens JSON's text box over the cell.
  it('on an expandable JSON cell Enter opens its panel and F2 opens the editor, as on MongoDB', async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    await mount(
      EDITABLE,
      [
        ['1', '{"a": 1}', 't'],
        ['2', null, 'f']
      ],
      jsonColumns
    );
    const grid = screen.getByTestId('table-view-container');
    fireEvent.mouseDown(cell('note', 1));
    fireEvent.keyDown(grid, { key: 'Enter' });
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    fireEvent.keyDown(grid, { key: 'F2' });
    const box = screen.getByRole('textbox', { name: 'Edit note · text' });
    expect(box.tagName).toBe('TEXTAREA');
    expect(screen.getByTestId('anchored-editor')).toContainElement(box);
  });

  // The node edits in the layer on its row; the layer's frame is its mark, so the row's own outline
  // is not drawn.
  it('a double-click on a leaf of the JSON tree edits that node on its row; Enter stages', async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    const m = await mount(
      EDITABLE,
      [
        ['1', '{"a": 1, "b": "x"}', 't'],
        ['2', null, 'f']
      ],
      jsonColumns
    );
    const grid = screen.getByTestId('table-view-container');
    fireEvent.mouseDown(cell('note', 1));
    fireEvent.keyDown(grid, { key: 'Enter' });
    fireEvent.doubleClick(screen.getByText('a:'));
    await flush();
    const field = screen.getByRole('textbox', { name: 'Edit note · text · note.a' });
    expect(screen.getByTestId('anchored-editor')).toContainElement(field);
    // The cell carries the editing outline; the layer is the node's mark.
    expect(document.querySelector('.tv-nested-row--editing')).toBeNull();
    expect(cell('note', 1).className).toContain('tv-cell--editing');
    // The chip offers JSON's kinds; the number shows as Number.
    expect(screen.getByTestId('edit-type')).toHaveTextContent('Number');
    const input = screen.getByTestId('edit-value');
    fireEvent.change(input, { target: { value: '01' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await flush();
    expect(screen.getByText('A JSON number looks like 12, -0.5 or 1e3.')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('edit-value'), { target: { value: '7' } });
    fireEvent.keyDown(screen.getByTestId('edit-value'), { key: 'Enter' });
    await flush();
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.changes()?.changes).toEqual([
      {
        kind: 'update',
        rowToken: 'r0',
        values: { c1: { kind: 'value', text: '{"a": 7, "b": "x"}' } }
      }
    ]);
    // The open tree shows the staged value.
    expect(screen.getByText('a:').parentElement).toHaveTextContent('7');
  });

  it('a leaf of a column that cannot be edited warns with the reason', async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    const readOnly: PgResultEdit = {
      ...EDITABLE,
      columns: EDITABLE.columns.map((c) => (c.columnId === 'c1' ? { ...c, refusal: 'key' } : c))
    };
    const m = await mount(readOnly, [['1', '{"a": 1}', 't']], jsonColumns);
    fireEvent.mouseDown(cell('note', 1));
    fireEvent.keyDown(screen.getByTestId('table-view-container'), { key: 'Enter' });
    expect(screen.getByText('a:').closest('button')?.getAttribute('title')).toBeNull();
    fireEvent.doubleClick(screen.getByText('a:'));
    await flush();
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    expect(m.toast.warning).toHaveBeenCalledWith('This value cannot be edited', {
      detail: COLUMN_EDIT_REFUSAL_TEXT.key
    });
  });

  it("a right-click on a node opens MongoDB's node menu; Unset Field stages", async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    const m = await mount(EDITABLE, [['1', '{"a": 1, "b": "x"}', 't']], jsonColumns);
    fireEvent.mouseDown(cell('note', 1));
    fireEvent.keyDown(screen.getByTestId('table-view-container'), { key: 'Enter' });
    fireEvent.contextMenu(screen.getByText('b:'));
    const items = (await screen.findAllByRole('menuitem')).map((el) => el.textContent);
    expect(items).toEqual(
      expect.arrayContaining(['Edit Value', 'Unset Field', 'Copy Value', 'Copy Key', 'Copy Path'])
    );
    fireEvent.click(screen.getByRole('menuitem', { name: /Unset Field/ }));
    await flush();
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: '{"a": 1}' } } }
    ]);
  });

  it('a line break in a JSON string survives the one-line field, LF and CRLF', async () => {
    const jsonColumns = [
      col(0, 'id', 'int4', 23),
      { ...col(1, 'note', 'jsonb', 3802), category: 'json' } as SqlColumn,
      col(2, 'done', 'bool', 16)
    ];
    for (const lineBreak of ['\\n', '\\r\\n']) {
      cleanup();
      const m = await mount(
        EDITABLE,
        [['1', `{"a": "first${lineBreak}second"}`, 't']],
        jsonColumns
      );
      m.edit.node.start(0, 'c1', ['a'], 'note.a');
      await flush();
      const input = screen.getByTestId('edit-value') as HTMLInputElement;
      expect(input.value).toBe(`"first${lineBreak}second"`);
      fireEvent.change(input, { target: { value: `"first${lineBreak}second!"` } });
      fireEvent.keyDown(screen.getByTestId('edit-value'), { key: 'Enter' });
      await flush();
      expect(m.mutation.changes()?.changes).toEqual([
        {
          kind: 'update',
          rowToken: 'r0',
          values: { c1: { kind: 'value', text: `{"a": "first${lineBreak}second!"}` } }
        }
      ]);
    }
  });

  // A text with line breaks opens the text box over the cell.
  it('a text with line breaks opens the text box over the cell; Enter adds a line, Ctrl+Enter stages', async () => {
    const m = await mount(EDITABLE, [
      ['1', 'first\r\nsecond', 't'],
      ['2', 'one line', 'f']
    ]);
    fireEvent.doubleClick(cell('note', 1));
    await flush();
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    const area = fieldOf('note', 1);
    expect(area.tagName).toBe('TEXTAREA');
    expect(area.value).toBe('first\r\nsecond');
    expect(screen.getByRole('button', { name: 'Stage' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+Enter'
    );
    fireEvent.change(area, { target: { value: 'first\r\nsecond\nthird' } });
    // Enter is a new line in the text box: nothing is staged.
    fireEvent.keyDown(area, { key: 'Enter' });
    expect(m.mutation.count.peek()).toBe(0);
    expect(screen.getByTestId('anchored-editor')).toBeInTheDocument();
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true });
    expect(screen.queryByTestId('anchored-editor')).toBeNull();
    expect(m.mutation.count.peek()).toBe(1);
    expect(cell('note', 1).getAttribute('title')).toContain('third');
    // A text with no line break edits in one line, where Enter stages.
    fireEvent.doubleClick(cell('note', 2));
    await flush();
    expect(fieldOf('note', 2).tagName).toBe('INPUT');
  });
});

describe('scroll under an open edit in the anchored editor', () => {
  /** Boxes in the page for the scroller and the cell under edit; the host sits at the origin. */
  function layout(cellTop: () => number) {
    const scroller = screen.getByTestId('table-scroll');
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 600 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
    const box = (left: number, top: number, width: number, height: number) =>
      ({
        left,
        top,
        width,
        height,
        x: left,
        y: top,
        right: left + width,
        bottom: top + height,
        toJSON: () => ({})
      }) as DOMRect;
    return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      if (this === scroller || this.hasAttribute('data-edit-layer')) return box(0, 0, 600, 300);
      if (this.getAttribute('role') === 'columnheader') return box(0, 0, 100, 30);
      if (this.classList.contains('tv-cell--editing') && this.closest('[role="rowgroup"]')) {
        return box(140, cellTop(), 120, 26);
      }
      return box(0, 0, 0, 0);
    });
  }

  it('the field and its text survive the row scrolling out; a key brings it back; Enter stages', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    let top = 60;
    const spy = layout(() => top);
    fireEvent.change(editValue(), { target: { value: 'kept' } });
    const layer = () => screen.getByTestId('anchored-editor');
    expect(layer()).not.toHaveAttribute('data-hidden');
    // The row scrolls out under the header: the layer hides, the field keeps its text and focus.
    top = -40;
    fireEvent.scroll(screen.getByTestId('table-scroll'));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(layer()).toHaveAttribute('data-hidden', 'true');
    expect(editValue().value).toBe('kept');
    expect(document.activeElement).toBe(editValue());
    // A key in the hidden field scrolls the cell back into view.
    scrolledTo.mockClear();
    fireEvent.keyDown(editValue(), { key: 'ArrowLeft' });
    expect(scrolledTo).toHaveBeenCalledWith(0, { align: 'auto' });
    top = 60;
    fireEvent.scroll(screen.getByTestId('table-scroll'));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(layer()).not.toHaveAttribute('data-hidden');
    fireEvent.keyDown(editValue(), { key: 'Enter' });
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'kept' } } }
    ]);
    spy.mockRestore();
  });

  it('one edit at a time: another cell stages the open one first; a refusal keeps it and opens nothing', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    fireEvent.change(editValue(), { target: { value: 'first' } });
    act(() => {
      m.edit.start(1, 'c1');
    });
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'first' } } }
    ]);
    act(() => m.edit.setText('x'.repeat(1024 * 1024 + 1)));
    let reason: string | null = null;
    act(() => {
      reason = m.edit.start(0, 'c1');
    });
    expect(reason).toBe('A value is over 1 MiB.');
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1, error: 'A value is over 1 MiB.' });
  });

  it('a panel dragged to a sliver stages the open edit and says so', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    fireEvent.change(editValue(), { target: { value: 'hidden' } });
    act(() => m.edit.stageHidden());
    expect(m.toast.info).toHaveBeenCalledWith('The open edit was staged', {
      detail: 'The result panel is too small to show it.'
    });
    expect(m.mutation.count.peek()).toBe(1);
    expect(m.edit.editing.peek()).toBeNull();
  });
});

describe('a typed character edits the focused cell', () => {
  /** Focuses a cell with the mouse, then types `key` on the grid. */
  const typeOn = (name: string, row: number, key: string) => {
    fireEvent.mouseDown(cell(name, row));
    return fireEvent.keyDown(screen.getByTestId('table-view-container'), { key });
  };

  it('a character opens the field in the cell with it, the caret after it; Enter stages it', async () => {
    const m = await mount();
    // The key is taken from the browser, so the field does not get it a second time.
    expect(typeOn('note', 1, 'x')).toBe(false);
    const input = fieldOf('note', 1);
    expect(input.value).toBe('x');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 1]);
    fireEvent.change(input, { target: { value: 'xy' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'xy' } } }
    ]);
  });

  // A boolean opens true and false over the cell.
  it('a character on a NULL cell makes a value; on a boolean cell it opens true and false', async () => {
    const m = await mount();
    typeOn('note', 2, 'q');
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'q' });
    fireEvent.keyDown(fieldOf('note', 2), { key: 'Escape' });
    typeOn('done', 1, 'x');
    // True and false; the character is not a boolean.
    expect(screen.getByRole('radiogroup', { name: 'Edit done · boolean' })).toBeInTheDocument();
    expect(screen.getByTestId('edit-boolean-true')).toBeChecked();
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'boolean', text: 'true' });
  });

  it('a character on a read-only column opens nothing and warns nothing', async () => {
    const m = await mount();
    expect(typeOn('id', 1, 'x')).toBe(true);
    expect(document.querySelector('.tv-cell__input')).toBeNull();
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    expect(m.toast.warning).not.toHaveBeenCalled();
    // Ctrl with a letter is a command, not a typed character.
    fireEvent.keyDown(screen.getByTestId('table-view-container'), { key: 'z', ctrlKey: true });
    expect(m.edit.editing.peek()).toBeNull();
  });

  it('a character on a ClickHouse grid edits; on a duplicate-key row it opens nothing and warns nothing', async () => {
    const ch = (ordinal: number, name: string, typeName: string) =>
      ({
        id: `c${ordinal}`,
        ordinal,
        name,
        typeName,
        format: 'clickhouse-json',
        category: 'text'
      }) as SqlColumn;
    const m = await mount(
      { ...EDITABLE, rowRefusals: { r0: 'duplicate-key' } } as PgResultEdit,
      [
        ['1', 'a', 'x'],
        ['2', 'b', 'y']
      ],
      [ch(0, 'id', 'UInt64'), ch(1, 'note', 'String'), ch(2, 'done', 'String')],
      'clickhouse'
    );
    expect(typeOn('note', 1, 'x')).toBe(true);
    expect(document.querySelector('.tv-cell__input')).toBeNull();
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    expect(m.toast.warning).not.toHaveBeenCalled();
    expect(typeOn('note', 2, 'x')).toBe(false);
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'x' });
  });
});

describe('the edit field: a click elsewhere, a pasted line break and an IME Enter', () => {
  it('a click on another field stages the edit and leaves the focus there', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    const input = fieldOf('note', 1);
    fireEvent.change(input, { target: { value: 'changed' } });
    const other = document.createElement('input');
    document.body.appendChild(other);
    act(() => other.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(m.mutation.count.peek()).toBe(1);
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  // The paste grows the field into the text box.
  it('a pasted text with a line break grows the field into the text box with the whole text', async () => {
    await mount();
    fireEvent.doubleClick(cell('note', 1));
    const input = fieldOf('note', 1);
    fireEvent.paste(input, { clipboardData: { getData: () => 'one\ntwo' } });
    expect(screen.queryByTestId('edit-bar')).toBeNull();
    expect(editValue().tagName).toBe('TEXTAREA');
    expect(editValue().value).toBe('one\ntwo');
    expect(document.activeElement).toBe(editValue());
  });

  it('the Enter that confirms an IME candidate (keyCode 229) does not stage', async () => {
    const m = await mount();
    fireEvent.doubleClick(cell('note', 1));
    const input = fieldOf('note', 1);
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(m.mutation.count.peek()).toBe(0);
    expect(fieldOf('note', 1)).toBeInTheDocument();
  });
});
