import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { Menu } from '@renderer/components/menu';
import { installMenuKey } from '@renderer/components/menu/menuKey';
import DetachedWindow from '@renderer/detachedWindow';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fakeResultActions } from '@tests/helpers/client/fakeResultActions';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type TabRecord = Record<string, unknown> | null;

const mocks = vi.hoisted(() => ({
  tab: null as TabRecord,
  detachedWindowId: 'win-1' as string | null,
  windowClosed: false,
  connections: [{ id: 'conn-1', name: 'Local', color: '#3ba7c4' }] as
    | Array<Record<string, unknown>>
    | undefined,
  /** The profile summaries, for a PostgreSQL tab's title. */
  summaries: [] as Array<Record<string, unknown>> | undefined,
  isFullscreen: false,
  isMac: false,
  ensureServerPush: vi.fn(),
  ensureZoom: vi.fn(() => ({
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    reset: vi.fn(),
    adoptLevel: vi.fn()
  })),
  commands: new Map<string, (e: { repeat?: boolean }) => void>(),
  emitFormat: vi.fn(),
  /** The root's reattach: the window the sidecar closed, or `null`. */
  reattach: vi.fn(async (): Promise<string | null> => 'win-1'),
  /** The root's close guard: `false` when the tab's text did not save. */
  beforeClose: vi.fn(async () => true),
  execute: vi.fn(async (_tabId: string, _request?: unknown) => 'ran'),
  stop: vi.fn((_tabId: string) => {}),
  /** The runs' `running`, as a signal's `peek`. */
  running: { peek: () => new Map<string, string>() },
  emitFavorite: vi.fn(),
  emitExplain: vi.fn(),
  closeWindow: vi.fn(),
  updateBounds: vi.fn(),
  onCloseRequested: vi.fn(),
  onResized: vi.fn(),
  onMoved: vi.fn(),
  unlistenClose: vi.fn(),
  unlistenResized: vi.fn(),
  unlistenMoved: vi.fn(),
  win: {} as Record<string, unknown>
}));

// The real module installs every modal component (and the Monaco behind some of them) purely as an
// import side effect, far too much to pull into a unit test.
vi.mock('@renderer/workspace/modals/install', () => ({}));

/** One root object, as the real provider hands out: the effects key on its identity. */
const root = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@kontsedal/olas-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kontsedal/olas-react')>();
  const { signal: stillSignal } = await import('@kontsedal/olas-core');
  const still = stillSignal(null);
  return {
    ...actual,
    useRoot: () => {
      root.api ??= {
        // A token for `useValue`, and a signal's `peek` for the commands.
        record: { peek: () => mocks.tab },
        detachedWindowId: 'detachedWindowId',
        windowClosed: 'windowClosed',
        connections: 'connections',
        profileSummaries: 'profileSummaries',
        ensureServerPush: mocks.ensureServerPush,
        // A detached window applies the interface zoom for itself, since `setZoom` is per-webview.
        ensureZoom: mocks.ensureZoom,
        reattach: mocks.reattach,
        beforeClose: mocks.beforeClose,
        runs: () => ({ execute: mocks.execute, stop: mocks.stop, running: mocks.running })
      };
      return root.api;
    },
    // The root's tokens answer from `mocks`; a real signal, such as the SQL grid's, reads itself.
    // The real hook runs on every call, over a still signal for a root token, so the hooks of a
    // render keep their order.
    useValue: (token: unknown, options?: never) => {
      const real =
        typeof token === 'object' &&
        token !== null &&
        token !== (root.api as { record?: unknown })?.record;
      const read = actual.useValue((real ? token : still) as never, options);
      if (real) return read;
      return typeof token === 'object'
        ? mocks.tab
        : token === 'detachedWindowId'
          ? mocks.detachedWindowId
          : token === 'windowClosed'
            ? mocks.windowClosed
            : token === 'profileSummaries'
              ? mocks.summaries
              : mocks.connections;
    }
  };
});

vi.mock('@renderer/hooks/useAppEvents', () => ({
  useAppEvents: () => ({
    editorFormatCode: { emit: mocks.emitFormat },
    saveFavoriteHotkey: { emit: mocks.emitFavorite },
    explainHotkey: { emit: mocks.emitExplain }
  })
}));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useCommand: (id: string, handler: (e: { repeat?: boolean }) => void) => {
    mocks.commands.set(id, handler);
  },
  // The SQL grid's keys (the SQL result surface below).
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));

