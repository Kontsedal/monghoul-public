import { readSqlJson } from '@renderer/features/sqlQuery/json/providerJson';
import {
  ARRAY_ITEM_UNSET_TEXT,
  BOOLEAN_INPUT_TEXT,
  inputOf,
  JSON_INPUT_TEXT,
  JSONB_NUL_TEXT,
  locateNode,
  NODE_GONE_TEXT,
  NUMBER_INPUT_TEXT,
  nodeText,
  ROOT_UNSET_TEXT,
  removeMember,
  setNode,
  valueTextOf
} from '@renderer/features/sqlQuery/json/providerJsonEdit';
import { describe, expect, it } from 'vitest';

/** The node edits of a JSON cell, by position in its text. */

const DOC =
  '{ "b": 1, "2": [10, {"sku": "a.b", "n": 1.50}], "a.b": {"[0]": true}, "big": 12345678901234567890.5 }';

const ok = (result: { ok: boolean; text?: string; error?: string }) => {
  if (!result.ok) throw new Error(result.error);
  return result.text as string;
};

describe('locateNode and nodeText', () => {
  it('finds a node by its segments, also a key with a dot or a bracket', () => {
    expect(nodeText(DOC, ['b'])).toBe('1');
    expect(nodeText(DOC, ['2', 1, 'n'])).toBe('1.50');
    expect(nodeText(DOC, ['2', 1, 'sku'])).toBe('"a.b"');
    expect(nodeText(DOC, ['a.b', '[0]'])).toBe('true');
    expect(nodeText(DOC, ['big'])).toBe('12345678901234567890.5');
    expect(nodeText(DOC, [])).toBe(DOC.trim());
    expect(locateNode(DOC, ['2'])).toMatchObject({ kind: 'array' });
    expect(locateNode(DOC, ['2', 0])).toMatchObject({ kind: 'number', index: 0 });
    expect(locateNode(DOC, ['a.b'])?.keyStart).toBe(DOC.indexOf('"a.b": {'));
  });

  it('a key with escapes, __proto__ and a unicode escape is matched by its decoded text', () => {
    const text = '{"q\\"x": 1, "__proto__": {"k": 2}, "\\u00e9": 3}';
    expect(nodeText(text, ['q"x'])).toBe('1');
    expect(nodeText(text, ['__proto__', 'k'])).toBe('2');
    expect(nodeText(text, ['é'])).toBe('3');
  });

  it('gives null for a missing key, an index past the end, a wrong kind, and text that is not JSON', () => {
    expect(locateNode(DOC, ['missing'])).toBeNull();
    expect(locateNode(DOC, ['2', 5])).toBeNull();
    expect(locateNode(DOC, ['b', 'x'])).toBeNull();
    expect(locateNode(DOC, ['2', 'x'])).toBeNull();
    expect(locateNode('{"a": [}', ['a', 0])).toBeNull();
    expect(locateNode('{}', ['a'])).toBeNull();
    expect(locateNode('[]', [0])).toBeNull();
  });
});

describe('setNode', () => {
  it('replaces one node and keeps every other byte: digits, key order, spaces', () => {
    const next = ok(setNode(DOC, ['2', 1, 'sku'], '"z"'));
    expect(next).toBe(DOC.replace('"sku": "a.b"', '"sku": "z"'));
    expect(next).toContain('12345678901234567890.5');
    expect(next).toContain('"n": 1.50');
    // Integer-like keys keep their place in the text.
    expect(next.indexOf('"b"')).toBeLessThan(next.indexOf('"2"'));
    expect(readSqlJson(next).ok).toBe(true);
  });

  it('replaces a whole object, the root, and an array item', () => {
    expect(ok(setNode(DOC, ['a.b'], '[1, 2]'))).toContain('"a.b": [1, 2]');
    expect(ok(setNode(DOC, [], '{"x": 1}'))).toBe('{"x": 1}');
    expect(ok(setNode('[1, 2, 3]', [1], 'null'))).toBe('[1, null, 3]');
    expect(ok(setNode('  {"a": 1}\n', ['a'], '2'))).toBe('  {"a": 2}\n');
  });

  it('refuses a node that is gone, and a result the cell could not expand', () => {
    expect(setNode(DOC, ['nope'], '1')).toEqual({ ok: false, error: NODE_GONE_TEXT });
    const repeated = setNode('{"a": 1, "b": 2}', ['b'], '{"x": 1, "x": 2}');
    expect(repeated.ok).toBe(false);
    expect(!repeated.ok && repeated.error).toContain('two times');
    const deep = `${'['.repeat(511)}0${']'.repeat(511)}`;
    const tooDeep = setNode(
      deep,
      Array.from({ length: 511 }, () => 0),
      '[[1]]'
    );
    expect(!tooDeep.ok && tooDeep.error).toContain('deeper than 512');
  });
});

