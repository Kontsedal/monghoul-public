import { useSortable } from '@dnd-kit/sortable';
import { cn } from '@renderer/utils/cn';
import React, { type ReactNode, useCallback, useEffect, useMemo, useRef } from 'react';
import { MdChevronRight, MdExpandMore } from 'react-icons/md';

/**
 * One row of the tree and the wrapper that makes a root row draggable.
 *
 * The container in `index.tsx` owns everything that spans rows — expansion state, the drag
 * context, the roving focus — and this owns everything inside one, including the sticky-header
 * measurement a row does for itself.
 */
export interface TreeNode {
  id: string;
  label: ReactNode;
  title?: string;
  icon?: ReactNode;
  suffix?: ReactNode;
  children?: TreeNode[];
  expandable?: boolean;
  onExpand?: (expanded: boolean) => void | Promise<void>;
  onContextMenu?: (event: React.MouseEvent, id: string) => void;
  /**
   * The row's place in the sticky stack when `styleOptions.stickyHeaders` is on. `0` sticks at
   * the top and `1` sticks under it. `null` never sticks. Left out, the row falls back to its
   * depth, so levels 0 and 1 stick.
   *
   * The depth fallback is wrong for a tree whose first levels are not always the same kind of
   * row. In the connection tree a folder is level 0, so inside a folder the folder and the
   * connection would stick and the database would scroll away. The sidebar gives its connection
   * rows `0`, its database rows `1` and its folders `null`.
   */
  stickyLevel?: 0 | 1 | null;
  /**
   * The row is a checkable choice, such as a tree select's row: it carries `aria-checked`, and
   * Space on it reaches the tree's `onDoubleClick`, which toggles it.
   */
  checked?: boolean;
}

export interface TreeStyleOptions {
  showLeftBorder?: boolean;
  indentSize?: number;
  minHeight?: number;
  itemClassName?: string;
  showIndentGuides?: boolean;
  /** Make level-0 and level-1 nodes sticky on scroll (connection + database headers) */
  stickyHeaders?: boolean;
}

export interface TreeItemProps {
  node: TreeNode;
  level: number;
  /**
   * Per-`Tree` prefix for the DOM `id` each row carries so the container's
   * `aria-activedescendant` can point at one. It exists because the sidebar renders more than one
   * `Tree` over overlapping node ids (a pinned collection appears in both), and two rows with the
   * same DOM id would make `aria-activedescendant` ambiguous. Derived from `useId()` in `Tree`.
   */
  rowIdPrefix: string;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  onClick?: (event: React.MouseEvent, id: string) => void;
  onDoubleClick?: (event: React.MouseEvent, id: string) => void;
  onContextMenu?: (event: React.MouseEvent, id: string) => void;
  styleOptions?: TreeStyleOptions;
  focusedId?: string | null;
  activeItemId?: string | null;
  keyboardFocusedId?: string | null;
  /**
   * The row is part of a multi-selection (the Redis key list): it takes the selection ground
   * and `aria-selected`. Absent, `aria-selected` follows `activeItemId`.
   */
  selected?: boolean;
  /**
   * The row's place among its siblings, for a virtualized tree that draws only some rows: a
   * screen reader then says "12 of 50,000". A tree that draws every row leaves them out.
   */
  setSize?: number;
  posInSet?: number;
  dropTargetId?: string | null;
  dropLineInfo?: { id: string; position: 'before' | 'after' } | null;
  sortableIdSet?: Set<string>;
}

/** Detects when a `position: sticky` element is actually stuck against the scroll edge.
 *  Uses direct DOM manipulation instead of React state to avoid re-renders on scroll. */
function useIsStuck(enabled: boolean, stickyTop: number) {
  const ref = useRef<HTMLDivElement>(null);
  const stuckRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) {
      if (el && stuckRef.current) {
        stuckRef.current = false;
        el.style.boxShadow = '';
      }
      return;
    }

    // Initialize shadow as hidden (CSS default is 1 for elements without the hook)
    el.style.setProperty('--sticky-shadow-opacity', '0');

    // Find nearest scrollable ancestor (including SimpleBar's content wrapper)
    let scrollParent: HTMLElement | null = el.parentElement;
    while (scrollParent) {
      if (scrollParent.classList.contains('simplebar-content-wrapper')) break;
      const { overflow, overflowY } = getComputedStyle(scrollParent);
      if (/(auto|scroll)/.test(overflow + overflowY)) break;
      scrollParent = scrollParent.parentElement;
    }
    if (!scrollParent) return;

    let rafId = 0;
    const check = () => {
      const containerTop = scrollParent!.getBoundingClientRect().top;
      const elTop = el.getBoundingClientRect().top;
      const isStuck = elTop <= containerTop + stickyTop + 1;
      if (isStuck !== stuckRef.current) {
        stuckRef.current = isStuck;
        // Toggle shadow visibility on the ::after pseudo-element
        el.style.setProperty('--sticky-shadow-opacity', isStuck ? '1' : '0');
      }
    };

    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        check();
      });
    };

    scrollParent.addEventListener('scroll', onScroll, { passive: true });
    check();
    return () => {
      scrollParent!.removeEventListener('scroll', onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [enabled, stickyTop]);

  return { ref };
}

