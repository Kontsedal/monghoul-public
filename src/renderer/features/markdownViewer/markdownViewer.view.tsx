// `editor/lazy`, not the `@renderer/editor` barrel: the barrel side-effect imports every
// editor, so one value import of it puts monaco (4339 KB) in this chunk. See `editor/lazy.tsx`.

import { TabToolbar } from '@renderer/components/tabToolbar';
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import { SegmentedGroup, type SegmentedOption } from '@renderer/primitives/form/segmentedGroup';
import type { editor as MonacoEditorNS } from 'monaco-editor';
import React, { memo, type ReactNode, useMemo } from 'react';
import {
  MdBookmark,
  MdBookmarkBorder,
  MdCheckBox,
  MdCode,
  MdEdit,
  MdFormatBold,
  MdFormatItalic,
  MdFormatListBulleted,
  MdFormatListNumbered,
  MdFormatQuote,
  MdFormatStrikethrough,
  MdHorizontalRule,
  MdImage,
  MdLink,
  MdSync,
  MdTableChart,
  MdVerticalSplit,
  MdVisibility
} from 'react-icons/md';
import Markdown, { type Components, defaultUrlTransform } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import SimpleBar from 'simplebar-react';
import { type LoadImage, MarkdownImage } from './markdownImage';
import type { useMarkdownViewerController, ViewMode } from './useMarkdownViewerController';

type Controller = ReturnType<typeof useMarkdownViewerController>;

function insertAround(
  editor: MonacoEditorNS.IStandaloneCodeEditor,
  before: string,
  after: string,
  placeholder: string
) {
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!selection || !model) return;

  const selectedText = model.getValueInRange(selection);
  const text = selectedText || placeholder;
  const newText = `${before}${text}${after}`;

  editor.executeEdits('markdown-format', [
    { range: selection, text: newText, forceMoveMarkers: true }
  ]);

  if (!selectedText) {
    const startPos = selection.getStartPosition();
    const newStart = model.getPositionAt(model.getOffsetAt(startPos) + before.length);
    const newEnd = model.getPositionAt(
      model.getOffsetAt(startPos) + before.length + placeholder.length
    );
    editor.setSelection({
      startLineNumber: newStart.lineNumber,
      startColumn: newStart.column,
      endLineNumber: newEnd.lineNumber,
      endColumn: newEnd.column
    });
  }
  editor.focus();
}

function insertAtLineStart(editor: MonacoEditorNS.IStandaloneCodeEditor, prefix: string) {
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!selection || !model) return;

  const startLine = selection.startLineNumber;
  const endLine = selection.endLineNumber;
  const edits = [];

  for (let line = startLine; line <= endLine; line++) {
    const lineContent = model.getLineContent(line);
    if (lineContent.startsWith(prefix)) {
      edits.push({
        range: {
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn: prefix.length + 1
        },
        text: '',
        forceMoveMarkers: true
      });
    } else {
      edits.push({
        range: {
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn: 1
        },
        text: prefix,
        forceMoveMarkers: true
      });
    }
  }

  editor.executeEdits('markdown-format', edits);
  editor.focus();
}

function insertBlock(editor: MonacoEditorNS.IStandaloneCodeEditor, text: string) {
  const selection = editor.getSelection();
  if (!selection) return;

  editor.executeEdits('markdown-format', [{ range: selection, text, forceMoveMarkers: true }]);
  editor.focus();
}

interface FormatAction {
  icon: ReactNode;
  title: string;
  action: (editor: MonacoEditorNS.IStandaloneCodeEditor) => void;
}

