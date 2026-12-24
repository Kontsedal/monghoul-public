import { MarkdownViewerView } from '@renderer/features/markdownViewer/markdownViewer.view';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const editor = vi.hoisted(() => ({ props: [] as unknown[] }));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: (props: unknown) => {
    editor.props.push(props);
    return <div data-testid="monaco-viewer" />;
  }
}));

vi.mock('simplebar-react', () => ({
  default: ({
    children,
    className,
    style
  }: {
    children: ReactNode;
    className?: string;
    style?: CSSProperties;
  }) => (
    <div data-testid="simplebar" className={className} style={style}>
      {children}
    </div>
  )
}));

type Controller = ComponentProps<typeof MarkdownViewerView>['controller'];
type MonacoProps = {
  value: string;
  language: string;
  readOnly: boolean;
  onChange?: (value: string) => void;
  onEditorMount?: (editor: unknown) => void;
};

function makeController(overrides: Partial<Controller> = {}): Controller {
  return {
    tab: {
      id: 'markdown-1',
      type: 'markdown',
      title: 'Release notes',
      content: '# Release notes'
    } as Controller['tab'],
    mode: 'preview',
    displayContent: '# Release notes',
    serverContent: '# Release notes',
    sourceLabel: undefined,
    favoriteId: undefined,
    showEditor: false,
    showPreview: true,
    editorRef: { current: null },
    monacoEditorOptions: {},
    handleContentChange: vi.fn(),
    handleModeChange: vi.fn(),
    handleEditorMount: vi.fn(),
    handleSaveFavorite: vi.fn(),
    handleUpdateFavorite: vi.fn(),
    handleUnfavorite: vi.fn(),
    removeFavoriteMutationIsPending: false,
    syncFromTabMutationIsPending: false,
    ...overrides
  } as Controller;
}

beforeEach(() => {
  editor.props.length = 0;
});

