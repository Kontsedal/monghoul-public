import { confirmService } from '@renderer/platform/services';
import { pendingWritesService } from '@renderer/platform/services/pendingWrites';
import { openSessions, quitWithTransactionsText } from '@renderer/workspace/providers/openSessions';
import { useEffect } from 'react';

/**
 * Drain the pending-write registry when this window is asked to close. Closing destroys the webview
 * without unmounting React, so no dispose flush runs, and a drag followed by a quit inside the
 * debounce would lose the change. Tauri's `onCloseRequested` awaits its handler before it destroys
 * the window, so an awaited write completes; `drain()` is bounded by its own timeout. Outside Tauri
 * this is a no-op.
 *
 * Open transactions that wrote ask first: the close stops, and "Quit and roll back" closes again
 * with the question answered. The sidecar rolls back every open transaction at shutdown.
 */
export function useFlushOnClose(): void {
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    /** The user chose to quit with open transactions: the next close request passes. */
    let leaving = false;

    (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const window = getCurrentWindow();
        const stop = await window.onCloseRequested(async (event) => {
          const count = openSessions.wroteCount();
          if (count > 0 && !leaving) {
            event.preventDefault();
            const quit = await confirmService.ask({
              title: 'Open transactions',
              message: quitWithTransactionsText(count),
              confirmLabel: 'Quit and roll back',
              variant: 'danger'
            });
            if (!quit) return;
            leaving = true;
            await window.close();
            return;
          }
          await pendingWritesService.drain();
        });
        // The effect may have been cleaned up while the import was in flight.
        if (cancelled) stop();
        else unlisten = stop;
      } catch {
        // Not running inside Tauri.
      }
    })();

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