const FORMAT_ACTIONS: FormatAction[] = [
  {
    icon: <MdFormatBold size={13} />,
    title: 'Bold',
    action: (ed) => insertAround(ed, '**', '**', 'bold text')
  },
  {
    icon: <MdFormatItalic size={13} />,
    title: 'Italic',
    action: (ed) => insertAround(ed, '_', '_', 'italic text')
  },
  {
    icon: <MdFormatStrikethrough size={13} />,
    title: 'Strikethrough',
    action: (ed) => insertAround(ed, '~~', '~~', 'strikethrough')
  },
  {
    icon: <MdCode size={13} />,
    title: 'Code',
    action: (ed) => insertAround(ed, '`', '`', 'code')
  },
  {
    icon: <MdLink size={13} />,
    title: 'Link',
    action: (ed) => insertAround(ed, '[', '](url)', 'link text')
  },
  {
    icon: <MdImage size={13} />,
    title: 'Image',
    action: (ed) => insertBlock(ed, '![alt text](image-url)')
  },
  {
    icon: <MdFormatListBulleted size={13} />,
    title: 'Bullet list',
    action: (ed) => insertAtLineStart(ed, '- ')
  },
  {
    icon: <MdFormatListNumbered size={13} />,
    title: 'Numbered list',
    action: (ed) => insertAtLineStart(ed, '1. ')
  },
  {
    icon: <MdCheckBox size={13} />,
    title: 'Task list',
    action: (ed) => insertAtLineStart(ed, '- [ ] ')
  },
  {
    icon: <MdFormatQuote size={13} />,
    title: 'Blockquote',
    action: (ed) => insertAtLineStart(ed, '> ')
  },
  {
    icon: <MdHorizontalRule size={13} />,
    title: 'Horizontal rule',
    action: (ed) => insertBlock(ed, '\n---\n')
  },
  {
    icon: <MdTableChart size={13} />,
    title: 'Table',
    action: (ed) =>
      insertBlock(
        ed,
        '| Header 1 | Header 2 | Header 3 |\n| --- | --- | --- |\n| Cell 1 | Cell 2 | Cell 3 |\n'
      )
  }
];

// Group format actions for visual separation (inline, link/image, list, block)
const FORMAT_GROUP_BREAKS = [4, 6, 10];

/**
 * Edit / Split / Preview. The icons stay, unlike the Users / Roles switch: this toolbar also
 * holds up to twelve formatting buttons and two dividers, so three segments here are under the
 * width pressure Slow Queries is under, not the two-word comfort of the Users tab.
 */
/**
 * GitHub's schema, plus `data:` for an image's address: a `data:` image is part of the note and
 * makes no request, and the window's policy allows it. An image from the internet is shown by
 * `MarkdownImage` only on the user's Load.
 */
const PREVIEW_SCHEMA = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.['src'] ?? []), 'data']
  }
};

/** react-markdown's own address check, which drops `data:`, but keeping an image's `data:` URL. */
const keepDataImages = (url: string, key: string) =>
  key === 'src' && /^data:image\//i.test(url) ? url : defaultUrlTransform(url);

const MODE_OPTIONS: SegmentedOption<ViewMode>[] = [
  { key: 'edit', label: 'Edit', icon: MdEdit },
  { key: 'split', label: 'Split', icon: MdVerticalSplit },
  { key: 'preview', label: 'Preview', icon: MdVisibility }
];

/**
 * The preview renders markdown, not raw HTML: `rehype-raw` would let an AI assistant's output reach
 * an HTML parser. react-markdown drops an HTML node (an `<a>` renders as its text, an `<img>` as
 * nothing); markdown's own links and images still work. `rehype-sanitize` stays, on the default
 * GitHub schema: it refuses a `javascript:` URL in a markdown link and keeps `language-*` on
 * `<code>`. Order: sanitize, then `rehype-highlight` last, so the highlighter's markup survives.
 * Skipping raw HTML also keeps `parse5` off the boot path.
 */
/**
 * The preview's own elements. One object for each `loadImage`, so a redraw while the note is
 * edited keeps the same component types, and a loaded image keeps its state.
 */
function previewComponents(loadImage: LoadImage): Components {
  return {
    a: ({ children, ...props }) => (
      <a {...props} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ),
    input: ({ ...props }) => <input {...props} disabled className="markdown-checkbox" />,
    img: ({ src, alt, title }) => (
      <MarkdownImage
        src={typeof src === 'string' ? src : undefined}
        alt={alt}
        title={title}
        load={loadImage}
      />
    )
  };
}

export const MarkdownPreview = ({
  content,
  loadImage
}: {
  content: string;
  loadImage: LoadImage;
}) => {
  const components = useMemo(() => previewComponents(loadImage), [loadImage]);
  return (
    <SimpleBar className="h-full" style={{ maxHeight: '100%' }}>
      <div className="markdown-preview px-5 py-4 max-w-4xl mx-auto">
        <Markdown
          remarkPlugins={[remarkGfm, remarkBreaks]}
          urlTransform={keepDataImages}
          rehypePlugins={[[rehypeSanitize, PREVIEW_SCHEMA], rehypeHighlight]}
          components={components}
        >
          {content}
        </Markdown>
      </div>
    </SimpleBar>
  );
};

