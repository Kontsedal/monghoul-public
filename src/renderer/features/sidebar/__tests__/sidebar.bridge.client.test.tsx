/**
 * The bridge test for the sidebar. `SidebarView` is `memo()`-wrapped and receives one controller
 * object, so a stale value shows up as a frozen tree and not as a failing controller test: a
 * controller test writes every pushed signal itself, so it never exercises the bridge's pushes.
 * This file gates those pushes (`connectionsData`, the refetch and sync commands), the synthetic
 * context-menu anchor created in a layout effect, the two `useCommand` shims, the rAF scroll poll,
 * the document-level mousedown, the hover extraction and the title-bar padding push.
 *
 * Both tRPC clients are mocked, because a bridge's job is the react-query wiring. The hooks client
 * is backed by small subscribable stores, so a query can resolve after mount.
 */
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getUiStateQuery } from '@renderer/data/queries/uiState';
import { getShellQuery } from '@renderer/data/queries/workspace';
import {
  __resetServicesForTest,
  registerModalService,
  registerToastService
} from '@renderer/platform/services';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { useSession } from '@tests/helpers/client/useSession';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi
} from 'vitest';

const stores = vi.hoisted(() => {
  const make = (initial: unknown) => {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set: (next: unknown) => {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe: (onChange: () => void) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      }
    };
  };
  return {
    connections: make(undefined),
    pinned: make(undefined),
    favorites: make(undefined),
    workspace: make(undefined),
    snippets: make(undefined)
  };
});

/** Everything the bridge hands react-query, captured for the assertions below. */
const captured = vi.hoisted(() => ({
  /** Every `mutateAsync` the three inline tab writes received, with its vars. */
  tabCalls: [] as Array<{ name: string; vars: unknown }>,
  /** The vars every `uiState.updateCollapsedSections` write received (via the vanilla client). */
  collapsedSectionsCalls: [] as unknown[],
  workspaceRefetch: 0,
  connectionsRefetch: 0,
  /** Counts calls to the vanilla `providerProfiles.list` fetcher. */
  connectionsFetchCount: 0,
  /** Every `providerCatalog.describeChildren` read, with its input. */
  detailsReads: [] as unknown[],
  commands: new Map<string, (e?: unknown) => void>(),
  mutationCalls: [] as Array<{ name: string; vars: unknown }>,
  tabSetData: vi.fn(),
  /** When set, a vanilla `listPins` read after a write awaits this before resolving. */
  heldPinnedRefetch: null as null | Promise<void>
}));

// The vanilla client `createAppRoot` injects as `deps.trpc`: the four olas queries fetch
// synchronously at construction, so this must not reach for a sidecar port.
vi.mock('@renderer/platform/client', async () => {
  // The catalog reads answer from the `connections` store, as the story world does.
  const catalog = await import('../../../../../.storybook/fixtures/catalogFromTree');
  // The profile routes answer from the `connections` store, as `profilesQuery` reads them.
  const { fakeProfileRoutes } = await import('@tests/helpers/client/fakeProfiles');
  const profileRoutes = fakeProfileRoutes(() => (stores.connections.get() as any[]) ?? []);
  const listProfiles = profileRoutes.list.query;
  const write = (name: string) =>
    vi.fn(async (vars: unknown) => {
      captured.mutationCalls.push({ name, vars });
      return { ok: true };
    });
  /**
   * The favorites and pinned sections render one row per tree node whose `itemId` matches an item,
   * so an empty section query means an empty section. The connections section stays empty on
   * purpose: it is the flat, folder-less branch of the tree projection.
   */
  const SECTION_ROWS: Record<string, unknown[]> = {
    favorites: [
      { id: 'fn1', nodeType: 'favoriteQuery', itemId: 'f1', parentId: null, sortOrder: 0 }
    ],
    pinned: [
      { id: 'pn1', nodeType: 'pinnedCollection', itemId: 'p1', parentId: null, sortOrder: 0 }
    ],
    connections: []
  };
  return {
    trpcClient: {
      // The controller subscribes `uiState.get` via `createQuery`. It never resolves, so a test's
      // `getUiStateQuery.setData` seed is never clobbered by a fetch. This file uses `await act`,
      // not `waitForIdle`, so nothing hangs. `updateCollapsedSections` captures the controller's
      // optimistic write vars.
      uiState: {
        get: { query: () => new Promise<never>(() => {}) },
        updateCollapsedSections: {
          mutate: async (vars: unknown) => {
            captured.collapsedSectionsCalls.push(vars);
            return {};
          }
        },
        updateExpandedTreeItems: { mutate: write('updateExpandedTreeItems') }
      },
      sidebarTree: {
        getBySection: {
          query: async (input: { section: string }) => SECTION_ROWS[input.section] ?? []
        },
        createFolder: { mutate: write('createFolder') },
        renameFolder: { mutate: write('renameFolder') },
        removeNode: { mutate: write('removeNode') },
        toggleCollapsed: { mutate: write('toggleCollapsed') },
        moveNode: { mutate: write('moveNode') }
      },
      // The profile writes the sidebar builds at construction.
      providerProfiles: {
        ...profileRoutes,
        /**
         * `providerProfiles.list` starts `profilesQuery` and the navigation host's summaries:
         * two reads at construction. This counts refetches separately from those, so the
         * `connectionsRefetch` assertions still mean "the controller refreshed the profiles".
         */
        list: {
          query: async (input?: unknown, options?: unknown) => {
            captured.connectionsFetchCount += 1;
            if (captured.connectionsFetchCount > 2) captured.connectionsRefetch += 1;
            return listProfiles(input, options);
          }
        },
        disconnect: { mutate: write('disconnect') },
        delete: { mutate: write('deleteConnection') }
      },
      connectionTree: {
        // Non-empty on purpose: with `{}` every assertion about this map is trivially true, and a
        // frozen snapshot read in the controller would pass the whole suite.
        getConnectionStatuses: { query: async () => ({ c1: 'offline' }) },
        // The writes the context menu owns.
        connect: { mutate: write('connect') },
        calculateDbSize: { mutate: write('calculateDbSize') },
        calculateCollectionStats: { mutate: write('calculateCollectionStats') },
        deleteCollection: { mutate: write('deleteCollection') },
        clearCollection: { mutate: write('clearCollection') },
        dropDatabase: { mutate: write('dropDatabase') },
        dropIndex: { mutate: write('dropIndex') },
        rebuildIndex: { mutate: write('rebuildIndex') },
        removeCollectionValidation: { mutate: write('removeCollectionValidation') }
      },
      providerCatalog: {
        // `listPins` is olas. Its fetcher is this vanilla client, reading the `pinned` store.
        // `heldPinnedRefetch` defers only a REFETCH after a write. The initial fetch and the
        // unpin's own pin lookup come before any write, so the sequencing test can observe what
        // awaits the refresh.
        listPins: {
          query: async () => {
            if (captured.mutationCalls.length > 0 && captured.heldPinnedRefetch) {
              await captured.heldPinnedRefetch;
            }
            return stores.pinned.get();
          }
        },
        pin: { mutate: write('providerCatalog.pin') },
        unpin: { mutate: write('providerCatalog.unpin') },
        /**
         * One listing read off the `connections` store. A list with rows is `complete`; one with
         * none was never listed. A refresh is recorded in `syncSpies` (`refreshDatabases` or
         * `refreshCollections`) and the list is then `complete`.
         */
        listChildren: {
          query: vi.fn(
            async (input: {
              connectionId: string;
              parent: { database: string } | null;
              refresh: boolean;
            }) => {
              const key = `${input.connectionId}|${input.parent?.database ?? ''}`;
              if (input.refresh) {
                if (input.parent === null) {
                  syncSpies.refreshDatabases.push({ connectionId: input.connectionId });
                } else {
                  syncSpies.refreshCollections.push({
                    connectionId: input.connectionId,
                    dbName: input.parent.database
                  });
                }
                syncSpies.listed.add(key);
              }
              const connection = (stores.connections.get() as any[]).find(
                (c) => c.id === input.connectionId
              );
              const rows: any[] =
                (input.parent
                  ? connection?.databases?.find((d: any) => d.name === input.parent?.database)
                      ?.collections
                  : connection?.databases) ?? [];
              const listed = rows.length > 0 || syncSpies.listed.has(key);
              return {
                items: rows.map((row: any) => ({ name: row.name, kind: 'database' })),
                nextToken: null,
                observedAt: Date.now(),
                complete: true,
                listing: listed
                  ? { state: 'complete', listedAt: Date.now() }
                  : { state: 'never', listedAt: null }
              };
            }
          )
        },
        /**
         * One listing's details off the `connections` store, recorded in `captured.detailsReads`. A
         * collection with no indexes in the store has an indexes listing never listed, until a
         * refresh lists it.
         */
        describeChildren: {
          query: async (input: { connectionId: string; parent: { database: string } | null }) => {
            captured.detailsReads.push(input);
            const page = catalog.descriptionsFrom(stores.connections.get(), input);
            return {
              ...page,
              items: page.items.map((d: any) =>
                d.kind === 'collection' &&
                d.indexes.length === 0 &&
                !syncSpies.listed.has(
                  `${input.connectionId}|${d.locator.database}|${d.locator.collection}`
                )
                  ? { ...d, listing: { state: 'never', listedAt: null } }
                  : d
              )
            };
          }
        },
        /** One description; with `refresh` a collection's indexes listing is recorded. */
        describe: {
          query: async (input: {
            connectionId: string;
            locator: { kind: 'database' | 'collection'; database: string; collection?: string };
            refresh?: boolean;
          }) => {
            if (input.refresh && input.locator.kind === 'collection') {
              const vars = {
                connectionId: input.connectionId,
                dbName: input.locator.database,
                collectionName: input.locator.collection
              };
              syncSpies.refreshIndexes.push(vars);
              syncSpies.listed.add(`${vars.connectionId}|${vars.dbName}|${vars.collectionName}`);
            }
            const described = catalog.descriptionFrom(stores.connections.get(), input) as any;
            // The same rule as `describeChildren`: indexes never listed until a refresh.
            return described?.kind === 'collection' &&
              described.indexes.length === 0 &&
              !syncSpies.listed.has(
                `${input.connectionId}|${input.locator.database}|${input.locator.collection}`
              )
              ? { ...described, listing: { state: 'never', listedAt: null } }
              : described;
          }
        },
        listCachedResources: {
          query: async (input: { pageSize: number; cursor?: string }) =>
            catalog.cachedResourcesFrom(stores.connections.get(), input)
        }
      },
      favoriteQueries: {
        updateLastUsed: { mutate: write('updateLastUsed') },
        // `getAll` is olas — its fetcher is this vanilla client, reading the
        // `favorites` store. A new value lands by setting it + `favoriteQueriesQuery.invalidate()`.
        getAll: { query: async () => stores.favorites.get() }
      },
      // `snippets.getAll` is olas — its fetcher is this vanilla client, reading
      // the `snippets` store. A new value lands by setting it + `snippetsQuery.invalidate()`.
      snippets: { getAll: { query: async () => stores.snippets.get() } },
      // The root subscribes to the three `themes` reads via `createQuery`.
      themes: {
        getAll: { query: async () => [] },
        getActive: { query: async () => null },
        getActiveThemeId: { query: async () => null }
      },
      // The root's `getShellQuery` fetches through here. `onOpenQuery`'s favorite-reuse scan is a
      // one-shot vanilla `workspace.get.query`, so the `workspaceRefetch` counter moves here.
      workspace: {
        getShell: {
          query: async () => ({
            version: 1,
            windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
            panels: {},
            activePanelId: undefined,
            tabMeta: {}
          })
        },
        get: {
          query: async () => {
            captured.workspaceRefetch += 1;
            return { tabs: {} };
          }
        }
      },
      /**
       * The four tab creators are the shared `data/writes/tabs.ts` writes, which the controller
       * calls with `ctx.deps.trpc`. `captured.tabCalls` records what the sidebar asked for.
       */
      tab: {
        addQuery: {
          mutate: async (vars: unknown) => {
            captured.tabCalls.push({ name: 'addQuery', vars });
            return { id: 'addQuery-tab' };
          }
        },
        addMarkdown: {
          mutate: async (vars: unknown) => {
            captured.tabCalls.push({ name: 'addMarkdown', vars });
            return { id: 'addMarkdown-tab' };
          }
        },
        addClusterMonitor: {
          mutate: async (vars: unknown) => {
            captured.tabCalls.push({ name: 'addClusterMonitor', vars });
            return { id: 'addClusterMonitor-tab' };
          }
        },
        addUserManagement: {
          mutate: async (vars: unknown) => {
            captured.tabCalls.push({ name: 'addUserManagement', vars });
            return { id: 'addUserManagement-tab' };
          }
        }
      }
    }
  };
});

