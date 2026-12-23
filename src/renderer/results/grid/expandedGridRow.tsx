import type { VirtualItem } from '@tanstack/react-virtual';
import type React from 'react';

/**
 * The full-width row under a data row that holds an open object or array cell, every engine's:
 * MongoDB's table view and a SQL JSON cell open the same one. The panel stays at the grid's left
 * edge and as wide as the viewport while the grid scrolls
 * sideways, and its bottom handle drags its height.
 */
export function ExpandedGridRow({
  item,
  rowIndex,
  viewportWidth,
  onResizeStart,
  children
}: {
  item: VirtualItem;
  /** The loaded row the panel belongs to. */
  rowIndex: number;
  viewportWidth: number;
  onResizeStart: (e: React.MouseEvent, rowIndex: number, currentHeight: number) => void;
  /** The panel: `NestedDataViewer`. */
  children: React.ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of the virtual ARIA grid that `ResultGridShell` draws from div elements, each placed by a transform. The rule suggests tr, which cannot sit in that grid: a table row needs a table body, and table layout cannot place rows by transform.
    <div
      role="row"
      tabIndex={-1}
      data-expanded-for={rowIndex}
      className="absolute top-0 left-0 w-full"
      style={{
        height: item.size,
        transform: `translateY(${item.start}px)`
      }}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: the one cell of the grid row above; td needs a table row, for the same reason. */}
      <div
        role="gridcell"
        tabIndex={-1}
        aria-colindex={1}
        className="sticky left-0 h-full flex flex-col"
        style={{ width: viewportWidth }}
      >
        <div className="flex-1 min-h-0">{children}</div>
        {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: a drag target for the inline panel's height, with no keyboard equivalent -- the panel closes with the same key that opened it. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: as above. */}
        <div
          className="tv-expand-resize-handle"
          onMouseDown={(e) => onResizeStart(e, rowIndex, item.size)}
        />
      </div>
    </div>
  );
}
