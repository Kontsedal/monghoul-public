// A detached window never loads `app.tsx`, so it installs the modal catalogs itself — otherwise
// its query tab could not open the export / schema / favorite modals. See `workspace/modals/install.tsx`.
import '@renderer/workspace/modals/install';
import { useRoot, useValue } from '@kontsedal/olas-react';
import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { tabIconFor } from '@renderer/components/tabs/tabIcons';
import type { DetachedApi } from '@renderer/detached.controller';
import { useCommandPalette } from '@renderer/features/commandPalette/useCommandPalette';
import { useZoom } from '@renderer/features/footer/components/zoom/useZoom';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { useIsFullscreen } from '@renderer/hooks/useIsFullscreen';
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { trpcClient } from '@renderer/platform/client';
import { pendingWritesService } from '@renderer/platform/services/pendingWrites';
import { currentWindow } from '@renderer/platform/tauriWindow';
import { Loader } from '@renderer/primitives/feedback/loader';
import { IS_MAC } from '@renderer/utils/platform';
import { readLogicalWindowBounds } from '@renderer/utils/windowBounds';
import { surfaceToolbarFor } from '@renderer/workspace/surfaces/surfacePresentation';
import { TabContent } from '@renderer/workspace/tabContent';
import { lazy, Suspense, useCallback, useEffect, useRef } from 'react';
import { MdSmartToy, MdCallMerge as MergeIcon } from 'react-icons/md';

/** Lazy, as in the main window: the palette's code loads with its first Ctrl+K. */
const CommandPalette = lazy(() =>
  import('@renderer/features/commandPalette').then((m) => ({ default: m.CommandPalette }))
);

interface DetachedWindowProps {
  tabId: string;
}

