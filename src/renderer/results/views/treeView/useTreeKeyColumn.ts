/**
 * The width of the tree's key column: the clamp that keeps the value and type columns in view when
 * the panel narrows, and the divider's drag and keys.
 */
import type React from 'react';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { MIN_KEY_AREA_WIDTH, MIN_VALUE_WIDTH, TYPE_COL_WIDTH } from './constants';

export function useTreeKeyColumn({
  containerRef,
  keyColWidth,
  onKeyColWidthChange
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  keyColWidth: number;
  onKeyColWidthChange: (width: number) => void;
}) {
  const [containerWidth, setContainerWidth] = useState(600);
  const isNarrow = containerWidth < 400;
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  /**
   * The clamp below needs the CURRENT key width and callback, but the observer has to be
   * created once — re-subscribing on every drag frame would churn it. With `[]` deps and a
   * direct closure the clamp would compare against the width from FIRST MOUNT, a stale value
   * once the user has dragged the divider.
   */
  const clampInputs = useRef({ keyColWidth, onKeyColWidthChange });
  useEffect(() => {
    clampInputs.current = { keyColWidth, onKeyColWidthChange };
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]!.contentRect.width;
      setContainerWidth(w);
      // Clamp key area to fit: leave room for value(MIN) + type(TYPE_COL)
      const maxKey = w - MIN_VALUE_WIDTH - (w < 400 ? 0 : TYPE_COL_WIDTH) - 16;
      const current = clampInputs.current;
      if (maxKey > 0 && current.keyColWidth > maxKey) {
        current.onKeyColWidthChange(Math.max(MIN_KEY_AREA_WIDTH, maxKey));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      resizeRef.current = { startX: e.clientX, startWidth: keyColWidth };
      const handle = e.currentTarget;
      handle.classList.add('tree-resize-handle--active');

      const onMove = (ev: MouseEvent) => {
        if (!resizeRef.current) return;
        const delta = ev.clientX - resizeRef.current.startX;
        const newWidth = Math.max(MIN_KEY_AREA_WIDTH, resizeRef.current.startWidth + delta);
        onKeyColWidthChange(newWidth);
      };

      const onUp = () => {
        resizeRef.current = null;
        handle.classList.remove('tree-resize-handle--active');
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    },
    [keyColWidth, onKeyColWidthChange]
  );

  /**
   * The widest the key column may be: whatever is left after the value column's minimum and
   * the type column. Same formula the ResizeObserver clamps with, so drag and keyboard agree.
   */
  const maxKeyColWidth = Math.max(
    MIN_KEY_AREA_WIDTH,
    containerWidth - MIN_VALUE_WIDTH - (isNarrow ? 0 : TYPE_COL_WIDTH) - 16
  );

  /**
   * The handle is focusable (`tabIndex={0}`), so it needs a key handler. Arrows nudge,
   * Shift+arrows jump, Home/End go to the bounds.
   */
  const handleResizeKey = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 48 : 16;
      let next: number | null = null;
      if (e.key === 'ArrowLeft') next = keyColWidth - step;
      else if (e.key === 'ArrowRight') next = keyColWidth + step;
      else if (e.key === 'Home') next = MIN_KEY_AREA_WIDTH;
      else if (e.key === 'End') next = maxKeyColWidth;
      if (next === null) return;
      e.preventDefault();
      onKeyColWidthChange(Math.min(maxKeyColWidth, Math.max(MIN_KEY_AREA_WIDTH, next)));
    },
    [keyColWidth, maxKeyColWidth, onKeyColWidthChange]
  );

  return { isNarrow, maxKeyColWidth, handleResizeStart, handleResizeKey };
}