export const MarkdownViewerView = memo(function MarkdownViewerView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  if (!ctrl.tab) return null;

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: 'var(--color-background)' }}>
      {/*
        `TabToolbar` owns the box and the `ml-auto` that puts the source label and the favourite
        actions on the right. `guides/tab-conventions.md` is the rule.
      */}
      <TabToolbar
        right={
          <>
            {ctrl.sourceLabel && (
              <span
                className="text-10 truncate shrink min-w-0"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                {ctrl.sourceLabel}
              </span>
            )}

            <div
              className="toolbar-divider h-4 w-px shrink-0"
              style={{ backgroundColor: 'var(--color-border)' }}
            />

            {ctrl.favoriteId ? (
              <>
                <button
                  type="button"
                  onClick={ctrl.handleUnfavorite}
                  disabled={ctrl.removeFavoriteMutationIsPending}
                  className="shrink-0 px-1 rounded transition-[color,background-color,transform] duration-200 disabled:opacity-30 disabled:cursor-not-allowed active:scale-95 text-warning bg-transparent enabled:hover:bg-hover"
                  title="Remove from favorites"
                  aria-label="Remove from favorites"
                >
                  <MdBookmark size={16} />
                </button>
                <button
                  type="button"
                  onClick={ctrl.handleUpdateFavorite}
                  disabled={ctrl.syncFromTabMutationIsPending}
                  className="shrink-0 px-1 rounded transition-[color,background-color,transform] duration-200 disabled:opacity-30 disabled:cursor-not-allowed active:scale-95 text-foreground-tertiary bg-transparent enabled:hover:text-foreground enabled:hover:bg-hover"
                  title="Update favorite with current content"
                  aria-label="Update favorite"
                >
                  <MdSync size={16} />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={ctrl.handleSaveFavorite}
                disabled={!ctrl.displayContent.trim()}
                className="shrink-0 p-1 rounded transition-[color,background-color,transform] duration-200 disabled:opacity-30 disabled:cursor-not-allowed active:scale-95 text-foreground-tertiary bg-transparent enabled:hover:text-warning enabled:hover:bg-hover"
                title="Save as favorite"
                aria-label="Save as favorite"
              >
                <MdBookmarkBorder size={16} />
              </button>
            )}
          </>
        }
      >
        {/* Mode toggle, on the shared primitive. A chosen segment is a selection, not a submit
            action. See `MODE_OPTIONS` above. */}
        <SegmentedGroup
          options={MODE_OPTIONS}
          value={ctrl.mode}
          onChange={ctrl.handleModeChange}
          ariaLabel="View mode"
          testIdPrefix="markdown-mode"
        />

        {ctrl.showEditor && (
          <div
            className="toolbar-divider h-4 w-px shrink-0"
            style={{ backgroundColor: 'var(--color-border)' }}
          />
        )}

        {ctrl.showEditor &&
          FORMAT_ACTIONS.map((action, i) => (
            <React.Fragment key={action.title}>
              {FORMAT_GROUP_BREAKS.includes(i) && (
                <div
                  className="toolbar-divider h-4 w-px shrink-0"
                  style={{ backgroundColor: 'var(--color-border)' }}
                />
              )}
              <button
                type="button"
                onClick={() => {
                  if (ctrl.editorRef.current) action.action(ctrl.editorRef.current);
                }}
                title={action.title}
                aria-label={action.title}
                className="shrink-0 p-1 rounded transition-[color,background-color,transform] duration-200 active:scale-95 text-foreground-tertiary bg-transparent hover:text-foreground hover:bg-hover"
              >
                {action.icon}
              </button>
            </React.Fragment>
          ))}
      </TabToolbar>

      <div className="flex-1 overflow-hidden flex">
        {ctrl.showEditor && (
          <div
            className={`overflow-hidden${ctrl.mode === 'split' ? ' w-1/2 border-r' : ' flex-1'}`}
            style={ctrl.mode === 'split' ? { borderColor: 'var(--color-border)' } : undefined}
          >
            <LazyMonacoViewer
              value={ctrl.displayContent}
              language="markdown"
              readOnly={false}
              onChange={ctrl.handleContentChange}
              editorOptions={ctrl.monacoEditorOptions}
              onEditorMount={ctrl.handleEditorMount}
            />
          </div>
        )}
        {ctrl.showPreview && (
          <div
            className={ctrl.mode === 'split' ? 'w-1/2 overflow-hidden' : 'flex-1 overflow-hidden'}
          >
            <MarkdownPreview content={ctrl.displayContent} loadImage={ctrl.loadRemoteImage} />
          </div>
        )}
      </div>
    </div>
  );
});