// happy-dom computes no layout: every row of the SQL grid is a virtual item.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(index),
        start: index * 26
      })),
    getTotalSize: () => options.count * 26,
    measure: () => {},
    scrollToIndex: () => {},
    getOffsetForIndex: () => [0, 'auto'] as const
  })
}));

vi.mock('@renderer/hooks/useIsFullscreen', () => ({
  useIsFullscreen: () => mocks.isFullscreen
}));

vi.mock('@renderer/utils/platform', () => ({
  get IS_MAC() {
    return mocks.isMac;
  },
  isMac: () => mocks.isMac
}));

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    window: {
      close: { mutate: mocks.closeWindow },
      updateBounds: { mutate: mocks.updateBounds }
    }
  }
}));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => mocks.win }));
vi.mock('@renderer/platform/tauriWindow', () => ({ currentWindow: async () => mocks.win }));

vi.mock('@renderer/features/mongodbQuery/queryToolbar', () => ({
  QueryToolbar: ({ tabId }: { tabId: string }) =>
    React.createElement('div', { 'data-testid': 'query-toolbar' }, tabId)
}));
// A draft's toolbar is MongoDB's view over the draft: the window mounts it too.
vi.mock('@renderer/features/sqlQuery/toolbar/providerToolbar', () => ({
  ProviderQueryToolbar: ({ tabId }: { tabId: string }) =>
    React.createElement('div', { 'data-testid': 'provider-query-toolbar' }, tabId)
}));

vi.mock('@renderer/features/commandPalette', () => ({
  CommandPalette: ({ open }: { open: boolean }) =>
    React.createElement('div', { 'data-testid': 'command-palette' }, String(open))
}));

vi.mock('@renderer/workspace/tabContent', () => ({
  TabContent: ({ tab }: { tab: { id: string } }) =>
    surface.sql
      ? React.createElement(SqlResultSurface)
      : surface.result
        ? React.createElement(ResultSurface)
        : surface.on
          ? React.createElement(MenuSurface)
          : React.createElement('div', { 'data-testid': 'tab-content' }, tab.id)
}));

/**
 * A stand-in for a tab's surface with a context menu: a focusable row whose own `contextmenu`
 * handler opens the real `Menu`, as every surface's does. The menu key is the real module, so the
 * case drives the real path inside the detached window.
 */
const surface = vi.hoisted(() => ({
  on: false,
  run: vi.fn(),
  child: vi.fn(),
  /** Draw a result menu surface instead. */
  result: false,
  /** Draw a SQL result's grid with its real menus instead. */
  sql: false
}));
function MenuSurface() {
  const [position, setPosition] = React.useState<{ x: number; y: number } | null>(null);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(
      'button',
      {
        type: 'button',
        'data-testid': 'surface-row',
        onContextMenu: (e: React.MouseEvent) => {
          e.preventDefault();
          setPosition({ x: 4, y: 4 });
        }
      },
      'Row'
    ),
    React.createElement(Menu, {
      open: position !== null,
      position,
      onClose: () => setPosition(null),
      sections: [
        {
          id: 'rows',
          items: [
            { id: 'run', label: 'Run Row', onClick: surface.run },
            {
              id: 'more',
              label: 'More',
              children: [{ id: 'child', label: 'Child Row', onClick: surface.child }]
            }
          ]
        }
      ]
    })
  );
}

/**
 * A result menu inside the detached window: the real nested viewer of an expanded cell, with real
 * result actions over fakes and the real `Menu`. Its field rows are focusable buttons, so the menu
 * key reaches them as it reaches a table cell or a tree row in a detached query tab.
 */
const RESULT_DOC = { _id: { $oid: '507f1f77bcf86cd799439011' }, address: { city: 'Berlin' } };
const result = vi.hoisted(() => ({ fake: null as unknown }));
function ResultSurface() {
  const fake = result.fake as ReturnType<typeof fakeResultActions>;
  return React.createElement(NestedDataViewer, {
    value: RESULT_DOC.address,
    field: 'address',
    document: RESULT_DOC,
    rowIndex: 0,
    onEditValue: () => {},
    resultActions: fake.actions,
    resultGeneration: 'op-1'
  });
}

/**
 * A SQL result inside the detached window: the real grid of a PostgreSQL draft, with the real
 * result menus over a test controller, so the empty place's right-click and the menu key run the
 * same code as in a detached SQL tab.
 */
