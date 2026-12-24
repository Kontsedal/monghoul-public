/**
 * The tree's virtual keyboard cursor: the focused row, where it starts when the tree is tabbed into,
 * when it goes away, and the round trip of a menu that a key opened.
 */
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

/** How long a `contextmenu` event still counts as the echo of a Shift+F10 or Menu key press. */
const MENU_KEY_ECHO_MS = 1000;

export interface TreeCursorOptions {
  visibleNodeIds: string[];
  activeItemId: string | null | undefined;
  onMenuKey: ((itemId: string, anchor: { x: number; y: number }) => void) | undefined;
  onKeyboardFocusChange: ((itemId: string | null) => void) | undefined;
}

export type TreeCursor = ReturnType<typeof useTreeCursor>;

export function useTreeCursor({
  visibleNodeIds,
  activeItemId,
  onMenuKey,
  onKeyboardFocusChange
}: TreeCursorOptions) {
  const [keyboardFocusedId, setKeyboardFocusedId] = useState<string | null>(null);

  // Reported from an effect rather than from each setter: ArrowUp/Down/Home/End and the blur clear
  // are five call sites, and a consumer wants the transitions, not the keystrokes.
  const notifyKeyboardFocus = onKeyboardFocusChange;
  useEffect(() => {
    notifyKeyboardFocus?.(keyboardFocusedId);
  }, [keyboardFocusedId, notifyKeyboardFocus]);
  const containerRef = useRef<HTMLDivElement>(null);

  const scrollIntoViewIfNeeded = useCallback((nodeId: string) => {
    requestAnimationFrame(() => {
      const el = containerRef.current?.querySelector(`[data-tree-id="${CSS.escape(nodeId)}"]`);
      if (el) {
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  }, []);

  /**
   * Seed the cursor when the tree is tabbed into. A Tab keydown arms it and any other input disarms
   * it, captured on the document, since `SortableRootItem` stops pointerdown bubbling.
   */
  const tabArrivalRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Shift+Tab is a Tab: `e.key` is 'Tab' for both, which is the whole test.
      tabArrivalRef.current = e.key === 'Tab';
    };
    const onPointerDown = () => {
      tabArrivalRef.current = false;
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  /** The row of a keyboard-opened menu, so Escape returns to it despite the blur. */
  const menuReturnRef = useRef<string | null>(null);
  const menuFocusWatchRef = useRef<(() => void) | null>(null);
  /** When Shift+F10 or the Menu key last opened a menu, for `handleContainerContextMenu`. */
  const menuKeyAtRef = useRef(0);

  const stopMenuFocusWatch = useCallback(() => {
    menuFocusWatchRef.current?.();
    menuFocusWatchRef.current = null;
  }, []);
  useEffect(() => stopMenuFocusWatch, [stopMenuFocusWatch]);

  const handleFocus = useCallback(
    (e: React.FocusEvent) => {
      if (e.target !== e.currentTarget) return;
      if (menuReturnRef.current !== null) {
        // Back from a keyboard-opened menu. The cursor never left, so there is nothing to seed.
        menuReturnRef.current = null;
        stopMenuFocusWatch();
        tabArrivalRef.current = false;
        return;
      }
      if (!tabArrivalRef.current) return;
      // Consumed. A later focus arrival with no new Tab is one of the three pointerless ways in.
      tabArrivalRef.current = false;
      if (keyboardFocusedId !== null) return;
      // The active row is the one the user last opened, so it beats the top of the list.
      const seed =
        activeItemId && visibleNodeIds.includes(activeItemId) ? activeItemId : visibleNodeIds[0];
      if (!seed) return;
      setKeyboardFocusedId(seed);
      scrollIntoViewIfNeeded(seed);
    },
    [keyboardFocusedId, activeItemId, visibleNodeIds, scrollIntoViewIfNeeded, stopMenuFocusWatch]
  );

  /** Clear the cursor only when focus leaves the tree; `focusout` also fires from the chevron. */
  const handleBlur = useCallback(
    (e: React.FocusEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      if (menuReturnRef.current !== null) {
        if (!menuFocusWatchRef.current) {
          const onFocusIn = (event: FocusEvent) => {
            const target = event.target as Element | null;
            // Back in the tree: `handleFocus` ends the round trip.
            if (target && containerRef.current?.contains(target)) return;
            if (target?.closest?.('[role="menu"]')) return;
            menuReturnRef.current = null;
            setKeyboardFocusedId(null);
            stopMenuFocusWatch();
          };
          document.addEventListener('focusin', onFocusIn, true);
          menuFocusWatchRef.current = () =>
            document.removeEventListener('focusin', onFocusIn, true);
        }
        return;
      }
      setKeyboardFocusedId(null);
    },
    [stopMenuFocusWatch]
  );

  /** Open the keyboard cursor's menu, anchored under the row. */
  const openMenuFromKey = useCallback(() => {
    if (!keyboardFocusedId || !onMenuKey) return;
    const row = containerRef.current?.querySelector(
      `[data-tree-id="${CSS.escape(keyboardFocusedId)}"]`
    );
    const rect = row?.getBoundingClientRect();
    menuReturnRef.current = keyboardFocusedId;
    menuKeyAtRef.current = Date.now();
    onMenuKey(keyboardFocusedId, rect ? { x: rect.left + 32, y: rect.bottom } : { x: 0, y: 0 });
  }, [keyboardFocusedId, onMenuKey]);

  /**
   * Stops the `contextmenu` echo after the Menu key, which `Menu` would treat as an outside click.
   */
  const handleContainerContextMenu = useCallback((e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    if (Date.now() - menuKeyAtRef.current > MENU_KEY_ECHO_MS) return;
    e.preventDefault();
    e.stopPropagation();
  }, []);

  return {
    containerRef,
    keyboardFocusedId,
    setKeyboardFocusedId,
    scrollIntoViewIfNeeded,
    openMenuFromKey,
    handleFocus,
    handleBlur,
    handleContainerContextMenu
  };
}
