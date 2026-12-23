/**
 * `Tree`'s drag-and-drop half: the functions that decide where a dropped row lands. All of it is
 * arithmetic against rects, so a wrong branch does not throw. It files the dragged row into the
 * wrong folder or reorders it to the wrong index.
 *
 * 1. **`treeRowCollision`** exists because a sortable wrapper's rect encloses its expanded
 *    children, so a connection's "center" sits down among its collections and `closestCenter`
 *    can never pick the connection itself. It matches the pointer against the visible
 *    `[data-tree-id]` row instead.
 * 2. **`computeTreeDropZone`** splits a row into drop-into vs reorder-around. A folder is all
 *    "on" unless a folder is being dragged; a leaf reserves its outer 25% for before/after.
 *    Dragging a query onto a folder must file it INTO the folder wherever the pointer sits.
 * 3. **`handleDragOver`** picks between `overrideDropZone` and the computed zone and records the
 *    answer in `lastZoneRef`.
 * 4. **`handleSortEnd`** commits it: raw ids to `onRootDragEnd`, or a spliced order to
 *    `onRootReorder`.
 *
 * The zone is stored in a ref and shows only as a Tailwind class on the row, and asserting on
 * that would pin the styling mechanism. So each case drives a dragOver and then a drop, and
 * asserts on the committed argument, which is also the value the sidebar acts on.
 *
 * dnd-kit is mocked at the module boundary, as in `tabDragContext.client.test.tsx`: its pointer
 * sensors need real layout, which happy-dom lacks.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

type Collision = { id: string };

/** The props the mocked `DndContext` hands back, so the handlers can be driven directly. */
const captured: {
  onDragStart?: (e: unknown) => void;
  onDragOver?: (e: unknown) => void;
  onDragEnd?: (e: unknown) => void;
  collisionDetection?: (args: unknown) => Collision[];
} = {};

/** A sentinel so a fall-through to dnd-kit's own strategy is distinguishable from a row match. */
const CLOSEST_CENTER = [{ id: '__closest_center__' }];

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragOver,
    onDragEnd,
    collisionDetection
  }: Record<string, never>) => {
    Object.assign(captured, { onDragStart, onDragOver, onDragEnd, collisionDetection });
    return children;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => children,
  useSensor: () => ({}),
  useSensors: (...sensors: unknown[]) => sensors,
  PointerSensor: 'PointerSensor',
  closestCenter: () => CLOSEST_CENTER,
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false })
}));

/**
 * Which row's sortable listener fired, in order. dnd-kit hands each `useSortable` an
 * `onPointerDown` that starts a drag on that id; `SortableRootItem` wraps it. Recording the id
 * is how the nested-row cases below tell which of two overlapping wrappers claimed the press.
 */
const pointerDowns: string[] = [];

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => children,
  useSortable: ({ id }: { id: string }) => ({
    listeners: {
      onPointerDown: () => {
        pointerDowns.push(id);
      }
    },
    setNodeRef: () => {},
    isDragging: false
  }),
  verticalListSortingStrategy: 'vertical'
}));

import { TREE_ROOT_DROP_ID } from '@renderer/components/dndShared';
import { Tree, type TreeNode, type TreeProps } from '@renderer/components/tree/index';

/**
 * Where each row "is". happy-dom does no layout, so every `getBoundingClientRect` is a 0×0 box
 * and every threshold in `computeTreeDropZone` would collapse onto the same number. The prototype
 * is replaced with a lookup keyed by `data-tree-id`.
 */
const ROWS: Record<string, { top: number; height: number }> = {
  'folder:f1': { top: 0, height: 20 }, // mid 10
  'folder:f2': { top: 300, height: 20 }, // mid 310
  'fav:b': { top: 100, height: 20 }, // 25% = 5px: before <105, after >115
  'fav:c': { top: 200, height: 40 } // 25% = 10px: before <210, after >230
};

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const row = ROWS[this.getAttribute('data-tree-id') ?? ''] ?? { top: 0, height: 0 };
    return {
      top: row.top,
      bottom: row.top + row.height,
      height: row.height,
      y: row.top,
      left: 0,
      right: 0,
      width: 0,
      x: 0,
      toJSON: () => ({})
    } as DOMRect;
  };
});

