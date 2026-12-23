import { DndContext, DragOverlay } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  CompactDragOverlay,
  type DropVerdict,
  type DropZone,
  RootDropZone,
  snapCenterToCursor
} from '@renderer/components/dndShared';
import { cn } from '@renderer/utils/cn';
import React, { useCallback, useId, useMemo } from 'react';
import { flattenVisibleNodes, treeRowCollision } from './treeDnd';
import type { TreeNode, TreeStyleOptions } from './treeItem';
import { SortableRootItem, TreeItemComponent } from './treeItem';
import { useTreeCursor } from './useTreeCursor';
import { useTreeDrag } from './useTreeDrag';
import { useTreeKeys } from './useTreeKeys';

export type { TreeNode } from './treeItem';

export interface TreeProps {
  nodes: TreeNode[];
  expandedIds?: string[];
  defaultExpandedIds?: string[];
  onExpandedChange?: (expandedIds: string[]) => void;
  onClick?: (event: React.MouseEvent, itemId: string) => void;
  /**
   * Enter on the focused row, else `onClick`. A click only focuses, so a double click does not
   * flicker.
   */
  onActivate?: (itemId: string) => void;
  /**
   * Double click and Space on the focused row call this one function, so the two cannot disagree.
   */
  onDoubleClick?: (event: React.MouseEvent, itemId: string) => void;
  onContextMenu?: (event: React.MouseEvent, itemId: string) => void;
  className?: string;
  styleOptions?: TreeStyleOptions;
  focusedId?: string | null;
  activeItemId?: string | null;
  /** Enable drag-to-reorder for root-level nodes (shorthand: all root IDs become sortable) */
  sortableRoots?: boolean;
  /** Explicit list of sortable node IDs at any depth (overrides sortableRoots) */
  sortableIds?: string[];
  /** Callback when root nodes are reordered. Receives new ordered list of root node IDs */
  onRootReorder?: (orderedIds: string[]) => void;
  /** Callback with raw active/over IDs on drag end (takes priority over onRootReorder) */
  onRootDragEnd?: (activeId: string, overId: string, zone?: DropZone) => void;
  /**
   * A zone forces it, `null` uses the geometry, `'none'` refuses the pair. Also asked of
   * `TREE_ROOT_DROP_ID`.
   */
  overrideDropZone?: (activeId: string, overId: string) => DropVerdict;
  /** The virtual cursor moved, for the hover card; no DOM focus event follows it. */
  onKeyboardFocusChange?: (itemId: string | null) => void;
  /** F5 is always prevented: an unhandled F5 reloads the app. */
  onRefresh?: (itemId: string) => void;
  /** Shift+F5 on the keyboard-focused row: a wider refresh, such as a connection's Refresh All. */
  onRefreshAll?: (itemId: string) => void;
  /** Shift+F10 or the Menu key; `anchor` is in viewport pixels. The tree keeps its cursor. */
  onMenuKey?: (itemId: string, anchor: { x: number; y: number }) => void;
}

