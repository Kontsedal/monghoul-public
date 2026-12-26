import { getShellQuery } from '@renderer/data/queries/workspace';
import { navigateTo, offersRow } from '@renderer/features/commandPalette/commandPalette.navigate';
import type {
  PaletteActionId,
  PaletteCandidate
} from '@renderer/features/commandPalette/commandPalette.types';
import { useGlobalCommands } from '@renderer/hooks/useGlobalCommands';
import { registerToastService } from '@renderer/platform/services';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  closedTabRow,
  commandRow,
  connectionRow,
  favoriteRow as favoriteCandidate,
  mongoCollectionRow,
  mongoDatabaseRow,
  openTabRow
} from '@tests/helpers/client/paletteRows';
import { testHarness } from '@tests/helpers/client/testing';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockToast,
  mockUpdateLastUsedMutate,
  mockWorkspaceTabs,
  mockConfirm,
  mockOpenModal,
  mockCloseAllModals,
  mockSetCommandPaletteOpen,
  mockCommandPaletteOpen,
  mockInstallUpdate,
  mockAddTabMutateAsync,
  mockCloseTabMutate,
  mockCloneTabMutate,
  mockRestoreTabMutate,
  mockListChildren,
  mockActivateTabMutate,
  mockExecuteMutate,
  mockAddMarkdownMutate,
  mockShellData,
  mockWorkspaceData,
  mockConnections,
  mockUiState,
  mockUpdateInfo,
  mockConnectionsFetches,
  mockVanillaSetSidebarVisible,
  mockVanillaUpdateSidebarWidth,
  mockVanillaUpdateLayoutSizes,
  mockTabGet,
  mockEditorCode
} = vi.hoisted(() => ({
  /** `tab.get`: the body the keyboard Run reads through `tabGetQuery.prefetch`. */
  mockTabGet: vi.fn(async () => undefined as unknown),
  /** What the editor buffer holds for a tab (`getEditorCode`). */
  mockEditorCode: { value: undefined as string | undefined },
  mockToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  mockUpdateLastUsedMutate: vi.fn(async () => undefined),
  /** The `workspace.get` tabs map the shared `openFavorite` scans for a linked tab. */
  mockWorkspaceTabs: { value: {} as Record<string, unknown> },
  mockConfirm: vi.fn().mockResolvedValue(true),
  mockOpenModal: vi.fn(),
  mockCloseAllModals: vi.fn(),
  mockSetCommandPaletteOpen: vi.fn(),
  mockCommandPaletteOpen: { value: false },
  mockInstallUpdate: vi.fn(),
  mockAddTabMutateAsync: vi.fn().mockResolvedValue({ id: 'new-tab' }),
  mockCloseTabMutate: vi.fn().mockResolvedValue({}),
  mockCloneTabMutate: vi.fn().mockResolvedValue({}),
  mockRestoreTabMutate: vi.fn().mockResolvedValue({}),
  /** `providerCatalog.listChildren`: the palette's two loads. */
  mockListChildren: vi.fn().mockResolvedValue({}),
  mockActivateTabMutate: vi.fn().mockResolvedValue({}),
  mockExecuteMutate: vi.fn().mockResolvedValue({}),
  mockAddMarkdownMutate: vi.fn().mockResolvedValue({ id: 'md-tab' }),
  mockConnectionsFetches: { count: 0 },
  // The vanilla client (`deps.trpc`) the root controller persists through.
  mockVanillaSetSidebarVisible: vi.fn().mockResolvedValue(undefined),
  mockVanillaUpdateSidebarWidth: vi.fn().mockResolvedValue(undefined),
  mockVanillaUpdateLayoutSizes: vi.fn().mockResolvedValue(undefined),
  mockShellData: {
    value: {
      panels: {
        'panel-1': { tabIds: ['tab-1'], name: 'Main' }
      },
      windows: [{ type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
      activePanelId: 'panel-1'
    } as any
  },
  mockWorkspaceData: {
    value: {
      panels: {
        'panel-1': { tabIds: ['tab-1'], name: 'Main' }
      },
      tabs: {
        'tab-1': {
          id: 'tab-1',
          type: 'query',
          code: 'db.test.find()',
          connectionId: 'conn-1',
          dbName: 'mydb',
          title: 'Test Tab',
          order: 0,
          active: true
        }
      },
      windows: [{ type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
      activePanelId: 'panel-1'
    } as any
  },
  mockConnections: {
    value: [
      { id: 'conn-1', name: 'Local', uri: 'mongodb://localhost:27017', databases: [] }
    ] as any[]
  },
  mockUiState: {
    value: {
      sidebarVisible: true,
      sidebarWidth: 20,
      mainWindowBounds: null,
      expandedTreeItems: [],
      collapsedSections: {}
    } as any
  },
  mockUpdateInfo: { value: null as any }
}));

vi.mock('@renderer/features/modals/prompts/confirmModal', () => ({
  useConfirm: () => mockConfirm
}));

vi.mock('@renderer/features/modals/system/connectionModal', () => ({
  ConnectionModal: (props: any) => React.createElement('div', props)
}));

vi.mock('@renderer/workspace/codeTemplates', () => ({
  codeTemplates: { getDefault: (col: string) => `db.collection("${col}").find()` }
}));

// The MODULE, not the barrel: `useAppController.tsx` imports the hook from its own file so the
// palette's view and `cmdk` stay behind `app.view.tsx`'s `lazy()` boundary. Mocking the barrel
// would leave the real hook in place, and it needs a `KeybindingProvider`.
vi.mock('@renderer/features/commandPalette/useCommandPalette', () => ({
  useCommandPalette: () => ({
    open: mockCommandPaletteOpen.value,
    setOpen: mockSetCommandPaletteOpen
  })
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({ closeAllModals: mockCloseAllModals, openModal: mockOpenModal })
}));

vi.mock('@renderer/features/tips', () => ({
  useTip: () => vi.fn()
}));

vi.mock('@renderer/components/toast', () => ({
  useToast: () => mockToast
}));

vi.mock('@renderer/hooks/useAutoUpdater', () => ({
  useAutoUpdater: () => ({
    updateInfo: mockUpdateInfo.value,
    installUpdate: mockInstallUpdate
  }),
  usePostUpdateChangelog: vi.fn()
}));

vi.mock('@renderer/hooks/useGlobalCommands', () => ({
  useGlobalCommands: vi.fn()
}));

vi.mock('@renderer/hooks/useWindowBounds', () => ({
  useWindowBounds: vi.fn()
}));

vi.mock('@renderer/features/footer/components/zoom/useZoom', () => ({
  useZoom: vi.fn()
}));

vi.mock('@renderer/hooks/usePlatformInsets', () => ({
  usePlatformInsets: () => ({ needsTrafficLightInset: false })
}));

vi.mock('@renderer/utils/writeProtection', () => ({
  checkWriteProtection: vi.fn().mockReturnValue([])
}));

vi.mock('@renderer/editor/codeStore', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEditorCode: () => mockEditorCode.value
}));

/**
 * The shared `addQueryTab` write formats the code before sending it. Prettier is a dynamic import
 * whose first call spans several ticks; stubbed to identity so the palette's two awaited opens
 * settle inside one `act`. Covered where it lives, in `data/writes/__tests__/tabs.client.test.ts`.
 */
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

/**
 * The palette's `openTab` branch focuses an OS window when the tab lives in a detached one, via a
 * DYNAMIC `import('@tauri-apps/api/webviewWindow')`. Mocked at the module so the branch is
 * reachable — without this the import throws under happy-dom and the case cannot distinguish
 * "focused the window" from "the import blew up".
 */
const mockSetFocus = vi.fn().mockResolvedValue(undefined);
const mockGetByLabel = vi.fn().mockResolvedValue({ setFocus: mockSetFocus });
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: { getByLabel: (label: string) => mockGetByLabel(label) }
}));

