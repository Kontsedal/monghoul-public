import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  BYTES_VALUE_TEXT,
  CUT_VALUE_TEXT
} from '@renderer/features/sqlQuery/edit/providerMutationDraft';
import {
  CARRIAGE_RETURN_TEXT,
  createProviderEdit
} from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  AREA_TEXT_LIMIT,
  editorFor
} from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import {
  createProviderMutation,
  STALE_DRAFT_TEXT
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import type { ProviderReview } from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { createAppEvents } from '@renderer/platform/events';
import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { RESULT_EDIT_REFUSAL_TEXT } from '@shared/providers/sql/sqlEdit';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The SQL grid's cell editor, Add row form and edit menus: a cut value cannot be edited, a refused
 * Stage row leaves the draft as it was, and the menus offer the staged rows' own actions.
 */

const col = (ordinal: number, name: string, typeOid: number) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid,
    typeName: 'text',
    format: 'postgres-text',
    category: 'text'
  }) as SqlColumn;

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
    columns: [col(0, 'id', 23), col(1, 'note', 25)],
    rows: [
      ['1', { kind: 'truncated', prefix: 'ab', originalBytes: 9 }],
      ['2', 'b']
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

const FACTS: PgResultEdit = {
  editable: true,
  snapshotId: 's1',
  relation: { schema: 'sales', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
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
      }
    ],
    refusal: null
  },
  canDelete: true
};

async function setup(
  facts: PgResultEdit = FACTS,
  review?: ProviderReview,
  shown: SqlResult = RESULT
) {
  const result = signal<SqlResult | null>(shown);
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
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
      mutation,
      ...(review ? { review } : {})
    });
    return { grid, mutation, edit, menus };
  });
  const c = createTestController(host, {
    deps: {
      trpc: { providerMutations: { editState: { query: async () => facts } } },
      events: createAppEvents(),
      toast,
      clipboard: { writeText: async () => {} }
    } as never,
    props: undefined as never
  });
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  return { ...c.api, toast, result };
}

/** The row IDs of a menu's sections. */
const ids = (sections: ActionMenuSection[]) =>
  sections.flatMap((s) => s.items.map((item) => item.id));

describe('the grid of a ClickHouse result', () => {
  const clickhouse = {
    ...RESULT,
    providerId: 'clickhouse',
    payload: {
      ...(RESULT.payload as object),
      columns: [
        { ...col(0, 'id', 0), typeName: 'UInt64', category: 'integer' },
        { ...col(1, 'note', 0), typeName: 'String' },
        { ...col(2, 'active', 0), typeName: 'Bool', category: 'boolean' },
        { ...col(3, 'at', 0), typeName: "DateTime('UTC')", category: 'timestamp' },
        { ...col(4, 'region', 0), typeName: 'String' }
      ],
      rows: [
        ['1', 'a', 'true', '2026-10-28 09:00:00', 'eu'],
        ['1', 'b', 'false', '2026-10-28 10:00:00', 'eu'],
        ['2', 'c', 'true', '2026-10-28 11:00:00', 'us']
      ]
    }
  } as SqlResult;
  const facts: PgResultEdit = {
    editable: true,
    snapshotId: 'k1',
    relation: { schema: 'events', name: 'accounts' },
    columns: [
      { columnId: 'c0', name: 'id', attnum: 1, type: 'UInt64', refusal: 'key' },
      { columnId: 'c1', name: 'note', attnum: 2, type: 'String', refusal: null, hasDefault: true },
      { columnId: 'c2', name: 'active', attnum: 3, type: 'Nullable(Bool)', refusal: null },
      { columnId: 'c3', name: 'at', attnum: 4, type: "DateTime('UTC')", refusal: null },
      { columnId: 'c4', name: 'region', attnum: 5, type: 'String', refusal: 'partition-key' }
    ],
    rowTokens: ['k0', 'k1', 'k2'],
    rowRefusals: { k0: 'duplicate-key', k1: 'duplicate-key' },
    insert: { fields: [], refusal: null },
    canDelete: true
  };
  const row = (sections: ActionMenuSection[], id: string) =>
    sections.flatMap((s) => s.items).find((item) => item.id === id);

  it('edits a cell of a row the server did not refuse, in the cell', async () => {
    const m = await setup(facts, undefined, clickhouse);
    expect(m.edit.canEdit('c1')).toBe(true);
    expect(m.edit.start(2, 'c1')).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({ text: 'c', hasDefault: false });
  });

  it('a duplicate-key row is read only: its cells say why, and its menus are off', async () => {
    const m = await setup(facts, undefined, clickhouse);
    const reason = 'Another row has the same key, so this row cannot be found again.';
    expect(m.edit.start(0, 'c1')).toBe(reason);
    expect(m.edit.markOf(0, 'c1')).toMatchObject({ readOnly: reason, rowReadOnly: true });
    expect(m.edit.markOf(2, 'c1').rowReadOnly).toBeUndefined();
    const cell = m.menus.sectionsFor({
      kind: 'cell',
      operationId: 'op',
      rowIndex: 1,
      columnId: 'c1'
    });
    expect(row(cell, 'grid.editValue')).toMatchObject({ disabled: true, disabledReason: reason });
    const rows = m.menus.sectionsFor({ kind: 'row', operationId: 'op', rowIndex: 0 });
    expect(row(rows, 'grid.deleteRow')).toMatchObject({ disabled: true, disabledReason: reason });
    const other = m.menus.sectionsFor({ kind: 'row', operationId: 'op', rowIndex: 2 });
    expect(row(other, 'grid.deleteRow')?.disabled).toBeFalsy();
  });

  it('a partition key column says why it cannot change', async () => {
    const m = await setup(facts, undefined, clickhouse);
    expect(m.edit.start(2, 'c4')).toBe('A partition key value cannot be changed here.');
  });

  it('an engine refusal of the whole result names the MergeTree family', async () => {
    const m = await setup({ editable: false, refusal: 'engine' }, undefined, clickhouse);
    expect(m.edit.start(2, 'c1')).toBe('Only the rows of a MergeTree table can be edited.');
  });

  // A DateTime opens MongoDB's calendar, as a PostgreSQL timestamp does.
  it('a Bool edits as true or false, and a DateTime opens the calendar', async () => {
    const m = await setup(facts, undefined, clickhouse);
    m.edit.start(2, 'c2');
    expect(m.edit.editing.peek()).toMatchObject({ isBoolean: true, kind: 'boolean' });
    expect(editorFor(m.edit.editing.peek()!)).toBe('boolean');
    m.edit.start(2, 'c3');
    expect(editorFor(m.edit.editing.peek()!)).toBe('date');
    expect(m.edit.editing.peek()).toMatchObject({
      label: "at · DateTime('UTC')",
      text: '2026-10-28 11:00:00'
    });
  });

  it('offers no DEFAULT in an update: ClickHouse takes it only in a new row', async () => {
    const m = await setup(facts, undefined, clickhouse);
    expect(m.edit.hasDefault('c1')).toBe(false);
    const cell = m.menus.sectionsFor({
      kind: 'cell',
      operationId: 'op',
      rowIndex: 2,
      columnId: 'c1'
    });
    expect(row(cell, 'grid.setDefault')).toBeUndefined();
  });
});

