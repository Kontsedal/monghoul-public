/**
 * The sidebar tree's drag algorithms, which decide where a dragged favourite ends up.
 * `dndShared.client.test.tsx` renders the two components in this module; this file covers the seven
 * exported functions next to them. Two carry guards worth stating out loud:
 *
 * - `isDescendantOf` prevents a cycle. Dropping a folder into its own descendant would detach
 *   that whole subtree from the root, and it would stop rendering. The server rejects such a move
 *   too (`sidecar/sidebar/treeCycles.ts`), but this is what stops the optimistic write from being
 *   sent, and it runs on every drag-over.
 * - Both walks carry a visited set, so a tree that already holds a cycle degrades (a wrong count,
 *   or a `false`) rather than freezing the window mid-drag.
 *
 * `handleTreeDragEnd` computes the sibling order the server is asked to persist, so an off-by-one
 * in its `insertIndex` is a favourite that lands next to where the user dropped it.
 */

import {
  buildTreeSortableIds,
  countDescendantItems,
  getChildNodes,
  handleTreeDragEnd,
  isDescendantOf,
  pointerWithinRow,
  snapCenterToCursor
} from '@renderer/components/dndShared/index';
import type { SidebarTreeNode } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

const node = (
  id: string,
  parentId: string | null,
  sortOrder: number,
  nodeType: 'folder' | 'favorite' = 'favorite',
  isCollapsed = false
): SidebarTreeNode => ({ id, parentId, sortOrder, nodeType, name: id, isCollapsed }) as never;

/**
 *   root ── a (folder)   ── a1, a2
 *        ── b (folder, collapsed) ── b1, bb (folder) ── bb1
 *        ── top
 */
const TREE: SidebarTreeNode[] = [
  node('a', null, 0, 'folder'),
  node('b', null, 1, 'folder', true),
  node('top', null, 2),
  node('a1', 'a', 0),
  node('a2', 'a', 1),
  node('b1', 'b', 0),
  node('bb', 'b', 1, 'folder'),
  node('bb1', 'bb', 0)
];

/** A tree that already holds a loop. */
const CYCLIC: SidebarTreeNode[] = [
  node('x', 'y', 0, 'folder'),
  node('y', 'x', 0, 'folder'),
  node('leaf', 'x', 1)
];

describe('getChildNodes', () => {
  it('returns a parent’s children in sortOrder, not insertion order', () => {
    const scrambled = [node('c', 'p', 2), node('a', 'p', 0), node('b', 'p', 1)];
    expect(getChildNodes(scrambled, 'p').map((n) => n.id)).toEqual(['a', 'b', 'c']);
  });

  it('treats a missing parentId as root', () => {
    // The server stores root nodes with `parentId: null`; a node built without the key at all
    // has to land in the same bucket or it disappears from the tree.
    const mixed = [
      node('explicit', null, 0),
      { ...node('implicit', null, 1), parentId: undefined }
    ];
    expect(getChildNodes(mixed as never, null).map((n) => n.id)).toEqual(['explicit', 'implicit']);
  });

  it('returns nothing for a parent with no children', () => {
    expect(getChildNodes(TREE, 'a1')).toEqual([]);
    expect(getChildNodes(TREE, 'nope')).toEqual([]);
  });
});

describe('countDescendantItems', () => {
  it('counts leaves, not folders, at any depth', () => {
    expect(countDescendantItems(TREE, 'a')).toBe(2); // a1, a2
    expect(countDescendantItems(TREE, 'b')).toBe(2); // b1 + bb1 through bb
    expect(countDescendantItems(TREE, 'bb')).toBe(1);
  });

  it('counts zero for an empty folder or a leaf', () => {
    expect(countDescendantItems(TREE, 'top')).toBe(0);
    expect(countDescendantItems([...TREE, node('empty', null, 3, 'folder')], 'empty')).toBe(0);
  });

  it('terminates on a tree that already holds a cycle', () => {
    // A wrong number is a rendering bug; a blown stack is a window that shows nothing.
    expect(() => countDescendantItems(CYCLIC, 'x')).not.toThrow();
    expect(countDescendantItems(CYCLIC, 'x')).toBe(1);
  });
});