vi.mock('@renderer/utils/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

// The vanilla tRPC client `createAppRoot` injects as `deps.trpc`. The root controller
// (`app.controller.ts`) persists sidebar visibility, width and layout sizes through it, so
// the toggle-event and persistence tests must not reach for a real sidecar. Partial by design:
// construction never calls any of these; only a persist does.
vi.mock('@renderer/platform/client', async () => {
  const { fakeProfileRoutes } = await import('@tests/helpers/client/fakeProfiles');
  const profileRoutes = fakeProfileRoutes(() => mockConnections.value);
  const listProfiles = profileRoutes.list.query;
  return {
    trpcClient: {
      // The App bridge attaches `serverPushController`, so the root's SSE subscription is part of
      // this mock's surface. Handlers are captured and never fired here; the push cases live in
      // `serverPush.controller.client.test.ts`.
      system: {
        onTaskEvent: {
          subscribe: () => ({ unsubscribe: () => {} })
        }
      },
      uiState: {
        // The root subscribes `uiState.get` via `createQuery`, and the bridge reads
        // `app.uiState` / `app.isUiStateLoading` back off it (`sidebarWidth`, `mainWindowBounds`,
        // the seed, the loading gates). Feed `mockUiState`, the shape `uiState.get` returns.
        get: { query: async () => mockUiState.value },
        setSidebarVisible: { mutate: mockVanillaSetSidebarVisible },
        updateSidebarWidth: { mutate: mockVanillaUpdateSidebarWidth }
      },
      workspace: {
        updateLayoutSizes: { mutate: mockVanillaUpdateLayoutSizes },
        /**
         * The palette's favourite branch goes through the shared `openFavorite`, which reads
         * the full workspace to decide reuse-or-open. `mockWorkspaceTabs` lets a case put an
         * already-linked tab in it.
         */
        get: { query: async () => ({ tabs: mockWorkspaceTabs.value }) },
        // The root controller owns the structure via `createQuery(ctx, getShellQuery)`, whose
        // fetcher reaches this vanilla client. Feed it `mockShellData` so `app.shell` (read by the
        // bridge) matches what `workspace.getShell` returns.
        getShell: { query: async () => mockShellData.value }
      },
      // The root subscribes `profilesQuery` (`providerProfiles.list`). Every list call is counted, so
      // a re-read of the profiles after a palette load would show as a SECOND fetch.
      providerProfiles: {
        ...profileRoutes,
        list: {
          query: async (input?: unknown, options?: unknown) => {
            mockConnectionsFetches.count += 1;
            return listProfiles(input, options);
          }
        }
      },
      /**
       * The palette's two loads list through the catalog route with `refresh`: a database's
       * collections, and a connection's databases (`parent` null).
       */
      providerCatalog: { listChildren: { query: mockListChildren } },
      /**
       * The four tab-lifecycle writes reach the sidecar through this client
       * (`data/writes/tabs.ts`), driven by the hotkey handlers this bridge supplies to
       * `useGlobalCommands` and by the palette's `openTab` / `closedTab` rows.
       */
      tab: {
        // The palette's two "open it" branches call the shared write with this client; the spy
        // keeps its name, so the cases below read as "the palette created a tab".
        addQuery: { mutate: mockAddTabMutateAsync },
        addMarkdown: { mutate: mockAddMarkdownMutate },
        execute: { mutate: mockExecuteMutate },
        get: { query: mockTabGet },
        remove: { mutate: mockCloseTabMutate },
        restoreTab: { mutate: mockRestoreTabMutate },
        activate: { mutate: mockActivateTabMutate },
        clone: { mutate: mockCloneTabMutate }
      },
      // The palette's favourite branch records the use after opening the tab. It runs inside a
      // `try` whose `catch` toasts, so a missing mock would surface as a swallowed "failed to open"
      // message and the case would assert nothing about it.
      favoriteQueries: { updateLastUsed: { mutate: mockUpdateLastUsedMutate } },
      // The root subscribes to `snippets.getAll` via `createQuery` (the bridge reads
      // `app.getDefaultCode` off it).
      snippets: { getAll: { query: async () => [] } },
      // The root subscribes to the three `themes` reads via `createQuery`.
      themes: {
        getAll: { query: async () => [] },
        getActive: { query: async () => null },
        getActiveThemeId: { query: async () => null }
      }
    }
  };
});

import { useAppController } from '@renderer/useAppController';
import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';

/**
 * Mounts the controller and then DRAINS the root's in-flight queries inside `act`.
 *
 * `renderHook` returns the moment React commits, but the root subscribes to a dozen queries at
 * construction (`getShell`, `getWorkspace`, `connections.getAll`, `uiState`, `snippets`, the three
 * `themes` reads, …). Their mocked promises resolve after the test body has returned, so each
 * resolution would re-render the mounted hook outside `act` and warn.
 *
 * `waitForIdle()` loops until nothing is fetching, so a second wave (a query enabled only once its
 * predecessor resolved) is covered too, and it costs nothing on an idle tree.
 *
 * **Fake timers must be installed AFTER this returns, never before.** The drain awaits real
 * promises whose scheduling goes through `setTimeout`; a test that fakes the clock first deadlocks
 * here. `debounces sidebar width persistence` is the one case that needs them, and it calls
 * `vi.useFakeTimers()` on the line after this one.
 */
async function renderController() {
  // A fresh root per call keeps emitter state from leaking between tests, and
  // `events` is returned so a test can publish into the same bus the controller
  // subscribed to.
  const harness = testHarness();
  const rendered = renderHook(() => useAppController(), { wrapper: harness.wrapper });
  await act(async () => {
    await harness.root.waitForIdle();
  });
  lastRoot = harness.root;
  return { ...rendered, events: harness.events };
}

/** The root of the latest `renderController`, for the palette's navigation cases. */
let lastRoot: ReturnType<typeof testHarness>['root'] | null = null;

/**
 * Choose a palette row: the palette runs `navigateTo` itself, in either window, over the window's
 * deps. These cases build that env over the same mocked client and toast the App bridge cases use,
 * so `openFavorite` and the tab writes run as they do in the app.
 */
async function paletteNavigate(
  row: PaletteCandidate,
  action: PaletteActionId,
  detachedTabId: string | null = null
): Promise<void> {
  const root = lastRoot!;
  const { trpcClient } = await import('@renderer/platform/client');
  await navigateTo(
    {
      trpc: trpcClient as never,
      events: root.api.events,
      focusWindow: async (windowId) => {
        const win = await mockGetByLabel(windowId);
        await win?.setFocus();
      },
      openSqlObject: async () => null,
      openSqlDraft: async () => null,
      openDetails: () => {},
      openRedisKey: async () => null,
      detachedTabId,
      shell: () => root.api.shell.peek(),
      defaultCode: (collectionName) => root.api.getDefaultCode(collectionName)
    },
    row,
    action
  );
}

describe('App.controller', () => {
  /**
   * The shared writes in `data/writes/tabs.ts` toast through `toastService`, not the React
   * `useToast` this bridge holds. `ServiceBridge` normally joins the two, and it is not in this
   * render. Registering the same fake for both makes "how many messages did the user actually get"
   * answerable, which is the point of the double-toast case below.
   */
  let unregisterToast: (() => void) | undefined;
  afterEach(() => unregisterToast?.());

  beforeEach(() => {
    unregisterToast = registerToastService(mockToast);
    vi.clearAllMocks();
    // A plain counter, so `clearAllMocks` does not reach it.
    mockConnectionsFetches.count = 0;
    // Same reason: a plain holder. Empty means "no tab is linked to any favourite", so the
    // shared `openFavorite` takes its create branch unless a case says otherwise.
    mockWorkspaceTabs.value = {};
    // `vi.clearAllMocks()` clears calls but NOT implementations, so re-assert the
    // fake-store `getData` default (undefined) the re-seed test overrides.
    mockCommandPaletteOpen.value = false;
    mockUpdateInfo.value = null;
    mockShellData.value = {
      panels: { 'panel-1': { tabIds: ['tab-1'], name: 'Main' } },
      windows: [{ type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
      activePanelId: 'panel-1'
    };
    mockWorkspaceData.value = {
      panels: { 'panel-1': { tabIds: ['tab-1'], name: 'Main' } },
      tabs: {
        'tab-1': {
          id: 'tab-1',
          type: 'query',
          code: 'db.test.find()',
          connectionId: 'conn-1',
          dbName: 'mydb',
          title: 'Test Tab',
          order: 0,
          active: true
        }
      },
      windows: [{ type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
      activePanelId: 'panel-1'
    };
    mockConnections.value = [
      { id: 'conn-1', name: 'Local', uri: 'mongodb://localhost:27017', databases: [] }
    ];
    mockUiState.value = {
      sidebarVisible: true,
      sidebarWidth: 20,
      mainWindowBounds: null,
      expandedTreeItems: [],
      collapsedSections: {}
    };
  });

  describe('initial state', () => {
    it('reports not loading when all queries have data', async () => {
      const { result } = await renderController();
      // `isLoading` includes `isShellLoading` (the owned `getShellQuery`), which starts true for
      // the async fetch, so flush the resolved-promise fetch before asserting.
      await act(async () => {});
      expect(result.current.isLoading).toBe(false);
    });

    it('exposes sidebar visibility from persisted UI state', async () => {
      const { result } = await renderController();
      // The root seeds visibility from its OWN `uiState.get` read, which resolves async, so flush
      // before asserting.
      await act(async () => {});
      expect(result.current.isSidebarVisible).toBe(true);
    });

    it('seeds the sidebar hidden from a persisted false (the root seed effect)', async () => {
      // Gates the root's seed effect: without the seed the signal keeps its default `true`.
      mockUiState.value = { ...mockUiState.value, sidebarVisible: false };
      const { result } = await renderController();
      await act(async () => {});
      expect(result.current.isSidebarVisible).toBe(false);
    });

    it('exposes sidebar width from UI state', async () => {
      // A non-default width so this is a real gate (red if `sidebarWidth` stops reading
      // `app.uiState`). Resolves async off the root's `uiState.get` subscription.
      mockUiState.value = { ...mockUiState.value, sidebarWidth: 25 };
      const { result } = await renderController();
      await act(async () => {});
      expect(result.current.sidebarWidth).toBe(25);
    });

    it('detects hasConnections', async () => {
      const { result } = await renderController();
      // The connection list is the root's olas subscription, which resolves a microtask after
      // mount, so flush, as the `isLoading` / `sidebarVisible` cases do.
      await act(async () => {});
      expect(result.current.hasConnections).toBe(true);
    });

    it('hasConnections is false when no connections', async () => {
      mockConnections.value = [];
      const { result } = await renderController();
      expect(result.current.hasConnections).toBe(false);
    });

    it('hasConnections is true with only a SQLite profile', async () => {
      // `app.connections` holds MongoDB's records only, so the layout gate reads the summaries;
      // otherwise a SQLite-only user gets the get-started panel instead of the sidebar.
      mockConnections.value = [{ id: 'sqlite-1', name: 'Local', providerId: 'sqlite' }] as never;
      const { result } = await renderController();
      await act(async () => {});
      expect(result.current.hasConnections).toBe(true);
    });

    it('exposes panels and layout from the owned shell', async () => {
      // `panels`, `tabMeta`, `layout` and `activePanelId` are threaded straight off the olas
      // structure signal, which resolves asynchronously (the getShell fetch), so flush it before
      // asserting.
      const { result } = await renderController();
      await act(async () => {});
      expect(result.current.panels).not.toBeNull();
      expect(result.current.layout).toEqual({ type: 'panel', panelId: 'panel-1' });
    });

    it('exposes activePanelId', async () => {
      const { result } = await renderController();
      await act(async () => {});
      expect(result.current.activePanelId).toBe('panel-1');
    });

    it('exposes needsTrafficLightInset', async () => {
      const { result } = await renderController();
      expect(result.current.needsTrafficLightInset).toBe(false);
    });
  });

  describe('openAddConnectionModal', () => {
    /**
     * The handler is not on the hook's return — it is handed to `useGlobalCommands`, which is
     * where the hotkey and the command palette pick it up. Reading it off that call is what
     * makes this a test of the entry point those two actually use.
     */
    const addConnectionHandler = (): (() => void) => {
      const calls = vi.mocked(useGlobalCommands).mock.calls;
      return (calls.at(-1)![0] as { openAddConnectionModal: () => void }).openAddConnectionModal;
    };

    it('opens the add-connection modal', async () => {
      await renderController();

      act(() => {
        addConnectionHandler()();
      });

      expect(mockOpenModal).toHaveBeenCalledWith('add-connection', { mode: 'add' });
    });
  });

  describe('command palette', () => {
    it('exposes command palette open state', async () => {
      const { result } = await renderController();
      expect(result.current.commandPaletteOpen).toBe(false);
    });

    it('onCommandPaletteClose calls setOpen(false)', async () => {
      const { result } = await renderController();

      act(() => {
        result.current.onCommandPaletteClose();
      });

      expect(mockSetCommandPaletteOpen).toHaveBeenCalledWith(false);
    });
  });

  /**
   * Every row below carries `id` and `connectionName`. They are required on the palette's
   * `PaletteCandidate` and every real row has them, so a fixture that could not come out of the
   * palette does not compile.
   */
  describe('the palette navigation (navigateTo)', () => {
    it('activates an open tab in the main layout', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(
          openTabRow({
            id: 'row-openTab',
            connectionName: 'Local',
            connectionId: 'conn-1',
            tabId: 'tab-1'
          }),
          'primary'
        );
      });

      // One argument, no signal: `activateTabOptimistically` calls `tab.activate.mutate({ id })`
      // bare, unlike the wrapped mutations that thread an AbortSignal through.
      expect(mockActivateTabMutate).toHaveBeenCalledWith({ id: 'tab-1' });
      expect(mockGetByLabel).not.toHaveBeenCalled();
    });

    it('focuses the OS window instead when the tab is detached', async () => {
      // The shell is what decides: a `detached` window whose `tabId` matches means the tab is not
      // in the main layout at all, so activating it there would move nothing the user can see.
      mockShellData.value = {
        ...mockShellData.value,
        windows: [
          ...mockShellData.value.windows,
          { type: 'detached', id: 'win-detached-1', tabId: 'tab-1' }
        ]
      };
      await renderController();

      await act(async () => {
        await paletteNavigate(
          openTabRow({
            id: 'row-openTab',
            connectionName: 'Local',
            connectionId: 'conn-1',
            tabId: 'tab-1'
          }),
          'primary'
        );
      });

      expect(mockGetByLabel).toHaveBeenCalledWith('win-detached-1');
      expect(mockSetFocus).toHaveBeenCalled();
      // And it does NOT also activate in the main layout — doing both would steal the tab back.
      expect(mockActivateTabMutate).not.toHaveBeenCalled();
    });

    it('restores a closed tab', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(
          closedTabRow({
            id: 'row-closedTab',
            connectionName: 'Local',
            connectionId: 'conn-1',
            tabId: 'tab-closed-1'
          }),
          'primary'
        );
      });

      expect(mockRestoreTabMutate).toHaveBeenCalledWith({ tabId: 'tab-closed-1' });
    });

    /**
     * The palette carries the whole favourite row (`PaletteCandidate.favorite`) and opens it
     * through the SHARED `openFavorite`, the same implementation the sidebar's favourites section
     * calls. Building a query tab from `favoriteQueryCode` alone would break three things: a
     * markdown favourite would open as a query tab running its own prose, a favourite that already
     * has a tab would be duplicated, and every saved view setting would be dropped. One case each
     * below.
     */
    const favoriteRow = (over: Record<string, unknown> = {}) =>
      favoriteCandidate({
        id: 'row-favoriteQuery',
        connectionName: 'Local',
        connectionId: 'conn-1',
        dbName: 'mydb',
        label: 'All Tests',
        favorite: {
          id: 'fav-1',
          type: 'query',
          name: 'All Tests',
          code: 'db.test.find()',
          connectionId: 'conn-1',
          dbName: 'mydb',
          ...over
        } as never
      });

    it('opens a favorite query in a new tab', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(favoriteRow(), 'primary');
      });

      expect(mockAddTabMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-1',
          dbName: 'mydb',
          code: 'db.test.find()',
          title: 'All Tests',
          favoriteId: 'fav-1'
        })
      );
      expect(mockUpdateLastUsedMutate).toHaveBeenCalledWith({ id: 'fav-1' });
    });

    it('restores the saved view configuration, tree config included', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(
          favoriteRow({
            viewType: 'tree',
            treeConfig: { keyColWidth: 240 },
            tableConfig: { columnWidths: { name: 120 } },
            pinnedColumns: ['name'],
            readPreference: 'secondary',
            pageSize: 25
          }),
          'primary'
        );
      });

      expect(mockAddTabMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          viewType: 'tree',
          treeConfig: { keyColWidth: 240 },
          tableConfig: { columnWidths: { name: 120 } },
          pinnedColumns: ['name'],
          readPreference: 'secondary',
          pageSize: 25
        })
      );
    });

    it('opens a markdown favorite as a NOTE, not a query tab running its own prose', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(
          favoriteRow({ type: 'markdown', name: 'Notes', code: '# Hello', dbName: undefined }),
          'primary'
        );
      });

      expect(mockAddMarkdownMutate).toHaveBeenCalledWith({
        content: '# Hello',
        title: 'Notes',
        favoriteId: 'fav-1'
      });
      expect(mockAddTabMutateAsync).not.toHaveBeenCalled();
    });

    it('activates an already-open favorite tab rather than duplicating it', async () => {
      mockWorkspaceTabs.value = { 'tab-open': { id: 'tab-open', favoriteId: 'fav-1' } };
      await renderController();

      await act(async () => {
        await paletteNavigate(favoriteRow(), 'primary');
      });

      expect(mockActivateTabMutate).toHaveBeenCalledWith({ id: 'tab-open' });
      expect(mockAddTabMutateAsync).not.toHaveBeenCalled();
    });

    it('does not record the use when the tab could not be opened', async () => {
      mockAddTabMutateAsync.mockRejectedValueOnce(new Error('at limit'));
      await renderController();

      await act(async () => {
        await paletteNavigate(favoriteRow(), 'primary');
      });

      expect(mockUpdateLastUsedMutate).not.toHaveBeenCalled();
    });

    it('opens a collection in a new tab and reveals it in the sidebar', async () => {
      const { events } = await renderController();
      // The reveal is a typed event; collect the payload the sidebar's listener destructures.
      const revealed: Array<{ connectionId: string; dbName: string; collectionName: string }> = [];
      events.navigateToCollection.on((payload) => revealed.push(payload));

      await act(async () => {
        await paletteNavigate(
          mongoCollectionRow({
            id: 'row-collection',
            connectionName: 'Local',
            connectionId: 'conn-1',
            dbName: 'mydb',
            collectionName: 'users'
          }),
          'primary'
        );
      });

      expect(mockAddTabMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-1',
          dbName: 'mydb',
          // The tree's title for the same collection.
          title: 'Local:mydb:users'
        })
      );
      expect(revealed).toEqual([
        { connectionId: 'conn-1', dbName: 'mydb', collectionName: 'users' }
      ]);
    });

    it('does not reveal anything when the tab creation fails', async () => {
      // The emit sits after the awaited `addTab`, inside the try — a rejected create
      // must not move the sidebar's selection.
      mockAddTabMutateAsync.mockRejectedValueOnce(new Error('at limit'));
      const { events } = await renderController();
      const revealed: unknown[] = [];
      events.navigateToCollection.on((payload) => revealed.push(payload));

      await act(async () => {
        await paletteNavigate(
          mongoCollectionRow({
            id: 'row-collection',
            connectionName: 'Local',
            connectionId: 'conn-1',
            dbName: 'mydb',
            collectionName: 'users'
          }),
          'primary'
        );
      });

      expect(revealed).toEqual([]);
      // ONE message. `addQueryTab` toasts and rethrows, so this branch must not toast the same
      // failure again: two stacked messages for one thing that went wrong.
      expect(mockToast.error).toHaveBeenCalledTimes(1);
      expect(mockToast.error.mock.calls[0]?.[0]).toBe('Failed to create tab');
      expect(mockToast.error.mock.calls[0]?.[1]).toEqual({ detail: 'at limit' });
    });

    it('lets the shared write own the message when a favorite fails to open too', async () => {
      mockAddTabMutateAsync.mockRejectedValueOnce(new Error('at limit'));
      await renderController();

      await act(async () => {
        await paletteNavigate(favoriteRow(), 'primary');
      });

      expect(mockToast.error).toHaveBeenCalledTimes(1);
      expect(mockToast.error.mock.calls[0]?.[0]).toBe('Failed to create tab');
      expect(mockToast.error.mock.calls[0]?.[1]).toEqual({ detail: 'at limit' });
    });

    /**
     * Enter reveals, ⌘↵ refreshes. The refresh is the sidebar's `refreshList`, the call F5 and the
     * menu's Refresh make.
     */
    it('reveals a database without touching the network', async () => {
      const { events } = await renderController();
      const revealed: Array<{ connectionId: string; dbName: string }> = [];
      events.navigateToDatabase.on((payload) => revealed.push(payload));

      await act(async () => {
        await paletteNavigate(
          mongoDatabaseRow({
            id: 'row-database',
            connectionName: 'Local',
            connectionId: 'conn-1',
            dbName: 'mydb'
          }),
          'primary'
        );
      });

      expect(mockListChildren).not.toHaveBeenCalled();
      expect(revealed).toEqual([{ connectionId: 'conn-1', dbName: 'mydb' }]);
    });

    it('asks the sidebar to refresh and reveal a database on the modifier, and reads nothing itself', async () => {
      const { events } = await renderController();
      const revealed: unknown[] = [];
      events.navigateToDatabase.on((payload) => revealed.push(payload));
      const fetchesBefore = mockConnectionsFetches.count;

      await act(async () => {
        await paletteNavigate(
          mongoDatabaseRow({
            id: 'row-database',
            connectionName: 'Local',
            connectionId: 'conn-1',
            dbName: 'mydb'
          }),
          'secondary'
        );
      });

      // The sidebar's `refreshList` does the refresh, as F5 and the menu's Refresh do.
      expect(mockListChildren).not.toHaveBeenCalled();
      expect(mockConnectionsFetches.count).toBe(fetchesBefore);
      expect(revealed).toEqual([{ connectionId: 'conn-1', dbName: 'mydb', refresh: true }]);
    });

    it('reveals an unsynced database on Enter and loads nothing', async () => {
      // Enter reveals; Mod+Enter is the verb that loads the list, as the footer says.
      const { events } = await renderController();
      const revealed: unknown[] = [];
      events.navigateToDatabase.on((payload) => revealed.push(payload));

      await act(async () => {
        await paletteNavigate(
          mongoDatabaseRow({
            id: 'row-database',
            connectionName: 'Local',
            connectionId: 'conn-1',
            dbName: 'mydb',
            isUnsynced: true
          }),
          'primary'
        );
      });

      expect(mockListChildren).not.toHaveBeenCalled();
      expect(revealed).toEqual([{ connectionId: 'conn-1', dbName: 'mydb' }]);
      expect(mockToast.error).not.toHaveBeenCalled();
    });

    it('reveals a connection without touching the network', async () => {
      const { events } = await renderController();
      const revealed: Array<{ connectionId: string }> = [];
      events.navigateToConnection.on((payload) => revealed.push(payload));

      await act(async () => {
        await paletteNavigate(
          connectionRow({
            id: 'row-connection',
            connectionName: 'Local',
            connectionId: 'conn-1'
          }),
          'primary'
        );
      });

      expect(mockListChildren).not.toHaveBeenCalled();
      expect(revealed).toEqual([{ connectionId: 'conn-1' }]);
    });

    it('asks the sidebar to refresh and reveal a connection on the modifier, with no toast of its own', async () => {
      const { events } = await renderController();
      const revealed: unknown[] = [];
      events.navigateToConnection.on((payload) => revealed.push(payload));
      const fetchesBefore = mockConnectionsFetches.count;

      await act(async () => {
        await paletteNavigate(
          connectionRow({
            id: 'row-connection',
            connectionName: 'Local',
            connectionId: 'conn-1'
          }),
          'secondary'
        );
      });

      expect(mockListChildren).not.toHaveBeenCalled();
      expect(mockConnectionsFetches.count).toBe(fetchesBefore);
      // A success shows as the new list, as F5's does; a failure shows on the row.
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(revealed).toEqual([{ connectionId: 'conn-1', refresh: true }]);
    });

    it('in a detached window, an open tab is activated in the main window, which comes forward', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(
          openTabRow({
            id: 'row-openTab',
            connectionName: 'Local',
            connectionId: 'conn-1',
            tabId: 'tab-1'
          }),
          'primary',
          'tab-detached'
        );
      });

      expect(mockActivateTabMutate).toHaveBeenCalledWith({ id: 'tab-1' });
      expect(mockGetByLabel).toHaveBeenCalledWith('main');
    });

    it('in a detached window, a collection opens in the main window, which comes forward, and nothing is revealed', async () => {
      const { events } = await renderController();
      const revealed: unknown[] = [];
      events.navigateToCollection.on((payload) => revealed.push(payload));

      await act(async () => {
        await paletteNavigate(
          mongoCollectionRow({
            id: 'row-collection',
            connectionName: 'Local',
            connectionId: 'conn-1',
            dbName: 'mydb',
            collectionName: 'users'
          }),
          'primary',
          'tab-detached'
        );
      });

      expect(mockAddTabMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-1',
          dbName: 'mydb',
          title: 'Local:mydb:users'
        })
      );
      expect(mockGetByLabel).toHaveBeenCalledWith('main');
      expect(revealed).toEqual([]);
    });

    it('in a detached window, a closed tab and a favorite open in the main window, which comes forward', async () => {
      await renderController();

      await act(async () => {
        await paletteNavigate(
          closedTabRow({
            id: 'row-closedTab',
            connectionName: 'Local',
            connectionId: 'conn-1',
            tabId: 'tab-closed-1'
          }),
          'primary',
          'tab-detached'
        );
      });
      expect(mockRestoreTabMutate).toHaveBeenCalledWith({ tabId: 'tab-closed-1' });
      expect(mockGetByLabel).toHaveBeenCalledWith('main');

      mockGetByLabel.mockClear();
      await act(async () => {
        await paletteNavigate(favoriteRow(), 'primary', 'tab-detached');
      });
      expect(mockAddTabMutateAsync).toHaveBeenCalled();
      expect(mockGetByLabel).toHaveBeenCalledWith('main');
    });

    it('a detached window offers no database or connection row; the main window offers every row', () => {
      // One row per category: `offersRow` reads the category only.
      const BUILT: Record<PaletteCandidate['category'], () => PaletteCandidate> = {
        openTab: () => openTabRow(),
        closedTab: () => closedTabRow(),
        favoriteQuery: () => favoriteCandidate(),
        collection: () => mongoCollectionRow(),
        database: () => mongoDatabaseRow(),
        connection: () => connectionRow(),
        command: () => commandRow()
      };
      const row = (type: PaletteCandidate['category']) => BUILT[type]();
      const kinds: PaletteCandidate['category'][] = [
        'openTab',
        'closedTab',
        'favoriteQuery',
        'collection',
        'database',
        'connection',
        'command'
      ];
      expect(kinds.filter((k) => offersRow(row(k), 'tab-detached'))).toEqual([
        'openTab',
        'closedTab',
        'favoriteQuery',
        'collection',
        'command'
      ]);
      expect(kinds.every((k) => offersRow(row(k), null))).toBe(true);
    });
  });

  describe('layout changes', () => {
    it('onLayoutSizesChange persists panelIds and sizes through the root controller', async () => {
      const { result } = await renderController();

      await act(async () => {
        result.current.onLayoutSizesChange(['panel-1', 'panel-2'], [60, 40]);
      });

      // The persist flows through the root controller's olas mutation onto the vanilla client
      // (`deps.trpc`).
      expect(mockVanillaUpdateLayoutSizes).toHaveBeenCalledWith({
        panelIds: ['panel-1', 'panel-2'],
        sizes: [60, 40]
      });
    });
  });

  describe('sidebar layout', () => {
    it('provides onSidebarLayoutChange when sidebar is visible', async () => {
      const { result } = await renderController();
      expect(result.current.onSidebarLayoutChange).toBeDefined();
    });

    it('debounces sidebar width persistence', async () => {
      // Mount and drain on the REAL clock, then fake it. Faking first deadlocks the helper's
      // `waitForIdle()`; see its header. Nothing the drain does arms the 300ms debounce, so the
      // assertion below starts from "not yet persisted".
      const { result } = await renderController();
      vi.useFakeTimers();

      act(() => {
        result.current.onSidebarLayoutChange?.({ sidebar: 25 });
      });

      expect(mockVanillaUpdateSidebarWidth).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });

      expect(mockVanillaUpdateSidebarWidth).toHaveBeenCalledWith({ width: 25 });
      vi.useRealTimers();
    });
  });

  describe('update info', () => {
    it('returns null when no update available', async () => {
      const { result } = await renderController();
      expect(result.current.updateInfo).toBeNull();
    });

    it('exposes update info when available', async () => {
      mockUpdateInfo.value = { version: '2.0.0', manual: false, installing: false, error: null };
      const { result } = await renderController();
      expect(result.current.updateInfo).toEqual({
        version: '2.0.0',
        manual: false,
        installing: false,
        error: null
      });
    });

    it('exposes onInstallUpdate callback', async () => {
      const { result } = await renderController();

      act(() => {
        result.current.onInstallUpdate();
      });

      expect(mockInstallUpdate).toHaveBeenCalled();
    });
  });

  describe('sidebar toggle events', () => {
    it('toggles sidebar on sidebar-toggle event', async () => {
      const { result, events } = await renderController();

      // Initial state is true (from persisted uiState)
      expect(result.current.isSidebarVisible).toBe(true);

      act(() => {
        events.sidebarToggle.emit();
      });

      expect(result.current.isSidebarVisible).toBe(false);
    });

    it('shows sidebar on sidebar-show event', async () => {
      const { result, events } = await renderController();

      act(() => {
        events.sidebarHide.emit();
      });
      expect(result.current.isSidebarVisible).toBe(false);

      act(() => {
        events.sidebarShow.emit();
      });
      expect(result.current.isSidebarVisible).toBe(true);
    });

    it('hides sidebar on sidebar-hide event', async () => {
      const { result, events } = await renderController();

      act(() => {
        events.sidebarHide.emit();
      });

      expect(result.current.isSidebarVisible).toBe(false);
    });
  });

  describe('uiStateLoaded', () => {
    it('is true when uiState query has data and is not loading', async () => {
      const { result } = await renderController();
      // `uiStateLoaded` derives from `app.uiState` / `app.isUiStateLoading`, which the root
      // resolves async off its `uiState.get` subscription — flush first.
      await act(async () => {});
      expect(result.current.uiStateLoaded).toBe(true);
    });
  });

  describe('threads structure from the olas shell (fake store deleted)', () => {
    it('exposes panels + tabMeta from getShell, and re-derives them on invalidate', async () => {
      // `panels` and `tabMeta` are threaded straight to the view (via `AppView` →
      // `WorkspaceLayout`).
      mockShellData.value = {
        version: 1,
        activePanelId: 'panel-1',
        panels: { 'panel-1': { id: 'panel-1', tabIds: ['tab-1'] } },
        windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
        tabMeta: { 'tab-1': { type: 'query', title: 'Users', connectionId: 'c1' } }
      };

      const { result } = await renderController();
      await act(async () => {}); // flush the async getShell fetch

      expect(result.current.panels).toEqual({ 'panel-1': { id: 'panel-1', tabIds: ['tab-1'] } });
      expect(result.current.tabMeta).toEqual({
        'tab-1': { type: 'query', title: 'Users', connectionId: 'c1' }
      });
      expect(result.current.activePanelId).toBe('panel-1');

      // A coarse invalidate refetches getShell with a changed structure → re-derives.
      mockShellData.value = {
        ...mockShellData.value,
        panels: {
          'panel-1': { id: 'panel-1', tabIds: ['tab-1'] },
          'panel-2': { id: 'panel-2', tabIds: [] }
        }
      };
      await act(async () => {
        getShellQuery.invalidateAll();
      });

      expect(Object.keys(result.current.panels ?? {}).sort()).toEqual(['panel-1', 'panel-2']);
    });
  });

  describe('sidebarPanelRef', () => {
    it('provides a ref for the sidebar panel', async () => {
      const { result } = await renderController();
      expect(result.current.sidebarPanelRef).toBeDefined();
      expect(result.current.sidebarPanelRef.current).toBeNull();
    });
  });
});

