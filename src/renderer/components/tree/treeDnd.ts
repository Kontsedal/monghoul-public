import { closestCenter, type DragEndEvent, type DragOverEvent } from '@dnd-kit/core';
import type { DropZone } from '@renderer/components/dndShared';
import type { TreeNode } from './treeItem';

/**
 * The tree's drag arithmetic, with no React in it: which row the pointer is over, whether it is
 * hovering the row or the seam above or below it, and which rows are currently visible.
 */
/**
 * Custom collision detection that matches the pointer against the actual tree row
 * elements (data-tree-id) rather than the full SortableRootItem wrapper rects. A parent node's
 * wrapper rect (a connection, a database) includes all its children, which pushes the center far
 * away and would leave the parent unreachable as a drop target.
 */
export function treeRowCollision(
  args: Parameters<typeof closestCenter>[0]
): ReturnType<typeof closestCenter> {
  const { droppableContainers } = args;
  const pointerCoordinates = (args as { pointerCoordinates?: { x: number; y: number } })
    .pointerCoordinates;
  if (pointerCoordinates) {
    const { y } = pointerCoordinates;
    for (const container of droppableContainers) {
      const wrapper = (container as { node?: { current?: HTMLElement } }).node?.current;
      if (!wrapper) continue;
      const row = wrapper.querySelector('[data-tree-id]') as HTMLElement | null;
      if (!row) continue;
      const rect = row.getBoundingClientRect();
      if (y >= rect.top && y <= rect.bottom) {
        return [{ id: container.id }] as ReturnType<typeof closestCenter>;
      }
    }
  }
  return closestCenter(args);
}

export function computeTreeDropZone(
  event: DragOverEvent | DragEndEvent,
  isFolder: boolean,
  isDraggingFolder: boolean
): DropZone {
  const over = 'over' in event ? event.over : null;
  if (!over) return 'on';

  // Hovering a folder/db/connection: always "on" (drop into) unless
  // dragging another folder (then it's a reorder: top half = before, bottom half = after).
  if (isFolder && !isDraggingFolder) return 'on';

  // Use the actual visible row element for threshold calculation,
  // not the sortable wrapper rect which includes expanded children.
  const rowEl = document.querySelector(`[data-tree-id="${CSS.escape(String(over.id))}"]`);
  const rowRect = rowEl ? rowEl.getBoundingClientRect() : over.rect;
  const pointerY = (event.activatorEvent as PointerEvent).clientY + event.delta.y;

  if (isFolder) {
    // Folder-on-folder: simple top/bottom split for reordering.
    const mid = rowRect.top + rowRect.height / 2;
    return pointerY < mid ? 'before' : 'after';
  }

  // Non-folder items: 25% edges for reorder, 50% middle for "on".
  const threshold = rowRect.height * 0.25;
  if (pointerY < rowRect.top + threshold) return 'before';
  if (pointerY > rowRect.bottom - threshold) return 'after';
  return 'on';
}

export function flattenVisibleNodes(nodes: TreeNode[], expandedIds: Set<string>): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    result.push(node.id);
    if (expandedIds.has(node.id) && node.children) {
      result.push(...flattenVisibleNodes(node.children, expandedIds));
    }
  }
  return result;
}
