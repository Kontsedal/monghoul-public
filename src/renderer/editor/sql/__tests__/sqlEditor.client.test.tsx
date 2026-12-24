import { createAppEvents } from '@renderer/platform/events';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React, { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A PostgreSQL draft's editor: Monaco's `sql` language, a model path with the provider, the
 * connection and the tab, no format on paste or type, each edit reported, another window's text
 * pushed in, and the focus Browse asks for, before or after the mount. Also the selection and
 * caret as UTF-16 offsets, the markers and the reveal.
 */

const mocks = vi.hoisted(() => ({
  props: [] as Array<Record<string, unknown>>,
  value: 'SELECT 1',
  /** The model's one line end. */
  eol: '\n',
  edits: [] as Array<{ text: string }>,
  focus: vi.fn(),
  events: null as unknown,
  /** The one-line fake's selection, as offsets; a column is the offset plus one. */
  selection: { start: 0, end: 0, caret: 0 },
  /** The multi-cursor's other ranges, as offsets. */
  secondary: [] as Array<{ start: number; end: number }>,
  cursorListeners: [] as Array<() => void>,
  markers: [] as unknown[],
  selected: [] as unknown[],
  /** The edit count at each undo stop. */
  undoStops: [] as number[],
  /** The completion providers registered, with their language and whether each was disposed. */
  providers: [] as Array<{
    language: string;
    provider: {
      provideCompletionItems(
        model: unknown,
        position: { lineNumber: number; column: number },
        context?: { triggerCharacter?: string }
      ): { suggestions: Array<Record<string, unknown>>; incomplete?: boolean };
    };
    disposed: boolean;
  }>,
  /** The hover and signature help providers registered, as the completion's. */
  hovers: [] as Array<{
    language: string;
    provider: {
      provideHover(
        model: unknown,
        position: { lineNumber: number; column: number }
      ): {
        range: Record<string, number>;
        contents: Array<{ value: string }>;
      } | null;
    };
    disposed: boolean;
  }>,
  signatures: [] as Array<{
    language: string;
    provider: {
      signatureHelpTriggerCharacters: string[];
      provideSignatureHelp(
        model: unknown,
        position: { lineNumber: number; column: number }
      ): {
        value: { activeParameter: number; signatures: Array<{ label: string }> };
      } | null;
    };
    disposed: boolean;
  }>,
  /** The models of the editors mounted, in order: a provider answers for its own only. */
  models: [] as unknown[],
  /** Each set of the band's decorations, in order; a clear is an empty set. */
  bands: [] as unknown[][],
  contentListeners: [] as Array<() => void>,
  /** The margin buttons and their spans, as last set; the options each update asked. */
  glyphs: [] as Array<{ range: Record<string, number>; options: Record<string, unknown> }>,
  spans: [] as Array<{ range: Record<string, number> }>,
  options: [] as Array<Record<string, unknown>>,
  mouseListeners: [] as Array<(event: unknown) => void>,
  layoutListeners: [] as Array<(layout: { width: number }) => void>,
  /** The editor's width when the marks are made. */
  width: 800,
  /** The editor actions added, and the focus and blur listeners. */
  actions: [] as Array<{ id: string; keybindings: number[]; run(): void }>,
  focusListeners: [] as Array<() => void>,
  blurListeners: [] as Array<() => void>,
  /** Format's outcome, and its calls with the dialect. */
  format: vi.fn()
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
    getPositionAt: (offset: number) => at(offset),
    getLineContent: () => mocks.value,
    // The word before the caret on the fake's one line.
    getWordUntilPosition: (position: { column: number }) => {
      const before = mocks.value.slice(0, position.column - 1);
      const word = /[A-Za-z0-9_$]*$/.exec(before)?.[0] ?? '';
      return { word, startColumn: position.column - word.length, endColumn: position.column };
    }
  };
  mocks.models.push(model);
  return {
    focus: mocks.focus,
    updateOptions: (options: Record<string, unknown>) => mocks.options.push(options),
    getModel: () => model,
    getValue: () => mocks.value,
    pushUndoStop: () => mocks.undoStops.push(mocks.edits.length),
    executeEdits: (_source: string, edits: Array<{ text: string }>) => {
      mocks.edits.push(...edits);
      mocks.value = edits[0]?.text ?? mocks.value;
      return true;
    },
    getSelection: () => ({
      getStartPosition: () => at(mocks.selection.start),
      getEndPosition: () => at(mocks.selection.end),
      isEmpty: () => mocks.selection.start === mocks.selection.end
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
    // The band, the buttons and the spans, in the order the marks create them.
    createDecorationsCollection: (() => {
      let made = 0;
      return () => {
        made += 1;
        const kind = made % 3 === 1 ? 'band' : made % 3 === 2 ? 'glyphs' : 'spans';
        const store = (list: unknown[]) => {
          if (kind === 'band') mocks.bands.push(list);
          else if (kind === 'glyphs') mocks.glyphs = list as typeof mocks.glyphs;
          else mocks.spans = list as typeof mocks.spans;
        };
        return {
          set: (list: unknown[]) => store(list),
          clear: () => store([]),
          getRanges: () => (kind === 'glyphs' ? mocks.glyphs : mocks.spans).map((d) => d.range),
          getRange: (index: number) =>
            (kind === 'glyphs' ? mocks.glyphs : mocks.spans)[index]?.range ?? null
        };
      };
    })(),
    onMouseDown: (listener: (event: unknown) => void) => {
      mocks.mouseListeners.push(listener);
      return { dispose: () => {} };
    },
    getLayoutInfo: () => ({ width: mocks.width }),
    onDidLayoutChange: (listener: (layout: { width: number }) => void) => {
      mocks.layoutListeners.push(listener);
      return { dispose: () => {} };
    },
    onDidChangeModelContent: (listener: () => void) => {
      mocks.contentListeners.push(listener);
      return { dispose: () => {} };
    },
    getPosition: () => at(mocks.selection.caret),
    onDidChangeCursorSelection: (listener: () => void) => {
      mocks.cursorListeners.push(listener);
      return { dispose: () => {} };
    },
    setSelection: (range: unknown) => mocks.selected.push(range),
    revealRangeInCenterIfOutsideViewport: () => {},
    addAction: (action: (typeof mocks.actions)[number]) => {
      mocks.actions.push(action);
      return { dispose: () => {} };
    },
    onDidFocusEditorText: (listener: () => void) => {
      mocks.focusListeners.push(listener);
      return { dispose: () => {} };
    },
    onDidBlurEditorText: (listener: () => void) => {
      mocks.blurListeners.push(listener);
      return { dispose: () => {} };
    }
  };
}

/** The `monaco` namespace `onMount` hands over, as far as the editor reads it. */
const fakeMonaco = {
  editor: {
    setModelMarkers: (_model: unknown, _owner: string, markers: unknown[]) =>
      mocks.markers.push(markers),
    MouseTargetType: { GUTTER_GLYPH_MARGIN: 2 },
    TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 }
  },
  MarkerSeverity: { Error: 8, Warning: 4 },
  KeyMod: { Shift: 1024, Alt: 512 },
  KeyCode: { KeyF: 36 },
  languages: {
    CompletionItemKind: {
      Field: 3,
      Variable: 4,
      Class: 5,
      Module: 8,
      EnumMember: 16,
      Keyword: 17,
      Text: 18,
      Struct: 21,
      Function: 1,
      Value: 13,
      Snippet: 27
    },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
    registerCompletionItemProvider: (
      language: string,
      provider: (typeof mocks.providers)[number]['provider']
    ) => {
      const entry = { language, provider, disposed: false };
      mocks.providers.push(entry);
      return {
        dispose: () => {
          entry.disposed = true;
        }
      };
    },
    registerHoverProvider: (
      language: string,
      provider: (typeof mocks.hovers)[number]['provider']
    ) => {
      const entry = { language, provider, disposed: false };
      mocks.hovers.push(entry);
      return {
        dispose: () => {
          entry.disposed = true;
        }
      };
    },
    registerSignatureHelpProvider: (
      language: string,
      provider: (typeof mocks.signatures)[number]['provider']
    ) => {
      const entry = { language, provider, disposed: false };
      mocks.signatures.push(entry);
      return {
        dispose: () => {
          entry.disposed = true;
        }
      };
    }
  },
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
    props: Record<string, unknown> & { onMount: (editor: unknown, monaco: unknown) => void }
  ) => {
    mocks.props.push(props);
    // biome-ignore lint/correctness/useExhaustiveDependencies: the stand-in mounts one editor, the way Monaco reads `onMount` once; tracking it would mount a second editor on a rerender.
    useEffect(() => props.onMount(fakeEditor(), fakeMonaco), []);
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

// Format's edit has its own tests (`sqlFormatEdit.client.test.ts`); here, what calls it and when.
vi.mock('@renderer/editor/sql/sqlFormatEdit', () => ({
  formatSqlInEditor: (editor: unknown, dialect: string) => mocks.format(editor, dialect)
}));

import { EDITOR_TOP_PADDING_PX } from '@renderer/editor/formatButton';
import { requestEditorFocus } from '@renderer/editor/revealStore';
import { nameEntries } from '@renderer/editor/sql/sqlCompletion';
import { SqlEditor, sqlModelPath } from '@renderer/editor/sql/sqlEditor';
import {
  clearSqlEditorState,
  clearSqlEditorStateForTests,
  onSqlOffsets,
  registerSqlEditor,
  replaceSqlText,
  revealSqlRange,
  setSqlCompletion,
  setSqlMarkers,
  setSqlStatements,
  sqlCompletion,
  sqlOffsets,
  unregisterSqlEditor
} from '@renderer/editor/sql/sqlEditorState';
import { GLYPH_LIMIT } from '@renderer/editor/sql/sqlStatementMarks';
import { STATEMENT_MARK_LIMIT } from '@shared/providers/sql/statementPick';

beforeEach(() => {
  mocks.actions.length = 0;
  mocks.focusListeners.length = 0;
  mocks.blurListeners.length = 0;
  mocks.format.mockReset();
  mocks.format.mockResolvedValue({ kind: 'formatted' });
  mocks.props.length = 0;
  mocks.edits.length = 0;
  mocks.value = 'SELECT 1';
  mocks.eol = '\n';
  mocks.focus.mockClear();
  mocks.events = createAppEvents();
  mocks.selection = { start: 0, end: 0, caret: 0 };
  mocks.cursorListeners.length = 0;
  mocks.markers.length = 0;
  mocks.bands.length = 0;
  mocks.contentListeners.length = 0;
  mocks.glyphs = [];
  mocks.spans = [];
  mocks.options.length = 0;
  mocks.mouseListeners.length = 0;
  mocks.layoutListeners.length = 0;
  mocks.width = 800;
  mocks.selected.length = 0;
  mocks.undoStops.length = 0;
  mocks.providers.length = 0;
  mocks.hovers.length = 0;
  mocks.signatures.length = 0;
  mocks.models.length = 0;
  clearSqlEditorStateForTests();
  editorRef.current = null;
});

describe('SqlEditor', () => {
  it('is a sql model of its own, with no word completion and no format on paste or type', () => {
    const onChange = vi.fn();
    render(
      <SqlEditor
        tabId="t 1"
        providerId="postgresql"
        connectionId="pg/1"
        code="SELECT 1"
        onChange={onChange}
      />
    );
    const props = mocks.props.at(-1) as {
      defaultLanguage: string;
      path: string;
      defaultValue: string;
      options: Record<string, unknown>;
      onChange(value: string | undefined): void;
    };
    expect(props.defaultLanguage).toBe('sql');
    expect(props.path).toBe('provider-query/postgresql/pg%2F1/t%201.sql');
    expect(sqlModelPath('postgresql', 'pg/1', 't 1')).toBe(props.path);
    expect(sqlModelPath('clickhouse', 'pg/1', 't 1')).toBe(
      'provider-query/clickhouse/pg%2F1/t%201.sql'
    );
    expect(props.defaultValue).toBe('SELECT 1');
    expect(props.options).toMatchObject({
      // Suggestions as the user types, from the tab's source only.
      quickSuggestions: { other: true, comments: false, strings: true },
      suggestOnTriggerCharacters: true,
      wordBasedSuggestions: 'off',
      formatOnPaste: false,
      formatOnType: false,
      readOnly: false
    });
    props.onChange('SELECT 2');
    props.onChange(undefined);
    expect(onChange.mock.calls).toEqual([['SELECT 2'], ['']]);
  });

  it("takes another window's text for its own tab only", () => {
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    const events = mocks.events as ReturnType<typeof createAppEvents>;
    events.editorCodeSync.emit({ tabId: 'other', code: 'SELECT 9' });
    events.editorCodeSync.emit({ tabId: 't1', code: 'SELECT 1' });
    expect(mocks.edits).toEqual([]);
    events.editorCodeSync.emit({ tabId: 't1', code: 'SELECT theirs' });
    expect(mocks.edits).toEqual([{ range: { startLineNumber: 1 }, text: 'SELECT theirs' }]);
  });

  it('takes the focus Browse asks for, before or after the mount, and forgets it on unmount', () => {
    requestEditorFocus('t-early');
    const { unmount } = render(
      <SqlEditor
        tabId="t-early"
        providerId="postgresql"
        connectionId="pg1"
        code=""
        onChange={() => {}}
      />
    );
    expect(mocks.focus).toHaveBeenCalledTimes(1);
    requestEditorFocus('t-early');
    expect(mocks.focus).toHaveBeenCalledTimes(2);
    unmount();
    requestEditorFocus('t-early');
    expect(mocks.focus).toHaveBeenCalledTimes(2);
  });
});

describe('SqlEditor offsets, markers and reveal', () => {
  it('reports the one range of a multi-cursor that holds text, and several of two', () => {
    mocks.selection = { start: 1, end: 1, caret: 1 };
    mocks.secondary = [{ start: 3, end: 6 }];
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    expect(sqlOffsets('t1')).toEqual({ selectionStart: 3, selectionEnd: 6, cursorOffset: 1 });
    mocks.selection = { start: 0, end: 2, caret: 2 };
    for (const listener of mocks.cursorListeners) listener();
    expect(sqlOffsets('t1')).toEqual({
      selectionStart: 0,
      selectionEnd: 2,
      cursorOffset: 2,
      several: true
    });
    mocks.secondary = [];
  });

  it('reports the selection and the caret as offsets, at the mount and on each move', () => {
    mocks.selection = { start: 1, end: 1, caret: 1 };
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    expect(sqlOffsets('t1')).toEqual({ selectionStart: 1, selectionEnd: 1, cursorOffset: 1 });
    const seen: unknown[] = [];
    const stop = onSqlOffsets('t1', (offsets) => seen.push(offsets));
    mocks.selection = { start: 2, end: 6, caret: 6 };
    for (const listener of mocks.cursorListeners) listener();
    expect(seen).toEqual([{ selectionStart: 2, selectionEnd: 6, cursorOffset: 6 }]);
    stop();
    mocks.selection = { start: 3, end: 3, caret: 3 };
    for (const listener of mocks.cursorListeners) listener();
    expect(seen).toHaveLength(1);
    expect(sqlOffsets('t1')).toEqual({ selectionStart: 3, selectionEnd: 3, cursorOffset: 3 });
  });

  it('takes the markers set before its mount and after it, at their places', () => {
    setSqlMarkers('t1', [{ startUtf16: 0, endUtf16: 6, message: 'early', severity: 'warning' }]);
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    setSqlMarkers('t1', [{ startUtf16: 7, endUtf16: 99, message: 'late', severity: 'error' }]);
    expect(mocks.markers).toEqual([
      [
        {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 7,
          message: 'early',
          severity: 4
        }
      ],
      // A place past the end of the text stops at the end.
      [
        {
          startLineNumber: 1,
          startColumn: 8,
          endLineNumber: 1,
          endColumn: 9,
          message: 'late',
          severity: 8
        }
      ]
    ]);
  });

  it('reveals a span inside the text only, and no longer after the unmount', () => {
    const { unmount } = render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    mocks.focus.mockClear();
    expect(revealSqlRange('t1', 7, 8)).toBe(true);
    // The place is selected and the editor takes the focus.
    expect(mocks.focus).toHaveBeenCalledTimes(1);
    expect(mocks.selected).toEqual([
      { startLineNumber: 1, startColumn: 8, endLineNumber: 1, endColumn: 9 }
    ]);
    expect(revealSqlRange('t1', 7, 9)).toBe(false);
    expect(revealSqlRange('other', 0, 1)).toBe(false);
    unmount();
    expect(revealSqlRange('t1', 0, 1)).toBe(false);
  });

  it('a closed tab forgets its offsets and markers', () => {
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    setSqlMarkers('t1', [{ startUtf16: 0, endUtf16: 1, message: 'm', severity: 'error' }]);
    clearSqlEditorState('t1');
    expect(sqlOffsets('t1')).toBeUndefined();
    mocks.markers.length = 0;
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    expect(mocks.markers).toEqual([]);
  });
});

describe('the SQL editor store', () => {
  it('a moved tab mounts before it unmounts; the late unmount keeps the new editor', () => {
    const reveal = vi.fn(() => true);
    const older = {
      setMarkers: vi.fn(),
      setStatements: vi.fn(),
      reveal: vi.fn(() => true),
      applyEdits: vi.fn(() => false)
    };
    const newer = {
      setMarkers: vi.fn(),
      setStatements: vi.fn(),
      reveal,
      applyEdits: vi.fn(() => false)
    };
    registerSqlEditor('t1', older);
    registerSqlEditor('t1', newer);
    unregisterSqlEditor('t1', older);
    expect(revealSqlRange('t1', 0, 1)).toBe(true);
    expect(reveal).toHaveBeenCalledWith(0, 1);
    unregisterSqlEditor('t1', newer);
    expect(revealSqlRange('t1', 0, 1)).toBe(false);
  });
});

describe('SqlEditor completion', () => {
  it('registers one sql provider that answers from the tab source for its own model only', () => {
    mocks.value = 'SELECT * FROM ord';
    setSqlCompletion('t1', {
      entries: nameEntries('relation', [
        { name: 'orders', detail: 'table' },
        { name: 'Order Lines' }
      ]),
      incomplete: true
    });
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={mocks.value}
        onChange={() => {}}
      />
    );
    expect(mocks.providers).toHaveLength(1);
    const { language, provider } = mocks.providers[0]!;
    expect(language).toBe('sql');
    const answer = provider.provideCompletionItems(mocks.models[0], { lineNumber: 1, column: 18 });
    expect(answer.incomplete).toBe(true);
    expect(answer.suggestions).toEqual([
      expect.objectContaining({
        label: 'Order Lines',
        insertText: '"Order Lines"',
        kind: 5,
        sortText: '000',
        range: { startLineNumber: 1, endLineNumber: 1, startColumn: 15, endColumn: 18 }
      }),
      expect.objectContaining({ label: 'orders', insertText: 'orders', detail: 'table' }),
      // A table function whose name holds the word, after the prefix matches.
      expect.objectContaining({ label: 'jsonb_to_recordset', kind: 1 }),
      // The list leaves names out: the last entry says so, and taking it keeps `ord`.
      expect.objectContaining({
        label: 'More names are not loaded',
        kind: 18,
        insertText: 'ord',
        filterText: 'ord',
        sortText: '999'
      })
    ]);
    // Another editor's model gets nothing from this provider.
    expect(provider.provideCompletionItems({}, { lineNumber: 1, column: 1 })).toEqual({
      suggestions: []
    });
  });

  it('offers the keywords alone before the controller gives a source', () => {
    mocks.value = 'SEL';
    render(
      <SqlEditor
        tabId="t2"
        providerId="postgresql"
        connectionId="pg1"
        code="SEL"
        onChange={() => {}}
      />
    );
    const answer = mocks.providers[0]!.provider.provideCompletionItems(mocks.models[0], {
      lineNumber: 1,
      column: 4
    });
    expect(answer.suggestions.map((item) => item['label'])).toEqual(['SELECT']);
  });

  it('loads the named relations on mount and 300 ms after the last edit; none after unmount', () => {
    vi.useFakeTimers();
    try {
      mocks.value = 'SELECT * FROM orders o JOIN sales.items i ON true';
      const load = vi.fn();
      setSqlCompletion('t1', { entries: [], incomplete: false, load });
      const { unmount } = render(
        <SqlEditor
          tabId="t1"
          providerId="postgresql"
          connectionId="pg1"
          code={mocks.value}
          onChange={() => {}}
        />
      );
      expect(load).toHaveBeenCalledWith([{ name: 'orders' }, { schema: 'sales', name: 'items' }]);
      mocks.value = 'SELECT * FROM customers';
      for (const listener of mocks.contentListeners) listener();
      vi.advanceTimersByTime(299);
      expect(load).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(load).toHaveBeenLastCalledWith([{ name: 'customers' }]);
      // An edit just before the unmount loads nothing after it.
      for (const listener of mocks.contentListeners) listener();
      unmount();
      vi.advanceTimersByTime(400);
      expect(load).toHaveBeenCalledTimes(2);
      // `.` lists a relation's columns; `'` an enum's values.
      const provider = mocks.providers[0]?.provider as unknown as
        | { triggerCharacters: string[] }
        | undefined;
      expect(provider?.triggerCharacters).toEqual(['.', "'"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('disposes its provider when it unmounts: a close, a detach, a suspended tab', () => {
    const { unmount } = render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code="SELECT 1"
        onChange={() => {}}
      />
    );
    expect(mocks.providers[0]?.disposed).toBe(false);
    unmount();
    expect(mocks.providers[0]?.disposed).toBe(true);
  });

  it('registers a hover and a signature help, each for its own model, and disposes both', () => {
    mocks.value = 'SELECT lower(email) FROM customers';
    setSqlCompletion('t1', {
      entries: [],
      incomplete: false,
      columnsOf: (ref) =>
        ref.name === 'customers'
          ? [{ name: 'email', type: 'text', comment: 'Work mail.' }]
          : undefined
    });
    const { unmount } = render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={mocks.value}
        onChange={() => {}}
      />
    );
    expect(mocks.hovers.map((h) => h.language)).toEqual(['sql']);
    expect(mocks.signatures.map((s) => s.language)).toEqual(['sql']);
    const hover = mocks.hovers[0]!.provider;
    // On `email`, offset 14: its type and its comment, over the word's range.
    const shown = hover.provideHover(mocks.models[0], at(14));
    expect(shown?.contents.map((line) => line.value)).toEqual([
      '`customers.email`: `text`',
      'Work mail\\.'
    ]);
    expect(shown?.range).toMatchObject({ startColumn: 14, endColumn: 19 });
    // Another editor's model gets nothing.
    expect(hover.provideHover({}, at(14))).toBeNull();
    const signature = mocks.signatures[0]!.provider;
    expect(signature.signatureHelpTriggerCharacters).toEqual(['(', ',']);
    const help = signature.provideSignatureHelp(mocks.models[0], at(13));
    expect(help?.value.activeParameter).toBe(0);
    expect(help?.value.signatures[0]?.label).toMatch(/^lower\(/);
    expect(signature.provideSignatureHelp({}, at(13))).toBeNull();
    unmount();
    expect(mocks.hovers[0]?.disposed).toBe(true);
    expect(mocks.signatures[0]?.disposed).toBe(true);
  });

  it('a closed tab forgets its source', () => {
    setSqlCompletion('t1', {
      entries: nameEntries('schema', [{ name: 'sales' }]),
      incomplete: false
    });
    clearSqlEditorState('t1');
    expect(sqlCompletion('t1').entries.some((entry) => entry.label === 'sales')).toBe(false);
  });
});

describe('SqlEditor completion inside a typed quote', () => {
  it('replaces the quotes Monaco closed, inserts the name quoted, and leaves keywords out', () => {
    mocks.value = 'SELECT * FROM "Ord"';
    setSqlCompletion('t1', {
      entries: [
        ...nameEntries('relation', [{ name: 'Order Lines' }, { name: 'orders' }]),
        { label: 'ORDER', insertText: 'ORDER', kind: 'keyword' }
      ],
      incomplete: false
    });
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={mocks.value}
        onChange={() => {}}
      />
    );
    const answer = mocks.providers[0]!.provider.provideCompletionItems(mocks.models[0], {
      lineNumber: 1,
      column: 19
    });
    expect(answer.suggestions).toEqual([
      expect.objectContaining({
        label: 'Order Lines',
        insertText: '"Order Lines"',
        filterText: '"Order Lines',
        range: { startLineNumber: 1, endLineNumber: 1, startColumn: 15, endColumn: 20 }
      }),
      expect.objectContaining({ label: 'orders', insertText: '"orders"' })
    ]);
  });

  describe("an enum's values inside a string", () => {
    const enumSource = (options: { loaded?: boolean } = {}) => ({
      entries: [{ label: 'SELECT', insertText: 'SELECT', kind: 'keyword' as const }],
      incomplete: false,
      columnsOf: () =>
        options.loaded === false
          ? undefined
          : [
              { name: 'id', type: 'integer' },
              { name: 'status', type: 'order_status', values: ['pending', "it's", 'delivered'] }
            ],
      load: vi.fn()
    });
    const mount = () =>
      render(
        <SqlEditor
          tabId="t1"
          providerId="postgresql"
          connectionId="pg1"
          code={mocks.value}
          onChange={() => {}}
        />
      );

    it("lists only the labels, in order, over the inside of the quotes, with ' doubled", () => {
      mocks.value = "SELECT * FROM orders WHERE status = 'del'";
      setSqlCompletion('t1', enumSource());
      mount();
      const answer = mocks.providers[0]!.provider.provideCompletionItems(mocks.models[0], at(40));
      expect(answer.suggestions.map((item) => item['insertText'])).toEqual([
        'pending',
        "it''s",
        'delivered'
      ]);
      expect(answer.suggestions[1]).toMatchObject({
        label: "it's",
        kind: 16,
        filterText: "it's",
        range: { startLineNumber: 1, startColumn: 38, endLineNumber: 1, endColumn: 41 }
      });
    });

    it('lists nothing in a string with no enum column, after a closing quote, or when turned off', () => {
      mocks.value = "SELECT * FROM orders WHERE note = 'x'";
      setSqlCompletion('t1', enumSource());
      mount();
      const provider = mocks.providers[0]!.provider;
      expect(provider.provideCompletionItems(mocks.models[0], at(36)).suggestions).toEqual([]);
      // The quote that closes the string triggers the provider too.
      expect(
        provider.provideCompletionItems(mocks.models[0], at(37), { triggerCharacter: "'" })
          .suggestions
      ).toEqual([]);
    });

    it('asks the loader and stays incomplete while the columns load', () => {
      mocks.value = "SELECT * FROM orders WHERE status = ''";
      const source = enumSource({ loaded: false });
      setSqlCompletion('t1', source);
      mount();
      const answer = mocks.providers[0]!.provider.provideCompletionItems(mocks.models[0], at(37));
      expect(answer).toEqual({ incomplete: true, suggestions: [] });
      expect(source.load).toHaveBeenCalledWith([{ name: 'orders' }]);
    });
  });

  it('filters a ClickHouse name by the typed backtick, as Monaco filters', () => {
    mocks.value = 'SELECT * FROM `Ord`';
    setSqlCompletion('t1', {
      entries: nameEntries('relation', [{ name: 'Order Lines' }, { name: 'orders' }]),
      incomplete: false,
      quote: '`'
    });
    render(
      <SqlEditor
        tabId="t1"
        providerId="clickhouse"
        connectionId="ch1"
        code={mocks.value}
        onChange={() => {}}
      />
    );
    const answer = mocks.providers[0]!.provider.provideCompletionItems(mocks.models[0], {
      lineNumber: 1,
      column: 19
    });
    expect(answer.suggestions[0]).toMatchObject({
      label: 'Order Lines',
      insertText: '`Order Lines`',
      filterText: '`Order Lines'
    });
    // Monaco keeps an entry whose filter text starts with the typed text.
    const typed = '`Ord';
    for (const suggestion of answer.suggestions) {
      expect(String(suggestion['filterText']).toLowerCase().startsWith(typed.toLowerCase())).toBe(
        true
      );
    }
  });
});

describe('the band under the statement Run takes', () => {
  const TWO = [
    { startUtf16: 0, endUtf16: 8, allowed: true, semicolon: true },
    { startUtf16: 10, endUtf16: 18, allowed: true, semicolon: true }
  ];
  const mount = () =>
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={mocks.value}
        onChange={() => {}}
      />
    );
  const lastBand = () => mocks.bands.at(-1) as { range: Record<string, number> }[] | undefined;

  it('marks the statement at the caret with two statements; the caret moves the band', () => {
    mocks.value = 'SELECT 1; SELECT 2;';
    mocks.selection = { start: 12, end: 12, caret: 12 };
    mount();
    setSqlStatements('t1', TWO);
    expect(lastBand()?.[0]?.range).toMatchObject({ startColumn: 11, endColumn: 19 });
    // Just after the first statement's semicolon: the first one.
    mocks.selection = { start: 9, end: 9, caret: 9 };
    for (const listener of mocks.cursorListeners) listener();
    expect(lastBand()?.[0]?.range).toMatchObject({ startColumn: 1, endColumn: 9 });
  });

  it('marks nothing with one statement, with a selection, or after an edit', () => {
    mocks.value = 'SELECT 1; SELECT 2;';
    mocks.selection = { start: 12, end: 12, caret: 12 };
    mount();
    setSqlStatements('t1', TWO.slice(0, 1));
    expect(lastBand()).toEqual([]);
    setSqlStatements('t1', TWO);
    expect(lastBand()).toHaveLength(1);
    mocks.selection = { start: 10, end: 14, caret: 14 };
    for (const listener of mocks.cursorListeners) listener();
    expect(lastBand()).toEqual([]);
    mocks.selection = { start: 12, end: 12, caret: 12 };
    for (const listener of mocks.cursorListeners) listener();
    expect(lastBand()).toHaveLength(1);
    // An edit hides it until the next analysis gives the statements of the new text.
    for (const listener of mocks.contentListeners) listener();
    expect(lastBand()).toEqual([]);
  });

  it('a new editor of the tab takes the statements set before its mount', () => {
    mocks.value = 'SELECT 1; SELECT 2;';
    mocks.selection = { start: 0, end: 0, caret: 0 };
    setSqlStatements('t1', TWO);
    mount();
    expect(lastBand()?.[0]?.range).toMatchObject({ startColumn: 1, endColumn: 9 });
  });

  it('marks nothing above STATEMENT_MARK_LIMIT statements', () => {
    const list = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        startUtf16: i,
        endUtf16: i + 1,
        allowed: true,
        semicolon: false
      }));
    mocks.value = 'x'.repeat(STATEMENT_MARK_LIMIT + 1);
    mocks.selection = { start: 0, end: 0, caret: 0 };
    mount();
    setSqlStatements('t1', list(STATEMENT_MARK_LIMIT));
    expect(lastBand()).toHaveLength(1);
    setSqlStatements('t1', list(STATEMENT_MARK_LIMIT + 1));
    expect(lastBand()).toEqual([]);
  });
});

describe('the mount with mixed line ends', () => {
  const mount = (code: string, onChange: (text: string) => void, readOnly?: boolean) =>
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={code}
        onChange={onChange}
        readOnly={readOnly}
      />
    );

  it("sends the model's text when Monaco made the line ends one, so the offsets agree", () => {
    const onChange = vi.fn();
    mocks.value = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
    mount('SELECT 1;\r\nSELECT 2;\nSELECT 3;', onChange);
    expect(onChange.mock.calls).toEqual([['SELECT 1;\nSELECT 2;\nSELECT 3;']]);
  });

  it('sends nothing for the same text, another text, or a read-only editor', () => {
    const onChange = vi.fn();
    mocks.value = 'SELECT 1;\r\nSELECT 2;';
    mocks.eol = '\r\n';
    mount('SELECT 1;\r\nSELECT 2;', onChange);
    // A model kept from an earlier mount: its text is not the code's with other line ends.
    mocks.value = 'SELECT 9;\nSELECT 2;';
    mocks.eol = '\n';
    mount('SELECT 1;\r\nSELECT 2;', onChange);
    mocks.value = 'SELECT 1;\nSELECT 2;';
    mount('SELECT 1;\r\nSELECT 2;\r', onChange);
    mount('SELECT 1;\rSELECT 2;', onChange, true);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('the Run buttons in the margin', () => {
  const TWO = [
    { startUtf16: 0, endUtf16: 8, allowed: true, semicolon: true },
    { startUtf16: 10, endUtf16: 18, allowed: true, semicolon: true }
  ];
  const ran: [number, number][] = [];
  const mount = () =>
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={mocks.value}
        onChange={() => {}}
        onRunRange={(start, end) => ran.push([start, end])}
        runHint="Run this statement (Ctrl+Enter runs the statement at the cursor)"
      />
    );
  const click = (type: number, lineNumber = 1) => {
    const preventDefault = vi.fn();
    for (const listener of mocks.mouseListeners) {
      listener({ target: { type, position: { lineNumber } }, event: { preventDefault } });
    }
    return preventDefault;
  };
  const margins = () =>
    mocks.options
      .filter((o) => 'glyphMargin' in o)
      .map((o) => (o as { glyphMargin?: boolean }).glyphMargin);

  it('a button runs its statement from the range Monaco tracks; one button a line (SD-M)', () => {
    ran.length = 0;
    mocks.value = 'SELECT 1; SELECT 2;';
    mount();
    setSqlStatements('t1', TWO);
    expect(margins()).toEqual([true]);
    // The numbers keep 3 digits of room beside the margin.
    expect(mocks.options.find((o) => 'glyphMargin' in o)).toMatchObject({ lineNumbersMinChars: 3 });
    // Both statements start on the fake's one line: one button, for the first.
    expect(mocks.glyphs).toHaveLength(1);
    expect(mocks.glyphs[0]?.options).toMatchObject({
      glyphMarginClassName: 'sql-run-glyph',
      glyphMarginHoverMessage: {
        value: 'Run this statement (Ctrl+Enter runs the statement at the cursor)'
      }
    });
    const prevented = click(2);
    expect(ran).toEqual([[0, 8]]);
    expect(prevented).toHaveBeenCalled();
    // A click elsewhere runs nothing.
    click(6);
    expect(ran).toHaveLength(1);
  });

  it('no buttons with one statement or none that runs; a parse error keeps them; null clears', () => {
    mocks.value = 'SELECT 1; SELECT 2;';
    mount();
    setSqlStatements('t1', TWO.slice(0, 1));
    expect(mocks.glyphs).toEqual([]);
    expect(margins()).toEqual([]);
    setSqlStatements(
      't1',
      TWO.map((statement) => ({ ...statement, allowed: false }))
    );
    expect(mocks.glyphs).toEqual([]);
    setSqlStatements('t1', TWO);
    expect(mocks.glyphs).toHaveLength(1);
    // A parse error while typing: the buttons and the margin stay (no flicker).
    setSqlStatements('t1', []);
    expect(mocks.glyphs).toHaveLength(1);
    expect(margins()).toEqual([true]);
    setSqlStatements('t1', null);
    expect(mocks.glyphs).toEqual([]);
    expect(margins()).toEqual([true, false]);
  });

  it('a narrow editor has no margin; a wider one has it again', () => {
    mocks.value = 'SELECT 1; SELECT 2;';
    mount();
    setSqlStatements('t1', TWO);
    for (const listener of mocks.layoutListeners) listener({ width: 200 });
    expect(mocks.glyphs).toEqual([]);
    for (const listener of mocks.layoutListeners) listener({ width: 600 });
    expect(mocks.glyphs).toHaveLength(1);
    expect(margins()).toEqual([true, false, true]);
  });

  it('GLYPH_LIMIT runnable statements have buttons; one more has none', () => {
    const list = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        startUtf16: i,
        endUtf16: i + 1,
        allowed: true,
        semicolon: false
      }));
    mocks.value = 'x'.repeat(GLYPH_LIMIT + 1);
    mount();
    // The fake has one line, so the statements share one button.
    setSqlStatements('t1', list(GLYPH_LIMIT));
    expect(mocks.glyphs).toHaveLength(1);
    setSqlStatements('t1', list(GLYPH_LIMIT + 1));
    expect(mocks.glyphs).toEqual([]);
    expect(margins()).toEqual([true, false]);
    // A statement that does not run does not count.
    setSqlStatements('t1', [...list(GLYPH_LIMIT), { ...list(1)[0]!, allowed: false }]);
    expect(mocks.glyphs).toHaveLength(1);
  });

  it('an editor that mounts narrow shows no buttons until it is wide', () => {
    mocks.value = 'SELECT 1; SELECT 2;';
    mocks.width = 200;
    mount();
    setSqlStatements('t1', TWO);
    expect(mocks.glyphs).toEqual([]);
    for (const listener of mocks.layoutListeners) listener({ width: 600 });
    expect(mocks.glyphs).toHaveLength(1);
  });
});

describe('replaceSqlText', () => {
  it('replaces the spans as one undo step, only while the text it read is there', () => {
    mocks.value = 'SELECT a FROM t ORDER BY a';
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg1"
        code={mocks.value}
        onChange={() => {}}
      />
    );
    const before = mocks.edits.length;
    // The text moved: nothing changes.
    expect(
      replaceSqlText('t1', [{ start: 15, end: 15, text: " WHERE a = 'x'" }], {
        start: 0,
        text: 'SELECT b'
      })
    ).toBe(false);
    expect(mocks.edits.length).toBe(before);
    expect(
      replaceSqlText('t1', [{ start: 15, end: 15, text: " WHERE a = 'x'" }], {
        start: 0,
        text: 'SELECT a FROM t'
      })
    ).toBe(true);
    expect(mocks.edits.slice(before)).toEqual([
      expect.objectContaining({ text: " WHERE a = 'x'", forceMoveMarkers: true })
    ]);
    // One stop before and one after the edit: one Ctrl+Z takes it back.
    expect(mocks.undoStops).toEqual([before, before + 1]);
    // No editor of the tab in this window.
    expect(replaceSqlText('other', [], { start: 0, text: '' })).toBe(false);
  });
});