describe('the SQL cell editor and Add row', () => {
  it('a cut value cannot be edited from its prefix; a whole one can', async () => {
    const m = await setup();
    expect(m.edit.start(0, 'c1')).toBe(CUT_VALUE_TEXT);
    expect(m.edit.start(1, 'c1')).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'b', label: 'note · text' });
  });

  it('a new result closes the editor and the form', async () => {
    const m = await setup();
    m.edit.start(1, 'c1');
    m.edit.openAddRow();
    m.result.set({ ...RESULT, operationId: 'op-2' });
    expect(m.edit.editing.peek()).toBeNull();
    expect(m.edit.addRowForm.peek()).toBeNull();
  });

  it('a refused Stage row keeps the form open and leaves the draft as it was', async () => {
    const m = await setup();
    m.edit.openAddRow();
    // DEFAULT on a required field with no default is refused.
    m.edit.setField('a1', { kind: 'default' });
    expect(m.edit.stageRow()).toBe(false);
    expect(m.edit.addRowForm.peek()?.error).toBe('id: id has no default and needs a value.');
    expect(m.mutation.count.peek()).toBe(0);
  });

  it("the menus offer the staged rows' actions: Revert, Undo Row Deletion, Delete N Rows, Copy Draft", async () => {
    const m = await setup();
    const cellMenu = () =>
      ids(m.menus.sectionsFor({ kind: 'cell', operationId: 'op', rowIndex: 1, columnId: 'c1' }));
    expect(cellMenu()).toEqual(expect.arrayContaining(['grid.editValue', 'grid.setNull']));
    expect(cellMenu()).not.toContain('grid.revertCell');
    // No default: no Set DEFAULT.
    expect(cellMenu()).not.toContain('grid.setDefault');
    m.menus.dispatch('grid.setNull', {
      kind: 'cell',
      operationId: 'op',
      rowIndex: 1,
      columnId: 'c1'
    });
    expect(cellMenu()).toContain('grid.revertCell');
    m.menus.dispatch('grid.deleteRow', { kind: 'row', operationId: 'op', rowIndex: 0 });
    expect(ids(m.menus.sectionsFor({ kind: 'row', operationId: 'op', rowIndex: 0 }))).toContain(
      'grid.undoDelete'
    );
    expect(ids(m.menus.sectionsFor({ kind: 'background', operationId: 'op' }))).toEqual(
      expect.arrayContaining(['grid.addRow', 'grid.review', 'grid.discard'])
    );
    // Copy Draft is for a stale draft only.
    expect(ids(m.menus.sectionsFor({ kind: 'background', operationId: 'op' }))).not.toContain(
      'grid.copyDraft'
    );
    m.mutation.markStale();
    expect(ids(m.menus.sectionsFor({ kind: 'background', operationId: 'op' }))).toContain(
      'grid.copyDraft'
    );
    m.menus.dispatch('grid.discard', { kind: 'background', operationId: 'op' });
    expect(m.mutation.count.peek()).toBe(0);
  });

  it("a write's RETURNING rows have no edit rows", async () => {
    const m = await setup();
    m.result.set({ ...RESULT, operationId: 'w', statementClass: 'dml' });
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ids(m.menus.sectionsFor({ kind: 'background', operationId: 'w' }))).not.toContain(
      'grid.addRow'
    );
  });
});

