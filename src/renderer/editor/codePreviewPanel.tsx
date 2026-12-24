import MonacoEditor from '@monaco-editor/react';
import { useMemo } from 'react';
import { useMonacoEditor } from './useMonacoEditor';

interface CodePreviewPanelProps {
  code: string;
  language?: string;
  lineNumbers?: 'on' | 'off';
  fontSize?: number;
}

export const CodePreviewPanel = ({
  code,
  language = 'javascript',
  lineNumbers = 'on',
  fontSize = 12
}: CodePreviewPanelProps) => {
  const { themeId, fontOptions, beforeMount, onMount } = useMonacoEditor({ fontSize });

  const options = useMemo<import('monaco-editor').editor.IStandaloneEditorConstructionOptions>(
    () => ({
      readOnly: true,
      domReadOnly: true,
      minimap: { enabled: false },
      lineNumbers,
      scrollBeyondLastLine: false,
      tabSize: 2,
      wordWrap: 'on',
      automaticLayout: true,
      renderLineHighlight: 'none',
      contextmenu: false,
      folding: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 8,
      glyphMargin: false,
      padding: { top: 8, bottom: 8 },
      ...fontOptions
    }),
    [lineNumbers, fontOptions]
  );

  return (
    <MonacoEditor
      value={code}
      language={language}
      theme={themeId}
      beforeMount={beforeMount}
      onMount={(editor) => onMount(editor)}
      loading={null}
      options={options}
    />
  );
};