export const Tree: React.FC<TreeProps> = ({
  nodes,
  expandedIds: controlledExpandedIds,
  defaultExpandedIds = [],
  onExpandedChange,
  onClick,
  onActivate,
  onDoubleClick,
  onContextMenu,
  className,
  styleOptions,
  focusedId,
  activeItemId,
  sortableRoots = false,
  sortableIds: sortableIdsProp,
  onRootReorder,
  onRootDragEnd,
  overrideDropZone,
  onKeyboardFocusChange,
  onRefresh,
  onRefreshAll,
  onMenuKey
}) => {
  const [internalExpandedIds, setInternalExpandedIds] =
    React.useState<string[]>(defaultExpandedIds);
  // Namespaces the rows' DOM ids per Tree instance — see `TreeItemProps.rowIdPrefix`.
  const rowIdPrefix = `tree${useId()}`;

  const expandedIds =
    controlledExpandedIds !== undefined ? controlledExpandedIds : internalExpandedIds;
  const expandedSet = useMemo(() => new Set(expandedIds), [expandedIds]);

  const visibleNodeIds = useMemo(
    () => flattenVisibleNodes(nodes, expandedSet),
    [nodes, expandedSet]
  );

  const handleToggle = useCallback(
    (id: string) => {
      const newExpandedIds = expandedSet.has(id)
        ? expandedIds.filter((expandedId) => expandedId !== id)
        : [...expandedIds, id];

      if (controlledExpandedIds !== undefined && onExpandedChange) {
        onExpandedChange(newExpandedIds);
      } else {
        setInternalExpandedIds(newExpandedIds);
        if (onExpandedChange) {
          onExpandedChange(newExpandedIds);
        }
      }
    },
    [expandedIds, expandedSet, controlledExpandedIds, onExpandedChange]
  );

  const cursor = useTreeCursor({
    visibleNodeIds,
    activeItemId,
    onMenuKey,
    onKeyboardFocusChange
  });
  const { keyboardFocusedId } = cursor;
  const handleKeyDown = useTreeKeys({
    nodes,
    visibleNodeIds,
    expandedSet,
    onToggle: handleToggle,
    cursor,
    actions: { onClick, onActivate, onDoubleClick, onRefresh, onRefreshAll }
  });

  // Compute effective sortable IDs: explicit prop takes priority, then sortableRoots shorthand
  const sortableIds = useMemo(() => {
    if (sortableIdsProp) return sortableIdsProp;
    if (sortableRoots) return nodes.map((n) => n.id);
    return [];
  }, [sortableIdsProp, sortableRoots, nodes]);

  const sortableIdSet = useMemo(() => new Set(sortableIds), [sortableIds]);

  const drag = useTreeDrag({ nodes, overrideDropZone, onRootReorder, onRootDragEnd });

  /** Both ids and a commit callback, or `useSortable` would run outside a `DndContext`. */
  const hasDnd = sortableIds.length > 0 && Boolean(onRootReorder || onRootDragEnd);

  const renderNodes = () =>
    nodes.map((node) => {
      const isSortable = hasDnd && sortableIdSet.has(node.id);
      const item = (
        <TreeItemComponent
          key={node.id}
          node={node}
          level={0}
          rowIdPrefix={rowIdPrefix}
          expandedIds={expandedSet}
          onToggle={handleToggle}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenu}
          styleOptions={styleOptions}
          focusedId={focusedId}
          activeItemId={activeItemId}
          keyboardFocusedId={keyboardFocusedId}
          dropTargetId={hasDnd ? drag.dragOverId : undefined}
          dropLineInfo={hasDnd ? drag.dropLineInfo : undefined}
          sortableIdSet={hasDnd ? sortableIdSet : undefined}
        />
      );
      if (isSortable) {
        return (
          <SortableRootItem key={node.id} id={node.id}>
            {item}
          </SortableRootItem>
        );
      }
      return item;
    });

  /**
   * `aria-activedescendant` also lets `base.css` drop the container's focus ring; `outline-none`
   * cannot (`.wiki/pitfalls/unlayered-css-beats-every-tailwind-utility.md`).
   */
  const treeContent = (
    <div
      ref={cursor.containerRef}
      className={cn('w-full text-sm', className)}
      tabIndex={0}
      role="tree"
      aria-activedescendant={keyboardFocusedId ? `${rowIdPrefix}-${keyboardFocusedId}` : undefined}
      onKeyDown={handleKeyDown}
      onFocus={cursor.handleFocus}
      onBlur={cursor.handleBlur}
      onContextMenu={cursor.handleContainerContextMenu}
    >
      {renderNodes()}
      {hasDnd && <RootDropZone isDragActive={drag.showRootDrop} />}
    </div>
  );

  if (hasDnd) {
    return (
      <DndContext
        sensors={drag.sortSensors}
        collisionDetection={treeRowCollision}
        onDragStart={drag.handleDragStart}
        onDragOver={drag.handleDragOver}
        onDragEnd={drag.handleSortEnd}
      >
        <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
          {treeContent}
        </SortableContext>
        <DragOverlay dropAnimation={null} modifiers={[snapCenterToCursor]}>
          {drag.activeDragId ? <CompactDragOverlay /> : null}
        </DragOverlay>
      </DndContext>
    );
  }

  return treeContent;
};