describe('the anchored editors', () => {
  const base = {
    kind: 'value' as const,
    type: 'text',
    text: 'a',
    isBoolean: false,
    isJson: false
  };

  it.each([
    ['a plain value', base, 'text'],
    ['NULL', { ...base, kind: 'null', text: '' }, 'text'],
    ['DEFAULT', { ...base, kind: 'default', text: '' }, 'text'],
    ['a boolean', { ...base, kind: 'boolean', text: 'true', isBoolean: true }, 'boolean'],
    // A NULL boolean too: it offers true and false.
    ['a NULL boolean', { ...base, kind: 'null', text: '', isBoolean: true }, 'boolean'],
    ['a date', { ...base, type: 'date' }, 'date'],
    ['a timestamptz', { ...base, type: 'timestamp(3) with time zone' }, 'date'],
    ['a ClickHouse DateTime', { ...base, type: "DateTime('UTC')" }, 'date'],
    ['a ClickHouse Date', { ...base, type: 'Nullable(Date32)' }, 'date'],
    // A PostgreSQL domain: its base type picks the editor.
    ['a domain over date', { ...base, type: 'sales.day', baseType: 'date' }, 'date'],
    ['a domain over text', { ...base, type: 'sales.code', baseType: 'text' }, 'text'],
    ['an enum', { ...base, enumLabels: ['open', 'done'] }, 'enum'],
    ['JSON', { ...base, isJson: true }, 'json'],
    ['a line break', { ...base, text: 'one\ntwo' }, 'area'],
    ['a CRLF line break', { ...base, text: 'one\r\ntwo' }, 'area'],
    ['200 characters', { ...base, text: 'x'.repeat(AREA_TEXT_LIMIT) }, 'text'],
    ['201 characters', { ...base, text: 'x'.repeat(AREA_TEXT_LIMIT + 1) }, 'area'],
    ['a grown field', { ...base, expanded: true }, 'area']
  ] as const)('editorFor: %s is %s', (_name, open, kind) => {
    expect(editorFor(open)).toBe(kind);
  });

  /** Four rows: a NULL note, a cut note, a bytes note and a plain one; `tag` is editable too. */
  const ROWS_RESULT: SqlResult = {
    ...RESULT,
    payload: {
      ...(RESULT.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
      columns: [col(0, 'id', 23), col(1, 'note', 25), col(2, 'tag', 25)],
      rows: [
        ['1', null, 'x'],
        ['2', { kind: 'truncated', prefix: 'ab', originalBytes: 9 }, 'y'],
        ['3', { kind: 'bytes', hex: 'ff', originalBytes: 1 }, 'z'],
        ['4', 'd', 'w']
      ]
    }
  };
  const ROWS_FACTS: PgResultEdit = {
    ...FACTS,
    columns: [
      ...(FACTS as Extract<PgResultEdit, { editable: true }>).columns,
      { columnId: 'c2', name: 'tag', attnum: 3, type: 'text', refusal: null }
    ],
    rowTokens: ['r0', 'r1', 'r2', 'r3']
  };

  it('start: a NULL cell opens in the cell at NULL; a typed character makes it a value', async () => {
    const m = await setup(ROWS_FACTS, undefined, ROWS_RESULT);
    expect(m.edit.start(0, 'c1')).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({
      kind: 'null',
      text: '',
      caret: 'select'
    });
    expect(m.edit.start(0, 'c1', { seed: 'q' })).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({
      kind: 'value',
      text: 'q',
      caret: 'end'
    });
    // F2 puts the caret at the end.
    m.edit.start(3, 'c1', { caret: 'end' });
    expect(m.edit.editing.peek()).toMatchObject({ text: 'd', caret: 'end' });
  });

  it('start: a seed replaces a staged value; a bytes cell refuses with or without one', async () => {
    const m = await setup(ROWS_FACTS, undefined, ROWS_RESULT);
    expect(m.mutation.setCell('r3', 'c1', { kind: 'value', text: 'staged' })).toBeNull();
    m.edit.start(3, 'c1');
    expect(m.edit.editing.peek()).toMatchObject({ text: 'staged' });
    m.edit.start(3, 'c1', { seed: 'n' });
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'n' });
    m.edit.cancel();
    expect(m.edit.start(2, 'c1', { seed: 'n' })).toBe(BYTES_VALUE_TEXT);
    expect(m.edit.start(2, 'c1')).toBe(BYTES_VALUE_TEXT);
    expect(m.edit.editing.peek()).toBeNull();
  });

  it('start: a seed on a ClickHouse result opens the editor with it', async () => {
    const m = await setup(FACTS, undefined, { ...RESULT, providerId: 'clickhouse' } as SqlResult);
    expect(m.edit.start(1, 'c1', { seed: 'x' })).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'x' });
  });

  // Alt+Enter grows the field into the text box in the cell's layer.
  it('a typed text on NULL makes a value; expand grows the field with the text and the caret', async () => {
    const m = await setup(ROWS_FACTS, undefined, ROWS_RESULT);
    m.edit.start(0, 'c1');
    const active = m.edit.active.peek();
    expect(active).toEqual({ rowIndex: 0, columnId: 'c1', target: 'cell' });
    m.edit.setText('typed');
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'typed' });
    // A keystroke does not change the active cell: the grid does not draw again.
    expect(m.edit.active.peek()).toBe(active);
    m.edit.expand(3);
    expect(m.edit.editing.peek()).toMatchObject({
      text: 'typed',
      expanded: true,
      caret: 3
    });
    expect(editorFor(m.edit.editing.peek()!)).toBe('area');
    // The field grew in place: the active cell is the same, and the grid does not draw again.
    expect(m.edit.active.peek()).toBe(active);
    expect(m.edit.save()).toBe(true);
    expect(m.mutation.changes()?.changes).toEqual([
      { kind: 'update', rowToken: 'r0', values: { c1: { kind: 'value', text: 'typed' } } }
    ]);
  });

  it('Tab and Shift+Tab pass read-only columns, deleted rows and cut cells, and stop at the ends', async () => {
    const m = await setup(ROWS_FACTS, undefined, {
      ...ROWS_RESULT,
      payload: {
        ...(ROWS_RESULT.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
        rows: [
          ['1', 'a', 'x'],
          ['2', { kind: 'truncated', prefix: 'ab', originalBytes: 9 }, 'y'],
          ['3', 'c', 'z'],
          ['4', 'd', 'w']
        ]
      }
    });
    expect(m.mutation.deleteRows(['r2'])).toBeNull();
    const at = () => {
      const open = m.edit.editing.peek();
      return open ? [open.rowIndex, open.columnId] : null;
    };
    m.edit.start(0, 'c1');
    const forward: unknown[] = [at()];
    for (let i = 0; i < 4; i++) {
      m.edit.saveAndNext();
      forward.push(at());
    }
    // Row 2's note is cut, row 3 is deleted, and Tab past the last cell closes the editor.
    expect(forward).toEqual([
      [0, 'c1'],
      [0, 'c2'],
      [1, 'c2'],
      [3, 'c1'],
      [3, 'c2']
    ]);
    m.edit.saveAndNext();
    expect(at()).toBeNull();
    m.edit.start(3, 'c2');
    const back: unknown[] = [at()];
    for (let i = 0; i < 4; i++) {
      m.edit.saveAndPrevious();
      back.push(at());
    }
    // The key column `id` is read only: Shift+Tab before row 1's note closes the editor.
    expect(back).toEqual([
      [3, 'c2'],
      [3, 'c1'],
      [1, 'c2'],
      [0, 'c2'],
      [0, 'c1']
    ]);
    m.edit.saveAndPrevious();
    expect(at()).toBeNull();
    // Nothing changed, so nothing is staged but the deletion.
    expect(m.mutation.count.peek()).toBe(1);
  });

  // A refusal keeps the edit where it is, with the reason.
  it('a refused save keeps the edit open in place with the reason and the text', async () => {
    const m = await setup(ROWS_FACTS, undefined, ROWS_RESULT);
    m.edit.start(3, 'c1');
    const big = 'x'.repeat(1024 * 1024 + 1);
    m.edit.setText(big);
    expect(m.edit.save()).toBe(false);
    expect(m.edit.editing.peek()).toMatchObject({
      expanded: true,
      error: 'A value is over 1 MiB.',
      text: big
    });
    m.edit.saveAndNext();
    // Tab after a refusal stages nothing and stays.
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 3, columnId: 'c1' });
    expect(m.mutation.count.peek()).toBe(0);
    // A new text clears the reason.
    m.edit.setText('short');
    expect(m.edit.editing.peek()?.error).toBeUndefined();
  });

  it('a typed or pasted text over 200 characters or with a line break grows the field, once', async () => {
    const m = await setup(ROWS_FACTS, undefined, ROWS_RESULT);
    m.edit.start(3, 'c1');
    expect(m.edit.editing.peek()).toMatchObject({ expanded: false, caret: 'select' });
    m.edit.setText('x'.repeat(AREA_TEXT_LIMIT), 200);
    expect(m.edit.editing.peek()?.expanded).toBe(false);
    m.edit.setText('x'.repeat(AREA_TEXT_LIMIT + 1), 7);
    expect(m.edit.editing.peek()).toMatchObject({ expanded: true, caret: 7 });
    // The box stays a box when the text is short again, and keeps the caret of its opening.
    m.edit.setText('x', 1);
    expect(m.edit.editing.peek()).toMatchObject({ expanded: true, caret: 7 });
    m.edit.cancel();
    m.edit.start(3, 'c1');
    m.edit.setText('one\ntwo');
    expect(m.edit.editing.peek()).toMatchObject({ expanded: true, caret: 'end' });
  });

  it('expand grows a text once: a grown field keeps the caret of its growth', async () => {
    const m = await setup(ROWS_FACTS, undefined, ROWS_RESULT);
    m.edit.start(3, 'c1');
    m.edit.expand();
    expect(m.edit.editing.peek()).toMatchObject({ expanded: true, caret: 'end' });
    m.edit.expand(1);
    expect(m.edit.editing.peek()?.caret).toBe('end');
  });

  it('the choice: NULL for a column that takes it, none for a required one', async () => {
    const required: PgResultEdit = {
      ...ROWS_FACTS,
      insert: {
        fields: [
          {
            fieldId: 'f2',
            name: 'tag',
            attnum: 3,
            type: 'text',
            required: true,
            hasDefault: false,
            columnId: 'c2'
          }
        ],
        refusal: null
      }
    } as PgResultEdit;
    const m = await setup(required, undefined, ROWS_RESULT);
    m.edit.start(3, 'c1');
    expect(m.edit.editing.peek()?.nullable).toBe(true);
    m.edit.start(3, 'c2');
    expect(m.edit.editing.peek()?.nullable).toBe(false);
  });
});

