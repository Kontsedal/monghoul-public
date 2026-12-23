/**
 * `useTreeDnd` and the private `computeDropZone` it drives: the sidebar folder tree's drag
 * feedback. `treeDnd.client.test.ts` covers the seven exported helpers and `dndShared.client.test.tsx` renders
 * the two components; this file covers the hook between them, with its five guards that refuse a
 * drop and its three-way visual state.
 *
 * Four of the five guards are refusals, and a refusal that silently stops refusing is the worst
 * kind of bug in a tree:
 *
 * - `__root_drop__` resets `lastDropZoneRef` to `'on'`, and that is the only reason it is a
 *   separate branch rather than a fall-through to `clearVisuals()`. The ref is what
 *   `handleTreeDragEnd` reads to decide where in the sibling list the node lands, so a drag that
 *   grazed a row's top edge on the way to the root zone would otherwise commit `'before'` against
 *   a target that is no longer the one under the pointer.
 * - The descendant guard is the cycle guard: dropping a folder into its own child detaches that
 *   whole subtree from the root, and a detached subtree does not render. `isDescendantOf` is
 *   tested directly in `treeDnd.client.test.ts`; what is tested here is that the hook actually consults
 *   it, which is the half that can regress silently (the `treeNodesRef?.current &&` short-circuit
 *   makes a missing ref look identical to a legal drop).
 *
 * The three-way visual state is mutually exclusive by construction (each branch writes all three
 * setters), and the cases below assert the nulls, not just the set value. A branch that forgot
 * one would leave a folder highlighted and a drop line drawn, which tells the user two different
 * things about where the node is going.
 *
 * No DOM and no dnd-kit here: this version of `computeDropZone` reads `over.rect` off the event
 * rather than measuring the document (the `Tree` primitive's near-twin does the opposite), so the
 * events below are plain objects.
 */
import { useTreeDnd } from '@renderer/components/dndShared';
import type { SidebarTreeNode } from '@shared/types';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * folder:outer
 * └── folder:inner
 *     └── item:deep
 * item:a
 * item:b
 */
const TREE: SidebarTreeNode[] = [
  { id: 'folder:outer', name: 'Outer', nodeType: 'folder', parentId: null, sortOrder: 0 },
  { id: 'folder:inner', name: 'Inner', nodeType: 'folder', parentId: 'folder:outer', sortOrder: 0 },
  { id: 'item:deep', name: 'Deep', nodeType: 'item', parentId: 'folder:inner', sortOrder: 0 },
  { id: 'item:a', name: 'A', nodeType: 'item', parentId: null, sortOrder: 1 },
  { id: 'item:b', name: 'B', nodeType: 'item', parentId: null, sortOrder: 2 }
] as unknown as SidebarTreeNode[];

/** A row 40px tall at y 100–140, so the 25% thresholds land at 110 and 130. */
const ROW = { top: 100, bottom: 140, height: 40 };

interface OverOptions {
  overType?: 'folder' | 'item' | undefined;
  activeType?: 'folder' | 'item' | undefined;
  pointerY?: number;
  deltaY?: number;
  rect?: { top: number; bottom: number; height: number };
}

/** A `DragOverEvent` reduced to the six fields the hook and `computeDropZone` read. */
const overEvent = (activeId: string, overId: string | null, opts: OverOptions = {}) =>
  ({
    active: { id: activeId, data: { current: { nodeType: opts.activeType } } },
    over:
      overId === null
        ? null
        : { id: overId, rect: opts.rect ?? ROW, data: { current: { nodeType: opts.overType } } },
    delta: { x: 0, y: opts.deltaY ?? 0 },
    activatorEvent: { clientY: opts.pointerY ?? 0 }
  }) as never;

function setup(withTree = true) {
  const treeNodesRef = { current: TREE };
  const { result } = renderHook(() => useTreeDnd(withTree ? treeNodesRef : undefined));
  const dragOver = (activeId: string, overId: string | null, opts: OverOptions = {}) => {
    act(() => {
      result.current.handleDragOver(overEvent(activeId, overId, opts));
    });
  };
  /** The three visual slots plus the zone the drop would commit with. */
  const state = () => ({
    folder: result.current.dropTargetFolderId,
    item: result.current.dropTargetItemId,
    line: result.current.dropLine,
    zone: result.current.lastDropZoneRef.current
  });
  return { result, dragOver, state, treeNodesRef };
}

const CLEAR = { folder: null, item: null, line: null };

