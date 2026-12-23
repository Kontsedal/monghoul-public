import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import {
  type ProviderGrid,
  RESULT_CANNOT_BE_EDITED_TEXT
} from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { GridMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { ExpandedGridRow } from '@renderer/results/grid/expandedGridRow';
import {
  NestedDataViewer,
  type NestedNodeRef
} from '@renderer/results/views/tableView/nestedDataViewer';
import type { VirtualItem } from '@tanstack/react-virtual';
import type React from 'react';
import { useCallback, useMemo } from 'react';

/**
 * The open JSON panel under a row of a SQL result: MongoDB's
 * `NestedDataViewer`. A double-click on a leaf opens the anchored editor's layer on that node's
 * row (`edit.node`), as a cell's double-click does, or a warning that
 * says why the value cannot be edited. The layer's frame marks the node under edit, and the
 * cell keeps its editing outline. A right-click opens
 * MongoDB's node menu over the SQL result (`menus.node`).
 */
export function ProviderJsonPanel({
  item,
  rowIndex,
  columnId,
  value,
  field,
  grid,
  menus,
  edit,
  isSmall,
  search,
  operationId,
  viewportWidth,
  onResizeStart,
  onClose
}: {
  item: VirtualItem;
  rowIndex: number;
  columnId: string;
  value: unknown;
  /** The column's name: the tree's root. */
  field: string;
  grid: ProviderGrid;
  menus: GridMenus;
  /** The draft's edits; without it, or without a node edit, the tree is read only. */
  edit?: GridEdit;
  isSmall: boolean;
  search: string;
  operationId: string;
  viewportWidth: number;
  onResizeStart: (e: React.MouseEvent, rowIndex: number, currentHeight: number) => void;
  onClose: () => void;
}): React.JSX.Element {
  const onEditNode = useCallback(
    (ref: NestedNodeRef) => {
      const reason = edit?.node
        ? edit.node.start(rowIndex, columnId, ref.segments, ref.path)
        : RESULT_CANNOT_BE_EDITED_TEXT;
      if (reason !== null) grid.warnNotEditable(reason);
    },
    [edit, grid, rowIndex, columnId]
  );
  const nodeMenu = useMemo(
    () => ({
      sections: (ref: NestedNodeRef) =>
        menus.node.sectionsFor({
          kind: 'node',
          operationId,
          rowIndex,
          columnId,
          segments: ref.segments,
          path: ref.path,
          key: ref.key
        })
    }),
    [menus, operationId, rowIndex, columnId]
  );
  return (
    <ExpandedGridRow
      item={item}
      rowIndex={rowIndex}
      viewportWidth={viewportWidth}
      onResizeStart={onResizeStart}
    >
      <NestedDataViewer
        value={value}
        field={field}
        isSmall={isSmall}
        onClose={onClose}
        searchTerm={search}
        noBottomRadius
        resultGeneration={operationId}
        onEditNode={onEditNode}
        nodeMenu={nodeMenu}
        // A leaf of a read-only result warns on a double-click, with no edit hint.
        editTitle={edit?.node && edit.canEdit(columnId) ? 'Double-click to edit' : ''}
      />
    </ExpandedGridRow>
  );
}