describe('isDescendantOf', () => {
  it('finds a direct and an indirect descendant', () => {
    expect(isDescendantOf(TREE, 'a1', 'a')).toBe(true);
    expect(isDescendantOf(TREE, 'bb1', 'b')).toBe(true);
  });

  it('is false for a sibling, an ancestor, and the node itself', () => {
    expect(isDescendantOf(TREE, 'a', 'b')).toBe(false);
    expect(isDescendantOf(TREE, 'b', 'bb')).toBe(false);
    expect(isDescendantOf(TREE, 'a', 'a')).toBe(false);
  });

  it('is false for a root node and for an id that is not in the tree', () => {
    expect(isDescendantOf(TREE, 'top', 'a')).toBe(false);
    expect(isDescendantOf(TREE, 'ghost', 'a')).toBe(false);
  });

  it('terminates on a tree that already holds a cycle', () => {
    expect(() => isDescendantOf(CYCLIC, 'leaf', 'unrelated')).not.toThrow();
    expect(isDescendantOf(CYCLIC, 'leaf', 'unrelated')).toBe(false);
  });
});

describe('buildTreeSortableIds', () => {
  it('walks the visible tree depth-first, skipping a collapsed folder’s children', () => {
    // The ids are what dnd-kit sorts over, so an invisible row in the list is a drop target the
    // user cannot see.
    expect(buildTreeSortableIds(TREE, false)).toEqual(['a', 'a1', 'a2', 'b', 'top']);
  });

  it('includes a folder’s children once it is expanded', () => {
    const expanded = TREE.map((n) => (n.id === 'b' ? { ...n, isCollapsed: false } : n));
    expect(buildTreeSortableIds(expanded, false)).toEqual([
      'a',
      'a1',
      'a2',
      'b',
      'b1',
      'bb',
      'bb1',
      'top'
    ]);
  });

  it('drops every folder while searching, because the tree is flattened then', () => {
    expect(buildTreeSortableIds(TREE, true)).toEqual(['top', 'a1', 'a2', 'b1', 'bb1']);
  });
});

describe('handleTreeDragEnd', () => {
  const drop = (
    activeId: string,
    overId: string | null,
    dropZone?: 'before' | 'on' | 'after',
    nodes: SidebarTreeNode[] = TREE
  ) => {
    const onMoveNode = vi.fn();
    handleTreeDragEnd(
      { active: { id: activeId }, over: overId ? { id: overId } : null } as never,
      nodes,
      onMoveNode,
      dropZone
    );
    return onMoveNode;
  };

  it('moves a node into a folder, appended at the end', () => {
    expect(drop('top', 'a', 'on')).toHaveBeenCalledWith('top', 'a', ['a1', 'a2', 'top']);
  });

  it('moves a node to the root, appended at the end', () => {
    expect(drop('a1', '__root_drop__')).toHaveBeenCalledWith('a1', null, ['a', 'b', 'top', 'a1']);
  });

  it('reorders within a parent, before and after the target', () => {
    expect(drop('a2', 'a1', 'before')).toHaveBeenCalledWith('a2', 'a', ['a2', 'a1']);
    expect(drop('a1', 'a2', 'after')).toHaveBeenCalledWith('a1', 'a', ['a2', 'a1']);
  });

  it('places a node beside a target in ANOTHER parent, which is a move plus a position', () => {
    expect(drop('top', 'a1', 'before')).toHaveBeenCalledWith('top', 'a', ['top', 'a1', 'a2']);
  });

  it('treats a drop ON a non-folder as a placement BEFORE it', () => {
    // There is nothing to drop "into", so the middle 50% of a leaf row falls through to the
    // adjacency branch, where `'on'` takes the same index `'before'` does.
    expect(drop('top', 'a1', 'on')).toHaveBeenCalledWith('top', 'a', ['top', 'a1', 'a2']);
    expect(drop('top', 'a1', 'before')).toHaveBeenCalledWith('top', 'a', ['top', 'a1', 'a2']);
  });

  it('REFUSES to drop a folder into its own descendant', () => {
    // The move that would detach the whole subtree from the root.
    expect(drop('b', 'bb', 'on')).not.toHaveBeenCalled();
    expect(drop('b', 'bb1', 'before')).not.toHaveBeenCalled();
  });

  it('allows the reverse — moving a descendant out to its ancestor’s level', () => {
    expect(drop('bb1', 'b', 'on')).toHaveBeenCalledWith('bb1', 'b', ['b1', 'bb', 'bb1']);
  });

  it('does nothing when there is no target, or the target is the node itself', () => {
    expect(drop('a1', null)).not.toHaveBeenCalled();
    expect(drop('a1', 'a1')).not.toHaveBeenCalled();
  });

  it('does nothing when either end is not in the tree', () => {
    expect(drop('ghost', 'a1')).not.toHaveBeenCalled();
    expect(drop('a1', 'ghost')).not.toHaveBeenCalled();
  });

  it('defaults to dropping ON when no zone is given', () => {
    expect(drop('top', 'a')).toHaveBeenCalledWith('top', 'a', ['a1', 'a2', 'top']);
  });
});

