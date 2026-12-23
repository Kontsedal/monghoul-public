import { createAppEvents } from '@renderer/platform/events';
import { act, render } from '@testing-library/react';
import React, { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A Redis console's editor: its own language and model path, each edit reported, the offsets,
 * markers, statements and reveal of the store the SQL editor uses, the margin Run buttons,
 * another window's text pushed in, and all of it let go at the unmount. The marks and the
 * completion provider have their own tests; here they are stand-ins that record what the editor
 * asks.
 */

const mocks = vi.hoisted(() => ({
  props: [] as Array<{
    defaultLanguage?: unknown;
    path?: unknown;
    defaultValue?: unknown;
    options?: unknown;
    onChange?: unknown;
  }>,
  value: 'GET a',
  eol: '\n',
  edits: [] as Array<{ text: string }>,
  focus: vi.fn(),
  events: null as unknown,
  selection: { start: 0, end: 0, caret: 0 },
  /** The multi-cursor's other ranges, as offsets. */
  secondary: [] as Array<{ start: number; end: number }>,
  cursorListeners: [] as Array<() => void>,
  markers: [] as Array<{ owner: string; list: unknown[] }>,
  selected: [] as unknown[],
  languages: 0,
  /** What the editor asked of the marks and of the completion provider. */
  marks: [] as string[],
  runRange: null as ((start: number, end: number) => void) | null,
  provider: null as null | { suggest: (line: string) => unknown; disposed: boolean }
}));

/** A position on the fake's one line. */
const at = (offset: number) => ({ lineNumber: 1, column: offset + 1 });

function fakeEditor() {
  const model = {
    getValue: () => mocks.value,
    getEOL: () => mocks.eol,
    getValueLength: () => mocks.value.length,
    getFullModelRange: () => ({ startLineNumber: 1 }),
    getOffsetAt: (position: { column: number }) => position.column - 1,
    getPositionAt: (offset: number) => at(offset)
  };
  return {
    focus: mocks.focus,
    getModel: () => model,
    executeEdits: (_source: string, edits: Array<{ text: string }>) => {
      mocks.edits.push(...edits);
      mocks.value = edits[0]?.text ?? mocks.value;
      return true;
    },
    getSelection: () => ({
      getStartPosition: () => at(mocks.selection.start),
      getEndPosition: () => at(mocks.selection.end)
    }),
    // The editors read every range, since a multi-cursor reports `several`.
    getSelections: () =>
      [{ start: mocks.selection.start, end: mocks.selection.end }, ...mocks.secondary].map(
        (range) => ({
          getStartPosition: () => at(range.start),
          getEndPosition: () => at(range.end),
          isEmpty: () => range.start === range.end
        })
      ),
    getPosition: () => at(mocks.selection.caret),
    onDidChangeModelContent: () => ({ dispose: () => {} }),
    onDidChangeCursorSelection: (listener: () => void) => {
      mocks.cursorListeners.push(listener);
      return { dispose: () => {} };
    },
    setSelection: (range: unknown) => mocks.selected.push(range),
    revealRangeInCenterIfOutsideViewport: () => {}
  };
}

const fakeMonaco = {
  editor: {
    setModelMarkers: (_model: unknown, owner: string, list: unknown[]) =>
      mocks.markers.push({ owner, list })
  },
  MarkerSeverity: { Error: 8, Warning: 4 },
  Range: class {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
    constructor(startLine: number, startColumn: number, endLine: number, endColumn: number) {
      this.startLineNumber = startLine;
      this.startColumn = startColumn;
      this.endLineNumber = endLine;
      this.endColumn = endColumn;
    }
  }
};

vi.mock('@monaco-editor/react', () => ({
  default: (
    props: Record<string, unknown> & {
      beforeMount: (monaco: unknown) => void;
      onMount: (editor: unknown, monaco: unknown) => void;
    }
  ) => {
    mocks.props.push(props as (typeof mocks.props)[number]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: the stand-in mounts one editor, the way Monaco reads `onMount` once; tracking it would mount a second editor on a rerender.
    useEffect(() => {
      props.beforeMount(fakeMonaco);
      props.onMount(fakeEditor(), fakeMonaco);
    }, []);
    return React.createElement('div', { 'data-testid': 'monaco' });
  }
}));

const editorRef = { current: null as unknown };
vi.mock('@renderer/editor/useMonacoEditor', () => ({
  useMonacoEditor: () => ({
    editorRef,
    themeId: 'monghoul-dark',
    fontOptions: {},
    beforeMount: () => {},
    onMount: (editor: unknown) => {
      editorRef.current = editor;
    }
  })
}));

vi.mock('@renderer/hooks/useAppEvents', () => ({ useAppEvents: () => mocks.events }));

vi.mock('@renderer/editor/redis/redisLanguage', () => ({
  REDIS_LANGUAGE_ID: 'monghoul-redis',
  registerRedisLanguage: () => {
    mocks.languages += 1;
  }
}));

vi.mock('@renderer/editor/sql/sqlStatementMarks', () => ({
  createStatementMarks: (
    _editor: unknown,
    _monaco: unknown,
    run: (start: number, end: number) => void
  ) => {
    mocks.runRange = run;
    return {
      setStatements: (list: unknown) => mocks.marks.push(`statements:${JSON.stringify(list)}`),
      edited: () => mocks.marks.push('edited'),
      refresh: () => mocks.marks.push('refresh'),
      setHint: (hint: string) => mocks.marks.push(`hint:${hint}`),
      dispose: () => mocks.marks.push('dispose')
    };
  }
}));

vi.mock('@renderer/editor/redis/redisCompletionProvider', () => ({
  registerRedisCompletion: (
    _monaco: unknown,
    _editor: unknown,
    suggest: (line: string) => unknown
  ) => {
    const entry = { suggest, disposed: false };
    mocks.provider = entry;
    return {
      dispose: () => {
        entry.disposed = true;
      }
    };
  }
}));

import {
  REDIS_MARKER_OWNER,
  RedisEditor,
  redisModelPath
} from '@renderer/editor/redis/redisEditor';
import {
  clearSqlEditorStateForTests,
  revealSqlRange,
  setSqlMarkers,
  setSqlStatements,
  sqlOffsets
} from '@renderer/editor/sql/sqlEditorState';

beforeEach(() => {
  clearSqlEditorStateForTests();
  mocks.props.length = 0;
  mocks.edits.length = 0;
  mocks.value = 'GET a';
  mocks.eol = '\n';
  mocks.focus.mockClear();
  mocks.events = createAppEvents();
  mocks.selection = { start: 0, end: 0, caret: 0 };
  mocks.cursorListeners.length = 0;
  mocks.markers.length = 0;
  mocks.selected.length = 0;
  mocks.languages = 0;
  mocks.marks.length = 0;
  mocks.runRange = null;
  mocks.provider = null;
  editorRef.current = null;
});

function mount(props: Partial<React.ComponentProps<typeof RedisEditor>> = {}) {
  const onChange = vi.fn();
  const view = render(
    <RedisEditor
      tabId="t1"
      connectionId="rd/1"
      code={mocks.value}
      onChange={onChange}
      suggestions={() => []}
      {...props}
    />
  );
  return { ...view, onChange };
}

describe('the Redis editor', () => {
  it('opens its own language at its own model path, with no format and no suggestion in a string', () => {
    mount({ readOnly: true });
    const props = mocks.props[0] ?? {};
    expect(props.defaultLanguage).toBe('monghoul-redis');
    expect(props.path).toBe('provider-query/redis/rd%2F1/t1.redis');
    expect(redisModelPath('rd/1', 't1')).toBe(props.path);
    expect(props.defaultValue).toBe('GET a');
    expect(props.options).toMatchObject({
      formatOnPaste: false,
      formatOnType: false,
      quickSuggestions: { other: true, comments: false, strings: false },
      wordBasedSuggestions: 'off',
      readOnly: true
    });
    expect(mocks.languages).toBe(1);
  });

  it('shows the hint in an empty console, and none while read-only', () => {
    const first = mount({ placeholder: 'Type a Redis command.' });
    expect(mocks.props[0]?.options).toMatchObject({ placeholder: 'Type a Redis command.' });
    first.unmount();
    mocks.props.length = 0;
    mount({ placeholder: 'Type a Redis command.', readOnly: true });
    expect(mocks.props[0]?.options).not.toHaveProperty('placeholder');
  });

  it('reports each edit, and an empty model as an empty text', () => {
    const { onChange } = mount();
    const change = mocks.props[0]?.onChange as (value: string | undefined) => void;
    change('GET b');
    change(undefined);
    expect(onChange.mock.calls).toEqual([['GET b'], ['']]);
  });

  it('reports several when two ranges of a multi-cursor hold text', () => {
    mount();
    mocks.selection = { start: 0, end: 3, caret: 3 };
    mocks.secondary = [{ start: 4, end: 5 }];
    for (const listener of mocks.cursorListeners) listener();
    expect(sqlOffsets('t1')).toEqual({
      selectionStart: 0,
      selectionEnd: 3,
      cursorOffset: 3,
      several: true
    });
    mocks.secondary = [];
  });

  it('reports the offsets at the mount and at each cursor move', () => {
    mount();
    expect(sqlOffsets('t1')).toEqual({ selectionStart: 0, selectionEnd: 0, cursorOffset: 0 });
    mocks.selection = { start: 1, end: 4, caret: 4 };
    for (const listener of mocks.cursorListeners) listener();
    expect(sqlOffsets('t1')).toEqual({ selectionStart: 1, selectionEnd: 4, cursorOffset: 4 });
    expect(mocks.marks.filter((m) => m === 'refresh')).toHaveLength(2);
  });

  it('sets the markers as its own, clamped to the text, an error or a warning', () => {
    mount();
    setSqlMarkers('t1', [
      { startUtf16: 0, endUtf16: 3, message: 'unknown command', severity: 'error' },
      { startUtf16: 4, endUtf16: 99, message: 'scans every key', severity: 'warning' }
    ]);
    expect(mocks.markers).toEqual([
      {
        owner: REDIS_MARKER_OWNER,
        list: [
          {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 4,
            message: 'unknown command',
            severity: 8
          },
          {
            startLineNumber: 1,
            startColumn: 5,
            endLineNumber: 1,
            endColumn: 6,
            message: 'scans every key',
            severity: 4
          }
        ]
      }
    ]);
  });

  it('hands the statements to the marks, and a margin Run to its caller with the hint', () => {
    const onRunRange = vi.fn();
    mount({ onRunRange, runHint: 'Run this command' });
    setSqlStatements('t1', [{ startUtf16: 0, endUtf16: 5, runnable: true }] as never);
    expect(mocks.marks).toContain('hint:Run this command');
    expect(mocks.marks).toContain(
      `statements:${JSON.stringify([{ startUtf16: 0, endUtf16: 5, runnable: true }])}`
    );
    mocks.runRange?.(0, 5);
    expect(onRunRange).toHaveBeenCalledWith(0, 5);
  });

  it('reveals a range in the text and refuses one past its end', () => {
    mount();
    expect(revealSqlRange('t1', 2, 9)).toBe(false);
    expect(revealSqlRange('t1', 3, 2)).toBe(false);
    expect(mocks.selected).toEqual([]);
    expect(revealSqlRange('t1', 0, 3)).toBe(true);
    expect(mocks.selected).toEqual([
      { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4 }
    ]);
    expect(mocks.focus).toHaveBeenCalled();
  });

  it("asks the controller's suggestions for the line before the caret", () => {
    const suggestions = vi.fn(() => [{ label: 'GET' }] as never);
    mount({ suggestions });
    expect(mocks.provider?.suggest('GE')).toEqual([{ label: 'GET' }]);
    expect(suggestions).toHaveBeenCalledWith('GE');
  });

  it("pushes another window's text into its own tab only, and not the same text again", () => {
    mount();
    const events = mocks.events as ReturnType<typeof createAppEvents>;
    act(() => events.editorCodeSync.emit({ tabId: 't2', code: 'PING' }));
    act(() => events.editorCodeSync.emit({ tabId: 't1', code: 'GET a' }));
    expect(mocks.edits).toEqual([]);
    act(() => events.editorCodeSync.emit({ tabId: 't1', code: 'TTL a' }));
    expect(mocks.edits).toEqual([{ range: { startLineNumber: 1 }, text: 'TTL a' }]);
  });

  it('sends a saved text with mixed line ends back in the model line end at the mount', () => {
    mocks.value = 'GET a\nGET b';
    const { onChange } = mount({ code: 'GET a\r\nGET b' });
    expect(onChange).toHaveBeenCalledWith('GET a\nGET b');
  });

  it('lets go of the store, the marks and the provider at the unmount', () => {
    const { unmount } = mount();
    unmount();
    expect(mocks.marks).toContain('dispose');
    expect(mocks.provider?.disposed).toBe(true);
    expect(revealSqlRange('t1', 0, 3)).toBe(false);
  });
});
