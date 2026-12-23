/**
 * Cross-panel tab drag: the logic that decides where a tab lands.
 *
 * 1. **`customCollisionDetection`.** A panel's drop zone and the sortable tabs inside it overlap
 *    by construction, so something has to break the tie. It prefers the panel zone (found with
 *    the forgiving `rectIntersection`) but hands the sortable item back FIRST when the pointer is
 *    literally on top of one, which is what makes dropping "between two tabs" possible at all.
 * 2. **`handleDragEnd`'s two branches.** Same panel means a reorder computed by splice; a
 *    different panel means a move. Get the branch wrong and a reorder silently relocates the tab.
 *
 * dnd-kit is mocked at the module boundary because its handlers are the seam: pointer sensors
 * need real layout, which happy-dom does not have, and the handlers are what the app owns.
 */

import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Collision = { id: string };

const captured: {
  onDragStart?: (e: unknown) => void;
  onDragOver?: (e: unknown) => void;
  onDragMove?: (e: unknown) => void;
  onDragEnd?: (e: unknown) => void;
  onDragCancel?: () => void;
  collisionDetection?: (args: unknown) => Collision[];
} = {};

/** What the three dnd-kit strategies answer, so the preference logic can be driven directly. */
const strategies = {
  rectIntersection: [] as Collision[],
  pointerWithin: [] as Collision[],
  closestCenter: [] as Collision[],
  /**
   * The ids `closestCenter` was actually asked about, on its last call. The keyboard branch
   * calls it over a SHORTER list: a panel band is the size of a whole panel, so its centre can
   * be nearer the dragged tab than the next tab's centre is. Only the argument shows that.
   */
  closestCenterSaw: [] as string[]
};

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragOver,
    onDragMove,
    onDragEnd,
    onDragCancel,
    collisionDetection
  }: Record<string, never>) => {
    Object.assign(captured, {
      onDragStart,
      onDragOver,
      onDragMove,
      onDragEnd,
      onDragCancel,
      collisionDetection
    });
    return children;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => children,
  useSensor: () => ({}),
  useSensors: (...sensors: unknown[]) => sensors,
  PointerSensor: 'PointerSensor',
  KeyboardSensor: 'KeyboardSensor',
  rectIntersection: () => strategies.rectIntersection,
  pointerWithin: () => strategies.pointerWithin,
  closestCenter: (args: { droppableContainers?: Array<{ id: string }> }) => {
    strategies.closestCenterSaw = (args?.droppableContainers ?? []).map((c) => c.id);
    return strategies.closestCenter;
  }
}));
vi.mock('@dnd-kit/sortable', () => ({ sortableKeyboardCoordinates: () => ({}) }));

import { SPLIT_DWELL_MS } from '@renderer/components/tabs/splitZones';
import { TabDragProvider, useTabDrag } from '@renderer/contexts/tabDragContext';

const PANELS: Record<string, Array<{ id: string; text?: string; color?: string }>> = {
  p1: [
    { id: 't1', text: 'Users', color: '#f00' },
    { id: 't2', text: 'Orders' },
    { id: 't3', text: 'Events' }
  ],
  p2: [{ id: 'u1', text: 'Analytics' }]
};

/** A drag event's `active`/`over`, shaped the way dnd-kit's sortable data is. */
const inPanel = (id: string, panelId: string) => ({
  id,
  data: { current: { sortable: { containerId: panelId } } }
});
const panelZone = (panelId: string) => ({ id: `panel-drop-${panelId}`, data: { current: {} } });
/** dnd-kit hangs the hovered droppable's measured box off `over.rect`. */
const withRect = <T,>(over: T, left: number, width: number) => ({ ...over, rect: { left, width } });
/**
 * The whole measured box, which the edge bands need and the caret does not. A panel drop
 * target's rect is the CONTENT area (the tab strip is deliberately outside it), so these
 * coordinates are the region a split would actually divide.
 */
