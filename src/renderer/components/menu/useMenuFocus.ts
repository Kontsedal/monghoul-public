import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MenuItem } from './menu.types';
import { openedFromKeyboard } from './menuKey';
import { menuKeyStep } from './menuKeyStep';
import { canFocus, firstFocusable } from './menuNavigation';

/** How long a submenu stays open after the pointer leaves its row. */
const SUBMENU_CLOSE_MS = 200;

/**
 * An open menu's focus: the focused row, the open submenu and its focused row, the focus on open
 * and back to the opener on close, and the keys (`menuKeyStep.ts` decides, this applies). It owns
 * the submenu's close timer, cleared on unmount.
 */
export function useMenuFocus(args: {
  open: boolean;
  onClose: () => void;
  /** The rows that take the focus, in order: no separator. */
  allItems: MenuItem[];
  focusOnOpen: boolean;
  menuRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { open, onClose, allItems, focusOnOpen, menuRef } = args;
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  /**
   * The submenu row with the keyboard focus, by its ID, or `null` while the submenu has none. An
   * ID and not a position, so a row that comes or goes while the submenu is open cannot move the
   * focus to another row.
   */
  const [submenuFocusId, setSubmenuFocusId] = useState<string | null>(null);
  const childRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const submenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submenuParentRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Reset focus and submenu when menu opens/closes
  useEffect(() => {
    if (!open) {
      setFocusedIndex(-1);
      setOpenSubmenuId(null);
    }
  }, [open]);

  // `focusOnOpen`: the first item takes focus on open, and the opener gets it back on close.
  // The first enabled item is read through a ref, so a menu whose items re-render while it is
  // open does not move focus back to the top.
  const firstEnabledIndexRef = useRef(-1);
  // A menu opens on its first enabled row; the arrows then reach the disabled ones too.
  firstEnabledIndexRef.current = allItems.findIndex((item) => !item.disabled && canFocus(item));
  useEffect(() => {
    // A menu opened from Shift+F10 or the Menu key takes the focus too.
    if (!open || !(focusOnOpen || openedFromKeyboard())) return;
    const opener = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      const first = firstEnabledIndexRef.current;
      if (first < 0) return;
      setFocusedIndex(first);
      itemRefs.current[first]?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const active = document.activeElement;
      const focusIsLost =
        !active || active === document.body || !!menuRef.current?.contains(active);
      if (focusIsLost && opener?.isConnected) opener.focus();
    };
  }, [open, focusOnOpen, menuRef]);

  // Clean up submenu timer
  useEffect(() => {
    return () => {
      if (submenuTimerRef.current) clearTimeout(submenuTimerRef.current);
    };
  }, []);

  /** The open submenu's rows, already filtered by the debloater. */
  const submenuRows = useMemo(
    () => (openSubmenuId ? (allItems.find((i) => i.id === openSubmenuId)?.children ?? []) : []),
    [openSubmenuId, allItems]
  );
  /** The focused submenu row's position, or -1 while the submenu has none. */
  const submenuFocus = submenuFocusId
    ? submenuRows.findIndex((row) => row.id === submenuFocusId)
    : -1;

  /**
   * Close the open submenu; when the keyboard was in it, the focus goes back to its parent row.
   * One routine for every way out: the arrows, Escape through the menu or through the app's
   * Escape claim, and a submenu that loses all its rows.
   */
  const closeSubmenu = useCallback(() => {
    const returnFocus = submenuFocusId !== null;
    setOpenSubmenuId(null);
    setSubmenuFocusId(null);
    if (returnFocus) itemRefs.current[focusedIndex]?.focus();
  }, [submenuFocusId, focusedIndex]);

  // The rows changed under a keyboard focus: a row that went moves the focus to the first row left;
  // a submenu with no row left closes.
  useEffect(() => {
    if (!openSubmenuId) {
      if (submenuFocusId !== null) setSubmenuFocusId(null);
      return;
    }
    if (submenuFocusId === null) return;
    if (submenuRows.some((row) => row.id === submenuFocusId)) return;
    const first = submenuRows.find(canFocus);
    if (first) setSubmenuFocusId(first.id);
    else closeSubmenu();
  }, [openSubmenuId, submenuRows, submenuFocusId, closeSubmenu]);

  // The focused submenu row takes the DOM focus.
  useEffect(() => {
    if (openSubmenuId && submenuFocus >= 0) childRefs.current[submenuFocus]?.focus();
  }, [openSubmenuId, submenuFocus]);

  // Keyboard navigation handler
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const step = menuKeyStep(e.key, {
        open,
        rows: allItems,
        focused: focusedIndex,
        submenuId: openSubmenuId,
        submenuRows,
        submenuFocus
      });
      if (step.stop) {
        e.preventDefault();
        e.stopPropagation();
      }
      const { action } = step;
      switch (action.kind) {
        case 'leave':
        case 'close-menu':
          onClose();
          return;
        case 'close-submenu':
          closeSubmenu();
          return;
        case 'hide-submenu':
          setOpenSubmenuId(null);
          return;
        case 'focus-row':
          if (action.index < 0) return;
          setFocusedIndex(action.index);
          itemRefs.current[action.index]?.focus();
          return;
        case 'focus-child': {
          const row = submenuRows[action.index];
          if (!row) return;
          setSubmenuFocusId(row.id);
          childRefs.current[action.index]?.focus();
          return;
        }
        case 'open-submenu': {
          const children = action.item.children ?? [];
          setOpenSubmenuId(action.item.id);
          setSubmenuFocusId(children[firstFocusable(children)]?.id ?? null);
          return;
        }
        case 'activate':
          action.item.onClick?.(e);
          if (!action.item.keepOpen) onClose();
          return;
        case 'none':
          return;
      }
    },
    [open, focusedIndex, allItems, onClose, openSubmenuId, submenuFocus, submenuRows, closeSubmenu]
  );

  const enterSubmenu = (itemId: string) => {
    if (submenuTimerRef.current) clearTimeout(submenuTimerRef.current);
    // A hover opens the submenu with no row focused, so the main menu's keys stay in charge.
    if (openSubmenuId !== itemId) setSubmenuFocusId(null);
    setOpenSubmenuId(itemId);
  };

  const leaveSubmenu = () => {
    submenuTimerRef.current = setTimeout(() => {
      setOpenSubmenuId(null);
    }, SUBMENU_CLOSE_MS);
  };

  return {
    focusedIndex,
    setFocusedIndex,
    itemRefs,
    childRefs,
    submenuParentRefs,
    openSubmenuId,
    setOpenSubmenuId,
    setSubmenuFocusId,
    submenuFocus,
    closeSubmenu,
    handleKeyDown,
    enterSubmenu,
    leaveSubmenu
  };
}
