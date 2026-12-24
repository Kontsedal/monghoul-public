/**
 * Picking a tab up with the keyboard: the two decisions a rendered test can see.
 *
 * The gesture itself is not tested here. dnd-kit resolves a drop from measured rects and
 * happy-dom computes no layout, so a test driving Space and the arrows would pass whether or not
 * the tab moved. That half is measured with a CDP probe in a real browser; the numbers are in
 * `.wiki/pitfalls/keyboard-drag-needs-its-own-geometry.md`.
 *
 * 1. **The announcements.** dnd-kit's defaults name the DOM id, so a screen reader would say
 *    "Draggable item tab-34 was moved over droppable area tab-35".
 * 2. **Which lift collapses the origin slot.** A pointer drag takes the tab out of the strip; a
 *    keyboard lift leaves it, because `DragOverlay` sizes its preview from the rect measured at
 *    drag start and dnd-kit resolves collisions from that preview. Collapsing the slot with no
 *    pointer to anchor against makes every step read one tab ahead.
 */

import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

/** What the mocked hooks report, so one render can be a pointer drag and the next a keyboard one. */
const drag = { isDragging: false, activatorEvent: null as Event | null };

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => children,
  DragOverlay: ({ children }: { children: React.ReactNode }) => children,
  useSensor: () => ({}),
  useSensors: (...sensors: unknown[]) => sensors,
  useDndContext: () => ({ activatorEvent: drag.activatorEvent }),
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
    isDragging: drag.isDragging
  }),
  horizontalListSortingStrategy: 'horizontal',
  arrayMove: <T,>(items: T[]) => items,
  sortableKeyboardCoordinates: () => ({})
}));

import { tabDragAnnouncements } from '@renderer/components/tabs/dragContract';
import { type TabItem, Tabs } from '@renderer/components/tabs/index';

const TABS: TabItem[] = [
  { id: 'a', label: 'Tab A', text: 'Tab A' },
  { id: 'b', label: 'Tab B', text: 'Tab B' }
];

beforeEach(() => {
  drag.isDragging = false;
  drag.activatorEvent = null;
});

/** The row `SortableTab` draws around the tab button, which is what carries the state classes. */
const row = (name: string) => screen.getByRole('tab', { name }).parentElement!;

describe('the origin slot', () => {
  it('collapses for a POINTER drag, so the strip closes up behind the tab', () => {
    drag.isDragging = true;
    // Not a `PointerEvent`: happy-dom does not implement one, and the code asks only whether the
    // activator is a KeyboardEvent. A MouseEvent answers that question the same way a pointer
    // event does.
    drag.activatorEvent = new MouseEvent('pointerdown');
    render(<Tabs value="a" tabs={TABS} onChange={vi.fn()} />);

    expect(row('Tab A').className).toContain('w-0');
  });

  it('stays its own width for a KEYBOARD lift, which is what keeps the drop where the caret is', () => {
    drag.isDragging = true;
    drag.activatorEvent = new KeyboardEvent('keydown', { code: 'Space' });
    render(<Tabs value="a" tabs={TABS} onChange={vi.fn()} />);

    expect(row('Tab A').className).not.toContain('w-0');
    // Dimmed rather than hidden: with no cursor carrying the tab, the row is the only anchor the
    // eye has for where it came from.
    expect(row('Tab A').className).toContain('opacity-40');
  });

  it('keeps the label readable through a keyboard lift', () => {
    // A pointer drag hides it, because the preview under the cursor is the copy you are reading.
    drag.isDragging = true;
    drag.activatorEvent = new KeyboardEvent('keydown', { code: 'Space' });
    render(<Tabs value="a" tabs={TABS} onChange={vi.fn()} />);

    expect(screen.getByText('Tab A').className).not.toContain('invisible');
  });
});

describe('tabDragAnnouncements', () => {
  const names: Record<string, string> = { a: 'Tab A', b: 'Tab B' };
  const announce = tabDragAnnouncements((id) => names[id] ?? '');
  const item = (id: string, containerId = 'p1') =>
    ({ id, data: { current: { sortable: { containerId } } } }) as never;

  it('names the tab it picked up, and says which keys move it', () => {
    expect(announce.onDragStart({ active: item('a') })).toBe(
      'Tab A picked up. Use the arrow keys to move it, then press space to drop it.'
    );
  });

  it('names both tabs on the way past', () => {
    expect(announce.onDragOver({ active: item('a'), over: item('b') })).toBe(
      'Tab A moved over Tab B.'
    );
  });

  it('says nothing while the tab is over itself', () => {
    // The state a lift starts in and passes back through. Announcing it would read out a move
    // that has not happened, twice per journey.
    expect(announce.onDragOver({ active: item('a'), over: item('a') })).toBeUndefined();
  });

  it('reports the drop, and reports a drop that changed nothing as such', () => {
    expect(announce.onDragEnd({ active: item('a'), over: item('b') })).toBe(
      'Tab A dropped on Tab B.'
    );
    expect(announce.onDragEnd({ active: item('a'), over: null })).toBe(
      'Tab A dropped where it was.'
    );
  });

  it('reports a cancel', () => {
    expect(announce.onDragCancel({ active: item('a'), over: item('b') })).toBe('Tab A put back.');
  });

  it('falls back to a word rather than reading out an id', () => {
    // An unresolvable id must not be announced verbatim.
    expect(announce.onDragOver({ active: item('a'), over: item('unknown') })).toBe(
      'Tab A moved over the tab.'
    );
  });
});