const withBox = <T,>(over: T, left: number, top: number, width: number, height: number) => ({
  ...over,
  rect: { left, top, width, height, right: left + width, bottom: top + height }
});
const bare = (id: string) => ({ id, data: { current: {} } });

function Probe() {
  const { draggedTab, overPanelId, insertion, splitIntent } = useTabDrag();
  return (
    <div>
      <span data-testid="dragged">
        {draggedTab ? `${draggedTab.id}@${draggedTab.sourcePanelId}` : '—'}
      </span>
      <span data-testid="over">{overPanelId ?? '—'}</span>
      <span data-testid="insertion">
        {insertion ? `${insertion.panelId}:${insertion.index}` : '—'}
      </span>
      <span data-testid="split">
        {splitIntent ? `${splitIntent.panelId}:${splitIntent.edge}` : '—'}
      </span>
    </div>
  );
}

/**
 * Where the pointer is, relative to the tab it is over.
 *
 * `insertionIndexFor` decides before-or-after by comparing the pointer against the hovered tab's
 * horizontal midpoint, and it needs three things dnd-kit supplies for real and the mock does not:
 * the over-rect, the activator event's start position, and the drag delta. Omitting `aim`
 * entirely leaves the guards to fall through to "before".
 */
type Aim = { rect?: { left: number; width: number }; pointerX: number; pointerY?: number };

function spread(aim?: Aim) {
  if (!aim) return {};
  return {
    activatorEvent: { clientX: aim.pointerX, clientY: aim.pointerY },
    delta: { x: 0, y: 0 }
  };
}

function setup(panels: typeof PANELS = PANELS) {
  const onTabReorder = vi.fn();
  const onTabMove = vi.fn();
  const onTabSplit = vi.fn();
  const getTabsForPanel = vi.fn((panelId: string) => panels[panelId] ?? []);
  render(
    <TabDragProvider
      onTabReorder={onTabReorder}
      onTabMove={onTabMove}
      onTabSplit={onTabSplit}
      getTabsForPanel={getTabsForPanel}
    >
      <Probe />
    </TabDragProvider>
  );
  return {
    onTabReorder,
    onTabMove,
    onTabSplit,
    getTabsForPanel,
    start: (active: unknown) => act(() => captured.onDragStart?.({ active })),
    over: (over: unknown, aim?: Aim) => act(() => captured.onDragOver?.({ over, ...spread(aim) })),
    /**
     * A pointer move that does NOT change the droppable: the frame dnd-kit reports through
     * `onDragMove` and not through `onDragOver`, which fires on `[over?.id]` alone. Travelling
     * across a panel is made of these, and reading position only on the other event would freeze
     * an edge band at whichever one the pointer entered through.
     */
    move: (over: unknown, aim?: Aim) => act(() => captured.onDragMove?.({ over, ...spread(aim) })),
    end: (active: unknown, over: unknown, aim?: Aim) =>
      act(() => captured.onDragEnd?.({ active, over, ...spread(aim) })),
    cancel: () => act(() => captured.onDragCancel?.()),
    dragged: () => screen.getByTestId('dragged').textContent,
    overPanel: () => screen.getByTestId('over').textContent,
    insertion: () => screen.getByTestId('insertion').textContent,
    split: () => screen.getByTestId('split').textContent
  };
}

beforeEach(() => {
  for (const key of Object.keys(captured)) delete (captured as Record<string, unknown>)[key];
  strategies.rectIntersection = [];
  strategies.pointerWithin = [];
  strategies.closestCenter = [];
  strategies.closestCenterSaw = [];
});

