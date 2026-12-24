import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { MenuProps } from './menu.types';
import { anchorPosition, type CalculatedPosition, clampToViewport } from './menuPosition';

type Origin = NonNullable<MenuProps['anchorOrigin']>;

/**
 * Where an open menu sits: at the pointer for a context menu, clamped to the window, or against
 * its anchor for a dropdown, kept there while anything scrolls. The arithmetic is the pure
 * `menuPosition.ts`; this owns the measures, the listeners and the re-measure after first paint.
 */
export function useMenuPosition(args: {
  open: boolean;
  position: MenuProps['position'];
  anchorEl: MenuProps['anchorEl'];
  anchorOrigin: Origin;
  transformOrigin: Origin;
  menuRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { open, position, anchorEl, anchorOrigin, transformOrigin, menuRef } = args;
  const [calculatedPosition, setCalculatedPosition] = useState<CalculatedPosition>({});
  // Determine if this is a context menu (position-based) or dropdown (anchor-based)
  const isContextMenu = position !== null && position !== undefined;

  // Force re-render after first paint so context menu position recalculates with actual size
  const [, setLayoutTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `position` is a TRIGGER the body does not name — a right-click elsewhere while the menu is already open changes the position without changing `open`, and the re-measure has to run again or the menu keeps the previous corner's flip decision.
  useEffect(() => {
    if (open && isContextMenu) {
      requestAnimationFrame(() => setLayoutTick((t) => t + 1));
    }
  }, [open, isContextMenu, position]);

  // Calculate position for anchor-based menus
  useEffect(() => {
    if (!open || !menuRef.current) return;
    if (isContextMenu) return; // Skip for context menus
    if (!anchorEl) return;

    const calculateAnchorPosition = () => {
      if (!anchorEl || !menuRef.current) return;
      setCalculatedPosition(
        anchorPosition(
          anchorEl.getBoundingClientRect(),
          menuRef.current.getBoundingClientRect(),
          anchorOrigin,
          transformOrigin
        )
      );
    };

    // Small delay to ensure DOM is updated
    const timeoutId = setTimeout(() => {
      calculateAnchorPosition();
    }, 0);

    const handleScroll = () => {
      calculateAnchorPosition();
    };

    const handleResize = () => {
      calculateAnchorPosition();
    };

    /**
     * `capture: true` is load-bearing, not decoration. A scroll event does not bubble, but it does
     * traverse the CAPTURE phase — so one listener on `window` sees every scroll in the document,
     * including inside a scrollable panel the anchor sits in.
     *
     * It subsumes the obvious alternative: walking up every ancestor to `body`, calling
     * `getComputedStyle` on each and attaching the same handler to anything with a scrollable
     * `overflow`. That walk is also narrower than it looks — testing the `overflow` SHORTHAND
     * misses an `overflow-y: auto` container entirely.
     */
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);

    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [open, anchorEl, anchorOrigin, transformOrigin, isContextMenu, menuRef]);

  // Calculate position for context menus
  const getContextMenuPosition = useCallback((): CalculatedPosition => {
    if (!position || !menuRef.current) {
      return position ? { left: position.x, top: position.y } : {};
    }
    // The layout size, NOT `getBoundingClientRect`. A context menu opens with
    // `animate-context-menu-in`, which starts at `scale(0.95)`, and this runs on the first frame
    // of it, so a rect would be 5% small and a menu clamped against the right or bottom edge would
    // end 5% of its size past it. A transform moves no layout.
    const menu = menuRef.current;
    return clampToViewport(position, { width: menu.offsetWidth, height: menu.offsetHeight });
  }, [position, menuRef]);

  /**
   * The menu's place and size, read during render. The height is the one the menu is allowed: the
   * hard bound is `window.innerHeight - 16`, the 8px margin `clampToViewport` and `anchorPosition`
   * both keep on both edges, so a menu can never run off the screen whatever is passed. Read
   * during render rather than held in state: a menu is short-lived, and a resize while one is
   * open re-renders it through the layout tick above.
   */
  function placement(minWidth: number, maxHeight: number | undefined) {
    const finalPosition = isContextMenu ? getContextMenuPosition() : calculatedPosition;
    const effectiveMaxHeight = Math.min(
      maxHeight ?? Math.round(window.innerHeight * 0.8),
      window.innerHeight - 16
    );
    const style: React.CSSProperties = {
      position: 'fixed',
      top: finalPosition.top,
      bottom: finalPosition.bottom,
      left: finalPosition.left,
      right: finalPosition.right,
      minWidth: `${minWidth}px`,
      // A row that wraps (a `hintBelow`) needs a width to wrap against: the menu is never wider
      // than the window less a gutter on each side.
      maxWidth: 'calc(100vw - 16px)',
      maxHeight: `${effectiveMaxHeight}px`,
      zIndex: 'var(--z-menu)'
    };
    return { style, effectiveMaxHeight };
  }

  return { isContextMenu, placement };
}
