/**
 * Zoom's INPUT half, and nothing else: three `useCommand` registrations and two `window` listeners
 * — a DOM listener is not controller state. The level, the ladder, the `localStorage` write and the
 * `setZoom` call live in `features/footer/components/zoom/zoom.controller.ts`, where a second surface (the status bar's
 * zoom control) can read and write them.
 *
 * Called once per WINDOW: by the App bridge, and by `DetachedWindow`. It returns nothing; the level
 * is read off `ensureZoom()` by whoever needs to render it.
 */
import { useRoot } from '@kontsedal/olas-react';
import { ZOOM_KEY } from '@renderer/features/footer/components/zoom/zoom.constants';
import type { ZoomApi } from '@renderer/features/footer/components/zoom/zoom.controller';
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { useEffect, useState } from 'react';

/**
 * Structural, not `AppApi`. Both roots expose this accessor under the same name — the main
 * window's `appController` and a detached window's `detachedController` — and this hook does not
 * care which one built the tree it is under. Typed as `AppApi`, it would keep zoom out of a
 * detached window.
 */
interface ZoomRoot {
  ensureZoom: () => ZoomApi;
}

export function useZoom(): void {
  const root = useRoot<ZoomRoot>();
  // Constructing the child APPLIES the stored zoom, so this is also the startup apply.
  // `useState` rather than a bare call so the identity is stable.
  const [api] = useState(() => root.ensureZoom());

  // Keyboard zoom is dispatched through the keybinding system (rebindable).
  useCommand('view.zoomIn', api.zoomIn);
  useCommand('view.zoomOut', api.zoomOut);
  useCommand('view.zoomReset', api.reset);

  // Ctrl/Cmd+wheel → zoom in/out. Not a chord, so it stays a direct listener.
  useEffect(() => {
    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (e.deltaY < 0) api.zoomIn();
      else if (e.deltaY > 0) api.zoomOut();
    };

    window.addEventListener('wheel', handleWheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', handleWheel, true);
  }, [api]);

  /**
   * Follow a zoom change made in another window. Zoom is app-wide and every window writes the same
   * `localStorage` key; `storage` fires only in the other documents, so no writer guard is needed.
   * A sidecar round trip would need a schema change for a number already shared. If a platform's
   * webviews do not deliver `storage`, each window keeps its level until reopened.
   */
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== ZOOM_KEY || e.newValue === null) return;
      const next = Number.parseFloat(e.newValue);
      if (Number.isNaN(next)) return;
      api.adoptLevel(next);
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [api]);
}