describe('cell menus, Set DEFAULT and a required boolean', () => {
  it("a deleted row's cell does not open; the menu says why", async () => {
    const m = await setup();
    m.edit.deleteRows([0]);
    expect(m.edit.start(0, 'c1')).toBe('The row is marked for deletion. Undo the deletion first.');
    expect(m.edit.editing.peek()).toBeNull();
  });

  it("Set DEFAULT follows the column's own default, also for a login with no INSERT", async () => {
    const m = await setup({
      ...FACTS,
      columns: FACTS.columns.map((c) => (c.columnId === 'c1' ? { ...c, hasDefault: true } : c)),
      insert: { fields: [], refusal: 'no-insert-privilege' }
    });
    expect(m.edit.hasDefault('c1')).toBe(true);
    // Row 2's note is whole (row 1's is cut).
    expect(m.edit.start(1, 'c1')).toBeNull();
    expect(m.edit.editing.peek()?.hasDefault).toBe(true);
  });

  it('a required boolean field of Add row starts at the false it shows', async () => {
    const m = await setup({
      ...FACTS,
      insert: {
        fields: [
          {
            fieldId: 'a9',
            name: 'done',
            attnum: 9,
            type: 'boolean',
            required: true,
            hasDefault: false,
            columnId: null
          }
        ],
        refusal: null
      }
    });
    m.edit.openAddRow();
    expect(m.edit.addRowForm.peek()?.fields[0]).toMatchObject({ kind: 'value', text: 'false' });
    m.edit.setField('a9', { kind: 'null' });
    m.edit.setField('a9', { kind: 'value' });
    expect(m.edit.addRowForm.peek()?.fields[0]).toMatchObject({ kind: 'value', text: 'false' });
  });

  it("the menu's Review Changes is off while a review or an apply runs", async () => {
    const flow = signal<'idle' | 'applying'>('applying');
    const m = await setup(FACTS, {
      flow,
      review: vi.fn(),
      copyable: signal(false)
    } as unknown as ProviderReview);
    expect(m.mutation.setCell('r1', 'c1', { kind: 'value', text: 'x' })).toBeNull();
    const reviewRow = () =>
      m.menus
        .sectionsFor({ kind: 'background', operationId: 'op' })
        .flatMap((section) => section.items)
        .find((item) => item.id === 'grid.review');
    expect(reviewRow()).toMatchObject({ disabled: true });
    flow.set('idle');
    expect(reviewRow()?.disabled).toBeFalsy();
  });
});

