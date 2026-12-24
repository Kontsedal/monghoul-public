import { indentJsonText, jsonValueDiff } from '@renderer/features/sqlQuery/edit/providerJsonDiff';
import { describe, expect, it } from 'vitest';

/**
 * The two sides of a JSON cell's edit for MongoDB's Document Diff window: the exact text laid out
 * one member a line, with only the white space outside strings changed.
 */
describe('indentJsonText', () => {
  it('lays out objects and arrays two spaces a level, and keeps an empty one on its line', () => {
    expect(indentJsonText('{"a": [1, 2], "b": {}, "c": [], "d": {"e": null}}')).toBe(
      [
        '{',
        '  "a": [',
        '    1,',
        '    2',
        '  ],',
        '  "b": {},',
        '  "c": [],',
        '  "d": {',
        '    "e": null',
        '  }',
        '}'
      ].join('\n')
    );
  });

  it('keeps every digit, the key order, a repeated key and the text of a string', () => {
    const text = '{"z":1.50,"a":12345678901234567890,"a":2,"s":"x, {y}: [\\"q\\"]  "}';
    expect(indentJsonText(text)).toBe(
      [
        '{',
        '  "z": 1.50,',
        '  "a": 12345678901234567890,',
        '  "a": 2,',
        '  "s": "x, {y}: [\\"q\\"]  "',
        '}'
      ].join('\n')
    );
  });

  it('replaces the white space a json value had, and keeps a scalar as it is', () => {
    expect(indentJsonText('{\n\t"a" :  1 ,\r\n "b":true }')).toBe('{\n  "a": 1,\n  "b": true\n}');
    expect(indentJsonText('"text"')).toBe('"text"');
    expect(indentJsonText('42')).toBe('42');
  });

  it('keeps a text that is not JSON as it is', () => {
    for (const text of ['{"a": 1', '{"a": 1}}', '["a]', 'not json', '{a: 1}']) {
      expect(indentJsonText(text)).toBe(text);
    }
  });
});

describe('jsonValueDiff', () => {
  it('names the column and labels the sides Before and After', () => {
    const diff = jsonValueDiff('doc', '{"a":1}', '{"a":2}');
    expect(diff.title).toBe('Value Diff: doc');
    expect(diff.rows.map((row) => row.json)).toEqual(['{\n  "a": 1\n}', '{\n  "a": 2\n}']);
    expect(diff.rows.map((row) => row.labels[diff.defaultLabel])).toEqual(['Before', 'After']);
    expect(diff.labelFields).toEqual([{ value: 'Side', label: 'Side' }]);
  });
});
