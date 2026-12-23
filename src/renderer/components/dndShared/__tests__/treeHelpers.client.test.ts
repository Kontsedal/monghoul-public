/**
 * The pure tree and drop helpers behind every sortable sidebar section. `dndShared.client.test.tsx`
 * covers the presentational pieces (DropLine, RootDropZone, SortableFolderRow); these are the
 * functions that decide where a dragged row actually lands.
 *
 * `handleTreeDragEnd` matters most, because it is the only place that computes the new sibling
 * order. The caller (`onMoveNode`) just persists whatever it is handed, so an off-by-one here is a
 * row that silently reorders itself in the database. Every case below therefore asserts the full
 * id array, not just the moved node's index.
 *
 * The cycle guard is the load-bearing safety property: `isDescendantOf` stops a folder being
 * dropped inside itself, and it keeps `countDescendantItems` and `useSortableSection`'s `getDepth`
 * (both unbounded walks) from ever meeting a loop.
 */

import type { DragEndEvent } from '@dnd-kit/core';
import {
  buildTreeSortableIds,
  countDescendantItems,
  getChildNodes,
  handleTreeDragEnd,
  isDescendantOf
} from '@renderer/components/dndShared';
import type { SidebarTreeNode } from '@shared/tree/sidebarTypes';
import { describe, expect, it, vi } from 'vitest';

const node = (over: Partial<SidebarTreeNode> & Pick<SidebarTreeNode, 'id'>): SidebarTreeNode => ({
  section: 'favorites',
  nodeType: 'favorite_query',
  parentId: null,
  sortOrder: 0,
  name: over.id,
  isCollapsed: false,
  itemId: over.id,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over
});

/**
 * root
 * ├── a          (item, sortOrder 0)
 * ├── folder f   (sortOrder 1)
 * │   ├── b      (item)
 * │   └── folder g
 * │       └── c  (item)
 * └── d          (item, sortOrder 2)
 */
const TREE: SidebarTreeNode[] = [
  node({ id: 'a', sortOrder: 0 }),
  node({ id: 'f', nodeType: 'folder', sortOrder: 1 }),
  node({ id: 'b', parentId: 'f', sortOrder: 0 }),
  node({ id: 'g', nodeType: 'folder', parentId: 'f', sortOrder: 1 }),
  node({ id: 'c', parentId: 'g', sortOrder: 0 }),
  node({ id: 'd', sortOrder: 2 })
];

const ids = (list: SidebarTreeNode[]) => list.map((n) => n.id);

describe('getChildNodes', () => {
  it('returns the root-level nodes in sort order', () => {
    expect(ids(getChildNodes(TREE, null))).toEqual(['a', 'f', 'd']);
  });

  it('returns a folder’s own children', () => {
    expect(ids(getChildNodes(TREE, 'f'))).toEqual(['b', 'g']);
  });

  it('sorts by sortOrder rather than array order', () => {
    const scrambled = [
      node({ id: 'z', sortOrder: 2 }),
      node({ id: 'x', sortOrder: 0 }),
      node({ id: 'y', sortOrder: 1 })
    ];

    expect(ids(getChildNodes(scrambled, null))).toEqual(['x', 'y', 'z']);
  });

  it('treats an undefined parentId as root', () => {
    const loose = [{ ...node({ id: 'q' }), parentId: undefined } as unknown as SidebarTreeNode];

    expect(ids(getChildNodes(loose, null))).toEqual(['q']);
  });

  it('returns nothing for a folder with no children', () => {
    expect(getChildNodes(TREE, 'nope')).toEqual([]);
  });

  it('does not mutate the array it was given', () => {
    const input = [node({ id: 'z', sortOrder: 2 }), node({ id: 'x', sortOrder: 0 })];
    const before = ids(input);

    getChildNodes(input, null);

    expect(ids(input)).toEqual(before);
  });
});

describe('countDescendantItems', () => {
  it('counts items at every depth, not folders', () => {
    // `f` holds item `b`, plus folder `g` holding item `c`.
    expect(countDescendantItems(TREE, 'f')).toBe(2);
  });

  it('counts a leaf folder’s own items', () => {
    expect(countDescendantItems(TREE, 'g')).toBe(1);
  });

  it('is zero for an empty folder', () => {
    expect(countDescendantItems(TREE, 'empty')).toBe(0);
  });
});

describe('isDescendantOf', () => {
  it('finds a direct child', () => {
    expect(isDescendantOf(TREE, 'b', 'f')).toBe(true);
  });

  it('finds a grandchild', () => {
    expect(isDescendantOf(TREE, 'c', 'f')).toBe(true);
  });

  it('is false for a sibling', () => {
    expect(isDescendantOf(TREE, 'a', 'f')).toBe(false);
  });

  it('is false in the other direction', () => {
    expect(isDescendantOf(TREE, 'f', 'c')).toBe(false);
  });

  it('is false for a node that is not in the tree', () => {
    expect(isDescendantOf(TREE, 'ghost', 'f')).toBe(false);
  });

  it('is false for a root node, which has no parent to walk', () => {
    expect(isDescendantOf(TREE, 'a', 'anything')).toBe(false);
  });
});

/**
 * Data that already holds a loop, such as hand-edited data that the server guard
 * (`sidecar/sidebar/treeCycles.ts`) never saw. Both of these walks run on every drag-over, so the
 * requirement is not that they be right about a cyclic tree, only that they RETURN.
 */