describe('useTreeDnd — the drops it refuses', () => {
  it('clears every visual when the pointer is over nothing', () => {
    const { dragOver, state } = setup();
    dragOver('item:a', 'item:b', { pointerY: 105 });
    expect(state().line).not.toBeNull();

    dragOver('item:a', null);

    expect(state()).toMatchObject(CLEAR);
  });

  it('resets the committed zone to "on" over the root drop zone', () => {
    // The reason this is its own branch. `handleTreeDragEnd` reads the ref to place the node
    // among its new siblings, so a stale 'before' from a row the pointer merely passed over
    // would insert at that row's index instead of appending at the root.
    const { dragOver, state } = setup();
    dragOver('item:a', 'item:b', { pointerY: 105 });
    expect(state().zone).toBe('before');

    dragOver('item:a', '__root_drop__');

    expect(state()).toEqual({ ...CLEAR, zone: 'on' });
  });

  it('refuses a row hovering itself', () => {
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:a', { pointerY: 105 });

    expect(state()).toMatchObject(CLEAR);
  });

  it('refuses to drop a folder into its own child', () => {
    // The cycle guard, from the hook's side: dropping `folder:outer` onto `folder:inner`
    // detaches the whole subtree from the root, and a detached subtree stops rendering — the
    // folders do not move, they disappear.
    const { dragOver, state } = setup();

    dragOver('folder:outer', 'folder:inner', { overType: 'folder', activeType: 'folder' });

    expect(state()).toMatchObject(CLEAR);
  });

  it('refuses a grandchild too, not just a direct child', () => {
    const { dragOver, state } = setup();

    dragOver('folder:outer', 'item:deep', { activeType: 'folder' });

    expect(state()).toMatchObject(CLEAR);
  });

  it('allows the reverse — a child moved out onto its own ancestor', () => {
    // `isDescendantOf(over, active)` is directional, and getting it backwards would forbid the
    // one move a user most wants: dragging a nested folder back up to its parent.
    const { dragOver, state } = setup();

    dragOver('folder:inner', 'folder:outer', {
      overType: 'folder',
      activeType: 'folder',
      pointerY: 105
    });

    // Feedback appears at all, which is what "allowed" looks like here — folder-on-folder is
    // a reorder, so it draws a line rather than highlighting the target.
    expect(state().line).toEqual({ id: 'folder:outer', position: 'before' });
  });

  it('skips the descendant check entirely when no tree ref was given', () => {
    // The `treeNodesRef?.current &&` short-circuit. A caller with no ref gets no cycle
    // protection, which is worth pinning precisely because it looks identical to a legal drop.
    const { dragOver, state } = setup(false);

    dragOver('folder:outer', 'folder:inner', {
      overType: 'folder',
      activeType: 'folder',
      pointerY: 105
    });

    expect(state().line).toEqual({ id: 'folder:inner', position: 'before' });
  });

  it('reads the tree at drag time, not at mount time', () => {
    // Why the caller passes a ref rather than the array (see the `useExhaustiveDependencies`
    // suppression on `handleDragOver`): a folder auto-expands under the pointer mid-drag, so
    // the shape the guard has to check against is the one that exists NOW.
    const { dragOver, state, treeNodesRef } = setup();

    treeNodesRef.current = [
      { id: 'folder:outer', name: 'Outer', nodeType: 'folder', parentId: null, sortOrder: 0 },
      { id: 'folder:inner', name: 'Inner', nodeType: 'folder', parentId: null, sortOrder: 1 }
    ] as unknown as SidebarTreeNode[];
    dragOver('folder:outer', 'folder:inner', {
      overType: 'folder',
      activeType: 'folder',
      pointerY: 105
    });

    // Not a descendant any more, so the drop that was refused above is allowed.
    expect(state().line).toEqual({ id: 'folder:inner', position: 'before' });
  });
});

describe('useTreeDnd — the one thing it shows the user', () => {
  it('highlights a folder and draws no line', () => {
    const { dragOver, state } = setup();

    dragOver('item:a', 'folder:outer', { overType: 'folder' });

    expect(state()).toEqual({ folder: 'folder:outer', item: null, line: null, zone: 'on' });
  });

  it('marks a plain row as the target and draws no line', () => {
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:b', { pointerY: 120 });

    expect(state()).toEqual({ folder: null, item: 'item:b', line: null, zone: 'on' });
  });

  it('draws a line and highlights nothing', () => {
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:b', { pointerY: 105 });

    expect(state()).toEqual({
      folder: null,
      item: null,
      line: { id: 'item:b', position: 'before' },
      zone: 'before'
    });
  });

  it('drops the folder highlight when the pointer moves to a row edge', () => {
    // The transition, because each branch writes all three setters and a missed one leaves the
    // user told two things at once — a folder lit up AND a line between two rows.
    const { dragOver, state } = setup();
    dragOver('item:a', 'folder:outer', { overType: 'folder' });
    expect(state().folder).toBe('folder:outer');

    dragOver('item:a', 'item:b', { pointerY: 135 });

    expect(state()).toEqual({
      folder: null,
      item: null,
      line: { id: 'item:b', position: 'after' },
      zone: 'after'
    });
  });
});

