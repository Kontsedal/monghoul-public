import {
  closestCenter,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
  useDroppable
} from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { cn } from '@renderer/utils/cn';
import { type DropZone, isDescendantOf, TREE_ROOT_DROP_ID } from '@renderer/utils/treeDrop';
import type { SidebarTreeNode } from '@shared/types';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MdChevronRight,
  MdClose,
  MdCreateNewFolder,
  MdEdit,
  MdExpandMore,
  MdFolder,
  MdFolderOpen
} from 'react-icons/md';

// The drop names the sidebar's drag logic shares, in a module with no component.
export {
  type DropVerdict,
  type DropZone,
  isDescendantOf,
  TREE_ROOT_DROP_ID
} from '@renderer/utils/treeDrop';
// Re-export for convenience
export type { SidebarTreeNode };

/**
 * Custom collision detection that finds the droppable element whose actual
 * bounding rect contains the pointer, falling back to closestCenter.
 *
 * This is more reliable than closestCenter for tree-like lists where parent
 * elements can have expanded children that shift center points away from
 * the visible row.
 */
export function pointerWithinRow(
  args: Parameters<typeof closestCenter>[0]
): ReturnType<typeof closestCenter> {
  const { droppableContainers } = args;
  const pointerCoordinates = (args as { pointerCoordinates?: { x: number; y: number } })
    .pointerCoordinates;
  if (pointerCoordinates) {
    const { x, y } = pointerCoordinates;
    for (const container of droppableContainers) {
      const node = (container as { node?: { current?: HTMLElement } }).node?.current;
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right) {
        return [{ id: container.id }] as ReturnType<typeof closestCenter>;
      }
    }
  }
  return closestCenter(args);
}

// Snaps the overlay's center to the cursor.

export const snapCenterToCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!activatorEvent || !draggingNodeRect) return transform;
  const event = activatorEvent as PointerEvent;
  // Offset so the small overlay block centers on the initial click point
  return {
    ...transform,
    x: transform.x + (event.clientX - draggingNodeRect.left - draggingNodeRect.width / 2),
    y: transform.y + (event.clientY - draggingNodeRect.top - draggingNodeRect.height / 2)
  };
};

function computeDropZone(
  event: DragOverEvent,
  isFolder: boolean,
  isDraggingFolder: boolean
): DropZone {
  const over = event.over;
  if (!over) return 'on';

  // Hovering a folder: always "on" (drop into).
  // Folders can still be reordered by dropping before/after sibling items
  // or via the root drop zone — no need to carve out tiny edge zones.
  if (isFolder && !isDraggingFolder) return 'on';

  const overRect = over.rect;
  const pointerY = (event.activatorEvent as PointerEvent).clientY + event.delta.y;

  if (isFolder) {
    // Folder-on-folder: top half = before, bottom half = after (reorder).
    // No "on" zone — nesting folders via drag uses the subfolder button instead.
    const mid = overRect.top + overRect.height / 2;
    return pointerY < mid ? 'before' : 'after';
  }

  // Non-folder items: 25% top = before, 25% bottom = after, 50% middle = on.
  const threshold = overRect.height * 0.25;
  if (pointerY < overRect.top + threshold) return 'before';
  if (pointerY > overRect.bottom - threshold) return 'after';
  return 'on';
}

export const DropLine = ({ depth = 0 }: { depth?: number }) => (
  <div style={{ paddingLeft: `${4 + depth * 16}px`, paddingRight: '4px' }}>
    <div className="h-0.5 bg-primary rounded-[1px]" />
  </div>
);

export const CompactDragOverlay: React.FC = () => (
  <div className="w-3.5 h-3.5 rounded-[3px] bg-primary opacity-80 pointer-events-none" />
);

export const RootDropZone: React.FC<{ isDragActive: boolean }> = ({ isDragActive }) => {
  const { setNodeRef, isOver } = useDroppable({ id: TREE_ROOT_DROP_ID });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'overflow-hidden rounded transition-[height,margin,background-color,border-color] duration-150 motion-reduce:transition-none flex items-center justify-center',
        isDragActive ? 'h-5 m-1 border border-dashed' : 'h-0',
        isOver && 'bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]',
        isDragActive && (isOver ? 'border-primary' : 'border-border')
      )}
    >
      {isDragActive && (
        <span
          className={cn(
            'text-10 select-none',
            isOver ? 'text-primary' : 'text-foreground-tertiary opacity-60'
          )}
        >
          Drop here for root level
        </span>
      )}
    </div>
  );
};

