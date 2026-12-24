import { editorSelectedCode, holdsCode, selectedCode } from '@shared/query/querySelection';
import { describe, expect, it } from 'vitest';

/** The selection a MongoDB Run takes (SD-V). */
describe('selectedCode', () => {
  const CODE = 'db.a.find();\ndb.b.find()';

  it('answers the place and the text, in order, also for a selection made backwards', () => {
    expect(selectedCode(CODE, { startUtf16: 13, endUtf16: 24 })).toEqual({
      startUtf16: 13,
      endUtf16: 24,
      text: 'db.b.find()'
    });
    expect(selectedCode(CODE, { startUtf16: 11, endUtf16: 0 })?.text).toBe('db.a.find()');
  });

  it('answers null for no selection, an empty one, or one outside the code', () => {
    expect(selectedCode(CODE, undefined)).toBeNull();
    expect(selectedCode(CODE, { startUtf16: 5, endUtf16: 5 })).toBeNull();
    expect(selectedCode(CODE, { startUtf16: 0, endUtf16: CODE.length + 1 })).toBeNull();
  });
});

describe('editorSelectedCode', () => {
  const CODE = 'db.a.find();\ndb.b.find()';

  it('answers the code when the saved code holds the editor text at its place', () => {
    expect(editorSelectedCode(CODE, { startUtf16: 13, endUtf16: 24, text: 'db.b.find()' })).toEqual(
      {
        startUtf16: 13,
        endUtf16: 24,
        text: 'db.b.find()'
      }
    );
    expect(editorSelectedCode(CODE, { startUtf16: 3, endUtf16: 3, text: '' })).toBeNull();
    expect(editorSelectedCode(CODE, undefined)).toBeNull();
  });

  it('answers a mismatch for another text or a place past the end: never the whole code', () => {
    expect(editorSelectedCode(CODE, { startUtf16: 12, endUtf16: 23, text: 'db.b.find()' })).toBe(
      'mismatch'
    );
    expect(editorSelectedCode(CODE, { startUtf16: 20, endUtf16: 40, text: 'x' })).toBe('mismatch');
  });

  // B02 L223: a multi-cursor or column selection ran its primary range only.
  it('answers several for a multi-cursor or column selection: never one of them', () => {
    expect(
      editorSelectedCode(CODE, { startUtf16: 13, endUtf16: 24, text: 'db.b.find()', several: true })
    ).toBe('several');
  });
});

describe('holdsCode', () => {
  it('is false for blanks and comments only', () => {
    expect(holdsCode('  \n\t')).toBe(false);
    expect(holdsCode('// a line\n/* a block\nof two lines */  ')).toBe(false);
  });

  it('is true for code, also next to a comment or with // in a string', () => {
    expect(holdsCode('// first\ndb.a.find()')).toBe(true);
    expect(holdsCode("'http://example.com'")).toBe(true);
    expect(holdsCode('/* not closed')).toBe(true);
  });
});