describe('customCollisionDetection', () => {
  /**
   * The droppables of a two-panel workspace: three tabs, one tab, and a band per panel.
   *
   * The band ids are what the keyboard branch filters out, so the list has to hold them.
   */
  const CONTAINERS = [
    { id: 't1' },
    { id: 't2' },
    { id: 't3' },
    { id: 'panel-drop-p1' },
    { id: 'u1' },
    { id: 'panel-drop-p2' }
  ];

  /**
   * `pointerCoordinates` decides which branch runs, so it is part of every call rather than
   * defaulted away. A pointer drag has coordinates; a KEYBOARD drag has `null`, which is dnd-kit's
   * own value for it and not an omission.
   */
  const detect = (over: Record<string, unknown> = {}) => {
    setup();
    return captured.collisionDetection!({
      pointerCoordinates: { x: 120, y: 16 },
      droppableContainers: CONTAINERS,
      ...over
    } as never);
  };

  it('prefers the panel drop zone over whatever closestCenter would say', () => {
    // Panel zones are large and forgiving; `closestCenter` alone would fight them.
    strategies.rectIntersection = [{ id: 'panel-drop-p2' }];
    strategies.closestCenter = [{ id: 't1' }];
    expect(detect()).toEqual([{ id: 'panel-drop-p2' }]);
  });

  it('puts the sortable item FIRST when the pointer is directly over one', () => {
    // This ordering is what lets a tab be dropped at a position rather than just into a panel;
    // the panel zone stays in the list so the drop still knows which panel it is.
    strategies.rectIntersection = [{ id: 'panel-drop-p2' }];
    strategies.pointerWithin = [{ id: 'u1' }];
    expect(detect()).toEqual([{ id: 'u1' }, { id: 'panel-drop-p2' }]);
  });

  it('ignores a pointer that is only over the panel zone itself', () => {
    strategies.rectIntersection = [{ id: 'panel-drop-p2' }];
    strategies.pointerWithin = [{ id: 'panel-drop-p2' }];
    expect(detect()).toEqual([{ id: 'panel-drop-p2' }]);
  });

  it('finds the panel zone even when it is not the first intersection', () => {
    strategies.rectIntersection = [{ id: 't1' }, { id: 'panel-drop-p1' }];
    expect(detect()).toEqual([{ id: 'panel-drop-p1' }]);
  });

  it('falls back to closestCenter when no panel zone is in reach', () => {
    strategies.rectIntersection = [{ id: 't2' }];
    strategies.closestCenter = [{ id: 't2' }];
    expect(detect()).toEqual([{ id: 't2' }]);
  });

  /**
   * A keyboard drag. `pointerWithin` answers `[]` for every position of one, because there is no
   * pointer to be within anything. Without a separate branch every step would resolve to the
   * panel band, `handleDragEnd` would look that id up as a tab id, find -1, and reorder nothing:
   * the tab would drop back where it started.
   */
  describe('with no pointer, which is a keyboard drag', () => {
    it('resolves to a TAB rather than to the panel band', () => {
      strategies.rectIntersection = [{ id: 'panel-drop-p1' }];
      // What a pointer drag would have answered, and it is the wrong answer here.
      strategies.pointerWithin = [];
      strategies.closestCenter = [{ id: 't2' }];

      expect(detect({ pointerCoordinates: null })).toEqual([{ id: 't2' }, { id: 'panel-drop-p1' }]);
    });

    it('hides the panel bands from closestCenter', () => {
      strategies.rectIntersection = [{ id: 'panel-drop-p1' }];
      strategies.closestCenter = [{ id: 't2' }];

      detect({ pointerCoordinates: null });

      expect(strategies.closestCenterSaw).toEqual(['t1', 't2', 't3', 'u1']);
    });

    it('still answers the panel band when the drag is over no tab at all', () => {
      // An empty panel has a band and no tabs. Nothing to reorder, and the band is what makes it
      // a move rather than a no-op.
      strategies.rectIntersection = [{ id: 'panel-drop-p2' }];
      strategies.closestCenter = [];

      expect(detect({ pointerCoordinates: null })).toEqual([{ id: 'panel-drop-p2' }]);
    });

    it('leaves a POINTER drag on pointerWithin, which is the more exact question', () => {
      strategies.rectIntersection = [{ id: 'panel-drop-p1' }];
      strategies.pointerWithin = [{ id: 't1' }];
      strategies.closestCenter = [{ id: 't3' }];

      expect(detect()).toEqual([{ id: 't1' }, { id: 'panel-drop-p1' }]);
      expect(strategies.closestCenterSaw).toEqual([]);
    });
  });
});