describe('removeMember', () => {
  it('removes a member with one comma: the first, a middle one, the last, the only one', () => {
    expect(ok(removeMember('{"a": 1, "b": 2, "c": 3}', ['a']))).toBe('{"b": 2, "c": 3}');
    expect(ok(removeMember('{"a": 1, "b": 2, "c": 3}', ['b']))).toBe('{"a": 1, "c": 3}');
    expect(ok(removeMember('{"a": 1, "b": 2, "c": 3}', ['c']))).toBe('{"a": 1, "b": 2}');
    expect(ok(removeMember('{"a": 1}', ['a']))).toBe('{}');
    expect(ok(removeMember('{\n  "a": 1,\n  "b": 2\n}', ['b']))).toBe('{\n  "a": 1\n}');
    expect(ok(removeMember(DOC, ['2', 1, 'n']))).toContain('{"sku": "a.b"}');
  });

  it('refuses the root, an array item, and a member that is gone', () => {
    expect(removeMember(DOC, [])).toEqual({ ok: false, error: ROOT_UNSET_TEXT });
    expect(removeMember(DOC, ['2', 0])).toEqual({ ok: false, error: ARRAY_ITEM_UNSET_TEXT });
    expect(removeMember(DOC, ['zzz'])).toEqual({ ok: false, error: NODE_GONE_TEXT });
  });
});

describe('valueTextOf and inputOf', () => {
  it('writes each input kind as JSON text', () => {
    expect(valueTextOf('string', 'say "hi"', true)).toEqual({ ok: true, text: '"say \\"hi\\""' });
    expect(valueTextOf('number', ' 12345678901234567890.5 ', true)).toEqual({
      ok: true,
      text: '12345678901234567890.5'
    });
    expect(valueTextOf('number', '1e400', false)).toEqual({ ok: true, text: '1e400' });
    expect(valueTextOf('number', '-0', false)).toEqual({ ok: true, text: '-0' });
    expect(valueTextOf('boolean', 'false', true)).toEqual({ ok: true, text: 'false' });
    expect(valueTextOf('null', 'anything', true)).toEqual({ ok: true, text: 'null' });
    expect(valueTextOf('json', ' {"a": [1]} ', true)).toEqual({ ok: true, text: '{"a": [1]}' });
  });

  it('refuses a number JSON does not take, a word that is no boolean, text that is not JSON', () => {
    for (const bad of ['NaN', 'Infinity', '+1', '01', '.5', '1.', '']) {
      expect(valueTextOf('number', bad, false), bad).toEqual({
        ok: false,
        error: NUMBER_INPUT_TEXT
      });
    }
    expect(valueTextOf('boolean', 'yes', false)).toEqual({ ok: false, error: BOOLEAN_INPUT_TEXT });
    expect(valueTextOf('json', '{a: 1}', false)).toEqual({ ok: false, error: JSON_INPUT_TEXT });
  });

  it('jsonb refuses U+0000; json keeps it', () => {
    expect(valueTextOf('string', 'a\u0000b', true)).toEqual({ ok: false, error: JSONB_NUL_TEXT });
    expect(valueTextOf('json', '"a\\u0000b"', true)).toEqual({ ok: false, error: JSONB_NUL_TEXT });
    expect(valueTextOf('string', 'a\u0000b', false).ok).toBe(true);
  });

  it('starts the bar from the node text: a string decoded, a number exact, an object as JSON', () => {
    expect(inputOf(DOC, ['2', 1, 'sku'])).toEqual({ kind: 'string', input: 'a.b' });
    expect(inputOf(DOC, ['2', 1, 'n'])).toEqual({ kind: 'number', input: '1.50' });
    expect(inputOf(DOC, ['a.b'])).toEqual({ kind: 'json', input: '{"[0]": true}' });
    expect(inputOf(DOC, ['a.b', '[0]'])).toEqual({ kind: 'boolean', input: 'true' });
    expect(inputOf('{"x": null}', ['x'])).toEqual({ kind: 'null', input: '' });
    expect(inputOf(DOC, ['gone'])).toBeNull();
  });

  it('a round trip: the edited text reads back with the new value', () => {
    const text = ok(setNode(DOC, ['b'], ok(valueTextOf('string', 'é', true))));
    const read = readSqlJson(text);
    expect(read.ok && (read.value as Record<string, unknown>)['b']).toBe('é');
  });
});

describe('line breaks and U+0000', () => {
  it('a string with a line break, a tab or a control starts as JSON with its escapes', () => {
    expect(inputOf('{"note": "first\\nsecond"}', ['note'])).toEqual({
      kind: 'json',
      input: '"first\\nsecond"'
    });
    expect(inputOf('{"t": "a\\tb", "c": "\\r\\n"}', ['t'])?.kind).toBe('json');
    expect(inputOf('{"t": "a\\tb", "c": "\\r\\n"}', ['c'])?.kind).toBe('json');
    // Its edit in the escaped form keeps the line break.
    const value = valueTextOf('json', '"first\\nsecond!"', true);
    expect(value).toEqual({ ok: true, text: '"first\\nsecond!"' });
  });

  it('the six characters backslash-u-0000 typed as text are allowed in jsonb; a real U+0000 is not', () => {
    expect(valueTextOf('string', String.raw`\u0000`, true)).toEqual({
      ok: true,
      text: JSON.stringify(String.raw`\u0000`)
    });
    expect(valueTextOf('json', '{"k": "\\\\u0000"}', true).ok).toBe(true);
    expect(valueTextOf('json', '{"\\u0000": 1}', true)).toEqual({
      ok: false,
      error: JSONB_NUL_TEXT
    });
  });
});