vi.mock('@renderer/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

/**
 * The shared `addQueryTab` write formats the code before sending it. Prettier is
 * a dynamic import, so a rendered click would have to await two module loads before the
 * procedure is reached; stubbed to identity here, and covered in `data/writes/__tests__/tabs.client.test.ts`.
 */
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

const mockOpenModal = vi.fn();
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({ openModal: mockOpenModal, closeModal: vi.fn(), closeAllModals: vi.fn() })
}));

const mockToast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
vi.mock('@renderer/components/toast', () => ({ useToast: () => mockToast }));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useCommand: (id: string, handler: (e?: unknown) => void) => {
    captured.commands.set(id, handler);
  }
}));

let needsTitleBarTopPadding = false;
vi.mock('@renderer/hooks/usePlatformInsets', () => ({
  usePlatformInsets: () => ({
    needsTitleBarTopPadding,
    isFullscreen: false,
    needsTrafficLightInset: false
  })
}));

const syncSpies = vi.hoisted(() => ({
  refreshDatabases: [] as unknown[],
  refreshCollections: [] as unknown[],
  /** The indexes refreshes (`describe` with `refresh`). */
  refreshIndexes: [] as unknown[],
  /** The lists a refresh listed, by `connectionId|database` (`|collection` for indexes). */
  listed: new Set<string>()
}));

/**
 * A list's refresh is `providerCatalog.listChildren` with `refresh`, driven through the vanilla
 * `@renderer/platform/client` mock below, which records it in `syncSpies`.
 */

// Modal components imported eagerly by the bridge — never rendered here. Twelve of them,
// including the context menu's opens.
vi.mock('@renderer/features/modals/collection/createCollectionModal', () => ({
  CreateCollectionModal: () => null
}));
vi.mock('@renderer/features/modals/collection/renameCollectionModal', () => ({
  RenameCollectionModal: () => null
}));
vi.mock('@renderer/features/modals/collection/schemaModal', () => ({ SchemaModal: () => null }));
vi.mock('@renderer/features/modals/collection/validationRulesModal', () => ({
  ValidationRulesModal: () => null
}));
vi.mock('@renderer/features/modals/dataTransfer/exportCollectionModal', () => ({
  ExportCollectionModal: () => null
}));
vi.mock('@renderer/features/modals/dataTransfer/exportDatabaseModal', () => ({
  ExportDatabaseModal: () => null
}));
vi.mock('@renderer/features/modals/dataTransfer/generateDataModal', () => ({
  GenerateDataModal: () => null
}));
vi.mock('@renderer/features/modals/dataTransfer/importCollectionModal', () => ({
  ImportCollectionModal: () => null
}));
vi.mock('@renderer/features/modals/dataTransfer/importDatabaseModal', () => ({
  ImportDatabaseModal: () => null
}));
vi.mock('@renderer/features/modals/dataTransfer/importIntoCollectionModal', () => ({
  ImportIntoCollectionModal: () => null
}));
vi.mock('@renderer/features/modals/database/createDatabaseModal', () => ({
  CreateDatabaseModal: () => null
}));
vi.mock('@renderer/features/modals/database/renameDatabaseModal', () => ({
  RenameDatabaseModal: () => null
}));
vi.mock('@renderer/features/modals/system/connectionModal', () => ({
  ConnectionModal: () => null
}));

import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { Sidebar } from '@renderer/features/sidebar/index';
import { useSidebarBridge } from '@renderer/features/sidebar/sidebar.bridge';
import { sidebarController } from '@renderer/features/sidebar/sidebar.controller';
import { SidebarView } from '@renderer/features/sidebar/sidebar.view';
import type { SidebarController } from '@renderer/features/sidebar/sidebar.view.types';
import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';

// A single-root test whose spies sit on the query objects: bind through the query's own helpers
// so those spies see the calls. The two-root behaviour of `bindFor` is proven in
// `rootQueries.client.test.ts` and the client-integration suite.
vi.mock('@renderer/data/queries/rootQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/data/queries/rootQueries')>()),
  bindFor: (_trpc: unknown, query: unknown) => query
}));

const CONN_ID = 'c1';
const DB_NAME = 'shop';
const SEP = '\x1E';
const DB_ID = `db:${CONN_ID}${SEP}${DB_NAME}`;
const COLL_ID = `collection:${CONN_ID}${SEP}${DB_NAME}${SEP}orders`;
const CONN_TREE_ID = `connection:${CONN_ID}`;

const CONNECTIONS = [
  {
    id: CONN_ID,
    name: 'Local',
    uri: 'mongodb://localhost:27017',
    databases: [{ name: DB_NAME, collections: [{ name: 'orders' }] }]
  }
];

const EMPTY_CONNECTIONS = [
  { id: CONN_ID, name: 'Local', uri: 'mongodb://localhost:27017', databases: [] }
];

const FAVORITES = [
  {
    id: 'f1',
    type: 'query' as const,
    name: 'Active orders',
    connectionId: CONN_ID,
    dbName: DB_NAME,
    code: 'db.collection("orders").find({})',
    createdAt: '2026-01-01'
  }
];

const PINNED = [{ id: 'p1', connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' }];

// The full `UIStateData` shape: `getUiStateQuery.setData` updaters must return a complete object,
// and `sidebarVisible: true` keeps the App root's seed from suspending the sidebar child.
const UI_STATE = {
  sidebarWidth: 20,
  sidebarVisible: true,
  expandedTreeItems: [] as string[],
  collapsedSections: { favorites: false, pinned: false, connections: false }
};

async function renderSidebar() {
  const harness = testHarness();
  const view = render(<Sidebar />, { wrapper: harness.wrapper });
  // `useSession` constructs in a layout effect and the four olas queries resolve a
  // microtask later; the pushes are passive effects.
  await act(async () => {});
  return { ...view, events: harness.events };
}

const row = (id: string) => screen.queryByTestId(`tree-node-${id}`);

/**
 * The warm re-show (Cmd+B) the before-paint cases below are about: mount the sidebar once and
 * let its reads settle, unmount it (what hiding does), then render one synchronous frame against
 * the same root. The connection tree is an olas subscription, so "already loaded at render time"
 * is a state the test has to reach. A cold first frame paints the spinner instead, which is the
 * case above.
 */
async function renderWarmFirstFrame() {
  const harness = testHarness();
  const warmup = render(<Sidebar />, { wrapper: harness.wrapper });
  // A microtask flush, like `renderSidebar`, not `waitForIdle`: this file's never-resolving
  // fetchers (`tab.get`, the held pinned refetch) would hang on it.
  await act(async () => {});
  warmup.unmount();
  return renderFirstFrame(harness);
}

/**
 * Seed the controller's olas `uiState.get`. `setData` is synchronous, so the expansion seed
 * effect fires and `expandedItems` is seeded. `uiState.get` never resolves in this file, so a
 * fetch cannot clobber the seed.
 */
async function resolveUiState(expandedTreeItems: string[] = []) {
  await act(async () => {
    getUiStateQuery.setData(() => ({ ...UI_STATE, expandedTreeItems }));
  });
}

/**
 * Render and stop at the first painted frame: layout effects have run, passive effects have not.
 *
 * `flushSync` draws that line. It drives the synchronous lane to completion (render, commit,
 * layout effects, including the re-render `useSession`'s own layout effect schedules), while
 * effects scheduled during that work are handed to the scheduler and flushed afterwards. So the
 * DOM this returns is what a user sees before React gets to passive effects, which on startup
 * (DefaultLane) is a real frame.
 *
 * `IS_REACT_ACT_ENVIRONMENT` is switched off for the duration, because `act` flushes passive
 * effects before returning.
 */
function renderFirstFrame(harness = testHarness()) {
  const Wrapper = harness.wrapper;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const previous = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    flushSync(() => {
      root.render(
        <Wrapper>
          <Sidebar />
        </Wrapper>
      );
    });
  } finally {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previous;
  }
  return {
    container,
    dispose: () => {
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
      try {
        root.unmount();
      } finally {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previous;
        container.remove();
      }
    }
  };
}

/**
 * The bridge with the real view under it, plus a handle on the `SidebarController` it builds, for
 * the contract fields the view consumes but never spells out in the DOM (`searchTerm`,
 * `isCollapsed`, `connectionsCount`, `getSidebarRight`, and `onCreateFolder`'s `undefined`).
 */
let contract: SidebarController | null = null;

/** The raw controller api, exposed so a test can spy on a method the bridge forwards to. */
let probeApi: any = null;

function ContractProbeBound({ api }: { api: any }) {
  probeApi = api;
  const controller = useSidebarBridge(api);
  contract = controller;
  return <SidebarView controller={controller} />;
}

function ContractProbe() {
  const api = useSession(sidebarController, undefined);
  if (api === null) return null;
  return <ContractProbeBound api={api} />;
}

async function renderWithContract() {
  const harness = testHarness();
  const view = render(<ContractProbe />, { wrapper: harness.wrapper });
  // A macrotask rather than the single microtask turn `await act(async () => {})` gives: some
  // of the probe's reads resolve a turn or two after mount, and those landed outside `act`. Not
  // `waitForIdle` either: this file's never-resolving fetchers would hang on it.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    ...view,
    events: harness.events,
    get controller() {
      if (!contract) throw new Error('the bridge never produced a controller');
      return contract;
    }
  };
}