describe('drag lifecycle', () => {
  it('publishes the dragged tab, with its label and colour, on start', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    expect(h.dragged()).toBe('t1@p1');
    expect(screen.getByText('Users')).toBeInTheDocument();
  });

  it('renders the overlay without a colour dot for an uncoloured tab', () => {
    const h = setup();
    h.start(inPanel('t2', 'p1'));
    expect(screen.getByText('Orders')).toBeInTheDocument();
  });

  it('ignores a drag start with no panel in its sortable data', () => {
    // A draggable outside a SortableContext has no container id; there is no panel to reorder
    // within and no source to move from, so the drag is not ours.
    const h = setup();
    h.start(bare('t1'));
    expect(h.dragged()).toBe('—');
  });

  it('tracks the panel under the pointer, by zone id or by the tab’s container', () => {
    const h = setup();
    h.over(panelZone('p2'));
    expect(h.overPanel()).toBe('p2');

    h.over(inPanel('t3', 'p1'));
    expect(h.overPanel()).toBe('p1');
  });

  it('clears the highlight when the pointer leaves every target', () => {
    const h = setup();
    h.over(panelZone('p2'));
    h.over(undefined);
    expect(h.overPanel()).toBe('—');
  });

  it('clears the highlight over a target that belongs to no panel', () => {
    const h = setup();
    h.over(panelZone('p2'));
    h.over(bare('something-else'));
    expect(h.overPanel()).toBe('—');
  });

  it('clears both on cancel, so an Escape leaves no stuck overlay', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(panelZone('p2'));
    h.cancel();
    expect(h.dragged()).toBe('—');
    expect(h.overPanel()).toBe('—');
  });
});

describe('drop — reordering inside one panel', () => {
  it('moves the tab to the position it was dropped on', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.end(inPanel('t1', 'p1'), inPanel('t3', 'p1'));

    expect(h.onTabReorder).toHaveBeenCalledWith('p1', ['t2', 't3', 't1']);
    expect(h.onTabMove).not.toHaveBeenCalled();
  });

  it('reorders backwards as well as forwards', () => {
    const h = setup();
    h.start(inPanel('t3', 'p1'));
    h.end(inPanel('t3', 'p1'), inPanel('t1', 'p1'));
    expect(h.onTabReorder).toHaveBeenCalledWith('p1', ['t3', 't1', 't2']);
  });

  it('does nothing when the tab is dropped back where it started', () => {
    const h = setup();
    h.start(inPanel('t2', 'p1'));
    h.end(inPanel('t2', 'p1'), inPanel('t2', 'p1'));
    expect(h.onTabReorder).not.toHaveBeenCalled();
  });

  it('does nothing when dropped on its own panel’s empty area', () => {
    // The zone names the source panel and there is no target position, so there is nothing to
    // reorder — writing a "new" order identical to the old one would be a pointless round trip.
    const h = setup();
    h.start(inPanel('t2', 'p1'));
    h.end(inPanel('t2', 'p1'), panelZone('p1'));
    expect(h.onTabReorder).not.toHaveBeenCalled();
    expect(h.onTabMove).not.toHaveBeenCalled();
  });
});

