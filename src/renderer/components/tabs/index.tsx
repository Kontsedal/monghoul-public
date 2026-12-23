import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  type SortingStrategy,
  sortableKeyboardCoordinates
} from '@dnd-kit/sortable';
import { useScrollEdges } from '@renderer/hooks/useScrollEdges';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdMoreHoriz as MoreHorizIcon } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import { caretBoundary } from './caretBoundary';
import { tabDomId } from './domIds';
import { TAB_DRAG_KEYBOARD_CODES, tabDragAnnouncements } from './dragContract';
import type { TabItem } from './sortableTab';
import { SortableTab } from './sortableTab';
import { TabDragPreview } from './tabDragPreview';
import { TabSwitcher } from './tabSwitcher';

export type { TabItem } from './sortableTab';

export interface TabsProps {
  value: string | false;
  tabs: TabItem[];
  onChange: (event: React.SyntheticEvent, value: string) => void;
  onReorder?: (tabIds: string[]) => void;
  className?: string;
  /** When true, the Tabs component expects an external DndContext and won't create its own */
  useExternalDnd?: boolean;
  /** Panel ID for external DndContext mode - used as sortable container ID */
  panelId?: string;
  /** The drop caret's index from the app's drag context; standalone, the strip computes it. */
  insertIndex?: number | null;
}

/**
 * The caret: a zero-width flex item, so nothing moves. Centred on a middle seam, leaning inward at
 * the ends to dodge the clip; always `--color-primary`.
 */
type CaretSeam = 'start' | 'middle' | 'end';

const CARET_OFFSET: Record<CaretSeam, string> = {
  start: 'left-0',
  middle: '-left-px',
  end: '-left-0.5'
};

const DropCaret = ({ seam }: { seam: CaretSeam }) => (
  <span className="relative z-10 w-0 shrink-0 self-stretch" aria-hidden="true">
    <span className={cn('absolute top-[3px] bottom-[3px] w-0.5 bg-primary', CARET_OFFSET[seam])} />
  </span>
);

/** Nothing slides: the caret is the preview, as in a cross-panel drag. */
const noSlide: SortingStrategy = () => null;

