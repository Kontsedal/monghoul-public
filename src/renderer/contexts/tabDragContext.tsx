import {
  type CollisionDetection,
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { caretBoundary } from '@renderer/components/tabs/caretBoundary';
import {
  isPanelDropId,
  panelDropId,
  panelIdFromDropId,
  TAB_DRAG_KEYBOARD_CODES,
  tabDragAnnouncements
} from '@renderer/components/tabs/dragContract';
import {
  edgeZoneFor,
  SPLIT_DWELL_MS,
  type SplitEdge,
  splitDirectionFor,
  splitFits,
  splitPlacementFor
} from '@renderer/components/tabs/splitZones';
import { TabDragPreview } from '@renderer/components/tabs/tabDragPreview';
import type { SplitPlacement, TabType } from '@shared/types';
import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';

interface DraggedTab {
  id: string;
  sourcePanelId: string;
  text?: string;
  color?: string;
  tabType?: TabType;
}

/** Where the caret says the tab lands; null off a strip, where a drop appends. */
interface DropInsertion {
  panelId: string;
  index: number;
}

/** The edge band committed after its dwell, so a pointer passing through never splits. */
interface SplitIntent {
  panelId: string;
  edge: SplitEdge;
}

interface TabDragContextType {
  draggedTab: DraggedTab | null;
  overPanelId: string | null;
  insertion: DropInsertion | null;
  splitIntent: SplitIntent | null;
}

const TabDragContext = createContext<TabDragContextType>({
  draggedTab: null,
  overPanelId: null,
  insertion: null,
  splitIntent: null
});

export const useTabDrag = () => useContext(TabDragContext);

interface TabDragProviderProps {
  children: ReactNode;
  onTabReorder: (panelId: string, tabIds: string[]) => void;
  onTabMove: (
    tabId: string,
    sourcePanelId: string,
    targetPanelId: string,
    insertIndex?: number
  ) => void;
  /** A drop on a panel's edge band: split that panel and land the tab in the new half. */
  onTabSplit: (
    tabId: string,
    targetPanelId: string,
    direction: 'horizontal' | 'vertical',
    placement: SplitPlacement
  ) => void;
  getTabsForPanel: (
    panelId: string
  ) => Array<{ id: string; text?: string; color?: string; tabType?: TabType }>;
}

/** Before or after the hovered tab, by its midpoint; dnd-kit only says which tab. */
function insertionIndexFor(event: DragOverEvent | DragEndEvent, overIndex: number): number {
  const rect = event.over?.rect;
  if (!rect) return overIndex;
  const activator = event.activatorEvent as PointerEvent | undefined;
  if (typeof activator?.clientX !== 'number') return overIndex;
  const pointerX = activator.clientX + event.delta.x;
  return pointerX > rect.left + rect.width / 2 ? overIndex + 1 : overIndex;
}

/**
 * Which droppable a drag is over: a panel's body, or one tab inside it.
 */
const customCollisionDetection: CollisionDetection = (args) => {
  // First check for panel drop zones using rectIntersection (more forgiving for areas)
  const rectCollisions = rectIntersection(args);
  const panelCollision = rectCollisions.find((c) => isPanelDropId(c.id));

  if (panelCollision) {
    /** A keyboard drag has no pointer, so it uses `closestCenter`, ignoring panel bands. */
    const itemCollisions = args.pointerCoordinates
      ? pointerWithin(args)
      : closestCenter({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            (container) => !isPanelDropId(container.id)
          )
        });
    const sortableCollision = itemCollisions.find((c) => !isPanelDropId(c.id));

    // Prefer sortable item if pointer is directly over it
    if (sortableCollision) {
      return [sortableCollision, panelCollision];
    }

    return [panelCollision];
  }

  // Fall back to closest center for sortable items
  return closestCenter(args);
};