// The add-tab prefills write the olas `tabGetQuery` handle, a canonical `write`. Spy once and
// route to `captured.tabSetData`, the assertion target. `vi.clearAllMocks` in beforeEach clears
// its call history and keeps this implementation.
beforeAll(() => {
  vi.spyOn(tabGetQuery, 'write').mockImplementation(((...args: unknown[]) => {
    captured.tabSetData(args[0], args[1]);
  }) as never);
});
afterAll(() => {
  vi.restoreAllMocks();
});

/** Counts the pin/unpin writers' `pinnedCollectionsQuery.invalidate()`. */
let pinnedInvalidate: MockInstance;
/** Counts the favorites writers' `favoriteQueriesQuery.invalidate()`. */
let favInvalidate: MockInstance;
/** The structure refresh is a direct `getShellQuery.invalidateAll()`. */
let shellInvalidateAll: MockInstance;

beforeEach(() => {
  vi.clearAllMocks();
  captured.tabCalls = [];
  captured.collapsedSectionsCalls = [];
  captured.workspaceRefetch = 0;
  captured.connectionsRefetch = 0;
  captured.connectionsFetchCount = 0;
  pinnedInvalidate = vi.spyOn(pinnedCollectionsQuery, 'invalidate');
  favInvalidate = vi.spyOn(favoriteQueriesQuery, 'invalidate');
  shellInvalidateAll = vi.spyOn(getShellQuery, 'invalidateAll');
  captured.commands.clear();
  captured.mutationCalls = [];
  syncSpies.refreshDatabases.length = 0;
  syncSpies.refreshCollections.length = 0;
  syncSpies.refreshIndexes.length = 0;
  syncSpies.listed.clear();
  captured.detailsReads = [];
  needsTitleBarTopPadding = false;
  contract = null;
  probeApi = null;
  captured.heldPinnedRefetch = null;
  stores.connections.set(CONNECTIONS);
  stores.pinned.set(PINNED);
  stores.favorites.set(FAVORITES);
  stores.workspace.set(undefined);
  stores.snippets.set(undefined);
  // happy-dom has no `scrollIntoView`.
  Element.prototype.scrollIntoView = vi.fn();
  // Module-level service slots outlive a render.
  __resetServicesForTest();
  /**
   * The bridge runs the real `kvService`, so typing in the search box writes the key
   * `monghoul-collections-filter` to happy-dom's `localStorage`, which persists for the whole file.
   * Left alone, one case that types a term seeds every later controller with it and filters the
   * tree to nothing.
   */
  try {
    localStorage.clear();
  } catch {
    // ignore — the store is optional, as the capability's try/catch says
  }
  /**
   * The controller toasts through `deps.toast`, not `useToast()`, so without a registered impl its
   * messages are dropped with a warn and every "and toasts" assertion below would be vacuous.
   * `ServiceBridge` registers this in the app. The same spy backs the bridge's own `useToast()`
   * mock.
   */
  registerToastService(mockToast);
  /**
   * Two more of `ServiceBridge`'s registrations, for the same reason: the context menu's
   * `create-index` and `snippets` opens go through `deps.modals.openRegistry` and the
   * delete-connection cascade goes through `deps.modals` too, and an unregistered command is a
   * `dropped()` warn. Both forward to the same spies the app's impls would.
   *
   * `deps.confirm` is deliberately left unregistered, which makes `ask` resolve `false`, the
   * documented unmounted default. So the four destructive menu items stop at their confirm here,
   * and their accepted paths are the controller suite's business.
   */
  registerModalService({
    close: vi.fn(),
    closeAll: vi.fn(),
    openRegistry: (id, props) => mockOpenModal(id, props)
  });
});

afterEach(() => {
  // Unmount before resetting the module-level service signals: writing them under a mounted
  // tree is a React update outside `act`. RTL's auto-cleanup runs after this hook, not before it.
  cleanup();
  __resetServicesForTest();
  pinnedInvalidate.mockRestore();
  favInvalidate.mockRestore();
});

describe('Sidebar bridge — the olas reads reaching the view', () => {
  it('renders the connection tree once the query resolves', async () => {
    // The memo-boundary case: the data has to move through the bridge's `useMemo` for the
    // `memo()`-wrapped view to re-render. Fails if the controller stops tracking its
    // `profilesQuery` subscription — the sidebar would render its no-connections panel
    // forever. It is an olas read, so a late arrival is a refetch.
    stores.connections.set(undefined);
    await renderSidebar();
    expect(row(CONN_TREE_ID)).not.toBeInTheDocument();

    await act(async () => {
      stores.connections.set(CONNECTIONS);
      await profilesQuery.invalidate();
    });

    expect(row(CONN_TREE_ID)).toBeInTheDocument();
  });

  it('lists a favorite that resolves after mount', async () => {
    stores.favorites.set(undefined);
    await renderSidebar();
    expect(screen.queryByText('Active orders')).not.toBeInTheDocument();

    // `favoriteQueries.getAll` is olas: a new list arrives via a refetch.
    await act(async () => {
      stores.favorites.set(FAVORITES);
      await favoriteQueriesQuery.invalidate();
    });

    expect(screen.getByText('Active orders')).toBeInTheDocument();
  });

  it('lists a pinned collection that resolves after mount', async () => {
    stores.pinned.set(undefined);
    await renderSidebar();
    const pinnedSection = screen.getByTestId('sidebar-section-pinned');
    expect(pinnedSection.querySelectorAll('[data-pinned-collection]')).toHaveLength(0);

    // `listPins` is olas: a new list arrives via a refetch of the entry.
    await act(async () => {
      stores.pinned.set(PINNED);
      await pinnedCollectionsQuery.invalidate();
    });

    expect(
      screen.getByTestId('sidebar-section-pinned').querySelectorAll('[data-pinned-collection]')
    ).toHaveLength(1);
  });

  it('says an offline connection is not connected, and keeps its label readable', async () => {
    // `connectionTree.getConnectionStatuses` is the one olas-owned read this bridge does not push
    // (the controller subscribes to it directly). Its only outputs are the row's state and the
    // hover card's `isOnline`, neither of which is on the view contract. So this is where a frozen
    // `statuses.data.peek()` becomes visible.
    //
    // The icon's shape carries the state, and a screen reader gets the same fact as text, so the
    // row is not dimmed.
    await renderSidebar();

    const connectionRow = screen.getByTestId(`tree-node-${CONN_TREE_ID}`);
    expect(connectionRow).toHaveTextContent(/, not connected/);
    expect(connectionRow.querySelector('[style*="opacity: 0.55"]')).toBeNull();
  });

  it('hides the tree when uiState says the connections section is collapsed', async () => {
    // `collapsedSections` is a controller `createQuery` read; seed it through the shared olas cache
    // (`setData` is synchronous). Red if the view stops reflecting collapse.
    await renderSidebar();
    expect(row(CONN_TREE_ID)).toBeInTheDocument();

    await act(async () => {
      getUiStateQuery.setData(() => ({
        ...UI_STATE,
        collapsedSections: { favorites: false, pinned: false, connections: true }
      }));
    });

    expect(row(CONN_TREE_ID)).not.toBeInTheDocument();
  });

  it.each([
    ['Connections', 'connections'],
    ['Favorites', 'favorites'],
    ['Pinned', 'pinned']
  ])('the %s header forwards its own section to the controller', async (label, key) => {
    // The bridge's job here is the wiring from `sections.onToggle(section)` to
    // `api.toggleSection(section)`. Gate that a header click reaches the controller with its own
    // section string: red if the section `useMemo`s hardcode the wrong key (a copy-paste swap
    // invisible in the DOM). Spying on `api.toggleSection`, not the write, decouples this from the
    // mutation, which the controller suite exercises end to end.
    await renderWithContract();
    const toggle = vi.spyOn(probeApi, 'toggleSection');

    await act(async () => {
      fireEvent.click(screen.getByText(label));
    });

    expect(toggle).toHaveBeenCalledWith(key);
  });

  it('a header toggle reaches the updateCollapsedSections write through the full harness', async () => {
    // The controller's write (whole-map computation, optimistic overlay, rollback) is unit-tested
    // in `sidebar.controller.client.test.ts`, but only this file exercises the real `createAppRoot` →
    // `ensureSidebar` child → `ctx.deps.trpc` wiring. Gate that a header click reaches
    // `deps.trpc.uiState.updateCollapsedSections.mutate` with the flipped map. Red if the mutation
    // throws (for example a missing or duplicate `deps.trpc.uiState` mock) and a fire-and-forget
    // swallows it.
    await renderSidebar();

    await act(async () => {
      fireEvent.click(screen.getByText('Connections'));
    });

    expect(captured.collapsedSectionsCalls).toEqual([
      { sections: { favorites: false, pinned: false, connections: true } }
    ]);
  });

  // The optimistic `updateCollapsedSections` overlay (onMutate cancel, snapshot, setData,
  // auto-rollback) is a controller `createMutation`; its cases live in
  // `sidebar.controller.client.test.ts`. The bridge only forwards the toggle (asserted above).

  it('applies the title-bar padding React reports', async () => {
    needsTitleBarTopPadding = true;
    const { container } = await renderSidebar();
    expect(container.querySelector('.h-9')).toBeTruthy();
    expect(container.querySelector('.h-1')).toBeFalsy();
  });
});

