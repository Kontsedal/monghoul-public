import { trpcClient } from '@renderer/platform/client';
import { pendingWritesService } from '@renderer/platform/services/pendingWrites';
import { readLogicalWindowBounds } from '@renderer/utils/windowBounds';
import type { WindowBounds } from '@shared/types';
import { useEffect, useRef } from 'react';

/**
 * Persists and restores main window bounds (position, size, maximized state).
 *
 * Restore happens once after the uiState query has resolved. The save listener
 * is only installed AFTER the restore attempt completes — this prevents the
 * initial burst of OS resize/move events during app startup from overwriting
 * the stored bounds with the default window size.
 */
export function useWindowBounds(savedBounds: WindowBounds | undefined, queryReady: boolean): void {
  // Capture the latest savedBounds in a ref so the init effect can read it
  // without re-running when it changes.
  const boundsRef = useRef(savedBounds);
  boundsRef.current = savedBounds;

  useEffect(() => {
    if (!queryReady) return;

    let cancelled = false;
    const unlisteners: (() => void)[] = [];
    let saveTimeout: ReturnType<typeof setTimeout> | null = null;
    let lastSavedKey = '';

    (async () => {
      const { getCurrentWindow, LogicalSize, LogicalPosition } = await import(
        '@tauri-apps/api/window'
      );
      const win = getCurrentWindow();

      const bounds = boundsRef.current;

      // 1. Restore saved bounds (if we have any and they look sane).
      if (bounds && bounds.width >= 200 && bounds.height >= 150) {
        try {
          const { availWidth, availHeight } = window.screen;
          // Be generous — allow positions on secondary displays. Only reject
          // bounds that are clearly, absurdly off-screen in every direction.
          const looksOffscreen =
            bounds.x + bounds.width < 100 ||
            bounds.x > availWidth * 3 ||
            bounds.y > availHeight * 3 ||
            bounds.y < -200;

          if (bounds.isMaximized) {
            if (!looksOffscreen) {
              await win.setSize(new LogicalSize(bounds.width, bounds.height));
              await win.setPosition(new LogicalPosition(bounds.x, bounds.y));
            }
            await win.maximize();
          } else if (!looksOffscreen) {
            await win.setSize(new LogicalSize(bounds.width, bounds.height));
            await win.setPosition(new LogicalPosition(bounds.x, bounds.y));
          } else {
            await win.setSize(new LogicalSize(bounds.width, bounds.height));
            await win.center();
          }

          lastSavedKey = JSON.stringify(bounds);
        } catch {
          // Swallow — still install the save listener so future user actions persist.
        }
      }

      if (cancelled) return;

      // 2. Install save listener AFTER the restore attempt so the initial
      //    Tauri/OS resize events (and the setSize/setPosition calls above)
      //    don't clobber the stored bounds with the default window size.
      async function saveBounds() {
        try {
          // The read — including the minimised skip, the scale-factor division and the
          // absurd-size floor — is `readLogicalWindowBounds`, shared with the detached window's
          // save. What stays here is what is genuinely this window's: the dedupe against the
          // value the restore above wrote.
          const next = await readLogicalWindowBounds(win);
          if (!next) return;

          const key = JSON.stringify(next);
          if (key === lastSavedKey) return;
          lastSavedKey = key;

          await trpcClient.uiState.updateMainWindowBounds.mutate({ bounds: next });
        } catch {
          // Window API unavailable or transient error — skip this save.
        }
      }

      function debouncedSave() {
        if (saveTimeout) clearTimeout(saveTimeout);
        saveTimeout = setTimeout(saveBounds, 500);
      }

      /**
       * A resize followed by a quit inside the 500ms would lose the bounds: closing a window does
       * not unmount React, so this effect's cleanup never runs either. The close path drains the
       * registry before the webview dies (`platform/services/pendingWrites.ts`).
       *
       * `saveBounds` itself is what gets registered, not a timer flush: it READS the window's
       * current bounds and dedupes against the last saved key, so calling it at close writes
       * exactly when something changed and nothing when it did not — no pending-state to track.
       */
      unlisteners.push(pendingWritesService.register(saveBounds));

      try {
        unlisteners.push(await win.onResized(debouncedSave));
        unlisteners.push(await win.onMoved(debouncedSave));
      } catch {
        // Not running inside Tauri (e.g. standalone Vite dev server).
      }
    })();

    return () => {
      cancelled = true;
      if (saveTimeout) clearTimeout(saveTimeout);
      for (const unlisten of unlisteners) unlisten();
    };
  }, [queryReady]);
}
