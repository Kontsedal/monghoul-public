import { SyntaxHighlightedJSON } from '@renderer/results/values/extendedJSONDisplay';
import type React from 'react';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

type PopoverPosition = { top?: number; bottom?: number; left: number };

/**
 * The preview that shows over an object or array cell after 400 ms of hover, every engine's:
 * MongoDB's table view and a SQL JSON cell share it. It does not show over a row whose panel is
 * open, and a scroll or an expand closes it.
 */
export function useComplexCellHover({
  scrollContainerRef,
  isExpanded,
  computePosition
}: {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** True when the row's panel is open: the preview would show what the panel shows. */
  isExpanded: (rowIndex: number) => boolean;
  computePosition: (rect: DOMRect) => PopoverPosition;
}) {
  const [hover, setHover] = useState<{ value: unknown; column: string; rect: DOMRect } | null>(
    null
  );
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isExpandedRef = useRef(isExpanded);
  isExpandedRef.current = isExpanded;

  const stopTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = undefined;
  }, []);

  const onHover = useCallback(
    (column: string, value: unknown, rect: DOMRect, rowIndex: number) => {
      if (isExpandedRef.current(rowIndex)) return;
      stopTimer();
      timerRef.current = setTimeout(() => {
        setHover({ value, column, rect });
      }, 400);
    },
    [stopTimer]
  );

  /** Close the preview and stop a pending one: the pointer left, or a panel opened or closed. */
  const dismiss = useCallback(() => {
    stopTimer();
    setHover(null);
  }, [stopTimer]);

  // A pending preview does not outlive the grid.
  useEffect(() => stopTimer, [stopTimer]);

  // A scroll moves the cell away from the preview.
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      stopTimer();
      setHover((prev) => (prev ? null : prev));
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollContainerRef, stopTimer]);

  const position = useMemo(
    () => (hover ? computePosition(hover.rect) : null),
    [hover, computePosition]
  );

  const popover: React.ReactNode =
    hover && position ? (
      <div className="tv-hover-popover" style={position}>
        <div className="tv-hover-popover__header">{hover.column}</div>
        <div className="tv-hover-popover__content">
          <SyntaxHighlightedJSON value={hover.value} maxLines={22} />
        </div>
      </div>
    ) : null;

  return { onHover, dismiss, popover };
}