/**
 * folder:f1
 * └── fav:a
 * folder:f2
 * fav:b
 * fav:c
 *
 * Ids carry the `folder:` prefix the component branches on: it is the only thing that
 * distinguishes a drop-into target from a reorder target.
 */
const nodes: TreeNode[] = [
  { id: 'folder:f1', label: 'Reports', children: [{ id: 'fav:a', label: 'Alpha' }] },
  { id: 'folder:f2', label: 'Archive' },
  { id: 'fav:b', label: 'Beta' },
  { id: 'fav:c', label: 'Gamma' }
];
const ROOT_IDS = ['folder:f1', 'folder:f2', 'fav:b', 'fav:c'];

/** A `DragOverEvent`/`DragEndEvent` reduced to the four fields the handlers read. */
const dragEvent = (
  activeId: string,
  overId: string | null,
  opts: { pointerY?: number; deltaY?: number; overRect?: { top: number; height: number } } = {}
) => ({
  active: { id: activeId },
  over:
    overId === null
      ? null
      : {
          id: overId,
          rect: {
            top: opts.overRect?.top ?? 0,
            height: opts.overRect?.height ?? 0,
            bottom: (opts.overRect?.top ?? 0) + (opts.overRect?.height ?? 0)
          }
        },
  delta: { x: 0, y: opts.deltaY ?? 0 },
  activatorEvent: { clientY: opts.pointerY ?? 0 }
});

const fire = (handler: ((e: unknown) => void) | undefined, event: unknown) => {
  act(() => {
    handler?.(event);
  });
};

describe('treeRowCollision', () => {
  /** A sortable wrapper (tall, encloses children) around one visible row (short). */
  const container = (id: string, row: { top: number; height: number } | null) => {
    const wrapper = document.createElement('div');
    if (row) {
      const rowEl = document.createElement('div');
      rowEl.setAttribute('data-tree-id', id);
      ROWS[id] = row;
      wrapper.appendChild(rowEl);
    }
    return { id, node: { current: wrapper } };
  };

  const collide = (pointerY: number | null, containers: unknown[]) =>
    captured.collisionDetection?.({
      droppableContainers: containers,
      ...(pointerY === null ? {} : { pointerCoordinates: { x: 0, y: pointerY } })
    });

  beforeEach(() => {
    render(<Tree nodes={nodes} sortableRoots onRootReorder={vi.fn()} />);
  });

  it('picks the container whose visible row spans the pointer, not the closest center', () => {
    // The whole reason the function exists: a parent's wrapper rect reaches down past its
    // children, so closestCenter cannot pick it. Its own row still can.
    const result = collide(310, [
      container('collision:leaf', { top: 100, height: 20 }),
      container('collision:parent', { top: 300, height: 20 })
    ]);
    expect(result).toEqual([{ id: 'collision:parent' }]);
  });

  it('takes the first container whose row spans the pointer when two overlap', () => {
    // Sticky headers can leave two rows covering the same y. Iteration order decides, and the
    // order is dnd-kit's registration order — pinned so a change of tie-break is visible.
    const result = collide(105, [
      container('collision:first', { top: 100, height: 20 }),
      container('collision:second', { top: 100, height: 20 })
    ]);
    expect(result).toEqual([{ id: 'collision:first' }]);
  });

  it('skips a container that has no mounted node instead of throwing', () => {
    const unmounted = { id: 'collision:unmounted', node: { current: undefined } };
    const result = collide(105, [
      unmounted,
      container('collision:mounted', { top: 100, height: 20 })
    ]);
    expect(result).toEqual([{ id: 'collision:mounted' }]);
  });

  it('skips a wrapper that contains no tree row and keeps scanning', () => {
    // The root drop zone is a droppable with no `[data-tree-id]` inside it.
    const result = collide(105, [
      container('collision:rowless', null),
      container('collision:withrow', { top: 100, height: 20 })
    ]);
    expect(result).toEqual([{ id: 'collision:withrow' }]);
  });

  it('falls back to closestCenter when the pointer is past every row', () => {
    const result = collide(9000, [container('collision:only', { top: 100, height: 20 })]);
    expect(result).toEqual(CLOSEST_CENTER);
  });

  it('falls back to closestCenter when the collision args carry no pointer coordinates', () => {
    // The keyboard sensor produces collisions with no pointer; dnd-kit's strategy must answer.
    const result = collide(null, [container('collision:only2', { top: 100, height: 20 })]);
    expect(result).toEqual(CLOSEST_CENTER);
  });
});