describe('drop — moving to another panel', () => {
  it('moves the tab when dropped on another panel’s area', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.end(inPanel('t1', 'p1'), panelZone('p2'));

    // No index: a drop on the panel BODY appends, and `undefined` is how that is said all the way
    // down to `applyTabMove`.
    expect(h.onTabMove).toHaveBeenCalledWith('t1', 'p1', 'p2', undefined);
    expect(h.onTabReorder).not.toHaveBeenCalled();
  });

  it('moves the tab when dropped on a tab belonging to another panel', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.end(inPanel('t1', 'p1'), inPanel('u1', 'p2'));
    // The index reaches `onTabMove`. Dropping it would make every cross-panel drop land at the end
    // of the target strip no matter where it was aimed.
    expect(h.onTabMove).toHaveBeenCalledWith('t1', 'p1', 'p2', 0);
  });

  it('drops AFTER the hovered tab when the pointer is past its midpoint', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    // `u1` spans x=100..200, so 160 is on its right half → insert after it, at index 1.
    h.end(inPanel('t1', 'p1'), withRect(inPanel('u1', 'p2'), 100, 100), {
      rect: { left: 100, width: 100 },
      pointerX: 160
    });
    expect(h.onTabMove).toHaveBeenCalledWith('t1', 'p1', 'p2', 1);
  });

  it('drops BEFORE the hovered tab when the pointer is on its left half', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.end(inPanel('t1', 'p1'), withRect(inPanel('u1', 'p2'), 100, 100), {
      rect: { left: 100, width: 100 },
      pointerX: 120
    });
    expect(h.onTabMove).toHaveBeenCalledWith('t1', 'p1', 'p2', 0);
  });

  it('keeps a same-panel reorder on the hovered tab’s own index', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    // Right half of `t3`, but within p1 — the midpoint rule is for the cross-panel caret, and
    // `arrayMove` semantics already place a same-strip reorder correctly from the raw index.
    h.end(inPanel('t1', 'p1'), withRect(inPanel('t3', 'p1'), 100, 100), {
      rect: { left: 100, width: 100 },
      pointerX: 190
    });
    expect(h.onTabReorder).toHaveBeenCalledWith('p1', ['t2', 't3', 't1']);
    expect(h.onTabMove).not.toHaveBeenCalled();
  });

  it('does nothing when the target names no panel at all', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.end(inPanel('t1', 'p1'), bare('nowhere'));
    expect(h.onTabMove).not.toHaveBeenCalled();
    expect(h.onTabReorder).not.toHaveBeenCalled();
  });

  it('clears the drag state after a drop, whichever branch ran', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(panelZone('p2'));
    h.end(inPanel('t1', 'p1'), panelZone('p2'));
    expect(h.dragged()).toBe('—');
    expect(h.overPanel()).toBe('—');
  });
});

describe('drop — nothing to act on', () => {
  it('clears state, and writes nothing, when the drop lands outside every target', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.end(inPanel('t1', 'p1'), null);

    expect(h.dragged()).toBe('—');
    expect(h.onTabReorder).not.toHaveBeenCalled();
    expect(h.onTabMove).not.toHaveBeenCalled();
  });

  it('writes nothing for a drop with no drag ever started', () => {
    // dnd-kit can emit an end for a drag this provider declined at start (no container id).
    const h = setup();
    h.end(inPanel('t1', 'p1'), inPanel('t3', 'p1'));
    expect(h.onTabReorder).not.toHaveBeenCalled();
    expect(h.onTabMove).not.toHaveBeenCalled();
  });
});

describe('useTabDrag outside a provider', () => {
  it('answers an idle state rather than throwing', () => {
    // The tab strip reads this hook whether or not a drag provider is above it.
    render(<Probe />);
    expect(screen.getByTestId('dragged').textContent).toBe('—');
    expect(screen.getByTestId('over').textContent).toBe('—');
  });
});

/**
 * The caret, which has to appear for BOTH kinds of drag. In the app the two gestures must look
 * alike: a same-strip reorder shows the caret too, and the sliding of neighbours is suppressed
 * while it is on screen.
 */
