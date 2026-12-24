import { tabIconFor } from '@renderer/components/tabs/tabIcons';
import type { TabType } from '@shared/types';
import type { FC } from 'react';

interface TabDragPreviewProps {
  /** Plain-text tab title. The preview never renders the rich label. */
  text?: string;
  /** The tab's connection color, if it has one. */
  color?: string;
  /** The tab's kind, which picks the leading glyph. */
  tabType?: TabType;
}

/**
 * The drag preview, rendered by both `DragOverlay`s (the `Tabs` component's and
 * `TabDragProvider`'s), so the two cannot drift. A flat copy of the tab: no scale or tilt, which
 * would also change its hit geometry. A neutral border, because the type glyph already carries the
 * connection colour (`.wiki/guides/ui-guide.md`). No close button or MCP badge.
 *
 * `w-max` is required: `DragOverlay` sizes its wrapper from the dragged tab, which collapses to
 * `w-0` during the drag, so a preview with no intrinsic width would render as bare padding.
 * `max-w-[220px]` caps it and the title truncates.
 */
export const TabDragPreview: FC<TabDragPreviewProps> = ({ text, color, tabType }) => {
  const TypeIcon = tabType ? tabIconFor(tabType) : undefined;
  return (
    <div className="flex items-center gap-1.5 h-[30px] w-max max-w-[220px] px-3 rounded-[3px] text-xs font-medium whitespace-nowrap cursor-grabbing opacity-95 bg-background-tertiary text-foreground border border-border-hover">
      {TypeIcon && (
        <TypeIcon
          size={12}
          className="shrink-0"
          style={{ color: color ?? 'var(--color-foreground-tertiary)' }}
        />
      )}
      <span className="truncate">{text || 'Tab'}</span>
    </div>
  );
};