describe('the drop zone a drop is committed with', () => {
  let onRootDragEnd: Mock<NonNullable<TreeProps['onRootDragEnd']>>;

  /** Drags `activeId` to `pointerY` over `overId`, drops, and returns the committed zone. */
  const dropAt = (activeId: string, overId: string, opts: Parameters<typeof dragEvent>[2] = {}) => {
    fire(captured.onDragOver, dragEvent(activeId, overId, opts));
    fire(captured.onDragEnd, dragEvent(activeId, overId, opts));
    return onRootDragEnd.mock.calls.at(-1)?.[2];
  };

  beforeEach(() => {
    onRootDragEnd = vi.fn<NonNullable<TreeProps['onRootDragEnd']>>();
    render(<Tree nodes={nodes} sortableRoots onRootDragEnd={onRootDragEnd} />);
  });

  it('files a leaf INTO a hovered folder wherever in the row the pointer sits', () => {
    // The asymmetry that makes folders usable: a folder row has no reorder edges while a
    // non-folder is being dragged, so a query dropped anywhere on it goes in rather than
    // beside it. Both extremes of the row, because the 25% edges would have said otherwise.
    expect(dropAt('fav:b', 'folder:f2', { pointerY: 301 })).toBe('on');
    expect(dropAt('fav:b', 'folder:f2', { pointerY: 319 })).toBe('on');
  });

  it('splits a hovered folder at its midpoint when a folder is being dragged', () => {
    // Folder-on-folder is a reorder, not a nest, so the row splits 50/50 (mid = 310).
    expect(dropAt('folder:f1', 'folder:f2', { pointerY: 305 })).toBe('before');
    expect(dropAt('folder:f1', 'folder:f2', { pointerY: 315 })).toBe('after');
  });

  it('reserves a leaf row’s outer quarters for reordering and its middle for dropping on', () => {
    // fav:b spans 100–120, so the thresholds are 105 and 115.
    expect(dropAt('fav:c', 'fav:b', { pointerY: 102 })).toBe('before');
    expect(dropAt('fav:c', 'fav:b', { pointerY: 110 })).toBe('on');
    expect(dropAt('fav:c', 'fav:b', { pointerY: 118 })).toBe('after');
  });

  it('scales the quarter thresholds with the row’s height', () => {
    // fav:c spans 200–240, so 212 is inside the middle half here where the same offset from
    // the top would have been 'after' on the 20px row above.
    expect(dropAt('fav:b', 'fav:c', { pointerY: 212 })).toBe('on');
    expect(dropAt('fav:b', 'fav:c', { pointerY: 205 })).toBe('before');
    expect(dropAt('fav:b', 'fav:c', { pointerY: 235 })).toBe('after');
  });

  it('measures from where the pointer is NOW, not from where the drag began', () => {
    // pointerY = activatorEvent.clientY + delta.y. Dropping the accumulated delta would pin
    // every zone to the row the drag STARTED on, which is the row being dragged away.
    expect(dropAt('fav:c', 'fav:b', { pointerY: 0, deltaY: 118 })).toBe('after');
    expect(dropAt('fav:c', 'fav:b', { pointerY: 200, deltaY: -98 })).toBe('before');
  });

  it('falls back to the droppable rect when the hovered id has no row in the DOM', () => {
    // The root drop zone and any not-yet-rendered row take this path.
    expect(
      dropAt('fav:b', 'no-such-row', { pointerY: 402, overRect: { top: 400, height: 20 } })
    ).toBe('before');
    expect(
      dropAt('fav:b', 'no-such-row', { pointerY: 410, overRect: { top: 400, height: 20 } })
    ).toBe('on');
  });

  it('keeps the zone from the previous move when the drop needs no recomputation', () => {
    // `handleSortEnd` reads the zone off a ref rather than recomputing it, so the last move during
    // the drag is what commits: dnd-kit fires no dragOver on the release itself.
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 102 }));
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b', { pointerY: 9999 }));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'fav:b', 'before');
  });

  it('commits "on" for a drop that never moved over anything', () => {
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b'));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'fav:b', 'on');
  });
});