describe('carriage returns', () => {
  const withText = (values: string[]): SqlResult => ({
    ...RESULT,
    payload: {
      ...(RESULT.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
      rows: values.map((value, index) => [String(index + 1), value])
    }
  });

  it('a lone CR refuses the edit: a text field would turn it into a line break', async () => {
    const m = await setup(FACTS, undefined, withText(['a\rb', 'a\r\nb\n']));
    expect(m.edit.start(0, 'c1')).toBe(CARRIAGE_RETURN_TEXT);
    expect(m.edit.editing.peek()).toBeNull();
    // A CR in CRLF with a lone LF is not all CRLF: the same refusal.
    expect(m.edit.start(1, 'c1')).toBe(CARRIAGE_RETURN_TEXT);
  });

  it("a value of CRLF line breaks keeps them: the text field's LF goes back to CRLF", async () => {
    const m = await setup(FACTS, undefined, withText(['a\r\nb', 'a\nb']));
    expect(m.edit.start(0, 'c1')).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({ expanded: true, crlf: true });
    m.edit.setText('a\nb\nc');
    expect(m.edit.editing.peek()?.text).toBe('a\r\nb\r\nc');
    // A value of LF line breaks stays LF.
    m.edit.cancel();
    expect(m.edit.start(1, 'c1')).toBeNull();
    expect(m.edit.editing.peek()?.crlf).toBeUndefined();
    m.edit.setText('a\nb\nc');
    expect(m.edit.editing.peek()?.text).toBe('a\nb\nc');
  });
});

describe('the edit session: another cell, NULL and CRLF', () => {
  const withText = (values: Array<string | null>): SqlResult => ({
    ...RESULT,
    payload: {
      ...(RESULT.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
      rows: values.map((value, index) => [String(index + 1), value])
    }
  });

  // Every cell edit is in the layer, so opening another cell stages any open cell edit.
  it('opening another cell stages the edit open on another cell, whose row can be gone', async () => {
    const m = await setup(FACTS, undefined, withText(['a', 'b']));
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('new note');
    expect(m.edit.start(1, 'c1')).toBeNull();
    expect(m.mutation.draft.peek().updates.get('r0')?.get('c1')).toEqual({
      kind: 'value',
      text: 'new note'
    });
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1, text: 'b' });
  });

  it('on NULL, a typed text and then an empty field goes back to NULL', async () => {
    const m = await setup(FACTS, undefined, withText([null, 'b']));
    expect(m.edit.start(0, 'c1', { seed: 'a' })).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'value', text: 'a', fromKind: 'null' });
    m.edit.setText('');
    expect(m.edit.editing.peek()?.kind).toBe('null');
    m.edit.setText('x');
    expect(m.edit.editing.peek()?.kind).toBe('value');
  });

  it('a typed text over CRLF text keeps no CRLF', async () => {
    const m = await setup(FACTS, undefined, withText(['a\r\nb', 'b']));
    expect(m.edit.start(0, 'c1', { seed: 'z' })).toBeNull();
    expect(m.edit.editing.peek()?.crlf).toBeUndefined();
    m.edit.expand();
    m.edit.setText('z\ny');
    expect(m.edit.editing.peek()?.text).toBe('z\ny');
  });
});

describe('the committed draft is drawn until the read after the commit', () => {
  it('a committed value shows with no mark; a new read ends it', async () => {
    const m = await setup();
    expect(m.edit.start(1, 'c1')).toBeNull();
    m.edit.setText('new');
    expect(m.edit.save()).toBe(true);
    m.mutation.committed();
    expect(m.mutation.count.peek()).toBe(0);
    expect(m.edit.markOf(1, 'c1')).toEqual({
      deleted: false,
      held: { kind: 'value', text: 'new' }
    });
    m.result.set({ ...RESULT, operationId: 'op-2' });
    expect(m.edit.markOf(1, 'c1').held).toBeUndefined();
  });
});

