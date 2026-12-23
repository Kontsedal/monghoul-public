import { type DragEndEvent, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import {
  buildTreeSortableIds,
  handleTreeDragEnd,
  type SidebarTreeNode,
  useTreeDnd
} from '@renderer/components/dndShared';
import { useCallback, useRef } from 'react';

export interface UseSortableSectionArgs<TItem extends { id: string }> {
  items: TItem[];
  treeNodes: SidebarTreeNode[];
  searchTerm: string;
  /** Return true if item matches the current search */
  filterFn: (item: TItem, normalizedSearch: string) => boolean;
  onMoveNode?: (nodeId: string, parentId: string | null, siblingIds: string[]) => void;
}

export function useSortableSection<TItem extends { id: string }>({
  items,
  treeNodes,
  searchTerm,
  filterFn,
  onMoveNode
}: UseSortableSectionArgs<TItem>) {
  const normalizedSearch = searchTerm.toLowerCase().trim();

  const filteredItems = normalizedSearch
    ? items.filter((item) => filterFn(item, normalizedSearch))
    : items;

  const visibleNodes = normalizedSearch
    ? treeNodes.filter((n) => {
        if (n.nodeType === 'folder') return false;
        return filteredItems.some((item) => item.id === n.itemId);
      })
    : treeNodes;

  // DnD
  const isDragEnabled = !normalizedSearch && !!onMoveNode;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const sortableIds = buildTreeSortableIds(visibleNodes, !!normalizedSearch);

  const visibleNodesRef = useRef(visibleNodes);
  visibleNodesRef.current = visibleNodes;

  const {
    dropTargetFolderId,
    dropTargetItemId,
    dropLine,
    activeDragId,
    lastDropZoneRef,
    handleDragStart,
    handleDragOver,
    handleDragCancel,
    resetDragState
  } = useTreeDnd(visibleNodesRef);

  const isActiveDragInFolder =
    !!activeDragId && !!treeNodes.find((n) => n.id === activeDragId)?.parentId;

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const zone = lastDropZoneRef.current;
      resetDragState();
      if (!onMoveNode) return;
      handleTreeDragEnd(event, visibleNodes, onMoveNode, zone);
    },
    [onMoveNode, visibleNodes, resetDragState, lastDropZoneRef]
  );

  /**
   * How deep this node sits, by walking up its parents.
   *
   * The visited set is the same defence the server-side guard and `isDescendantOf` carry: a
   * cycle (A's parent is B, B's parent is A) would never terminate here, and this runs during
   * RENDER — a wrong depth is a cosmetic bug, a non-terminating walk is a frozen window. The
   * server refuses to write a cycle (`sidecar/sidebar/treeCycles.ts`), so this is for data that
   * predates that guard or arrives from outside the app.
   */
  const getDepth = (node: SidebarTreeNode): number => {
    let depth = 0;
    let current = node;
    const seen = new Set<string>([node.id]);
    while (current.parentId) {
      // Counted before the lookup, so a node whose parent is missing from the tree still
      // reports the one level it claims.
      depth++;
      const parent = treeNodes.find((n) => n.id === current.parentId);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
    }
    return depth;
  };

  return {
    normalizedSearch,
    filteredItems,
    visibleNodes,
    isDragEnabled,
    sensors,
    sortableIds,
    dropTargetFolderId,
    dropTargetItemId,
    dropLine,
    activeDragId,
    isActiveDragInFolder,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDragCancel,
    getDepth,
    isEmpty: items.length === 0,
    isSearchEmpty: normalizedSearch.length > 0 && filteredItems.length === 0
  };
}
