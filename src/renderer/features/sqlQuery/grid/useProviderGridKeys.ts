/**
 * The SQL grid's keys over the shared `useGridKeyboard`: the result commands (Ctrl+F, Ctrl+A,
 * Ctrl+C), and Enter and F2, which open the editor on an editable cell and otherwise warn why it
 * cannot be edited. On an expandable JSON cell, Enter and Space toggle its panel as on a MongoDB
 * tab; Space does nothing on a plain cell. Typing on an editable cell opens the editor with that
 * character. Ctrl or Cmd+I toggles the focused row's preview drawer (`result.togglePreview`).
 */

import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import {
  type ProviderGrid,
  RESULT_CANNOT_BE_EDITED_TEXT
} from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { GridMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { useGridKeyboard } from '@renderer/results/grid/useGridKeyboard';
import type { useRowSelectionGestures } from '@renderer/results/grid/useRowSelectionGestures';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import { useCallback, useEffect } from 'react';

type KeyboardArgs = Parameters<typeof useGridKeyboard>[0];

export interface ProviderGridKeysArgs
  extends Omit<
    KeyboardArgs,
    'colCount' | 'runResultCommand' | 'onActivate' | 'onTypeChar' | 'selection'
  > {
  /** The grid's row selection: the keys select the page and copy the selection. */
  selection: ReturnType<typeof useRowSelectionGestures>;
  grid: ProviderGrid;
  menus: GridMenus;
  edit: GridEdit | undefined;
  operationId: string;
  /** The shown column IDs, in order. */
  columns: string[];
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  /** Opens or closes a JSON cell's panel. */
  toggleExpansion: (rowIndex: number, columnId: string) => void;
}

/**
 * Opens the editor on an editable cell, else a warning that says why the value cannot be edited
 * (no value window on a double-click). Shared by Enter, F2 and the double-click.
 * The value stays readable through the menu's Inspect Value and Copy.
 */
export function editOrWarn(
  grid: ProviderGrid,
  edit: GridEdit | undefined,
  rowIndex: number,
  columnId: string,
  caret: 'select' | 'end' = 'select'
): void {
  const reason = edit ? edit.start(rowIndex, columnId, { caret }) : RESULT_CANNOT_BE_EDITED_TEXT;
  if (reason !== null) grid.warnNotEditable(reason);
}

export function useProviderGridKeys(args: ProviderGridKeysArgs) {
  const {
    grid,
    menus,
    edit,
    operationId,
    columns,
    selection,
    focusedCell,
    displayToOriginalIndex,
    searchInputRef,
    toggleExpansion
  } = args;
  const { expansion, layout } = grid;

  // The drawer shows the focused row: its index in the loaded rows and its shown number.
  const focusedRow = focusedCell ? displayToOriginalIndex.get(focusedCell.row) : undefined;
  const focusedNumber = focusedCell ? focusedCell.row + 1 : undefined;
  useEffect(() => {
    layout.setFocusedRow(
      focusedRow === undefined || focusedNumber === undefined
        ? null
        : { rowIndex: focusedRow, rowNumber: focusedNumber }
    );
  }, [layout, focusedRow, focusedNumber]);

  const copySelection = useCallback(() => {
    menus.dispatch('result.copySelectionTsv', { kind: 'selection', operationId });
  }, [menus, operationId]);

  // The result commands: Ctrl+F opens the find bar, Ctrl+A selects the page, Ctrl+C copies the
  // selection or the focused cell's value.
  const runResultCommand = useCallback(
    (id: string): boolean => {
      if (columns.length === 0) return false;
      switch (id) {
        case 'result.selectAll':
          selection.selectAllOnPage(true);
          return true;
        case 'result.search':
          grid.setShowSearch(true);
          searchInputRef.current?.focus();
          return true;
        case 'result.togglePreview':
          layout.togglePreview();
          return true;
        case 'result.copy': {
          if (selection.count > 0) {
            copySelection();
            return true;
          }
          if (!focusedCell) return false;
          const rowIndex = displayToOriginalIndex.get(focusedCell.row);
          const columnId = columns[focusedCell.col];
          if (rowIndex === undefined || !columnId) return false;
          return menus.dispatch('result.copyValue', {
            kind: 'cell',
            operationId,
            rowIndex,
            columnId
          });
        }
        default:
          return false;
      }
    },
    [
      columns,
      selection,
      grid,
      copySelection,
      focusedCell,
      displayToOriginalIndex,
      menus,
      operationId,
      searchInputRef,
      layout
    ]
  );
  const onActivate = useCallback(
    (cell: FocusedCell, e: React.KeyboardEvent) => {
      const rowIndex = displayToOriginalIndex.get(cell.row);
      const columnId = columns[cell.col];
      if (rowIndex === undefined || !columnId) return;
      if (e.key !== 'F2' && expansion.expandableValue(rowIndex, columnId) !== undefined) {
        toggleExpansion(rowIndex, columnId);
        return;
      }
      // F2 puts the caret at the end of the text; Enter selects the text.
      if (e.key !== ' ')
        editOrWarn(grid, edit, rowIndex, columnId, e.key === 'F2' ? 'end' : 'select');
    },
    [displayToOriginalIndex, columns, grid, edit, expansion, toggleExpansion]
  );
  // A typed character opens the editor with it, on a cell that can be edited only.
  // Any other cell does nothing and warns nothing: one warning a keystroke would be noise.
  const onTypeChar = useCallback(
    (cell: FocusedCell, e: React.KeyboardEvent): boolean => {
      const rowIndex = displayToOriginalIndex.get(cell.row);
      const columnId = columns[cell.col];
      if (!edit || rowIndex === undefined || !columnId || !edit.canEdit(columnId)) return false;
      // A JSON node's edit keeps its text: a letter on the grid does not replace it.
      // A cell's edit open elsewhere stages first (`start`).
      if (edit.active.peek()?.target === 'node') return false;
      return edit.start(rowIndex, columnId, { seed: e.key }) === null;
    },
    [displayToOriginalIndex, columns, edit]
  );
  const { handleKeyDown } = useGridKeyboard({
    ...args,
    colCount: columns.length,
    runResultCommand,
    onActivate,
    onTypeChar
  });
  return { handleKeyDown, copySelection };
}
