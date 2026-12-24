import MonacoEditor from '@monaco-editor/react';
import type { ConsoleSuggestion } from '@renderer/features/redis/console/redisConsole.completion';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { useEffect, useRef } from 'react';
import { reportContentHeight } from '../contentHeight';
import { registerEditorFocuser, unregisterEditorFocuser } from '../revealStore';
import {
  editorOffsetsOf,
  registerSqlEditor,
  reportSqlOffsets,
  type SqlEditorHandle,
  unregisterSqlEditor
} from '../sql/sqlEditorState';
import { createStatementMarks, type StatementMarks } from '../sql/sqlStatementMarks';
import { useMonacoEditor } from '../useMonacoEditor';
import { registerRedisCompletion } from './redisCompletionProvider';
import { REDIS_LANGUAGE_ID, registerRedisLanguage } from './redisLanguage';

/**
 * The Redis console's editor. The
 * SQL editor's shape with what a console needs: the `redis` language, one completion provider of
 * its own model, the offsets, markers and statements store the SQL editor uses (so the editor
 * buffer serves both), and the statement band and margin Run buttons (`createStatementMarks`).
 * There is no format, no hover and no relation loading.
 *
 * Uncontrolled: `code` seeds the model once, `onChange` reports each edit, and `editorCodeSync`
 * replaces the text when the controller loads another window's console.
 */
export interface RedisEditorProps {
  tabId: string;
  connectionId: string;
  code: string;
  onChange(code: string): void;
  /** The completion list for the line before the caret (the console controller's). */
  suggestions(linePrefix: string): ConsoleSuggestion[];
  readOnly?: boolean;
  /** A margin button's click: run that command. */
  onRunRange?(startUtf16: number, endUtf16: number): void;
  /** The margin button's hover text, with the user's Run key. */
  runHint?: string;
  /** The content height after the first layout, so the tab fits the editor to its text. */
  onContentHeight?(contentPx: number, lineHeightPx: number): void;
  /** The hint an empty console shows in its editor; none while read-only. */
  placeholder?: string;
}

/** The model path of a console: `provider-query/redis/<connectionId>/<tabId>.redis`. */
export function redisModelPath(connectionId: string, tabId: string): string {
  return `provider-query/redis/${encodeURIComponent(connectionId)}/${encodeURIComponent(tabId)}.redis`;
}

/** The owner of the console's analysis markers. */
export const REDIS_MARKER_OWNER = 'redis-analysis';

/**
 * Monaco keeps one line end in a model: a saved text with mixed line ends goes to the controller
 * at the mount, so the analysis's offsets match the model (the SQL editor's rule).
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

export function RedisEditor({
  tabId,
  connectionId,
  code,
  onChange,
  suggestions,
  readOnly,
  onRunRange,
  runHint,
  onContentHeight,
  placeholder
}: RedisEditorProps) {
  const events = useAppEvents();
  const { editorRef, themeId, fontOptions, beforeMount, onMount } = useMonacoEditor();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onRunRangeRef = useRef(onRunRange);
  onRunRangeRef.current = onRunRange;
  const suggestionsRef = useRef(suggestions);
  suggestionsRef.current = suggestions;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const focusRef = useRef<(() => void) | null>(null);
  const handleRef = useRef<SqlEditorHandle | null>(null);
  const providerRef = useRef<{ dispose(): void } | null>(null);
  const marksRef = useRef<StatementMarks | null>(null);
  useEffect(
    () => () => {
      if (focusRef.current) unregisterEditorFocuser(tabId, focusRef.current);
      if (handleRef.current) unregisterSqlEditor(tabId, handleRef.current);
      providerRef.current?.dispose();
      providerRef.current = null;
      marksRef.current?.dispose();
      marksRef.current = null;
    },
    [tabId]
  );

  // The margin button names the user's Run key, which can change while the editor lives.
  useEffect(() => {
    if (runHint) marksRef.current?.setHint(runHint);
  }, [runHint]);

  // Another window's console, or a conflict's stored text: the controller pushes the text.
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
    <div className="relative h-full" data-testid="redis-editor">
      <MonacoEditor
        height="100%"
        defaultLanguage={REDIS_LANGUAGE_ID}
        path={redisModelPath(connectionId, tabId)}
        theme={themeId}
        defaultValue={code}
        onChange={(value) => onChangeRef.current(value ?? '')}
        beforeMount={(monaco) => {
          beforeMount(monaco);
          registerRedisLanguage(monaco);
        }}
        onMount={(editor, monaco) => {
          onMount(editor);
          reportContentHeight(editor, onContentHeight);
          const focus = () => editor.focus();
          focusRef.current = focus;
          registerEditorFocuser(tabId, focus);
          // The band under the command Run takes, and a Run button in the margin of each one.
          marksRef.current?.dispose();
          const marks = createStatementMarks(editor, monaco, (start, end) =>
            onRunRangeRef.current?.(start, end)
          );
          marksRef.current = marks;
          if (runHint) marks.setHint(runHint);
          editor.onDidChangeModelContent(() => marks.edited());
          // Monaco's offsets count UTF-16 code units, as the route's pick does.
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
                REDIS_MARKER_OWNER,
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
            // The console has no click-to-filter: no edit comes from outside.
            applyEdits: () => false
          };
          handleRef.current = handle;
          registerSqlEditor(tabId, handle);
          providerRef.current?.dispose();
          providerRef.current = registerRedisCompletion(monaco, editor, (line) =>
            suggestionsRef.current(line)
          );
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
          wordWrap: 'on',
          tabSize: 2,
          formatOnPaste: false,
          formatOnType: false,
          // Command names as the user types; nothing inside a quote (the provider checks it).
          quickSuggestions: { other: true, comments: false, strings: false },
          suggestOnTriggerCharacters: true,
          wordBasedSuggestions: 'off',
          readOnly: readOnly === true,
          ...(placeholder && readOnly !== true ? { placeholder } : {}),
          fixedOverflowWidgets: true
        }}
      />
    </div>
  );
}
