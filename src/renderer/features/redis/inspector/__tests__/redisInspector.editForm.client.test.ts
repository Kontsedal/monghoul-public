import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import type { RedisStagedChange } from '@renderer/features/redis/inspector/redisInspector.edit';
import {
  type RedisDraftStale,
  STALE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.edit';
import {
  NO_LENGTH_TEXT,
  SAME_TEXT,
  SCORED_EXISTS_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editActions';
import {
  AREA_FORM_CHARS,
  createRedisEditForm,
  DRAFT_BUSY_TEXT,
  isLongText
} from '@renderer/features/redis/inspector/redisInspector.editForm';
import {
  BINARY_EDIT_TEXT,
  base64OfText,
  CARRIAGE_RETURN_TEXT,
  READ_ONLY_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import { KEY_BUSY_TEXT } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import type { GridSelection } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { ResultTarget } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * The open edit form of the key inspector: it opens by an action's ID and a row, a delete stages
 * at once, a refused value shows its words, a row's form closes on another row while an add form
 * stays, and the row menu's edits are off with the words of why.
 */

const b = base64OfText;
const stateOf = (type: string, key = 'k'): RedisInspectorState =>
  ({ base64: b(key), phase: 'done', goTo: false, answer: 'ok', type }) as RedisInspectorState;
const tableOf = (names: string[], rows: SqlCell[][]): TabularPayload =>
  ({
    columns: names.map((name, ordinal) => ({ id: `c${ordinal}`, ordinal, name })),
    rows
  }) as never;
const rows = (...picked: number[]): GridSelection => ({ kind: 'rows', rows: new Set(picked) });

function setup(
  type = 'hash',
  payload = tableOf(
    ['field', 'value'],
    [
      ['a', '1'],
      ['b', '2']
    ]
  )
) {
  const state = signal<RedisInspectorState | null>(stateOf(type));
  const table = signal<TabularPayload | null>(payload);
  const resultKey = signal<string | null>(`${b('k')}:${type}`);
  const selection = signal<GridSelection | null>(null);
  const refusal = signal<string | null>(null);
  const draftBusy = signal(false);
  const stale = signal<RedisDraftStale | null>(null);
  const keyBusy = signal(false);
  const stage = vi.fn((_change: RedisStagedChange): string | null => null);
  const def = defineController((ctx) =>
    createRedisEditForm(ctx, {
      state,
      payload: table,
      resultKey,
      selection,
      refusal,
      draftBusy,
      stale,
      keyBusy,
      stage
    })
  );
  const toast = { error: vi.fn() };
  const c = createTestController(def, { deps: { toast } as never, props: undefined as never });
  return {
    form: c.api,
    toast,
    state,
    table,
    resultKey,
    selection,
    refusal,
    draftBusy,
    stale,
    keyBusy,
    stage,
    dispose: () => c.dispose()
  };
}

const cell = (operationId: string, rowIndex: number): ResultTarget => ({
  kind: 'cell',
  operationId,
  rowIndex,
  columnId: 'c1'
});
const items = (t: ReturnType<typeof setup>, target: ResultTarget) =>
  t.form.sectionsFor(target).flatMap((section) => section.items);

describe('createRedisEditForm', () => {
  it('opens by ID and row with the initial values; a short value edits in a row', () => {
    const t = setup();
    t.form.open('edit', 1);
    const open = t.form.opened.peek();
    expect(open?.action.label).toBe('Edit Value');
    expect(open).toMatchObject({ row: 1, values: { value: '2' }, error: null, layout: 'row' });
    t.form.setValue('value', '3');
    t.form.submit();
    expect(t.stage).toHaveBeenCalledWith({
      kind: 'hash-set',
      field: b('b'),
      before: b('2'),
      after: b('3')
    });
    expect(t.form.opened.peek()).toBeNull();
    t.dispose();
  });

  it('a one-line form is a row under the toolbar: a score', () => {
    const t = setup('zset', tableOf(['member', 'score'], [['a', '1.5']]));
    t.form.open('edit', 0);
    expect(t.form.opened.peek()).toMatchObject({ layout: 'row', values: { score: '1.5' } });
    t.form.open('add', null);
    expect(t.form.opened.peek()).toMatchObject({ layout: 'row', row: null });
    t.dispose();
  });

  it('a delete stages at once and opens no form', () => {
    const t = setup();
    t.form.open('delete', 0);
    expect(t.stage).toHaveBeenCalledWith({ kind: 'hash-delete', field: b('a'), before: b('1') });
    expect(t.form.opened.peek()).toBeNull();
    expect(t.form.refused.peek()).toBeNull();
    t.dispose();
  });

  it('a delete the draft refuses says why until the next act', () => {
    const t = setup();
    t.stage.mockReturnValueOnce('Apply or discard the changes of the other key first.');
    t.form.open('delete', 0);
    expect(t.form.refused.peek()).toBe('Apply or discard the changes of the other key first.');
    t.form.open('add', null);
    expect(t.form.refused.peek()).toBeNull();
    t.dispose();
  });

  it('a refused value shows its words and stages nothing; a new value clears them', () => {
    const t = setup();
    t.form.open('edit', 0);
    t.form.submit();
    expect(t.form.opened.peek()?.error).toBe(SAME_TEXT);
    expect(t.stage).not.toHaveBeenCalled();
    t.form.setValue('value', '9');
    expect(t.form.opened.peek()?.error).toBeNull();
    // The draft's own refusal stays in the form too.
    t.stage.mockReturnValueOnce(STALE_EDIT_TEXT);
    t.form.submit();
    expect(t.form.opened.peek()?.error).toBe(STALE_EDIT_TEXT);
    t.form.cancel();
    expect(t.form.opened.peek()).toBeNull();
    t.dispose();
  });

  it("a row's form closes when another row is selected; an add form stays", () => {
    const t = setup();
    // With no row selected the menu's row is the one.
    t.form.open('edit', 0);
    expect(t.form.opened.peek()?.row).toBe(0);
    t.selection.set(rows(0));
    expect(t.form.opened.peek()?.row).toBe(0);
    t.selection.set(rows(0, 1));
    expect(t.form.opened.peek()).toBeNull();
    t.selection.set(rows(1));
    expect(t.form.opened.peek()).toBeNull();
    t.form.open('add', null);
    t.selection.set(rows(0));
    expect(t.form.opened.peek()?.action.id).toBe('add');
    t.dispose();
  });

  it('a form whose action turned off does not show; another key closes it for good', () => {
    const t = setup();
    t.form.open('add', null);
    t.refusal.set(READ_ONLY_EDIT_TEXT);
    expect(t.form.opened.peek()).toBeNull();
    t.refusal.set(null);
    expect(t.form.opened.peek()?.action.id).toBe('add');
    t.state.set(stateOf('hash', 'other'));
    expect(t.form.opened.peek()).toBeNull();
    t.state.set(stateOf('hash'));
    expect(t.form.opened.peek()).toBeNull();
    t.dispose();
  });

  it('opens nothing while locked: the draft applies, is stale, or a key action runs', () => {
    const t = setup();
    for (const [lock, words] of [
      [t.draftBusy, DRAFT_BUSY_TEXT],
      [t.stale, STALE_EDIT_TEXT],
      [t.keyBusy, KEY_BUSY_TEXT]
    ] as const) {
      (lock as { set(value: unknown): void }).set(lock === t.stale ? 'refreshed' : true);
      expect(t.form.locked.peek()).toBe(words);
      t.form.open('add', null);
      expect(t.form.opened.peek()).toBeNull();
      expect(items(t, cell(`${b('k')}:hash`, 0)).map((row) => row.disabledReason)).toEqual([
        words,
        words
      ]);
      (lock as { set(value: unknown): void }).set(lock === t.stale ? null : false);
    }
    expect(t.form.locked.peek()).toBeNull();
    t.dispose();
  });
});

describe('the row menu', () => {
  it("a hash row's menu: Edit Value, then Delete Field in red; a click opens that row", () => {
    const t = setup();
    const [edit, remove] = items(t, { kind: 'row', operationId: `${b('k')}:hash`, rowIndex: 1 });
    expect(edit).toMatchObject({ id: 'redis.edit.edit', label: 'Edit Value', icon: 'edit' });
    expect(edit?.danger).toBeUndefined();
    expect(edit?.disabled).toBeUndefined();
    expect(remove).toMatchObject({ label: 'Delete Field', danger: true, icon: 'delete' });
    edit?.onClick?.();
    expect(t.form.opened.peek()).toMatchObject({ row: 1, values: { value: '2' } });
    t.dispose();
  });

  it("a binary cell's row edits are off with its words", () => {
    const t = setup(
      'hash',
      tableOf(['field', 'value'], [['a', { kind: 'bytes', hex: 'ff', originalBytes: 1 }]])
    );
    const rowsOf = items(t, cell(`${b('k')}:hash`, 0));
    expect(rowsOf.map((row) => [row.label, row.disabled, row.disabledReason])).toEqual([
      ['Edit Value', true, BINARY_EDIT_TEXT],
      ['Delete Field', true, BINARY_EDIT_TEXT]
    ]);
    t.dispose();
  });

  it("a key the tab may not write: the row edits are off with the key's refusal first", () => {
    const t = setup(
      'hash',
      tableOf(['field', 'value'], [['a', { kind: 'bytes', hex: 'ff', originalBytes: 1 }]])
    );
    t.refusal.set(READ_ONLY_EDIT_TEXT);
    const rowsOf = items(t, cell(`${b('k')}:hash`, 0));
    // The key's refusal wins over the cell's: a binary cell of a read-only key says read-only.
    expect(rowsOf.map((row) => [row.label, row.disabled, row.disabledReason])).toEqual([
      ['Edit Value', true, READ_ONLY_EDIT_TEXT],
      ['Delete Field', true, READ_ONLY_EDIT_TEXT]
    ]);
    rowsOf[0]?.onClick?.();
    expect(t.form.opened.peek()).toBeNull();
    t.dispose();
  });

  it('a row built before the key turned read-only says why on a click', () => {
    const t = setup();
    const rowsOf = items(t, cell(`${b('k')}:hash`, 0));
    expect(rowsOf[0]?.disabled).toBeUndefined();
    t.refusal.set(READ_ONLY_EDIT_TEXT);
    rowsOf[0]?.onClick?.();
    expect(t.form.opened.peek()).toBeNull();
    expect(t.toast.error).toHaveBeenCalledWith(`Edit Value is off. ${READ_ONLY_EDIT_TEXT}`);
    t.dispose();
  });

  it('a selection, a header, the background, another table and a value-only key have no section', () => {
    const t = setup();
    const op = `${b('k')}:hash`;
    expect(t.form.sectionsFor({ kind: 'selection', operationId: op })).toEqual([]);
    expect(t.form.sectionsFor({ kind: 'header', operationId: op, columnId: 'c0' })).toEqual([]);
    expect(t.form.sectionsFor({ kind: 'background', operationId: op })).toEqual([]);
    expect(t.form.sectionsFor(cell('old:hash', 0))).toEqual([]);
    expect(t.form.sectionsFor(cell(op, 0)).map((section) => section.id)).toEqual(['redis-edit']);
    t.dispose();
    // A string has one edit, of the whole value, in the toolbar.
    const s = setup('string', tableOf(['value'], [['x']]));
    s.resultKey.set(`${b('k')}:string`);
    expect(s.form.sectionsFor(cell(`${b('k')}:string`, 0))).toEqual([]);
    s.dispose();
  });

  it('set, zset, list and stream rows: the row actions only, the removes in red', () => {
    const labels = (type: string, payload: TabularPayload) => {
      const t = setup(type, payload);
      const out = items(t, cell(`${b('k')}:${type}`, 0)).map((row) => [
        row.label,
        !!row.danger,
        row.disabledReason ?? null
      ]);
      t.dispose();
      return out;
    };
    expect(labels('set', tableOf(['member'], [['m']]))).toEqual([['Remove Member', true, null]]);
    expect(labels('zset', tableOf(['member', 'score'], [['m', '1']]))).toEqual([
      ['Edit Score', false, null],
      ['Remove Member', true, null]
    ]);
    expect(labels('stream', tableOf(['id', 'f'], [['1-0', 'v']]))).toEqual([
      ['Delete Entry', true, null]
    ]);
    // A list with no length read has Edit Item off with its words.
    expect(labels('list', tableOf(['index', 'value'], [['0', 'a']]))).toEqual([
      ['Edit Item', false, NO_LENGTH_TEXT]
    ]);
  });

  it("a row's click after the table changed opens nothing", () => {
    const t = setup();
    const [edit] = items(t, cell(`${b('k')}:hash`, 0));
    t.resultKey.set('other:hash');
    edit?.onClick?.();
    expect(t.form.opened.peek()).toBeNull();
    t.dispose();
  });

  it('an add of a part on view keeps its words in the form', () => {
    const t = setup('zset', tableOf(['member', 'score'], [['a', '1']]));
    t.form.open('add', null);
    t.form.setValue('member', 'a');
    t.form.submit();
    expect(t.form.opened.peek()?.error).toBe(SCORED_EXISTS_TEXT);
    t.dispose();
  });
});

describe('carriage returns in the form', () => {
  const stringOf = (text: string): RedisInspectorState =>
    ({
      ...stateOf('string'),
      value: { shape: 'string', chunks: [new TextEncoder().encode(text)], length: text.length },
      page: { cursor: '0', next: null, unit: 'bytes', kept: text.length, cut: null }
    }) as RedisInspectorState;

  it("a string's Edit Value with a lone CR opens no form; an all-CRLF value keeps its CRLF", () => {
    const t = setup('string', tableOf([], []));
    t.state.set(stringOf('a\rb'));
    t.form.open('edit', null);
    expect(t.form.opened.peek()).toBeNull();
    t.state.set(stringOf('one\r\ntwo'));
    t.form.open('edit', null);
    // A text box gives the text back with LF: the form writes CRLF again.
    t.form.setValue('value', 'one\ntwo\nthree');
    expect(t.form.opened.peek()?.values.value).toBe('one\r\ntwo\r\nthree');
    t.form.submit();
    expect(t.stage).toHaveBeenCalledWith({
      kind: 'value-set',
      before: b('one\r\ntwo'),
      after: b('one\r\ntwo\r\nthree')
    });
    t.dispose();
  });

  it("a row's form refuses a lone CR with the cell editor's words", () => {
    const t = setup('hash', tableOf(['field', 'value'], [['a', 'x\ry']]));
    t.form.open('edit', 0);
    expect(t.form.opened.peek()).toBeNull();
    expect(t.form.refused.peek()).toBe(CARRIAGE_RETURN_TEXT);
    t.dispose();
  });
});

describe("the form's size (the user's report: a short value took the whole area)", () => {
  it('a value with a line break or over the bound takes the value area; a short one does not', () => {
    expect(isLongText('9007199254740993')).toBe(false);
    expect(isLongText('a\nb')).toBe(true);
    expect(isLongText('x'.repeat(AREA_FORM_CHARS))).toBe(false);
    expect(isLongText('x'.repeat(AREA_FORM_CHARS + 1))).toBe(true);
  });
});

describe('Add Entry takes several fields', () => {
  it('Add Field adds a pair; Stage sends every pair in order and leaves an empty one out', () => {
    const t = setup('stream', tableOf(['id', 'f'], [['1-0', 'v']]));
    t.form.open('add', null);
    expect(t.form.opened.peek()?.action.fields.map((one) => one.name)).toEqual([
      'id',
      'field',
      'value'
    ]);
    t.form.setValue('field', 'temp');
    t.form.setValue('value', '21');
    t.form.addPair();
    t.form.addPair();
    expect(t.form.opened.peek()?.action.fields.map((one) => one.label)).toEqual([
      'Entry ID',
      'Field',
      'Value',
      'Field 2',
      'Value 2',
      'Field 3',
      'Value 3'
    ]);
    t.form.setValue('field.2', 'unit');
    t.form.setValue('value.2', 'C');
    t.form.submit();
    expect(t.stage).toHaveBeenCalledWith({
      kind: 'stream-add',
      id: '*',
      fields: [
        [b('temp'), b('21')],
        [b('unit'), b('C')]
      ]
    });
    expect(t.form.opened.peek()).toBeNull();
    t.dispose();
  });

  it('a value with no field is refused, and a form of another action adds no pair', () => {
    const t = setup('stream', tableOf(['id', 'f'], [['1-0', 'v']]));
    t.form.open('add', null);
    t.form.setValue('field', 'a');
    t.form.addPair();
    t.form.setValue('value.2', 'orphan');
    t.form.submit();
    expect(t.form.opened.peek()?.error).toBe('A field needs a name.');
    expect(t.stage).not.toHaveBeenCalled();
    const hash = setup();
    hash.form.open('add', null);
    hash.form.addPair();
    expect(hash.form.opened.peek()?.action.fields).toHaveLength(2);
    t.dispose();
    hash.dispose();
  });
});
