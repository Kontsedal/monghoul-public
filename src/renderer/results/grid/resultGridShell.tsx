// biome-ignore-all lint/a11y/useSemanticElements: the grid, its rows and its rowgroup are divs
// wearing ARIA roles because real table elements are not available in this DOM: the virtualizer's
// absolutely-positioned wrapper div sits between the rowgroup and the row, and the HTML parser
// hoists a div out of a table.
/**
 * The result grid's shell, for every engine: the keyboard host with its
 * bars, the scroll shadow overlay, the scroller, the `role="grid"` with its sticky header slot,
 * and the virtualized row group. The engine's view gives the bars, the header and each virtual
 * item.
 */
import type { VirtualItem } from '@tanstack/react-virtual';
import type React from 'react';
import type { ReactNode } from 'react';

export interface ResultGridShellProps {
  onKeyDown: (e: React.KeyboardEvent) => void;
  /** Rows are selected: the grid draws its selection mode. */
  selectionMode: boolean;
  /** The selection bar and the find bar, above the scroller. */
  bars: ReactNode;
  scrollShadowRef: React.Ref<HTMLDivElement>;
  scrollContainerRef: React.Ref<HTMLDivElement>;
  colCount: number;
  rowCount: number;
  totalRowWidth: number;
  /** The sticky header row. */
  header: ReactNode;
  /** The row group's height, the virtualizer's total size. */
  totalSize: number;
  items: VirtualItem[];
  renderItem: (item: VirtualItem) => ReactNode;
  /** Menus and popovers, after the scroller. */
  overlays: ReactNode;
  /**
   * The anchored editor's layer, drawn in a host over the scroll area. The host clips the layer to
   * the grid's panel and follows both fullscreen modes, and it
   * is inside the keyboard host, so the field is in the grid's keyboard context. No host is drawn
   * without `layerHostRef`.
   */
  layer?: ReactNode;
  layerHostRef?: React.Ref<HTMLDivElement> | undefined;
  /**
   * A right-click on the grid's empty places (below the rows, right of the columns, the header's
   * empty part and its corner cell), or the menu key with no focused cell: the result's own menu.
   * A row or a cell opens its own menu first.
   */
  onBackgroundContextMenu?: (e: React.MouseEvent) => void;
}

/**
 * Whether a right-click landed on the grid's empty places, not on a row, a cell or a bar. The
 * target is an `Element`, so the corner's search icon (an SVG) counts; the fillers right of the
 * columns carry `data-grid-empty`.
 */
function onEmptyPlace(target: EventTarget, host: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (target === host || target.getAttribute('data-testid') === 'table-scroll') return true;
  if (target.hasAttribute('data-grid-empty')) return true;
  const role = target.getAttribute('role');
  if (role === 'grid' || role === 'rowgroup') return true;
  // The header row's empty part, and its corner cell (the find button's cell).
  if (role === 'row' && target.closest('[role="rowgroup"]') === null) return true;
  const corner = target.closest('[role="columnheader"]');
  return corner !== null && corner.parentElement?.firstElementChild === corner;
}

export function ResultGridShell({
  onKeyDown,
  selectionMode,
  bars,
  scrollShadowRef,
  scrollContainerRef,
  colCount,
  rowCount,
  totalRowWidth,
  header,
  totalSize,
  items,
  renderItem,
  overlays,
  layer,
  layerHostRef,
  onBackgroundContextMenu
}: ResultGridShellProps): React.JSX.Element {
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: this wrapper is the table's keyboard host, not an affordance. The GRID inside carries the roles; this element also holds the search bar and the selection bar, so it cannot be the grid itself.
    // biome-ignore lint/a11y/noStaticElementInteractions: same -- its only handler is the keyboard interface described above.
    <div
      data-testid="table-view-container"
      data-kb-context="table"
      data-own-focus-ring
      className={`h-full flex flex-col${selectionMode ? ' tv--selection-mode' : ''}`}
      // This element IS the table's keyboard interface, not a stray tab stop: it hosts
      // `data-kb-context="table"` and the view's only `onKeyDown`, so dropping the tabIndex drops
      // every table hotkey: arrow navigation, selection, copy, edit.
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the table's keyboard host, see above
      tabIndex={0}
      onKeyDown={onKeyDown}
      onContextMenu={
        onBackgroundContextMenu
          ? (e) => {
              if (onEmptyPlace(e.target, e.currentTarget)) onBackgroundContextMenu(e);
            }
          : undefined
      }
    >
      {bars}

      <div className="relative flex-1 min-h-0">
        <div ref={scrollShadowRef} className="absolute inset-0 pointer-events-none z-[11]" />
        <div ref={scrollContainerRef} data-testid="table-scroll" className="overflow-auto h-full">
          {/* The grid proper. It is this element and not the outer wrapper because a `role="grid"`
              may only contain rows and rowgroups, and the wrapper also holds the search bar and
              the selection bar. `aria-colcount` counts the index gutter as a column, since it is
              a real cell in every row. */}
          <div
            role="grid"
            aria-label="Query results"
            aria-colcount={colCount}
            aria-rowcount={rowCount}
            style={{ minWidth: totalRowWidth }}
          >
            {header}

            <div role="rowgroup" className="w-full relative" style={{ height: totalSize }}>
              {items.map(renderItem)}
            </div>
          </div>
        </div>
        {layerHostRef && (
          <div
            ref={layerHostRef}
            data-edit-layer
            className="absolute inset-0 overflow-hidden pointer-events-none z-[12]"
          >
            {layer}
          </div>
        )}
      </div>

      {overlays}
    </div>
  );
}

/**
 * The positioning wrapper of one virtual row: `role="presentation"`, so it does not sit in the
 * accessibility tree between the rowgroup and the row it positions.
 */
export function GridRowFrame({
  item,
  children
}: {
  item: VirtualItem;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      role="presentation"
      className="absolute top-0 left-0 w-full"
      style={{ height: item.size, transform: `translateY(${item.start}px)` }}
    >
      {children}
    </div>
  );
}
