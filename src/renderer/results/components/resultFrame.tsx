/**
 * The result panel's frame and states for every engine, so the MongoDB viewer and a SQL draft's
 * result area share the header band, content, pagination bar and fullscreen modes. Collapsed (under
 * 32 px) shows only `collapsedLabel`; short (under 100 px) drops the pagination bar. Window
 * fullscreen portals over the window (with the macOS title-bar drag region); tab fullscreen portals
 * into the tab's overlay. A state with no result goes through `ResultStateFrame`, so fullscreen
 * still fills and has a way out.
 */
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { Loader } from '@renderer/primitives/feedback/loader';
import type { ResultFullscreenMode } from '@shared/types';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdFullscreenExit } from 'react-icons/md';

export interface ResultFrameProps {
  /** The header band; `null` when the result has none. */
  header: ReactNode;
  /** Lines between the header and the content (a script's captured output). */
  logs?: ReactNode;
  /** Drawn over the content, at the panel's density (the Add row form). */
  overlay?: (small: boolean) => ReactNode;
  content: ReactNode;
  /** The pagination bar, or `null` for a view that has none. */
  pagination: ReactNode;
  /** What a collapsed panel says, as `12 results`. */
  collapsedLabel: string;
  fullscreen: ResultFullscreenMode | null;
  tabFullscreenTarget: HTMLElement | null;
  needsTitleBarTopPadding: boolean;
  isSmall: boolean;
  /**
   * The panel was dragged to a sliver, which draws no content: an open edit in the content has no
   * place. SQL stages it; MongoDB cancels it.
   */
  onCollapse?: () => void;
}

export function ResultFrame({
  header,
  logs,
  overlay,
  content,
  pagination,
  collapsedLabel,
  fullscreen,
  tabFullscreenTarget,
  needsTitleBarTopPadding,
  isSmall,
  onCollapse
}: ResultFrameProps): React.JSX.Element {
  // The panel's own height: a user can drag the split down to a sliver.
  const containerRef = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState(Infinity);
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const ro = new ResizeObserver(() => {
      setPanelHeight(node.getBoundingClientRect().height);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  const isCollapsed = panelHeight < 32;
  const isShort = panelHeight < 100;
  // The latest handler, read when the panel collapses: a new handler is no new collapse.
  const collapseHandler = useRef(onCollapse);
  collapseHandler.current = onCollapse;
  const collapsed = isCollapsed && fullscreen === null;
  useEffect(() => {
    if (collapsed) collapseHandler.current?.();
  }, [collapsed]);

  const paginationBlock = pagination ? <div className="shrink-0">{pagination}</div> : null;

  // Window fullscreen: a portal to document.body over the whole window.
  if (fullscreen === 'window') {
    return (
      <>
        <div className="flex flex-col h-full" data-testid="result-viewer" />
        {createPortal(
          <div
            className="fixed inset-0 z-fullscreen flex flex-col"
            style={{ backgroundColor: 'var(--color-background)' }}
          >
            {needsTitleBarTopPadding && <div className="h-7 shrink-0" data-tauri-drag-region />}
            <div className="shrink-0">{header}</div>
            <div className="flex-1 overflow-hidden relative">
              {overlay?.(false)}
              {content}
            </div>
            {paginationBlock}
          </div>,
          document.body
        )}
      </>
    );
  }

  // Tab fullscreen: a portal to the tab's overlay container.
  if (fullscreen === 'tab' && tabFullscreenTarget) {
    return (
      <>
        <div className="flex flex-col h-full" data-testid="result-viewer" />
        {createPortal(
          <div className="flex flex-col h-full">
            <div className="shrink-0">{header}</div>
            <div className="flex-1 overflow-hidden relative">
              {overlay?.(false)}
              {content}
            </div>
            {paginationBlock}
          </div>,
          tabFullscreenTarget
        )}
      </>
    );
  }

  return (
    <div ref={containerRef} className="flex flex-col h-full" data-testid="result-viewer">
      {!isCollapsed && <div className="shrink-0">{header}</div>}

      {!isCollapsed && logs}

      {!isCollapsed && (
        <div className="flex-1 overflow-hidden relative">
          {overlay?.(isSmall)}
          {content}
        </div>
      )}

      {isCollapsed && (
        <div
          className="flex-1 flex items-center justify-center text-10"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          {collapsedLabel}
        </div>
      )}

      {!isShort && paginationBlock}
    </div>
  );
}

/**
 * A state with no rows, in fullscreen: the frame still fills the tab or the window, with a band
 * that leaves it, so a fullscreen result never becomes a blank panel with no way out. Out of
 * fullscreen the state shows as it is.
 */
export function ResultStateFrame({
  fullscreen,
  onExit,
  tabFullscreenTarget,
  needsTitleBarTopPadding,
  children
}: {
  fullscreen: ResultFullscreenMode | null;
  onExit: () => void;
  tabFullscreenTarget: HTMLElement | null;
  needsTitleBarTopPadding: boolean;
  children: ReactNode;
}): React.JSX.Element {
  if (fullscreen === null) return <>{children}</>;
  return (
    <ResultFrame
      header={
        <div
          className="flex items-center justify-end border-b px-3 py-1"
          style={{
            backgroundColor: 'var(--color-section-resultViewer-headerBackground)',
            borderColor: 'var(--color-section-resultViewer-headerBorder)'
          }}
        >
          {/* The header's exit button (`resultHeader.tsx`'s `FullscreenDropdown`). */}
          <ToolbarButton
            data-testid="result-fullscreen-btn"
            onClick={onExit}
            title={fullscreen === 'window' ? 'Exit fullscreen (Esc)' : 'Exit fullscreen'}
            active
            className="py-0.5"
          >
            <MdFullscreenExit size={16} />
          </ToolbarButton>
        </div>
      }
      content={children}
      pagination={null}
      collapsedLabel=""
      fullscreen={fullscreen}
      tabFullscreenTarget={tabFullscreenTarget}
      needsTitleBarTopPadding={needsTitleBarTopPadding}
      isSmall={false}
    />
  );
}

/**
 * A run is on: the spinner, the elapsed seconds once there are some, and how far a run of several
 * parts got (`detail`, such as a SQL script's "Statement 3 of 12").
 */
export function ResultRunning({
  elapsed,
  detail
}: {
  elapsed: string | null;
  detail?: string | null;
}): React.JSX.Element {
  return (
    <div className="flex justify-center items-center h-full p-10" data-testid="result-running">
      <div className="flex flex-col items-center gap-3">
        <Loader size="small" />
        {elapsed && (
          <span
            className="text-10 tabular-nums"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {elapsed}s
          </span>
        )}
        {detail && (
          <span
            className="text-11"
            style={{ color: 'var(--color-foreground-secondary)' }}
            data-testid="result-running-detail"
          >
            {detail}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * One line in the middle of the panel: nothing ran yet (`Run a query to see results`), or a state
 * an engine names (a cancelled run, a result that was not saved).
 */
export function ResultMessage({
  children,
  logs,
  action,
  'data-testid': testId
}: {
  children: ReactNode;
  logs?: ReactNode;
  /** A button under the words, such as a stopped Redis command's Run again. */
  action?: ReactNode;
  'data-testid'?: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col h-full">
      {logs}
      <div className="flex flex-col justify-center items-center gap-3 flex-1 p-8">
        <span
          className="text-12 text-center"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid={testId}
        >
          {children}
        </span>
        {action}
      </div>
    </div>
  );
}

/** The text before anything ran, on every engine. */
export const NOT_RUN_TEXT = 'Run a query to see results';