describe('overrideDropZone', () => {
  it('wins over the computed zone', () => {
    // How the Connections section makes a database row a copy-on-drop target: the pointer is
    // in the row's top quarter, which would otherwise have reordered.
    const onRootDragEnd = vi.fn();
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={onRootDragEnd}
        overrideDropZone={() => 'on'}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 101 }));
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b', { pointerY: 101 }));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'fav:b', 'on');
  });

  it('receives the raw active and over ids', () => {
    const overrideDropZone = vi.fn(() => null);
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={vi.fn()}
        overrideDropZone={overrideDropZone}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 110 }));
    expect(overrideDropZone).toHaveBeenCalledWith('fav:c', 'fav:b');
  });

  it('falls through to the computed zone when it returns null', () => {
    const onRootDragEnd = vi.fn();
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={onRootDragEnd}
        overrideDropZone={() => null}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 101 }));
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b', { pointerY: 101 }));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'fav:b', 'before');
  });

  it('refuses the drop entirely when it returns "none"', () => {
    // The reading `null` cannot express. A drop that means something on only a few rows must be
    // able to refuse the rest. Otherwise the tree answers with its reorder geometry: a caret
    // between two rows it would never reorder, and an `onRootDragEnd` call for a pair the consumer
    // rejected.
    const onRootDragEnd = vi.fn();
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={onRootDragEnd}
        overrideDropZone={() => 'none'}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 101 }));
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b', { pointerY: 101 }));
    expect(onRootDragEnd).not.toHaveBeenCalled();
  });

  it('does not let a refusal linger over the next row the pointer reaches', () => {
    // The refusal is recorded in the same ref the zone is, so a drag that crosses a refused row
    // on its way to a real target must not arrive carrying the refusal.
    const onRootDragEnd = vi.fn();
    const overrideDropZone = (_active: string, over: string) =>
      over === 'folder:f2' ? ('none' as const) : null;
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={onRootDragEnd}
        overrideDropZone={overrideDropZone}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:c', 'folder:f2', { pointerY: 305 }));
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 102 }));
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b', { pointerY: 102 }));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'fav:b', 'before');
  });

  it('does not carry a refusal into the next drag', () => {
    // The zone lives in a ref across the whole drag, because dnd-kit fires no dragOver on the
    // release. So a drag that ENDED on a refused row would leave 'none' behind, and the next
    // drag — released without ever crossing a row — would silently do nothing.
    const onRootDragEnd = vi.fn();
    let refuse = true;
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={onRootDragEnd}
        overrideDropZone={() => (refuse ? ('none' as const) : null)}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:c', 'fav:b', { pointerY: 102 }));
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b', { pointerY: 102 }));
    expect(onRootDragEnd).not.toHaveBeenCalled();

    refuse = false;
    fire(captured.onDragStart, { active: { id: 'fav:c' } });
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:b'));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'fav:b', 'on');
  });

  it('withholds the root drop band from a drag it refuses at the root id', () => {
    // Asked once per drag, about `TREE_ROOT_DROP_ID`. Without it, "Drop here for root level"
    // unrolls under a dragged collection, which has no root level to be moved to.
    const overrideDropZone = vi.fn((_active: string, over: string) =>
      over === TREE_ROOT_DROP_ID ? ('none' as const) : null
    );
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={vi.fn()}
        overrideDropZone={overrideDropZone}
      />
    );
    fire(captured.onDragStart, { active: { id: 'fav:a' } });
    expect(overrideDropZone).toHaveBeenCalledWith('fav:a', TREE_ROOT_DROP_ID);
    expect(screen.queryByText('Drop here for root level')).toBeNull();
  });

  it('opens the root drop band for a nested row it does not refuse', () => {
    render(<Tree nodes={nodes} sortableRoots onRootDragEnd={vi.fn()} />);
    fire(captured.onDragStart, { active: { id: 'fav:a' } });
    expect(screen.getByText('Drop here for root level')).toBeTruthy();
  });

  it('is not consulted when the row is hovering itself', () => {
    // The early return in handleDragOver: a row cannot be its own drop target, and asking a
    // consumer to special-case that would push the check into every consumer.
    const overrideDropZone = vi.fn(() => 'on' as const);
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={vi.fn()}
        overrideDropZone={overrideDropZone}
      />
    );
    fire(captured.onDragOver, dragEvent('fav:b', 'fav:b', { pointerY: 110 }));
    expect(overrideDropZone).not.toHaveBeenCalled();
  });
});

