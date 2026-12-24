/**
 * What the two tab-drag paths must agree on: a strip's own `DndContext`
 * (`components/tabs/index.tsx`, for stories and tests) and the workspace's
 * (`contexts/tabDragContext.tsx`). These three parts are what a keyboard drag needs; the pointer
 * activation distance still lives at each site. `components/tabs/domIds.ts` does the same for the
 * ARIA pair.
 */

import type { Announcements, KeyboardCodes, UniqueIdentifier } from '@dnd-kit/core';

/**
 * The droppable that covers a whole panel, so a tab can be dropped on the body of one rather than
 * on its strip.
 *
 * `tabPanel.view.tsx` registers it and `tabDragContext.tsx` reads it. A keyboard drag is the case
 * that makes one spelling matter: the band has to be hidden from the arrows, and a filter that
 * spells the prefix again can drift from the id it filters.
 */
const PANEL_DROP_PREFIX = 'panel-drop-';

export const panelDropId = (panelId: string): string => `${PANEL_DROP_PREFIX}${panelId}`;

export const isPanelDropId = (id: string | number): boolean =>
  id.toString().startsWith(PANEL_DROP_PREFIX);

/** The panel a drop id names. Returns the id unchanged when it is not a panel drop id. */
export const panelIdFromDropId = (id: string): string => id.replace(PANEL_DROP_PREFIX, '');

/**
 * The keys that pick a tab up, put it down and cancel. Space starts and Enter does not: dnd-kit's
 * default starts on both, and a `role="tab"` button needs them to activate. Space or Enter drops,
 * Escape cancels, and Tab drops (so focus cannot leave with a drag live). `KeyboardEvent.code`
 * values, so the physical key does not move with the layout.
 */
export const TAB_DRAG_KEYBOARD_CODES: KeyboardCodes = {
  start: ['Space'],
  cancel: ['Escape'],
  end: ['Space', 'Enter', 'Tab']
};

/**
 * Does this key hand the event to dnd-kit rather than to the strip?
 *
 * `SortableTab` owns one `onKeyDown` and two handlers want it: dnd-kit's activator, and the
 * strip's roving arrows plus Delete and F2. The activator calls `preventDefault` when it fires,
 * but a React synthetic event's `defaultPrevented` is read at construction, so it cannot be used
 * to find out afterwards. Asking about the key first is what keeps the two apart.
 */
export const isTabDragStartKey = (code: string): boolean =>
  TAB_DRAG_KEYBOARD_CODES.start.includes(code);

/**
 * What a screen reader hears during a keyboard drag.
 *
 * dnd-kit's defaults name the DOM id: "Draggable item tab-34 was moved over droppable area
 * tab-35.", for a gesture whose whole point is that the user cannot see the strip. An id is not a
 * name, so this
 * resolves each one to the tab's own title.
 *
 * `nameOf` takes the sortable's container id as well, because a tab id alone does not say which
 * panel holds it and the caller looks the title up per panel.
 */
export function tabDragAnnouncements(
  nameOf: (id: string, containerId: string | undefined) => string
): Announcements {
  const name = (
    item: {
      id: UniqueIdentifier;
      data?: { current?: { sortable?: { containerId?: unknown } } };
    } | null
  ): string => {
    if (!item) return 'the tab';
    const containerId = item.data?.current?.['sortable']?.containerId as string | undefined;
    return nameOf(item.id.toString(), containerId) || 'the tab';
  };

  return {
    onDragStart: ({ active }) =>
      `${name(active)} picked up. Use the arrow keys to move it, then press space to drop it.`,
    // Over ITSELF is the state a lift starts in and passes back through, and it is not news.
    onDragOver: ({ active, over }) =>
      over && over.id !== active.id ? `${name(active)} moved over ${name(over)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over && over.id !== active.id
        ? `${name(active)} dropped on ${name(over)}.`
        : `${name(active)} dropped where it was.`,
    onDragCancel: ({ active }) => `${name(active)} put back.`
  };
}