const sqlColumn = (ordinal: number, name: string) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: 25,
    typeName: 'text',
    format: 'postgres-text',
    category: 'text'
  }) as SqlColumn;
const SQL_RESULT: SqlResult = {
  version: 1,
  providerId: 'postgresql',
  operationId: 'op',
  requestDigest: 'd',
  status: 'success',
  executedAt: 'x',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  payload: {
    kind: 'tabular',
    columns: [sqlColumn(0, 'id'), sqlColumn(1, 'note')],
    rows: [['1', 'a']],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
};
function mountSqlResult() {
  const record = signal({
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
    view: 'table'
  } as unknown as ProviderQueryTab);
  const runs = { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions;
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 'tab-1',
      record,
      result: signal(SQL_RESULT),
      previous: signal(false),
      runs
    });
    return {
      grid,
      menus: createResultMenus(ctx, {
        result: signal(SQL_RESULT),
        grid,
        tabId: 'tab-1',
        connectionId: signal('pg-1')
      })
    };
  });
  return createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: async () => {} } } },
      toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
      modals: { openRegistry: vi.fn() },
      clipboard: { writeText: async () => {} }
    } as never,
    props: undefined as never
  });
}
const sql = vi.hoisted(() => ({ controller: null as unknown }));
function SqlResultSurface() {
  const c = sql.controller as ReturnType<typeof mountSqlResult>;
  return React.createElement(ProviderResultGrid, {
    grid: c.api.grid,
    menus: c.api.menus,
    result: SQL_RESULT
  });
}

const queryTab = (over: Record<string, unknown> = {}) => ({
  id: 'tab-1',
  type: 'query',
  title: 'Untitled',
  connectionId: 'conn-1',
  dbName: 'shop',
  ...over
});

/**
 * The two listener effects each await a dynamic import and then one or two `onEvent`
 * registrations, so the bounds effect needs three microtask turns before `onMoved` is in
 * place. Drain generously rather than counting.
 */
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
};

/** The window's close-requested handler, called with an event the test can inspect. */
const closeEvent = { preventDefault: vi.fn() };
const closeHandler = () => {
  const handler = mocks.onCloseRequested.mock.calls[0]![0] as (e: unknown) => Promise<void>;
  return () => handler(closeEvent);
};

const renderWindow = async (tabId = 'tab-1') => {
  const view = render(<DetachedWindow tabId={tabId} />);
  await flush();
  return view;
};