export const TabDragProvider: React.FC<TabDragProviderProps> = ({
  children,
  onTabReorder,
  onTabMove,
  onTabSplit,
  getTabsForPanel
}) => {
  const [draggedTab, setDraggedTab] = useState<DraggedTab | null>(null);
  const [overPanelId, setOverPanelId] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<DropInsertion | null>(null);
  const [splitIntent, setSplitIntent] = useState<SplitIntent | null>(null);
  /** The dwell's band and timer, in a ref: written every frame, drawn never. */
  const dwellRef = useRef<{
    key: string;
    /** Null once it has fired: the band is still the one we are in, there is just nothing pending. */
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);

  const clearDwell = useCallback(() => {
    if (dwellRef.current?.timer) clearTimeout(dwellRef.current.timer);
    dwellRef.current = null;
  }, []);

  // A drag that ends with the window (or the component) going away leaves a live timer that would
  // set state on nothing.
  useEffect(() => clearDwell, [clearDwell]);

  /** Arm, hold or cancel the dwell; re-entering the same band keeps the timer. */
  const updateDwell = useCallback(
    (panelId: string, edge: SplitEdge | null) => {
      const key = edge ? `${panelId}:${edge}` : null;
      // A fired dwell keeps its entry, or the preview would blink on every move.
      if ((dwellRef.current?.key ?? null) === key) return;
      clearDwell();
      setSplitIntent(null);
      if (!key || !edge) return;
      const timer = setTimeout(() => {
        dwellRef.current = { key, timer: null };
        setSplitIntent({ panelId, edge });
      }, SPLIT_DWELL_MS);
      dwellRef.current = { key, timer };
    },
    [clearDwell]
  );

  /** The band, or null when the drop stays a move, as for a panel's only tab on its own edge. */
  const splitEdgeFor = useCallback(
    (event: DragOverEvent, panelId: string): SplitEdge | null => {
      const rect = event.over?.rect;
      if (!rect) return null;
      const activator = event.activatorEvent as PointerEvent | undefined;
      if (typeof activator?.clientX !== 'number' || typeof activator?.clientY !== 'number') {
        return null;
      }
      const edge = edgeZoneFor(rect, {
        x: activator.clientX + event.delta.x,
        y: activator.clientY + event.delta.y
      });
      if (!edge || !splitFits(rect, edge)) return null;

      const dragged = draggedTabRef.current;
      if (dragged?.sourcePanelId === panelId && getTabsForPanel(panelId).length <= 1) return null;

      return edge;
    },
    [getTabsForPanel]
  );
  /** Read from a ref, since a new handler identity mid-drag is a new handler to dnd-kit. */
  const draggedTabRef = useRef<DraggedTab | null>(null);

  // Must match the internal path's constraint in `components/tabs/index.tsx`; see the note there.
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5
      }
    }),
    useSensor(KeyboardSensor, {
      // Must match the internal path's codes for the reason the distance above must match: the
      // gesture cannot change between the two paths.
      keyboardCodes: TAB_DRAG_KEYBOARD_CODES,
      coordinateGetter: sortableKeyboardCoordinates
    })
  );

  /** A tab's title for screen-reader announcements; a panel band is "the panel". */
  const nameOf = useCallback(
    (id: string, containerId: string | undefined): string => {
      if (isPanelDropId(id)) return 'the panel';
      if (!containerId) return '';
      return getTabsForPanel(containerId).find((tab) => tab.id === id)?.text ?? '';
    },
    [getTabsForPanel]
  );

  const announcements = useMemo(() => tabDragAnnouncements(nameOf), [nameOf]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const { active } = event;
      const activeId = active.id.toString();

      // Extract panel ID from the sortable context data
      const panelId = (active.data.current?.['sortable']?.containerId as string) || '';

      if (panelId) {
        const tabs = getTabsForPanel(panelId);
        const tab = tabs.find((t) => t.id === activeId);
        const next = {
          id: activeId,
          sourcePanelId: panelId,
          text: tab?.text,
          color: tab?.color,
          tabType: tab?.tabType
        };
        draggedTabRef.current = next;
        setDraggedTab(next);
      }
    },
    [getTabsForPanel]
  );

  /** Bound to `onDragMove` too: `onDragOver` fires only on crossing a droppable. */
  const handleDragUpdate = useCallback(
    (event: DragOverEvent) => {
      const { over } = event;

      if (!over) {
        setOverPanelId(null);
        setInsertion(null);
        updateDwell('', null);
        return;
      }

      const overId = over.id.toString();

      // Check if over a panel drop zone
      if (isPanelDropId(overId)) {
        const panelId = panelIdFromDropId(overId);
        setOverPanelId(panelId);
        // A drop on the panel BODY appends, so there is no slot to point at.
        setInsertion(null);
        updateDwell(panelId, splitEdgeFor(event, panelId));
        return;
      }

      // Over a sortable item - get its panel from the data
      const panelId = (over.data.current?.['sortable']?.containerId as string) || null;
      setOverPanelId(panelId);
      // Aimed at a strip: the caret owns this drop, and a split has no business competing with it.
      updateDwell(panelId ?? '', null);

      if (!panelId) {
        setInsertion(null);
        return;
      }

      // The dragged tab's own id comes off the ref rather than `event.active`, which keeps this
      // reading one source for "what is being dragged" instead of two that can disagree.
      const dragged = draggedTabRef.current;
      const tabs = getTabsForPanel(panelId);
      const overIndex = tabs.findIndex((t) => t.id === overId);
      if (overIndex === -1 || dragged?.id === overId) {
        setInsertion(null);
        return;
      }

      // A same-strip caret uses the index `handleDragEnd` will reorder with.
      if (panelId === dragged?.sourcePanelId) {
        const boundary = caretBoundary(
          tabs.findIndex((t) => t.id === dragged.id),
          overIndex
        );
        setInsertion(boundary === null ? null : { panelId, index: boundary });
        return;
      }

      setInsertion({ panelId, index: insertionIndexFor(event, overIndex) });
    },
    [getTabsForPanel, updateDwell, splitEdgeFor]
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      // Whatever this drop turns out to be, the dwell is over. Read the intent first: clearing it
      // is state, and this handler has to decide against the value that was on screen.
      const committedSplit = splitIntent;
      clearDwell();
      setSplitIntent(null);

      if (!draggedTab || !over) {
        draggedTabRef.current = null;
        setDraggedTab(null);
        setOverPanelId(null);
        setInsertion(null);
        return;
      }

      const activeId = active.id.toString();
      const overId = over.id.toString();

      /** A committed edge band wins, checked against its own panel. */
      if (committedSplit && overId === panelDropId(committedSplit.panelId)) {
        onTabSplit(
          activeId,
          committedSplit.panelId,
          splitDirectionFor(committedSplit.edge),
          splitPlacementFor(committedSplit.edge)
        );
        draggedTabRef.current = null;
        setDraggedTab(null);
        setOverPanelId(null);
        setInsertion(null);
        return;
      }

      // Determine target panel
      let targetPanelId: string;
      let insertIndex: number | undefined;

      if (isPanelDropId(overId)) {
        // Dropped on panel area (not on a specific tab)
        targetPanelId = panelIdFromDropId(overId);
      } else {
        // Dropped on a sortable item - get panel from data
        targetPanelId = (over.data.current?.['sortable']?.containerId as string) || '';

        // Which slot the pointer is pointing at: before or after the tab it is over, decided
        // against that tab's midpoint.
        const targetTabs = getTabsForPanel(targetPanelId);
        const overIndex = targetTabs.findIndex((t) => t.id === overId);
        if (overIndex !== -1) {
          insertIndex =
            targetPanelId === draggedTab.sourcePanelId
              ? overIndex
              : insertionIndexFor(event, overIndex);
        }
      }

      if (targetPanelId === draggedTab.sourcePanelId) {
        // Reordering within same panel
        const tabs = getTabsForPanel(targetPanelId);
        const oldIndex = tabs.findIndex((t) => t.id === activeId);
        const newIndex = insertIndex ?? tabs.findIndex((t) => t.id === overId);

        if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
          const newTabIds = [...tabs.map((t) => t.id)];
          const [removed] = newTabIds.splice(oldIndex, 1);
          newTabIds.splice(newIndex, 0, removed!);
          onTabReorder(targetPanelId, newTabIds);
        }
      } else if (targetPanelId) {
        // Moving to a different panel, AT the index the caret was showing: the index goes all
        // the way to the `order` column, or every cross-panel drop would land at the end of the
        // strip.
        onTabMove(activeId, draggedTab.sourcePanelId, targetPanelId, insertIndex);
      }

      draggedTabRef.current = null;
      setDraggedTab(null);
      setOverPanelId(null);
      setInsertion(null);
    },
    [draggedTab, splitIntent, clearDwell, onTabReorder, onTabMove, onTabSplit, getTabsForPanel]
  );

  const handleDragCancel = useCallback(() => {
    draggedTabRef.current = null;
    setDraggedTab(null);
    setOverPanelId(null);
    setInsertion(null);
    clearDwell();
    setSplitIntent(null);
  }, [clearDwell]);

  return (
    <TabDragContext.Provider value={{ draggedTab, overPanelId, insertion, splitIntent }}>
      <DndContext
        sensors={sensors}
        collisionDetection={customCollisionDetection}
        onDragStart={handleDragStart}
        onDragOver={handleDragUpdate}
        onDragMove={handleDragUpdate}
        onDragEnd={handleDragEnd}
        accessibility={{ announcements }}
        onDragCancel={handleDragCancel}
      >
        {children}
        {createPortal(
          /* No drop animation: it would fly the preview back to the source panel first. */
          <DragOverlay dropAnimation={null}>
            {draggedTab ? (
              <TabDragPreview
                text={draggedTab.text}
                color={draggedTab.color}
                tabType={draggedTab.tabType}
              />
            ) : null}
          </DragOverlay>,
          document.body
        )}
      </DndContext>
    </TabDragContext.Provider>
  );
};