describe('the drop caret', () => {
  it('marks the landing slot for a tab arriving from another panel', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(inPanel('u1', 'p2'));
    // p2 is ['u1']; no rect in the mock, so the midpoint rule falls through to "before".
    expect(h.insertion()).toBe('p2:0');
  });

  it('marks the landing slot for a reorder inside one strip', () => {
    const h = setup();
    // p1 is ['t1','t2','t3']; dragging t1 onto t3 ends with t1 last, so the caret sits after t3.
    h.start(inPanel('t1', 'p1'));
    h.over(inPanel('t3', 'p1'));
    expect(h.insertion()).toBe('p1:3');
  });

  it('converts a leftward reorder to the boundary before the target', () => {
    const h = setup();
    h.start(inPanel('t3', 'p1'));
    h.over(inPanel('t1', 'p1'));
    expect(h.insertion()).toBe('p1:0');
  });

  it('shows nothing while the drop would change nothing', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(inPanel('t1', 'p1'));
    expect(h.insertion()).toBe('—');
  });

  it('shows nothing over a panel body, where the drop appends', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(panelZone('p2'));
    expect(h.insertion()).toBe('—');
  });

  it('clears when the drag ends', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(inPanel('u1', 'p2'));
    h.end(inPanel('t1', 'p1'), inPanel('u1', 'p2'));
    expect(h.insertion()).toBe('—');
  });

  it('clears when the drag is cancelled', () => {
    const h = setup();
    h.start(inPanel('t1', 'p1'));
    h.over(inPanel('u1', 'p2'));
    h.cancel();
    expect(h.insertion()).toBe('—');
  });
});

/**
 * Drop-to-split: the edge bands, the dwell that arms them, and the three ways a band is refused.
 *
 * Every assertion here is about restraint. A split cannot be undone — the layout has no undo — so
 * the feature is defined by what it declines to do: it does not arm while the pointer is passing
 * through, it does not arm on a strip where the caret is already answering, it does not offer a
 * split that would leave two panels too small to use, and it does not offer the one gesture that
 * ends exactly where it started.
 */
