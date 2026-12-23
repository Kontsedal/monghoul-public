import { useDndContext } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '@renderer/utils/cn';
import type { TabType } from '@shared/types';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { type ReactNode, useCallback, useEffect, useRef } from 'react';
import { tabDomId, tabPanelDomId } from './domIds';
import { isTabDragStartKey } from './dragContract';

/** One tab in the strip. `index.tsx` owns the drag context, the overflow menu and the tab order. */
// State precedence: dragging, then active, then rest. The active tab takes no connection tint.
const sortableTab = cva(
  'group relative pr-2 text-xs font-medium whitespace-nowrap flex items-center flex-shrink-0 border-r',
  {
    variants: {
      state: {
        rest: 'border-border text-foreground-secondary',
        active: 'border-border text-foreground bg-background-tertiary',
        // A pointer-held tab collapses out of the strip, which closes behind it. Collapsed, not
        // unmounted, so dnd-kit keeps a real rect for it.
        dragging: 'w-0 pr-0 border-r-0 overflow-hidden opacity-0',
        /**
         * A keyboard-held tab keeps its slot: with no cursor, a collapsed slot would put the
         * preview over the next tab (`.wiki/pitfalls/keyboard-drag-needs-its-own-geometry.md`).
         */
        lifted: 'border-border text-foreground bg-background-tertiary opacity-40'
      },
      disabled: { true: 'opacity-40 cursor-not-allowed', false: 'cursor-pointer' }
    },
    compoundVariants: [{ state: 'rest', disabled: false, className: 'hover:bg-hover' }],
    defaultVariants: { state: 'rest', disabled: false }
  }
);

export interface TabItem {
  id: string;
  label: ReactNode;
  /** A sibling of the tab button, since a `<button>` may not contain one. */
  trailing?: ReactNode;
  /** The rename input over the row; a `<button>` may not hold an `<input>`. */
  renaming?: ReactNode;
  /** Plain text version of label for menu display */
  text?: string;
  /** The connection's name for the "All tabs" menu; the strip shows only its colour. */
  detail?: string;
  /** The tab's last save failed, and why. The menu row marks it as the strip's tab does. */
  unsavedReason?: string;
  /** An AI client opened the tab over MCP. The menu row marks it as the strip's tab does. */
  fromAi?: boolean;
  /** The connection colour, read by the drag preview. It never marks selection. */
  color?: string;
  /** Read by the drag preview, which renders plain text instead of `label`. */
  tabType?: TabType;
  /** Drives the top-edge sweep. */
  busy?: boolean;
  disabled?: boolean;
  /** Close: middle click, the overflow row's ✕, or `Delete`. */
  onClose?: (id: string) => void;
  onContextMenu?: (e: React.MouseEvent, id: string) => void;
  /** Begin renaming: double click or `F2`. */
  onRename?: (id: string) => void;
  'data-testid'?: string;
}

interface SortableTabProps {
  tab: TabItem;
  isActive: boolean;
  /** The strip's one roving tab stop. */
  isTabStop: boolean;
  onTabClick: (e: React.MouseEvent) => void;
  /** Middle-click close. On `auxclick`, so it fires after the press completes. */
  onTabAuxClick: (e: React.MouseEvent) => void;
  /** Arrow / Home / End / Delete / F2, handled by the strip since they move between tabs. */
  onTabKeyDown: (e: React.KeyboardEvent) => void;
  onTabFocus: () => void;
  onTabBlur: (e: React.FocusEvent) => void;
}

