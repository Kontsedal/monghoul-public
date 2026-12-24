/**
 * The MongoDB table's side of an open edit (the anchored editor): the rows the virtualizer keeps,
 * the way back to a hidden edit, the focus back to the grid
 * when the edit closes, and the anchored editor's layer.
 */

import { findEditedTableCell } from '@renderer/results/components/edit/mongoEditAnchors';
import {
  type MongoEditApi,
  MongoEditLayer
} from '@renderer/results/components/edit/mongoEditLayer';
import { useMongoEditReveal } from '@renderer/results/components/edit/useMongoEditReveal';
import { nodeValueBox } from '@renderer/results/grid/anchoredEditor/layerShapes';
import {
  focusGridHost,
  useEditFocusReturn
} from '@renderer/results/grid/anchoredEditor/useEditFocusReturn';
import { editedCell } from '@renderer/results/resultViewer.inlineEdit';
import type { FocusedCell, RowEntry } from '@renderer/results/views/tableView/tableView.types';
import type { Virtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import type { RefObject } from 'react';

/**
 * The entries of the edited document: its row, and the expanded object's panel under it, where a
 * node edit's anchor is. The virtualizer keeps them drawn (`keepEditedRows`).
 */
export function editedRowEntries(
  rowEntries: readonly RowEntry[],
  editingPath: string | null
): number[] {
  const edited = editedCell(editingPath);
  if (!edited) return [];
  const doc = edited.index ?? 0;
  const kept: number[] = [];
  rowEntries.forEach((entry, i) => {
    if (entry.originalIndex === doc) kept.push(i);
  });
  return kept;
}

/** A node edit from the expanded object's panel (`findEditedTableCell`). */
const NODE_EDIT = /^doc\[\d+\]\..+[.[]/;

export function useTableEditLayer({
  editLayer,
  editingPath,
  rowEntries,
  virtualizer,
  scrollContainerRef,
  layerHostRef,
  columns,
  setFocusedCell,
  isSmall,
  currentPage,
  pageSize,
  onPageChange
}: {
  editLayer: MongoEditApi | undefined;
  editingPath: string | null;
  rowEntries: readonly RowEntry[];
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  layerHostRef: RefObject<HTMLDivElement | null>;
  columns: readonly string[];
  setFocusedCell: React.Dispatch<React.SetStateAction<FocusedCell | null>>;
  isSmall: boolean;
  currentPage: number | undefined;
  pageSize: number | undefined;
  onPageChange: ((page: number) => void) | undefined;
}): { layerHostRef?: RefObject<HTMLDivElement | null>; layer?: React.ReactNode } {
  const reveal = useMongoEditReveal({
    editingPath,
    indexOf: (path) => {
      const kept = editedRowEntries(rowEntries, path);
      // A node edit comes back to its panel, when the panel is open; any other to the row.
      const panel = kept.find((i) => rowEntries[i]?.type === 'expanded');
      return (NODE_EDIT.test(path) ? panel : undefined) ?? kept[0] ?? -1;
    },
    rows: rowEntries,
    virtualizer,
    scrollerRef: scrollContainerRef,
    findAnchor: findEditedTableCell,
    currentPage,
    pageSize,
    onPageChange
  });
  // Enter and Escape in the field give the focus back to the grid, on the edited cell.
  useEditFocusReturn(editingPath, (closed) => {
    if (!focusGridHost(scrollContainerRef.current)) return;
    const edited = editedCell(closed);
    const col = edited ? columns.indexOf(edited.column) : -1;
    const row = rowEntries.find(
      (entry) => entry.type === 'data' && entry.originalIndex === (edited?.index ?? 0)
    );
    if (row?.type === 'data' && col >= 0) setFocusedCell({ row: row.displayIndex, col });
  });
  if (!editLayer) return {};
  return {
    layerHostRef,
    layer: (
      <MongoEditLayer
        edit={editLayer}
        hostRef={layerHostRef}
        scrollerRef={scrollContainerRef}
        findAnchor={findEditedTableCell}
        shape={nodeValueBox}
        isSmall={isSmall}
        onReveal={reveal}
      />
    )
  };
}
