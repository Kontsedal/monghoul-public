import { type FormatEditor, formatSqlInEditor, mapCaret } from '@renderer/editor/sql/sqlFormatEdit';
import { describe, expect, it } from 'vitest';

/** Format in a SQL draft's editor, over the real formatter. */

/** A fake editor over offsets: a position is a line and a column of the text. */
function fakeEditor(text: string, selection: [number, number] = [0, 0], caret = 0) {
  const state = {
    value: text,
    version: 1,
    /** The version moves by this much when the format awaits: the user types. */
    typing: false,
    edits: [] as Array<{ range: unknown; text: string }>,
    undoStops: [] as number[],
    caret,
    reads: 0
  };
  const positionAt = (offset: number) => {
    const before = state.value.slice(0, offset).split('\n');
    return { lineNumber: before.length, column: (before.at(-1) ?? '').length + 1 };
  };
  const offsetAt = (position: { lineNumber: number; column: number }) => {
    const lines = state.value.split('\n');
    let offset = 0;
    for (let i = 0; i < position.lineNumber - 1; i++) offset += (lines[i] ?? '').length + 1;
    return offset + position.column - 1;
  };
  const model = {
    getValue: () => state.value,
    getOffsetAt: offsetAt,
    getPositionAt: positionAt,
    getVersionId: () => {
      state.reads += 1;
      return state.typing && state.reads > 1 ? state.version + 1 : state.version;
    }
  };
  const editor: FormatEditor = {
    getModel: () => model,
    getSelection: () => ({
      getStartPosition: () => positionAt(selection[0]),
      getEndPosition: () => positionAt(selection[1]),
      isEmpty: () => selection[0] === selection[1]
    }),
    getPosition: () => positionAt(state.caret),
    pushUndoStop: () => state.undoStops.push(state.edits.length),
    executeEdits: (_source, edits) => {
      for (const edit of edits) {
        const [start, end] = edit.range as unknown as [number, number];
        state.value = state.value.slice(0, start) + edit.text + state.value.slice(end);
        state.edits.push(edit);
      }
      return true;
    },
    setPosition: (position) => {
      state.caret = offsetAt(position);
    }
  };
  const rangeOf = (start: number, end: number) => [start, end];
  return { editor, state, rangeOf };
}

describe('formatSqlInEditor', () => {
  it('formats the whole text as one undo step, and the caret stays at its word', async () => {
    const text = 'select a,b from t where x=1';
    const { editor, state, rangeOf } = fakeEditor(text, [0, 0], text.indexOf('from') + 2);
    expect(await formatSqlInEditor(editor, 'postgresql', rangeOf)).toEqual({ kind: 'formatted' });
    expect(state.value).toBe('select\n  a,\n  b\nfrom\n  t\nwhere\n  x = 1');
    expect(state.undoStops).toEqual([0, 1]);
    // In `from`, after `fr`.
    expect(state.value.slice(state.caret - 2, state.caret + 2)).toBe('from');
  });

  it('formats the selection only', async () => {
    const text = 'select 1;\nselect a,b from t;\nselect 3;';
    const start = text.indexOf('select a');
    const end = text.indexOf(';', start) + 1;
    const { editor, state, rangeOf } = fakeEditor(text, [start, end], end);
    await formatSqlInEditor(editor, 'postgresql', rangeOf);
    expect(state.value).toBe('select 1;\nselect\n  a,\n  b\nfrom\n  t;\nselect 3;');
  });

  it('makes no edit for an unchanged result, an empty text, or a text typed in meanwhile', async () => {
    const same = fakeEditor('select\n  1');
    expect(await formatSqlInEditor(same.editor, 'postgresql', same.rangeOf)).toEqual({
      kind: 'unchanged'
    });
    expect(same.state.undoStops).toEqual([]);

    const empty = fakeEditor('  \n ');
    expect(await formatSqlInEditor(empty.editor, 'postgresql', empty.rangeOf)).toEqual({
      kind: 'empty'
    });

    const typed = fakeEditor('select a,b from t');
    typed.state.typing = true;
    expect(await formatSqlInEditor(typed.editor, 'postgresql', typed.rangeOf)).toEqual({
      kind: 'stale'
    });
    expect(typed.state.edits).toEqual([]);
  });

  it('gives the failure and its words, and leaves the text', async () => {
    // The guard refuses `N 'abc'`, which is not a national string.
    const { editor, state, rangeOf } = fakeEditor("select N'abc' from t");
    expect(await formatSqlInEditor(editor, 'postgresql', rangeOf)).toEqual({
      kind: 'failed',
      failure: 'changed',
      detail: 'The formatter would change the code, so nothing was changed.'
    });
    expect(state.value).toBe("select N'abc' from t");
  });
});

describe('formatSqlInEditor: comments, strings and line ends', () => {
  it('a selection that starts in a comment or a string is checked in the whole text', async () => {
    const text = 'select a -- x\n, b from t';
    const start = text.indexOf('x');
    const comment = fakeEditor(text, [start, text.length - ' from t'.length]);
    expect(await formatSqlInEditor(comment.editor, 'postgresql', comment.rangeOf)).toMatchObject({
      kind: 'failed',
      failure: 'changed'
    });
    expect(comment.state.value).toBe(text);

    const strings = "select 'a  b', 'c  d' from t";
    const from = strings.indexOf("b'");
    const quoted = fakeEditor(strings, [from, strings.indexOf("'c") + 2]);
    expect(await formatSqlInEditor(quoted.editor, 'postgresql', quoted.rangeOf)).toMatchObject({
      kind: 'failed'
    });
    expect(quoted.state.value).toBe(strings);
  });

  it('a CRLF text gets CRLF, and a second format changes nothing', async () => {
    const { editor, state, rangeOf } = fakeEditor('select a,b\r\nfrom t');
    await formatSqlInEditor(editor, 'postgresql', rangeOf);
    expect(state.value).toBe('select\r\n  a,\r\n  b\r\nfrom\r\n  t');
    expect(await formatSqlInEditor(editor, 'postgresql', rangeOf)).toEqual({ kind: 'unchanged' });
  });
});

describe('mapCaret', () => {
  it('keeps the count of code characters before the caret', () => {
    expect(mapCaret('a,b', 2, 'a,\n  b')).toBe(2);
    expect(mapCaret('a,b', 3, 'a,\n  b')).toBe(6);
    expect(mapCaret('  a', 1, '  a')).toBe(1);
    expect(mapCaret('a b', 3, 'a\nb')).toBe(3);
  });
});
