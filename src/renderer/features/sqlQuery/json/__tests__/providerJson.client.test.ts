import {
  MAX_DEPTH,
  peekJsonTree,
  readSqlJson,
  sqlJsonCell,
  sqlJsonRefusal
} from '@renderer/features/sqlQuery/json/providerJson';
import { isExtendedJSONType } from '@renderer/results/values/extendedJSON';
import { getTypeName, isExpandable } from '@renderer/results/values/extendedJSONValues';
import { describe, expect, it } from 'vitest';

/**
 * The exact text of a `json` or `jsonb` cell read as the value MongoDB's table view expands: every
 * number keeps its digits, a repeated key and a value that is too deep do not read, and only an
 * object or an array expands.
 */
describe('readSqlJson', () => {
  it('reads objects in objects, arrays of objects and every JSON type', () => {
    const read = readSqlJson(
      ' {"a": {"b": [1, "two", true, false, null, {"c": []}], "d": {}}, "e": "x\\"y\\u00e9"} '
    );
    expect(read).toEqual({
      ok: true,
      value: { a: { b: [1, 'two', true, false, null, { c: [] }], d: {} }, e: 'x"yé' }
    });
  });

  it('keeps the digits of a number that a JavaScript number would change', () => {
    const read = readSqlJson(
      '[42, -7, 0.5, 9007199254740993, -9223372036854775808, 0.10, 1e5, -0, 12345678901234567890.123]'
    );
    expect(read).toEqual({
      ok: true,
      value: [
        42,
        -7,
        0.5,
        { $numberLong: '9007199254740993' },
        { $numberLong: '-9223372036854775808' },
        { $numberDecimal: '0.10' },
        { $numberDecimal: '1e5' },
        { $numberLong: '-0' },
        { $numberDecimal: '12345678901234567890.123' }
      ]
    });
  });

  it('does not read an object that holds a key two times', () => {
    expect(readSqlJson('{"key": "first", "key": "second"}')).toEqual({
      ok: false,
      reason: 'repeated-key'
    });
    // The same key in two objects is two keys.
    expect(readSqlJson('[{"key": 1}, {"key": 2}]').ok).toBe(true);
  });

  it('does not read a value nested deeper than MAX_DEPTH', () => {
    const deep = (n: number) => '['.repeat(n) + ']'.repeat(n);
    expect(readSqlJson(deep(MAX_DEPTH)).ok).toBe(true);
    expect(readSqlJson(deep(MAX_DEPTH + 1))).toEqual({ ok: false, reason: 'too-deep' });
  });

  it.each([
    ['an empty text', ''],
    ['text after the value', '{} x'],
    ['a missing comma', '[1 2]'],
    ['a trailing comma', '[1,]'],
    ['a leading zero', '01'],
    ['a key with no quotes', '{a: 1}'],
    ['a string with no end', '"abc'],
    ['a bad escape', '"\\q"'],
    ['a cut word', 'tru']
  ])('does not read %s', (_name, text) => {
    expect(readSqlJson(text)).toEqual({ ok: false, reason: 'syntax' });
  });

  it('reads a one-key `$` object as an object, and keeps its own number wrappers', () => {
    const read = readSqlJson('{"schema": {"$ref": "#/x"}, "n": 9007199254740993}');
    const value = (read as { value: { schema: object; n: object } }).value;
    expect(isExtendedJSONType(value.schema)).toBe(false);
    expect(getTypeName(value.schema)).toBe('Object');
    expect(isExpandable(value.schema)).toBe(true);
    // The reader's own wrapper of an exact number stays a MongoDB number.
    expect(getTypeName(value.n)).toBe('Long');
    // A value of MongoDB's own shape is still Extended JSON.
    expect(isExtendedJSONType({ $ref: '#/x' })).toBe(true);
  });

  it('reads the key __proto__ as a key, not as the prototype', () => {
    const read = readSqlJson('{"__proto__": {"polluted": true}}');
    expect(read.ok).toBe(true);
    const value = (read as { value: Record<string, unknown> }).value;
    expect(Object.keys(value)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

describe('sqlJsonCell', () => {
  it('expands an object or an array of a json column, and draws a scalar', () => {
    expect(sqlJsonCell('{"a": 1}', 'json')).toEqual({ kind: 'expandable', value: { a: 1 } });
    expect(sqlJsonCell('[1]', 'json')).toEqual({ kind: 'expandable', value: [1] });
    expect(sqlJsonCell('"text"', 'json')).toEqual({ kind: 'scalar', value: 'text' });
    expect(sqlJsonCell('null', 'json')).toEqual({ kind: 'scalar', value: null });
    // A one-key `$` object of the text is an object, not an Extended JSON type.
    expect(sqlJsonCell('{"$oid": "x"}', 'json')).toEqual({
      kind: 'expandable',
      value: { $oid: 'x' }
    });
  });

  it('is nothing for SQL NULL and for a column of another category', () => {
    expect(sqlJsonCell(null, 'json')).toBeNull();
    expect(sqlJsonCell('{"a": 1}', 'text')).toBeNull();
    expect(sqlJsonCell('{a,b}', 'array')).toBeNull();
  });

  it('does not expand a cut value or a text it cannot read, and says why', () => {
    const cut = sqlJsonCell(
      { kind: 'truncated', prefix: '{"a": [', originalBytes: 2_000_000 },
      'json'
    );
    expect(cut).toEqual({ kind: 'cut' });
    expect(sqlJsonRefusal(cut!)).toBe('A cut value does not expand.');
    expect(sqlJsonRefusal(sqlJsonCell('{"k": 1, "k": 2}', 'json')!)).toMatch(/one key two times/);
    expect(sqlJsonRefusal({ kind: 'unreadable', reason: 'too-deep' })).toMatch(/deeper than 512/);
    expect(sqlJsonRefusal({ kind: 'unreadable', reason: 'syntax' })).toMatch(/not JSON/);
    expect(sqlJsonRefusal({ kind: 'expandable', value: {} })).toBeNull();
  });
});

describe('peekJsonTree', () => {
  it("reads each named column as the grid does, and leaves the server's row as it is", () => {
    const document = {
      id: 7,
      attributes: '{"size": {"w": 2}, "tags": ["a"], "serial": 12345678901234567890}',
      list: '[1, {"x": 1.10}]',
      note: '{"a": 1}'
    };
    const tree = peekJsonTree(document, ['attributes', 'list']);
    expect(tree).toEqual({
      id: 7,
      attributes: {
        size: { w: 2 },
        tags: ['a'],
        serial: { $numberLong: '12345678901234567890' }
      },
      list: [1, { x: { $numberDecimal: '1.10' } }],
      // Not named: a text column that holds JSON stays text.
      note: '{"a": 1}'
    });
    expect(document.attributes).toMatch(/^\{"size"/);
    expect(Object.keys(tree!)).toEqual(['id', 'attributes', 'list', 'note']);
  });

  it('keeps the text of a value it cannot read, and answers null when nothing changed', () => {
    const document = { a: '{"k": 1, "k": 2}', b: '{"x": ', c: null };
    expect(peekJsonTree(document, ['a', 'b', 'c', 'missing'])).toBeNull();
    expect(peekJsonTree({ a: '{"k": 1}' }, [])).toBeNull();
    const mixed = peekJsonTree({ a: '{"k": 1, "k": 2}', b: '"text"' }, ['a', 'b']);
    expect(mixed).toEqual({ a: '{"k": 1, "k": 2}', b: 'text' });
  });

  it('marks a one-key `$` object as plain JSON, and keeps a column `__proto__` a field', () => {
    const document: Record<string, unknown> = { ref: '{"$ref": "#/x"}' };
    Object.defineProperty(document, '__proto__', {
      value: '{"p": 1}',
      enumerable: true,
      writable: true,
      configurable: true
    });
    const tree = peekJsonTree(document, ['ref', '__proto__'])!;
    expect(isExtendedJSONType(tree['ref'])).toBe(false);
    expect(Object.getPrototypeOf(tree)).toBe(Object.prototype);
    expect(Object.keys(tree)).toEqual(['ref', '__proto__']);
    expect(JSON.stringify(tree)).toBe('{"ref":{"$ref":"#/x"},"__proto__":{"p":1}}');
  });
});

/**
 * ClickHouse's nested values: an Array, a Tuple, a Map and a JSON value expand from the server's
 * exact JSON with every number's digits, and a Dynamic or Variant value is a JSON scalar.
 */
describe("ClickHouse's JSON cells", () => {
  it('expands with exact numbers, and reads a scalar', () => {
    expect(sqlJsonCell('[-9223372036854775808,9223372036854775807]', 'json')).toEqual({
      kind: 'expandable',
      value: [{ $numberLong: '-9223372036854775808' }, { $numberLong: '9223372036854775807' }]
    });
    expect(sqlJsonCell('{"a":1,"b":"one"}', 'json')).toEqual({
      kind: 'expandable',
      value: { a: 1, b: 'one' }
    });
    expect(sqlJsonCell('{"big":18446744073709551615,"s":"é"}', 'json')).toEqual({
      kind: 'expandable',
      value: { big: { $numberLong: '18446744073709551615' }, s: 'é' }
    });
    expect(sqlJsonCell('"dyn text"', 'json')).toEqual({ kind: 'scalar', value: 'dyn text' });
    expect(sqlJsonCell('18446744073709551615', 'json')).toEqual({
      kind: 'scalar',
      value: { $numberLong: '18446744073709551615' }
    });
  });
});
