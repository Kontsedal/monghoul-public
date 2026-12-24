import { useFeatureVisibility } from '@renderer/featureVisibility/featureVisibilityContext';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MenuItem, MenuProps } from './menu.types';
import { visibleRows } from './menuNavigation';
import { MenuRow } from './menuRow';
import { MenuSubmenu } from './menuSubmenu';
import { useMenuFocus } from './useMenuFocus';
import { useMenuPosition } from './useMenuPosition';

export type { MenuItem, MenuProps, MenuSection } from './menu.types';

export { useContextMenu } from './useContextMenu';

/**
 * The app's one menu, as a dropdown on an anchor or a context menu at the pointer. Its parts:
 * where it sits (`useMenuPosition.ts`), its focus, submenu and keys (`useMenuFocus.ts`, with the
 * key rules in `menuKeyStep.ts`), and one row (`menuRow.tsx`). This file filters the rows by the
 * debloater, closes the menu on a click outside, and draws the frame.
 */
export const Menu: React.FC<MenuProps> = ({
  items,
  sections,
  anchorEl,
  position,
  open,
  onClose,
  anchorOrigin = { vertical: 'bottom', horizontal: 'right' },
  transformOrigin = { vertical: 'top', horizontal: 'right' },
  className = '',
  portal = true,
  minWidth = 180,
  maxHeight,
  focusOnOpen = false
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const { isContextMenu, placement } = useMenuPosition({
    open,
    position,
    anchorEl,
    anchorOrigin,
    transformOrigin,
    menuRef
  });

  // Debloater: drop items whose feature is hidden, at every depth, then drop now-empty sections.
  const { isVisible } = useFeatureVisibility();
  const visibleItems = useMemo(
    () => (items ? visibleRows(items, isVisible) : items),
    [items, isVisible]
  );
  const visibleSections = useMemo(
    () =>
      sections
        ? sections
            .map((s) => ({ ...s, items: visibleRows(s.items, isVisible) }))
            .filter((s) => s.items.some((i) => !i.separator))
        : sections,
    [sections, isVisible]
  );

  // Flatten all (visible) menu items for keyboard navigation
  const allItems = useMemo(() => {
    if (visibleSections && visibleSections.length > 0) {
      return visibleSections.flatMap((section) => section.items.filter((item) => !item.separator));
    }
    if (visibleItems && visibleItems.length > 0) {
      return visibleItems.filter((item) => !item.separator);
    }
    return [];
  }, [visibleItems, visibleSections]);

  const focus = useMenuFocus({ open, onClose, allItems, focusOnOpen, menuRef });
  const { handleKeyDown, openSubmenuId, closeSubmenu } = focus;

  // Handle click outside and keyboard events
  useEffect(() => {
    if (!open) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        !anchorEl?.contains(e.target as Node) &&
        !submenuRef.current?.contains(e.target as Node)
      ) {
        onClose();
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      if (
        isContextMenu &&
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        !submenuRef.current?.contains(e.target as Node)
      ) {
        onClose();
      }
    };

    // Delay adding listeners to prevent immediate close for context menus
    const timeoutId = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
      if (isContextMenu) {
        document.addEventListener('contextmenu', handleContextMenu);
      }
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [open, onClose, anchorEl, isContextMenu, handleKeyDown]);

  // An open menu takes Escape before the modal around it (`keybindings/escapeClaims.ts`), the
  // same way `handleKeyDown` does: an open submenu first, then the menu. `handleKeyDown` stays
  // for a menu rendered with no keybinding dispatcher.
  useEscapeClaim(open, () => {
    if (openSubmenuId) closeSubmenu();
    else onClose();
    return true;
  });

  // When the debloater filters every item out, render nothing rather than an
  // empty floating box.
  const hasVisibleContent =
    (visibleSections?.some((s) => s.items.some((i) => !i.separator)) ?? false) ||
    (visibleItems?.some((i) => !i.separator) ?? false);
  /**
   * More rows below the visible end: a cut that lands on a row edge looks like the menu's end, so
   * a fade at the bottom says that the menu scrolls.
   */
  const [moreBelow, setMoreBelow] = useState(false);
  const measureMoreBelow = useCallback(() => {
    const el = menuRef.current;
    setMoreBelow(el !== null && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a trigger, not a read: the sections and the open state change what the menu holds, so the measure runs again after they render.
  useEffect(() => {
    measureMoreBelow();
    const el = menuRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    // A resize of the window or new rows change what fits.
    const observer = new ResizeObserver(measureMoreBelow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, sections, items, measureMoreBelow]);

  if (!open || !hasVisibleContent) return null;

  const { style: positionStyles, effectiveMaxHeight } = placement(minWidth, maxHeight);

  // Render submenu for an item with children
  const renderSubmenu = (parentItem: MenuItem) => {
    if (openSubmenuId !== parentItem.id || !parentItem.children?.length) return null;
    const parentEl = focus.submenuParentRefs.current[parentItem.id];
    if (!parentEl) return null;
    return (
      <MenuSubmenu
        parentItem={parentItem}
        parentEl={parentEl}
        minWidth={minWidth}
        maxHeight={effectiveMaxHeight}
        focusedIndex={focus.submenuFocus}
        submenuRef={submenuRef}
        childRefs={focus.childRefs}
        onMouseEnter={() => focus.enterSubmenu(parentItem.id)}
        onMouseLeave={focus.leaveSubmenu}
        onFocusChild={(index) => focus.setSubmenuFocusId(parentItem.children?.[index]?.id ?? null)}
        onActivate={(child, e) => {
          child.onClick?.(e);
          if (!child.keepOpen) onClose();
        }}
      />
    );
  };

  /**
   * A disabled row's reason shows under its label: a reason in a `title` reaches a mouse
   * only. A reason the menu already showed is not shown again (one fact, one mark), so a key
   * column's Edit Value and Set NULL say it once. A repeat is in the row as screen-reader text, so
   * each row's `aria-describedby` names a real element. A row with its own line
   * below (`hintBelow`) is a block of its own, so it always shows its reason.
   */
  const renderMenuItem = (item: MenuItem, itemIndex: number, shownReasons: Set<string>) => {
    const showReason =
      !!item.disabled &&
      !!item.disabledReason &&
      (!!item.hintBelow || !shownReasons.has(item.disabledReason));
    if (showReason && item.disabledReason) shownReasons.add(item.disabledReason);
    if (item.separator) {
      return <hr key={item.id} className="border-0 h-px my-0.5 mx-2 bg-border" />;
    }
    return (
      <MenuRow
        key={item.id}
        item={item}
        index={itemIndex}
        showReason={showReason}
        submenu={item.children?.length ? renderSubmenu(item) : null}
        focus={focus}
        onClose={onClose}
      />
    );
  };

  // Render content based on items or sections
  const renderContent = () => {
    let currentIndex = 0;
    const shownReasons = new Set<string>();

    if (visibleSections && visibleSections.length > 0) {
      return visibleSections.map((section, sectionIndex) => {
        const sectionItems = section.items.map((item) => {
          const index = item.separator ? -1 : currentIndex++;
          return renderMenuItem(item, index, shownReasons);
        });

        return (
          // biome-ignore lint/a11y/useSemanticElements: role=group is the ARIA menu pattern's own section container. The rule suggests a fieldset, which is a form element and invalid inside role=menu.
          <div key={section.id} role="group" aria-label={section.title ?? section.id}>
            {sectionIndex > 0 && (
              <hr className="border-0 my-1 mx-2 h-px bg-[linear-gradient(to_right,transparent,var(--color-border),transparent)]" />
            )}
            {section.title && (
              /* `text-10 font-mono uppercase`, the house idiom for a group heading —
                 `appMenuDrawer.view.tsx` and the debloater's own headings are the same three
                 classes. NOT `tracking-*`: the letter-spaced caps pair is a UI smell this repo
                 bans, held by `bun run lint:tokens`. */
              <div
                className="px-3 pt-1 pb-0.5 text-10 font-mono uppercase select-none text-foreground-tertiary"
                aria-hidden
              >
                {section.title}
              </div>
            )}
            {sectionItems}
          </div>
        );
      });
    }

    if (visibleItems && visibleItems.length > 0) {
      return visibleItems.map((item) => {
        const index = item.separator ? -1 : currentIndex++;
        return renderMenuItem(item, index, shownReasons);
      });
    }

    return null;
  };

  const menuContent = (
    <div
      ref={menuRef}
      role="menu"
      aria-orientation="vertical"
      data-testid="context-menu"
      style={positionStyles}
      onScroll={measureMoreBelow}
      className={cn(
        'border rounded-lg overflow-y-auto overflow-x-hidden backdrop-blur-sm bg-background-tertiary border-border text-foreground',
        isContextMenu && 'animate-context-menu-in',
        className
      )}
    >
      <div className="py-1">{renderContent()}</div>
      {moreBelow && (
        <div
          aria-hidden="true"
          data-testid="menu-more-below"
          className="pointer-events-none sticky bottom-0 -mt-6 h-6 bg-gradient-to-t from-[var(--color-background-tertiary)] to-transparent"
        />
      )}
    </div>
  );

  if (portal) {
    return createPortal(menuContent, document.body);
  }

  return menuContent;
};