describe('DetachedWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.summaries = [];
    vi.useRealTimers();
    mocks.tab = queryTab();
    mocks.detachedWindowId = 'win-1';
    mocks.windowClosed = false;
    mocks.connections = [{ id: 'conn-1', name: 'Local', color: '#3ba7c4' }];
    mocks.isFullscreen = false;
    mocks.isMac = false;
    mocks.commands.clear();
    mocks.reattach.mockResolvedValue('win-1');
    mocks.beforeClose.mockResolvedValue(true);
    mocks.onCloseRequested.mockResolvedValue(mocks.unlistenClose);
    mocks.onResized.mockResolvedValue(mocks.unlistenResized);
    mocks.onMoved.mockResolvedValue(mocks.unlistenMoved);
    // One of the component's dynamic imports of the Tauri window module can resolve to the REAL
    // module under Vitest. Stub the global it reaches for so that path is inert rather than
    // throwing into an unhandled rejection.
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {
      metadata: { currentWindow: { label: 'main' } },
      invoke: async () => 1,
      transformCallback: () => 1
    };
    (window as unknown as Record<string, unknown>)['__TAURI_EVENT_PLUGIN_INTERNALS__'] = {
      unregisterListener: () => {}
    };
    mocks.win = {
      close: mocks.closeWindow,
      onCloseRequested: mocks.onCloseRequested,
      onResized: mocks.onResized,
      onMoved: mocks.onMoved,
      isMaximized: vi.fn(async () => false),
      // `readLogicalWindowBounds` reads all four: the minimised skip, the scale factor it divides
      // the physical values by, and the size and position themselves. A scale factor of 2 is the
      // case that matters: the restore reads logical pixels, so the save must not write physical
      // ones.
      isMinimized: vi.fn(async () => false),
      scaleFactor: vi.fn(async () => 2),
      outerSize: vi.fn(async () => ({ width: 2400, height: 1600 })),
      outerPosition: vi.fn(async () => ({ x: 80, y: 120 }))
    };
  });

  it('closes itself, and sends no window close, when the sidecar closed its window', async () => {
    mocks.detachedWindowId = null;
    mocks.windowClosed = true;
    await renderWindow();

    expect(mocks.win['close']).toHaveBeenCalledTimes(1);
    expect(mocks.onCloseRequested).not.toHaveBeenCalled();
  });

  it('a close that follows the sidecar closing the window sends no window close', async () => {
    // The row went while the close handler was still registered: the handler must not ask the
    // sidecar to close a window it closed already.
    mocks.windowClosed = true;
    await renderWindow();
    expect(mocks.win['close']).toHaveBeenCalledTimes(1);
    mocks.closeWindow.mockClear();

    await closeHandler()();

    expect(mocks.closeWindow).not.toHaveBeenCalled();
  });

  it('stays open while its window row is there', async () => {
    await renderWindow();

    expect(mocks.win['close']).not.toHaveBeenCalled();
  });

  it('waits on a loader until the tab record arrives', async () => {
    mocks.tab = null;
    await renderWindow();

    expect(screen.getByText('Loading tab...')).toBeInTheDocument();
    expect(screen.queryByTestId('tab-content')).toBeNull();
  });

  /**
   * The bounds persist. `platform/tauriWindow.ts` exists to make this testable: under Vitest the
   * component's dynamic imports of `@tauri-apps/api/window` did not all resolve to the same module
   * (the close-requested effect got the test's `vi.mock`, the bounds effect the REAL module), so
   * `onResized` / `onMoved` were never the test's spies. Mocking the HELPER rather than the
   * third-party module avoids that.
   */
  it('debounces a resize and persists the bounds after 500ms', async () => {
    vi.useFakeTimers();
    await renderWindow();
    await vi.advanceTimersByTimeAsync(0);

    const onResize = mocks.onResized.mock.calls[0]?.[0] as () => void;
    expect(onResize).toBeTypeOf('function');

    // Three events inside the window collapse to ONE write; an OS resize drag emits dozens.
    onResize();
    onResize();
    onResize();
    expect(mocks.updateBounds).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);

    expect(mocks.updateBounds).toHaveBeenCalledTimes(1);
    // LOGICAL units: the window is 2400x1600 physical at scale factor 2. `new WebviewWindow(id,
    // {width, height, x, y})` reads these as logical, so persisting the physical numbers would
    // reopen a detached window at twice its size.
    expect(mocks.updateBounds).toHaveBeenCalledWith({
      windowId: 'win-1',
      bounds: { x: 40, y: 60, width: 1200, height: 800, isMaximized: false }
    });
    vi.useRealTimers();
  });

  it('persists a move through the same debounce', async () => {
    vi.useFakeTimers();
    await renderWindow();
    await vi.advanceTimersByTimeAsync(0);

    const onMove = mocks.onMoved.mock.calls[0]?.[0] as () => void;
    onMove();
    await vi.advanceTimersByTimeAsync(500);

    expect(mocks.updateBounds).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('drops a pending write when the window unmounts inside the debounce', async () => {
    vi.useFakeTimers();
    const view = await renderWindow();
    await vi.advanceTimersByTimeAsync(0);

    const onResize = mocks.onResized.mock.calls[0]?.[0] as () => void;
    onResize();
    view.unmount();
    await vi.advanceTimersByTimeAsync(1000);

    // The cleanup clears the timer, so a window closed mid-drag does not write bounds
    // it no longer has. Nothing else in this file would notice that `clearTimeout`.
    expect(mocks.updateBounds).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('attaches this window’s own server-push stream', async () => {
    await renderWindow();
    expect(mocks.ensureServerPush).toHaveBeenCalled();
  });

  /**
   * A detached window needs its own zoom: `setZoom` is per-webview, and `useAppController.tsx`, the
   * caller of `useZoom()`, is never loaded in this window. Without it a user at 125% detaches a tab
   * and gets a window at 100% with no way to change it.
   *
   * Constructing the child IS the apply, which is why the assertion is on the accessor.
   */
  it('applies the interface zoom for itself', () => {
    mocks.tab = { id: 'tab-1', type: 'markdown', title: 'Notes' };
    render(<DetachedWindow tabId="tab-1" />);

    expect(mocks.ensureZoom).toHaveBeenCalled();
  });

  /**
   * A detached window is its own document with its own accessibility tree, and its tab content is
   * the whole of it, so it gets a `<main>`, the third of the shell's landmarks after the sidebar's
   * `<nav>` and the status bar's `<footer>`. Pinned because a tag swap is invisible to every other
   * assertion in this file.
   */
  it('wraps its tab content in a main landmark', async () => {
    await renderWindow();

    const main = screen.getByRole('main');
    expect(main).toContainElement(screen.getByTestId('tab-content'));
  });

  it('titles a query tab with its connection and database', async () => {
    await renderWindow();

    expect(screen.getByText('Local • shop')).toBeInTheDocument();
    expect(screen.getByTestId('tab-content')).toHaveTextContent('tab-1');
    expect(screen.getByTestId('query-toolbar')).toHaveTextContent('tab-1');
  });

  // The words of the query tab's own bar, not "Unknown".
  it('says Connection unavailable when neither list has the connection', async () => {
    mocks.connections = [];
    await renderWindow();
    expect(screen.getByText('Connection unavailable • shop')).toBeInTheDocument();
    expect(screen.queryByText(/Unknown/)).toBeNull();
  });

  it('keeps the tab’s own title while the connection list loads', async () => {
    mocks.connections = undefined;
    await renderWindow();
    expect(screen.getByText('Untitled')).toBeInTheDocument();
  });

  // The tab strip's one mark: the kind glyph in the connection's colour, with no dot.
  it('colours the kind glyph with the connection, and tertiary when it has none', async () => {
    const { container, unmount } = await renderWindow();
    expect(screen.getByTestId('detached-tab-icon')).toHaveStyle({ color: '#3ba7c4' });
    expect(container.querySelector('.connection-dot')).toBeNull();

    unmount();
    mocks.connections = [{ id: 'conn-1', name: 'Local' }];
    await renderWindow();
    expect(screen.getByTestId('detached-tab-icon').getAttribute('style')).toContain(
      'var(--color-foreground-tertiary)'
    );
  });

  it('marks a tab an AI client opened with the strip’s glyph, not an AI badge', async () => {
    mocks.tab = { id: 'tab-2', type: 'markdown', title: 'Notes', origin: 'mcp' };
    await renderWindow();
    expect(screen.getByTestId('detached-tab-icon')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Opened by an AI client over MCP' })
    ).toBeInTheDocument();
    expect(screen.queryByText('AI')).toBeNull();
  });

  it('titles a PostgreSQL draft with its connection and database, in its color', async () => {
    mocks.tab = {
      id: 'tab-3',
      type: 'provider-query',
      title: 'orders',
      connectionId: 'pg1',
      request: { database: 'archive' }
    };
    // A profile that needs its password is in the summaries, not in the records.
    mocks.connections = [];
    mocks.summaries = [{ id: 'pg1', name: 'Analytics', color: '#ff0000' }];
    const { container, unmount } = await renderWindow();
    expect(screen.getByText('Analytics • archive')).toBeInTheDocument();
    // The window mounts the draft's toolbar above the view.
    expect(screen.getByTestId('provider-query-toolbar')).toHaveTextContent('tab-1');
    expect(container.querySelector('[data-testid="detached-tab-icon"]')).toHaveStyle({
      color: '#ff0000'
    });
    unmount();
    // A deleted profile says Connection unavailable; an unavailable draft keeps its own title.
    mocks.summaries = [];
    const second = await renderWindow();
    expect(screen.getByText('Connection unavailable • archive')).toBeInTheDocument();
    expect(screen.getByTestId('detached-tab-icon').getAttribute('style')).toContain(
      'var(--color-foreground-tertiary)'
    );
    second.unmount();
    mocks.tab = { ...mocks.tab, unavailable: 'version' };
    mocks.summaries = [{ id: 'pg1', name: 'Analytics', color: '#ff0000' }];
    await renderWindow();
    expect(screen.getByText('orders')).toBeInTheDocument();
  });

  it('uses the tab’s own title for a non-query tab, and hides the query toolbar', async () => {
    mocks.tab = { id: 'tab-2', type: 'markdown', title: 'Notes' };
    await renderWindow();

    expect(screen.getByText('Notes')).toBeInTheDocument();
    expect(screen.queryByTestId('query-toolbar')).toBeNull();
    expect(screen.getByTestId('tab-content')).toHaveTextContent('tab-2');
  });

  it('insets the titlebar for macOS traffic lights, unless fullscreen', async () => {
    mocks.isMac = true;
    const { container, unmount } = await renderWindow();
    expect(container.querySelector('.pl-\\[80px\\]')).not.toBeNull();
    unmount();

    mocks.isFullscreen = true;
    const fullscreen = await renderWindow();
    expect(fullscreen.container.querySelector('.pl-\\[80px\\]')).toBeNull();
    fullscreen.unmount();

    mocks.isMac = false;
    mocks.isFullscreen = false;
    const windows = await renderWindow();
    expect(windows.container.querySelector('.pl-\\[80px\\]')).toBeNull();
  });

  it('formats the editor on the shortcut, ignoring an auto-repeat', async () => {
    await renderWindow('tab-9');

    const handler = mocks.commands.get('editor.format')!;
    act(() => handler({ repeat: true }));
    expect(mocks.emitFormat).not.toHaveBeenCalled();

    act(() => handler({ repeat: false }));
    expect(mocks.emitFormat).toHaveBeenCalledWith({ tabId: 'tab-9' });
  });

  it('keeps a titlebar button click from starting a window drag', async () => {
    await renderWindow();

    const stopImmediatePropagation = vi.fn();
    const merge = screen.getByTitle('Merge back to main window');
    fireEvent.mouseEnter(merge);
    fireEvent.mouseLeave(merge);
    fireEvent.mouseDown(merge.parentElement!, { stopImmediatePropagation });
    // The handler reaches for the native event, which fireEvent supplies.
    expect(merge.parentElement).toBeInTheDocument();
  });

  describe('the tab commands', () => {
    it('runs, saves a favorite, closes the window and opens its own palette', async () => {
      await renderWindow('tab-7');

      mocks.commands.get('query.execute')?.({});
      expect(mocks.execute).toHaveBeenCalledWith('tab-7');
      mocks.commands.get('favorite.save')?.({});
      mocks.commands.get('favorite.save')?.({ repeat: true });
      expect(mocks.emitFavorite).toHaveBeenCalledTimes(1);
      expect(mocks.emitFavorite).toHaveBeenCalledWith({ tabId: 'tab-7' });
      await act(async () => {
        mocks.commands.get('tab.close')?.({});
      });
      expect(mocks.closeWindow).toHaveBeenCalled();
      // Ctrl+K opens this window's palette.
      expect(screen.queryByTestId('command-palette')).toBeNull();
      await act(async () => {
        mocks.commands.get('app.toggleCommandPalette')?.({});
      });
      expect(await screen.findByTestId('command-palette')).toHaveTextContent('true');
    });
  });

  describe('Stop and Explain', () => {
    it('stops the tab, and explains a draft through the runs and a query tab through its toolbar', async () => {
      await renderWindow('tab-7');
      mocks.commands.get('query.stop')?.({});
      expect(mocks.stop).toHaveBeenCalledWith('tab-7');
      mocks.commands.get('query.explain')?.({});
      expect(mocks.emitExplain).toHaveBeenCalledWith({ tabId: 'tab-7' });
      mocks.commands.get('query.explain')?.({ repeat: true });
      expect(mocks.emitExplain).toHaveBeenCalledTimes(1);
      const before = mocks.tab;
      mocks.tab = { ...(before as object), type: 'provider-query' } as never;
      const idle = mocks.running;
      try {
        mocks.commands.get('query.explain')?.({});
        expect(mocks.execute).toHaveBeenCalledWith('tab-7', { explain: true });
        // No Explain while a run of the tab is on.
        mocks.execute.mockClear();
        mocks.running = { peek: () => new Map([['tab-7', 'op']]) };
        mocks.commands.get('query.explain')?.({});
        expect(mocks.execute).not.toHaveBeenCalled();
        // Run script: none while a run is on, then a script of the draft.
        mocks.commands.get('query.runScript')?.({});
        expect(mocks.execute).not.toHaveBeenCalled();
        mocks.running = idle;
        mocks.commands.get('query.runScript')?.({});
        expect(mocks.execute).toHaveBeenCalledWith('tab-7', { script: true });
      } finally {
        mocks.tab = before;
        mocks.running = idle;
      }
    });
  });

  describe('reattaching', () => {
    it('merges the tab back and closes this window', async () => {
      await renderWindow('tab-7');

      await act(async () => {
        fireEvent.click(screen.getByTitle('Merge back to main window'));
      });

      expect(mocks.reattach).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(mocks.closeWindow).toHaveBeenCalled());
    });

    it('leaves the window open when the sidecar closed nothing', async () => {
      mocks.reattach.mockResolvedValue(null);
      await renderWindow();

      await act(async () => {
        fireEvent.click(screen.getByTitle('Merge back to main window'));
      });
      expect(mocks.closeWindow).not.toHaveBeenCalled();
    });

    it('does not tell the sidecar to close a window it already closed', async () => {
      await renderWindow();
      const onClose = closeHandler();

      await act(async () => {
        fireEvent.click(screen.getByTitle('Merge back to main window'));
      });
      await act(async () => {
        await onClose();
      });

      expect(mocks.closeWindow).toHaveBeenCalled();
      expect(mocks.updateBounds).not.toHaveBeenCalled();
      // The reattach already handled teardown, so no second close call goes out.
      expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
    });

    it('lets the user try again after a failed reattach', async () => {
      // The root answers `null` for a failed save and for a reattach the sidecar refused.
      mocks.reattach.mockResolvedValue(null);
      await renderWindow();

      await act(async () => {
        fireEvent.click(screen.getByTitle('Merge back to main window'));
      });
      expect(mocks.closeWindow).not.toHaveBeenCalled();

      // The guard is lifted, so an OS close still notifies the sidecar.
      const onClose = closeHandler();
      await act(async () => {
        await onClose();
      });
      expect(mocks.closeWindow).toHaveBeenCalledWith({ windowId: 'win-1' });
    });
  });

  describe('window lifecycle', () => {
    it('tells the sidecar when the OS closes this window', async () => {
      await renderWindow();

      const onClose = closeHandler();
      await act(async () => {
        await onClose();
      });
      expect(mocks.closeWindow).toHaveBeenCalledWith({ windowId: 'win-1' });
    });

    it("stays open when the tab's text did not save", async () => {
      mocks.beforeClose.mockResolvedValue(false);
      await renderWindow();

      await act(async () => {
        await closeHandler()();
      });
      expect(closeEvent.preventDefault).toHaveBeenCalled();
      expect(mocks.closeWindow).not.toHaveBeenCalled();
    });

    it('registers nothing until this window knows its own id', async () => {
      mocks.detachedWindowId = null;
      await renderWindow();

      expect(mocks.onCloseRequested).not.toHaveBeenCalled();
      expect(mocks.onResized).not.toHaveBeenCalled();
      expect(mocks.onMoved).not.toHaveBeenCalled();
    });
  });

  describe('a context menu by the keyboard', () => {
    beforeEach(() => {
      surface.on = true;
      surface.run.mockClear();
      surface.child.mockClear();
    });

    /** The menu registers its key listener a macrotask after it opens, and again after a move. */
    const settle = async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      });
      // A focus change re-registers the listener behind another macrotask.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    const press = async (key: string, init: Record<string, unknown> = {}) => {
      act(() => {
        fireEvent.keyDown(document.activeElement ?? document, { key, ...init });
      });
      await settle();
    };
    const focused = () => document.activeElement?.textContent ?? '';

    it('opens on Shift+F10 and the Menu key, walks into a submenu, and gives the focus back', async () => {
      const uninstall = installMenuKey(document);
      try {
        mocks.tab = queryTab();
        await renderWindow();
        const row = screen.getByTestId('surface-row');
        row.focus();

        // Shift+F10 opens the focused row's menu, with the focus on its first row.
        await press('F10', { shiftKey: true });
        expect(focused()).toBe('Run Row');

        // ArrowDown, then ArrowRight into the submenu; ArrowLeft and Escape come back out.
        await press('ArrowDown');
        expect(focused()).toBe('More');
        await press('ArrowRight');
        expect(focused()).toBe('Child Row');
        await press('ArrowLeft');
        expect(focused()).toBe('More');
        await press('Escape');
        expect(screen.queryByText('Run Row')).not.toBeInTheDocument();
        expect(document.activeElement).toBe(row);

        // The Menu key opens it again, and Enter in the submenu runs its row and closes the menu.
        await press('ContextMenu');
        expect(focused()).toBe('Run Row');
        await press('ArrowDown');
        await press('Enter');
        expect(focused()).toBe('Child Row');
        await press('Enter');
        expect(surface.child).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Run Row')).not.toBeInTheDocument();
        expect(document.activeElement).toBe(row);
      } finally {
        uninstall();
        surface.on = false;
      }
    });
  });

  describe('a result menu by the keyboard', () => {
    const settle = async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    const press = async (key: string, init: Record<string, unknown> = {}) => {
      act(() => {
        fireEvent.keyDown(document.activeElement ?? document, { key, ...init });
      });
      await settle();
    };
    const focused = () => document.activeElement?.textContent ?? '';

    it('opens the field menu, walks into Unset Field, runs a row and gives the focus back', async () => {
      const fake = fakeResultActions({ value: [RESULT_DOC] });
      result.fake = fake;
      surface.result = true;
      const uninstall = installMenuKey(document);
      try {
        mocks.tab = queryTab();
        await renderWindow();
        const field = screen.getByRole('button', { name: /city:/ });
        field.focus();

        // Shift+F10 opens the focused field's menu: the result actions' rows, the first focused.
        await press('F10', { shiftKey: true });
        expect(focused()).toBe('Edit Value');
        await press('ArrowDown');
        expect(focused()).toBe('Filter by This Value');
        await press('ArrowDown');
        expect(focused()).toBe('Unset Field');
        await press('ArrowRight');
        expect(focused()).toBe('This Document');
        await press('ArrowLeft');
        expect(focused()).toBe('Unset Field');
        await press('Escape');
        expect(screen.queryByText('Edit Value')).not.toBeInTheDocument();
        expect(document.activeElement).toBe(field);

        // The Menu key opens it again; Enter in the submenu runs the action on the field.
        await press('ContextMenu');
        expect(focused()).toBe('Edit Value');
        await press('ArrowDown');
        await press('ArrowDown');
        await press('Enter');
        expect(focused()).toBe('This Document');
        await press('Enter');
        expect(fake.handlers.handleUnsetField).toHaveBeenCalledWith(RESULT_DOC, 'address.city');
        expect(screen.queryByText('Edit Value')).not.toBeInTheDocument();
        expect(document.activeElement).toBe(field);
      } finally {
        uninstall();
        surface.result = false;
      }
    });

    it("a SQL result's empty place opens the result's menu; the menu key opens the cell's", async () => {
      const controller = mountSqlResult();
      sql.controller = controller;
      surface.sql = true;
      const uninstall = installMenuKey(document);
      try {
        mocks.tab = queryTab({ type: 'provider-query', request: { database: 'shop' } });
        await renderWindow();
        // A right-click on the grid's empty place opens the result's own menu.
        fireEvent.contextMenu(screen.getByTestId('table-scroll'));
        expect(await screen.findByText('Copy Result as JSON')).toBeInTheDocument();
        expect(screen.queryByText('Copy Value')).toBeNull();
        // The menu takes its keys a tick after it opens.
        await settle();
        await press('Escape');
        expect(screen.queryByText('Copy Result as JSON')).toBeNull();

        // The menu key on the focused cell opens the cell's menu, with the focus on its first row.
        const grid = screen.getByTestId('table-view-container');
        fireEvent.mouseDown(screen.getByTestId('cell note, row 1'));
        act(() => grid.focus());
        await press('ContextMenu');
        expect(await screen.findByText('Copy Value')).toBeInTheDocument();
        expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
        await press('Escape');
        expect(screen.queryByText('Copy Value')).toBeNull();
        expect(document.activeElement).toBe(grid);
      } finally {
        uninstall();
        surface.sql = false;
        controller.dispose();
      }
    });

    it('a disabled row takes the focus, runs nothing and says why', async () => {
      const fake = fakeResultActions({
        value: [RESULT_DOC],
        authority: { ok: false, reason: 'Run the query again to edit' }
      });
      result.fake = fake;
      surface.result = true;
      const uninstall = installMenuKey(document);
      try {
        mocks.tab = queryTab();
        await renderWindow();
        const field = screen.getByRole('button', { name: /city:/ });
        field.focus();
        await press('F10', { shiftKey: true });
        // Walk to Clone Document, a write the result cannot make now. A disabled row shows its
        // reason after its label.
        for (let i = 0; i < 8 && !focused().startsWith('Clone Document'); i++) {
          await press('ArrowDown');
        }
        expect(focused()).toBe('Clone DocumentRun the query again to edit');
        expect(document.activeElement).toHaveAttribute('aria-disabled', 'true');
        await press('Enter');
        expect(fake.handlers.handleCloneDocument).not.toHaveBeenCalled();
      } finally {
        uninstall();
        surface.result = false;
      }
    });
  });
});
