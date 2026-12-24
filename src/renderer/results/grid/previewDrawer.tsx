/**
 * The preview drawer at the right of a result grid, for every engine: MongoDB's document
 * preview and a SQL grid's row preview. It draws the splitter on its left edge,
 * the head with its label and its buttons, and the body the engine gives.
 *
 * The splitter is an ARIA window splitter: a drag or Left and Right resize the drawer, and Home
 * and End take it to its narrowest and widest. Left GROWS the drawer, because the handle sits on
 * the drawer's left edge and a drag to the left widens it. The drawer is at least 200px wide, and
 * it leaves 200px of `containerRef` to the grid.
 */
import type React from 'react';
import { useCallback, useRef } from 'react';

/** The narrowest drawer, and the room it leaves to the grid. */
const MIN_WIDTH = 200;

export interface PreviewDrawerProps {
  width: number;
  onWidthChange: (width: number) => void;
  /** The row that holds the grid and the drawer: its width bounds a resize. */
  containerRef: React.RefObject<HTMLElement | null>;
  /** The splitter's name, such as `Resize document preview`. */
  resizeLabel: string;
  /** The head's label: what the drawer shows, or how to focus a row. */
  title: string;
  /** The head's buttons, an Edit and a Close. */
  actions: React.ReactNode;
  children: React.ReactNode;
  'data-testid'?: string;
}

export function PreviewDrawer({
  width,
  onWidthChange,
  containerRef,
  resizeLabel,
  title,
  actions,
  children,
  'data-testid': testId
}: PreviewDrawerProps): React.JSX.Element {
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const handleResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startWidth: width };
      const onMove = (ev: PointerEvent) => {
        if (!dragRef.current || !containerRef.current) return;
        const containerRect = containerRef.current.getBoundingClientRect();
        const delta = dragRef.current.startX - ev.clientX;
        const next = Math.max(
          MIN_WIDTH,
          Math.min(containerRect.width - MIN_WIDTH, dragRef.current.startWidth + delta)
        );
        onWidthChange(next);
      };
      const onUp = () => {
        dragRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [width, onWidthChange, containerRef]
  );

  const handleResizeKey = useCallback(
    (e: React.KeyboardEvent) => {
      const max = (containerRef.current?.getBoundingClientRect().width ?? 800) - MIN_WIDTH;
      const step = e.shiftKey ? 48 : 16;
      let next: number | null = null;
      if (e.key === 'ArrowLeft') next = width + step;
      else if (e.key === 'ArrowRight') next = width - step;
      else if (e.key === 'Home') next = MIN_WIDTH;
      else if (e.key === 'End') next = max;
      if (next === null) return;
      e.preventDefault();
      onWidthChange(Math.max(MIN_WIDTH, Math.min(max, Math.round(next))));
    },
    [width, onWidthChange, containerRef]
  );

  return (
    <>
      {/* The same ARIA splitter as the TreeView's key-column divider. The hover is a class,
          because an inline `backgroundColor` beats a `hover:` rule. */}
      {/* biome-ignore lint/a11y/useSemanticElements: a FOCUSABLE separator is an ARIA window-splitter widget -- it reports a value and moves with the arrow keys. The rule suggests an hr element, which is a thematic break: it carries no value semantics and is not a control. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={resizeLabel}
        aria-valuenow={Math.round(width)}
        aria-valuemin={MIN_WIDTH}
        tabIndex={0}
        data-own-focus-ring
        className="w-1 shrink-0 cursor-col-resize bg-border transition-colors hover:bg-primary focus-visible:bg-primary"
        onPointerDown={handleResizeStart}
        onKeyDown={handleResizeKey}
      />
      <div
        className="flex flex-col h-full shrink-0"
        style={{
          width: `${width}px`,
          backgroundColor: 'var(--color-background)',
          borderLeft: '1px solid var(--color-border)'
        }}
        data-testid={testId}
      >
        <div
          className="flex items-center justify-between shrink-0 px-2 h-7"
          style={{
            borderBottom: '1px solid var(--color-border)',
            backgroundColor: 'var(--color-section-resultViewer-rowAlternateBackground)'
          }}
        >
          <span className="text-10 truncate" style={{ color: 'var(--color-foreground-secondary)' }}>
            {title}
          </span>
          <div className="flex items-center gap-1">{actions}</div>
        </div>
        <div className="flex-1 overflow-hidden">{children}</div>
      </div>
    </>
  );
}
