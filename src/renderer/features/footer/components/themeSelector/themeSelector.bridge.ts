/**
 * Unwraps `themeSelectorController`'s signals into the plain-value controller and owns the
 * dropdown's React and DOM parts: the refs, the menu position, the click-outside and Escape
 * listeners, the hover handlers, and the `themes.getAll` read off the root's subscription.
 *
 * The palette configs can land after the menu paints, so `previewMap` must cross the memoised
 * view's boundary: `use(api.previewMap)` and its place in the `useMemo` list do that, and
 * `themeSelector.bridge.client.test.tsx` pins both. The view gets one controller object and
 * `api.getPreviewColors` reads the live signal, so wrapping it is defensive, unlike
 * `AppMenuDrawer`, whose child gets accessor functions as props.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useQuery, useValue } from '@kontsedal/olas-react';
import type { themeSelectorController } from '@renderer/features/footer/components/themeSelector/themeSelector.controller';
import {
  applyEditorHoverEnter,
  applyEditorHoverLeave,
  applyItemHoverEnter,
  applyItemHoverLeave
} from '@renderer/features/footer/components/themeSelector/themeSelector.helpers';
import { useThemeReads } from '@renderer/theme/useThemeReads';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ThemeSelectorController } from './themeSelector.view.types';

type Api = CtrlApi<typeof themeSelectorController>;

export function useThemeSelectorBridge(api: Api): ThemeSelectorController {
  const isOpen = useValue(api.isOpen);
  const isLoading = useValue(api.isLoading);
  const currentThemeId = useValue(api.currentThemeId);
  const currentThemeName = useValue(api.currentThemeName);
  const builtIn = useValue(api.builtIn);
  const custom = useValue(api.custom);
  const previewMap = useValue(api.previewMap);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState({ bottom: 0, right: 0 });

  // Full theme configs for the palette previews, off the root's `themes.getAll` subscription.
  // There is no `enabled: isOpen` gate: `ThemeProvider` keeps this same entry subscribed from app
  // start, so the data is already present when the menu opens — such a gate would only suppress a
  // duplicate observer, not a fetch.
  const themesQuery = useQuery(useThemeReads().all);

  useEffect(() => {
    api.themeConfigs.set(themesQuery.data);
  }, [api, themesQuery.data]);

  const toggleMenu = useCallback(() => {
    if (isOpen) {
      api.closeMenu();
      return;
    }
    // Position first, then open — one React batch.
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      setMenuPos({
        bottom: window.innerHeight - rect.top + 4,
        right: window.innerWidth - rect.right
      });
    }
    api.openMenu();
  }, [api, isOpen]);

  // Close on click outside / Escape. Two `document` listeners, so they belong here — attached only
  // while open.
  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        menuRef.current?.contains(e.target as Node) ||
        buttonRef.current?.contains(e.target as Node)
      )
        return;
      api.closeMenu();
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') api.closeMenu();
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
      isOpen,
      menuPos,
      isLoading,
      currentThemeId,
      currentThemeName,
      builtIn,
      custom,
      previewMap,

      buttonRef,
      menuRef,

      toggleMenu,
      handleThemeSelect: (themeId: string) => api.handleThemeSelect(themeId),
      handleOpenEditor: () => api.handleOpenEditor(),
      handleItemHoverEnter: (e, isActive) => applyItemHoverEnter(e.currentTarget, isActive),
      handleItemHoverLeave: (e, isActive) => applyItemHoverLeave(e.currentTarget, isActive),
      handleEditorHoverEnter: (e) => applyEditorHoverEnter(e.currentTarget),
      handleEditorHoverLeave: (e) => applyEditorHoverLeave(e.currentTarget),
      // Wrapped as a matter of style rather than reactivity. What makes the strips repaint is
      // `previewMap` moving through this `useMemo` — see the header.
      getPreviewColors: (themeId: string) => api.getPreviewColors(themeId)
    }),
    [
      api,
      isOpen,
      menuPos,
      isLoading,
      currentThemeId,
      currentThemeName,
      builtIn,
      custom,
      previewMap,
      toggleMenu
    ]
  );
}
