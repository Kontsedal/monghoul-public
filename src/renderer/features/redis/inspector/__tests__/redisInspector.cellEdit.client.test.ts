import { defineController, type ReadSignal, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import {
  CELL_TEXT,
  createRedisCellEdit,
  DETAILS_CLOSED_TEXT,
  ENTRY_TEXT,
  FIELD_NAME_TEXT,
  KEY_LEFT_TEXT,
  MEMBER_NAME_TEXT,
  READ_AGAIN_TEXT,
  STAGED_DELETE_TEXT
} from '@renderer/features/redis/inspector/redisInspector.cellEdit';
import {
  createRedisInspectorEdit,
  type RedisStagedChange,
  STALE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.edit';
import { createRedisEditForm } from '@renderer/features/redis/inspector/redisInspector.editForm';
import {
  BINARY_EDIT_TEXT,
  base64OfText,
  CARRIAGE_RETURN_TEXT,
  editTypeOf,
  OFF_PAGE_TEXT,
  PART_EDIT_TEXT,
  READ_ONLY_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import { KEY_BUSY_TEXT } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import { createRedisTable } from '@renderer/features/redis/redisTable';
import { SCORE_TEXT } from '@shared/providers/redis/redisChangePlans';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * The value grid's cell editor (rd28): which cells open it, the text it starts from, a Stage
 * through the edit form's `make` and the draft's stage, a refusal, a locked draft, Tab, the marks,
 * and the row menu's Edit Value, which opens it on the cell.
 */

const KEY = base64OfText('k');

function payloadOf(names: string[], rows: SqlCell[][]): TabularPayload {
  return {
    kind: 'tabular',
    columns: names.map((name, ordinal) => ({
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

const stateOf = (type: string, payload: TabularPayload, count = '2') =>
  ({
    base64: KEY,
    phase: 'done',
    goTo: false,
    answer: 'ok',
    type,
    write: 'allowed',
    fact: { key: KEY, state: 'ok', type, size: { command: 'LEN', count } },
    value: { shape: 'table', table: payload }
  }) as RedisInspectorState;

const HASH = payloadOf(
  ['field', 'value'],
  [
    ['token', 'a1b2'],
    ['user', '7'],
    ['blob', { kind: 'bytes', hex: 'ff', originalBytes: 1 }]
  ]
);

function mount(
  type: string,
  payload: TabularPayload,
  options: {
    refusal?: string;
    /** Stage edits off: the word is Save, and `locked` holds while a write and its read run. */
    direct?: { saves: ReadSignal<boolean>; locked: ReadSignal<string | null> };
  } = {}
) {
  const state = signal<RedisInspectorState | null>(stateOf(type, payload));
  const table = signal<TabularPayload | null>(payload);
  const refusal = signal<string | null>(options.refusal ?? null);
  const keyBusy = signal(false);
  const host = defineController((ctx) => {
    const edit = createRedisInspectorEdit(ctx, {
      current: () => {
        const now = state.peek();
        const editType = editTypeOf(now?.type);
        return now && editType ? { key: now.base64, expect: now.type ?? '', type: editType } : null;
      },
      applyPlan: vi.fn(),
      prepareApply: vi.fn(),
      confirm: vi.fn(),
      copy: vi.fn(),
      refresh: vi.fn(),
      reads: () => 1,
      toastError: vi.fn()
    });
    const grid = createRedisTable(ctx, { tabId: 't1', payload: table, resultKey: signal('r1') });
    let cellOf: ReturnType<typeof createRedisCellEdit> | undefined;
    const form = createRedisEditForm(ctx, {
      state,
      payload: grid.payload,
      resultKey: grid.resultKey,
      selection: grid.grid.selection,
      refusal,
      draftBusy: edit.busy,
      stale: edit.stale,
      keyBusy,
      stage: (change) => edit.stage(change),
      openInCell: (row) => (cellOf ? cellOf.openRow(row) : OFF_PAGE_TEXT)
    });
    const cell = createRedisCellEdit(ctx, {
      state,
      payload: grid.payload,
      pageIndexes: grid.grid.pageIndexes,
      draft: edit.draft,
      refusal,
      form,
      unstage: (id) => edit.unstage(id),
      ...(options.direct ? { direct: options.direct } : {})
    });
    cellOf = cell;
    return { edit, form, cell, grid };
  });
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast,
      clipboard: { writeText: async () => {} },
      modals: { openRegistry: vi.fn() }
    } as never,
    props: undefined as never
  });
  const changes = () => [...(c.api.edit.draft.peek()?.changes.values() ?? [])];
  return { ...c.api, state, table, keyBusy, toast, changes, dispose: () => c.dispose() };
}

const text = (open: ReadSignal<{ text: string } | null>) => open.peek()?.text;

describe('the cell editor of a Redis value', () => {
  it('opens on a hash value with its text, and not on a field name', () => {
    const m = mount('hash', HASH);
    expect(m.cell.canEdit('c1')).toBe(true);
    expect(m.cell.canEdit('c0')).toBe(false);
    expect(m.cell.start(0, 'c0')).toBe(FIELD_NAME_TEXT);
    expect(m.cell.start(1, 'c1')).toBeNull();
    expect(m.cell.editing.peek()).toMatchObject({
      rowIndex: 1,
      columnId: 'c1',
      kind: 'value',
      text: '7',
      label: 'Value of user',
      expanded: false,
      caret: 'select'
    });
    expect(m.cell.active.peek()).toEqual({ rowIndex: 1, columnId: 'c1', target: 'cell' });
    m.dispose();
  });

  it('stages through the action and the draft; the cell shows the staged value', () => {
    const m = mount('hash', HASH);
    m.cell.start(1, 'c1');
    m.cell.setText('8');
    expect(m.cell.save()).toBe(true);
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.changes()).toEqual<RedisStagedChange[]>([
      {
        kind: 'hash-set',
        field: base64OfText('user'),
        before: base64OfText('7'),
        after: base64OfText('8')
      }
    ]);
    expect(m.edit.lines.peek().map((line) => line.text)).toEqual(['Set field "user" to "8"']);
    expect(m.cell.markOf(1, 'c1')).toEqual({
      deleted: false,
      staged: { kind: 'value', text: '8' }
    });
    expect(m.cell.markOf(1, 'c0')).toEqual({ deleted: false });
    expect(m.cell.markOf(0, 'c1')).toEqual({ deleted: false });
    // It opens again from the staged value, and the read value unstages the part.
    m.cell.start(1, 'c1');
    expect(text(m.cell.editing)).toBe('8');
    m.cell.setText('7');
    expect(m.cell.save()).toBe(true);
    expect(m.changes()).toEqual([]);
    m.dispose();
  });

  it('an unchanged text closes with nothing staged; Cancel stages nothing', () => {
    const m = mount('hash', HASH);
    m.cell.start(0, 'c1');
    expect(m.cell.save()).toBe(true);
    m.cell.start(0, 'c1');
    m.cell.setText('x');
    m.cell.cancel();
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.changes()).toEqual([]);
    m.dispose();
  });

  it('a binary value opens nothing and says why', () => {
    const m = mount('hash', HASH);
    expect(m.cell.start(2, 'c1')).toBe(BINARY_EDIT_TEXT);
    expect(m.cell.editing.peek()).toBeNull();
    m.dispose();
  });

  it('a key the tab may not write, a locked draft and a running key action open nothing', () => {
    const readOnly = mount('hash', HASH, { refusal: READ_ONLY_EDIT_TEXT });
    expect(readOnly.cell.start(0, 'c1')).toBe(READ_ONLY_EDIT_TEXT);
    expect(readOnly.cell.canEdit('c1')).toBe(false);
    readOnly.dispose();
    const m = mount('hash', HASH);
    m.keyBusy.set(true);
    expect(m.cell.start(0, 'c1')).toBe(KEY_BUSY_TEXT);
    expect(m.cell.canEdit('c1')).toBe(false);
    m.keyBusy.set(false);
    m.cell.start(0, 'c1');
    m.cell.setText('x');
    m.cell.save();
    // A stale draft: the open edit refuses with the form's words and stays open.
    m.edit.noteAnswer('changed', KEY);
    expect(m.cell.start(1, 'c1')).toBe(STALE_EDIT_TEXT);
    m.dispose();
  });

  it('a Stage the lock refuses keeps the editor open with the words', () => {
    const m = mount('hash', HASH);
    m.cell.start(0, 'c1');
    m.cell.setText('x');
    m.keyBusy.set(true);
    expect(m.cell.save()).toBe(false);
    expect(m.cell.editing.peek()).toMatchObject({ text: 'x', error: KEY_BUSY_TEXT });
    // A new text clears the words.
    m.cell.setText('xy');
    expect(m.cell.editing.peek()?.error).toBeUndefined();
    m.dispose();
  });

  it('a score takes a number and refuses text', () => {
    const zset = payloadOf(
      ['member', 'score'],
      [
        ['alice', '1'],
        ['bob', '2']
      ]
    );
    const m = mount('zset', zset);
    expect(m.cell.start(0, 'c0')).toBe(MEMBER_NAME_TEXT);
    expect(m.cell.start(0, 'c1')).toBeNull();
    expect(m.cell.editing.peek()?.label).toBe('Score of alice');
    m.cell.setText('abc');
    expect(m.cell.save()).toBe(false);
    expect(m.cell.editing.peek()?.error).toBe(SCORE_TEXT);
    m.cell.setText('5');
    expect(m.cell.save()).toBe(true);
    expect(m.changes()).toEqual([
      { kind: 'zset-set', member: base64OfText('alice'), before: '1', after: '5' }
    ]);
    expect(m.cell.markOf(0, 'c1').staged).toEqual({ kind: 'value', text: '5' });
    m.dispose();
  });

  it('a list item stages its index; Tab stages and opens the next item', () => {
    const list = payloadOf(
      ['index', 'value'],
      [
        ['0', 'a'],
        ['1', 'b']
      ]
    );
    const m = mount('list', list);
    m.cell.start(0, 'c1');
    m.cell.setText('z');
    m.cell.saveAndNext();
    expect(m.changes()).toEqual([
      {
        kind: 'list-set',
        index: '0',
        length: '2',
        before: base64OfText('a'),
        after: base64OfText('z')
      }
    ]);
    expect(m.cell.editing.peek()).toMatchObject({ rowIndex: 1, text: 'b' });
    m.cell.saveAndPrevious();
    expect(m.cell.editing.peek()).toMatchObject({ rowIndex: 0, text: 'z' });
    m.dispose();
  });

  it('a set member and a stream entry are not edited in their cells', () => {
    const set = mount('set', payloadOf(['member'], [['a']]));
    expect(set.cell.start(0, 'c0')).toBe(MEMBER_NAME_TEXT);
    set.dispose();
    const stream = mount('stream', payloadOf(['id', 'field', 'value'], [['1-0', 'f', 'v']]));
    expect(stream.cell.start(0, 'c2')).toBe(ENTRY_TEXT);
    stream.dispose();
  });

  it('a staged delete marks the row and opens nothing', () => {
    const m = mount('hash', HASH);
    m.form.open('delete', 0);
    expect(m.cell.markOf(0, 'c0')).toEqual({ deleted: true });
    expect(m.cell.start(0, 'c1')).toBe(STAGED_DELETE_TEXT);
    m.dispose();
  });

  it("the row menu's Edit Value opens the cell editor, not the form", () => {
    const m = mount('hash', HASH);
    m.form.open('edit', 1);
    expect(m.form.opened.peek()).toBeNull();
    expect(m.cell.editing.peek()).toMatchObject({ rowIndex: 1, columnId: 'c1' });
    // A value action still opens the form.
    m.form.open('add', null);
    expect(m.form.opened.peek()?.action.id).toBe('add');
    m.dispose();
  });

  it('a long or multi-line value opens in the text box; a carriage return refuses', () => {
    const long = 'x'.repeat(300);
    const m = mount(
      'hash',
      payloadOf(
        ['field', 'value'],
        [
          ['a', long],
          ['b', 'one\rtwo'],
          ['c', 'one\r\ntwo']
        ]
      )
    );
    m.cell.start(0, 'c1');
    expect(m.cell.editing.peek()?.expanded).toBe(true);
    expect(m.cell.start(1, 'c1')).toBe(CARRIAGE_RETURN_TEXT);
    // CRLF line breaks stay CRLF.
    m.cell.cancel();
    m.cell.start(2, 'c1');
    m.cell.setText('one\nthree');
    expect(text(m.cell.editing)).toBe('one\r\nthree');
    m.dispose();
  });

  it("the menu's Edit Value shows the cell editor's refusal and opens no form", () => {
    const m = mount(
      'hash',
      payloadOf(
        ['field', 'value'],
        [
          ['a', 'one\rtwo'],
          ['b', '7']
        ]
      )
    );
    // A lone carriage return: the form's text box would make it a line break.
    m.form.open('edit', 0);
    expect(m.form.opened.peek()).toBeNull();
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.form.refused.peek()).toBe(CARRIAGE_RETURN_TEXT);
    // A staged delete: a set through the form would replace it.
    m.form.open('delete', 1);
    m.form.open('edit', 1);
    expect(m.form.opened.peek()).toBeNull();
    expect(m.form.refused.peek()).toBe(STAGED_DELETE_TEXT);
    expect(m.changes()).toEqual([
      { kind: 'hash-delete', field: base64OfText('b'), before: base64OfText('7') }
    ]);
    m.dispose();
  });

  it('only a row off the page opens the form, and a staged delete still refuses', () => {
    const m = mount(
      'hash',
      payloadOf(
        ['field', 'value'],
        [
          ['a', '1'],
          ['b', '2'],
          ['c', 'x\ry']
        ]
      )
    );
    m.grid.grid.setPageSize(1);
    expect(m.cell.start(1, 'c1')).toBe(OFF_PAGE_TEXT);
    m.form.open('edit', 1);
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.form.opened.peek()).toMatchObject({ row: 1, values: { value: '2' } });
    m.form.cancel();
    // Off the page, the form refuses a lone carriage return too.
    m.form.open('edit', 2);
    expect(m.form.opened.peek()).toBeNull();
    expect(m.form.refused.peek()).toBe(CARRIAGE_RETURN_TEXT);
    // A staged delete refuses before the page does.
    m.form.open('delete', 1);
    m.form.open('edit', 1);
    expect(m.form.opened.peek()).toBeNull();
    expect(m.form.refused.peek()).toBe(STAGED_DELETE_TEXT);
    m.dispose();
  });

  it('a new table or another key closes the open edit', () => {
    const m = mount('hash', HASH);
    m.cell.start(0, 'c1');
    m.table.set(payloadOf(['field', 'value'], [['token', 'new']]));
    expect(m.cell.editing.peek()).toBeNull();
    // An edit with no typed text loses nothing, so no toast says so.
    expect(m.toast.error).not.toHaveBeenCalled();
    m.dispose();
  });

  it('a new read or another key that drops typed text says so in a toast', () => {
    const m = mount('hash', HASH);
    m.cell.start(0, 'c1');
    m.cell.setText('typed');
    m.table.set(payloadOf(['field', 'value'], [['token', 'new']]));
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.toast.error).toHaveBeenLastCalledWith('The open edit was closed and not staged', {
      detail: READ_AGAIN_TEXT
    });
    expect(m.changes()).toEqual([]);
    m.cell.start(0, 'c1');
    m.cell.setText('typed');
    m.state.set({ ...stateOf('hash', HASH), base64: base64OfText('other') });
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.toast.error).toHaveBeenLastCalledWith('The open edit was closed and not staged', {
      detail: KEY_LEFT_TEXT
    });
    expect(m.toast.error).toHaveBeenCalledTimes(2);
    // The details close: no key comes into view, so the words say the details closed.
    m.cell.start(0, 'c1');
    m.cell.setText('typed');
    m.state.set(null);
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.toast.error).toHaveBeenLastCalledWith('The open edit was closed and not staged', {
      detail: DETAILS_CLOSED_TEXT
    });
    expect([READ_AGAIN_TEXT, KEY_LEFT_TEXT]).toEqual([
      'The key was read again.',
      'Another key was opened.'
    ]);
    m.dispose();
  });
});

