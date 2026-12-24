/**
 * The presentation atoms the two log windows share: the collapsible code block, the search-match
 * highlighter, the pager and the list's load-failure state.
 *
 * They live here and not in `logsModal.view.tsx` because the AI views importing back into the
 * Logs view would be an import cycle, the kind `bun run cycles` fails on.
 */

import { type DisplayFormat, formatForDisplay, formattedNow } from '@renderer/editor/displayFormat';
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import { Button } from '@renderer/primitives/form/button';
import { SIZE_DERIVED_LINE_HEIGHT } from '@renderer/theme';
import { useEffect, useMemo, useState } from 'react';
import {
  MdChevronLeft,
  MdChevronRight,
  MdContentCopy,
  MdExpandMore,
  MdRefresh
} from 'react-icons/md';

/**
 * The pager both lists share: the record range, then previous and next.
 *
 * It shows "51–100 of 237", which names the records and not only the page. Rendered only when
 * there is more than one page.
 */
export function LogPager({
  page,
  totalPages,
  totalCount,
  pageSize,
  onPrev,
  onNext
}: {
  page: number;
  totalPages: number;
  totalCount: number | undefined;
  pageSize: number;
  onPrev: () => void;
  onNext: () => void;
}) {
  if (totalPages <= 1) return null;
  const total = totalCount ?? 0;
  const first = page * pageSize + 1;
  const last = Math.min(total, (page + 1) * pageSize);
  return (
    <div
      className="px-3 py-1.5 border-t flex items-center justify-between gap-2 shrink-0"
      style={{ borderTopColor: 'var(--color-border)' }}
      data-testid="log-pager"
    >
      <span
        className="text-11 tabular-nums"
        style={{ color: 'var(--color-foreground-secondary)' }}
        aria-live="polite"
      >
        {first.toLocaleString()}–{last.toLocaleString()} of {total.toLocaleString()}
      </span>
      <div className="flex items-center gap-1">
        <Button
          onClick={onPrev}
          disabled={page === 0}
          variant="secondary"
          size="xs"
          aria-label="Previous page"
          title="Previous page (PgUp)"
        >
          <MdChevronLeft size={14} />
        </Button>
        <Button
          onClick={onNext}
          disabled={page >= totalPages - 1}
          variant="secondary"
          size="xs"
          aria-label="Next page"
          title="Next page (PgDn)"
        >
          <MdChevronRight size={14} />
        </Button>
      </div>
    </div>
  );
}

/**
 * A list that could not load. A failed read has no rows either, so without this a sidecar that
 * did not answer would read as "No operation logs yet".
 */
export function ListLoadError({
  title,
  detail,
  onRetry
}: {
  title: string;
  detail: string;
  onRetry: () => void;
}) {
  return (
    <div className="px-4 py-10 flex flex-col items-center gap-2 text-center" role="alert">
      <span className="text-xs font-medium" style={{ color: 'var(--color-error)' }}>
        {title}
      </span>
      <span
        className="text-10 font-mono break-all max-w-full"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {detail}
      </span>
      <Button onClick={onRetry} variant="secondary" size="xs">
        <MdRefresh size={13} />
        Try again
      </Button>
    </div>
  );
}

/** The message a failed read carries, for `ListLoadError`'s second line. */
export function loadErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'The request failed.';
}

/** Wraps every occurrence of `search` in `text`, case-insensitively. */
export function highlightText(text: string, search: string): React.ReactNode {
  if (!search) return text;
  const lowerText = text.toLowerCase();
  const lowerSearch = search.toLowerCase();
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let idx = lowerText.indexOf(lowerSearch);
  while (idx !== -1) {
    if (idx > lastIdx) parts.push(text.slice(lastIdx, idx));
    parts.push(
      <span
        key={idx}
        style={{
          backgroundColor: 'color-mix(in srgb, var(--color-highlight) 30%, transparent)',
          borderRadius: '2px',
          padding: '0 1px'
        }}
      >
        {text.slice(idx, idx + search.length)}
      </span>
    );
    lastIdx = idx + search.length;
    idx = lowerText.indexOf(lowerSearch, lastIdx);
  }
  if (lastIdx < text.length) parts.push(text.slice(lastIdx));
  return parts.length > 0 ? parts : text;
}

const CODE_BLOCK_FONT_SIZE = 12;
/** The height a code block reserves per line: the line height Monaco draws at this size. */
const CODE_BLOCK_LINE_HEIGHT = Math.round(CODE_BLOCK_FONT_SIZE * SIZE_DERIVED_LINE_HEIGHT);

/**
 * `code` laid out for reading by `format`, or `code` itself with no format and until the layout is
 * known. A text formatted before draws formatted on its first render, so a log opened a second
 * time does not change under the reader.
 */