describe('computeDropZone, through the hook', () => {
  it('files an item INTO a folder wherever the pointer sits on the row', () => {
    // The asymmetry the comment in the source calls out: a folder has no reorder edges while a
    // non-folder is dragged, because folders are reordered by dropping beside a SIBLING or via
    // the root zone. Both extremes of the row, since the 25% edges would say otherwise.
    const { dragOver, state } = setup();

    dragOver('item:a', 'folder:outer', { overType: 'folder', pointerY: 101 });
    expect(state().zone).toBe('on');

    dragOver('item:a', 'folder:outer', { overType: 'folder', pointerY: 139 });
    expect(state().zone).toBe('on');
  });

  it('splits a folder in half — with no "on" zone — when a folder is dragged', () => {
    // Folder-on-folder is a reorder, so the row is 50/50 and there is no middle: nesting a
    // folder by drag is deliberately impossible, the subfolder button does that.
    const { dragOver, state } = setup();

    dragOver('folder:inner', 'folder:outer', {
      overType: 'folder',
      activeType: 'folder',
      pointerY: 119
    });
    expect(state().zone).toBe('before');

    dragOver('folder:inner', 'folder:outer', {
      overType: 'folder',
      activeType: 'folder',
      pointerY: 121
    });
    expect(state().zone).toBe('after');
  });

  it('gives a plain row 25% edges and a 50% middle', () => {
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:b', { pointerY: 109 });
    expect(state().zone).toBe('before');
    dragOver('item:a', 'item:b', { pointerY: 120 });
    expect(state().zone).toBe('on');
    dragOver('item:a', 'item:b', { pointerY: 131 });
    expect(state().zone).toBe('after');
  });

  it('scales those edges with the row’s height', () => {
    // 25% of a 200px row is 50px, so the middle runs 150-250 rather than 110-130: 200 is 'on'
    // here where it would have been well past 'after' on the 40px row above, and 131 — the
    // 'after' offset up there — is still in this row's leading edge.
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:b', { pointerY: 200, rect: { top: 100, bottom: 300, height: 200 } });
    expect(state().zone).toBe('on');

    dragOver('item:a', 'item:b', { pointerY: 131, rect: { top: 100, bottom: 300, height: 200 } });
    expect(state().zone).toBe('before');
  });

  it('measures from where the pointer is now, not from where the drag began', () => {
    // pointerY = activatorEvent.clientY + delta.y. Ignoring the delta pins every zone to the
    // row the drag STARTED on, which is the row being dragged away from.
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:b', { pointerY: 0, deltaY: 135 });

    expect(state().zone).toBe('after');
  });

  it('treats a node with no declared type as a plain item', () => {
    // `over.data.current?.['nodeType'] || 'item'`. The fallback is what keeps a sortable
    // registered without data from being treated as a folder and swallowing the drop.
    const { dragOver, state } = setup();

    dragOver('item:a', 'item:b', { overType: undefined, pointerY: 105 });

    expect(state()).toMatchObject({ item: null, line: { id: 'item:b', position: 'before' } });
  });
});

describe('useTreeDnd — the drag lifecycle', () => {
  it('records which node is being dragged', () => {
    // `activeDragId` is what decides whether the root drop zone is offered at all.
    const { result } = setup();

    act(() => {
      result.current.handleDragStart({ active: { id: 'item:a' } } as never);
    });

    expect(result.current.activeDragId).toBe('item:a');
  });

  it('clears the visuals and the dragged id when a drag is cancelled', () => {
    // Escape mid-drag. Leaving `activeDragId` set keeps the root drop zone expanded over the
    // tree with no drag in flight.
    const { result, dragOver, state } = setup();
    act(() => {
      result.current.handleDragStart({ active: { id: 'item:a' } } as never);
    });
    dragOver('item:a', 'folder:outer', { overType: 'folder' });

    act(() => {
      result.current.handleDragCancel();
    });

    expect(state()).toMatchObject(CLEAR);
    expect(result.current.activeDragId).toBeNull();
  });

  it('resets the same state after a completed drop', () => {
    // `resetDragState` is the drop-side twin of `handleDragCancel` — a separate name for the
    // caller's benefit, the same clearing, and the caller must be able to use either.
    const { result, dragOver, state } = setup();
    act(() => {
      result.current.handleDragStart({ active: { id: 'item:a' } } as never);
    });
    dragOver('item:a', 'item:b', { pointerY: 105 });

    act(() => {
      result.current.resetDragState();
    });

    expect(state()).toMatchObject(CLEAR);
    expect(result.current.activeDragId).toBeNull();
  });

  it('leaves the committed zone alone on reset, because the drop handler still needs it', () => {
    // `clearVisuals` deliberately does not touch `lastDropZoneRef`: dnd-kit fires no dragOver
    // on the release, so the zone recorded by the last MOVE is the one the drop commits with.
    const { result, dragOver, state } = setup();
    dragOver('item:a', 'item:b', { pointerY: 105 });

    act(() => {
      result.current.resetDragState();
    });

    expect(state().zone).toBe('before');
  });
});
