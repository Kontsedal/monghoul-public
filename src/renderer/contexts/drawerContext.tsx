/**
 * Drawer context: the docked side-drawer stack. Drawers push the layout rather than cover it, which
 * matters when the drawer (the theme editor) judges the workspace behind it. One at a time: opening
 * one closes the open one, because two 380px drawers and a sidebar would take most of a laptop
 * screen. The state is an array because callers read its length and `app.view.tsx`'s mount order
 * decides which renders; it holds at most one id.
 */

import type { DrawerId } from '@renderer/platform/viewTypes';
import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';

export type { DrawerId };

interface DrawerContextValue {
  /** Currently-open drawers, in open order. */
  openDrawers: DrawerId[];
  isOpen: (id: DrawerId) => boolean;
  openDrawer: (id: DrawerId) => void;
  closeDrawer: (id: DrawerId) => void;
  toggleDrawer: (id: DrawerId) => void;
}

const DrawerContext = createContext<DrawerContextValue>({
  openDrawers: [],
  isOpen: () => false,
  openDrawer: () => {},
  closeDrawer: () => {},
  toggleDrawer: () => {}
});

export function DrawerProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [openDrawers, setOpenDrawers] = useState<DrawerId[]>([]);

  // Replaces rather than appends: the new drawer closes the one before it.
  const openDrawer = useCallback((id: DrawerId) => setOpenDrawers([id]), []);
  const closeDrawer = useCallback(
    (id: DrawerId) => setOpenDrawers((prev) => prev.filter((d) => d !== id)),
    []
  );
  const toggleDrawer = useCallback(
    (id: DrawerId) => setOpenDrawers((prev) => (prev.includes(id) ? [] : [id])),
    []
  );
  const isOpen = useCallback((id: DrawerId) => openDrawers.includes(id), [openDrawers]);

  const value = useMemo(
    () => ({ openDrawers, isOpen, openDrawer, closeDrawer, toggleDrawer }),
    [openDrawers, isOpen, openDrawer, closeDrawer, toggleDrawer]
  );

  return <DrawerContext.Provider value={value}>{children}</DrawerContext.Provider>;
}

export function useDrawer(): DrawerContextValue {
  return useContext(DrawerContext);
}