describe('MarkdownViewerView', () => {
  it('renders nothing until its tab record is available', () => {
    const { container } = render(
      <MarkdownViewerView controller={makeController({ tab: undefined })} />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('exposes the active mode and forwards mode changes', () => {
    const handleModeChange = vi.fn();
    render(<MarkdownViewerView controller={makeController({ mode: 'split', handleModeChange })} />);

    /*
     * The mode toggle is a `SegmentedGroup` of real radio inputs, so the state is `checked`, not
     * `aria-pressed`.
     */
    expect(screen.getByRole('radio', { name: 'Split' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Edit' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: 'Preview' }));

    expect(handleModeChange).toHaveBeenCalledExactlyOnceWith('preview');
  });

  it('renders split editor and preview panes and forwards Monaco callbacks', () => {
    const handleContentChange = vi.fn();
    const handleEditorMount = vi.fn();
    render(
      <MarkdownViewerView
        controller={makeController({
          mode: 'split',
          showEditor: true,
          showPreview: true,
          displayContent: '**draft**',
          handleContentChange,
          handleEditorMount
        })}
      />
    );

    expect(screen.getByTestId('monaco-viewer')).toBeInTheDocument();
    expect(screen.getByText('draft')).toBeInTheDocument();

    const props = editor.props.at(-1) as MonacoProps;
    expect(props).toEqual(
      expect.objectContaining({ value: '**draft**', language: 'markdown', readOnly: false })
    );

    props.onChange?.('changed');
    const mountedEditor = {};
    props.onEditorMount?.(mountedEditor);

    expect(handleContentChange).toHaveBeenCalledWith('changed');
    expect(handleEditorMount).toHaveBeenCalledWith(mountedEditor);
  });

  /**
   * Raw HTML is not rendered at all. `rehype-sanitize` filters a parse that has already happened,
   * and one source of markdown here is an AI assistant's output, so the HTML is never parsed.
   *
   * react-markdown drops an HTML node rather than escaping it, so the assertions below are about
   * absence. The tag goes and any text between an opening and closing tag stays: `<a ...>safe</a>`
   * leaves the bare word `safe`, and a self-closing `<img>` leaves nothing.
   */
  it('does not render raw HTML at all', () => {
    const { container } = render(
      <MarkdownViewerView
        controller={makeController({
          displayContent:
            '<a href="https://example.com" onclick="steal()">safe</a>\n\n' +
            '<img src="/logo.png" width="24" onerror="steal()">\n\n' +
            '<script>steal()</script>\n\n- [x] shipped'
        })}
      />
    );

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    // The text between the tags survives, which is the half that is not a security claim.
    expect(screen.getByText('safe')).toBeInTheDocument();
    // And markdown's own constructs still work beside it.
    expect(screen.getByRole('checkbox')).toBeDisabled();
  });

  it('keeps a markdown link, and gives it the external-link attributes', () => {
    // Links are markdown's own. `rehype-sanitize` still guards an unsafe protocol in an ordinary
    // `[text](url)`.
    const { container } = render(
      <MarkdownViewerView
        controller={makeController({
          displayContent: '[safe](https://example.com)\n\n[unsafe](javascript:steal())'
        })}
      />
    );

    const link = screen.getByRole('link', { name: 'safe' });
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    // The unsafe one keeps its text and loses its href, so it is no longer a link: the assertion
    // looks for the anchor, not the `link` role.
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('unsafe')).toBeInTheDocument();
  });

  it('disables saving empty markdown', () => {
    render(<MarkdownViewerView controller={makeController({ displayContent: '   ' })} />);

    expect(screen.getByRole('button', { name: 'Save as favorite' })).toBeDisabled();
  });

  it('shows favorite actions and respects their pending states', () => {
    const handleUnfavorite = vi.fn();
    const handleUpdateFavorite = vi.fn();
    render(
      <MarkdownViewerView
        controller={makeController({
          favoriteId: 'favorite-1',
          handleUnfavorite,
          handleUpdateFavorite,
          removeFavoriteMutationIsPending: true,
          syncFromTabMutationIsPending: true
        })}
      />
    );

    const remove = screen.getByRole('button', { name: 'Remove from favorites' });
    const update = screen.getByRole('button', { name: 'Update favorite' });
    expect(remove).toBeDisabled();
    expect(update).toBeDisabled();

    fireEvent.click(remove);
    fireEvent.click(update);

    expect(handleUnfavorite).not.toHaveBeenCalled();
    expect(handleUpdateFavorite).not.toHaveBeenCalled();
  });

  it('wraps an empty selection and selects the inserted placeholder', () => {
    const executeEdits = vi.fn();
    const setSelection = vi.fn();
    const focus = vi.fn();
    const selection = {
      startLineNumber: 1,
      endLineNumber: 1,
      getStartPosition: () => ({ lineNumber: 1, column: 1 })
    };
    const model = {
      getValueInRange: () => '',
      getOffsetAt: () => 0,
      getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 })
    };
    const fakeEditor = {
      getSelection: () => selection,
      getModel: () => model,
      executeEdits,
      setSelection,
      focus
    };
    render(
      <MarkdownViewerView
        controller={makeController({
          mode: 'edit',
          showEditor: true,
          showPreview: false,
          editorRef: { current: fakeEditor } as unknown as Controller['editorRef']
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));

    expect(executeEdits).toHaveBeenCalledWith('markdown-format', [
      { range: selection, text: '**bold text**', forceMoveMarkers: true }
    ]);
    expect(setSelection).toHaveBeenCalledWith({
      startLineNumber: 1,
      startColumn: 3,
      endLineNumber: 1,
      endColumn: 12
    });
    expect(focus).toHaveBeenCalledOnce();
  });

  it('toggles a list prefix independently on every selected line', () => {
    const executeEdits = vi.fn();
    const focus = vi.fn();
    const selection = { startLineNumber: 1, endLineNumber: 2 };
    const model = {
      getLineContent: (line: number) => (line === 1 ? '- existing' : 'new item')
    };
    const fakeEditor = {
      getSelection: () => selection,
      getModel: () => model,
      executeEdits,
      focus
    };
    render(
      <MarkdownViewerView
        controller={makeController({
          mode: 'edit',
          showEditor: true,
          showPreview: false,
          editorRef: { current: fakeEditor } as unknown as Controller['editorRef']
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Bullet list' }));

    expect(executeEdits).toHaveBeenCalledWith('markdown-format', [
      {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 3
        },
        text: '',
        forceMoveMarkers: true
      },
      {
        range: {
          startLineNumber: 2,
          startColumn: 1,
          endLineNumber: 2,
          endColumn: 1
        },
        text: '- ',
        forceMoveMarkers: true
      }
    ]);
    expect(focus).toHaveBeenCalledOnce();
  });

  it.each([
    ['Italic', '_chosen_'],
    ['Strikethrough', '~~chosen~~'],
    ['Code', '`chosen`'],
    ['Link', '[chosen](url)']
  ])('applies the %s command to selected text', (action, expectedText) => {
    const executeEdits = vi.fn();
    const setSelection = vi.fn();
    const focus = vi.fn();
    const selection = {
      startLineNumber: 1,
      endLineNumber: 1,
      getStartPosition: () => ({ lineNumber: 1, column: 1 })
    };
    const fakeEditor = {
      getSelection: () => selection,
      getModel: () => ({ getValueInRange: () => 'chosen' }),
      executeEdits,
      setSelection,
      focus
    };
    render(
      <MarkdownViewerView
        controller={makeController({
          mode: 'edit',
          showEditor: true,
          showPreview: false,
          editorRef: { current: fakeEditor } as unknown as Controller['editorRef']
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: action }));

    expect(executeEdits).toHaveBeenCalledWith('markdown-format', [
      { range: selection, text: expectedText, forceMoveMarkers: true }
    ]);
    expect(setSelection).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
  });

  it.each([
    ['Image', '![alt text](image-url)'],
    ['Horizontal rule', '\n---\n'],
    [
      'Table',
      '| Header 1 | Header 2 | Header 3 |\n| --- | --- | --- |\n| Cell 1 | Cell 2 | Cell 3 |\n'
    ]
  ])('inserts the %s block at the current selection', (action, expectedText) => {
    const executeEdits = vi.fn();
    const focus = vi.fn();
    const selection = { startLineNumber: 1, endLineNumber: 1 };
    const fakeEditor = {
      getSelection: () => selection,
      executeEdits,
      focus
    };
    render(
      <MarkdownViewerView
        controller={makeController({
          mode: 'edit',
          showEditor: true,
          showPreview: false,
          editorRef: { current: fakeEditor } as unknown as Controller['editorRef']
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: action }));

    expect(executeEdits).toHaveBeenCalledWith('markdown-format', [
      { range: selection, text: expectedText, forceMoveMarkers: true }
    ]);
    expect(focus).toHaveBeenCalledOnce();
  });

  it.each([
    ['Numbered list', '1. '],
    ['Task list', '- [ ] '],
    ['Blockquote', '> ']
  ])('adds the %s prefix to the selected lines', (action, prefix) => {
    const executeEdits = vi.fn();
    const selection = { startLineNumber: 2, endLineNumber: 2 };
    const fakeEditor = {
      getSelection: () => selection,
      getModel: () => ({ getLineContent: () => 'plain text' }),
      executeEdits,
      focus: vi.fn()
    };
    render(
      <MarkdownViewerView
        controller={makeController({
          mode: 'edit',
          showEditor: true,
          showPreview: false,
          editorRef: { current: fakeEditor } as unknown as Controller['editorRef']
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: action }));

    expect(executeEdits).toHaveBeenCalledWith('markdown-format', [
      {
        range: {
          startLineNumber: 2,
          startColumn: 1,
          endLineNumber: 2,
          endColumn: 1
        },
        text: prefix,
        forceMoveMarkers: true
      }
    ]);
  });

  it('runs the enabled save and favorite actions', () => {
    const handleSaveFavorite = vi.fn();
    const { rerender } = render(
      <MarkdownViewerView
        controller={makeController({ handleSaveFavorite, sourceLabel: 'README.md' })}
      />
    );

    expect(screen.getByText('README.md')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save as favorite' }));
    expect(handleSaveFavorite).toHaveBeenCalledOnce();

    const handleUnfavorite = vi.fn();
    const handleUpdateFavorite = vi.fn();
    rerender(
      <MarkdownViewerView
        controller={makeController({
          favoriteId: 'favorite-1',
          handleUnfavorite,
          handleUpdateFavorite
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove from favorites' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update favorite' }));

    expect(handleUnfavorite).toHaveBeenCalledOnce();
    expect(handleUpdateFavorite).toHaveBeenCalledOnce();
  });
});