function DetachedWindow({ tabId }: DetachedWindowProps): React.JSX.Element {
  const events = useAppEvents();

  /**
   * Interface zoom. `setZoom` is per-webview and the main window's copy of this hook lives in
   * `useAppController.tsx`, which a detached window never loads — so without this call a user at
   * 125% detaches a tab and gets a window at 100% with no way to change it. Calling it here
   * applies the stored level as the window opens, registers the three zoom commands and the
   * ctrl+wheel gesture, and subscribes the window to a level changed elsewhere.
   */
  useZoom();

  // This window has its own minimal olas root (`detachedController`) that owns just this tab,
  // instead of the full app shell. The tab record, this window's sidecar id and the connection
  // list all come off that root — a React component cannot subscribe to a query itself — and the
  // list only paints the titlebar label.
  const root = useRoot<DetachedApi>();

  // The tab commands of the main window, for this window's one tab. Run
  // is this window's Run action; close closes the window, through the close guard below. The
  // panel and tab-strip commands have nothing to act on here.
  useCommand('editor.format', (e) => {
    if (e.repeat) return;
    events.editorFormatCode.emit({ tabId });
  });
  useCommand('query.execute', () => {
    void root.runs().execute(tabId);
  });
  // Stop and Explain, as the main window's.
  useCommand('query.stop', () => {
    root.runs().stop(tabId);
  });
  useCommand('query.explain', (e) => {
    if (e.repeat) return;
    if (root.record.peek()?.type === 'provider-query') {
      if (!root.runs().running.peek().has(tabId))
        void root.runs().execute(tabId, { explain: true });
    } else events.explainHotkey.emit({ tabId });
  });
  useCommand('query.runScript', (e) => {
    if (e.repeat || root.record.peek()?.type !== 'provider-query') return;
    if (!root.runs().running.peek().has(tabId)) void root.runs().execute(tabId, { script: true });
  });
  useCommand('query.reviewChanges', (e) => {
    const type = root.record.peek()?.type;
    if (e.repeat || (type !== 'provider-query' && type !== 'query')) return;
    events.reviewChangesHotkey.emit({ tabId });
  });
  useCommand('result.export', (e) => {
    if (e.repeat) return;
    events.exportResultHotkey.emit({ tabId });
  });
  useCommand('favorite.save', (e) => {
    if (e.repeat) return;
    events.saveFavoriteHotkey.emit({ tabId });
  });
  useCommand('tab.close', () => {
    void currentWindow().then((win) => win.close());
  });
  // Ctrl+K: this window's own palette child.
  const { open: paletteOpen, setOpen: setPaletteOpen } = useCommandPalette();
  const closePalette = useCallback(() => setPaletteOpen(false), [setPaletteOpen]);
  const tab = useValue(root.record);
  const detachedWindowId = useValue(root.detachedWindowId) ?? undefined;
  const windowClosed = useValue(root.windowClosed);
  const connections = useValue(root.connections);
  const summaries = useValue(root.profileSummaries);
  const isFullscreen = useIsFullscreen();
  const needsTrafficLightInset = IS_MAC && !isFullscreen;

  // This window subscribes to the sidecar's SSE stream for itself — its own webview, its own root,
  // its own cache. The stream is a root child (`data/serverPush/serverPush.controller.ts`); attaching in an
  // effect keeps the start point at mount.
  useEffect(() => {
    root.ensureServerPush();
  }, [root]);

  // Set when the sidecar closed this window's row already (a reattach, or a profile delete that
  // closed the tab), so the close handler sends no `window.close`.
  const sidecarClosedRef = useRef(false);

  // The sidecar closed this window's row: a profile delete closed its tab.
  useEffect(() => {
    if (!windowClosed) return;
    sidecarClosedRef.current = true;
    void currentWindow().then((win) => win.close());
  }, [windowClosed]);

  // When the detached window is closed (via OS/title bar), notify the sidecar.
  useEffect(() => {
    if (!detachedWindowId) return;
    let unlisten: (() => void) | undefined;

    (async () => {
      const win = await currentWindow();
      unlisten = await win.onCloseRequested(async (event) => {
        // The tab leaves only with its text saved: a failed save keeps
        // the window open, with a toast. A reattach saved it already, so this answers at once.
        if (!(await root.beforeClose())) {
          event.preventDefault();
          return;
        }
        // Land the debounced preference writes FIRST, and on both paths: this window owns a query
        // tab, so its table-column config and tree key-column width are pending here, and a
        // reattach destroys the webview exactly as a close does. The main window re-seeds the tab
        // from what was persisted, so flushing before either is what makes the two agree.
        await pendingWritesService.drain();
        // Skip the rest of the cleanup if this window was closed due to reattach (already handled)
        if (sidecarClosedRef.current) return;
        await trpcClient.window.close.mutate({ windowId: detachedWindowId });
      });
    })();

    return () => unlisten?.();
  }, [detachedWindowId, root]);

  // Persist window bounds on resize/move (debounced)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!detachedWindowId) return;
    const unlisteners: (() => void)[] = [];

    async function saveBounds() {
      const win = await currentWindow();
      // Shared with the main window's save. Writing `outerSize()` and `outerPosition()` straight
      // through is wrong: those are PHYSICAL pixels, while the restore (`new WebviewWindow(id,
      // {width, height, x, y})` in `app.controller.ts`) reads them as LOGICAL units — so on
      // any display with a scale factor above 1 a detached window reopens that many times too
      // large and that far down and to the right.
      const bounds = await readLogicalWindowBounds(win);
      if (!bounds) return;
      trpcClient.window.updateBounds.mutate({ windowId: detachedWindowId!, bounds });
    }

    function debouncedSave() {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(saveBounds, 500);
    }

    (async () => {
      const win = await currentWindow();
      unlisteners.push(await win.onResized(debouncedSave));
      unlisteners.push(await win.onMoved(debouncedSave));
    })();

    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      for (const u of unlisteners) u();
    };
  }, [detachedWindowId]);

  const getConnection = useCallback(
    (connectionId: string) => {
      return connections?.find((conn) => conn.id === connectionId);
    },
    [connections]
  );

  // The root saves the tab's text first; a failed save keeps the tab here.
  const handleReattach = useCallback(async () => {
    sidecarClosedRef.current = true;
    const closedWindowId = await root.reattach();
    if (closedWindowId) {
      // Close this detached window after reattaching
      (await currentWindow()).close();
    } else {
      sidecarClosedRef.current = false;
    }
  }, [root]);

  const stopDrag = useCallback((e: React.MouseEvent) => {
    e.nativeEvent.stopImmediatePropagation();
  }, []);

  if (!tab) {
    return (
      <div
        className="bp6-dark flex-1 min-h-0 flex items-center justify-center"
        style={{ backgroundColor: 'var(--color-background)' }}
      >
        <Loader size="large" message="Loading tab..." />
      </div>
    );
  }

  // The tab's connection, as the tab strip finds it: a MongoDB record first, then the profile
  // summaries, which hold a PostgreSQL profile and a profile that needs its password.
  const connectionId = 'connectionId' in tab ? tab.connectionId : undefined;
  const summary = connectionId ? summaries?.find((row) => row.id === connectionId) : undefined;
  const connection = connectionId
    ? (getConnection(connectionId) ??
      (summary ? { name: summary.name, color: summary.color ?? undefined } : undefined))
    : undefined;
  const connectionColor = connection?.color;
  // A connection the loaded lists do not have was deleted. Its name is the words of the query
  // tab's own bar; while a list loads, the title is the tab's own.
  const connectionName =
    connection?.name ||
    (connections !== undefined && summaries !== undefined ? 'Connection unavailable' : undefined);

  let title = tab.title;
  // A tab a newer version saved keeps its own title: it names no connection.
  if (tab.type === 'query' && !tab.payloadUnavailable && connectionName) {
    title = `${connectionName} • ${tab.dbName}`;
  }
  // A PostgreSQL draft names its connection and database the same way.
  if (tab.type === 'provider-query' && !tab.unavailable && connectionName) {
    title = `${connectionName} • ${tab.request.database}`;
  }
  const TypeIcon = tabIconFor(tab.type);

  // The surface's registered toolbar, as the main window's tab panel mounts.
  const Toolbar = surfaceToolbarFor(tab.type);

  return (
    <ErrorBoundary>
      <div
        className="bp6-dark flex-1 min-h-0 flex flex-col"
        style={{ backgroundColor: 'var(--color-background)' }}
      >
        {/* Titlebar drag region — matches macOS overlay height */}
        <div
          className="h-9 shrink-0 border-b select-none"
          style={{
            backgroundColor: 'var(--color-background-secondary)',
            borderColor: 'var(--color-border)'
          }}
          data-tauri-drag-region
        >
          <div
            className={`flex items-center gap-2 pr-3 h-full${needsTrafficLightInset ? ' pl-[80px]' : ' pl-3'}`}
          >
            {/* The tab strip's marks, so one tab wears one vocabulary in both windows. The
                glyph's SHAPE says what kind of tab it is and its COLOR says which connection it
                belongs to, so no dot stands beside it. A tab with no connection, or a connection
                with no color, takes `--color-foreground-tertiary`, as in the strip
                (`tabPanel.view.tsx`). 14px, the size of this bar's text and of Merge. */}
            <TypeIcon
              size={14}
              className="shrink-0"
              style={{ color: connectionColor ?? 'var(--color-foreground-tertiary)' }}
              aria-hidden="true"
              data-testid="detached-tab-icon"
            />
            {/* Where the tab came from, as the strip shows it (the neutral `MdSmartToy`). This
                titlebar is the only place the origin is shown once the tab leaves the strip. */}
            {'origin' in tab && tab.origin === 'mcp' && (
              <MdSmartToy
                size={14}
                className="shrink-0"
                style={{ color: 'var(--color-foreground-tertiary)' }}
                role="img"
                aria-label="Opened by an AI client over MCP"
                title="Opened by an AI client over MCP"
              />
            )}
            <span
              className="text-sm truncate flex-1"
              style={{ color: 'var(--color-foreground)' }}
              title={title}
              data-tauri-drag-region
            >
              {title}
            </span>
            {/* `stopDrag` sits on the button rather than on a wrapper around it: the wrapper
                existed only to keep the title bar's Tauri drag region from swallowing this
                mousedown, which is the button's own concern. */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleReattach}
                onMouseDown={stopDrag}
                title="Merge back to main window"
                aria-label="Merge back to main window"
                className="p-1 rounded transition-colors text-foreground-secondary hover:bg-background-tertiary hover:text-foreground"
              >
                <MergeIcon size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Toolbar for query tabs. It takes the `tabId` and reads the record itself. */}
        {Toolbar && <Toolbar tabId={tabId} className="app-no-drag" />}

        {/* Tab content. A `<main>` rather than a `div`: a detached window is its own
            document with its own accessibility tree, and this is the whole of its
            content, as the sidebar's `<nav>` and the status bar's `<footer>` are. */}
        <main className="flex-1 overflow-hidden">
          <TabContent tab={tab} isActive={true} />
        </main>
        {paletteOpen && (
          <Suspense fallback={null}>
            <CommandPalette open={paletteOpen} onClose={closePalette} />
          </Suspense>
        )}
      </div>
    </ErrorBoundary>
  );
}

export default DetachedWindow;