describe('an open edit whose row leaves the page', () => {
  // 101 rows: the page size of the setup is 100, so page 2 holds the last row only.
  const MANY: SqlResult = {
    ...RESULT,
    payload: {
      ...(RESULT.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
      rows: Array.from({ length: 101 }, (_, index) => [String(index + 1), `n${index + 1}`])
    }
  };
  const MANY_FACTS: PgResultEdit = {
    ...FACTS,
    rowTokens: Array.from({ length: 101 }, (_, index) => `r${index}`)
  };

  it('stages as a click elsewhere does, and a toast says so', async () => {
    const m = await setup(MANY_FACTS, undefined, MANY);
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('changed');
    m.grid.setPage(2);
    expect(m.edit.editing.peek()).toBeNull();
    expect(m.mutation.draft.peek().updates.get('r0')?.get('c1')).toEqual({
      kind: 'value',
      text: 'changed'
    });
    expect(m.toast.info).toHaveBeenCalledWith('The open edit was staged', {
      detail: 'Its row is not on the page any more.'
    });
  });

  it('a refused edit closes, stages nothing, and the toast says why', async () => {
    const m = await setup(MANY_FACTS, undefined, MANY);
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('x'.repeat(1024 * 1024 + 1));
    m.grid.setPage(2);
    expect(m.edit.editing.peek()).toBeNull();
    expect(m.mutation.count.peek()).toBe(0);
    expect(m.toast.error).toHaveBeenCalledWith('The open edit was closed and not staged', {
      detail: 'A value is over 1 MiB.'
    });
  });

  it('an edit of a row on the new page stays open; a new result closes it with no toast', async () => {
    const m = await setup(MANY_FACTS, undefined, MANY);
    m.grid.setPage(2);
    expect(m.edit.start(100, 'c1')).toBeNull();
    m.grid.setPage(2);
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 100 });
    m.result.set({ ...MANY, operationId: 'op-2' });
    expect(m.edit.editing.peek()).toBeNull();
    expect(m.toast.info).not.toHaveBeenCalled();
    expect(m.toast.error).not.toHaveBeenCalled();
  });
});

