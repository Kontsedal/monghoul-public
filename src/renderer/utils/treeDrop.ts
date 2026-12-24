/**
 * The tree drop names that the sidebar's drag logic and the drag components share. They are not
 * in `components/dndShared`, a component module the logic layer may not import; `dndShared`
 * exports them from here.
 */
import type { SidebarTreeNode } from '@shared/types';

export type DropZone = 'before' | 'on' | 'after';

/**
 * A consumer's verdict on one active/over pair, wider than `DropZone` by the two answers a zone
 * cannot express: `'none'` — this drop is not allowed, draw nothing and do nothing — and `null`,
 * no opinion, use the default geometry. Two values, so a gesture that has nothing to say about a
 * row is distinguishable from one that refuses it.
 */
export type DropVerdict = DropZone | 'none' | null;

/** The id of the tree's root drop band. Its droppable and every consumer that tests for it. */
export const TREE_ROOT_DROP_ID = '__root_drop__';

/**
 * Check if `candidateChildId` is a descendant of `ancestorId`.
 *
 * The visited set is not defensive programming for its own sake: the server rejects a move that
 * would close a loop (`sidecar/sidebar/treeCycles.ts`), but a workspace stored with one must degrade
 * rather than freeze the window: this walk runs on every drag-over.
 */
export function isDescendantOf(
  nodes: SidebarTreeNode[],
  candidateChildId: string,
  ancestorId: string
): boolean {
  const seen = new Set<string>();
  let current = nodes.find((n) => n.id === candidateChildId);
  while (current?.parentId) {
    if (current.parentId === ancestorId) return true;
    if (seen.has(current.id)) return false;
    seen.add(current.id);
    current = nodes.find((n) => n.id === current!.parentId);
  }
  return false;
}