/**
 * The remaining pushes into the root controller are passive `useEffect`s: the sidebar visibility
 * seed flashes the default `true` for a frame (a passive sync), and the detached-restore fires in
 * a passive effect. RTL cannot observe paint (`act` flushes both phases in one tick), so the phase
 * is pinned white-box by a scan, as in the TableView, ClusterMonitor and Sidebar tests. Turning
 * the visibility seed into a layout push to kill the flash would be a behavior change, so this
 * goes red. The root owns the structure via `createQuery(ctx, getShellQuery)`, so there is no
 * `setWorkspaceStructure` push.
 */
describe('App bridge — push phases', () => {
  const source = readRendererFile('useAppController.tsx');
  const phaseOf = (call: string) => pushPhaseOf(source, call);

  // `restoreDetachedWindows` is the one remaining passive command dispatch.
  it.each(['app.restoreDetachedWindows('])('%s is pushed in a passive effect', (call) => {
    expect(phaseOf(call)).toBe('passive');
  });

  it('never reaches for a layout effect (nothing here is render-critical)', () => {
    expect(source.calls).not.toContain('useLayoutEffect');
    // The control: the same scan sees the passive effects the root does use.
    expect(source.calls).toContain('useEffect');
  });
});

describe('the keyboard Run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEditorCode.value = undefined;
  });

  // The write confirm, the digest and the flush are the window's Run action, and its own cases
  // hold them (`runSubmissions.client.test.ts`); the bridge hands the tab to it.
  it("is the window's Run action: the run goes out keyed by its own operation ID", async () => {
    mockTabGet.mockResolvedValue({
      id: 'tab-1',
      type: 'query',
      code: 'db.test.find()',
      connectionId: 'conn-1',
      dbName: 'mydb'
    });
    await renderController();
    const options = vi.mocked(useGlobalCommands).mock.calls.at(-1)?.[0] as unknown as {
      onExecuteQuery: (tabId: string) => void;
    };
    await act(async () => {
      options.onExecuteQuery('tab-1');
    });
    await waitFor(() =>
      expect(mockExecuteMutate).toHaveBeenCalledWith({
        id: 'tab-1',
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/)
      })
    );
  });
});