const TreeDropLine = ({ level, indentSize }: { level: number; indentSize: number }) => (
  <div style={{ paddingLeft: `${4 + level * indentSize}px`, paddingRight: '4px' }}>
    <div className="h-0.5 bg-primary rounded-[1px]" />
  </div>
);

export const TreeItemComponent: React.FC<TreeItemProps> = ({
  node,
  level,
  rowIdPrefix,
  expandedIds,
  onToggle,
  onClick,
  onDoubleClick,
  onContextMenu,
  styleOptions = {},
  focusedId,
  activeItemId,
  setSize,
  posInSet,
  keyboardFocusedId,
  selected,
  dropTargetId,
  dropLineInfo,
  sortableIdSet
}) => {
  const {
    showLeftBorder = false,
    indentSize = 16,
    minHeight = 24,
    itemClassName = '',
    showIndentGuides = false,
    stickyHeaders = false
  } = styleOptions;

  const isExpanded = expandedIds.has(node.id);
  const hasChildren = node.children && node.children.length > 0;
  const isExpandable = node.expandable || hasChildren;
  const isFocused = focusedId === node.id;
  const isActive = activeItemId === node.id;
  const isDropTarget = dropTargetId === node.id;
  const isKeyboardFocused = keyboardFocusedId === node.id;

  const handleToggle = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onToggle(node.id);
    },
    [node.id, onToggle]
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (onClick) {
        onClick(e, node.id);
      }
    },
    [node.id, onClick]
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (onDoubleClick) {
        onDoubleClick(e, node.id);
      }
    },
    [node.id, onDoubleClick]
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      if (onContextMenu) {
        onContextMenu(e, node.id);
      }
      if (node.onContextMenu) {
        node.onContextMenu(e, node.id);
      }
    },
    [node, onContextMenu]
  );

  // Slot 0 sticks at the top and slot 1 sticks below it. See `TreeNode.stickyLevel`.
  const stickySlot =
    node.stickyLevel !== undefined ? node.stickyLevel : level <= 1 ? (level as 0 | 1) : null;
  const isSticky = stickyHeaders && stickySlot !== null && isExpanded;
  const stickyTop = stickySlot === 1 ? minHeight : 0;
  const { ref: stickyRef } = useIsStuck(isSticky, stickyTop);

  // Background priority: isSticky wins over the focus and active states. Only the default
  // (unstyled) row gets `hover:bg-hover`, because a state row's background must survive hover.
  const rowBg = isSticky
    ? 'bg-background'
    : isFocused || selected
      ? 'bg-selection'
      : isDropTarget
        ? 'bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]'
        : isKeyboardFocused
          ? 'bg-hover'
          : isActive
            ? 'bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]'
            : 'hover:bg-hover';
  const rowRing = isDropTarget
    ? 'shadow-[inset_0_0_0_1.5px_var(--color-primary)]'
    : isKeyboardFocused
      ? 'shadow-[inset_0_0_0_1px_var(--color-primary)]'
      : '';

  // This tree uses ARIA's `aria-activedescendant` pattern, not the roving-tabindex one: the
  // `role="tree"` container is the single tab stop, owns `onKeyDown` (Arrow/Enter/Home/End) and
  // points `aria-activedescendant` at the focused row. That is what `keyboardFocusedId` means in
  // DOM terms: rows are scrolled into view, never `.focus()`ed. Both suppressions below
  // follow from that one decision, and both rules would be right about a roving-tabindex tree.
  const rowEl = (
    // biome-ignore lint/a11y/useFocusableInteractive: a row must NOT be focusable here — giving each one a tabIndex turns one tab stop into N.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard equivalent is on the container, which is where key events land; a handler on a row that is never focused could not fire.
    <div
      ref={isSticky ? stickyRef : undefined}
      role="treeitem"
      id={`${rowIdPrefix}-${node.id}`}
      aria-expanded={isExpandable ? isExpanded : undefined}
      aria-selected={selected ?? isActive}
      aria-checked={node.checked}
      aria-level={level + 1}
      aria-setsize={setSize}
      aria-posinset={posInSet}
      data-tree-id={node.id}
      data-testid={`tree-node-${node.id}`}
      // Lets a row's `suffix` show its hover-only controls on the keyboard cursor too, with
      // `group-data-[keyboard-focused]:`. The cursor is virtual, so no `:focus` selector can.
      data-keyboard-focused={isKeyboardFocused || undefined}
      className={cn(
        'group relative flex items-center pr-2 py-0.5 cursor-pointer select-none rounded-[2px] border-l-2',
        rowBg,
        rowRing,
        isActive ? 'border-l-primary' : 'border-l-transparent',
        isSticky && stickyTop > 0 && 'tree-sticky-db',
        itemClassName
      )}
      style={{
        paddingLeft: `${level * indentSize}px`,
        minHeight: `${minHeight}px`,
        ...(isSticky
          ? { position: 'sticky' as const, top: `${stickyTop}px`, zIndex: 5 - (stickySlot ?? 0) }
          : {})
      }}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
    >
      {/* Indent guides — hidden on sticky headers so lines don't show through */}
      {showIndentGuides && level > 0 && !isSticky && (
        <div
          className="absolute top-0 bottom-0 left-0 pointer-events-none"
          style={{ width: `${level * indentSize}px` }}
        >
          {Array.from({ length: level }, (_, i) => (
            <div
              key={i}
              className="absolute top-0 bottom-0 w-px bg-border opacity-[0.35]"
              style={{ left: `${i * indentSize + 8}px` }}
            />
          ))}
        </div>
      )}
      {/* A mouse shortcut for expand/collapse, and nothing more: the row itself carries
          `aria-expanded`, and the container's ArrowRight/ArrowLeft already toggle the focused
          row. So this is `tabIndex={-1}` + `aria-hidden` — a real <button> so the handler sits on
          something clickable by contract, hidden from AT so it does not announce a second way to
          do what the row already offers. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="flex items-center justify-center w-4 h-4 mr-1 shrink-0 hover:bg-hover rounded-sm"
        onClick={handleToggle}
        data-testid={`tree-toggle-${node.id}`}
      >
        {isExpandable &&
          (isExpanded ? (
            <MdExpandMore
              size={14}
              className="text-foreground-tertiary hover:text-foreground-secondary"
            />
          ) : (
            <MdChevronRight
              size={14}
              className="text-foreground-tertiary hover:text-foreground-secondary"
            />
          ))}
      </button>
      <div className="flex items-center gap-1.5 text-sm flex-1 min-w-0">
        {node.icon && <div className="flex items-center shrink-0">{node.icon}</div>}
        <div className="overflow-hidden text-ellipsis whitespace-nowrap">{node.label}</div>
      </div>
      {node.suffix && <div className="flex items-center shrink-0">{node.suffix}</div>}
    </div>
  );

  const childrenEl = isExpanded && hasChildren && (
    // biome-ignore lint/a11y/useSemanticElements: role=group is the ARIA tree pattern's own container for a treeitem's children. The rule wants a fieldset, which is a form element and would be invalid inside role=tree.
    <div
      role="group"
      className={cn(
        !stickyHeaders && 'overflow-hidden',
        showLeftBorder && level >= 0 && 'ml-2 pl-4 border-l border-border'
      )}
    >
      {node.children?.map((child) => {
        const childItem = (
          <TreeItemComponent
            key={child.id}
            node={child}
            level={level + 1}
            rowIdPrefix={rowIdPrefix}
            expandedIds={expandedIds}
            onToggle={onToggle}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
            onContextMenu={onContextMenu}
            styleOptions={styleOptions}
            focusedId={focusedId}
            activeItemId={activeItemId}
            keyboardFocusedId={keyboardFocusedId}
            dropTargetId={dropTargetId}
            dropLineInfo={dropLineInfo}
            sortableIdSet={sortableIdSet}
          />
        );
        if (sortableIdSet?.has(child.id)) {
          return (
            <SortableRootItem key={child.id} id={child.id}>
              {childItem}
            </SortableRootItem>
          );
        }
        return childItem;
      })}
    </div>
  );

  const showLineBefore = dropLineInfo?.id === node.id && dropLineInfo.position === 'before';
  const showLineAfter = dropLineInfo?.id === node.id && dropLineInfo.position === 'after';
  const { indentSize: lineIndent = 16 } = styleOptions;

  return (
    <>
      {showLineBefore && <TreeDropLine level={level} indentSize={lineIndent} />}
      {rowEl}
      {showLineAfter && <TreeDropLine level={level} indentSize={lineIndent} />}
      {childrenEl}
    </>
  );
};

/**
 * Wrapper that makes a root tree item sortable via dnd-kit. `attributes` is not spread: its
 * `role="button"`, `tabIndex={0}` and `aria-*` would put buttons between the tree and its
 * `treeitem`s and turn the tree's single tab stop into one per row. Nothing is lost: the tree
 * registers `PointerSensor` only (`sortSensors`), and `role="none"` keeps the wrapper out of the
 * way.
 */
export const SortableRootItem: React.FC<{
  id: string;
  children: React.ReactNode;
}> = ({ id, children }) => {
  const { listeners, setNodeRef, isDragging } = useSortable({
    id
  });

  // Wrap listeners with stopPropagation so nested sortable items don't
  // conflict with parent sortable items (e.g. connection inside folder)
  const wrappedListeners = useMemo(
    () =>
      listeners
        ? Object.fromEntries(
            Object.entries(listeners).map(([key, handler]) => [
              key,
              (e: React.PointerEvent) => {
                e.stopPropagation();
                (handler as (e: React.PointerEvent) => void)(e);
              }
            ])
          )
        : {},
    [listeners]
  );

  return (
    <div
      ref={setNodeRef}
      role="none"
      className={cn(isDragging && 'opacity-30')}
      {...wrappedListeners}
    >
      {children}
    </div>
  );
};
