/** The handle between the list and the detail: a pointer drags it, and the arrow keys move it. */
import type { LogsSplit } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { useCallback } from 'react';

/** The list/detail split bounds. Shared by the drag and the keyboard handler so they cannot drift. */
const SPLIT_MIN_PERCENT = 25;
const SPLIT_MAX_PERCENT = 65;

export function LogsSplitHandle({ split }: { split: LogsSplit }) {
  const handleSplitKey = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 5 : 1;
      let next: number | null = null;
      if (e.key === 'ArrowLeft') next = split.splitPercent - step;
      else if (e.key === 'ArrowRight') next = split.splitPercent + step;
      else if (e.key === 'Home') next = SPLIT_MIN_PERCENT;
      else if (e.key === 'End') next = SPLIT_MAX_PERCENT;
      if (next === null) return;
      e.preventDefault();
      split.setSplitPercent(
        Math.min(SPLIT_MAX_PERCENT, Math.max(SPLIT_MIN_PERCENT, Math.round(next)))
      );
    },
    [split]
  );

  const handleSplitDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startPercent = split.splitPercent;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const container = split.splitContainerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const delta = moveEvent.clientX - startX;
        const deltaPercent = (delta / rect.width) * 100;
        const next = Math.min(
          SPLIT_MAX_PERCENT,
          Math.max(SPLIT_MIN_PERCENT, startPercent + deltaPercent)
        );
        split.setSplitPercent(next);
      };

      const onMouseUp = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    },
    [split]
  );

  return (
    // The same ARIA splitter as the TreeView's key-column divider.
    // biome-ignore lint/a11y/useSemanticElements: a FOCUSABLE separator is an ARIA window-splitter widget -- it reports a value and moves with the arrow keys. The rule suggests an hr element, which is a thematic break: it carries no value semantics and is not a control.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize log list"
      aria-valuenow={Math.round(split.splitPercent)}
      aria-valuemin={SPLIT_MIN_PERCENT}
      aria-valuemax={SPLIT_MAX_PERCENT}
      tabIndex={0}
      data-own-focus-ring
      className="shrink-0 cursor-col-resize flex items-center justify-center hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-primary)]"
      style={{ width: '6px' }}
      onMouseDown={handleSplitDragStart}
      onKeyDown={handleSplitKey}
    />
  );
}
