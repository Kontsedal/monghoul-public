import type React from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdInfoOutline } from 'react-icons/md';

/**
 * The frame every sidebar hover card renders inside, and the arithmetic that decides where it
 * goes.
 *
 * Its own module because the collection, database, index, schema and connection cards all need
 * it: having it live in one of them and be imported by the others is a runtime import cycle the
 * moment that one re-exports the others back.
 */
export interface PreviewCardProps {
  anchorRect: DOMRect;
  sidebarRight?: number;
}

export function getCardPosition(anchorRect: DOMRect, sidebarRight?: number) {
  const cardWidth = 220;
  const cardHeight = 160;
  const gap = 8;

  const rightEdge = sidebarRight ?? anchorRect.right;
  const leftEdge = sidebarRight != null ? sidebarRight - anchorRect.width : anchorRect.left;

  const fitsRight = rightEdge + gap + cardWidth < window.innerWidth;
  const left = fitsRight ? rightEdge + gap : leftEdge - cardWidth - gap;

  const idealTop = anchorRect.top + anchorRect.height / 2 - cardHeight / 2;
  const top = Math.max(8, Math.min(idealTop, window.innerHeight - cardHeight - 8));

  return { left, top, cardWidth };
}

export function CardShell({
  left,
  top,
  width,
  children
}: {
  left: number;
  top: number;
  width: number;
  children: React.ReactNode;
}) {
  // `getCardPosition` places a card as if it were 160px high; a taller one (the connection card)
  // moves up by its measured height, so it never ends past the window.
  const ref = useRef<HTMLDivElement>(null);
  const [placedTop, setPlacedTop] = useState(top);
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight ?? 0;
    setPlacedTop(Math.max(8, Math.min(top, window.innerHeight - height - 8)));
  }, [top]);
  return createPortal(
    <div
      ref={ref}
      data-testid="sidebar-preview-card"
      className="animate-popover-in fixed z-popover rounded-lg border pointer-events-none"
      style={{
        left: `${left}px`,
        top: `${placedTop}px`,
        width: `${width}px`,
        backgroundColor: 'var(--color-background-tertiary)',
        borderColor: 'var(--color-border)',
        backdropFilter: 'blur(8px)'
      }}
    >
      <div className="p-2.5 space-y-1.5">{children}</div>
    </div>,
    document.body
  );
}

export function SuggestionRow({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <MdInfoOutline
        size={11}
        style={{ color: 'var(--color-foreground-tertiary)', opacity: 0.6 }}
      />
      <span className="text-10 italic" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {text}
      </span>
    </div>
  );
}