export const Tabs: React.FC<TabsProps> = ({
  value,
  tabs: tabsProp,
  onChange,
  onReorder,
  className = '',
  useExternalDnd = false,
  panelId,
  insertIndex = null
}) => {
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** The standalone caret; the app's comes through `insertIndex`. */
  const [internalCaret, setInternalCaret] = useState<number | null>(null);
  /**
   * The roving focus when it differs from the selected tab; cleared when focus leaves the strip.
   */
  const [focusedTabId, setFocusedTabId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  /* `tabsRef` is SimpleBar's scrollable node, so this measures the element that actually
     scrolls rather than the wrapper the cue is painted on. */
  const tabOverflow = useScrollEdges(tabsRef);

  // Local optimistic tab order for instant reorder feedback (internal DnD only)
  const [localTabs, setLocalTabs] = useState(tabsProp);

  // Sync from props when they change (tab added/removed/reordered from server)
  useEffect(() => {
    setLocalTabs(tabsProp);
  }, [tabsProp]);

  // Convert vertical mouse wheel to horizontal scroll on the tab bar
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Use local state for internal DnD (instant), props for external DnD (cache-driven)
  const tabs = useExternalDnd ? tabsProp : localTabs;
  // One caret, whichever `DndContext` is driving the drag.
  const caretIndex = useExternalDnd ? insertIndex : internalCaret;

  function handleDragStart(event: DragStartEvent) {
    setActiveId(event.active.id as string);
  }

  function handleDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) {
      setInternalCaret(null);
      return;
    }
    // The hovered tab's index is the reorder destination, so the caret matches the drop.
    setInternalCaret(
      caretBoundary(
        localTabs.findIndex((tab) => tab.id === active.id),
        localTabs.findIndex((tab) => tab.id === over.id)
      )
    );
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;

    setInternalCaret(null);

    if (!over || active.id === over.id) {
      setActiveId(null);
      return;
    }

    const oldIndex = localTabs.findIndex((tab) => tab.id === active.id);
    const newIndex = localTabs.findIndex((tab) => tab.id === over.id);

    if (oldIndex !== -1 && newIndex !== -1) {
      const reordered = arrayMove(localTabs, oldIndex, newIndex);
      setLocalTabs(reordered); // Instant visual update — same React batch as dnd-kit cleanup
      onReorder?.(reordered.map((tab) => tab.id));
    }

    setActiveId(null);
  }

  function handleDragCancel() {
    setActiveId(null);
    setInternalCaret(null);
  }
  // 5px: more dead travel makes a tab read as glued down until it is yanked, and five is still
  // well clear of the jitter in a click or a double-click-to-rename. Kept in step with the same
  // constraint in `contexts/tabDragContext.tsx`: the two drag paths must agree.
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5
      }
    }),
    useSensor(KeyboardSensor, {
      // Space picks a tab up, and Enter is left to activate it. See `TAB_DRAG_KEYBOARD_CODES`.
      keyboardCodes: TAB_DRAG_KEYBOARD_CODES,
      coordinateGetter: sortableKeyboardCoordinates
    })
  );

  // Sortable context ID - use panelId for external DndContext mode
  const sortableContainerId = panelId || 'tabs';

  /** Screen-reader names for the standalone `DndContext`. */
  const announcements = useMemo(
    () => tabDragAnnouncements((id) => localTabs.find((tab) => tab.id === id)?.text ?? ''),
    [localTabs]
  );

  const handleTabClick = (tabId: string, disabled?: boolean) => (e: React.MouseEvent) => {
    if (disabled) return;

    // Left click only - activate tab
    if (e.button === 0) {
      onChange(e, tabId);
    }
  };

  const handleTabAuxClick =
    (tabId: string, disabled?: boolean, onClose?: (id: string) => void) =>
    (e: React.MouseEvent) => {
      if (disabled) return;

      // `auxclick` fires for the right button too, where closing the tab would be a
      // destructive surprise on the way to a context menu.
      if (e.button === 1) {
        e.preventDefault();
        onClose?.(tabId);
      }
    };

  /** Disabled tabs are not focusable, so arrows skip them. */
  const focusableTabs = tabs.filter((tab) => !tab.disabled);

  /** The strip's one tab stop: the walk, else the selected tab, else the first focusable. */
  const tabStopId =
    (focusedTabId !== null && focusableTabs.some((tab) => tab.id === focusedTabId)
      ? focusedTabId
      : null) ??
    (value !== false && focusableTabs.some((tab) => tab.id === value) ? value : null) ??
    focusableTabs[0]?.id ??
    null;

  /** Wraps at both ends; `ownerDocument`, since a detached window is its own document. */
  const focusTabAt = (index: number) => {
    if (focusableTabs.length === 0) return;
    const wrapped = ((index % focusableTabs.length) + focusableTabs.length) % focusableTabs.length;
    const target = focusableTabs[wrapped];
    if (!target) return;
    setFocusedTabId(target.id);
    containerRef.current?.ownerDocument.getElementById(tabDomId(target.id))?.focus();
  };

  const handleTabKeyDown = (event: React.KeyboardEvent, tabId: string) => {
    const index = focusableTabs.findIndex((tab) => tab.id === tabId);
    const tab = tabs.find((item) => item.id === tabId);

    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        focusTabAt(index - 1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        focusTabAt(index + 1);
        break;
      case 'Home':
        event.preventDefault();
        focusTabAt(0);
        break;
      case 'End':
        event.preventDefault();
        focusTabAt(focusableTabs.length - 1);
        break;
      case 'Delete': {
        if (!tab?.onClose) return;
        event.preventDefault();
        // Focus the neighbour before closing, so focus stays in the strip.
        if (focusableTabs.length > 1) {
          focusTabAt(index + 1 >= focusableTabs.length ? index - 1 : index + 1);
        }
        tab.onClose(tab.id);
        break;
      }
      case 'F2': {
        if (!tab?.onRename) return;
        event.preventDefault();
        tab.onRename(tab.id);
        break;
      }
      default:
        break;
    }
  };

  /** Only when focus leaves the strip: the ✕ beside a tab is focusable too. */
  const handleTabBlur = (event: React.FocusEvent) => {
    const list = event.currentTarget.closest('[role="tablist"]');
    if (!list?.contains(event.relatedTarget)) setFocusedTabId(null);
  };

  const handleMenuClick = (event: React.MouseEvent<HTMLElement>) => {
    // Toggle menu - close if already open, open if closed
    if (anchorEl) {
      setAnchorEl(null);
    } else {
      setAnchorEl(event.currentTarget);
    }
  };

  const handleMenuClose = () => {
    setAnchorEl(null);
  };

  // Inner content that is shared between both modes
  const tabsContent = (
    <div
      ref={containerRef}
      className={cn('flex items-center flex-1 overflow-hidden app-no-drag', className)}
    >
      {/* The fade marks overflow, since `main.css` hides this scrollbar. */}
      <div
        className="scroll-fade flex-1 min-w-0 h-full"
        data-overflow={tabOverflow}
        data-testid="tabs-scroller"
      >
        <SimpleBar
          style={{ height: '100%' }}
          autoHide={true}
          className="tabs-scrollbar"
          /* A drag region: SimpleBar's focusable node would otherwise block window drags
             (`tabPanel.view.tsx`). */
          scrollableNodeProps={{ ref: tabsRef, 'data-tauri-drag-region': 'deep' }}
        >
          {/* The tablist owns only tabs, so it is this div, not the container with the menu. */}
          <div className="flex relative" role="tablist" aria-label="Open tabs">
            <SortableContext id={sortableContainerId} items={tabs} strategy={noSlide}>
              {tabs.map((tab, index) => {
                const isActive = value === tab.id;
                return (
                  <Fragment key={tab.id}>
                    {caretIndex === index && <DropCaret seam={index === 0 ? 'start' : 'middle'} />}
                    <SortableTab
                      tab={tab}
                      isActive={isActive}
                      isTabStop={tabStopId === tab.id}
                      onTabClick={handleTabClick(tab.id, tab.disabled)}
                      onTabAuxClick={handleTabAuxClick(tab.id, tab.disabled, tab.onClose)}
                      onTabKeyDown={(event) => handleTabKeyDown(event, tab.id)}
                      onTabFocus={() => setFocusedTabId(tab.id)}
                      onTabBlur={handleTabBlur}
                    />
                  </Fragment>
                );
              })}
              {caretIndex !== null && caretIndex >= tabs.length && <DropCaret seam="end" />}
            </SortableContext>
          </div>
        </SimpleBar>
      </div>
      <div className="flex-shrink-0 border-l border-border" data-tauri-drag-region="false">
        <button
          type="button"
          onClick={handleMenuClick}
          aria-label="All tabs"
          aria-haspopup="dialog"
          aria-expanded={Boolean(anchorEl)}
          title="All tabs"
          className="p-1.5 rounded transition-colors text-foreground hover:text-foreground hover:bg-hover"
        >
          <MoreHorizIcon size={18} />
        </button>
        <TabSwitcher
          tabs={tabs}
          value={value}
          anchorEl={anchorEl}
          open={Boolean(anchorEl)}
          onClose={handleMenuClose}
          onSelect={(event, tabId) => onChange(event as React.SyntheticEvent, tabId)}
        />
      </div>
    </div>
  );

  // When using external DndContext, just render the content with SortableContext
  if (useExternalDnd) {
    return tabsContent;
  }

  // When using internal DndContext, wrap with DndContext and DragOverlay
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={{ announcements }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      {tabsContent}
      {createPortal(
        /* No drop animation: it would shrink the tab into its origin slot. */
        <DragOverlay dropAnimation={null}>
          {activeId
            ? (() => {
                const draggedTab = tabs.find((tab) => tab.id === activeId);
                return (
                  <TabDragPreview
                    text={
                      draggedTab?.text ??
                      (typeof draggedTab?.label === 'string' ? draggedTab.label : undefined)
                    }
                    color={draggedTab?.color}
                    tabType={draggedTab?.tabType}
                  />
                );
              })()
            : null}
        </DragOverlay>,
        document.body
      )}
    </DndContext>
  );
};