/**
 * Which pushes run before paint, asserted two ways because neither is enough alone.
 *
 * Observable: every value the view needs lands inside one synchronous flush, with no push deferred
 * to a microtask, a `setTimeout` or a `startTransition`. The three render cases pin that.
 *
 * Not observable here: the phase a given push runs in. `flushSync` is not a paint boundary. In a
 * two-level component that mirrors `useSession`, the effect order inside one `flushSync` is
 * `parent-layout, parent-passive, leaf-layout, leaf-passive`: the nested sync update a layout
 * effect schedules makes React drain the passive queue first. So demoting one push, or all of
 * them, to `useEffect` leaves every render case green. A source scan gates the phase, because no
 * type, lint rule or render can express it. The browser-level reason is in the bridge's own
 * comment: a DefaultLane commit yields to paint before its passive callback runs, so a passive
 * push paints the controller's default, where the hook's render-time read never could.
 */
describe('Sidebar bridge — what lands before paint', () => {
  it('registers each push in the phase its consumer needs', () => {
    // White-box on purpose. These pushes replaced render-time reads in the hook, so a frame
    // carrying their defaults is a regression nothing else in this repo can see. A push that
    // replaced a passive effect, or is handler-only, stays passive: promoting it would only add
    // startup cost.
    const source = readRendererFile('features/sidebar/sidebar.bridge.tsx');
    const phaseOf = (setter: string) => pushPhaseOf(source, `api.${setter}`);
    // The commands have a hook of their own.
    const commands = readRendererFile('features/sidebar/hooks/useSidebarModalCommands.ts');

    // The pinned, favorites, collapsed-sections and connections reads are olas `createQuery` reads
    // in the controller, not bridge pushes, so only two value pushes are in this before-paint set.
    for (const setter of ['workspaceData.set', 'needsTitleBarTopPadding.set']) {
      expect(phaseOf(setter), `${setter} must be pushed before paint`).toBe('layout');
    }

    // The expansion seed lives in the controller (a `ctx.effect` over `uiState.get`), and
    // `addTabPending` is the controller's own flag around the four tab creators, so there is no
    // push left to phase. A command being `null` for one frame is unobservable, which is what the
    // remaining passive one asserts.
    expect(phaseOf('addTabPending.set')).toBe(null);
    expect(pushPhaseOf(commands, 'api.addTabPending.set')).toBe(null);
    // `openAddConnectionModalCommand` is a late-bound command, and it carries the claim.
    expect(pushPhaseOf(commands, 'api.openAddConnectionModalCommand.set')).toBe('passive');

    // The synthetic menu anchor is the one non-push in this scan: it is DOM the bridge
    // creates rather than a value it hands over, and it belongs in the same phase for the
    // reasons written at its call site.
    expect(pushPhaseOf(source, 'document.body.appendChild(anchor)')).toBe('layout');
  });

  it('has the loading spinner up in the first flush, not the no-connections panel', () => {
    // The panel it would otherwise show is the one a user sees when they have no connections at
    // all. `isLoading` is the subscription's own flag, and this helper renders without flushing, so
    // the construction fetch is still in flight.
    stores.connections.set(undefined);
    const { container, dispose } = renderFirstFrame();
    try {
      expect(container.querySelector('.animate-spin')).toBeTruthy();
      expect(container.querySelector('[data-testid="empty-state-add-connection-btn"]')).toBeNull();
    } finally {
      dispose();
    }
  });

  it('has the title-bar inset and the warm connection tree up in the first flush', async () => {
    // `needsTitleBarTopPadding` defaults to `false`, which gives `h-1` instead of `h-9`, a 32px
    // jump on macOS. A tree that is not loaded yet would show the no-connections panel in its
    // place. Both are reachable on a warm re-show (Cmd+B), where the data is already held at render
    // time.
    needsTitleBarTopPadding = true;
    const { container, dispose } = await renderWarmFirstFrame();
    try {
      expect(container.querySelector('.h-9')).toBeTruthy();
      expect(container.querySelector('.h-1')).toBeNull();
      expect(container.querySelector(`[data-testid="tree-node-${CONN_TREE_ID}"]`)).toBeTruthy();
      expect(container.querySelector('[data-testid="empty-state-add-connection-btn"]')).toBeNull();
    } finally {
      dispose();
    }
  });

  it('a COLD first flush paints the spinner, not a half-built tree', () => {
    // A cold first frame is cold for everything: the connection tree is an olas read like the
    // three lists (`sidebarTree.getBySection`, `favoriteQueries.getAll`, `listPins`), so the
    // sidebar paints its spinner, as it does while any read is loading. The store holds
    // connections here: the data exists but the fetch has not settled, which must not paint the
    // no-connections panel or a partial tree.
    const { container, dispose } = renderFirstFrame();
    try {
      expect(container.querySelector('.animate-spin')).toBeTruthy();
      expect(container.querySelector(`[data-testid="tree-node-${CONN_TREE_ID}"]`)).toBeNull();
      expect(container.querySelector('[data-testid="empty-state-add-connection-btn"]')).toBeNull();
    } finally {
      dispose();
    }
  });
});

describe('Sidebar bridge — the view contract', () => {
  it('threads the search term into both section objects', async () => {
    // `favorites.searchTerm` / `pinned.searchTerm` drive each section's own filter and its
    // match highlighting; nothing else in the contract carries them.
    const probe = await renderWithContract();
    await act(async () => {
      fireEvent.change(screen.getByTestId('sidebar-search-input'), { target: { value: 'act' } });
    });

    expect(probe.controller.search.term).toBe('act');
    expect(probe.controller.favorites.searchTerm).toBe('act');
    expect(probe.controller.pinned.searchTerm).toBe('act');
  });

  it('gives each section its own collapsed flag from the same map', async () => {
    // Red if either section reads the other's key — the copy-paste swap between the two
    // `useMemo`s. **Both directions are asserted on purpose**: with only the
    // favorites-collapsed half, a swapped `pinned` reads `collapsedSections.favorites` in a
    // memo whose dependency is still `collapsedSections.pinned`, so it never recomputes and
    // keeps the all-expanded default — passing for the wrong reason. Moving the collapsed
    // flag from one section to the other forces both memos to re-run.
    await renderWithContract();

    await act(async () => {
      getUiStateQuery.setData(() => ({
        ...UI_STATE,
        collapsedSections: { favorites: true, pinned: false, connections: false }
      }));
    });
    expect(contract?.favorites.isCollapsed).toBe(true);
    expect(contract?.pinned.isCollapsed).toBe(false);

    await act(async () => {
      getUiStateQuery.setData(() => ({
        ...UI_STATE,
        collapsedSections: { favorites: false, pinned: true, connections: false }
      }));
    });
    expect(contract?.favorites.isCollapsed).toBe(false);
    expect(contract?.pinned.isCollapsed).toBe(true);
    expect(contract?.sections.collapsed).toEqual({
      favorites: false,
      pinned: true,
      connections: false
    });
  });

  it('offers onCreateFolder to each section', async () => {
    const probe = await renderWithContract();

    expect(probe.controller.favorites.onCreateFolder).toBeTypeOf('function');
    expect(probe.controller.pinned.onCreateFolder).toBeTypeOf('function');
    expect(probe.controller.tree.onCreateFolder).toBeTypeOf('function');
  });

  it('counts connections for the section header', async () => {
    const probe = await renderWithContract();
    expect(probe.controller.tree.connectionsCount).toBe(1);

    await act(async () => {
      stores.connections.set([...CONNECTIONS, { ...CONNECTIONS[0], id: 'c2' }]);
      await profilesQuery.invalidate();
    });

    expect(contract?.tree.connectionsCount).toBe(2);
    // Every row reaches the view, drawn.
    expect(contract?.tree.nodes.map((node) => node.id)).toEqual([
      CONN_TREE_ID,
      encodeTreeId('connection', 'c2')
    ]);
  });

  it('getSidebarRight reads the ref the view attaches, and nothing else', async () => {
    // Called six times by the view to keep each preview card inside the panel. It closes
    // over the same `useRef` the contract hands out as `sidebarRef`, so a second ref — or a
    // ref the view never receives — shows up here as `undefined`.
    const probe = await renderWithContract();

    expect(probe.controller.sidebarRef.current).toBe(screen.getByTestId('sidebar-content'));
    expect(typeof probe.controller.preview.getSidebarRight()).toBe('number');
  });

  it('returns undefined from getSidebarRight while the ref is unattached', async () => {
    // The narrow-width branch renders a chevron instead of the view, so the ref is null and
    // the preview cards fall back to unconstrained positioning.
    const probe = await renderWithContract();
    const controller = probe.controller;
    probe.unmount();

    expect(controller.preview.getSidebarRight()).toBeUndefined();
  });
});

