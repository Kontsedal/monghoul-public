/**
 * The context menu of the tree's rows: its target, taken when the menu opens, and its sections.
 */
import { type MenuSection, useContextMenu } from '@renderer/components/menu';
import { useTransitionEffect } from '@renderer/hooks/useTransitionEffect';
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import type {
  ContextData,
  TreeViewController
} from '@renderer/results/views/treeView/treeView.types';
import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { useReferenceMenu } from '../../components/references/referenceLinks';
import { buildTreeContextMenuSections, treeMenuTarget } from './treeContextMenu';

export function useTreeRowMenu(
  {
    getSelectedDocs,
    resultActions,
    resultGeneration
  }: Pick<TreeViewController, 'getSelectedDocs' | 'resultActions' | 'resultGeneration'>,
  selection: DocumentSelection
) {
  const contextMenu = useContextMenu<ContextData>();

  /**
   * The menu's target is captured here, when it opens. Inside a selection of
   * several documents the menu acts on the selection; a right-click outside a non-empty selection
   * makes the clicked document the selection.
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
      if (!resultActions) return;
      const { selection, getSelectedDocs } = selectionNow.current;
      const index = ctxData.documentIndex;
      const inSelection = selection.selected.has(index);
      if (inSelection && selection.count > 1) {
        const documents = getSelectedDocs(selection.selected);
        contextMenu.open(e, { ...ctxData, target: resultActions.target('bulk', { documents }) });
        return;
      }
      if (!inSelection) resultActions.selectForMenu(index);
      contextMenu.open(e, { ...ctxData, target: treeMenuTarget(resultActions, ctxData) });
    },
    [contextMenu, resultActions]
  );
  // A new result closes an open menu: its rows may now hold other documents.
  const closeContextMenu = contextMenu.close;
  useTransitionEffect(() => {
    closeContextMenu();
  }, [resultGeneration, closeContextMenu]);

  // The Database Map's references: the context menu's Show Referenced Document.
  const referenceMenu = useReferenceMenu(contextMenu.position);

  const contextMenuSections = useMemo(
    (): MenuSection[] =>
      buildTreeContextMenuSections({
        contextData: contextMenu.data,
        resultActions,
        referenceMenu
      }),
    [contextMenu.data, resultActions, referenceMenu]
  );

  return { contextMenu, contextMenuSections, handleContextMenu };
}
