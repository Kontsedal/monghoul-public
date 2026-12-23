/**
 * Unwraps `zoomController`'s signals into the plain-value contract `ZoomView` expects,
 * and owns the popover's DOM half: the two refs and the click-outside / Escape listeners.
 *
 * Nothing else is here. There is no `menuPos` — the popover is positioned by CSS against
 * its own wrapper, the `CurrentOperations` shape — and no read of its own: the level, the
 * ladder bounds, the reset chord and the wheel hint are all the controller's.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { zoomController } from '@renderer/features/footer/components/zoom/zoom.controller';
import type { ZoomController } from '@renderer/features/footer/components/zoom/zoom.types';
import { useCallback, useEffect, useMemo, useRef } from 'react';

type Api = CtrlApi<typeof zoomController>;

export function useZoomBridge(api: Api): ZoomController {
  const level = useValue(api.level);
  const isDefault = useValue(api.isDefault);
  const canZoomIn = useValue(api.canZoomIn);
  const canZoomOut = useValue(api.canZoomOut);
  const resetShortcut = useValue(api.resetShortcut);
  const wheelHint = useValue(api.wheelHint);
  const isOpen = useValue(api.isOpen);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const toggleMenu = useCallback(() => {
    if (isOpen) api.closeMenu();
    else api.openMenu();
  }, [api, isOpen]);

  // Two `document` listeners, so they belong here — attached only while open, the
  // `ThemeSelector` shape. Escape returns focus to the trigger, which is where the user
  // left it; a click on the trigger itself is excluded so the toggle is not closed twice.
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleClick = (e: MouseEvent) => {
      if (
        menuRef.current?.contains(e.target as Node) ||
        buttonRef.current?.contains(e.target as Node)
      )
        return;
      api.closeMenu();
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      api.closeMenu();
      buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [api, isOpen]);

  return useMemo(
    () => ({
      level,
      isDefault,
      canZoomIn,
      canZoomOut,
      resetShortcut,
      wheelHint,
      isOpen,

      buttonRef,
      menuRef,

      toggleMenu,
      onZoomIn: () => api.zoomIn(),
      onZoomOut: () => api.zoomOut(),
      onReset: () => api.reset(),
      onSelectLevel: (next: number) => api.setLevel(next)
    }),
    [api, level, isDefault, canZoomIn, canZoomOut, resetShortcut, wheelHint, isOpen, toggleMenu]
  );
}
