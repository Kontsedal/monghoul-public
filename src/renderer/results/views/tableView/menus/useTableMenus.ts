/**
 * The table's two context menus: a row's or a cell's, with its target taken when the menu opens,
 * and a column header's.
 */
import { type MenuSection, useContextMenu } from '@renderer/components/menu';
import { useTransitionEffect } from '@renderer/hooks/useTransitionEffect';
import { useReferenceMenu } from '@renderer/results/components/references/referenceLinks';
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import { isExpandable } from '@renderer/results/values/extendedJSONValues';
import type {
  ContextData,
  TableViewController
} from '@renderer/results/views/tableView/tableView.types';
import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { buildTableContextMenuSections, buildTableHeaderMenuSections } from '../tableContextMenu';

export function useTableMenus({
  controller,
  selection,
  autoFitColumn
}: {
  controller: Pick<
    TableViewController,
    | 'getSelectedDocs'
    | 'resultActions'
    | 'resultGeneration'
    | 'pinnedColumns'
    | 'togglePinColumn'
    | 'sortState'
    | 'setSort'
  >;
  selection: DocumentSelection;
  autoFitColumn: (column: string) => void;
}) {
  const {
    getSelectedDocs,
    resultActions,
    resultGeneration,
    pinnedColumns,
    togglePinColumn,
    sortState,
    setSort
  } = controller;
  const contextMenu = useContextMenu<ContextData>();
  // Header context menu
  const headerMenu = useContextMenu<{ column: string }>();

  /**
   * The menu's target is captured here, when it opens: the result's
   * generation, the row and the cell. Inside a selection of several rows the menu acts on the
   * selection; a right-click outside a non-empty selection makes the clicked row the selection.
   */
  /*
   * The rows' memo compares no callback, so a row keeps the handler it was last drawn with. A
   * handler that closed over the selection would open the row's menu, not the bulk menu, on a
   * right click in a selection. This one reads the selection of now.
   */
  const selectionNow = useRef({ selection, getSelectedDocs });
  selectionNow.current = { selection, getSelectedDocs };
  const handleContextMenu = useCallback(
    (e: React.MouseEvent, ctxData: ContextData) => {
      if (!resultActions || ctxData.type === 'background') return;
      const { selection, getSelectedDocs } = selectionNow.current;
      const rowIdx = ctxData.rowIndex;
      const inSelection = selection.selected.has(rowIdx);
      if (inSelection && selection.count > 1) {
        const documents = getSelectedDocs(selection.selected);
        contextMenu.open(e, { ...ctxData, target: resultActions.target('bulk', { documents }) });
        return;
      }
      if (!inSelection) resultActions.selectForMenu(rowIdx);
      const row = { index: rowIdx, document: ctxData.document };
      const target =
        ctxData.type === 'cell'
          ? resultActions.target('cell', {
              row,
              field: {
                path: ctxData.column,
                editPath: `doc[${rowIdx}].${ctxData.column}`,
                key: ctxData.column,
                value: ctxData.value,
                complex: isExpandable(ctxData.value)
              }
            })
          : resultActions.target('row', { row });
      contextMenu.open(e, { ...ctxData, target });
    },
    [contextMenu, resultActions]
  );
  // A new result closes an open menu: its rows may now hold other documents.
  const closeContextMenu = contextMenu.close;
  useTransitionEffect(() => {
    closeContextMenu();
  }, [resultGeneration, closeContextMenu]);

  const referenceMenu = useReferenceMenu(contextMenu.position);
  const contextMenuSections = useMemo(
    (): MenuSection[] =>
      buildTableContextMenuSections({
        contextData: contextMenu.data,
        resultActions,
        referenceMenu
      }),
    [contextMenu.data, resultActions, referenceMenu]
  );

  const headerMenuSections = useMemo(
    (): MenuSection[] =>
      buildTableHeaderMenuSections({
        headerData: headerMenu.data,
        pinnedColumns,
        togglePinColumn,
        autoFitColumn,
        sortState,
        setSort,
        copyColumnName: (column) => resultActions?.copyColumnName(column)
      }),
    [
      headerMenu.data,
      pinnedColumns,
      togglePinColumn,
      autoFitColumn,
      sortState,
      setSort,
      resultActions
    ]
  );

  return { contextMenu, contextMenuSections, handleContextMenu, headerMenu, headerMenuSections };
}