export function getChildNodes(
  nodes: SidebarTreeNode[],
  parentId: string | null
): SidebarTreeNode[] {
  return nodes
    .filter((n) => (n.parentId ?? null) === parentId)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function countDescendantItems(
  nodes: SidebarTreeNode[],
  nodeId: string,
  // Same reason as `isDescendantOf` below: a workspace that already holds a cycle must render a
  // wrong count rather than blow the stack on the way to rendering nothing at all.
  seen: Set<string> = new Set()
): number {
  if (seen.has(nodeId)) return 0;
  seen.add(nodeId);
  let count = 0;
  for (const child of getChildNodes(nodes, nodeId)) {
    if (child.nodeType !== 'folder') count++;
    else count += countDescendantItems(nodes, child.id, seen);
  }
  return count;
}

export function buildTreeSortableIds(nodes: SidebarTreeNode[], isSearching: boolean): string[] {
  if (isSearching) return nodes.filter((n) => n.nodeType !== 'folder').map((n) => n.id);

  const ids: string[] = [];

  const addSubtree = (parentId: string | null) => {
    for (const node of getChildNodes(nodes, parentId)) {
      ids.push(node.id);
      if (node.nodeType === 'folder' && !node.isCollapsed) {
        addSubtree(node.id);
      }
    }
  };

  addSubtree(null);
  return ids;
}

interface SortableFolderRowProps {
  node: SidebarTreeNode;
  itemCount: number;
  isDropTarget: boolean;
  isDragEnabled: boolean;
  onToggleCollapse: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
  onCreateSubfolder?: () => void;
  depth?: number;
}

export const SortableFolderRow = ({
  node,
  itemCount,
  isDropTarget,
  isDragEnabled,
  onToggleCollapse,
  onRename,
  onRemove,
  onCreateSubfolder,
  depth = 0
}: SortableFolderRowProps) => {
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({
    id: node.id,
    disabled: !isDragEnabled,
    data: { nodeType: 'folder' }
  });

  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(node.name || '');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commitRename = () => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== node.name) {
      onRename(trimmed);
    }
    setEditing(false);
    setEditValue(node.name || '');
  };

  const FolderIcon = node.isCollapsed ? MdFolder : MdFolderOpen;
  const ChevronIcon = node.isCollapsed ? MdChevronRight : MdExpandMore;

  return (
    <div
      ref={setNodeRef}
      // Named by the tree node's own id, which is what `sidebarTree.createFolder` hands back — a
      // caller that made the folder can address the row it became.
      data-testid={`sidebar-node-${node.id}`}
      className={cn('group', isDragging && 'opacity-30')}
      {...attributes}
      {...listeners}
    >
      {/* The collapse toggle is a real <button> and the action slot is its SIBLING, not a
          descendant: a <button> may not contain interactive content, and as siblings no action
          button needs an `e.stopPropagation()` to keep the row's own onClick from collapsing the
          folder. Double-click-to-rename is on the same button, so it covers the row. */}
      <div
        className={cn(
          'flex items-center pr-2 py-0.5 rounded-[2px] transition-colors min-h-6',
          isDropTarget
            ? 'bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] shadow-[inset_0_0_0_1.5px_var(--color-primary)]'
            : 'hover:bg-hover'
        )}
        style={{ paddingLeft: `${depth * 16}px` }}
      >
        {editing ? (
          <div className="flex items-center flex-1 overflow-hidden">
            <div className="flex items-center justify-center w-4 h-4 mr-1 shrink-0">
              <ChevronIcon size={14} className="text-foreground-tertiary" />
            </div>
            <FolderIcon size={16} className="shrink-0 mr-1.5 text-foreground-tertiary" />
            <input
              autoComplete="off"
              ref={inputRef}
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') {
                  setEditing(false);
                  setEditValue(node.name || '');
                }
                e.stopPropagation();
              }}
              className="text-sm bg-transparent border-none outline-none w-full text-foreground"
            />
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={!node.isCollapsed}
            onClick={onToggleCollapse}
            onDoubleClick={() => {
              setEditValue(node.name || '');
              setEditing(true);
            }}
            className="flex items-center flex-1 overflow-hidden cursor-pointer text-left"
          >
            <div className="flex items-center justify-center w-4 h-4 mr-1 shrink-0">
              <ChevronIcon size={14} className="text-foreground-tertiary" />
            </div>
            <FolderIcon size={16} className="shrink-0 mr-1.5 text-foreground-tertiary" />
            <span className="text-sm truncate text-foreground">{node.name}</span>
            {node.isCollapsed && itemCount > 0 && (
              <span className="ml-1.5 text-10 tabular-nums shrink-0 text-foreground-tertiary">
                ({itemCount})
              </span>
            )}
          </button>
        )}
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
          {onCreateSubfolder && (
            <button
              type="button"
              onClick={onCreateSubfolder}
              className="transition-colors p-0.5 text-foreground-tertiary hover:text-foreground"
              title="New subfolder"
            >
              <MdCreateNewFolder size={12} />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setEditValue(node.name || '');
              setEditing(true);
            }}
            className="transition-colors p-0.5 text-foreground-tertiary hover:text-foreground"
            title="Rename folder"
          >
            <MdEdit size={12} />
          </button>
          <button
            type="button"
            onClick={onRemove}
            className="transition-colors p-0.5 text-foreground-tertiary hover:text-error"
            title="Delete folder"
          >
            <MdClose size={12} />
          </button>
        </div>
      </div>
    </div>
  );
};