describe('a SQLite BOOL column: true and false write 1 and 0, and no other value changes', () => {
  /** `flag BOOLEAN` and `done boolean`, as SQLite keeps the declared type, one row a value. */
  const values = [
    ['1', '1'],
    ['0', '0'],
    [null, null],
    ['yes', 'yes'],
    ['2', 'true']
  ];
  const sqlite = {
    ...RESULT,
    providerId: 'sqlite',
    payload: {
      ...(RESULT.payload as object),
      columns: [
        { ...col(0, 'id', 0), typeName: 'INTEGER', category: 'integer' },
        { ...col(1, 'flag', 0), typeName: 'BOOLEAN', category: 'other' },
        { ...col(2, 'done', 0), typeName: 'boolean', category: 'other' }
      ],
      rows: values.map(([flag, done], i) => [String(i + 1), flag, done])
    }
  } as SqlResult;
  const field = (fieldId: string, name: string, type: string, required: boolean) => ({
    fieldId,
    name,
    attnum: 1,
    type,
    required,
    hasDefault: false,
    columnId: null
  });
  const facts: PgResultEdit = {
    editable: true,
    snapshotId: 'q1',
    relation: { schema: 'main', name: 'flags' },
    columns: [
      { columnId: 'c0', name: 'id', attnum: 0, type: 'INTEGER', refusal: 'key' },
      { columnId: 'c1', name: 'flag', attnum: 1, type: 'BOOLEAN', refusal: null },
      { columnId: 'c2', name: 'done', attnum: 2, type: 'boolean', refusal: null }
    ],
    rowTokens: ['q0', 'q1', 'q2', 'q3', 'q4'],
    insert: {
      fields: [field('f1', 'flag', 'BOOLEAN', true), field('f2', 'done', 'boolean', false)],
      refusal: null
    },
    canDelete: true
  };
  const stagedOf = (m: Awaited<ReturnType<typeof setup>>, token: string, columnId: string) =>
    m.mutation.draft.peek().updates.get(token)?.get(columnId);

  it.each([
    ['1', 0, { isBoolean: true, bits: true, kind: 'boolean', text: 'true' }],
    ['0', 1, { isBoolean: true, bits: true, kind: 'boolean', text: 'false' }],
    ['NULL', 2, { isBoolean: true, bits: true, kind: 'null' }]
  ] as const)('a cell of %s opens true and false', async (_name, rowIndex, opened) => {
    const m = await setup(facts, undefined, sqlite);
    expect(m.edit.start(rowIndex, 'c1')).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject(opened);
    expect(editorFor(m.edit.editing.peek()!)).toBe('boolean');
  });

  it('true stages 1 and false stages 0; true on 1 is no change', async () => {
    const m = await setup(facts, undefined, sqlite);
    m.edit.start(1, 'c1');
    m.edit.setText('true');
    expect(m.edit.save()).toBe(true);
    expect(stagedOf(m, 'q1', 'c1')).toEqual({ kind: 'value', text: '1' });
    // The staged 1 opens as true again.
    m.edit.start(1, 'c1');
    expect(m.edit.editing.peek()).toMatchObject({ kind: 'boolean', text: 'true' });
    m.edit.cancel();
    m.edit.start(0, 'c1');
    m.edit.setText('true');
    m.edit.save();
    expect(stagedOf(m, 'q0', 'c1')).toBeUndefined();
    m.edit.start(2, 'c1');
    m.edit.setKind('boolean');
    m.edit.save();
    expect(stagedOf(m, 'q2', 'c1')).toEqual({ kind: 'value', text: '0' });
  });

  it("a cell that holds 'yes' or 2 edits as text and keeps its value", async () => {
    const m = await setup(facts, undefined, sqlite);
    m.edit.start(3, 'c1');
    expect(m.edit.editing.peek()).toMatchObject({ isBoolean: false, kind: 'value', text: 'yes' });
    expect(m.edit.editing.peek()).not.toHaveProperty('bits');
    expect(editorFor(m.edit.editing.peek()!)).toBe('text');
    // Opened and staged as it is: no change.
    m.edit.save();
    expect(m.mutation.count.peek()).toBe(0);
    m.edit.start(4, 'c1');
    expect(m.edit.editing.peek()).toMatchObject({ isBoolean: false, text: '2' });
    m.edit.setText('no');
    m.edit.save();
    expect(stagedOf(m, 'q4', 'c1')).toEqual({ kind: 'value', text: 'no' });
  });

  it('a lowercase boolean is a SQLite BOOL column too: true stages 1, not the word', async () => {
    const m = await setup(facts, undefined, sqlite);
    m.edit.start(1, 'c2');
    m.edit.setText('true');
    m.edit.save();
    expect(stagedOf(m, 'q1', 'c2')).toEqual({ kind: 'value', text: '1' });
    // A text 'true' in the column is no 0 or 1: it edits as text, and stays 'true'.
    m.edit.start(4, 'c2');
    expect(m.edit.editing.peek()).toMatchObject({ isBoolean: false, text: 'true' });
  });

  it('Add row starts a required BOOL field at false and stages 0; true stages 1', async () => {
    const m = await setup(facts, undefined, sqlite);
    m.edit.openAddRow();
    expect(m.edit.addRowForm.peek()?.fields).toMatchObject([
      { kind: 'value', text: 'false', isBoolean: true, bits: true },
      { kind: 'null', isBoolean: true, bits: true }
    ]);
    m.edit.setField('f2', { kind: 'value' });
    m.edit.setField('f2', { text: 'true' });
    expect(m.edit.stageRow()).toBe(true);
    const [row] = [...m.mutation.draft.peek().inserts.values()];
    expect(Object.fromEntries(row!)).toEqual({
      f1: { kind: 'value', text: '0' },
      f2: { kind: 'value', text: '1' }
    });
  });

  it("PostgreSQL's boolean still stages the words", async () => {
    const pg = {
      ...RESULT,
      payload: {
        ...(RESULT.payload as object),
        columns: [col(0, 'id', 23), { ...col(1, 'flag', 16), typeName: 'boolean' }],
        rows: [['1', 'f']]
      }
    } as SqlResult;
    const m = await setup(
      {
        ...facts,
        columns: [facts.columns[0]!, { ...facts.columns[1]!, type: 'boolean' }],
        rowTokens: ['q0'],
        insert: { fields: [field('f1', 'flag', 'boolean', true)], refusal: null }
      },
      undefined,
      pg
    );
    m.edit.start(0, 'c1');
    expect(m.edit.editing.peek()).toMatchObject({ isBoolean: true, kind: 'boolean' });
    expect(m.edit.editing.peek()).not.toHaveProperty('bits');
    m.edit.setText('true');
    m.edit.save();
    expect(stagedOf(m, 'q0', 'c1')).toEqual({ kind: 'value', text: 'true' });
    m.edit.openAddRow();
    expect(m.edit.stageRow()).toBe(true);
    const [row] = [...m.mutation.draft.peek().inserts.values()];
    expect(Object.fromEntries(row!)).toEqual({ f1: { kind: 'value', text: 'false' } });
  });
});

describe("a PostgreSQL domain's base type", () => {
  const result = {
    ...RESULT,
    payload: {
      ...(RESULT.payload as object),
      // The server sends a domain column with its base type's OID.
      columns: [col(0, 'id', 23), { ...col(1, 'shipped', 1184), typeName: 'timestamptz' }],
      rows: [['1', '2026-01-02 10:00:00+00']]
    }
  } as SqlResult;
  const domainFacts: PgResultEdit = {
    ...FACTS,
    columns: [
      FACTS.columns[0]!,
      {
        columnId: 'c1',
        name: 'shipped',
        attnum: 2,
        type: 'sales.ship_at',
        baseType: 'timestamp(3) with time zone',
        refusal: null
      }
    ],
    rowTokens: ['r0'],
    insert: {
      fields: [
        {
          fieldId: 'a3',
          name: 'paid',
          attnum: 3,
          type: 'sales.flag',
          baseType: 'boolean',
          required: true,
          hasDefault: false,
          columnId: null
        }
      ],
      refusal: null
    }
  };

  it("a domain over a timestamp opens the calendar, and the label keeps the domain's name", async () => {
    const m = await setup(domainFacts, undefined, result);
    expect(m.edit.start(0, 'c1')).toBeNull();
    expect(m.edit.editing.peek()).toMatchObject({
      label: 'shipped · sales.ship_at',
      type: 'sales.ship_at',
      baseType: 'timestamp(3) with time zone'
    });
    expect(editorFor(m.edit.editing.peek()!)).toBe('date');
  });

  it('a required field of a domain over boolean offers true and false in Add row', async () => {
    const m = await setup(domainFacts, undefined, result);
    m.edit.openAddRow();
    expect(m.edit.addRowForm.peek()?.fields[0]).toMatchObject({
      kind: 'value',
      text: 'false',
      isBoolean: true
    });
    expect(m.edit.addRowForm.peek()?.fields[0]).not.toHaveProperty('bits');
  });
});