describe('Format in a SQL draft', () => {
  const mount = (props: Partial<React.ComponentProps<typeof SqlEditor>> = {}) =>
    render(
      <SqlEditor
        tabId="t1"
        providerId="postgresql"
        connectionId="pg"
        code="select 1"
        onChange={() => {}}
        {...props}
      />
    );
  const emitFormat = (tabId: string) =>
    act(async () => {
      (mocks.events as ReturnType<typeof createAppEvents>).editorFormatCode.emit({ tabId });
    });

  it("formats on the command's event for its own tab only, in the draft's dialect", async () => {
    mount({ providerId: 'clickhouse' });
    await emitFormat('t2');
    expect(mocks.format).not.toHaveBeenCalled();
    await emitFormat('t1');
    expect(mocks.format).toHaveBeenCalledTimes(1);
    expect(mocks.format.mock.calls[0]?.[1]).toBe('clickhouse');
  });

  it("formats a SQLite draft in SQLite's dialect", async () => {
    mount({ providerId: 'sqlite' });
    await emitFormat('t1');
    expect(mocks.format.mock.calls[0]?.[1]).toBe('sqlite');
  });

  it('adds the Shift+Alt+F action with its own ID, which formats as PostgreSQL', async () => {
    mount();
    const action = mocks.actions.find((a) => a.id === 'monghoul.formatSql');
    expect(action?.keybindings).toEqual([1024 | 512 | 36]);
    await act(async () => action?.run());
    expect(mocks.format.mock.calls[0]?.[1]).toBe('postgresql');
  });

  it('says why a format failed; a formatted or unchanged text says nothing', async () => {
    const onFormatError = vi.fn();
    mount({ onFormatError });
    await emitFormat('t1');
    mocks.format.mockResolvedValueOnce({ kind: 'unchanged' });
    await emitFormat('t1');
    expect(onFormatError).not.toHaveBeenCalled();
    mocks.format.mockResolvedValueOnce({ kind: 'failed', failure: 'parse', detail: 'Parse error' });
    await emitFormat('t1');
    expect(onFormatError).toHaveBeenCalledWith('parse', 'Parse error');
  });

  it('runs one format at a time, and none in a read-only editor', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.format.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    mount();
    await emitFormat('t1');
    await emitFormat('t1');
    expect(mocks.format).toHaveBeenCalledTimes(1);
    await act(async () => finish({ kind: 'formatted' }));
    await emitFormat('t1');
    expect(mocks.format).toHaveBeenCalledTimes(2);

    mocks.format.mockClear();
    mount({ tabId: 't9', readOnly: true });
    await emitFormat('t9');
    expect(mocks.format).not.toHaveBeenCalled();
  });

  it("shows MongoDB's Format button with no focus too, and brighter with it; a click formats", async () => {
    mount();
    const button = screen.getByRole('button', { name: /^Format code/ });
    expect(button.dataset['focused']).toBe('false');
    await act(async () => fireEvent.mouseDown(button));
    expect(mocks.format).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(button));
    expect(mocks.format).toHaveBeenCalledTimes(1);
    act(() => mocks.focusListeners.at(-1)?.());
    expect(screen.getByRole('button', { name: /^Format code/ }).dataset['focused']).toBe('true');
    act(() => mocks.blurListeners.at(-1)?.());
    expect(screen.getByRole('button', { name: /^Format code/ }).dataset['focused']).toBe('false');
  });

  it('keeps an empty row above line 1 for the button, so no code sits under it', () => {
    mount();
    const options = mocks.props.at(-1)?.['options'] as { padding?: { top?: number } };
    expect(options.padding?.top).toBe(EDITOR_TOP_PADDING_PX);
    mount({ tabId: 't8', readOnly: true });
    const readOnly = mocks.props.at(-1)?.['options'] as { padding?: { top?: number } };
    expect(readOnly.padding).toBeUndefined();
  });

  it('shows no Format button in a read-only editor, with the focus too', () => {
    mount({ readOnly: true });
    act(() => mocks.focusListeners.at(-1)?.());
    expect(screen.queryByRole('button', { name: /^Format code/ })).toBeNull();
  });
});
