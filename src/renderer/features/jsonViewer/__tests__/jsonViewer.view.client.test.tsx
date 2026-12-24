import { JSONViewerView } from '@renderer/features/jsonViewer/jsonViewer.view';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const editor = vi.hoisted(() => ({ props: [] as unknown[] }));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: (props: unknown) => {
    editor.props.push(props);
    return <div data-testid="monaco-viewer" />;
  }
}));

type EditorProps = {
  value: string;
  language: string;
  readOnly: boolean;
};

const lastEditorProps = () => editor.props.at(-1) as EditorProps;

beforeEach(() => {
  editor.props.length = 0;
});

describe('JSONViewerView', () => {
  it('pretty-prints valid JSON before handing it to Monaco', () => {
    render(<JSONViewerView content='{"name":"Ada","active":true}' />);

    expect(screen.getByTestId('monaco-viewer')).toBeInTheDocument();
    expect(lastEditorProps()).toEqual(
      expect.objectContaining({
        value: '{\n  "name": "Ada",\n  "active": true\n}',
        language: 'json',
        readOnly: true
      })
    );
  });

  it('keeps malformed JSON readable instead of crashing the tab', () => {
    render(<JSONViewerView content="{not-json" />);

    expect(lastEditorProps().value).toBe('{not-json');
  });

  it.each(['javascript', 'typescript'] as const)(
    'passes supported %s content through',
    (language) => {
      render(<JSONViewerView content="const answer = 42" language={language} />);

      expect(lastEditorProps()).toEqual(
        expect.objectContaining({ value: 'const answer = 42', language })
      );
    }
  );

  it('falls back to JSON syntax highlighting for unknown languages', () => {
    render(<JSONViewerView content="name: Ada" language="yaml" />);

    expect(lastEditorProps()).toEqual(
      expect.objectContaining({ value: 'name: Ada', language: 'json' })
    );
  });
});