describe('Sidebar bridge — the expansion seed', () => {
  it('expands the tree from uiState once it resolves', async () => {
    // `uiState.get` resolves *after* mount, so this cannot be a construction prop. It is
    // also the mechanism the `tree-navigation` e2e canary lives on: if that canary
    // changes outcome, this is the seam to look at.
    await renderSidebar();
    expect(row(DB_ID)).not.toBeInTheDocument();

    await resolveUiState([CONN_TREE_ID]);

    expect(row(DB_ID)).toBeInTheDocument();
  });

  it('does not re-seed when uiState refetches with a different value', async () => {
    // The latch, observed end to end: collapse the row, then let the sidecar report the
    // old (or another window's) expansion. The user's collapse has to survive.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID]);
    expect(row(DB_ID)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-toggle-${CONN_TREE_ID}`));
    });
    expect(row(DB_ID)).not.toBeInTheDocument();

    await resolveUiState([CONN_TREE_ID, DB_ID]);

    expect(row(DB_ID)).not.toBeInTheDocument();
  });
});

describe('Sidebar bridge — the pushed commands', () => {
  it('expanding a connection never listed lists it, then re-reads its details', async () => {
    // Two pushes in one gesture. With either dropped the controller's
    // `?? Promise.resolve()` fallback turns the click into a silent no-op.
    stores.connections.set(EMPTY_CONNECTIONS);
    await renderSidebar();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-toggle-${CONN_TREE_ID}`));
    });

    expect(syncSpies.refreshDatabases).toEqual([{ connectionId: CONN_ID }]);
    // The list's details are read; the profiles are not re-read.
    expect(captured.detailsReads).toContainEqual({ connectionId: CONN_ID, parent: null });
    expect(captured.connectionsRefetch).toBe(0);
  });

  it('opening a favorite refetches the workspace before deciding', async () => {
    await renderSidebar();

    await act(async () => {
      fireEvent.click(screen.getByText('Active orders'));
    });

    expect(captured.workspaceRefetch).toBe(1);
    expect(captured.tabCalls.filter((t) => t.name === 'addQuery')).toHaveLength(1);
    expect(captured.mutationCalls.some((m) => m.name === 'updateLastUsed')).toBe(true);
  });

  it('unpinning refreshes the pinned list through the pushed refetch', async () => {
    await renderSidebar();
    const pinnedRow = screen
      .getByTestId('sidebar-section-pinned')
      .querySelector('[data-pinned-collection]') as HTMLElement;
    // By label, not `querySelector('button')`: the row's open affordance is a <button> too, so
    // "the first button in the row" names the wrong one. The Unpin button is a sibling of the open
    // button, so unpinning does not also open the row.
    const unpinBtn = within(pinnedRow).getByRole('button', { name: 'Unpin collection' });

    await act(async () => {
      fireEvent.click(unpinBtn as HTMLElement);
    });

    // The write is an olas `trpcMutation` through the vanilla client, and the
    // pinned refresh is a direct `pinnedCollectionsQuery.invalidate()`, not a pushed refetch.
    // The route takes the pin's ID, so the write looks the pin up by its names first.
    expect(captured.mutationCalls).toEqual([
      { name: 'providerCatalog.unpin', vars: { pinId: 'p1' } }
    ]);
    expect(pinnedInvalidate).toHaveBeenCalledTimes(1);
  });

  it('expanding an indexes row reaches the sync wrapper', async () => {
    // The third pushed sync command, and the row only exists once the collection is
    // expanded — which is itself the seed push at work.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID, COLL_ID]);
    expect(row(`indexes:${COLL_ID}`)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-node-indexes:${COLL_ID}`));
    });

    // The collection's indexes were never listed, so the expand lists them.
    expect(syncSpies.refreshIndexes).toEqual([
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' }
    ]);
  });

  it('unpin waits on the pushed refetch before toasting (end to end)', async () => {
    // The refresh has to be *awaited*, not fire and forget: the success toast is sequenced on
    // it. `await pinnedCollectionsQuery.invalidate()` resolves only after the triggered refetch
    // settles — held here (via the vanilla fetcher) so the wait is observable, not inferred.
    let release: (() => void) | undefined;
    captured.heldPinnedRefetch = new Promise<void>((resolve) => {
      release = resolve;
    });
    await renderSidebar();
    const pinnedRow = screen
      .getByTestId('sidebar-section-pinned')
      .querySelector('[data-pinned-collection]') as HTMLElement;

    await act(async () => {
      fireEvent.click(within(pinnedRow).getByRole('button', { name: 'Unpin collection' }));
    });

    expect(pinnedInvalidate).toHaveBeenCalledTimes(1);
    expect(mockToast.success).not.toHaveBeenCalled();

    await act(async () => {
      release?.();
      await captured.heldPinnedRefetch;
    });

    // First argument only: the service forwards an optional `duration` as `undefined`.
    expect(mockToast.success.mock.calls.map((call) => call[0])).toEqual(['Unpinned "orders"']);
  });

  it('double-clicking a collection sends the snippet default code, not an empty tab', async () => {
    // The default code is derived in the controller from the olas `snippets.getAll` read. If
    // that read were broken the controller falls back to the hardcoded template,
    // so the fixture is deliberately NOT the hardcoded default — the assertion cannot pass on
    // the fallback path either. Set before render, so the construction fetch picks it up.
    stores.snippets.set([
      {
        id: 's1',
        name: 'Default',
        isDefaultQuery: true,
        code: 'db.collection("{{collectionName}}").findOne({ probe: 1 })'
      }
    ]);
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);

    await act(async () => {
      fireEvent.dblClick(screen.getByTestId(`tree-node-${COLL_ID}`));
    });

    const addQueryCalls = captured.tabCalls.filter((t) => t.name === 'addQuery');
    expect(addQueryCalls).toHaveLength(1);
    // `allowAutorun` does not reach the procedure: it is the write's own flag, stripped before the
    // call and turned into `markTabAsFreshlyCreated`.
    expect(addQueryCalls[0]?.vars).toMatchObject({
      code: 'db.collection("orders").findOne({ probe: 1 })'
    });
  });

  it('the add-connection button opens the connection modal', async () => {
    await renderSidebar();

    fireEvent.click(screen.getByTestId('sidebar-add-connection-btn'));

    expect(mockOpenModal).toHaveBeenCalledWith('add-connection', { mode: 'add' });
  });
});

const anchors = () =>
  Array.from(document.body.children).filter(
    (el) => el instanceof HTMLElement && el.style.position === 'fixed' && el.style.width === '0px'
  ) as HTMLElement[];

/** Right-click a tree row and let the model, the anchor and the menu settle. */
async function rightClick(treeId: string, at = { clientX: 40, clientY: 60 }) {
  await act(async () => {
    fireEvent.contextMenu(screen.getByTestId(`tree-node-${treeId}`), at);
  });
}

const menuItem = (label: string) => screen.getByText(label);

describe('Sidebar bridge — the context menu', () => {
  it('creates a positioned anchor and renders the controller’s model', async () => {
    // Drop the anchor's layout effect and `Menu` opens at the origin; drop the
    // `use(api.menuSections)` and it opens empty. The labels are the real builder's.
    await renderSidebar();

    await rightClick(CONN_TREE_ID);

    expect(menuItem('Refresh Databases')).toBeInTheDocument();
    expect(menuItem('Delete Connection')).toBeInTheDocument();
    expect(anchors()).toHaveLength(1);
    expect(anchors()[0]!.style.top).toBe('60px');
    expect(anchors()[0]!.style.left).toBe('40px');
  });

  /**
   * The anchor's phase is gated by the source scan above, and only by it. A passive effect would
   * paint one frame with `open` true, the items rendered and `anchorEl` null, which makes `Menu`
   * skip its positioning entirely (`components/menu/index.tsx`). A behavioral case cannot gate
   * this: `flushSync(() => fireEvent.contextMenu(…))` finds the anchor whichever phase creates it,
   * because the nested sync update makes React drain the passive queue inside the same
   * `flushSync`. Demoting the effect turns the scan red and nothing else.
   */
  it('a menu item’s click reaches the react-query wrapper and shows the row spinner', async () => {
    // The whole round trip in one case: real resolver → real model → real handler → the pushed
    // `useSyncDatabases` wrapper → the pushed refetch, with the loading key observable as
    // the row's spinner while it runs.
    await renderSidebar();
    await rightClick(CONN_TREE_ID);

    await act(async () => {
      fireEvent.click(menuItem('Refresh Databases'));
    });

    expect(syncSpies.refreshDatabases).toEqual([{ connectionId: CONN_ID }]);
    // The refresh re-reads its list's details, not the profiles.
    expect(captured.connectionsRefetch).toBe(0);
    // A refresh toasts no success: the list changing is the answer.
    expect(mockToast.success).not.toHaveBeenCalled();
    // Settled: the loading key is cleared, so the row's refresh button is not left spinning.
    expect(screen.getByTestId(`tree-refresh-${CONN_TREE_ID}`)).not.toHaveAttribute('data-busy');
  });

  it('a menu item’s click closes the menu and removes the anchor', async () => {
    await renderSidebar();
    await rightClick(CONN_TREE_ID);
    expect(anchors()).toHaveLength(1);

    await act(async () => {
      fireEvent.click(menuItem('Edit Connection'));
    });

    expect(screen.queryByText('Edit Connection')).not.toBeInTheDocument();
    expect(anchors()).toHaveLength(0);
  });

  it('the twelve modal opens arrive through the one pushed command', async () => {
    // Drop `openMenuModalCommand`'s push and every one of them becomes a silent no-op:
    // the controller's `openMenuModalCommand.value?.(…)` swallows a `null`.
    await renderSidebar();
    await rightClick(CONN_TREE_ID);

    await act(async () => {
      fireEvent.click(menuItem('Edit Connection'));
    });

    // A registry open — `(id, props)`, not `{ id, content }`. The props are the safe view.
    await waitFor(() =>
      expect(mockOpenModal).toHaveBeenCalledWith('edit-connection', {
        mode: 'edit',
        profile: expect.objectContaining({ availability: 'available' })
      })
    );
  });

  it('a pushed modal open carries its props into the registry call', async () => {
    // The ids are asserted elsewhere, but the props are the half of these opens that only this
    // file can see: the controller test stops at the request object, so a `currentDbName: ''` in
    // the switch below would leave every other case green and open the rename dialog with an empty
    // field. One representative open is enough to gate the request→props hand-off; the request
    // shapes themselves are the controller suite's.
    //
    // The props are the second argument, not a rendered element's `props`, which is what lets the
    // tree construct the modal's controller.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID]);
    await rightClick(DB_ID);

    await act(async () => {
      fireEvent.click(menuItem('Rename'));
    });

    const open = mockOpenModal.mock.calls.find(([id]) => id === 'rename-database');
    expect(open).toBeDefined();
    expect(open![1]).toEqual({
      connectionId: CONN_ID,
      connectionName: 'Local',
      currentDbName: DB_NAME
    });
  });

  it('cluster monitor reaches the inline tab mutation through its pushed command', async () => {
    // The push has to be gated on the *call*, not on the absence of an error: the
    // controller's `addClusterMonitorTabCommand.value?.(…)` swallows a `null` silently, so
    // "no error toast" is true whether the push exists or not.
    await renderSidebar();
    await rightClick(CONN_TREE_ID);

    await act(async () => {
      fireEvent.click(menuItem('Cluster Monitor'));
    });

    expect(captured.tabCalls).toEqual([
      { name: 'addClusterMonitor', vars: { connectionId: CONN_ID, title: 'Monitor: Local' } }
    ]);
    expect(mockOpenModal).not.toHaveBeenCalled();
  });

  it('manage users reaches its own inline tab mutation', async () => {
    await renderSidebar();
    await rightClick(CONN_TREE_ID);

    await act(async () => {
      fireEvent.click(menuItem('Manage Users'));
    });

    expect(captured.tabCalls).toEqual([
      { name: 'addUserManagement', vars: { connectionId: CONN_ID, title: 'Users: Local' } }
    ]);
  });

  it('Create Index goes through deps.modals.openRegistry, not through openModal', async () => {
    // The one registry-form open in the menu, and the reason `openRegistry` exists: the
    // controller passes an id and props, and `ModalService`'s impl is the registry call.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    await rightClick(COLL_ID);

    await act(async () => {
      fireEvent.click(menuItem('Create Index'));
    });

    expect(mockOpenModal).toHaveBeenCalledWith('create-index', {
      connectionId: CONN_ID,
      connectionName: 'Local',
      dbName: DB_NAME,
      collectionName: 'orders'
    });
  });

  it('the snippets submenu fills in when snippets.getAll resolves after mount', async () => {
    // The menu computed reads the olas `snippets.getAll` data directly, so a
    // later resolution re-mints the submenu — the churn a frozen push would hide (the submenu
    // would show only "Customize…" for the life of the session). A new list arrives via a refetch.
    stores.snippets.set(undefined);
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    await rightClick(COLL_ID);
    // Hovering the parent row is what `Menu` opens a submenu on.
    await act(async () => {
      fireEvent.mouseEnter(menuItem('Snippets'));
    });
    expect(screen.queryByText('Count docs')).not.toBeInTheDocument();

    await act(async () => {
      stores.snippets.set([
        {
          id: 's1',
          name: 'Count docs',
          code: 'db.collection("{{collectionName}}").countDocuments()',
          isDefaultQuery: false
        }
      ]);
      await snippetsQuery.invalidate();
    });

    expect(screen.getByText('Count docs')).toBeInTheDocument();
  });

  it('an unregistered confirm service stops a destructive item dead', async () => {
    // `deps.confirm.ask` resolves `false` when its bridge is not up — the documented
    // never-"go ahead" default — and the four destructive menu items depend on it.
    await renderSidebar();
    await rightClick(CONN_TREE_ID);

    await act(async () => {
      fireEvent.click(menuItem('Delete Connection'));
    });

    expect(captured.mutationCalls.some((m) => m.name === 'deleteConnection')).toBe(false);
    expect(favInvalidate).not.toHaveBeenCalled();
  });

  it('Delete Connection opens the delete confirmation by id, and writes nothing', async () => {
    await renderSidebar();
    await rightClick(CONN_TREE_ID);

    await act(async () => {
      fireEvent.click(menuItem('Delete Connection'));
    });

    expect(mockOpenModal).toHaveBeenCalledWith('delete-connection', {
      connectionId: CONN_ID,
      connectionName: 'Local'
    });
    expect(captured.mutationCalls.some((m) => m.name === 'deleteConnection')).toBe(false);
    expect(favInvalidate).not.toHaveBeenCalled();
    expect(shellInvalidateAll).not.toHaveBeenCalled();
  });

  it('removes the anchor from the document when the menu closes by clicking away', async () => {
    // The layout effect's cleanup. One effect removes the anchor on every close path (the opener,
    // the closer and an unmount), and this is the case that says the element does not accumulate
    // on `document.body`.
    await renderSidebar();
    await rightClick(CONN_TREE_ID);
    expect(anchors()).toHaveLength(1);

    // `Menu` attaches its click-outside listener behind a timeout so opening does not
    // immediately close it.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      fireEvent.mouseDown(document.body);
    });

    expect(anchors()).toHaveLength(0);
    expect(screen.queryByText('Refresh Databases')).not.toBeInTheDocument();
  });
});

describe('Sidebar bridge — the useCommand shim (sidebar.focusSearch)', () => {
  it('sidebar.focusSearch reveals the box, then focuses it after 50ms', async () => {
    vi.useFakeTimers();
    try {
      await renderSidebar();
      const input = screen.getByTestId('sidebar-search-input');
      // The box is rendered but not "visible" in the controller's sense yet.
      expect(document.activeElement).not.toBe(input);

      act(() => captured.commands.get('sidebar.focusSearch')?.());
      expect(document.activeElement).not.toBe(input);

      act(() => {
        vi.advanceTimersByTime(50);
      });

      expect(document.activeElement).toBe(input);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sidebar.focusSearch focuses and selects immediately once the box is visible', async () => {
    await renderSidebar();
    const input = screen.getByTestId('sidebar-search-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ord' } });
    input.blur();
    const select = vi.spyOn(input, 'select');

    act(() => captured.commands.get('sidebar.focusSearch')?.());

    expect(document.activeElement).toBe(input);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('does NOT register query.refreshCollection — the dispatch moved to the always-mounted App bridge (BACKLOG #16)', async () => {
    await renderSidebar();

    // This bridge unmounts when the sidebar is hidden, so a hotkey registered here would be dead
    // while the sidebar is hidden. The `query.refreshCollection` registration lives in
    // `useGlobalCommands` (called by the always-mounted App bridge), and the sidebar controller
    // persists (suspended when hidden), so its `refreshFocusedCollection` and
    // `ctx.on(refreshActiveCollection)` listener service the emit. The sidebar bridge does not own
    // this command.
    expect(captured.commands.has('query.refreshCollection')).toBe(false);

    // The remaining shim is unaffected.
    expect(captured.commands.get('sidebar.focusSearch')).toBeInstanceOf(Function);
  });
});

describe('Sidebar bridge — the DOM halves', () => {
  it('scrolls a navigated row into view through the rAF poll', async () => {
    const { events } = await renderSidebar();
    const scrollIntoView = vi.spyOn(
      screen.getByTestId(`tree-node-${CONN_TREE_ID}`),
      'scrollIntoView'
    );

    await act(async () => {
      events.navigateToConnection.emit({ connectionId: CONN_ID });
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  });

  it('cancels the rAF poll on unmount, so a late frame cannot scroll a dead tree', async () => {
    // The poll runs up to 30 frames looking for a row that may still be syncing. Without
    // the unmount `cancelAnimationFrame` it keeps querying — and calls
    // `api.clearFocusAfterDelay` on a disposed controller — after the sidebar is gone.
    const { events, unmount } = await renderSidebar();
    // Nothing to find, so the poll keeps rescheduling instead of settling on frame one.
    const querySelector = vi.spyOn(document, 'querySelector');

    await act(async () => {
      events.navigateToConnection.emit({ connectionId: 'not-in-the-tree' });
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(querySelector).toHaveBeenCalled();

    unmount();
    querySelector.mockClear();
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

    expect(querySelector).not.toHaveBeenCalled();
    querySelector.mockRestore();
  });

  it('removes the document mousedown listener on unmount', async () => {
    // Attached only while a row is focused, and it calls `api.setFocused(null)` — so a
    // listener that outlives the unmount writes to a disposed controller on every click
    // anywhere in the app.
    const { unmount } = await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-node-${COLL_ID}`));
    });
    const removed: string[] = [];
    const remove = vi.spyOn(document, 'removeEventListener').mockImplementation(((
      type: string,
      ...rest: unknown[]
    ) => {
      removed.push(type);
      return (Document.prototype.removeEventListener as unknown as (...a: unknown[]) => void).call(
        document,
        type,
        ...rest
      );
    }) as never);

    unmount();

    expect(removed).toContain('mousedown');
    remove.mockRestore();
  });

  it('clicking outside the focused row clears it', async () => {
    // The document-level mousedown listener, attached only while something is focused.
    // `bg-selection` is how `Tree` renders `focusedId`.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-node-${COLL_ID}`));
    });
    expect(screen.getByTestId(`tree-node-${COLL_ID}`).className).toContain('bg-selection');

    await act(async () => {
      fireEvent.mouseDown(document.body);
    });

    expect(screen.getByTestId(`tree-node-${COLL_ID}`).className).not.toContain('bg-selection');
  });

  it('keeps the focus when the mousedown lands on the focused row itself', async () => {
    // The first of the handler's two exemptions (`clickedId === focusedItemId`). The second
    // exemption has its own case below.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-node-${COLL_ID}`));
    });

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId(`tree-node-${COLL_ID}`));
    });

    expect(screen.getByTestId(`tree-node-${COLL_ID}`).className).toContain('bg-selection');
  });

  it('keeps the focus when the mousedown lands on a DIFFERENT collection row', async () => {
    // The second exemption, and the one that needs two collections to express at all: the
    // clear is skipped so the row's own click handler can MOVE focus rather than have it
    // cleared out from under the click. Without it the panel blinks empty between the press
    // and the click, which is what the exemption was written to stop.
    const OTHER_ID = `collection:${CONN_ID}${SEP}${DB_NAME}${SEP}invoices`;
    stores.connections.set([
      {
        ...CONNECTIONS[0],
        databases: [{ name: DB_NAME, collections: [{ name: 'orders' }, { name: 'invoices' }] }]
      }
    ]);
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    await act(async () => {
      fireEvent.click(screen.getByTestId(`tree-node-${COLL_ID}`));
    });

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId(`tree-node-${OTHER_ID}`));
    });

    // Still on the first row: the mousedown did not clear it, and the click that would move
    // it has not happened yet.
    expect(screen.getByTestId(`tree-node-${COLL_ID}`).className).toContain('bg-selection');
  });

  it('hovering a row shows its preview card after 600ms', async () => {
    // The hover extraction is the bridge's (`closest('[data-tree-id]')` + a `getRect`
    // thunk); the 600ms timer and the projection are the controller's.
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);
    expect(screen.queryByText('Right-click to calculate size stats')).not.toBeInTheDocument();

    vi.useFakeTimers();
    try {
      act(() => {
        fireEvent.mouseOver(screen.getByTestId(`tree-node-${COLL_ID}`));
      });
      expect(screen.queryByText('Right-click to calculate size stats')).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(600);
      });

      // A string only the collection card renders (its no-stats suggestion).
      expect(screen.getByText('Right-click to calculate size stats')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // The card must also work from the keyboard. The tree's focus is virtual: rows are scrolled into
  // view and never `.focus()`ed, so no focus event can carry a row id.
  // `Tree.onKeyboardFocusChange` is the substitute, and this drives it the way a keyboard user
  // does, by pressing keys on the tree container, not by calling the callback.
  it('walking the tree with the arrow keys shows the focused row preview card', async () => {
    await renderSidebar();
    await resolveUiState([CONN_TREE_ID, DB_ID]);

    const tree = screen.getByRole('tree');
    vi.useFakeTimers();
    try {
      // Down to the connection, then the database, then the collection — one `act` PER key. The
      // tree's ArrowDown reads `keyboardFocusedId` from state, so three keydowns batched into one
      // act all compute from the same stale value and land on the first row.
      act(() => {
        fireEvent.keyDown(tree, { key: 'ArrowDown' });
      });
      act(() => {
        fireEvent.keyDown(tree, { key: 'ArrowDown' });
      });
      act(() => {
        fireEvent.keyDown(tree, { key: 'ArrowDown' });
      });
      expect(tree.getAttribute('aria-activedescendant')).toContain(COLL_ID);

      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(screen.getByText('Right-click to calculate size stats')).toBeInTheDocument();

      // Tabbing out of the tree clears the cursor, which has to clear the card too.
      act(() => {
        fireEvent.blur(tree);
        vi.advanceTimersByTime(600);
      });
      expect(screen.queryByText('Right-click to calculate size stats')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Every pushed modal open, one case per branch. The context-menu round trips above assert one
 * representative open, because the request shapes belong to the controller suite. That does not
 * hold for the registry id: a representative case cannot see a wrong-but-existing id, such as
 * `import-collection`, which is a real registry key for a different modal. A wrong id opens the
 * neighbouring dialog against the right connection, and the user finds out after confirming it.
 *
 * These call the pushed commands directly off the api rather than through a right-click, because
 * the mapping is all that is under test: the menu that produces each request is the controller
 * suite's subject.
 */
describe('Sidebar bridge — the modal-open commands', () => {
  /** The api the bridge pushed its commands onto. */
  async function pushedApi() {
    const harness = testHarness();
    render(<Sidebar />, { wrapper: harness.wrapper });
    await act(async () => {});
    return harness.root.api.ensureSidebar();
  }

  /** Invokes one pushed command and returns the `(id, props)` it opened. */
  const openedBy = (run: () => void): [string, Record<string, unknown>] => {
    mockOpenModal.mockClear();
    act(() => {
      run();
    });
    expect(mockOpenModal).toHaveBeenCalledTimes(1);
    return mockOpenModal.mock.calls[0] as [string, Record<string, unknown>];
  };

  it('maps all thirteen menu requests to their registry id and props', async () => {
    const api = await pushedApi();
    const open = api.openMenuModalCommand.peek();
    expect(open).toBeTypeOf('function');
    const send = (request: any) => openedBy(() => open!(request));

    const view = { id: CONN_ID, availability: 'available' };
    expect(send({ kind: 'editConnection', profile: view })).toEqual([
      'edit-connection',
      { mode: 'edit', profile: view }
    ]);

    // `dbName: ''` is deliberate, and it is why this request carries no dbName of its own:
    // the database-level import dialog asks for the target database itself.
    expect(send({ kind: 'importDatabase', connectionId: CONN_ID })).toEqual([
      'import-database',
      { connectionId: CONN_ID, dbName: '' }
    ]);

    expect(
      send({ kind: 'createDatabase', connectionId: CONN_ID, connectionName: 'Local' })
    ).toEqual(['create-database', { connectionId: CONN_ID, connectionName: 'Local' }]);

    expect(
      send({
        kind: 'renameDatabase',
        connectionId: CONN_ID,
        connectionName: 'Local',
        currentDbName: DB_NAME
      })
    ).toEqual([
      'rename-database',
      { connectionId: CONN_ID, connectionName: 'Local', currentDbName: DB_NAME }
    ]);

    expect(send({ kind: 'exportDatabase', connectionId: CONN_ID, dbName: DB_NAME })).toEqual([
      'export-database',
      { connectionId: CONN_ID, dbName: DB_NAME }
    ]);

    // `import-collection` takes a database and asks which collection to import into;
    // `import-into-collection` is already pointed at one. Both ids exist, so swapping them opens a
    // working dialog that does the wrong thing.
    expect(
      send({ kind: 'importCollectionToDatabase', connectionId: CONN_ID, dbName: DB_NAME })
    ).toEqual(['import-collection', { connectionId: CONN_ID, dbName: DB_NAME }]);
    expect(
      send({
        kind: 'importIntoCollection',
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: 'orders'
      })
    ).toEqual([
      'import-into-collection',
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' }
    ]);

    expect(
      send({
        kind: 'createCollection',
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME
      })
    ).toEqual([
      'create-collection',
      { connectionId: CONN_ID, connectionName: 'Local', dbName: DB_NAME }
    ]);

    expect(
      send({
        kind: 'exportCollection',
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: 'orders'
      })
    ).toEqual([
      'export-collection',
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' }
    ]);

    expect(
      send({
        kind: 'generateData',
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: 'orders'
      })
    ).toEqual([
      'generate-data',
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' }
    ]);

    expect(
      send({
        kind: 'renameCollection',
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME,
        currentCollectionName: 'orders'
      })
    ).toEqual([
      'rename-collection',
      {
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME,
        currentCollectionName: 'orders'
      }
    ]);

    expect(
      send({
        kind: 'validationRules',
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME,
        collectionName: 'orders'
      })
    ).toEqual([
      'validation-rules',
      { connectionId: CONN_ID, connectionName: 'Local', dbName: DB_NAME, collectionName: 'orders' }
    ]);
  });

  it('opens the schema modal against the collection it was asked about', async () => {
    const api = await pushedApi();

    expect(
      openedBy(() =>
        api.openSchemaModalCommand.peek()!({
          connectionId: CONN_ID,
          dbName: DB_NAME,
          collectionName: 'orders'
        })
      )
    ).toEqual([
      'analyze-schema',
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' }
    ]);
  });

  it('turns a collection drag-copy into an export prefilled with the drop target', async () => {
    // Two connections in one request, the source the drag started on and the target it was dropped
    // on. The target has to arrive under `prefillTarget` rather than flat, or the dialog opens
    // with the source selected on both sides and the copy overwrites itself.
    const api = await pushedApi();

    expect(
      openedBy(() =>
        api.openCollectionCopyCommand.peek()!({
          connectionId: CONN_ID,
          dbName: DB_NAME,
          collectionName: 'orders',
          targetConnectionId: 'c2',
          targetDbName: 'staging'
        })
      )
    ).toEqual([
      'export-collection',
      {
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: 'orders',
        prefillTarget: { connectionId: 'c2', dbName: 'staging' }
      }
    ]);
  });

  it('turns a database drag-copy into an export prefilled with the target connection', async () => {
    const api = await pushedApi();

    expect(
      openedBy(() =>
        api.openDatabaseCopyCommand.peek()!({
          connectionId: CONN_ID,
          dbName: DB_NAME,
          targetConnectionId: 'c2'
        })
      )
    ).toEqual([
      'export-database',
      { connectionId: CONN_ID, dbName: DB_NAME, prefillTarget: { connectionId: 'c2' } }
    ]);
  });

  it('opens the connection dialog in add mode, not edit', async () => {
    // The same registry entry serves both, and `mode` is the only thing telling them apart:
    // in edit mode the dialog expects a `connection` prop it would not get here.
    const api = await pushedApi();

    expect(openedBy(() => api.openAddConnectionModalCommand.peek()!())).toEqual([
      'add-connection',
      { mode: 'add' }
    ]);
  });
});

/**
 * The forwarders on the view contract. `favorites`, `pinned` and the connections `tree` each hand
 * the view its own object. Five of those entries are identical across the three:
 * `onRenameFolder`, `onRemoveFolder`, `onToggleFolderCollapsed`, `onMoveNode` and `onCreateFolder`.
 * Four are the same call, because folders are addressed by node id, so the section is implied.
 * `onCreateFolder` is not: it names its section as a literal (`'favorites'`, `'pinned'`,
 * `'connections'`), and that literal is the only difference between three copy-pasted blocks.
 * Swap it and the "new folder" button in one section creates the folder in another, where
 * the user is not looking, so it reads as the button doing nothing. The contract cases above
 * assert those handlers are present; these assert where they go.
 *
 * The rest of this block is the same argument applied to the row actions, which the round-trip
 * cases reach only for the two with a rendered affordance in the default fixture (`onOpenQuery`,
 * `onUnpin`). `probeApi` is exposed so these cases can call the contract directly.
 */
describe('Sidebar bridge — the section forwarders', () => {
  it('gives each section its own name when a folder is created there', async () => {
    // Nothing else in the suite notices a swap of the two literals, because both handlers exist
    // and both reach `createFolder`.
    const probe = await renderWithContract();
    const createFolder = vi.spyOn(probeApi, 'createFolder');

    probe.controller.favorites.onCreateFolder?.(null);
    probe.controller.pinned.onCreateFolder?.(null);
    probe.controller.tree.onCreateFolder();

    expect(createFolder.mock.calls.map(([section]) => section)).toEqual([
      'favorites',
      'pinned',
      'connections'
    ]);
  });

  it('passes the parent through so a folder can be nested', async () => {
    // The optional parameter is what makes a subfolder possible; dropping it would put every
    // new folder at the section root and the nesting affordance would look broken.
    const probe = await renderWithContract();
    const createFolder = vi.spyOn(probeApi, 'createFolder');

    probe.controller.favorites.onCreateFolder?.('folder:parent');

    expect(createFolder).toHaveBeenCalledWith('favorites', 'folder:parent');
  });

  it('routes the four id-addressed folder actions straight through, from either section', async () => {
    // These four take no section by design: a folder id identifies its section, so the two
    // sections' copies are interchangeable and what matters is that the arguments survive in
    // order. `onMoveNode`'s three are the ones worth pinning: a parent and a sibling list are easy
    // to transpose, and the result is a folder reparented under its own sibling.
    const probe = await renderWithContract();
    const renameFolder = vi.spyOn(probeApi, 'renameFolder');
    const removeFolder = vi.spyOn(probeApi, 'removeFolder');
    const toggleFolderCollapsed = vi.spyOn(probeApi, 'toggleFolderCollapsed');
    const moveNode = vi.spyOn(probeApi, 'moveNode');

    probe.controller.favorites.onRenameFolder('folder:f1', 'Reports');
    probe.controller.pinned.onRenameFolder('folder:f2', 'Archive');
    probe.controller.favorites.onRemoveFolder('folder:f1');
    probe.controller.pinned.onRemoveFolder('folder:f2');
    probe.controller.favorites.onToggleFolderCollapsed('folder:f1', true);
    probe.controller.pinned.onToggleFolderCollapsed('folder:f2', false);
    probe.controller.favorites.onMoveNode('fav:q1', 'folder:f1', ['fav:q1', 'fav:q2']);
    probe.controller.pinned.onMoveNode('pin:c1', null, ['pin:c1']);

    expect(renameFolder.mock.calls).toEqual([
      ['folder:f1', 'Reports'],
      ['folder:f2', 'Archive']
    ]);
    expect(removeFolder.mock.calls).toEqual([['folder:f1'], ['folder:f2']]);
    expect(toggleFolderCollapsed.mock.calls).toEqual([
      ['folder:f1', true],
      ['folder:f2', false]
    ]);
    expect(moveNode.mock.calls).toEqual([
      ['fav:q1', 'folder:f1', ['fav:q1', 'fav:q2']],
      ['pin:c1', null, ['pin:c1']]
    ]);
  });

  it('sends a favourite’s edit and remove to their own api calls', async () => {
    // Adjacent entries taking similarly-shaped arguments: `onEdit` gets the whole favourite
    // and `onRemove` gets its id, so a crossed pair edits nothing or deletes the
    // wrong row.
    const probe = await renderWithContract();
    const onEditFavorite = vi.spyOn(probeApi, 'onEditFavorite');
    const onRemoveFavorite = vi.spyOn(probeApi, 'onRemoveFavorite');
    const favorite = {
      id: 'f1',
      type: 'query' as const,
      name: 'Active orders',
      code: 'db.orders.find({})',
      createdAt: '2026-01-01'
    };

    probe.controller.favorites.onEdit(favorite);
    probe.controller.favorites.onRemove('f1');

    expect(onEditFavorite).toHaveBeenCalledWith(favorite);
    expect(onRemoveFavorite).toHaveBeenCalledWith('f1');
  });

  it('keeps a pinned collection’s four positional arguments in order', async () => {
    // Four strings in a row, three of which are names — the one signature in this file where a
    // transposition cannot be caught by types. Swapping db and collection opens a tab against
    // a collection that does not exist, and the title is what the tab is called.
    const probe = await renderWithContract();
    const onOpenPinnedCollection = vi.spyOn(probeApi, 'onOpenPinnedCollection');

    probe.controller.pinned.onOpenCollection(CONN_ID, DB_NAME, 'orders', 'orders — Local');

    expect(onOpenPinnedCollection).toHaveBeenCalledWith(
      CONN_ID,
      DB_NAME,
      'orders',
      'orders — Local'
    );
  });

  it('turns a pinned row’s right-click into a row plus a pointer position', async () => {
    // The bridge's job on this one is to reshape the event: the controller wants `{x, y}`, and
    // reading `pageX/pageY` instead — or dropping the reshape — puts the menu at the origin.
    const probe = await renderWithContract();
    const onPinnedContextMenu = vi.spyOn(probeApi, 'onPinnedContextMenu');
    const pinnedRow = { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'orders' };

    // Two parameters, not three: the controller resolves the connection itself, looking it up from
    // `connections.value`.
    probe.controller.pinned.onContextMenu(
      { clientX: 120, clientY: 240 } as React.MouseEvent,
      pinnedRow
    );

    expect(onPinnedContextMenu).toHaveBeenCalledWith(pinnedRow, { x: 120, y: 240 });
  });

  it('cancels a pending preview when the pointer leaves either list', async () => {
    // Both sections, because each has its own `onMouseLeave` closure and the hover timer they
    // cancel is shared: a card left armed by one list opens over the other.
    const probe = await renderWithContract();
    const clearHover = vi.spyOn(probeApi, 'clearHover');

    probe.controller.pinned.onMouseLeave();
    probe.controller.tree.onMouseLeave();

    expect(clearHover).toHaveBeenCalledTimes(2);
  });

  it('separates a tree row’s keyboard activation from its click', async () => {
    // `Tree` calls `onActivate` for Enter and `onClick` for a click precisely so a collection
    // row can expand on Enter without expanding on a single click (see `TreeProps.onActivate`).
    // Wiring both to `onItemClick` would undo that at the bridge.
    const probe = await renderWithContract();
    const onItemActivate = vi.spyOn(probeApi, 'onItemActivate');
    const onItemClick = vi.spyOn(probeApi, 'onItemClick');

    probe.controller.tree.onActivate(DB_ID);

    expect(onItemActivate).toHaveBeenCalledWith(DB_ID);
    expect(onItemClick).not.toHaveBeenCalled();
  });
});

/**
 * `onTreeMouseOver` and `onPinnedMouseOver`: the DOM→itemId step in front of the 600ms preview
 * timer. The timer itself is covered through a real hover in "the DOM halves". These cases cover
 * the two extractors' rejection paths and the pinned list's key parsing.
 *
 * The failure modes are asymmetric and both silent. Failing to `clearHover()` on a
 * non-previewable target leaves a card armed for a row the pointer has already left, so it opens
 * over whatever is there 600ms later. The pinned extractor rebuilds a tree id out of a flat
 * `connectionId:dbName:collectionName` attribute, and the join at the end is what survives a
 * collection with a colon in its name, which Mongo permits and which would otherwise be
 * truncated into a preview of a collection that does not exist.
 */
describe('Sidebar bridge — the hover extractors', () => {
  /** A `React.MouseEvent` reduced to the one field an extractor reads. */
  const over = (target: Element) => ({ target }) as unknown as React.MouseEvent;

  /** A detached row carrying one attribute, for keys no fixture produces. */
  const rowWith = (attribute: string, value: string) => {
    const el = document.createElement('div');
    el.setAttribute(attribute, value);
    return el;
  };

  it('starts a hover for a previewable tree row', async () => {
    const probe = await renderWithContract();
    await resolveUiState([CONN_TREE_ID]);
    const startHover = vi.spyOn(probeApi, 'startHover');

    probe.controller.tree.onMouseOver(over(screen.getByTestId(`tree-node-${DB_ID}`)));

    expect(startHover).toHaveBeenCalledWith(DB_ID, expect.any(Function));
  });

  it('hands over a thunk, not a rect, so the card measures the row when it opens', async () => {
    // 600ms of scrolling can happen between the hover and the card, and a rect captured now
    // would position the card where the row *was*.
    const probe = await renderWithContract();
    await resolveUiState([CONN_TREE_ID]);
    const startHover = vi.spyOn(probeApi, 'startHover');
    const row = screen.getByTestId(`tree-node-${DB_ID}`);
    row.getBoundingClientRect = () => ({ top: 42 }) as DOMRect;

    probe.controller.tree.onMouseOver(over(row));

    const getRect = startHover.mock.calls[0]![1] as () => DOMRect;
    expect(getRect().top).toBe(42);
  });

  it('clears a pending hover when the pointer is over no row at all', async () => {
    // The gaps between rows and the section headers. Without the clear, the previous row's
    // card still opens.
    const probe = await renderWithContract();
    const clearHover = vi.spyOn(probeApi, 'clearHover');
    const startHover = vi.spyOn(probeApi, 'startHover');

    probe.controller.tree.onMouseOver(over(screen.getByTestId('sidebar-content')));

    expect(clearHover).toHaveBeenCalledTimes(1);
    expect(startHover).not.toHaveBeenCalled();
  });

  it('clears it for a row that has no preview to show', async () => {
    // The validation leaf is the one row of a collection that `isPreviewableNode` rejects. The
    // sibling `indexes:` and `schema:` rows all preview, so this is the single id shape that
    // reaches the guard's `false`.
    const probe = await renderWithContract();
    const clearHover = vi.spyOn(probeApi, 'clearHover');
    const startHover = vi.spyOn(probeApi, 'startHover');

    probe.controller.tree.onMouseOver(over(rowWith('data-tree-id', `validation:${COLL_ID}`)));

    expect(clearHover).toHaveBeenCalledTimes(1);
    expect(startHover).not.toHaveBeenCalled();
  });

  it('rebuilds a tree id from a pinned row’s flat key', async () => {
    const probe = await renderWithContract();
    const startHover = vi.spyOn(probeApi, 'startHover');
    const pinnedRow = screen
      .getByTestId('sidebar-section-pinned')
      .querySelector('[data-pinned-collection]') as HTMLElement;

    pinnedRow.getBoundingClientRect = () => ({ top: 77 }) as DOMRect;

    probe.controller.pinned.onMouseOver(over(pinnedRow));

    // The same id the tree would have produced for that collection — which is what lets one
    // hover card serve both lists.
    expect(startHover).toHaveBeenCalledWith(
      encodeTreeId('collection', CONN_ID, DB_NAME, 'orders'),
      expect.any(Function)
    );
    // And its own thunk measures the PINNED row, not the tree row for the same collection —
    // the two are in different lists and only one is under the pointer.
    expect((startHover.mock.calls[0]![1] as () => DOMRect)().top).toBe(77);
  });

  it('keeps a collection name that contains a colon whole', async () => {
    // Why the key is split and then re-joined rather than destructured into three. Mongo
    // allows a colon in a collection name, and truncating at the third segment would preview
    // a collection that does not exist — a card stuck on its spinner, not an error.
    const probe = await renderWithContract();
    const startHover = vi.spyOn(probeApi, 'startHover');

    probe.controller.pinned.onMouseOver(
      over(rowWith('data-pinned-collection', `${CONN_ID}:${DB_NAME}:audit:2026:q3`))
    );

    expect(startHover).toHaveBeenCalledWith(
      encodeTreeId('collection', CONN_ID, DB_NAME, 'audit:2026:q3'),
      expect.any(Function)
    );
  });

  it('clears the hover for a pointer that is between pinned rows', async () => {
    const probe = await renderWithContract();
    const clearHover = vi.spyOn(probeApi, 'clearHover');
    const startHover = vi.spyOn(probeApi, 'startHover');

    probe.controller.pinned.onMouseOver(over(screen.getByTestId('sidebar-section-pinned')));

    expect(clearHover).toHaveBeenCalledTimes(1);
    expect(startHover).not.toHaveBeenCalled();
  });

  it('clears it for a pinned row whose key is empty', async () => {
    // An empty attribute is falsy where a missing one is null, and the guard has to catch
    // both — `''.split(':')` yields one empty segment and would build a tree id for nothing.
    const probe = await renderWithContract();
    const clearHover = vi.spyOn(probeApi, 'clearHover');
    const startHover = vi.spyOn(probeApi, 'startHover');

    probe.controller.pinned.onMouseOver(over(rowWith('data-pinned-collection', '')));

    expect(clearHover).toHaveBeenCalledTimes(1);
    expect(startHover).not.toHaveBeenCalled();
  });
});
