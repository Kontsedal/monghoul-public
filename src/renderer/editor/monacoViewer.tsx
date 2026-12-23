import MonacoEditor from '@monaco-editor/react';
import { SilentRecoveryBoundary } from '@renderer/components/errorBoundary';
import { useEffect, useMemo, useRef } from 'react';
import { useMonacoEditor } from './useMonacoEditor';

export interface MonacoViewerProps {
  value: string;
  language?: 'json' | 'javascript' | 'typescript' | 'markdown' | 'sql' | 'plaintext';
  readOnly?: boolean;
  onChange?: (value: string) => void;
  height?: string | number;
  className?: string;
  editorOptions?: import('monaco-editor').editor.IStandaloneEditorConstructionOptions;
  /** Callback with the editor instance after mount, for external access */
  onEditorMount?: (editor: import('monaco-editor').editor.IStandaloneCodeEditor) => void;
}

export const MonacoViewer = ({
  value,
  language = 'json',
  readOnly = true,
  onChange,
  height = '100%',
  className,
  editorOptions,
  onEditorMount
}: MonacoViewerProps): React.JSX.Element => {
  // The font a call site asks for through `editorOptions` wins over the theme's, and the hook
  // has to know about it: a theme change would otherwise write the theme's size back over it.
  const { themeId, fontOptions, beforeMount, onMount, editorRef } = useMonacoEditor({
    ...(editorOptions?.fontFamily !== undefined && { fontFamily: editorOptions.fontFamily }),
    ...(editorOptions?.fontSize !== undefined && { fontSize: editorOptions.fontSize }),
    ...(editorOptions?.lineHeight !== undefined && { lineHeight: editorOptions.lineHeight })
  });
  const viewerPathRef = useRef<string>(
    `viewer-${Math.random().toString(36).substring(7)}.${language}`
  );

  // Sync value when it changes externally
  // biome-ignore lint/correctness/useExhaustiveDependencies: `editorRef.current` is the Monaco instance, read at effect time. React does not track ref mutation, so listing it would claim a re-run that cannot happen — and `value` alone is the input this sync is about.
  useEffect(() => {
    if (editorRef.current) {
      const currentValue = editorRef.current.getValue();
      if (currentValue !== value) {
        editorRef.current.setValue(value);
      }
    }
  }, [value]);

  const handleChange = (newValue: string | undefined): void => {
    if (onChange && newValue !== undefined) {
      onChange(newValue);
    }
  };

  /*
   * Memoised because `@monaco-editor/react` calls `updateOptions(options)` whenever the object
   * IDENTITY changes, not when a value in it does. An inline literal is a new object on every
   * render, so an editor in a panel that re-renders on a poll tick re-applied its whole options
   * set on every tick.
   *
   * `editorOptions` comes last, so a call site still wins. Its font entries are already inside
   * `fontOptions` above, so the two agree rather than fight.
   */
  const options = useMemo<import('monaco-editor').editor.IStandaloneEditorConstructionOptions>(
    () => ({
      readOnly,
      minimap: { enabled: false },
      lineNumbers: 'on',
      automaticLayout: true,
      scrollBeyondLastLine: false,
      wordWrap: 'on',
      tabSize: 2,
      folding: true,
      foldingHighlight: true,
      showFoldingControls: 'always',
      renderLineHighlight: readOnly ? 'none' : 'line',
      selectionHighlight: !readOnly,
      occurrencesHighlight: readOnly ? 'off' : 'singleFile',
      cursorStyle: readOnly ? 'line-thin' : 'line',
      cursorBlinking: readOnly ? 'solid' : 'blink',
      domReadOnly: readOnly,
      padding: { top: 8, bottom: 8 },
      overviewRulerBorder: false,
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: {
        vertical: 'auto',
        horizontal: 'auto',
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
        useShadows: false
      },
      ...fontOptions,
      ...editorOptions
    }),
    [readOnly, fontOptions, editorOptions]
  );

  return (
    <div
      className={className}
      style={{
        height,
        width: '100%',
        backgroundColor: 'var(--color-background)',
        borderRadius: '4px'
      }}
    >
      <SilentRecoveryBoundary>
        <MonacoEditor
          height="100%"
          language={language}
          path={viewerPathRef.current}
          theme={themeId}
          value={value}
          onChange={handleChange}
          beforeMount={beforeMount}
          onMount={(editor) => {
            onMount(editor);
            onEditorMount?.(editor);
          }}
          loading={null}
          options={options}
        />
      </SilentRecoveryBoundary>
    </div>
  );
};