describe('the cell editor: the cells and states it refuses, and the moves it makes', () => {
  const ZSET = payloadOf(
    ['member', 'score'],
    [
      ['alice', '1'],
      ['bob', '2']
    ]
  );

  it('a JSON key edits its part elsewhere; a list index and a string open nothing', () => {
    const json = mount('ReJSON-RL', payloadOf(['path', 'value'], [['$.a', '1']]));
    expect(json.cell.start(0, 'c1')).toBe(PART_EDIT_TEXT);
    expect(json.cell.canEdit('c1')).toBe(false);
    json.dispose();
    const list = mount('list', payloadOf(['index', 'value'], [['0', 'a']]));
    expect(list.cell.start(0, 'c0')).toBe(CELL_TEXT);
    list.dispose();
    const text = mount('string', payloadOf(['value'], [['a']]));
    expect(text.cell.start(0, 'c0')).toBe(CELL_TEXT);
    // The menu's Edit Value finds no edited column in a string's table.
    expect(text.cell.openRow(0)).toBe(CELL_TEXT);
    text.dispose();
  });

  it('a type with no edits says so, and no column can edit', () => {
    const m = mount('vectorset', payloadOf(['element'], [['v1']]));
    expect(m.cell.start(0, 'c0')).toBe('This type has no edits.');
    expect(m.cell.canEdit('c0')).toBe(false);
    m.dispose();
  });

  it('a click on another cell stages the open edit first, and a refused stage keeps it open', () => {
    const m = mount('zset', ZSET);
    m.cell.start(0, 'c1');
    m.cell.setText('abc');
    expect(m.cell.start(1, 'c1')).toBe(SCORE_TEXT);
    expect(m.cell.editing.peek()).toMatchObject({ rowIndex: 0, text: 'abc', error: SCORE_TEXT });
    m.cell.setText('3');
    expect(m.cell.start(1, 'c1')).toBeNull();
    expect(m.cell.editing.peek()).toMatchObject({ rowIndex: 1, text: '2' });
    expect(m.changes()).toEqual([
      { kind: 'zset-set', member: base64OfText('alice'), before: '1', after: '3' }
    ]);
    m.dispose();
  });

  it('a typed character opens the editor with that character, and the old line breaks go', () => {
    const m = mount('hash', payloadOf(['field', 'value'], [['a', 'one\r\ntwo']]));
    expect(m.cell.start(0, 'c1', { seed: 'x' })).toBeNull();
    expect(m.cell.editing.peek()).toMatchObject({ text: 'x', caret: 'end', expanded: false });
    expect(m.cell.editing.peek()).not.toHaveProperty('crlf');
    // A line break typed now stays a line feed.
    m.cell.setText('x\ny');
    expect(text(m.cell.editing)).toBe('x\ny');
    m.dispose();
  });

  it('a text that grows past one line opens the text box; Expand opens it at once', () => {
    const m = mount('hash', HASH);
    m.cell.start(1, 'c1');
    m.cell.setText('one\ntwo', 3);
    expect(m.cell.editing.peek()).toMatchObject({ expanded: true, caret: 3 });
    m.cell.cancel();
    m.cell.start(1, 'c1');
    m.cell.expand(2);
    expect(m.cell.editing.peek()).toMatchObject({ expanded: true, caret: 2 });
    // Expand on an open text box keeps its caret.
    m.cell.expand(5);
    expect(m.cell.editing.peek()?.caret).toBe(2);
    m.dispose();
  });

  it('Tab with no open edit does nothing, and Tab on the last row closes the edit', () => {
    const m = mount('hash', HASH);
    m.cell.saveAndNext();
    expect(m.cell.editing.peek()).toBeNull();
    m.cell.start(1, 'c1');
    m.cell.setText('8');
    // Row 2 is a binary value: Tab stages and finds no next cell that opens.
    m.cell.saveAndNext();
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.changes()).toHaveLength(1);
    m.dispose();
  });

  it('a page that no longer shows the row stages the open edit', () => {
    const m = mount('hash', HASH);
    m.cell.start(1, 'c1');
    m.cell.setText('8');
    m.grid.grid.setPageSize(1);
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.changes()).toEqual([
      {
        kind: 'hash-set',
        field: base64OfText('user'),
        before: base64OfText('7'),
        after: base64OfText('8')
      }
    ]);
    expect(m.toast.error).not.toHaveBeenCalled();
    m.dispose();
  });

  it('a page that no longer shows a row whose stage is refused closes it and says why', () => {
    const m = mount('zset', ZSET);
    m.cell.start(1, 'c1');
    m.cell.setText('abc');
    m.grid.grid.setPageSize(1);
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.toast.error).toHaveBeenCalledWith('The open edit was closed and not staged', {
      detail: SCORE_TEXT
    });
    expect(m.changes()).toEqual([]);
    m.dispose();
  });

  it('with Stage edits off, the word is Save, and a dropped edit says it was not saved', () => {
    const direct = { saves: signal(true), locked: signal<string | null>(null) };
    const m = mount('hash', HASH, { direct });
    expect(m.cell.commit?.peek()).toBe('Save');
    m.cell.start(0, 'c1');
    m.cell.setText('typed');
    m.table.set(payloadOf(['field', 'value'], [['token', 'new']]));
    expect(m.toast.error).toHaveBeenCalledWith('The open edit was closed and not saved', {
      detail: READ_AGAIN_TEXT
    });
    direct.saves.set(false);
    expect(m.cell.commit?.peek()).toBe('Stage');
    m.dispose();
  });

  it("with Stage edits off, Tab opens the next row's cell when the write's read lands", () => {
    const list = payloadOf(
      ['index', 'value'],
      [
        ['0', 'a'],
        ['1', 'b']
      ]
    );
    const direct = { saves: signal(true), locked: signal<string | null>(null) };
    const m = mount('list', list, { direct });
    m.cell.start(0, 'c1');
    m.cell.setText('z');
    // The save starts a write: the next cell waits for the read after it.
    direct.locked.set('Saving…');
    m.cell.saveAndNext();
    expect(m.cell.editing.peek()).toBeNull();
    // The read lands with the rows in a new order: the cell opens on the same part.
    m.table.set(
      payloadOf(
        ['index', 'value'],
        [
          ['1', 'b2'],
          ['0', 'z']
        ]
      )
    );
    expect(m.cell.editing.peek()).toBeNull();
    direct.locked.set(null);
    expect(m.cell.editing.peek()).toMatchObject({ rowIndex: 0, text: 'b2' });
    m.dispose();
  });

  it('with Stage edits off, Tab on the last row opens nothing after the read', () => {
    const direct = { saves: signal(true), locked: signal<string | null>(null) };
    const m = mount('list', payloadOf(['index', 'value'], [['0', 'a']]), { direct });
    m.cell.start(0, 'c1');
    m.cell.setText('z');
    direct.locked.set('Saving…');
    m.cell.saveAndNext();
    direct.locked.set(null);
    expect(m.cell.editing.peek()).toBeNull();
    expect(m.changes()).toHaveLength(1);
    m.dispose();
  });
});