export function handleTreeDragEnd(
  event: DragEndEvent,
  treeNodes: SidebarTreeNode[],
  onMoveNode: (nodeId: string, parentId: string | null, siblingIds: string[]) => void,
  dropZone: DropZone = 'on'
): void {
  const { active, over } = event;
  if (!over || active.id === over.id) return;

  const activeId = active.id as string;
  const overId = over.id as string;
  const activeNode = treeNodes.find((n) => n.id === activeId);

  if (!activeNode) return;

  // Root drop zone → move to root
  if (overId === TREE_ROOT_DROP_ID) {
    const rootSiblings = getChildNodes(treeNodes, null).filter((n) => n.id !== activeId);
    rootSiblings.push(activeNode);
    onMoveNode(
      activeId,
      null,
      rootSiblings.map((n) => n.id)
    );
    return;
  }

  const overNode = treeNodes.find((n) => n.id === overId);
  if (!overNode) return;

  // Prevent dropping a node into its own descendant (circular reference)
  if (isDescendantOf(treeNodes, overId, activeId)) return;

  // Drop ON a folder → move into folder (appended at end)
  if (dropZone === 'on' && overNode.nodeType === 'folder') {
    const children = getChildNodes(treeNodes, overNode.id).filter((n) => n.id !== activeId);
    children.push(activeNode);
    onMoveNode(
      activeId,
      overNode.id,
      children.map((n) => n.id)
    );
    return;
  }

  // Drop before/after a node (or 'on' a non-folder) → place adjacent in same parent
  const targetParentId = overNode.parentId ?? null;
  const siblings = getChildNodes(treeNodes, targetParentId).filter((n) => n.id !== activeId);
  const overIndex = siblings.findIndex((n) => n.id === overId);
  const insertIndex = dropZone === 'after' ? overIndex + 1 : Math.max(0, overIndex);

  const newOrder = [...siblings];
  newOrder.splice(insertIndex, 0, activeNode);
  onMoveNode(
    activeId,
    targetParentId,
    newOrder.map((n) => n.id)
  );
}

export function useTreeDnd(treeNodesRef?: { current: SidebarTreeNode[] }) {
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);
  const [dropTargetItemId, setDropTargetItemId] = useState<string | null>(null);
  const [dropLine, setDropLine] = useState<{ id: string; position: 'before' | 'after' } | null>(
    null
  );
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const lastDropZoneRef = useRef<DropZone>('on');

  const clearVisuals = useCallback(() => {
    setDropTargetFolderId(null);
    setDropTargetItemId(null);
    setDropLine(null);
  }, []);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(event.active.id as string);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `treeNodesRef.current` is read at DRAG time, which is the whole reason the caller passes a ref rather than the array — the tree changes shape while a drag is in flight (a folder auto-expands under the pointer), and a dep on `.current` would both fail to re-run on mutation and rebuild this callback mid-drag, which `@dnd-kit` reads as a new handler.
  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const { over, active } = event;
      if (!over) {
        clearVisuals();
        return;
      }

      // Root drop zone
      if ((over.id as string) === TREE_ROOT_DROP_ID) {
        clearVisuals();
        lastDropZoneRef.current = 'on';
        return;
      }

      if (over.id === active.id) {
        clearVisuals();
        return;
      }

      // Prevent dropping onto own descendants
      if (
        treeNodesRef?.current &&
        isDescendantOf(treeNodesRef.current, over.id as string, active.id as string)
      ) {
        clearVisuals();
        return;
      }

      const overNodeType = over.data.current?.['nodeType'] || 'item';
      const activeNodeType = active.data.current?.['nodeType'] || 'item';
      const zone = computeDropZone(event, overNodeType === 'folder', activeNodeType === 'folder');
      lastDropZoneRef.current = zone;

      if (zone === 'on' && overNodeType === 'folder') {
        // Hovering ON a folder → highlight it
        setDropTargetFolderId(over.id as string);
        setDropTargetItemId(null);
        setDropLine(null);
      } else if (zone === 'on' && overNodeType !== 'folder') {
        // Hovering ON a non-folder item → show as drop target
        setDropTargetItemId(over.id as string);
        setDropTargetFolderId(null);
        setDropLine(null);
      } else {
        // Before/after → show drop line
        setDropTargetFolderId(null);
        setDropTargetItemId(null);
        setDropLine({ id: over.id as string, position: zone as 'before' | 'after' });
      }
    },
    [clearVisuals]
  );

  const handleDragCancel = useCallback(() => {
    clearVisuals();
    setActiveDragId(null);
  }, [clearVisuals]);

  const resetDragState = useCallback(() => {
    clearVisuals();
    setActiveDragId(null);
  }, [clearVisuals]);

  return {
    dropTargetFolderId,
    dropTargetItemId,
    dropLine,
    activeDragId,
    lastDropZoneRef,
    handleDragStart,
    handleDragOver,
    handleDragCancel,
    resetDragState
  };
}