export const SortableTab: React.FC<SortableTabProps> = ({
  tab,
  isActive,
  isTabStop,
  onTabClick,
  onTabAuxClick,
  onTabKeyDown,
  onTabFocus,
  onTabBlur
}) => {
  /** A `KeyboardEvent` activator means a Space pick-up; see the `lifted` variant. */
  const { activatorEvent } = useDndContext();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    disabled: tab.disabled,
    // Through dnd-kit's own options: the role keeps `aria-pressed` off, and `roleDescription`
    // replaces the default "sortable" announcement.
    attributes: { role: 'tab', roleDescription: 'Tab', tabIndex: isTabStop ? 0 : -1 }
  });
  // The row div, not the button, is the sortable node, so a drag moves the whole tab.
  const localRef = useRef<HTMLDivElement>(null);

  const mergedRef = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      localRef.current = node;
    },
    [setNodeRef]
  );

  useEffect(() => {
    if (isActive && localRef.current) {
      localRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [isActive]);

  // Combine dnd-kit listeners with our click handler
  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button === 0) {
      // Forward left-button to dnd-kit for drag detection
      listeners?.['onPointerDown']?.(e as unknown as PointerEvent);
    }
  };

  /**
   * Prevents middle-click autoscroll, which starts on mousedown; the close waits for `auxclick`.
   */
  const handleMiddleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };

  const handleClick = (e: React.MouseEvent) => {
    // Don't activate tab if we were dragging
    if (isDragging) return;
    onTabClick(e);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    if (tab.onContextMenu) {
      e.preventDefault();
      tab.onContextMenu(e, tab.id);
    }
  };

  const handleDoubleClick = () => {
    tab.onRename?.(tab.id);
  };

  /**
   * `isDragging` stops an arrow moving both focus and the drag; descendants keep their keys. Space
   * goes to dnd-kit, every other key to the strip.
   */
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isDragging || e.target !== e.currentTarget) return;
    if (isTabDragStartKey(e.nativeEvent.code)) {
      listeners?.['onKeyDown']?.(e as unknown as KeyboardEvent);
      return;
    }
    onTabKeyDown(e);
  };

  /** Held by the keyboard: `isDragging`, but the slot stays. */
  const isLifted = isDragging && activatorEvent instanceof KeyboardEvent;
  /** Lifted out of the strip, which is the pointer drag and the one that hides the row. */
  const isCarried = isDragging && !isLifted;

  const state = isCarried ? 'dragging' : isLifted ? 'lifted' : isActive ? 'active' : 'rest';

  // The row is a presentational div so the close ✕ beside the tab button is a reachable button.
  // Every handler stays on the button.
  return (
    <div
      ref={mergedRef}
      role="presentation"
      /* The tab bar is the window's drag region (`tabPanel.view.tsx`). A press anywhere in a
         tab's row is for the tab, so the row is out of that region, gaps included. */
      data-tauri-drag-region="false"
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={sortableTab({ state, disabled: !!tab.disabled })}
    >
      <button
        id={tabDomId(tab.id)}
        data-testid={tab['data-testid']}
        data-active={isActive ? 'true' : undefined}
        {...attributes}
        /* Also set in the `useSortable` options: Biome cannot see a role through the spread, and
           after the spread this one wins at runtime. */
        role="tab"
        aria-selected={isActive}
        aria-controls={tabPanelDomId(tab.id)}
        onPointerDown={handlePointerDown}
        onMouseDown={handleMiddleMouseDown}
        onClick={handleClick}
        onAuxClick={onTabAuxClick}
        onContextMenu={handleContextMenu}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onFocus={onTabFocus}
        onBlur={onTabBlur}
        disabled={tab.disabled}
        className={`pl-3 pr-1.5 py-2 flex items-center gap-1.5 min-w-0 ${
          tab.disabled ? 'cursor-not-allowed' : 'cursor-pointer'
        }`}
      >
        <span className={isCarried ? 'invisible' : undefined}>{tab.label}</span>
      </button>
      {/* Revealed on hover, when active and on focus, for keyboard users. It keeps its width. */}
      {!isCarried && tab.trailing && (
        <span
          className={cn(
            'flex items-center transition-opacity',
            isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          )}
        >
          {tab.trailing}
        </span>
      )}
      {/* Over the whole row and out of flow; `trailing` stays mounted so the tab keeps its width. */}
      {!isCarried && tab.renaming && (
        <span className="absolute inset-0 flex items-center px-1.5">{tab.renaming}</span>
      )}
      {/* Execution: the TOP edge. See `.tab-exec-track` in `main.css` for why it cannot be the
          bottom one. `role="status"`, not `role="img"`: a query running is a live state, not a
          picture. */}
      {tab.busy && !isCarried && (
        <span className="tab-exec-track" role="status" aria-label="Query running">
          <span className="tab-exec-fill" />
        </span>
      )}
      {/* Selection: the BOTTOM edge, and always `--color-primary`, never the connection color:
          the same state looks the same on every tab. */}
      {isActive && !isCarried && (
        <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary" />
      )}
    </div>
  );
};
