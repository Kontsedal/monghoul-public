import MonacoEditor, { type OnMount } from '@monaco-editor/react';
import { monaco } from '@renderer/editor/monacoSetup';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { useCallback, useEffect, useRef } from 'react';
import { useMonacoEditor } from '../useMonacoEditor';
import { editorContextMap, ensureGlobalProvider } from './completion/stageCompletions';

interface StageEditorProps {
  value: string;
  onChange: (value: string) => void;
  height?: number;
  stageOperator?: string;
  fieldPaths?: string[];
  enumValues?: Map<string, string[]>;
  indexedFields?: Set<string>;
  indexes?: { name: string; keys: Record<string, number> }[];
  collectionNames?: string[];
  /** The collection the pipeline runs on, which the map's `$lookup` order is seen from. */
  collectionName?: string | null;
  /** The Database Map's relationships, when they still hold at this stage. */
  relationshipHints?: readonly RelationshipHint[];
  onRunPreview?: () => void;
  /**
   * Take the focus when the editor mounts. Read at mount only, so a later change does not move
   * the focus. The builder sets it for the first stage added from the empty pipeline.
   */
  autoFocus?: boolean;
  /** Called after the editor took the focus because of `autoFocus`. */
  onAutoFocus?: () => void;
}

const EMPTY_ENUM_MAP = new Map<string, string[]>();

export const StageEditor = ({
  value,
  onChange,
  height = 80,
  stageOperator,
  fieldPaths = [],
  enumValues = EMPTY_ENUM_MAP,
  indexedFields,
  indexes,
  collectionNames,
  collectionName,
  relationshipHints,
  onRunPreview,
  autoFocus = false,
  onAutoFocus
}: StageEditorProps) => {
  const {
    themeId,
    fontOptions,
    beforeMount: themeBeforeMount,
    onMount: themeOnMount
  } = useMonacoEditor({ fontSize: 12 });
  const editorRef = useRef<import('monaco-editor').editor.IStandaloneCodeEditor | null>(null);
  const modelUriRef = useRef<string | null>(null);
  const onRunPreviewRef = useRef(onRunPreview);
  const isInternalChange = useRef(false);
  // The value at mount time is the one that counts, and Monaco mounts after its chunk loads.
  const autoFocusRef = useRef(autoFocus);
  autoFocusRef.current = autoFocus;
  const onAutoFocusRef = useRef(onAutoFocus);
  onAutoFocusRef.current = onAutoFocus;

  useEffect(() => {
    onRunPreviewRef.current = onRunPreview;
  }, [onRunPreview]);

  // Sync external value changes into Monaco (e.g. from LookupHelper)
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || isInternalChange.current) {
      isInternalChange.current = false;
      return;
    }
    const currentValue = editor.getValue();
    if (currentValue !== value) {
      // Preserve cursor position
      const position = editor.getPosition();
      editor.setValue(value);
      if (position) editor.setPosition(position);
    }
  }, [value]);

  // Keep the context map up to date when props change
  useEffect(() => {
    const uri = modelUriRef.current;
    if (uri) {
      editorContextMap.set(uri, {
        stageOperator: stageOperator || '',
        fieldPaths,
        enumValues,
        indexedFields,
        indexes,
        collectionNames,
        collectionName,
        relationshipHints
      });
    }
  }, [
    stageOperator,
    fieldPaths,
    enumValues,
    indexedFields,
    indexes,
    collectionNames,
    collectionName,
    relationshipHints
  ]);

  // Cleanup context on unmount
  useEffect(() => {
    return () => {
      const uri = modelUriRef.current;
      if (uri) editorContextMap.delete(uri);
    };
  }, []);

  const handleMount: OnMount = useCallback(
    (editor) => {
      themeOnMount(editor);
      editorRef.current = editor;

      // Auto-resize based on content (rounded to avoid sub-pixel oscillation)
      let lastHeight = 0;
      let lastWidth = 0;
      const updateHeight = () => {
        const contentHeight = Math.ceil(Math.max(height, Math.min(300, editor.getContentHeight())));
        if (contentHeight === lastHeight) return;
        lastHeight = contentHeight;
        const container = editor.getDomNode()?.parentElement;
        if (container) {
          container.style.height = `${contentHeight}px`;
        }
        editor.layout();
      };

      editor.onDidContentSizeChange(updateHeight);
      updateHeight();

      // Manual width-only ResizeObserver (replaces automaticLayout to avoid cascading reflows)
      const domNode = editor.getDomNode();
      if (domNode?.parentElement) {
        const ro = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (!entry) return;
          const newWidth = Math.round(entry.contentRect.width);
          if (newWidth !== lastWidth && newWidth > 0) {
            lastWidth = newWidth;
            editor.layout();
          }
        });
        ro.observe(domNode.parentElement);
        editor.onDidDispose(() => ro.disconnect());
      }

      if (autoFocusRef.current) {
        editor.focus();
        onAutoFocusRef.current?.();
      }

      // Cmd/Ctrl+Enter → run preview for this stage
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        onRunPreviewRef.current?.();
      });

      // Register this editor in the context map + ensure global provider exists
      const uri = editor.getModel()?.uri.toString();
      if (uri) {
        modelUriRef.current = uri;
        editorContextMap.set(uri, {
          stageOperator: stageOperator || '',
          fieldPaths,
          enumValues,
          indexedFields,
          indexes,
          collectionNames,
          collectionName,
          relationshipHints
        });
        ensureGlobalProvider();
      }
    },
    [
      height,
      themeOnMount,
      stageOperator,
      fieldPaths,
      enumValues,
      indexedFields,
      indexes,
      collectionNames,
      collectionName,
      relationshipHints
    ]
  );

  return (
    // No box of its own: the builder row it sits in is the surface. A bordered editor inside the
    // bordered card was a box in a box that said nothing the card did not.
    <div data-kb-context="stageEditor" style={{ minHeight: `${height}px` }}>
      <MonacoEditor
        defaultValue={value}
        language="javascript"
        theme={themeId}
        beforeMount={themeBeforeMount}
        onChange={(val) => {
          isInternalChange.current = true;
          onChange(val || '');
        }}
        onMount={handleMount}
        loading={null}
        options={{
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          lineNumbers: 'off',
          glyphMargin: false,
          folding: true,
          foldingHighlight: false,
          lineDecorationsWidth: 8,
          lineNumbersMinChars: 0,
          renderLineHighlight: 'none',
          scrollbar: {
            // Visible: the editor grows to a 300px cap, and a hidden bar gave no sign that a
            // long body (a `$facet` with several branches) went on below it.
            vertical: 'auto',
            horizontal: 'auto',
            alwaysConsumeMouseWheel: false
          },
          overviewRulerLanes: 0,
          overviewRulerBorder: false,
          hideCursorInOverviewRuler: true,
          padding: { top: 8, bottom: 8 },
          ...fontOptions,
          tabSize: 2,
          wordWrap: 'on',
          automaticLayout: false,
          fixedOverflowWidgets: true,
          contextmenu: false,
          acceptSuggestionOnEnter: 'on',
          acceptSuggestionOnCommitCharacter: false,
          suggest: {
            showSnippets: true,
            showKeywords: false,
            showWords: false
          },
          quickSuggestions: {
            other: true,
            strings: true,
            comments: false
          },
          parameterHints: { enabled: false }
        }}
      />
    </div>
  );
};