describe('committing the drop', () => {
  it('hands raw ids to onRootDragEnd in preference to reordering', () => {
    // Documented precedence (`TreeProps.onRootDragEnd`): a consumer that wants the raw drop
    // gets it, and the built-in splice must not also run.
    const onRootDragEnd = vi.fn();
    const onRootReorder = vi.fn();
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootDragEnd={onRootDragEnd}
        onRootReorder={onRootReorder}
      />
    );
    fire(captured.onDragEnd, dragEvent('fav:c', 'folder:f1'));
    expect(onRootDragEnd).toHaveBeenCalledWith('fav:c', 'folder:f1', 'on');
    expect(onRootReorder).not.toHaveBeenCalled();
  });

  it('reorders root ids when a row is dragged upward', () => {
    const onRootReorder = vi.fn();
    render(<Tree nodes={nodes} sortableRoots onRootReorder={onRootReorder} />);
    fire(captured.onDragEnd, dragEvent('fav:c', 'folder:f1'));
    expect(onRootReorder).toHaveBeenCalledWith(['fav:c', 'folder:f1', 'folder:f2', 'fav:b']);
  });

  it('reorders root ids when a row is dragged downward', () => {
    // The remove-then-insert order matters in this direction: splicing the source out first
    // shifts the target index down by one, which is what makes the row land AT the target.
    const onRootReorder = vi.fn();
    render(<Tree nodes={nodes} sortableRoots onRootReorder={onRootReorder} />);
    fire(captured.onDragEnd, dragEvent('folder:f1', 'fav:b'));
    expect(onRootReorder).toHaveBeenCalledWith(['folder:f2', 'fav:b', 'folder:f1', 'fav:c']);
  });

  it('does nothing when the drag ended over nothing', () => {
    const onRootReorder = vi.fn();
    const onRootDragEnd = vi.fn();
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootReorder={onRootReorder}
        onRootDragEnd={onRootDragEnd}
      />
    );
    fire(captured.onDragEnd, dragEvent('fav:c', null));
    expect(onRootReorder).not.toHaveBeenCalled();
    expect(onRootDragEnd).not.toHaveBeenCalled();
  });

  it('does nothing when a row is dropped on itself', () => {
    const onRootReorder = vi.fn();
    const onRootDragEnd = vi.fn();
    render(
      <Tree
        nodes={nodes}
        sortableRoots
        onRootReorder={onRootReorder}
        onRootDragEnd={onRootDragEnd}
      />
    );
    fire(captured.onDragEnd, dragEvent('fav:c', 'fav:c'));
    expect(onRootReorder).not.toHaveBeenCalled();
    expect(onRootDragEnd).not.toHaveBeenCalled();
  });

  it('does not reorder when the dragged row is not a root node', () => {
    // fav:a is a child of folder:f1. indexOf returns -1 and the splice would otherwise move
    // the LAST root id (`splice(-1, 1)`), silently reordering a row nobody dragged.
    const onRootReorder = vi.fn();
    render(
      <Tree nodes={nodes} sortableIds={[...ROOT_IDS, 'fav:a']} onRootReorder={onRootReorder} />
    );
    fire(captured.onDragEnd, dragEvent('fav:a', 'fav:b'));
    expect(onRootReorder).not.toHaveBeenCalled();
  });

  it('does not reorder when the drop target is not a root node', () => {
    const onRootReorder = vi.fn();
    render(
      <Tree nodes={nodes} sortableIds={[...ROOT_IDS, 'fav:a']} onRootReorder={onRootReorder} />
    );
    fire(captured.onDragEnd, dragEvent('fav:b', '__root_drop__'));
    expect(onRootReorder).not.toHaveBeenCalled();
  });
});