function useDisplayCode(
  code: string,
  format: DisplayFormat | undefined,
  width: number | undefined
): string {
  const [, setDone] = useState(0);
  const known = format === undefined ? undefined : formattedNow(code, format, width);
  const waits = format !== undefined && known === undefined;
  useEffect(() => {
    if (!waits || format === undefined) return;
    let live = true;
    void formatForDisplay(code, format, width).then(() => {
      // The result is kept by then: one more render reads it.
      if (live) setDone((count) => count + 1);
    });
    return () => {
      live = false;
    };
  }, [code, format, width, waits]);
  return known ?? code;
}

export function CodeBlock({
  title,
  code: stored,
  language = 'javascript',
  format,
  formatWidth,
  onCopy,
  maxHeightPx = 240,
  truncated,
  collapsed,
  onToggleCollapse
}: {
  title: string;
  code: string;
  language?: 'javascript' | 'json' | 'sql' | 'plaintext';
  /**
   * Lays the code out for reading (`displayFormat.ts`). Give it only for a whole text: a cut
   * prefix shows as stored. Copy copies the text as the block shows it.
   */
  format?: DisplayFormat;
  /** The line width in characters for MongoDB code, for a pane narrower than the editor's 100. */
  formatWidth?: number;
  onCopy: (code: string) => void;
  maxHeightPx?: number;
  truncated?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const isCollapsed = collapsed ?? false;
  const code = useDisplayCode(stored, format, formatWidth);
  const lineCount = code.split('\n').length;
  const calculatedHeight = lineCount * CODE_BLOCK_LINE_HEIGHT + 20;
  const height = Math.min(maxHeightPx, Math.max(58, calculatedHeight));
  const needsScroll = calculatedHeight > maxHeightPx;

  const preview = code.replace(/\s+/g, ' ').slice(0, 80);

  /*
   * Memoised because `@monaco-editor/react` re-applies `updateOptions` whenever the object
   * IDENTITY changes, and a modal that re-renders on every keystroke in its filter field rebuilt
   * an inline literal each time. `fontSize: CODE_BLOCK_FONT_SIZE` is what the block renders at,
   * and `calculatedHeight` above reserves `CODE_BLOCK_LINE_HEIGHT` per line to match.
   */
  const editorOptions = useMemo<
    import('monaco-editor').editor.IStandaloneEditorConstructionOptions
  >(
    () => ({
      lineNumbers: 'off',
      folding: true,
      foldingHighlight: false,
      showFoldingControls: 'mouseover',
      fontSize: CODE_BLOCK_FONT_SIZE,
      lineDecorationsWidth: 8,
      lineNumbersMinChars: 0,
      glyphMargin: false,
      wordWrap: language === 'json' ? 'on' : 'off',
      padding: { top: 10, bottom: 10 },
      scrollbar: {
        vertical: needsScroll ? 'auto' : 'hidden',
        horizontal: 'auto',
        verticalScrollbarSize: 6,
        horizontalScrollbarSize: 6
      }
    }),
    [language, needsScroll]
  );

  return (
    <div>
      <div className="flex items-center gap-1 mb-1.5">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="text-10 font-mono uppercase flex items-center gap-0.5 cursor-pointer hover:opacity-80"
          style={{ color: 'var(--color-foreground-secondary)' }}
          aria-expanded={!isCollapsed}
          aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${title}`}
        >
          {isCollapsed ? <MdChevronRight size={14} /> : <MdExpandMore size={14} />}
          {title}
        </button>
        {isCollapsed && (
          <span
            className="text-10 truncate flex-1 min-w-0 font-mono"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {preview}
          </span>
        )}
      </div>
      {!isCollapsed && (
        <>
          <div
            className="relative group/code rounded border overflow-hidden"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <button
              type="button"
              onClick={() => onCopy(code)}
              className="absolute top-1.5 right-1.5 p-1 rounded opacity-0 group-hover/code:opacity-100 focus-within:opacity-100 transition-[opacity,color,background-color] duration-150 z-10 border border-[var(--color-border-control)] bg-background-tertiary text-foreground-tertiary hover:bg-hover hover:text-foreground-secondary"
              title="Copy to clipboard"
              aria-label={`Copy ${title} to clipboard`}
            >
              <MdContentCopy size={12} />
            </button>
            <LazyMonacoViewer
              value={code}
              language={language}
              height={height}
              editorOptions={editorOptions}
            />
          </div>
          {truncated && (
            <div className="text-10 mt-1 italic" style={{ color: 'var(--color-warning)' }}>
              Response was truncated (exceeded size limit)
            </div>
          )}
        </>
      )}
    </div>
  );
}
