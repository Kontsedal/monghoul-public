import MonacoEditor from '@monaco-editor/react';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import type { FormatDialect, FormatSqlFailure } from '@shared/providers/sql/formatSql';
import { useEffect, useRef, useState } from 'react';
import { reportContentHeight } from '../contentHeight';
import { EDITOR_TOP_PADDING_PX, FormatButton } from '../formatButton';
import { registerEditorFocuser, unregisterEditorFocuser } from '../revealStore';
import { useMonacoEditor } from '../useMonacoEditor';
import { registerSqlCompletion } from './sqlCompletionProvider';
import {
  editorOffsetsOf,
  registerSqlEditor,
  reportSqlOffsets,
  type SqlEditorHandle,
  sqlCompletion,
  unregisterSqlEditor
} from './sqlEditorState';
import { formatSqlInEditor } from './sqlFormatEdit';
import { registerSqlHover, registerSqlSignatureHelp } from './sqlHoverProvider';
import { namedRelations } from './sqlScope';
import { createStatementMarks, type StatementMarks } from './sqlStatementMarks';

/**
 * The SQL editor of a SQL draft. Monaco's `sql` language colours it. The model path names the
 * provider, connection and tab, so drafts never share a model and the MongoDB editor's providers
 * (keyed by `typescript`) never reach it. Theme and fonts come from `useMonacoEditor`.
 *
 * Format is MongoDB's command (the `editorFormatCode` event, Shift+Alt+F, the floating button): it
 * formats the selection or the whole text (`sqlFormatEdit.ts`) and reports failure through
 * `onFormatError`. Not a Monaco formatting provider, which would be global to every draft.
 * Completion, hover and signature help are one provider per editor (`sqlCompletionProvider.ts`,
 * `sqlHoverProvider.ts`), answering only for its own model and disposed with the editor.
 *
 * Uncontrolled: `code` seeds the model once, `onChange` reports edits, `editorCodeSync` replaces
 * the text. Selection and caret are reported as UTF-16 offsets through `sqlEditorState.ts`, which
 * also brings the analysis markers and the error reveal; `sqlStatementMarks.ts` marks the statement
 * Run takes.
 */
export interface SqlEditorProps {
  tabId: string;
  /** The draft's engine: it names the model and the analysis markers. */
  providerId: string;
  connectionId: string;
  code: string;
  onChange(code: string): void;
  readOnly?: boolean;
  /** A margin button's click: run that statement. */
  onRunRange?(startUtf16: number, endUtf16: number): void;
  /** The margin button's hover text, with the user's Run key. */
  runHint?: string;
  /** The content height after the first layout, so the tab fits the editor to its code. */
  onContentHeight?(contentPx: number, lineHeightPx: number): void;
  /** Format could not change the text: the controller says why. */
  onFormatError?(failure: FormatSqlFailure, detail: string): void;
}

/** The model path of a draft: `provider-query/<providerId>/<connectionId>/<tabId>.sql`. */
export function sqlModelPath(providerId: string, connectionId: string, tabId: string): string {
  return `provider-query/${encodeURIComponent(providerId)}/${encodeURIComponent(connectionId)}/${encodeURIComponent(tabId)}.sql`;
}

/** The owner of the analysis markers, for every SQL engine. */
const SQL_MARKER_OWNER = 'sql-analysis';

/**
 * Monaco keeps one line end in a model, so a saved text with mixed line ends reads differently
 * there. Each offset of the analysis, the band and the margin buttons then sits off until the first
 * edit. So the model's text goes to the controller at the mount, as an
 * edit sends it. Only a text that differs in its line ends goes: a model kept from an earlier mount
 * can hold another text, and the controller's text stays there.
 */
function reportNormalizedLineEnds(
  model: { getValue(): string; getEOL(): string } | null,
  code: string,
  readOnly: boolean | undefined,
  report: (text: string) => void
): void {
  if (!model || readOnly) return;
  const text = model.getValue();
  if (text !== code && code.replace(/\r\n|\r|\n/g, model.getEOL()) === text) report(text);
}

