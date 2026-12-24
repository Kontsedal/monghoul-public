import {
  DEFAULT_COL_WIDTH,
  EXPANDED_PANEL_DRAG_MAX,
  EXPANDED_PANEL_DRAG_MIN,
  MIN_COL_WIDTH,
  type TableViewController
} from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import { useCallback, useRef, useState } from 'react';
import {
  computeAutoFitWidth,
  createCanvasMeasurer,
  type MeasureRun,
  resolveAutoFitFonts
} from './columnAutoFit';

/**
 * Everything that changes a column's geometry: the drag-to-resize handle, the double-click
 * auto-fit, the expanded panel's own resize, and the pointer-based column reorder.
 *
 * All four write through refs and direct style mutation rather than state, because a resize that
 * re-rendered the grid on every pointer move would drop frames on a wide result — which is what
 * makes them worth keeping together and out of the view body.
 */
export interface TableColumnSizingArgs {
  columnWidths: Map<string, number>;
  setColumnWidths: React.Dispatch<React.SetStateAction<Map<string, number>>>;
  resizeRef: React.RefObject<{ column: string; startX: number; startWidth: number } | null>;
  headerCellRefs: React.RefObject<Map<string, HTMLDivElement>>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  sortedDocs: Record<string, unknown>[];
  isSmall: boolean;
  setExpandedHeights: React.Dispatch<React.SetStateAction<Map<number, number>>>;
  colDragRef: React.RefObject<{
    source: string;
    startX: number;
    didMove: boolean;
    dropTarget: { column: string; side: 'left' | 'right' } | null;
  } | null>;
  wasDraggingRef: React.RefObject<boolean>;
  pinnedColumns: Set<string>;
  setColumnOrder: React.Dispatch<React.SetStateAction<string[] | null>>;
  setDropTarget: React.Dispatch<
    React.SetStateAction<{ column: string; side: 'left' | 'right' } | null>
  >;
  setDragColumn: React.Dispatch<React.SetStateAction<string | null>>;
  /** What a cell draws, for auto-fit; MongoDB's when absent. */
  autoFitRunsOf?: (value: unknown) => MeasureRun[];
  /** A header's text, for auto-fit; the column key when absent. */
  headerTextOf?: (column: string) => string;
}

