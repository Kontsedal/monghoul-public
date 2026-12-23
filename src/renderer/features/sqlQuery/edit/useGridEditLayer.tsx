/**
 * The SQL grid's side of an open edit: the row the virtualizer keeps, the
 * scroll to the cell, the focus back to the grid, and the anchored editor's layer.
 *
 * - **The kept row.** The virtualizer always draws the row under edit (`keepEditedRows`), so its
 *   cell stays in the DOM and measurable when the grid scrolls it out. The layer's field lives in
 *   the layer's host, so its text and its focus survive; the layer hides while the cell is out of
 *   the clip and comes back with it.
 * - **The way back.** A key in the hidden layer scrolls the cell into view (`reveal`), as a new edit
 *   does (`useEditScroll`).
 */

import type { ActiveCell } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import type { GridEntry } from '@renderer/features/sqlQuery/json/providerQuery.expansion';
import {
  focusGridHost,
  useEditFocusReturn
} from '@renderer/results/grid/anchoredEditor/useEditFocusReturn';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import type { Virtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import { type RefObject, useRef } from 'react';
import { cellLookOf } from './editLayerParts';
import { SqlEditLayer } from './providerCellEditor';
import { useEditScroll } from './useEditScroll';

/** The index in `entries` of the row under edit, or -1. */
export function editedEntryIndex(
  entries: readonly GridEntry[],
  editing: { rowIndex: number } | null | undefined
): number {
  if (!editing) return -1;
  return entries.findIndex((entry) => entry.type === 'row' && entry.rowIndex === editing.rowIndex);
}

export function useGridEditLayer({
  edit,
  editing,
  entries,
  virtualizer,
  scrollContainerRef,
  displayToOriginalIndex,
  columns,
  setFocusedCell,
  columnById,
  numericColumns,
  isSmall
}: {
  edit: GridEdit | undefined;
  editing: ActiveCell | null | undefined;
  entries: readonly GridEntry[];
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  displayToOriginalIndex: Map<number, number>;
  columns: readonly string[];
  setFocusedCell: React.Dispatch<React.SetStateAction<FocusedCell | null>>;
  columnById: Map<string, SqlColumn>;
  numericColumns: ReadonlySet<string>;
  isSmall: boolean;
}): { layerHostRef?: RefObject<HTMLDivElement | null>; layer?: React.ReactNode } {
  const layerHostRef = useRef<HTMLDivElement>(null);
  const reveal = useEditScroll(editing, entries, virtualizer, scrollContainerRef);
  // Enter and Escape in the field give the focus back to the grid.
  useEditFocusReturn(editing, (closed) => {
    if (!focusGridHost(scrollContainerRef.current)) return;
    const col = columns.indexOf(closed.columnId);
    for (const [row, rowIndex] of displayToOriginalIndex) {
      if (rowIndex === closed.rowIndex && col >= 0) setFocusedCell({ row, col });
    }
  });
  if (!edit) return {};
  return {
    layerHostRef,
    layer: (
      <SqlEditLayer
        edit={edit}
        hostRef={layerHostRef}
        scrollerRef={scrollContainerRef}
        lookOf={(id) => cellLookOf(columnById.get(id)?.category, numericColumns.has(id))}
        isSmall={isSmall}
        onReveal={reveal}
      />
    )
  };
}