describe('a tree that contains a cycle', () => {
  /** a ⇄ b, with one real item parked under b. */
  const CYCLE: SidebarTreeNode[] = [
    node({ id: 'a', nodeType: 'folder', parentId: 'b' }),
    node({ id: 'b', nodeType: 'folder', parentId: 'a' }),
    node({ id: 'trapped', parentId: 'b' })
  ];

  it('isDescendantOf answers instead of spinning', () => {
    expect(isDescendantOf(CYCLE, 'a', 'b')).toBe(true);
    expect(isDescendantOf(CYCLE, 'trapped', 'b')).toBe(true);
    // The case that would loop forever: an ancestor that is nowhere on the (endless) path.
    expect(isDescendantOf(CYCLE, 'a', 'not-in-the-tree')).toBe(false);
  });

  it('countDescendantItems answers instead of overflowing the stack', () => {
    expect(countDescendantItems(CYCLE, 'a')).toBe(1);
    expect(countDescendantItems(CYCLE, 'b')).toBe(1);
  });

  it('counts a self-parented folder once', () => {
    const selfParented: SidebarTreeNode[] = [
      node({ id: 'f', nodeType: 'folder', parentId: 'f' }),
      node({ id: 'x', parentId: 'f' })
    ];

    expect(countDescendantItems(selfParented, 'f')).toBe(1);
    expect(isDescendantOf(selfParented, 'f', 'somewhere-else')).toBe(false);
  });
});

describe('buildTreeSortableIds', () => {
  it('walks the tree depth-first, parents before children', () => {
    expect(buildTreeSortableIds(TREE, false)).toEqual(['a', 'f', 'b', 'g', 'c', 'd']);
  });

  it('stops descending into a collapsed folder', () => {
    const collapsed = TREE.map((n) => (n.id === 'f' ? { ...n, isCollapsed: true } : n));

    expect(buildTreeSortableIds(collapsed, false)).toEqual(['a', 'f', 'd']);
  });

  it('while searching, lists only the items and drops folders entirely', () => {
    expect(buildTreeSortableIds(TREE, true)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('is empty for an empty tree', () => {
    expect(buildTreeSortableIds([], false)).toEqual([]);
  });
});

describe('handleTreeDragEnd', () => {
  const drag = (activeId: string, overId: string): DragEndEvent =>
    ({ active: { id: activeId }, over: { id: overId } }) as unknown as DragEndEvent;

  const run = (activeId: string, overId: string, zone?: 'on' | 'before' | 'after') => {
    const onMoveNode = vi.fn();
    handleTreeDragEnd(drag(activeId, overId), TREE, onMoveNode, zone);
    return onMoveNode;
  };

  it('does nothing without a drop target', () => {
    const onMoveNode = vi.fn();
    handleTreeDragEnd(
      { active: { id: 'a' }, over: null } as unknown as DragEndEvent,
      TREE,
      onMoveNode
    );

    expect(onMoveNode).not.toHaveBeenCalled();
  });

  it('does nothing when a row is dropped on itself', () => {
    expect(run('a', 'a')).not.toHaveBeenCalled();
  });

  it('does nothing when the dragged node is not in the tree', () => {
    expect(run('ghost', 'a')).not.toHaveBeenCalled();
  });

  it('does nothing when the drop target is not in the tree', () => {
    expect(run('a', 'ghost')).not.toHaveBeenCalled();
  });

  describe('the root drop zone', () => {
    it('moves a node to root, appended at the end', () => {
      const onMoveNode = run('b', '__root_drop__');

      expect(onMoveNode).toHaveBeenCalledWith('b', null, ['a', 'f', 'd', 'b']);
    });

    it('re-appends a node that was already at root', () => {
      const onMoveNode = run('a', '__root_drop__');

      // `a` is filtered out of the siblings first, so it moves to the end rather
      // than appearing twice.
      expect(onMoveNode).toHaveBeenCalledWith('a', null, ['f', 'd', 'a']);
    });
  });

  describe('dropping onto a folder', () => {
    it('appends the node inside that folder', () => {
      const onMoveNode = run('a', 'f', 'on');

      expect(onMoveNode).toHaveBeenCalledWith('a', 'f', ['b', 'g', 'a']);
    });

    it('refuses to drop a folder into its own descendant', () => {
      // Dragging `f` onto `g`, which lives inside `f`, would detach the subtree.
      expect(run('f', 'g', 'on')).not.toHaveBeenCalled();
    });

    it('refuses to drop a folder onto an item nested inside it', () => {
      expect(run('f', 'c', 'before')).not.toHaveBeenCalled();
    });
  });

  describe('dropping before or after a row', () => {
    it('places the node before its target, in the target’s parent', () => {
      const onMoveNode = run('d', 'a', 'before');

      expect(onMoveNode).toHaveBeenCalledWith('d', null, ['d', 'a', 'f']);
    });

    it('places the node after its target', () => {
      const onMoveNode = run('d', 'a', 'after');

      expect(onMoveNode).toHaveBeenCalledWith('d', null, ['a', 'd', 'f']);
    });

    it('adopts the target’s parent when dropping into a folder’s children', () => {
      const onMoveNode = run('a', 'b', 'after');

      expect(onMoveNode).toHaveBeenCalledWith('a', 'f', ['b', 'a', 'g']);
    });

    it('treats a drop "on" a non-folder as a drop before it', () => {
      const onMoveNode = run('d', 'a', 'on');

      expect(onMoveNode).toHaveBeenCalledWith('d', null, ['d', 'a', 'f']);
    });

    it('defaults to "on" when no drop zone is supplied', () => {
      const onMoveNode = run('d', 'a');

      expect(onMoveNode).toHaveBeenCalledWith('d', null, ['d', 'a', 'f']);
    });

    it('appending after the last sibling puts it last', () => {
      const onMoveNode = run('a', 'd', 'after');

      expect(onMoveNode).toHaveBeenCalledWith('a', null, ['f', 'd', 'a']);
    });
  });
});