export function useTableColumnSizing(args: TableColumnSizingArgs) {
  const {
    columnWidths,
    setColumnWidths,
    resizeRef,
    headerCellRefs,
    scrollContainerRef,
    sortedDocs,
    isSmall,
    setExpandedHeights,
    colDragRef,
    wasDraggingRef,
    pinnedColumns,
    setColumnOrder,
    setDropTarget,
    setDragColumn,
    autoFitRunsOf,
    headerTextOf
  } = args;

  const handleResizeStart = useCallback(
    (e: React.MouseEvent, column: string) => {
      e.preventDefault();
      e.stopPropagation();
      const startWidth = columnWidths.get(column) ?? DEFAULT_COL_WIDTH;
      resizeRef.current = { column, startX: e.clientX, startWidth };

      const handle = e.currentTarget as HTMLElement;
      handle.classList.add('tv-resize-handle--active');

      const onMove = (ev: MouseEvent) => {
        const resize = resizeRef.current;
        if (!resize) return;
        const delta = ev.clientX - resize.startX;
        const newWidth = Math.max(MIN_COL_WIDTH, resize.startWidth + delta);
        setColumnWidths((prev) => {
          const next = new Map(prev);
          next.set(resize.column, newWidth);
          return next;
        });
      };

      const onUp = () => {
        resizeRef.current = null;
        handle.classList.remove('tv-resize-handle--active');
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    },
    [columnWidths, setColumnWidths, resizeRef]
  );

  /**
   * Auto-fit one column to its widest rendered value. Separate from the resize handle's
   * double-click so the header context menu (reachable by keyboard) can offer it. The measuring is
   * `columnAutoFit.tsx`: the rendered text in the resolved fonts, plus the header's box and icons.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rule wants `scrollContainerRef.current` tracked, and it cannot be. The ref arrives as a PARAMETER, so the rule cannot see it is a `useRef` and treats `.current` as ordinary state — but mutating a ref does not re-render, so listing it would be a dependency React can never honour. The ref object itself is in the list, which is the stable identity that matters.
  const autoFitColumn = useCallback(
    /** `growOnly`: the fit only widens the column, never narrows it below its width now. */
    (column: string, options?: { growOnly?: boolean }) => {
      const measure = createCanvasMeasurer();
      if (!measure) return;
      const headerEl = headerCellRefs.current.get(column) ?? null;
      const bodyCellEl =
        scrollContainerRef.current?.querySelector('.tv-cell:not(.tv-cell--sticky-idx)') ?? null;
      const newWidth = computeAutoFitWidth({
        column,
        docs: sortedDocs,
        isSmall,
        fonts: resolveAutoFitFonts(isSmall, headerEl, bodyCellEl),
        measure,
        headerEl,
        bodyCellEl,
        ...(autoFitRunsOf ? { runsOf: autoFitRunsOf } : {}),
        ...(headerTextOf ? { headerText: headerTextOf(column) } : {})
      });
      setColumnWidths((prev) => {
        const next = new Map(prev);
        next.set(
          column,
          options?.growOnly ? Math.max(prev.get(column) ?? newWidth, newWidth) : newWidth
        );
        return next;
      });
    },
    [isSmall, sortedDocs, setColumnWidths, headerCellRefs.current.get, autoFitRunsOf, headerTextOf]
  );

  const handleResizeDoubleClick = useCallback(
    (e: React.MouseEvent, column: string) => {
      e.preventDefault();
      e.stopPropagation();
      autoFitColumn(column);
    },
    [autoFitColumn]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: the rule wants `scrollContainerRef.current` tracked, and it cannot be. The ref arrives as a PARAMETER, so the rule cannot see it is a `useRef` and treats `.current` as ordinary state — but mutating a ref does not re-render, so listing it would be a dependency React can never honour. The ref object itself is in the list, which is the stable identity that matters.
  const handleExpandResizeStart = useCallback(
    (e: React.MouseEvent, originalIndex: number, currentHeight: number) => {
      e.preventDefault();
      e.stopPropagation();

      const startY = e.clientY;
      const scrollRect = scrollContainerRef.current?.getBoundingClientRect();

      /*
       * Both go on `document.body`, so both take a level from the z-index scale in
       * `assets/main.css`. `--z-overlay` is the step for something that covers the workspace.
       * The line takes the same level and is appended second, so it paints over the scrim by DOM
       * order.
       */
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:var(--z-overlay);cursor:ns-resize;';
      document.body.appendChild(overlay);

      const line = document.createElement('div');
      line.style.cssText = `position:fixed;height:2px;border-radius:1px;background:var(--color-primary);z-index:var(--z-overlay);pointer-events:none;opacity:0.8;left:${scrollRect?.left ?? 0}px;width:${scrollRect?.width ?? 400}px;top:${e.clientY}px;`;
      document.body.appendChild(line);

      // Wider than the band the estimate holds itself to, on both sides — a drag can always
      // take the panel past the automatic size.
      const MIN_H = EXPANDED_PANEL_DRAG_MIN;
      const MAX_H = EXPANDED_PANEL_DRAG_MAX;

      const onMove = (ev: MouseEvent) => {
        const delta = ev.clientY - startY;
        const clamped = Math.max(MIN_H - currentHeight, Math.min(MAX_H - currentHeight, delta));
        line.style.top = `${startY + clamped}px`;
      };

      const onUp = (ev: MouseEvent) => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        overlay.remove();
        line.remove();

        const delta = ev.clientY - startY;
        const newHeight = Math.max(MIN_H, Math.min(MAX_H, currentHeight + delta));
        if (Math.abs(delta) > 3) {
          setExpandedHeights((prev) => {
            const next = new Map(prev);
            next.set(originalIndex, newHeight);
            return next;
          });
        }
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    },
    [setExpandedHeights]
  );

  // ── Column reorder (pointer-based) ──

  const handleColDragStart = useCallback(
    (e: React.MouseEvent, column: string) => {
      // Don't start drag from resize handle
      if ((e.target as HTMLElement).closest('.tv-resize-handle')) return;
      e.preventDefault(); // prevent text selection during drag

      const sourceIsPinned = pinnedColumns.has(column);
      colDragRef.current = { source: column, startX: e.clientX, didMove: false, dropTarget: null };

      const onMove = (ev: MouseEvent) => {
        const drag = colDragRef.current;
        if (!drag) return;

        // Require a small threshold before starting drag
        if (!drag.didMove && Math.abs(ev.clientX - drag.startX) < 5) return;

        if (!drag.didMove) {
          drag.didMove = true;
          setDragColumn(drag.source);
        }

        // Find which header cell we're over (only same zone: pinned<->pinned or unpinned<->unpinned)
        let newTarget: { column: string; side: 'left' | 'right' } | null = null;
        for (const [col, el] of headerCellRefs.current) {
          if (col === drag.source) continue;
          if (pinnedColumns.has(col) !== sourceIsPinned) continue;
          const rect = el.getBoundingClientRect();
          if (ev.clientX >= rect.left && ev.clientX <= rect.right) {
            const midpoint = rect.left + rect.width / 2;
            const side: 'left' | 'right' = ev.clientX < midpoint ? 'left' : 'right';
            newTarget = { column: col, side };
            break;
          }
        }
        drag.dropTarget = newTarget;
        setDropTarget(newTarget);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);

        const drag = colDragRef.current;
        colDragRef.current = null;

        if (!drag?.didMove) {
          setDragColumn(null);
          setDropTarget(null);
          return;
        }

        // Read drop target from ref (synchronous, no batching issues)
        const dt = drag.dropTarget;
        if (dt) {
          const source = drag.source;
          setColumnOrder((prev) => {
            if (!prev) return prev;
            const next = prev.filter((c) => c !== source);
            let targetIdx = next.indexOf(dt.column);
            if (targetIdx === -1) return prev;
            if (dt.side === 'right') targetIdx += 1;
            next.splice(targetIdx, 0, source);
            return next;
          });
        }

        setDragColumn(null);
        setDropTarget(null);
        // Suppress click (sort) that fires after mouseup
        wasDraggingRef.current = true;
        setTimeout(() => {
          wasDraggingRef.current = false;
        }, 0);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    },
    [
      pinnedColumns,
      setColumnOrder,
      wasDraggingRef,
      setDropTarget,
      colDragRef,
      setDragColumn,
      headerCellRefs.current
    ]
  );

  return {
    handleResizeStart,
    autoFitColumn,
    handleResizeDoubleClick,
    handleExpandResizeStart,
    handleColDragStart
  };
}

/** The MongoDB table's column geometry, with the state of a header's drag and of a resize. */
export function useTableColumnGeometry(
  controller: Pick<
    TableViewController,
    | 'columnWidths'
    | 'setColumnWidths'
    | 'sortedDocs'
    | 'isSmall'
    | 'setExpandedHeights'
    | 'wasDraggingRef'
    | 'pinnedColumns'
    | 'setColumnOrder'
  >,
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
) {
  // Column reordering (pointer-based, no HTML5 DnD)
  const [dragColumn, setDragColumn] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    column: string;
    side: 'left' | 'right';
  } | null>(null);
  const colDragRef = useRef<{
    source: string;
    startX: number;
    didMove: boolean;
    dropTarget: { column: string; side: 'left' | 'right' } | null;
  } | null>(null);
  const headerCellRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const resizeRef = useRef<{ column: string; startX: number; startWidth: number } | null>(null);
  const sizing = useTableColumnSizing({
    columnWidths: controller.columnWidths,
    setColumnWidths: controller.setColumnWidths,
    resizeRef,
    headerCellRefs,
    scrollContainerRef,
    sortedDocs: controller.sortedDocs,
    isSmall: controller.isSmall,
    setExpandedHeights: controller.setExpandedHeights,
    colDragRef,
    wasDraggingRef: controller.wasDraggingRef,
    pinnedColumns: controller.pinnedColumns,
    setColumnOrder: controller.setColumnOrder,
    setDropTarget,
    setDragColumn
  });
  return { ...sizing, headerCellRefs, dragColumn, dropTarget };
}
