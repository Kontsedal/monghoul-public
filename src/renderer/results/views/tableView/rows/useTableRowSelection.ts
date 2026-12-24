/** The table's multi-select, over the documents of its page. */
import {
  type DocumentSelection,
  useDocumentSelection
} from '@renderer/results/hooks/useDocumentSelection';
import type { TableViewController } from '@renderer/results/views/tableView/tableView.types';
import { useCallback } from 'react';

export function useTableRowSelection({
  selection: selectionState,
  displayToOriginalIndex,
  pageDocumentIndices,
  getSelectedDocs,
  resultActions
}: Pick<
  TableViewController,
  | 'selection'
  | 'displayToOriginalIndex'
  | 'pageDocumentIndices'
  | 'getSelectedDocs'
  | 'resultActions'
>): DocumentSelection {
  // Multi-select. Shift ranges are anchored in *display* order, so resolveRange
  // maps the visual range back to the original document indices the set holds.
  return useDocumentSelection({
    state: selectionState,
    resolveRange: useCallback(
      (fromOrder: number, toOrder: number) => {
        const [low, high] = fromOrder <= toOrder ? [fromOrder, toOrder] : [toOrder, fromOrder];
        const out: number[] = [];
        for (let i = low; i <= high; i++) {
          const origIdx = displayToOriginalIndex.get(i);
          if (origIdx !== undefined) out.push(origIdx);
        }
        return out;
      },
      [displayToOriginalIndex]
    ),
    pageDocumentIndices,
    getSelectedDocs,
    actions: resultActions,
    plainClickSelects: true
  });
}