export function SqlEditor({
  tabId,
  providerId,
  connectionId,
  code,
  onChange,
  readOnly,
  onRunRange,
  runHint,
  onContentHeight,
  onFormatError
}: SqlEditorProps) {
  const events = useAppEvents();
  const { editorRef, themeId, fontOptions, beforeMount, onMount } = useMonacoEditor();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onRunRangeRef = useRef(onRunRange);
  onRunRangeRef.current = onRunRange;
  const onFormatErrorRef = useRef(onFormatError);
  onFormatErrorRef.current = onFormatError;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  // Format reads each engine in its own dialect: SQLite's quotes and parameters.
  const dialect: FormatDialect =
    providerId === 'clickhouse' || providerId === 'sqlite' ? providerId : 'postgresql';
  const dialectRef = useRef(dialect);
  dialectRef.current = dialect;

  // Format: one at a time; the button is brighter while the editor has the focus.
  const [focused, setFocused] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const formattingRef = useRef(false);
  const rangeOfRef = useRef<((start: number, end: number) => unknown) | null>(null);
  const formatNow = async () => {
    const editor = editorRef.current;
    const rangeOf = rangeOfRef.current;
    if (!editor || !rangeOf || readOnlyRef.current || formattingRef.current) return;
    formattingRef.current = true;
    setFormatting(true);
    try {
      const outcome = await formatSqlInEditor(editor, dialectRef.current, rangeOf);
      if (outcome.kind === 'failed') onFormatErrorRef.current?.(outcome.failure, outcome.detail);
    } finally {
      formattingRef.current = false;
      setFormatting(false);
    }
  };
  const formatRef = useRef(formatNow);
  formatRef.current = formatNow;
  useEffect(
    () =>
      events.editorFormatCode.on(({ tabId: id }) => {
        if (id === tabId) void formatRef.current();
      }),
    [events, tabId]
  );

  // Browse asks for the focus, sometimes before a new tab's editor exists. The editor
  // registers when it mounts and clears its own entry when it goes.
  const focusRef = useRef<(() => void) | null>(null);
  const handleRef = useRef<SqlEditorHandle | null>(null);
  /** The completion, hover and signature help providers of this model. */
  const providersRef = useRef<Array<{ dispose(): void }>>([]);
  const marksRef = useRef<StatementMarks | null>(null);
  /** The pending load of the named relations' columns, 300 ms after the last edit. */
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (loadTimerRef.current) clearTimeout(loadTimerRef.current);
      if (focusRef.current) unregisterEditorFocuser(tabId, focusRef.current);
      if (handleRef.current) unregisterSqlEditor(tabId, handleRef.current);
      for (const provider of providersRef.current) provider.dispose();
      providersRef.current = [];
      marksRef.current?.dispose();
      marksRef.current = null;
    },
    [tabId]
  );

  // The margin button names the user's Run key, which can change while the editor lives.
  useEffect(() => {
    if (runHint) marksRef.current?.setHint(runHint);
  }, [runHint]);

  // Another window's request, a Reload saved version: the controller pushes the text.
  useEffect(
    () =>
      events.editorCodeSync.on(({ tabId: id, code: next }) => {
        if (id !== tabId) return;
        const model = editorRef.current?.getModel();
        if (!editorRef.current || !model || model.getValue() === next) return;
        editorRef.current.executeEdits('external-sync', [
          { range: model.getFullModelRange(), text: next }
        ]);
      }),
    [events, tabId, editorRef]
  );

  return (
    <div className="relative h-full" data-testid="sql-editor">
      <MonacoEditor
        height="100%"
        defaultLanguage="sql"
        path={sqlModelPath(providerId, connectionId, tabId)}
        theme={themeId}
        defaultValue={code}
        onChange={(value) => onChangeRef.current(value ?? '')}
        beforeMount={beforeMount}
        onMount={(editor, monaco) => {
          onMount(editor);
          reportContentHeight(editor, onContentHeight);
          rangeOfRef.current = (start, end) => {
            const model = editor.getModel();
            const from = model?.getPositionAt(start);
            const to = model?.getPositionAt(end);
            return from && to
              ? new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column)
              : null;
          };
          // Format: Ctrl+S is the rebindable global command; Shift+Alt+F stays Monaco's.
          editor.addAction({
            id: 'monghoul.formatSql',
            label: 'Format Code',
            keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
            contextMenuGroupId: 'modification',
            run: () => {
              void formatRef.current();
            }
          });
          editor.onDidFocusEditorText(() => setFocused(true));
          editor.onDidBlurEditorText(() => setFocused(false));
          // An ask that came before the mount (a new tab from Browse) runs now.
          const focus = () => editor.focus();
          focusRef.current = focus;
          registerEditorFocuser(tabId, focus);
          // The band under the statement Run takes: it follows the caret, and an edit hides
          // it until the next analysis gives the statements of the new text (SD-C).
          marksRef.current?.dispose();
          const marks = createStatementMarks(editor, monaco, (start, end) =>
            onRunRangeRef.current?.(start, end)
          );
          marksRef.current = marks;
          if (runHint) marks.setHint(runHint);
          editor.onDidChangeModelContent(() => marks.edited());
          // The columns of every relation the text names load before they are asked for, once
          // each, 300 ms after the last edit. Nothing reads the server per keystroke.
          const loadNamed = () => {
            const source = sqlCompletion(tabId);
            source.load?.(
              namedRelations(editor.getValue(), source.quote === '`' ? 'clickhouse' : 'postgresql')
            );
          };
          loadNamed();
          editor.onDidChangeModelContent(() => {
            if (loadTimerRef.current) clearTimeout(loadTimerRef.current);
            loadTimerRef.current = setTimeout(loadNamed, 300);
          });
          // Monaco's offsets count UTF-16 code units, as the sidecar's analysis does.
          const report = () => {
            marks.refresh();
            const model = editor.getModel();
            const selections = editor.getSelections();
            const caret = editor.getPosition();
            if (!model || !selections || !caret) return;
            // A multi-cursor with text in several ranges reports `several`.
            const offsets = editorOffsetsOf(model, selections, caret);
            if (offsets) reportSqlOffsets(tabId, offsets);
          };
          editor.onDidChangeCursorSelection(report);
          report();
          const handle: SqlEditorHandle = {
            setStatements: (statements) => marks.setStatements(statements),
            setMarkers(markers) {
              const model = editor.getModel();
              if (!model) return;
              const length = model.getValueLength();
              monaco.editor.setModelMarkers(
                model,
                SQL_MARKER_OWNER,
                markers.map((marker) => {
                  const start = model.getPositionAt(Math.min(marker.startUtf16, length));
                  const end = model.getPositionAt(Math.min(marker.endUtf16, length));
                  return {
                    startLineNumber: start.lineNumber,
                    startColumn: start.column,
                    endLineNumber: end.lineNumber,
                    endColumn: end.column,
                    message: marker.message,
                    severity:
                      marker.severity === 'error'
                        ? monaco.MarkerSeverity.Error
                        : monaco.MarkerSeverity.Warning
                  };
                })
              );
            },
            reveal(startUtf16, endUtf16) {
              const model = editor.getModel();
              if (!model || endUtf16 > model.getValueLength() || startUtf16 > endUtf16) {
                return false;
              }
              const start = model.getPositionAt(startUtf16);
              const end = model.getPositionAt(endUtf16);
              const range = new monaco.Range(
                start.lineNumber,
                start.column,
                end.lineNumber,
                end.column
              );
              editor.setSelection(range);
              editor.revealRangeInCenterIfOutsideViewport(range);
              editor.focus();
              return true;
            },
            // Click-to-filter's change: one undo step, only on the text it read.
            applyEdits(edits, expected) {
              const model = editor.getModel();
              if (!model) return false;
              const value = model.getValue();
              const end = expected.start + expected.text.length;
              if (value.slice(expected.start, end) !== expected.text) return false;
              const rangeOf = (start: number, finish: number) => {
                const from = model.getPositionAt(start);
                const to = model.getPositionAt(finish);
                return new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
              };
              editor.pushUndoStop();
              editor.executeEdits(
                'sql-filter',
                edits.map((change) => ({
                  range: rangeOf(change.start, change.end),
                  text: change.text,
                  forceMoveMarkers: true
                }))
              );
              editor.pushUndoStop();
              return true;
            }
          };
          handleRef.current = handle;
          registerSqlEditor(tabId, handle);
          // The completion provider of this model, its hover and its signature help.
          for (const provider of providersRef.current) provider.dispose();
          providersRef.current = [
            registerSqlCompletion(monaco, editor, tabId),
            registerSqlHover(monaco, editor, tabId),
            registerSqlSignatureHelp(monaco, editor, tabId)
          ];
          reportNormalizedLineEnds(editor.getModel(), code, readOnlyRef.current, (text) =>
            onChangeRef.current(text)
          );
        }}
        loading={null}
        options={{
          minimap: { enabled: false },
          ...fontOptions,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          scrollbar: { vertical: 'visible', verticalScrollbarSize: 8 },
          // The Format button's row: no code line sits under it.
          ...(readOnly ? {} : { padding: { top: EDITOR_TOP_PADDING_PX } }),
          wordWrap: 'on',
          tabSize: 2,
          formatOnPaste: false,
          formatOnType: false,
          // Suggestions as the user types, outside comments. In a string only an
          // enum's values come; any other string gets an empty list.
          quickSuggestions: { other: true, comments: false, strings: true },
          suggestOnTriggerCharacters: true,
          wordBasedSuggestions: 'off',
          readOnly: readOnly === true,
          fixedOverflowWidgets: true
        }}
      />
      {!readOnly && (
        <FormatButton
          busy={formatting}
          focused={focused}
          onFormat={() => void formatRef.current()}
        />
      )}
    </div>
  );
}