describe('the root drop zone', () => {
  const PROMPT = 'Drop here for root level';

  it('stays hidden until a drag starts', () => {
    render(<Tree nodes={nodes} sortableRoots onRootReorder={vi.fn()} />);
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument();
  });

  it('appears while a row that is not already at root level is dragged', () => {
    // The only rows it can help: a nested one. Offering "move to root" for a row already at
    // root is a no-op target that just covers the tree.
    render(<Tree nodes={nodes} sortableIds={[...ROOT_IDS, 'fav:a']} onRootReorder={vi.fn()} />);
    fire(captured.onDragStart, { active: { id: 'fav:a' } });
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
  });

  it('stays hidden while a root row is dragged', () => {
    render(<Tree nodes={nodes} sortableRoots onRootReorder={vi.fn()} />);
    fire(captured.onDragStart, { active: { id: 'fav:b' } });
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument();
  });

  it('disappears again once the drag ends', () => {
    render(<Tree nodes={nodes} sortableIds={[...ROOT_IDS, 'fav:a']} onRootReorder={vi.fn()} />);
    fire(captured.onDragStart, { active: { id: 'fav:a' } });
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
    fire(captured.onDragEnd, dragEvent('fav:a', null));
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument();
  });

  it('is absent entirely when sortable ids are given with no drop callback', () => {
    // `hasDnd` needs both. Without a callback there is no DndContext at all, so a tree that
    // merely lists sortable ids does not sprout a drop target that can do nothing.
    captured.onDragStart = undefined;
    render(<Tree nodes={nodes} sortableRoots />);
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument();
    expect(captured.onDragStart).toBeUndefined();
    cleanup();
  });
});

describe('nested sortable rows', () => {
  const sortableIds = [...ROOT_IDS, 'fav:a'];

  /** The `role="none"` wrapper `SortableRootItem` puts around a sortable row. */
  const wrapperOf = (id: string) =>
    screen.getByTestId(`tree-node-${id}`).closest('[role="none"]') as HTMLElement;

  beforeEach(() => {
    pointerDowns.length = 0;
    render(
      <Tree
        nodes={nodes}
        sortableIds={sortableIds}
        defaultExpandedIds={['folder:f1']}
        onRootReorder={vi.fn()}
      />
    );
  });

  it('wraps a sortable child, not only the roots', () => {
    // A nested row is only draggable if it got its own wrapper: the child branch of
    // `renderChildren`, which the root-only path never reaches.
    expect(wrapperOf('fav:a')).not.toBeNull();
    expect(pointerDowns).toEqual([]);
  });

  it('starts the drag on the pressed row alone, not on its parent as well', () => {
    // Why the listeners are wrapped in stopPropagation: a connection inside a folder sits in
    // two nested wrappers, and React would bubble the press to the outer one too. Grabbing a
    // child would then drag the whole folder.
    fireEvent.pointerDown(wrapperOf('fav:a'));
    expect(pointerDowns).toEqual(['fav:a']);
  });

  it('still starts the drag when the pressed row is the outer one', () => {
    fireEvent.pointerDown(wrapperOf('folder:f1'));
    expect(pointerDowns).toEqual(['folder:f1']);
  });

  it('leaves a row that is not sortable with no wrapper to press', () => {
    cleanup();
    render(<Tree nodes={nodes} sortableIds={['folder:f1']} onRootReorder={vi.fn()} />);
    expect(screen.getByTestId('tree-node-fav:b').closest('[role="none"]')).toBeNull();
  });
});

/**
 * `sortableIds` alone is not drag-and-drop. `Tree` mounts its `DndContext` only when a commit
 * callback came with the ids. Ids without a callback must not render `useSortable` outside any
 * provider or draw drop indicators for a drag that could never start. No shipped consumer does
 * that (both trees pass a callback), so nothing else would notice.
 */
describe('sortable ids with no callback to commit to', () => {
  beforeEach(() => {
    pointerDowns.length = 0;
    render(<Tree nodes={nodes} sortableIds={ROOT_IDS} defaultExpandedIds={['folder:f1']} />);
  });

  it('wraps no row, so nothing calls useSortable outside a DndContext', () => {
    for (const id of ROOT_IDS) {
      expect(screen.getByTestId(`tree-node-${id}`).closest('[role="none"]')).toBeNull();
    }
  });

  it('starts no drag when a row is pressed', () => {
    fireEvent.pointerDown(screen.getByTestId('tree-node-folder:f1'));
    expect(pointerDowns).toEqual([]);
  });

  it('offers no root drop zone', () => {
    expect(screen.queryByTestId(`tree-node-${TREE_ROOT_DROP_ID}`)).toBeNull();
    expect(screen.queryByText(/drop here for root level/i)).toBeNull();
  });
});