describe('pointerWithinRow', () => {
  const container = (id: string, rect: Partial<DOMRect> | null) => ({
    id,
    node: {
      current: rect ? ({ getBoundingClientRect: () => rect as DOMRect } as HTMLElement) : undefined
    }
  });

  const ROW_A = { top: 0, bottom: 20, left: 0, right: 200 };
  const ROW_B = { top: 20, bottom: 40, left: 0, right: 200 };

  it('picks the row the pointer is actually inside', () => {
    // Rows are 20px tall, so `closestCenter` picks a neighbour surprisingly often; the pointer
    // test is what makes a drop land on the row under the cursor.
    const args = {
      droppableContainers: [container('a', ROW_A), container('b', ROW_B)],
      pointerCoordinates: { x: 10, y: 30 }
    };
    expect(pointerWithinRow(args as never)).toEqual([{ id: 'b' }]);
  });

  it('takes the first match, in container order', () => {
    const args = {
      droppableContainers: [container('a', ROW_A), container('overlapping', ROW_A)],
      pointerCoordinates: { x: 10, y: 10 }
    };
    expect(pointerWithinRow(args as never)).toEqual([{ id: 'a' }]);
  });

  it('skips a container with no rendered node', () => {
    const args = {
      droppableContainers: [container('unmounted', null), container('b', ROW_B)],
      pointerCoordinates: { x: 10, y: 30 }
    };
    expect(pointerWithinRow(args as never)).toEqual([{ id: 'b' }]);
  });

  it('falls back to closestCenter when the pointer is over no row', () => {
    // `closestCenter` needs `collisionRect`; an empty container list makes it answer [].
    const args = {
      droppableContainers: [],
      pointerCoordinates: { x: 10, y: 999 },
      collisionRect: { top: 0, bottom: 10, left: 0, right: 10, width: 10, height: 10 }
    };
    expect(pointerWithinRow(args as never)).toEqual([]);
  });

  it('falls back when there are no pointer coordinates at all', () => {
    // Keyboard dragging has none.
    const args = {
      droppableContainers: [],
      collisionRect: { top: 0, bottom: 10, left: 0, right: 10, width: 10, height: 10 }
    };
    expect(pointerWithinRow(args as never)).toEqual([]);
  });
});

describe('snapCenterToCursor', () => {
  it('centres the overlay on the point that was clicked', () => {
    const transform = { x: 5, y: 5, scaleX: 1, scaleY: 1 };
    const result = snapCenterToCursor({
      activatorEvent: { clientX: 100, clientY: 50 } as PointerEvent,
      draggingNodeRect: { left: 60, top: 40, width: 20, height: 20 } as DOMRect,
      transform
    } as never);

    // clientX - left - width/2 = 100 - 60 - 10 = 30, on top of the existing 5.
    expect(result).toEqual({ x: 35, y: 5, scaleX: 1, scaleY: 1 });
  });

  it('leaves the transform alone when there is nothing to measure against', () => {
    const transform = { x: 5, y: 5, scaleX: 1, scaleY: 1 };
    expect(
      snapCenterToCursor({ activatorEvent: null, draggingNodeRect: null, transform } as never)
    ).toBe(transform);
    expect(
      snapCenterToCursor({
        activatorEvent: { clientX: 1, clientY: 1 } as PointerEvent,
        draggingNodeRect: null,
        transform
      } as never)
    ).toBe(transform);
  });
});
