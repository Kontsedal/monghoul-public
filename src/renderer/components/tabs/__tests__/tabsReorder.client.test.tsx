/**
 * `Tabs`' drag-to-reorder. dnd-kit is mocked at the module boundary, as in
 * `tabDragContext.client.test.tsx` and `treeDragAndDrop.client.test.tsx`: happy-dom has
 * no layout for a sensor to measure, and `handleDragEnd` is the part this repo owns.
 *
 * Two orderings exist and the component chooses between them. With internal dnd
 * (`useExternalDnd` false) the drop writes `localTabs` immediately and then reports up, so the
 * strip settles under the pointer in the same React batch as dnd-kit's cleanup. With external dnd
 * the props are the only source of truth and this component must not reorder anything itself: the
 * cross-panel drag context owns the move, and a local reorder on top would double-apply.
 */
import { render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

/** The handlers the mocked `DndContext` hands back, so a drop can be driven directly. */
const captured: {
  onDragStart?: (e: unknown) => void;
  onDragEnd?: (e: unknown) => void;
  onDragCancel?: () => void;
} = {};

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart, onDragEnd, onDragCancel }: Record<string, never>) => {
    Object.assign(captured, { onDragStart, onDragEnd, onDragCancel });
    return children;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => children,
  useSensor: () => ({}),
  useSensors: (...sensors: unknown[]) => sensors,
  // `SortableTab` reads the activator to tell a pointer drag from a keyboard lift. Nothing here
  // drags with the keyboard, so a null activator is the pointer answer for every case below.
  useDndContext: () => ({ activatorEvent: null }),
  PointerSensor: 'PointerSensor',
  KeyboardSensor: 'KeyboardSensor',
  closestCenter: () => []
}));

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => children,
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false
  }),
  horizontalListSortingStrategy: 'horizontal',
  arrayMove: <T,>(items: T[], from: number, to: number) => {
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved as T);
    return next;
  },
  sortableKeyboardCoordinates: () => ({})
}));

vi.mock('@dnd-kit/utilities', () => ({ CSS: { Transform: { toString: () => undefined } } }));

import { type TabItem, Tabs } from '@renderer/components/tabs/index';

// `captured` is module-level, so a handler registered by an earlier case would still be there
// for the external-dnd case below — whose whole assertion is that NOTHING registered one.
beforeEach(() => {
  captured.onDragStart = undefined;
  captured.onDragEnd = undefined;
  captured.onDragCancel = undefined;
});

const TABS: TabItem[] = [
  { id: 'a', label: 'Tab A' },
  { id: 'b', label: 'Tab B' },
  { id: 'c', label: 'Tab C' }
];

/** The tab strip's rendered order, read off the DOM rather than off state. */
const order = (container: HTMLElement) =>
  within(container)
    .getAllByRole('tab')
    .map((el) => el.textContent);

function setup(props: Partial<React.ComponentProps<typeof Tabs>> = {}) {
  const onReorder = vi.fn();
  const onChange = vi.fn();
  const { container } = render(
    <Tabs value="a" tabs={TABS} onChange={onChange} onReorder={onReorder} {...props} />
  );
  const drop = (activeId: string, overId: string | null) => {
    act(() => {
      captured.onDragEnd?.({
        active: { id: activeId },
        over: overId === null ? null : { id: overId }
      });
    });
  };
  return { container, onReorder, onChange, drop };
}

