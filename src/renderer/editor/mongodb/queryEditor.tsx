import MonacoEditor from '@monaco-editor/react';
import { SilentRecoveryBoundary } from '@renderer/components/errorBoundary';
import { monaco } from '@renderer/editor/monacoSetup';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { reportContentHeight } from '../contentHeight';
import { EDITOR_TOP_PADDING_PX, FormatButton } from '../formatButton';
import { formatCode } from '../formatCode';
import { noteEditorFocus, takeEditorReveal } from '../revealStore';
import { useMonacoEditor } from '../useMonacoEditor';
import { useQueryCompletionProvider } from './completion/query/useQueryCompletionProvider';
import { ensureQueryGlobalProvider, queryEditorProviders } from './completion/queryCompletions';
import { NO_HINTS } from './completion/relationshipCompletions';
import { IntellisenseBadge } from './intellisenseBadge';
import { extractReferencedCollections } from './parse';
import { clearQuerySelection, editorSelectionOf, reportQuerySelection } from './queryEditorState';
import type { DbSchema } from './types';
import { configureTypeScriptCompiler, registerSandboxTypeLibraries } from './typescriptDefaults';
import { useEditorReveal } from './useEditorReveal';
import { useIntellisenseReadiness } from './useIntellisenseReadiness';

export const Editor = memo(
  ({
    tabId,
    code,
    onChange,
    dbSchemas = [],
    relationshipHints = NO_HINTS,
    onCollectionsDetected,
    onContentHeight
  }: {
    tabId: string;
    onChange: (code: string) => unknown;
    code: string;
    dbSchemas?: DbSchema[];
    /** The Database Map's relationships, for the `$lookup` order and snippets. */
    relationshipHints?: readonly RelationshipHint[];
    /** Called when the set of referenced collection names changes (from code + stages) */
    onCollectionsDetected?: (names: string[]) => void;
    /** The content height after the first layout, so the tab fits the editor to its code. */
    onContentHeight?: (contentPx: number, lineHeightPx: number) => void;
  }) => {
    const {
      themeId,
      fontOptions,
      beforeMount: themeBeforeMount,
      onMount: themeOnMount
    } = useMonacoEditor();

    const { isSmall: isNarrow, containerRef: editorContainerRef } = useContainerWidth(350);
    const editorInstanceRef = useRef<import('monaco-editor').editor.IStandaloneCodeEditor | null>(
      null
    );
    const intellisenseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [isFormatting, setIsFormatting] = useState(false);
    const [editorFocused, setEditorFocused] = useState(false);
    const formatHandlerRef = useRef<() => void>(() => {});
    const events = useAppEvents();

    const handleFormat = useCallback(async () => {
      const editor = editorInstanceRef.current;
      if (!editor || isFormatting) return;
      const currentCode = editor.getValue();
      if (!currentCode.trim()) return;
      setIsFormatting(true);
      try {
        const formatted = await formatCode(currentCode);
        if (formatted !== currentCode) {
          // Use pushEditOperations to support undo
          const model = editor.getModel();
          if (model) {
            const fullRange = model.getFullModelRange();
            editor.executeEdits('format', [{ range: fullRange, text: formatted }]);
          }
          onChange(formatted);
        }
      } catch {
        // Silently fail — code may have syntax errors that Prettier can't handle
      } finally {
        setIsFormatting(false);
      }
    }, [isFormatting, onChange]);

    // Keep ref in sync so the Monaco keybinding always calls the latest closure
    formatHandlerRef.current = handleFormat;

    // Listen for external format event (Ctrl+S from global hotkeys)
    useEffect(() => {
      return events.editorFormatCode.on(({ tabId: id }) => {
        if (id === tabId) formatHandlerRef.current();
      });
    }, [events, tabId]);

    useEditorReveal(tabId, editorInstanceRef);

    // Cleanup on unmount — remove from singleton provider map.
    // Schema lib is global (addExtraLib affects all TS models) so we don't dispose it here;
    // it gets replaced via addExtraLib with the same filename when the next editor mounts.
    useEffect(() => {
      return () => {
        // Remove this editor's provider from the singleton map
        const model = editorInstanceRef.current?.getModel();
        if (model) queryEditorProviders.delete(model.uri.toString());
        if (intellisenseTimerRef.current) {
          clearTimeout(intellisenseTimerRef.current);
        }
      };
    }, []);

    // Listen for external code changes (e.g. MCP workspace_update) and push to editor
    useEffect(() => {
      return events.editorCodeSync.on(({ tabId: id, code }) => {
        if (id !== tabId) return;
        const editor = editorInstanceRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;
        if (model.getValue() !== code) {
          const fullRange = model.getFullModelRange();
          editor.executeEdits('external-sync', [{ range: fullRange, text: code }]);
          onChange(code);
        }
      });
    }, [events, tabId, onChange]);

    const { status: intellisenseStatus, checkReady: checkIntellisenseReady } =
      useIntellisenseReadiness({
        dbSchemas,
        editorRef: editorInstanceRef,
        timerRef: intellisenseTimerRef
      });

    // ── Collection detection for auto schema analysis ────────────────────
    // Detects collections from db.collection() calls AND stage properties
    // ($lookup.from, $graphLookup.from, $unionWith.coll, $merge.into, $out)
    const onCollectionsDetectedRef = useRef(onCollectionsDetected);
    onCollectionsDetectedRef.current = onCollectionsDetected;
    const prevDetectedRef = useRef<string>('');

    useEffect(() => {
      if (!onCollectionsDetectedRef.current) return;
      const names = extractReferencedCollections(code);
      const key = names.join(',');
      if (key !== prevDetectedRef.current) {
        prevDetectedRef.current = key;
        onCollectionsDetectedRef.current(names);
      }
    }, [code]);

    const providerFnRef = useQueryCompletionProvider(
      dbSchemas,
      relationshipHints,
      editorInstanceRef
    );

    const handleEditorWillMount = (monacoInstance: typeof monaco) => {
      themeBeforeMount(monacoInstance);
    };

    const handleEditorDidMount = (editor: import('monaco-editor').editor.IStandaloneCodeEditor) => {
      themeOnMount(editor);
      editorInstanceRef.current = editor;
      reportContentHeight(editor, onContentHeight);

      // Track editor focus for floating format button visibility
      editor.onDidFocusEditorText(() => {
        setEditorFocused(true);
        noteEditorFocus(tabId);
      });
      editor.onDidBlurEditorText(() => setEditorFocused(false));
      // The selection Run takes, multi-cursors included (`editorSelectionOf`).
      editor.onDidChangeCursorSelection(({ selection, secondarySelections }) => {
        const model = editor.getModel();
        if (!model) return;
        reportQuerySelection(
          tabId,
          editorSelectionOf(model, selection, secondarySelections),
          editor
        );
      });

      // Register this editor in the singleton completion provider map.
      // Uses a trampoline that delegates to providerFnRef so it always calls
      // the latest closure (updated by the useEffect when schema deps change).
      ensureQueryGlobalProvider();
      const model = editor.getModel();
      if (model) {
        queryEditorProviders.set(model.uri.toString(), (m, p) => providerFnRef.current(m, p));

        // A place asked for before the mount, such as the stage the aggregation builder's Edit in
        // Code Editor came from: the cursor goes there, near the top of the editor.
        const asked = takeEditorReveal(tabId)?.(model.getValue());
        // Drop the cursor inside the first empty `.find({})` so the user can
        // start typing the filter immediately on fresh tabs.
        const match = model.getValue().match(/\.find\(\{(\s*)\}/);
        if (asked != null) {
          const pos = model.getPositionAt(asked);
          editor.setPosition(pos);
          editor.revealPositionNearTop(pos);
          editor.focus();
        } else if (match && match.index != null) {
          const braceOffset = match.index + '.find({'.length;
          const pos = model.getPositionAt(braceOffset);
          editor.setPosition(pos);
          editor.revealPositionInCenterIfOutsideViewport(pos);
          editor.focus();
        }
      }

      configureTypeScriptCompiler();

      // Format code. Cmd/Ctrl+S is owned by the rebindable global `editor.format`
      // command (which dispatches `editor-format-code`); only the editor-native
      // Shift+Alt+F stays registered with Monaco here.
      editor.addAction({
        id: 'monghoul.formatCode',
        label: 'Format Code',
        keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
        run: () => {
          formatHandlerRef.current();
        }
      });

      registerSandboxTypeLibraries();

      // Schema types are added reactively via the useEffect that watches schemaTypesString.
      // Do NOT add them here to avoid brief duplicate declarations.

      // Kick off IntelliSense readiness check (skip if already resolved from cache)
      if (intellisenseStatus !== 'hidden') {
        checkIntellisenseReady();
      }
    };

    // An editor that unmounts forgets the selection it reported, and no other.
    useEffect(
      () => () => {
        const editor = editorInstanceRef.current;
        if (editor) clearQuerySelection(tabId, editor);
      },
      [tabId]
    );

    const handleEditorChange = (value: string | undefined): void => {
      onChange(value || '');
    };

    return (
      <div
        ref={editorContainerRef}
        style={{
          height: '100%',
          width: '100%',
          backgroundColor: 'var(--color-background)',
          position: 'relative'
        }}
      >
        <SilentRecoveryBoundary>
          <MonacoEditor
            height="100%"
            defaultLanguage="typescript"
            path={`query-${tabId}.ts`}
            theme={themeId}
            defaultValue={code}
            onChange={handleEditorChange}
            beforeMount={handleEditorWillMount}
            onMount={handleEditorDidMount}
            loading={null}
            options={{
              minimap: { enabled: false },
              ...fontOptions,
              lineNumbers: isNarrow ? 'off' : 'on',
              automaticLayout: true,
              scrollBeyondLastLine: false,
              scrollbar: { vertical: 'visible', verticalScrollbarSize: 8 },
              // A margin above line 1; the Format button floats over the code.
              padding: { top: EDITOR_TOP_PADDING_PX },
              wordWrap: 'on',
              tabSize: 2,
              formatOnPaste: false,
              formatOnType: false,
              // Disable semantic highlighting to avoid worker errors
              'semanticHighlighting.enabled': false,
              // Disable rainbow bracket colorization — too noisy for MongoDB queries
              renderValidationDecorations: 'on',
              fixedOverflowWidgets: true,
              acceptSuggestionOnEnter: 'on',
              acceptSuggestionOnCommitCharacter: false,
              /*
               * Monaco's word-based provider offers the words already in the buffer, and in a
               * query every one of them is noise: `db.orders.find({ shipping.` answered with
               * `db`, `find`, `orders` and `shipping` beside the two real sub-field paths. It
               * fills no gap — this editor has the TypeScript worker for real identifiers and the
               * Mongo provider for everything else, and that provider already inserts the QUOTED
               * path at an unquoted dotted prefix. `stageEditor.tsx` has always set this.
               */
              suggest: { showWords: false },
              quickSuggestions: {
                other: true,
                strings: true,
                comments: false
              }
            }}
          />
        </SilentRecoveryBoundary>
        <IntellisenseBadge status={intellisenseStatus} />
        <FormatButton busy={isFormatting} focused={editorFocused} onFormat={handleFormat} />
      </div>
    );
  },
  (prevProps, nextProps) => {
    // Custom comparison: only re-render if tabId, code, dbSchemas or the hints actually changed.
    // Ignore onChange/onCollectionsDetected reference changes (handled via refs). A prop left out
    // of this list never reaches the completion provider.
    return (
      prevProps.tabId === nextProps.tabId &&
      prevProps.code === nextProps.code &&
      prevProps.dbSchemas === nextProps.dbSchemas &&
      prevProps.relationshipHints === nextProps.relationshipHints
    );
  }
);

Editor.displayName = 'Editor';