describe('drop-to-split — the edge bands', () => {
  /** A roomy content area at the origin: 1000 x 600, well clear of both minimum sizes. */
  const body = (panelId: string) => withBox(panelZone(panelId), 0, 0, 1000, 600);
  /** Aim at a point inside that box. */
  const at = (x: number, y: number) => ({ pointerX: x, pointerY: y });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('arms nothing until the dwell has elapsed', () => {
    // Crossing a panel on the way to another one must not leave a split behind.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p2'), at(10, 300));
    expect(t.split()).toBe('—');

    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS - 1));
    expect(t.split()).toBe('—');

    act(() => vi.advanceTimersByTime(1));
    expect(t.split()).toBe('p2:left');
  });

  it('names the band the pointer is in', () => {
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p2'), at(990, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    expect(t.split()).toBe('p2:right');
  });

  it('restarts the dwell when the pointer moves to a different band', () => {
    // Moving between bands is a new aim, not a continuation of the old one.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS - 20));
    t.over(body('p2'), at(500, 10));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS - 20));
    expect(t.split()).toBe('—');

    act(() => vi.advanceTimersByTime(20));
    expect(t.split()).toBe('p2:top');
  });

  it('does not restart the dwell while the pointer stays in one band', () => {
    // `dragover` fires on every frame. If each one reset the timer, a hand that is not perfectly
    // still would never arm anything.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS - 20));
    t.over(body('p2'), at(12, 305));
    act(() => vi.advanceTimersByTime(20));

    expect(t.split()).toBe('p2:left');
  });

  it('disarms when the pointer leaves for the middle of the panel', () => {
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));
    expect(t.split()).toBe('p2:left');

    t.over(body('p2'), at(500, 300));

    expect(t.split()).toBe('—');
  });

  it('disarms when the pointer moves onto a tab strip', () => {
    // The caret is already answering "where will this land" there, and two answers to one
    // question is the collision this whole strip's design exists to avoid.
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    t.over(inPanel('u1', 'p2'));

    expect(t.split()).toBe('—');
  });

  it('refuses a band whose halves would be too small to use', () => {
    // 400px wide halves to 200, under the width a tab bar needs before it is only furniture. The
    // other axis of the same panel is still offered.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(withBox(panelZone('p2'), 0, 0, 400, 600), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));
    expect(t.split()).toBe('—');

    t.over(withBox(panelZone('p2'), 0, 0, 400, 600), at(200, 10));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));
    expect(t.split()).toBe('p2:top');
  });

  it('refuses to split a panel out from under its own last tab', () => {
    // `p2` holds one tab. Dragging it to `p2`'s own edge would split the panel, move the tab into
    // the new half, and leave the server cleaning up the source it just emptied — a gesture that
    // ends where it started, having looked like it did something.
    const t = setup();
    t.start(inPanel('u1', 'p2'));

    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    expect(t.split()).toBe('—');
  });

  it('follows the pointer ACROSS a panel, not just into it', () => {
    // `onDragOver` fires when the droppable under the pointer changes, so a drag that entered this
    // panel through its top edge and then travelled to the left one must not keep saying "Split
    // Up". Nothing here changes `over`.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p2'), at(500, 10));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));
    expect(t.split()).toBe('p2:top');

    t.move(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    expect(t.split()).toBe('p2:left');
  });

  it('holds a fired dwell steady while the pointer rests in the band', () => {
    // Every frame of a rest arrives as a move. If the fired dwell dropped its entry, each one
    // would read as a new band: clear the preview, arm again, 250ms later show it again.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));
    t.move(body('p2'), at(11, 301));
    t.move(body('p2'), at(12, 302));

    expect(t.split()).toBe('p2:left');
  });

  it('still offers a split of a panel that has tabs to spare', () => {
    // The same gesture on `p1`, which holds three. This is the single-panel workspace's whole
    // route to a second panel.
    const t = setup();
    t.start(inPanel('t1', 'p1'));

    t.over(body('p1'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    expect(t.split()).toBe('p1:left');
  });
});

describe('drop-to-split — the drop', () => {
  const body = (panelId: string) => withBox(panelZone(panelId), 0, 0, 1000, 600);
  const at = (x: number, y: number) => ({ pointerX: x, pointerY: y });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('splits the target panel and lands the tab in the half it was dropped on', () => {
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    t.end(inPanel('t1', 'p1'), body('p2'), at(10, 300));

    expect(t.onTabSplit).toHaveBeenCalledWith('t1', 'p2', 'horizontal', 'before');
    // A split is not also a move: doing both would append the tab and then split around it.
    expect(t.onTabMove).not.toHaveBeenCalled();
    expect(t.onTabReorder).not.toHaveBeenCalled();
  });

  it('places the new panel after the source for a bottom edge', () => {
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(500, 590));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    t.end(inPanel('t1', 'p1'), body('p2'), at(500, 590));

    expect(t.onTabSplit).toHaveBeenCalledWith('t1', 'p2', 'vertical', 'after');
  });

  it('moves rather than splits when the dwell never elapsed', () => {
    // Released while passing through: the drop has to fall back to the ordinary move rather than to
    // nothing.
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS - 50));

    t.end(inPanel('t1', 'p1'), body('p2'), at(10, 300));

    expect(t.onTabSplit).not.toHaveBeenCalled();
    expect(t.onTabMove).toHaveBeenCalledWith('t1', 'p1', 'p2', undefined);
  });

  it('does not split a panel the drop is no longer over', () => {
    // Armed on `p2`, released on `p1`. Checking the committed panel against the drop is what stops
    // a split being applied to whatever happened to be underneath at release.
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    t.end(inPanel('t1', 'p1'), body('p1'), at(500, 300));

    expect(t.onTabSplit).not.toHaveBeenCalled();
  });

  it('clears the intent after the drop', () => {
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    t.end(inPanel('t1', 'p1'), body('p2'), at(10, 300));

    expect(t.split()).toBe('—');
  });

  it('clears the intent when the drag is cancelled', () => {
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));
    act(() => vi.advanceTimersByTime(SPLIT_DWELL_MS));

    t.cancel();

    expect(t.split()).toBe('—');
    expect(t.onTabSplit).not.toHaveBeenCalled();
  });

  it('does not leave a timer running past a cancelled drag', () => {
    // An armed dwell that fires after the drag is over would set state for a gesture that no
    // longer exists, and the next drag would open with a preview it never asked for.
    const t = setup();
    t.start(inPanel('t1', 'p1'));
    t.over(body('p2'), at(10, 300));

    t.cancel();
    act(() => vi.advanceTimersByTime(500));

    expect(t.split()).toBe('—');
  });
});
