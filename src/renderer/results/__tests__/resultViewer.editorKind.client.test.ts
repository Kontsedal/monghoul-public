import { editChanged, mongoEditorFor } from '@renderer/results/resultViewer.editorKind';
import { describe, expect, it } from 'vitest';

/** MongoDB's editor from the BSON type and the value (the anchored editor plan). */
describe('mongoEditorFor', () => {
  it.each([
    ['a Boolean', { currentType: 'boolean', value: true }, undefined, false, 'boolean'],
    ['a Date', { currentType: 'date', value: '2026-01-01T00:00:00Z' }, undefined, false, 'date'],
    ['Null', { currentType: 'null', value: null }, undefined, false, 'null'],
    ['an Int32', { currentType: 'int32', value: 3 }, undefined, false, 'text'],
    ['a String', { currentType: 'string', value: 'a' }, undefined, false, 'text'],
    ['a String with suggestions', { currentType: 'string', value: 'a' }, ['a', 'b'], false, 'enum'],
    ['a String with a line break', { currentType: 'string', value: 'a\nb' }, ['a'], false, 'area'],
    [
      'a String over 200',
      { currentType: 'string', value: 'x'.repeat(201) },
      undefined,
      false,
      'area'
    ],
    ['a grown String', { currentType: 'string', value: 'a' }, undefined, true, 'area'],
    [
      'a String with a CR keeps one line',
      { currentType: 'string', value: 'a\r\nb' },
      undefined,
      false,
      'text'
    ]
  ] as const)('%s', (_name, state, enumValues, expanded, kind) => {
    expect(mongoEditorFor(state, enumValues, expanded)).toBe(kind);
  });
});

describe('editChanged', () => {
  const base = { value: 3, originalValue: 3, currentType: 'int32', originalType: 'int32' } as const;
  it('compares as text, and a new type is a change', () => {
    expect(editChanged(base)).toBe(false);
    expect(editChanged({ ...base, value: '3' })).toBe(false);
    expect(editChanged({ ...base, value: '4' })).toBe(true);
    expect(editChanged({ ...base, currentType: 'double' })).toBe(true);
  });
});
