import type { useToast } from '@renderer/components/toast';
import { useGridKeyboard } from '@renderer/results/grid/useGridKeyboard';
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import type { ResultActions } from '@renderer/results/resultViewer.actions';
import { isComplexValue } from '@renderer/results/views/tableView/tableView.controller';
import type {
  FocusedCell,
  RowEntry,
  TableViewProps
} from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import { useCallback } from 'react';
import type { ResultCommandId } from '../resultCommands';

/**
 * The MongoDB table's keyboard: every engine's movement and command matching
 * (`useGridKeyboard`), with MongoDB's five result commands and its Enter and
 * Space: expand an object or an array, edit a simple value.
 */
export interface TableKeyboardArgs {
  focusedCell: FocusedCell | null;
  setFocusedCell: React.Dispatch<React.SetStateAction<FocusedCell | null>>;
  columns: string[];
  rowEntries: RowEntry[];
  startIndex: number;
  maxDisplayIndex: number;
  selection: DocumentSelection;
  displayToOriginalIndex: Map<number, number>;
  displayToVirtualIndex: Map<number, number>;
  virtualizer: { scrollToIndex: (index: number, opts?: { align?: 'auto' }) => void };
  isEditable: boolean;
  onValueEdit?: TableViewProps['onValueEdit'];
  handleToggleRowExpansion: (rowIndex: number, column: string, value: unknown) => void;
  toast: ReturnType<typeof useToast>;
  setShowSearch: (show: boolean) => void;
  onEditDocument?: TableViewProps['onEditDocument'];
  onTogglePreview?: TableViewProps['onTogglePreview'];
  documents: Record<string, unknown>[];
  /** Mod+C runs Copy Value, as the cell's menu does. */
  resultActions: ResultActions | undefined;
}

export function useTableKeyboard(args: TableKeyboardArgs) {
  const {
    focusedCell,
    setFocusedCell,
    columns,
    rowEntries,
    startIndex,
    maxDisplayIndex,
    selection,
    displayToOriginalIndex,
    displayToVirtualIndex,
    virtualizer,
    isEditable,
    onValueEdit,
    handleToggleRowExpansion,
    toast,
    setShowSearch,
    onEditDocument,
    onTogglePreview,
    documents,
    resultActions
  } = args;

  /**
   * The five result commands, for a chord and for the palette. `false` means there was
   * nothing to act on: a chord with nothing to copy stays the browser's copy, and the palette
   * says the command is not available.
   */
  const runResultCommand = useCallback(
    (id: ResultCommandId): boolean => {
      if (columns.length === 0) return false;
      switch (id) {
        case 'result.selectAll':
          selection.selectAllOnPage(true);
          return true;
        case 'result.search':
          setShowSearch(true);
          return true;
        case 'result.editDocument': {
          if (!onEditDocument) return false;
          if (!focusedCell) {
            toast.info('Focus a row first (arrow keys or click)');
            return true;
          }
          const origIdx = displayToOriginalIndex.get(focusedCell.row);
          // origIdx is a global index into the full documents array, not into
          // the page-relative sortedDocs (which is empty past page 1 for it).
          const doc = origIdx === undefined ? undefined : documents[origIdx];
          // The handler checks the `_id` and the write target, and says why it refuses.
          if (origIdx !== undefined && doc) onEditDocument(origIdx, doc);
          return true;
        }
        case 'result.togglePreview':
          if (!onTogglePreview) return false;
          onTogglePreview();
          return true;
        case 'result.copy': {
          if (selection.count > 0) {
            selection.copySelected();
            return true;
          }
          const entry = focusedCell
            ? rowEntries.find((r) => r.type === 'data' && r.displayIndex === focusedCell.row)
            : undefined;
          if (!focusedCell || entry?.type !== 'data') return false;
          const col = columns[focusedCell.col]!;
          const val = entry.doc[col];
          resultActions?.menu.dispatch(
            'result.copyValue',
            resultActions.target('cell', {
              row: { index: entry.originalIndex, document: entry.doc },
              field: {
                path: col,
                editPath: `doc[${entry.originalIndex}].${col}`,
                key: col,
                value: val,
                complex: isComplexValue(val)
              }
            })
          );
          return true;
        }
      }
    },
    [
      columns,
      selection,
      setShowSearch,
      onEditDocument,
      focusedCell,
      toast,
      displayToOriginalIndex,
      documents,
      onTogglePreview,
      rowEntries,
      resultActions
    ]
  );
  /** Enter and Space: expand an object or an array, or edit a simple value with Enter. */
  const onActivate = useCallback(
    (cell: FocusedCell, e: React.KeyboardEvent) => {
      if (e.key === 'F2') return;
      const entry = rowEntries.find((r) => r.type === 'data' && r.displayIndex === cell.row);
      if (entry && entry.type === 'data') {
        const column = columns[cell.col]!;
        const value = entry.doc[column];
        if (isComplexValue(value)) {
          handleToggleRowExpansion(entry.originalIndex, column, value);
        } else if (e.key === 'Enter' && isEditable && onValueEdit) {
          onValueEdit(`doc[${entry.originalIndex}].${column}`, value);
        }
      }
    },
    [rowEntries, columns, isEditable, onValueEdit, handleToggleRowExpansion]
  );

  const { handleKeyDown } = useGridKeyboard({
    focusedCell,
    setFocusedCell,
    colCount: columns.length,
    startIndex,
    maxDisplayIndex,
    selection,
    displayToOriginalIndex,
    displayToVirtualIndex,
    virtualizer,
    runResultCommand,
    onActivate
  });

  return { handleKeyDown };
}