describe('the cell editor of a stale or refused result, and the edits from the menus', () => {
  const PLAIN: SqlResult = {
    ...RESULT,
    payload: {
      ...(RESULT.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
      rows: [
        ['1', 'a'],
        ['2', 'b']
      ]
    }
  };
  const BIG = 'x'.repeat(1024 * 1024 + 1);

  it('a stale draft opens no editor, adds no row, and says to copy or discard first', async () => {
    const m = await setup(FACTS, undefined, PLAIN);
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText('z');
    expect(m.edit.save()).toBe(true);
    m.mutation.markStale();
    expect(m.edit.start(1, 'c1')).toBe(STALE_DRAFT_TEXT);
    expect(m.edit.canEdit('c1')).toBe(false);
    expect(m.edit.canAddRow()).toBe(false);
    expect(m.edit.canDelete.peek()).toBe(false);
    expect(m.edit.editing.peek()).toBeNull();
  });

  it('a result the server will not edit says why; a cell past the facts is not in the result', async () => {
    const refused = await setup(
      { editable: false, refusal: 'no-key' } as PgResultEdit,
      undefined,
      PLAIN
    );
    expect(refused.edit.start(0, 'c1')).toBe(RESULT_EDIT_REFUSAL_TEXT['no-key']);
    expect(refused.edit.canEdit('c1')).toBe(false);
    expect(refused.edit.tokensOf([0, 1])).toEqual([]);
    expect(refused.edit.markOf(0, 'c1')).toEqual({ deleted: false });
    expect(refused.edit.stagedOf(0, 'c1')).toBeUndefined();
    const m = await setup(FACTS, undefined, PLAIN);
    expect(m.edit.start(5, 'c1')).toBe('This cell is not in the result.');
    expect(m.edit.start(0, 'c9')).toBe('This cell is not in the result.');
  });

  it('a click on another cell while the open edit is refused opens nothing and keeps the edit', async () => {
    const m = await setup(FACTS, undefined, PLAIN);
    expect(m.edit.start(0, 'c1')).toBeNull();
    m.edit.setText(BIG);
    expect(m.edit.start(1, 'c1')).toBe('A value is over 1 MiB.');
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 0, error: 'A value is over 1 MiB.' });
    expect(m.mutation.count.peek()).toBe(0);
  });

  it('Revert takes a staged cell back to the read; a row with no token reverts nothing', async () => {
    const m = await setup(FACTS, undefined, PLAIN);
    m.edit.start(1, 'c1');
    m.edit.setText('changed');
    m.edit.save();
    expect(m.edit.stagedOf(1, 'c1')).toEqual({ kind: 'value', text: 'changed' });
    expect(m.edit.revertCell(1, 'c1')).toBeNull();
    expect(m.edit.stagedOf(1, 'c1')).toBeUndefined();
    expect(m.mutation.count.peek()).toBe(0);
    expect(m.edit.revertCell(7, 'c1')).toBeNull();
    expect(m.edit.undoDelete(7)).toBeNull();
  });

  it('a panel too small for the editor stages its edit and says so; a refused one says why', async () => {
    const m = await setup(FACTS, undefined, PLAIN);
    // No edit open: nothing to say.
    m.edit.stageHidden();
    expect(m.toast.info).not.toHaveBeenCalled();
    m.edit.start(0, 'c1');
    m.edit.setText('z');
    m.edit.stageHidden();
    expect(m.toast.info).toHaveBeenCalledWith('The open edit was staged', {
      detail: 'The result panel is too small to show it.'
    });
    expect(m.edit.stagedOf(0, 'c1')).toEqual({ kind: 'value', text: 'z' });
    m.edit.start(1, 'c1');
    m.edit.setText(BIG);
    m.edit.stageHidden();
    expect(m.toast.error).toHaveBeenCalledWith('The open edit was not staged', {
      detail: 'A value is over 1 MiB.'
    });
    expect(m.edit.editing.peek()).toMatchObject({ rowIndex: 1 });
  });

  it("the menu's Set NULL stages at once, and a refused one says why in a toast", async () => {
    const m = await setup(FACTS, undefined, PLAIN);
    m.edit.stageCell(0, 'c1', { kind: 'null' });
    expect(m.edit.stagedOf(0, 'c1')).toEqual({ kind: 'null' });
    m.edit.stageCell(0, 'c0', { kind: 'null' });
    expect(m.toast.error).toHaveBeenCalledWith('The change was not staged', {
      detail: expect.any(String)
    });
    expect(m.edit.stagedOf(0, 'c0')).toBeUndefined();
  });

  it('a delete of a selection that holds a row with no token marks none, and says so', async () => {
    const m = await setup(FACTS, undefined, PLAIN);
    expect(m.edit.tokensOf([0, 1, 7])).toEqual(['r0', 'r1']);
    expect(m.edit.deleteRows([0, 7])).toBe(false);
    expect(m.toast.error).toHaveBeenCalledWith('Nothing was marked for deletion', {
      detail: 'A selected row cannot be deleted here. Run the query again to edit.'
    });
    expect(m.mutation.draft.peek().deletes.size).toBe(0);
    expect(m.edit.deleteRows([1])).toBe(true);
    expect(m.edit.markOf(1, 'c1')).toMatchObject({ deleted: true });
  });
});