describe('Tabs — dropping a dragged tab', () => {
  it('moves a tab forward and reports the new order', () => {
    const { container, onReorder, drop } = setup();

    drop('a', 'c');

    expect(onReorder).toHaveBeenCalledWith(['b', 'c', 'a']);
    expect(order(container)).toEqual(['Tab B', 'Tab C', 'Tab A']);
  });

  it('moves a tab backward', () => {
    const { container, onReorder, drop } = setup();

    drop('c', 'a');

    expect(onReorder).toHaveBeenCalledWith(['c', 'a', 'b']);
    expect(order(container)).toEqual(['Tab C', 'Tab A', 'Tab B']);
  });

  it('repaints the strip itself rather than waiting to be told', () => {
    // The point of the local copy: the reorder is visible even if the consumer never comes
    // back. With `onReorder` absent the strip still settles where the user dropped the tab.
    const { container, drop } = setup({ onReorder: undefined });

    drop('a', 'b');

    expect(order(container)).toEqual(['Tab B', 'Tab A', 'Tab C']);
  });

  it('does nothing when the tab is dropped on itself', () => {
    const { container, onReorder, drop } = setup();

    drop('b', 'b');

    expect(onReorder).not.toHaveBeenCalled();
    expect(order(container)).toEqual(['Tab A', 'Tab B', 'Tab C']);
  });

  it('does nothing when the tab is dropped outside every target', () => {
    // Dragging a tab off the strip and releasing must abandon, not reorder against whatever was
    // last hovered.
    const { container, onReorder, drop } = setup();

    drop('a', null);

    expect(onReorder).not.toHaveBeenCalled();
    expect(order(container)).toEqual(['Tab A', 'Tab B', 'Tab C']);
  });

  it('does nothing when either id is not in the strip', () => {
    // Without the index guard `arrayMove(-1, …)` would splice from the END of the list, silently
    // moving a tab nobody dragged. This is the cross-panel case, where the dragged id belongs to
    // another panel entirely.
    const { container, onReorder, drop } = setup();

    drop('from-another-panel', 'b');
    drop('a', 'in-another-panel');

    expect(onReorder).not.toHaveBeenCalled();
    expect(order(container)).toEqual(['Tab A', 'Tab B', 'Tab C']);
  });
});

describe('Tabs — external dnd leaves the ordering alone', () => {
  it('reorders nothing locally, because the drag context owns the move', () => {
    // `useExternalDnd` swaps the rendered source from `localTabs` to the props, so a drop that
    // the cross-panel context is already handling must not ALSO be applied here — that is how a
    // tab ends up moved twice.
    const { container, onReorder } = setup({ useExternalDnd: true, panelId: 'p1' });

    // No internal DndContext is rendered in this mode, so there is no handler to call: the
    // absence IS the behaviour.
    expect(captured.onDragEnd).toBeUndefined();
    expect(onReorder).not.toHaveBeenCalled();
    expect(order(container)).toEqual(['Tab A', 'Tab B', 'Tab C']);
  });
});

describe('Tabs — the drag overlay', () => {
  it('shows the dragged tab’s text while it is in flight', () => {
    // The overlay is what the user sees under the cursor; it is portalled and rendered from
    // `activeId`, so a missed `handleDragStart` leaves the drag invisible.
    setup();

    act(() => {
      captured.onDragStart?.({ active: { id: 'b' } });
    });

    // Two now: the tab in the strip and its copy under the cursor.
    expect(screen.getAllByText('Tab B')).toHaveLength(2);
  });

  it('shows nothing before a drag begins', () => {
    setup();

    expect(screen.getAllByText('Tab B')).toHaveLength(1);
  });

  it('removes the overlay once the drop lands', () => {
    const { drop } = setup();
    act(() => {
      captured.onDragStart?.({ active: { id: 'b' } });
    });

    drop('b', 'c');

    expect(screen.getAllByText('Tab B')).toHaveLength(1);
  });

  it('removes the overlay when the drag is cancelled', () => {
    // Escape mid-drag. `handleDragCancel` clears `activeId` and nothing else — the order is
    // untouched, which is the difference between cancelling and dropping.
    const { container, onReorder } = setup();
    act(() => {
      captured.onDragStart?.({ active: { id: 'b' } });
    });

    act(() => {
      captured.onDragCancel?.();
    });

    expect(screen.getAllByText('Tab B')).toHaveLength(1);
    expect(onReorder).not.toHaveBeenCalled();
    expect(order(container)).toEqual(['Tab A', 'Tab B', 'Tab C']);
  });

  it('drops the overlay for a dragged id that is not in the strip', () => {
    // `tabs.find(...)` returns undefined for a tab from another panel, and the overlay falls
    // back to the theme colour rather than reading `.color` off nothing.
    setup();

    expect(() =>
      act(() => {
        captured.onDragStart?.({ active: { id: 'not-here' } });
      })
    ).not.toThrow();
  });
});
