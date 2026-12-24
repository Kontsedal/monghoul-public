import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import {
  EMPTY_MEMBER_TEXT,
  editActionsOf,
  FIELD_EXISTS_TEXT,
  FIELD_NAME_TEXT,
  JSON_TEXT,
  MEMBER_EXISTS_TEXT,
  NO_LENGTH_TEXT,
  NO_ROW_TEXT,
  SAME_TEXT,
  SCORED_EXISTS_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editActions';
import {
  BINARY_EDIT_TEXT,
  base64OfText,
  CARRIAGE_RETURN_TEXT,
  CUT_EDIT_TEXT,
  EDIT_VALUE_BYTES,
  LARGE_EDIT_TEXT,
  PART_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it } from 'vitest';

/**
 * The inspector's edit actions: each type's actions, the selected row they act on, why one is off,
 * and the change each form stages.
 */

const b = base64OfText;
const state = (type: string, more: Partial<RedisInspectorState> = {}): RedisInspectorState =>
  ({
    base64: b('k'),
    phase: 'done',
    goTo: false,
    answer: 'ok',
    type,
    ...more
  }) as RedisInspectorState;
const table = (names: string[], rows: SqlCell[][]): TabularPayload =>
  ({
    columns: names.map((name, ordinal) => ({ id: `c${ordinal}`, ordinal, name })),
    rows
  }) as never;
const ids = (actions: { id: string; disabled: string | null }[]) =>
  actions.map((one) => [one.id, one.disabled]);

describe('the actions of each type', () => {
  it('hash: Edit Value and Delete Field of the selected field, Add Field', () => {
    const payload = table(['field', 'value', 'ttl'], [['name', 'Ada', null]]);
    const actions = editActionsOf(state('hash'), payload, 0, null);
    expect(ids(actions)).toEqual([
      ['edit', null],
      ['delete', null],
      ['add', null]
    ]);
    const [edit, del, add] = actions;
    expect(edit?.fields[0]).toMatchObject({
      name: 'value',
      label: 'Value of name',
      initial: 'Ada'
    });
    expect(edit?.make({ value: 'Bob' })).toEqual({
      kind: 'hash-set',
      field: b('name'),
      before: b('Ada'),
      after: b('Bob')
    });
    expect(edit?.make({ value: 'Ada' })).toEqual({ refusal: SAME_TEXT });
    expect(del?.make({})).toEqual({ kind: 'hash-delete', field: b('name'), before: b('Ada') });
    expect(add?.make({ field: '', value: 'x' })).toEqual({ refusal: FIELD_NAME_TEXT });
    expect(add?.make({ field: 'age', value: '3' })).toEqual({
      kind: 'hash-set',
      field: b('age'),
      before: null,
      after: b('3')
    });
  });

  it('a row is needed, and a binary or cut cell is read only, with its words', () => {
    expect(
      ids(editActionsOf(state('hash'), table(['field', 'value'], [['a', '1']]), null, null))
    ).toEqual([
      ['edit', NO_ROW_TEXT],
      ['delete', NO_ROW_TEXT],
      ['add', null]
    ]);
    const binary = table(
      ['field', 'value'],
      [['a', { kind: 'bytes', hex: 'ff', originalBytes: 1 }]]
    );
    expect(editActionsOf(state('hash'), binary, 0, null)[0]?.disabled).toBe(BINARY_EDIT_TEXT);
    const cut = table(
      ['field', 'value'],
      [['a', { kind: 'truncated', prefix: 'x', originalBytes: 9 }]]
    );
    expect(editActionsOf(state('hash'), cut, 0, null)[0]?.disabled).toBe(CUT_EDIT_TEXT);
  });

  it('list: Edit Item with the key length; set: Add and Remove Member', () => {
    const list = editActionsOf(
      state('list', {
        fact: {
          key: b('k'),
          state: 'ok',
          type: 'list',
          size: { command: 'LLEN', count: '9' }
        } as never
      }),
      table(['index', 'value'], [['4', 'a']]),
      0,
      null
    );
    expect(list.map((one) => one.label)).toEqual(['Edit Item']);
    expect(list[0]?.make({ value: 'b' })).toEqual({
      kind: 'list-set',
      index: '4',
      length: '9',
      before: b('a'),
      after: b('b')
    });
    const set = editActionsOf(state('set'), table(['member'], [['m']]), 0, null);
    expect(set.map((one) => one.label)).toEqual(['Add Member', 'Remove Member']);
    expect(set[0]?.make({ member: 'n' })).toEqual({ kind: 'set-add', member: b('n') });
    expect(set[1]?.make({})).toEqual({ kind: 'set-remove', member: b('m') });
  });

  it('zset: a score is checked as typed; Add Member and Remove Member', () => {
    const zset = editActionsOf(
      state('zset'),
      table(['rank', 'member', 'score'], [['0', 'a', '1.5']]),
      0,
      null
    );
    expect(zset.map((one) => one.label)).toEqual(['Edit Score', 'Add Member', 'Remove Member']);
    expect(zset[0]?.make({ score: 'nan' })).toEqual({
      refusal: 'A score is a number, such as 3.5 or -inf.'
    });
    expect(zset[0]?.make({ score: '0.10' })).toEqual({
      kind: 'zset-set',
      member: b('a'),
      before: '1.5',
      after: '0.10'
    });
    expect(zset[1]?.make({ member: 'b', score: '-inf' })).toEqual({
      kind: 'zset-set',
      member: b('b'),
      before: null,
      after: '-inf'
    });
    expect(zset[2]?.make({})).toEqual({ kind: 'zset-remove', member: b('a'), before: '1.5' });
  });

  it('every add refuses an empty name or member, as Add Field does', () => {
    const set = editActionsOf(state('set'), table(['member'], [['m']]), null, null);
    expect(set[0]?.make({ member: '' })).toEqual({ refusal: EMPTY_MEMBER_TEXT });
    const zset = editActionsOf(state('zset'), table(['member', 'score'], [['a', '1']]), null, null);
    expect(zset[1]?.make({ member: '', score: '1' })).toEqual({ refusal: EMPTY_MEMBER_TEXT });
    const hash = editActionsOf(state('hash'), table(['field', 'value'], [['a', '1']]), null, null);
    expect(hash[2]?.make({ field: '', value: '1' })).toEqual({ refusal: FIELD_NAME_TEXT });
    // An empty member already in the set is still removed from its row.
    const empty = editActionsOf(state('set'), table(['member'], [['']]), 0, null);
    expect(empty[1]?.make({})).toEqual({ kind: 'set-remove', member: b('') });
  });

  it('stream: Add Entry with its ID rule, Delete Entry of the selected entry', () => {
    const stream = editActionsOf(state('stream'), table(['id', 'f'], [['1-0', 'v']]), 0, null);
    expect(stream.map((one) => one.label)).toEqual(['Add Entry', 'Delete Entry']);
    expect(stream[0]?.make({ id: 'x', field: 'f', value: 'v' })).toMatchObject({
      refusal: expect.any(String)
    });
    expect(stream[0]?.make({ id: '*', field: '', value: 'v' })).toEqual({
      refusal: 'An entry needs a field.'
    });
    expect(stream[0]?.make({ id: '*', field: 'f', value: 'v' })).toEqual({
      kind: 'stream-add',
      id: '*',
      fields: [[b('f'), b('v')]]
    });
    expect(stream[1]?.make({})).toEqual({ kind: 'stream-delete', id: '1-0' });
  });

  it("a row's actions have the row scope, an add and a whole value the value scope", () => {
    const scopes = (type: string, payload: TabularPayload | null, row: number | null) =>
      editActionsOf(state(type), payload, row, null).map((one) => [one.label, one.scope]);
    expect(scopes('hash', table(['field', 'value'], [['a', '1']]), 0)).toEqual([
      ['Edit Value', 'row'],
      ['Delete Field', 'row'],
      ['Add Field', 'value']
    ]);
    // An action that is off for want of a row keeps its scope.
    expect(scopes('hash', table(['field', 'value'], [['a', '1']]), null)).toEqual([
      ['Edit Value', 'row'],
      ['Delete Field', 'row'],
      ['Add Field', 'value']
    ]);
    expect(
      scopes('list', table(['index', 'value'], [['0', 'a']]), 0).concat(
        editActionsOf(
          state('list', {
            fact: { key: b('k'), state: 'ok', size: { command: 'LLEN', count: '1' } }
          }),
          table(['index', 'value'], [['0', 'a']]),
          0,
          null
        ).map((one) => [one.label, one.scope])
      )
    ).toEqual([
      ['Edit Item', 'row'],
      ['Edit Item', 'row']
    ]);
    expect(scopes('set', table(['member'], [['m']]), 0)).toEqual([
      ['Add Member', 'value'],
      ['Remove Member', 'row']
    ]);
    expect(scopes('zset', table(['member', 'score'], [['m', '1']]), 0)).toEqual([
      ['Edit Score', 'row'],
      ['Add Member', 'value'],
      ['Remove Member', 'row']
    ]);
    expect(scopes('stream', table(['id', 'f'], [['1-0', 'v']]), null)).toEqual([
      ['Add Entry', 'value'],
      ['Delete Entry', 'row']
    ]);
    // A string's Edit Value is the whole value's, also when it is off.
    expect(scopes('string', null, null)).toEqual([['Edit Value', 'value']]);
  });
});

describe('a string and a JSON document', () => {
  const stringState = (text: string, next: string | null = null) =>
    state('string', {
      value: { shape: 'string', chunks: [new TextEncoder().encode(text)], length: text.length },
      page: { cursor: '0', next, unit: 'bytes', kept: text.length, cut: null }
    });
  const jsonState = (text: string, more: Partial<RedisInspectorState> = {}) =>
    state('ReJSON-RL', {
      value: {
        shape: 'reply',
        reply: { kind: 'bulk', bytes: { base64: b(text), size: text.length } }
      },
      ...more
    });

  it('a whole string is edited as its text; a string read in part is not', () => {
    const [edit] = editActionsOf(stringState('hello'), null, null, null);
    expect(edit?.fields[0]?.initial).toBe('hello');
    expect(edit?.make({ value: 'world' })).toEqual({
      kind: 'value-set',
      before: b('hello'),
      after: b('world')
    });
    expect(editActionsOf(stringState('hello', '5'), null, null, null)[0]?.disabled).toBe(
      LARGE_EDIT_TEXT
    );
  });

  it('a JSON document must stay JSON; a part read by a path is not edited', () => {
    const [edit] = editActionsOf(jsonState('{"a":1}'), null, null, null);
    expect(edit?.make({ value: '{"a":' })).toEqual({ refusal: JSON_TEXT });
    expect(edit?.make({ value: '{"a":2}' })).toMatchObject({
      kind: 'value-set',
      after: b('{"a":2}')
    });
    expect(
      editActionsOf(jsonState('{"a":1}', { path: '$.a' }), null, null, null)[0]?.disabled
    ).toBe(PART_EDIT_TEXT);
  });

  it('a JSON document edits pretty-printed and is written compact, with every digit', () => {
    const text = '{"a":[1,{"b":"x y"}],"n":12345678901234567890}';
    const [edit] = editActionsOf(jsonState(text), null, null, null);
    const initial = edit?.fields[0]?.initial ?? '';
    expect(initial).toBe(
      '{\n  "a": [\n    1,\n    {\n      "b": "x y"\n    }\n  ],\n  "n": 12345678901234567890\n}'
    );
    // The pretty text as it opened, or indented another way, is no change.
    expect(edit?.make({ value: initial })).toEqual({ refusal: SAME_TEXT });
    expect(edit?.make({ value: text.replace(/,/g, ', ') })).toEqual({ refusal: SAME_TEXT });
    // A change writes the document with no white space between tokens; a string keeps its own.
    expect(edit?.make({ value: initial.replace('"x y"', '"x  z"') })).toEqual({
      kind: 'value-set',
      before: b(text),
      after: b('{"a":[1,{"b":"x  z"}],"n":12345678901234567890}')
    });
  });

  it('a lone carriage return turns Edit Value off with the cell editor words; CRLF does not', () => {
    for (const text of ['a\rb', 'a\r\nb\nc']) {
      const [edit] = editActionsOf(stringState(text), null, null, null);
      expect(edit).toMatchObject({ scope: 'value', disabled: CARRIAGE_RETURN_TEXT, fields: [] });
    }
    expect(editActionsOf(jsonState('{"a":"\r"}'), null, null, null)[0]?.disabled).toBe(
      CARRIAGE_RETURN_TEXT
    );
    expect(editActionsOf(stringState('a\r\nb'), null, null, null)[0]?.disabled).toBeNull();
  });

  it('a key that takes no change has no actions', () => {
    expect(editActionsOf(stringState('x'), null, null, 'This connection is read-only.')).toEqual(
      []
    );
    expect(editActionsOf(state('vectorset'), null, null, null)).toEqual([]);
    expect(editActionsOf(null, null, null, null)).toEqual([]);
  });
});

describe('edge cases of the edit actions', () => {
  it('an add of a field or member on view is refused with its words', () => {
    const hash = editActionsOf(
      state('hash'),
      table(['field', 'value'], [['name', 'Ada']]),
      null,
      null
    );
    expect(hash.find((one) => one.id === 'add')?.make({ field: 'name', value: 'x' })).toEqual({
      refusal: FIELD_EXISTS_TEXT
    });
    const set = editActionsOf(state('set'), table(['member'], [['m']]), null, null);
    expect(set[0]?.make({ member: 'm' })).toEqual({ refusal: MEMBER_EXISTS_TEXT });
    const zset = editActionsOf(state('zset'), table(['member', 'score'], [['a', '1']]), null, null);
    expect(zset.find((one) => one.id === 'add')?.make({ member: 'a', score: '2' })).toEqual({
      refusal: SCORED_EXISTS_TEXT
    });
  });

  it('a list with no length read stages no item', () => {
    const list = editActionsOf(state('list'), table(['index', 'value'], [['0', 'a']]), 0, null);
    expect(list.map((one) => [one.label, one.disabled])).toEqual([['Edit Item', NO_LENGTH_TEXT]]);
  });

  it('a string with a leading BOM keeps it; 256 KiB is the bound', () => {
    const text = '\uFEFFhi';
    const bytes = new TextEncoder().encode(text);
    const [edit] = editActionsOf(
      state('string', {
        value: { shape: 'string', chunks: [bytes], length: bytes.length },
        page: { cursor: '0', next: null, unit: 'bytes', kept: bytes.length, cut: null }
      }),
      null,
      null,
      null
    );
    expect(edit?.fields[0]?.initial).toBe(text);
    expect(edit?.make({ value: 'x' })).toMatchObject({ before: btoa('\xEF\xBB\xBFhi') });
    expect(EDIT_VALUE_BYTES).toBe(256 * 1024);
    const big = new Uint8Array(EDIT_VALUE_BYTES).fill(97);
    const [large] = editActionsOf(
      state('string', {
        value: { shape: 'string', chunks: [big], length: big.length },
        page: { cursor: '0', next: null, unit: 'bytes', kept: big.length, cut: null }
      }),
      null,
      null,
      null
    );
    expect(large?.disabled).toBe(LARGE_EDIT_TEXT);
  });
});
