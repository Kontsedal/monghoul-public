import {
  clearQuerySelection,
  editorSelectionOf,
  onQuerySelection,
  querySelection,
  reportQuerySelection
} from '@renderer/editor/mongodb/queryEditorState';
import { editorOffsetsOf } from '@renderer/editor/sql/sqlEditorState';
import type { EditorSelection } from '@shared/query/querySelection';
import { afterEach, describe, expect, it } from 'vitest';

/** The MongoDB editors' selections in this window. */
describe('queryEditorState', () => {
  afterEach(() => {
    clearQuerySelection('t1');
    clearQuerySelection('t2');
  });

  it('keeps each tab’s last report and tells its listeners', () => {
    const heard: (EditorSelection | undefined)[] = [];
    const stop = onQuerySelection('t1', (selection) => heard.push(selection));
    const editor = {};
    reportQuerySelection('t1', { startUtf16: 1, endUtf16: 4, text: 'abc' }, editor);
    reportQuerySelection('t2', { startUtf16: 0, endUtf16: 2, text: 'ab' }, editor);
    expect(querySelection('t1')).toEqual({ startUtf16: 1, endUtf16: 4, text: 'abc' });
    expect(heard).toEqual([{ startUtf16: 1, endUtf16: 4, text: 'abc' }]);
    stop();
    reportQuerySelection('t1', { startUtf16: 2, endUtf16: 3, text: 'c' }, editor);
    expect(heard).toHaveLength(1);
  });

  it('an old editor’s late unmount keeps the new editor’s report; a tab close forgets it', () => {
    const heard: (EditorSelection | undefined)[] = [];
    onQuerySelection('t1', (selection) => heard.push(selection));
    const oldEditor = {};
    const newEditor = {};
    reportQuerySelection('t1', { startUtf16: 0, endUtf16: 2, text: 'ab' }, oldEditor);
    reportQuerySelection('t1', { startUtf16: 5, endUtf16: 9, text: 'efgh' }, newEditor);
    clearQuerySelection('t1', oldEditor);
    expect(querySelection('t1')).toEqual({ startUtf16: 5, endUtf16: 9, text: 'efgh' });
    clearQuerySelection('t1');
    expect(querySelection('t1')).toBeUndefined();
    expect(heard.at(-1)).toBeUndefined();
  });
});

// A multi-cursor or column selection must run every range, not only the primary one.
describe('editorOffsetsOf (SQL and Redis editors)', () => {
  const model = { getOffsetAt: (offset: number) => offset };
  const range = (start: number, end: number) => ({
    isEmpty: () => start === end,
    getStartPosition: () => start,
    getEndPosition: () => end
  });

  it('reports the primary range, or the one range of a multi-cursor that holds text', () => {
    expect(editorOffsetsOf(model, [range(2, 5)], 5)).toEqual({
      selectionStart: 2,
      selectionEnd: 5,
      cursorOffset: 5
    });
    expect(editorOffsetsOf(model, [range(3, 3), range(7, 9)], 3)).toEqual({
      selectionStart: 7,
      selectionEnd: 9,
      cursorOffset: 3
    });
  });

  it('reports several when more than one range holds text, and nothing with no range', () => {
    expect(editorOffsetsOf(model, [range(0, 2), range(4, 6)], 2)).toMatchObject({ several: true });
    expect(editorOffsetsOf(model, [], 0)).toBeUndefined();
  });
});

describe('editorSelectionOf', () => {
  const CODE = 'db.a.find();\ndb.b.find()';
  const model = {
    getOffsetAt: (offset: number) => offset,
    getValueInRange: (range: { start: number; end: number }) => CODE.slice(range.start, range.end)
  };
  const range = (start: number, end: number) => ({
    start,
    end,
    isEmpty: () => start === end,
    getStartPosition: () => start,
    getEndPosition: () => end
  });

  it('reports the primary range of a single selection', () => {
    expect(editorSelectionOf(model, range(13, 24), [])).toEqual({
      startUtf16: 13,
      endUtf16: 24,
      text: 'db.b.find()'
    });
  });

  it('reports the one range that holds text of a multi-cursor', () => {
    expect(editorSelectionOf(model, range(3, 3), [range(0, 11), range(20, 20)])).toEqual({
      startUtf16: 0,
      endUtf16: 11,
      text: 'db.a.find()'
    });
  });

  it('reports several when more than one range holds text', () => {
    expect(editorSelectionOf(model, range(0, 4), [range(13, 17)])).toMatchObject({
      startUtf16: 0,
      endUtf16: 4,
      several: true
    });
  });
});
