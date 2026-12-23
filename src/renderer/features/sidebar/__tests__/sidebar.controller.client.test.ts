/**
 * The Sidebar controller suite. The controller takes `trpc`, `toast`, `kv`, `log` and `events`
 * through `ctx.deps`, so a plain object is the whole harness.
 *
 * Things this file pins because deleting them is otherwise free:
 *
 * - the expansion **seed latch** (a value comparison passes a weaker version of these pins and
 *   then wipes local expansion whenever the server value genuinely changes);
 * - the seed writing through the *raw* signal, so seeding never echoes back to the sidecar;
 * - `expandedItems.peek()` in the search auto-expand effect: a tracked read there is an
 *   infinite loop, not a style choice;
 * - the previous-value guard on the folder reconcile;
 * - the preview rect being measured when the card shows, not when the pointer arrives;
 * - three timers cancelled on dispose *and* on supersession;
 * - no abort signal reaches a folder write.
 */

import { createTestController } from '@kontsedal/olas-core/testing';
import {
  cachedResourcesQuery,
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import {
  collectionValidationQuery,
  pinnedCollectionsQuery
} from '@renderer/data/queries/connections/connectionTree';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { sidebarTreeQuery } from '@renderer/data/queries/sidebarTree';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getUiStateQuery } from '@renderer/data/queries/uiState';
import { getShellQuery } from '@renderer/data/queries/workspace';
import type { SidebarRowLabel } from '@renderer/features/sidebar/rows/sidebar.rows';
import { createAppEvents } from '@renderer/platform/events';
import { registerToastService } from '@renderer/platform/services';
import { encodeTreeId } from '@renderer/utils/treeIds';
import * as snippetCode from '@renderer/workspace/snippetCode';
import type { CatalogListingState } from '@shared/providers/mongodb/mongoCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { highlightEveryRow, mockCallsOf } from '@tests/helpers/client/menuInertness';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  cachedResourcesFrom,
  descriptionFrom,
  descriptionsFrom,
  profilesFrom
} from '../../../../../.storybook/fixtures/catalogFromTree';

/**
 * The shared `addQueryTab` write formats the code before sending it. Stubbed to identity so the
 * `code:` assertions keep asserting what the controller chose; the formatting itself is covered
 * in `data/writes/__tests__/tabs.client.test.ts`.
 */
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { sidebarController } from '@renderer/features/sidebar/sidebar.controller';
import type { CollapsedSections } from '@renderer/features/sidebar/sidebar.types';
import { hiddenRowId } from '@renderer/features/sidebar/utils/hiddenRowIds';
import { statusRowId } from '@renderer/features/sidebar/utils/treeIdHelpers';
import {
  clickhouseDatabaseLocator,
  clickhouseRevealPath
} from '@shared/providers/clickhouse/clickhouseNavigation';
import { postgresqlRevealPath } from '@shared/providers/postgresql/postgresqlNavigation';
import { redisRevealPath } from '@shared/providers/redis/redisNavigation';

/**
 * The active tab's body (dbName, result.collectionName, code, title) is read from `tabGetQuery`.
 * Once a workspace with an `activeTabId` of `t1` is set, the controller binds the `tab.get`
 * client. This seeds that entry (module-scope `setData` fans out to bound clients only; `cancel`
 * settles the never-resolving bind fetch).
 */
function injectActiveTab(body: Record<string, unknown>) {
  tabGetQuery.setData(
    't1',
    () => ({ id: 't1', type: 'query', title: 'x', code: '', ...body }) as never
  );
  tabGetQuery.cancel('t1');
}

/** A PostgreSQL and a ClickHouse table a Browse draft came from. */
const PG_TABLE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
} as const;
const CH_TABLE = { ...clickhouseDatabaseLocator('events'), kind: 'table', name: 'hits' } as const;

const CONN_ID = 'conn-1';
const DB_NAME = 'shop';
const COLL_NAME = 'orders';
const COLL_ID = encodeTreeId('collection', CONN_ID, DB_NAME, COLL_NAME);
const DB_ID = encodeTreeId('db', CONN_ID, DB_NAME);
const CONN_TREE_ID = `connection:${CONN_ID}`;

/**
 * Fixtures live at module scope on purpose: a fresh object literal per read can exhaust memory
 * in a controller suite, and several assertions here compare by identity.
 */
/** What `providerProfiles.get` answers for the menu's Edit. */
const EDIT_VIEW = {
  id: 'c1',
  providerId: 'mongodb',
  availability: 'available',
  configRevision: 1,
  profile: { providerId: 'mongodb', name: 'Local' },
  secrets: {
    password: 'stored',
    sshPassword: 'none',
    x509CertificatePassphrase: 'none',
    awsSecretAccessKey: 'none',
    awsSessionToken: 'none'
  },
  sshHostKey: null
};

const CONNECTIONS = [
  {
    id: CONN_ID,
    name: 'Local',
    uri: 'mongodb://localhost:27017',
    color: '#ff0000',
    databases: [
      {
        name: DB_NAME,
        collections: [
          { name: COLL_NAME, schema: { sampleSize: 100, analyzedAt: '2026-01-01' } },
          { name: 'users' }
        ]
      }
    ]
  }
];

const EMPTY_CONNECTIONS = [{ id: CONN_ID, name: 'Local', uri: 'mongodb://x', databases: [] }];

/**
 * A separate fixture rather than indexes on `CONNECTIONS`: an `index` context-menu target
 * only resolves when the row exists in the tree, and adding indexes to the shared list
 * would change the projection assertions above it.
 */
const CONNECTIONS_WITH_INDEX = [
  {
    id: CONN_ID,
    name: 'Local',
    uri: 'mongodb://localhost:27017',
    databases: [
      {
        name: DB_NAME,
        sizeStats: { dataSize: 1, storageSize: 2, indexSize: 3, calculatedAt: '2026-01-01' },
        collections: [
          {
            name: COLL_NAME,
            indexes: [{ name: 'total_-1', key: { total: -1 } }],
            sizeStats: {
              dataSize: 1,
              storageSize: 2,
              documentCount: 3,
              avgDocumentSize: 4,
              totalIndexSize: 5,
              calculatedAt: '2026-01-01'
            },
            validation: { level: 'strict', action: 'error' }
          }
        ]
      }
    ]
  }
];

/**
 * A default snippet (its `{{collectionName}}` interpolates) plus one non-default row. The
 * controller derives `getDefaultCode` (the default row, interpolated) and the context-menu
 * submenu (the non-default rows) from this list via the real `workspace/snippetCode` helpers, so the
 * fixture carries `isDefaultQuery` for both paths.
 */
const SNIPPETS = [
  {
    id: 'snip-default',
    name: 'Find',
    description: '',
    code: 'db.collection("{{collectionName}}").find({})',
    order: 0,
    isDefaultQuery: true
  },
  {
    id: 'snip-1',
    name: 'Count documents',
    description: '',
    code: 'db.collection("orders").countDocuments()',
    order: 1,
    isDefaultQuery: false
  }
];

const PIN = { id: 'pin-1', connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME };
const PINNED = [PIN];

const FAVORITE = {
  id: 'fav-1',
  type: 'query' as const,
  name: 'All orders',
  connectionId: CONN_ID,
  dbName: DB_NAME,
  code: 'db.collection("orders").find({})',
  createdAt: '2026-01-01'
};
const FAVORITES = [FAVORITE];

/** `true` means *collapsed* in `uiState`'s map, so this is every section shut. */
const ALL_COLLAPSED: CollapsedSections = { favorites: true, pinned: true, connections: true };

/** The `uiState.get` shape a test seeds through `getUiStateQuery.setData`. */
const DEFAULT_UI_STATE = {
  sidebarWidth: 20,
  sidebarVisible: true,
  expandedTreeItems: [] as string[],
  collapsedSections: { favorites: false, pinned: false, connections: false } as CollapsedSections,
  mainWindowBounds: undefined
};

/** Records the second argument of every write, so "no signal" is checkable. */
function makeSidecar(
  sections: Record<string, any[]> = {},
  statuses: Record<string, 'online' | 'offline'> = {},
  resolveUiState = false,
  workspace: any = { tabs: {} }
) {
  const signals: unknown[] = [];
  const write = (name: string) =>
    vi.fn(async (_input: unknown, opts?: unknown) => {
      signals.push(opts);
      return { ok: name };
    });
  const refreshDatabases = write('refreshDatabases');
  const refreshCollections = write('refreshCollections');
  const refreshIndexes = write('refreshIndexes');
  return {
    signals,
    sidebarTree: {
      createFolder: { mutate: write('createFolder') },
      renameFolder: { mutate: write('renameFolder') },
      removeNode: { mutate: write('removeNode') },
      toggleCollapsed: { mutate: write('toggleCollapsed') },
      moveNode: { mutate: write('moveNode') },
      getBySection: {
        query: vi.fn(async (input: { section: string }) => sections[input.section] ?? [])
      }
    },
    uiState: {
      // A SQL connection's tree options; a reject reads as the default options.
      getProviderState: { query: vi.fn(async () => Promise.reject(new Error('none'))) },
      // The tree's Hide and Show Again.
      setTreeVisibility: { mutate: vi.fn(async (_input: unknown) => undefined) },
      // `uiState.get` is olas-owned: the controller subscribes it via `createQuery` for
      // `collapsedSections` and the expansion seed. It never resolves by default, so the seed
      // effect does not fire from a phantom fetch, which would restore the default
      // `expandedTreeItems: []` and clobber an expansion done before it. Tests seed synchronously
      // via `seedUiState` (`setData`); the seed-from-data path has its own wiring test.
      // `resolveUiState` opts into a lazily resolving fetch for the poll test, whose `waitForIdle`
      // must settle.
      get: {
        query: resolveUiState
          ? vi.fn(async () => {
              await Promise.resolve();
              return uiStateHolder;
            })
          : vi.fn(
              () =>
                new Promise<typeof DEFAULT_UI_STATE>((res) => {
                  resolveUiStateFetch = res;
                })
            )
      },
      updateCollapsedSections: { mutate: write('updateCollapsedSections') },
      updateExpandedTreeItems: { mutate: write('updateExpandedTreeItems') },
      /**
       * The controller owns the empty-state panel as a 0-or-1 collection, and that member
       * subscribes all five preference reads and writes them on a toggle. `setup()` seeds the
       * profile rows after construction, so the member is built transiently in every case
       * regardless of the connection fixture. These reads must settle, or the fake-timer poll
       * cases below never reach idle. Nothing here asserts on a stored preference (the panel's
       * own tests do); the write spies are real so the lifetime cases can drive an optimistic
       * override.
       */
      getTelemetryEnabled: { query: vi.fn(async () => undefined) },
      getTipsEnabled: { query: vi.fn(async () => undefined) },
      getAutoUpdateEnabled: { query: vi.fn(async () => undefined) },
      getAutoSchemaAnalysis: { query: vi.fn(async () => undefined) },
      getSchemaSampleSize: { query: vi.fn(async () => undefined) },
      setTelemetryEnabled: { mutate: write('setTelemetryEnabled') },
      setTipsEnabled: { mutate: write('setTipsEnabled') },
      setAutoUpdateEnabled: { mutate: write('setAutoUpdateEnabled') },
      setAutoSchemaAnalysis: { mutate: write('setAutoSchemaAnalysis') },
      setSchemaSampleSize: { mutate: write('setSchemaSampleSize') }
    },
    favoriteQueries: {
      updateLastUsed: { mutate: write('updateLastUsed') },
      // `onRemoveFavorite` calls the shared `data/writes/favorites.ts` write with
      // `ctx.deps.trpc`, so the procedure itself is the seam this suite watches.
      remove: {
        mutate: vi.fn(async (input: unknown, opts?: unknown) => {
          await write('remove')(input, opts);
          return { tabIds: [] };
        })
      },
      // The controller subscribes `getAll` via `createQuery`. Lazy-resolves the holder
      // (like the pinned one) so a `waitForIdle` fetch settles and reads the `setFavorites` seed.
      getAll: {
        query: vi.fn(async () => {
          await Promise.resolve();
          return favoritesHolder;
        })
      }
    },
    // `snippets.getAll` subscribed via `createQuery`. Same lazy holder shape.
    snippets: {
      getAll: {
        query: vi.fn(async () => {
          await Promise.resolve();
          return snippetsHolder;
        })
      }
    },
    /**
     * `workspace.get`: the reuse-or-open decision in the shared `openFavorite` fetches the whole
     * workspace here, so the procedure is this suite's seam.
     */
    workspace: { get: { query: vi.fn(async () => workspace) } },
    // The active-tab highlight reads the active tab's BODY from
    // `tabGetQuery` (fed by this fetcher). Never-resolving so a bind cannot clobber an
    // `injectActiveTab` seed.
    tab: {
      get: { query: vi.fn(() => new Promise<never>(() => {})) },
      // The activate and the four creators are shared `data/writes/tabs.ts` writes called with
      // `ctx.deps.trpc`, so the procedures are the seam this suite watches.
      activate: { mutate: write('activate') },
      addQuery: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'new-tab' })) },
      addMarkdown: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'new-md' })) },
      addClusterMonitor: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'monitor' })) },
      addUserManagement: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'users' })) }
    },
    /**
     * The writes the context menu calls. `clearCollection` answers with a `deletedCount`, because
     * its toast is built from the write's own result rather than from the refreshed tree.
     */
    /** The profile delete and disconnect. */
    providerProfiles: {
      // `list` and `get` serve `profilesQuery`, subscribed by this controller, from the rows
      // `setConnections` holds, so each `await refetchConnections()` resolves to the seeded rows.
      // `setup()` clears both mocks after construction, so every later call IS a refetch.
      ...fakeProfileRoutes(() => connectionsHolder),
      disconnect: { mutate: write('disconnect') },
      delete: { mutate: write('deleteConnection') },
      trustHostKey: { mutate: write('trustHostKey') }
    },
    connectionTree: {
      getConnectionStatuses: { query: vi.fn(async () => statuses) },
      connect: { mutate: write('connect') },
      calculateDbSize: { mutate: write('calculateDbSize') },
      calculateCollectionStats: { mutate: write('calculateCollectionStats') },
      deleteCollection: { mutate: write('deleteCollection') },
      clearCollection: {
        mutate: vi.fn(async (_input: unknown, opts?: unknown) => {
          signals.push(opts);
          return { deletedCount: 3 };
        })
      },
      dropDatabase: { mutate: write('dropDatabase') },
      dropIndex: { mutate: write('dropIndex') },
      rebuildIndex: { mutate: write('rebuildIndex') },
      removeCollectionValidation: { mutate: write('removeCollectionValidation') }
    },
    providerCatalog: {
      // The controller subscribes `listPins` via `createQuery`. Resolves the `pinnedHolder`
      // LAZILY (after a microtask), so it reads whatever `setPinned` set during the synchronous
      // `setup()` and a `waitForIdle` fetch settles rather than hanging. Unpin reads it too.
      listPins: {
        query: vi.fn(async () => {
          await Promise.resolve();
          return pinnedHolder;
        })
      },
      pin: { mutate: write('pin') },
      unpin: { mutate: write('unpin') },
      /**
       * One listing from the seeded tree. Its state is `listingsHolder`'s for the list, else
       * `complete` and just listed when the tree holds rows, else `never`. With `refresh` it first
       * calls the spy of the listing (`refreshDatabases` or `refreshCollections`), whose rejection
       * is the refresh's failure, and the listing is then `complete`.
       */
      listChildren: {
        query: vi.fn(async (input: ListChildrenInput, opts?: unknown) => {
          await Promise.resolve();
          if (input.refresh) {
            if (input.parent === null) {
              await refreshDatabases({ connectionId: input.connectionId }, opts);
            } else {
              await refreshCollections(
                { connectionId: input.connectionId, dbName: input.parent.database },
                opts
              );
            }
            listingsHolder[listingKey(input)] = { state: 'complete', listedAt: Date.now() };
          }
          return pageFor(input);
        })
      },
      /**
       * One listing's details from the seeded tree. A list whose listing shows no rows
       * (`unverified`, `never`) describes none, as the route leaves them out.
       */
      describeChildren: {
        query: vi.fn(async (input: ListChildrenInput) => {
          await Promise.resolve();
          return descriptionsFor(input);
        })
      },
      /**
       * One description; with `refresh` (a collection's indexes) it first calls the
       * `refreshIndexes` spy, whose rejection is the refresh's failure, and the indexes listing is
       * then `complete`.
       */
      describe: {
        query: vi.fn(async (input: DescribeInput, opts?: unknown) => {
          await Promise.resolve();
          const { connectionId, locator } = input;
          if (input.refresh && locator.kind === 'collection') {
            await refreshIndexes(
              { connectionId, dbName: locator.database, collectionName: locator.collection },
              opts ?? {}
            );
            indexListingsHolder[`${connectionId}|${locator.database}|${locator.collection}`] = {
              state: 'complete',
              listedAt: Date.now()
            };
          }
          // The same description `describeChildren` gives, with the holders' listing states.
          if (locator.kind === 'collection') {
            return descriptionsFor({
              connectionId,
              parent: { database: locator.database },
              refresh: false
            }).items.find((d: any) => d.locator.collection === locator.collection);
          }
          return descriptionFrom(connectionsHolder, input);
        })
      },
      /** Every cached row of the seeded tree, one page (the search's read). */
      listCachedResources: {
        query: vi.fn(async (input: { pageSize: number; cursor?: string }) => {
          await Promise.resolve();
          return cachedResourcesFrom(connectionsHolder, input);
        })
      }
    },
    /** The spies a listing refresh reaches, aliased as `commands.refresh*`. */
    refreshDatabases,
    refreshCollections,
    refreshIndexes
  };
}

type DescribeInput = {
  connectionId: string;
  locator: { kind: 'database' | 'collection'; database: string; collection?: string };
  refresh?: boolean;
};

/** Each indexes listing's state and time, by `connectionId|database|collection`. */
let indexListingsHolder: Record<string, { state: CatalogListingState; listedAt: number | null }> =
  {};
/** Set one indexes listing's state and time, and re-read its database's details. */
const setIndexListing = (
  connectionId: string,
  database: string,
  collection: string,
  state: CatalogListingState,
  listedAt: number | null = state === 'never' ? null : Date.now()
) => {
  indexListingsHolder[`${connectionId}|${database}|${collection}`] = { state, listedAt };
  void catalogDescriptionsQuery.invalidate(connectionId, database);
};

/** `describeChildren` from the seeded tree, with the holders' listing states. */
function descriptionsFor(input: ListChildrenInput) {
  const page = descriptionsFrom(connectionsHolder, input);
  const listing = pageFor(input).listing;
  const shown = listing.state === 'complete' || listing.state === 'stale';
  return {
    listing,
    items: shown
      ? page.items.map((d: any) => {
          if (d.kind !== 'collection') return d;
          const held =
            indexListingsHolder[
              `${input.connectionId}|${d.locator.database}|${d.locator.collection}`
            ];
          const indexListing =
            held ??
            (d.indexes.length > 0
              ? { state: 'complete' as const, listedAt: Date.now() }
              : { state: 'never' as const, listedAt: null });
          const indexesShown = indexListing.state === 'complete' || indexListing.state === 'stale';
          return { ...d, listing: indexListing, indexes: indexesShown ? d.indexes : [] };
        })
      : []
  };
}

type ListChildrenInput = {
  connectionId: string;
  parent: { database: string } | null;
  refresh: boolean;
};

/** Each listing's state and time, by `connectionId|database`; unset reads from the tree. */
let listingsHolder: Record<string, { state: CatalogListingState; listedAt: number | null }> = {};
const listingKey = (input: { connectionId: string; parent: { database: string } | null }) =>
  `${input.connectionId}|${input.parent?.database ?? ''}`;
/** Set one list's listing state and time, and re-read it. */
const setListing = (
  connectionId: string,
  database: string | null,
  state: CatalogListingState,
  listedAt: number | null = state === 'never' ? null : Date.now()
) => {
  listingsHolder[`${connectionId}|${database ?? ''}`] = { state, listedAt };
  void catalogListQuery.invalidate(connectionId, database);
};

function pageFor(input: ListChildrenInput) {
  const connection = connectionsHolder.find((c: any) => c.id === input.connectionId);
  const database = input.parent
    ? connection?.databases?.find((d: any) => d.name === input.parent?.database)
    : undefined;
  const rows: any[] = (input.parent ? database?.collections : connection?.databases) ?? [];
  const listing =
    listingsHolder[listingKey(input)] ??
    (rows.length > 0
      ? { state: 'complete' as const, listedAt: Date.now() }
      : { state: 'never' as const, listedAt: null });
  const shown = listing.state === 'complete' || listing.state === 'stale' ? rows : [];
  return {
    items: shown.map((row: any) =>
      input.parent
        ? {
            id: encodeTreeId('collection', input.connectionId, input.parent.database, row.name),
            locator: {
              providerId: 'mongodb',
              version: 1,
              kind: 'collection',
              database: input.parent.database,
              collection: row.name
            },
            kind: 'collection',
            name: row.name,
            parentId: encodeTreeId('db', input.connectionId, input.parent.database),
            hasChildren: true,
            metadata: { collectionType: 'collection' }
          }
        : {
            id: encodeTreeId('db', input.connectionId, row.name),
            locator: { providerId: 'mongodb', version: 1, kind: 'database', database: row.name },
            kind: 'database',
            name: row.name,
            parentId: null,
            hasChildren: true
          }
    ),
    nextToken: null,
    observedAt: listing.listedAt ?? Date.now(),
    complete: true,
    listing
  };
}

interface SetupOptions {
  connections?: any[];
  pinnedCollections?: any[];
  favoriteQueries?: any[];
  collapsedSections?: CollapsedSections;
  workspace?: any;
  sections?: Record<string, any[]>;
  statuses?: Record<string, 'online' | 'offline'>;
  storedSearchTerm?: string;
  /** Skip wiring the pushed commands, to observe a controller before its bridge runs. */
  wireCommands?: boolean;
  /** Let the `uiState.get` fetch resolve (default never-resolving), so `waitForIdle` settles. */
  resolveUiState?: boolean;
  failFolderWriteWith?: Error;
  /** What `deps.passwordPrompt.ask` resolves with, in order. `null` is a cancel. */
  passwordAnswers?: (string | null)[];
  /** What `deps.confirm.ask` resolves with — `false` is "the user cancelled". */
  confirmAnswer?: boolean;
  snippets?: Array<{
    id: string;
    name: string;
    description?: string;
    code: string;
    isDefaultQuery?: boolean;
  }>;
}

function setup(options: SetupOptions = {}) {
  uiStateHolder = { ...DEFAULT_UI_STATE };
  resolveUiStateFetch = null;
  const sidecar = makeSidecar(
    options.sections,
    options.statuses,
    options.resolveUiState,
    options.workspace ?? { tabs: {} }
  );
  if (options.failFolderWriteWith) {
    // All five, not just `createFolder`: the failure path is shared, so a case that drives
    // rename or move needs them rejecting too.
    const tree = sidecar.sidebarTree as unknown as Record<string, { mutate: unknown }>;
    for (const write of [
      'createFolder',
      'renameFolder',
      'removeNode',
      'toggleCollapsed',
      'moveNode'
    ]) {
      const entry = tree[write];
      if (entry) entry.mutate = vi.fn(async () => Promise.reject(options.failFolderWriteWith));
    }
  }

  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  const events = createAppEvents();
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const confirm = { ask: vi.fn(async (_options: unknown) => options.confirmAnswer ?? true) };
  /**
   * A QUEUE, not one value: the connect retry loop asks again after a rejected password, so a
   * single answer could not express "wrong, then right" and a test of the retry would have nothing
   * to drive it with. Falls back to `null` (a cancel) when it empties, which ends the loop rather
   * than hanging the test.
   */
  const promptAnswers = [...(options.passwordAnswers ?? [])];
  const passwordPrompt = {
    ask: vi.fn(async (_options: unknown) => promptAnswers.shift() ?? null)
  };
  const modals = { openRegistry: vi.fn(), close: vi.fn(), closeAll: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };

  const store = new Map<string, string>();
  if (options.storedSearchTerm !== undefined) {
    store.set('monghoul-collections-filter', options.storedSearchTerm);
  }
  const kv = {
    get: vi.fn((key: string) => store.get(key) ?? null),
    set: vi.fn((key: string, value: string | null) => {
      if (value === null) store.delete(key);
      else store.set(key, value);
    })
  };

  const commands = {
    /** Aliased so the assertions below keep reading as "the controller re-read the workspace". */
    refetchWorkspace: sidecar.workspace.get.query,
    /**
     * A listing refresh: `providerCatalog.listChildren` with `refresh`. The fake calls these first,
     * so a case reads them as "the controller listed the server", and makes one reject or wait to
     * drive a failure or a slow listing.
     */
    refreshDatabases: sidecar.refreshDatabases,
    refreshCollections: sidecar.refreshCollections,
    removeFavorite: sidecar.favoriteQueries.remove.mutate,
    addQueryTab: sidecar.tab.addQuery.mutate,
    addMarkdownTab: sidecar.tab.addMarkdown.mutate,
    addClusterMonitorTab: sidecar.tab.addClusterMonitor.mutate,
    addUserManagementTab: sidecar.tab.addUserManagement.mutate,
    openSchemaModal: vi.fn(),
    openMenuModal: vi.fn(),
    openCollectionCopy: vi.fn(),
    openDatabaseCopy: vi.fn(),
    openAddConnectionModal: vi.fn()
  };

  // The construction fetch reads the rows at once (a list read, then a view read per row), so
  // the holder is filled before it starts, or it lands empty over `setConnections`.
  connectionsHolder = options.connections ?? CONNECTIONS;
  const c = createTestController(sidebarController, {
    deps: {
      trpc: sidecar,
      toast,
      kv,
      log,
      events,
      confirm,
      passwordPrompt,
      modals,
      clipboard
    } as never,
    props: undefined as never
  });

  setConnections(options.connections ?? CONNECTIONS);
  setPinned(options.pinnedCollections ?? PINNED);
  setFavorites(options.favoriteQueries ?? FAVORITES);
  setSnippets(options.snippets ?? SNIPPETS);
  // Seed `collapsedSections` through the shared olas cache: `collapsedSections`
  // is a computed over `getUiStateQuery`, and `setData` is synchronous, so it reflects at once.
  if (options.collapsedSections) seedUiState({ collapsedSections: options.collapsedSections });
  if (options.workspace !== undefined) c.api.workspaceData.set(options.workspace);

  // The construction fetch has already been issued by `createQuery`; forget it, so a later call to
  // this fetcher means "the controller refetched the tree".
  sidecar.providerProfiles.list.query.mockClear();
  sidecar.providerProfiles.get.query.mockClear();

  if (options.wireCommands !== false) {
    c.api.openSchemaModalCommand.set(commands.openSchemaModal);
    c.api.openMenuModalCommand.set(commands.openMenuModal);
    c.api.openCollectionCopyCommand.set(commands.openCollectionCopy);
    c.api.openDatabaseCopyCommand.set(commands.openDatabaseCopy);
    c.api.openAddConnectionModalCommand.set(commands.openAddConnectionModal);
  }

  return {
    c,
    sidecar,
    toast,
    events,
    kv,
    store,
    log,
    commands,
    confirm,
    passwordPrompt,
    modals,
    clipboard
  };
}

type Controller = ReturnType<typeof setup>['c'];

/** Right-click a tree row: the real resolver, the real target, the real menu model. */
function openMenu(c: Controller, itemId: string) {
  c.api.onContextMenu(itemId, { x: 10, y: 20 });
  return c.api.menuSections.value;
}

/** Flatten the model to `id → item`, submenu children included. */
function itemsById(sections: ReturnType<typeof openMenu>) {
  const flat = new Map<string, any>();
  for (const section of sections) {
    for (const item of section.items) {
      flat.set(item.id, item);
      for (const child of item.children ?? []) flat.set(child.id, child);
    }
  }
  return flat;
}

/** Open the menu on `itemId` and click the item with `itemId`'s menu-local id. */
function clickMenuItem(c: Controller, treeId: string, menuItemId: string): unknown {
  const item = itemsById(openMenu(c, treeId)).get(menuItemId);
  if (!item) throw new Error(`no menu item "${menuItemId}" for "${treeId}"`);
  return item.onClick?.({} as never);
}

/** Let every microtask *and* macrotask settle, so an absence assertion means something. */
const drain = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

/**
 * Let the catalog reads land: the fake's reads wait one microtask each and use no timer, so a run
 * of microtasks settles them under fake timers too.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/**
 * Open the connection and its database and let their listings and details land. A closed list
 * shows no rows, so a case about the rows opens them first.
 */
async function openTree(c: Controller, ids: string[] = [CONN_TREE_ID, DB_ID]): Promise<void> {
  c.api.seedExpandedItems(ids);
  await settle();
}

/**
 * Drive the olas `providerCatalog.listPins`. Sets a holder the sidecar fetcher reads, so a
 * `waitForIdle` refetch resolves to the same value, and patches the entry with `setData`, so
 * synchronous reads see it at once.
 */
let pinnedHolder: any[] = [];
const setPinned = (rows: any[]) => {
  pinnedHolder = rows;
  pinnedCollectionsQuery.setData(() => rows);
};

/** Same shape for `favoriteQueries.getAll`. */
let favoritesHolder: any[] = [];
const setFavorites = (rows: any[]) => {
  favoritesHolder = rows;
  favoriteQueriesQuery.setData(() => rows);
};

/**
 * Same shape for the profile rows. The listings read the same rows (`pageFor`). The summaries
 * follow, as `profilesQuery`'s fetcher writes them in the app: the "any connection" gate reads them.
 */
let connectionsHolder: any[] = [];
const setConnections = (rows: any[]) => {
  connectionsHolder = rows;
  profilesQuery.setData(() => profilesFrom(rows) as any[]);
  providerProfilesListQuery.setData(
    () =>
      rows.map((row, sortOrder) => ({
        id: row.id,
        providerId: row.providerId ?? 'mongodb',
        name: row.name,
        color: row.color ?? null,
        sortOrder,
        configRevision: row.configRevision ?? 1,
        availability: 'available'
      })) as never
  );
  void catalogListQuery.invalidateAll();
  void catalogDescriptionsQuery.invalidateAll();
  void cachedResourcesQuery.invalidate();
};

/** Same shape for `snippets.getAll`. */
let snippetsHolder: any[] = [];
const setSnippets = (rows: any[]) => {
  snippetsHolder = rows;
  snippetsQuery.setData(() => rows);
};

/**
 * Same shape for `uiState.get`, but merged so a test can seed one field. The holder is what the
 * lazy fetcher resolves to, so a `waitForIdle` fetch settles to the same value rather than
 * clobbering; `setData` patches the entry so synchronous reads (`collapsedSections`, the seed
 * effect) see it at once.
 */
let uiStateHolder = { ...DEFAULT_UI_STATE };
const seedUiState = (partial: Partial<typeof DEFAULT_UI_STATE>) => {
  uiStateHolder = { ...uiStateHolder, ...partial };
  getUiStateQuery.setData(() => uiStateHolder);
};

/**
 * The default (non-`resolveUiState`) `uiState.get` fetcher is deferred but captures its resolver
 * here, so the stale-resume-refetch clobber test can land a value on the in-flight fetch. Left
 * unresolved it behaves like a never-resolving fetch.
 */
let resolveUiStateFetch: ((v: typeof DEFAULT_UI_STATE) => void) | null = null;

let invalidateAll: MockInstance;
let sectionInvalidate: MockInstance;
let sectionPrefetch: MockInstance;
/** The pin/unpin writers invalidate `providerCatalog.listPins` by key. */
let invalidatePinned: MockInstance;
/** The favorites writers invalidate `favoriteQueries.getAll` by key. */
let invalidateFavorites: MockInstance;
/** The delete cascade's structure refresh. */
let invalidateShell: MockInstance;

beforeEach(() => {
  pinnedHolder = [];
  favoritesHolder = [];
  snippetsHolder = [];
  listingsHolder = {};
  indexListingsHolder = {};
  // The catalog entries live on the module's engine, so one case's pages must not reach the
  // next: every entry is re-read on its next subscription.
  void catalogListQuery.invalidateAll();
  void catalogDescriptionsQuery.invalidateAll();
  void cachedResourcesQuery.invalidate();
  invalidateAll = vi
    .spyOn(sidebarTreeQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  sectionInvalidate = vi
    .spyOn(sidebarTreeQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  sectionPrefetch = vi.spyOn(sidebarTreeQuery, 'prefetch').mockResolvedValue([] as never);
  invalidatePinned = vi
    .spyOn(pinnedCollectionsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  invalidateFavorites = vi
    .spyOn(favoriteQueriesQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  invalidateShell = vi
    .spyOn(getShellQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  invalidateAll.mockRestore();
  sectionInvalidate.mockRestore();
  sectionPrefetch.mockRestore();
  invalidatePinned.mockRestore();
  invalidateFavorites.mockRestore();
  invalidateShell.mockRestore();
  vi.useRealTimers();
});

describe('sidebarController — the olas-owned reads', () => {
  it('falls back to stable empties before any section has loaded', () => {
    const { c } = setup();

    expect(c.api.favoritesTree.value).toEqual([]);
    expect(c.api.pinnedTree.value).toEqual([]);
    expect(c.api.connectionsTree.value).toEqual([]);
    expect(c.api.connectionStatuses.value).toEqual({});

    // Same identity on a second read: the bridge hands these straight to the view.
    expect(c.api.favoritesTree.value).toBe(c.api.favoritesTree.value);
    expect(c.api.connectionStatuses.value).toBe(c.api.connectionStatuses.value);

    c.dispose();
  });

  it('keeps the three sections separate', async () => {
    // One definition, three keyed subscriptions. The fetcher echoes the section it was asked for,
    // so a swapped `key` thunk shows up as a section rendering another's nodes.
    const { c } = setup({
      sections: {
        favorites: [{ id: 'favorites-node' }],
        pinned: [{ id: 'pinned-node' }],
        connections: [{ id: 'connections-node' }]
      }
    });

    await vi.waitFor(() => expect(c.api.favoritesTree.value).toEqual([{ id: 'favorites-node' }]));

    expect(c.api.pinnedTree.value).toEqual([{ id: 'pinned-node' }]);
    expect(c.api.connectionsTree.value).toEqual([{ id: 'connections-node' }]);
    c.dispose();
  });

  it('stops the 30s status poll on dispose', async () => {
    vi.useFakeTimers();
    const { c, sidecar } = setup();
    await vi.waitFor(() =>
      expect(sidecar.connectionTree.getConnectionStatuses.query).toHaveBeenCalledTimes(1)
    );

    c.dispose();
    await vi.advanceTimersByTimeAsync(90_000);

    // Hiding the sidebar disposes this controller, and the poll belongs to the entry.
    expect(sidecar.connectionTree.getConnectionStatuses.query).toHaveBeenCalledTimes(1);
  });
});

describe('sidebarController — the pushed reads', () => {
  it('exposes the three lists', () => {
    const { c } = setup();
    // The profiles, with no database tree.
    expect(c.api.connections.value).toEqual(profilesFrom(CONNECTIONS));
    expect(c.api.pinnedCollections.value).toEqual(PINNED);
    expect(c.api.favoriteQueries.value).toEqual(FAVORITES);
    c.dispose();
  });

  it("names a favorite's connection of any engine", () => {
    const { c } = setup();
    providerProfilesListQuery.setData(
      () =>
        [
          { id: CONNECTIONS[0]?.id, providerId: 'mongodb', name: 'Mongo', color: null },
          { id: 'pg-1', providerId: 'postgresql', name: 'Analytics', color: '#3b82f6' }
        ] as never
    );
    const names = c.api.favoriteConnections.value.map((row: { id: string; name: string }) => [
      row.id,
      row.name
    ]);
    // Every MongoDB connection, then each other engine's profile from the summaries.
    expect(names.slice(0, CONNECTIONS.length).map(([id]) => id)).toEqual(
      CONNECTIONS.map((row) => row.id)
    );
    expect(names.at(-1)).toEqual(['pg-1', 'Analytics']);
    expect(c.api.favoriteConnections.value.at(-1)).toMatchObject({ color: '#3b82f6' });
    c.dispose();
  });

  it('defaults all three to empty arrays when the queries have no data', () => {
    const { c } = setup();
    setConnections([]); // all three are olas reads now — an empty tree, not a cleared push
    setPinned([]);
    setFavorites([]);

    expect(c.api.connections.value).toEqual([]);
    expect(c.api.pinnedCollections.value).toEqual([]);
    expect(c.api.favoriteQueries.value).toEqual([]);
    expect(c.api.hasConnections.value).toBe(false);
    c.dispose();
  });

  it('hasConnections is false for an empty list', async () => {
    const { c } = setup({ connections: [] });
    expect(c.api.hasConnections.value).toBe(false);
    await drain();
    expect(c.api.hasConnections.value).toBe(false);
    c.dispose();
  });

  it('hasConnections is true with only a SQLite profile', async () => {
    // `connections` holds MongoDB's records only, so a SQLite-only user would get the get-started
    // panel instead of the list. The gate reads every engine's summaries.
    const { c } = setup({ connections: [{ id: 'sqlite-1', name: 'Local', providerId: 'sqlite' }] });
    await drain();
    expect(c.api.connections.value).toEqual([]);
    expect(c.api.hasConnections.value).toBe(true);
    c.dispose();
  });

  it('isLoading mirrors the connection read, both frames', async () => {
    // `isLoading` is the subscription's own flag. True from construction until the first fetch
    // settles, then false. The `setData` seed makes the rows readable but does not settle the
    // in-flight fetch. Both frames matter: the true one paints the sidebar's spinner instead of
    // the no-connections panel.
    const { c } = setup();
    expect(c.api.isLoading.value).toBe(true);
    await drain();
    expect(c.api.isLoading.value).toBe(false);
    c.dispose();
  });

  it('a section that arrives after construction reaches its reader', async () => {
    const { c } = setup({ sections: { favorites: [{ id: 'late' }] } });
    expect(c.api.favoritesTree.value).toEqual([]);

    await vi.waitFor(() => expect(c.api.favoritesTree.value).toEqual([{ id: 'late' }]));
    c.dispose();
  });

  it('an online status that arrives after construction mends the connection’s link icon', async () => {
    // Neither consumer of the status map is on the view contract, so this is the only place a
    // frozen read shows up. A connection with no pooled client draws a broken link, and one the
    // sidecar holds a client for draws a whole link (`renderIcon`). The row says `connected` as
    // data and `sidebarTreeNodes.client.test.tsx` checks the link it draws.
    //
    // **The fixture has to be non-empty.** A case that swaps the fetcher after the empty one has
    // resolved and then asserts `{}` is trivially true, and a frozen `statuses.data.peek()` passes
    // the whole suite.
    const { c } = setup({ statuses: { [CONN_ID]: 'online' } });
    const connected = () => (c.api.treeNodes.value[0]!.icon as { connected?: boolean }).connected;
    expect(c.api.connectionStatuses.value).toEqual({});
    expect(connected()).toBe(false);

    await vi.waitFor(() => expect(c.api.connectionStatuses.value).toEqual({ [CONN_ID]: 'online' }));

    expect(connected()).toBe(true);
    c.dispose();
  });

  it('an online status that arrives after construction reaches the hover card', async () => {
    // The card's `isOnline` is the second consumer, and it moves in the other direction —
    // so between the two cases both values of the map are observed reaching real output.
    const { c } = setup({ statuses: { [CONN_ID]: 'online' } });
    c.api.hoveredNode.set({ itemId: CONN_TREE_ID, rect: {} as DOMRect });
    expect((c.api.hoveredPreviewData.value!.data as { isOnline: boolean }).isOnline).toBe(false);

    await vi.waitFor(() => expect(c.api.connectionStatuses.value).toEqual({ [CONN_ID]: 'online' }));

    expect((c.api.hoveredPreviewData.value!.data as { isOnline: boolean }).isOnline).toBe(true);
    expect(c.api.treeNodes.value[0]!.icon).toMatchObject({ kind: 'item', connected: true });
    c.dispose();
  });
});

describe('sidebarController — search', () => {
  it('starts empty and hidden when nothing is stored', () => {
    const { c, kv } = setup();
    expect(c.api.searchTerm.value).toBe('');
    expect(c.api.searchVisible.value).toBe(false);
    // `kv.get` returns `null` on a miss.
    expect(kv.get).toHaveBeenCalledWith('monghoul-collections-filter');
    c.dispose();
  });

  it('seeds the term from kv and starts visible', () => {
    const { c } = setup({ storedSearchTerm: 'ord' });
    expect(c.api.searchTerm.value).toBe('ord');
    expect(c.api.searchVisible.value).toBe(true);
    c.dispose();
  });

  it('writes a term through to kv', () => {
    const { c, kv, store } = setup();
    c.api.setSearchTerm('users');
    expect(c.api.searchTerm.value).toBe('users');
    expect(kv.set).toHaveBeenCalledWith('monghoul-collections-filter', 'users');
    expect(store.get('monghoul-collections-filter')).toBe('users');
    c.dispose();
  });

  it('removes the key when the term is cleared', () => {
    // `set(key, value || null)`: the falsy-removes adaptation `kv`'s interface calls for.
    // `set(key, '')` would store an empty string, which is a different state.
    const { c, kv, store } = setup({ storedSearchTerm: 'x' });
    c.api.setSearchTerm('');
    expect(kv.set).toHaveBeenCalledWith('monghoul-collections-filter', null);
    expect(store.has('monghoul-collections-filter')).toBe(false);
    c.dispose();
  });

  it('toggles visibility both ways', () => {
    const { c } = setup();
    c.api.setSearchVisible(true);
    expect(c.api.searchVisible.value).toBe(true);
    c.api.setSearchVisible(false);
    expect(c.api.searchVisible.value).toBe(false);
    c.dispose();
  });

  it('matchCount counts the collections a term matches', async () => {
    const { c } = setup();
    expect(c.api.matchCount.value).toBe(0);
    // The search reads every cached row, which lands after a microtask or two.
    c.api.setSearchTerm('order');
    await settle();
    expect(c.api.matchCount.value).toBe(1);
    c.api.setSearchTerm('s');
    await settle();
    // Three highlighted rows: the `shop` database plus the `orders` and `users` collections.
    expect(c.api.matchCount.value).toBe(3);
    c.dispose();
  });

  /**
   * It counts every row whose own label the term highlights, not just collections.
   *
   * Counting `collsToShow.length` would be wrong in both directions: a term matching a connection
   * name alone would report `0` beside a tree that plainly shows the connection, and a term
   * matching a database name would report that database's whole collection list, because
   * matching a database reveals all of its children.
   */
  it('counts a connection-name match, which used to report zero', () => {
    const { c } = setup();
    c.api.setSearchTerm('Local');
    expect(c.api.matchCount.value).toBe(1);
    c.dispose();
  });

  it('counts a database-name match as ONE, not as its whole collection list', async () => {
    const { c } = setup();
    // `shop` is the database; it has two collections, neither of which contains "shop".
    c.api.setSearchTerm('shop');
    await settle();
    expect(c.api.matchCount.value).toBe(1);
    c.dispose();
  });
});

describe('sidebarController — section collapse', () => {
  it('defaults every section to expanded before uiState resolves', () => {
    const { c } = setup();
    expect(c.api.collapsedSections.value).toEqual({
      favorites: false,
      pinned: false,
      connections: false
    });
    c.dispose();
  });

  it('reflects the pushed collapsed map', () => {
    const { c } = setup({ collapsedSections: ALL_COLLAPSED });
    expect(c.api.collapsedSections.value).toEqual(ALL_COLLAPSED);
    c.dispose();
  });

  it.each(['favorites', 'pinned', 'connections'] as const)(
    'toggling %s sends the whole map with just that flag flipped',
    (section) => {
      const { c, sidecar } = setup();
      c.api.toggleSection(section);
      expect(sidecar.uiState.updateCollapsedSections.mutate).toHaveBeenCalledWith({
        sections: {
          favorites: section === 'favorites',
          pinned: section === 'pinned',
          connections: section === 'connections'
        }
      });
      c.dispose();
    }
  );

  it('toggling a collapsed section expands it again', () => {
    const { c, sidecar } = setup({ collapsedSections: ALL_COLLAPSED });
    c.api.toggleSection('pinned');
    expect(sidecar.uiState.updateCollapsedSections.mutate).toHaveBeenCalledWith({
      sections: { favorites: true, pinned: false, connections: true }
    });
    c.dispose();
  });

  it('optimistically updates collapsedSections before the write settles', () => {
    // `onMutate` `setData`s the shared `uiState.get` cache; `collapsedSections` reads it straight
    // back, so the section collapses at once.
    const { c } = setup({
      collapsedSections: { favorites: false, pinned: false, connections: false }
    });
    c.api.toggleSection('connections');
    expect(c.api.collapsedSections.value.connections).toBe(true);
    c.dispose();
  });

  it('rolls the optimistic collapse back when the write fails', async () => {
    // The `Snapshot` `onMutate` returns is rolled back on error (olas `query/mutation.ts`), so a
    // failed persist reverts the section without an `onError` restore.
    const { c, sidecar } = setup({
      collapsedSections: { favorites: false, pinned: false, connections: false }
    });
    sidecar.uiState.updateCollapsedSections.mutate = vi.fn(async () => {
      throw new Error('write failed');
    });

    c.api.toggleSection('connections');
    expect(c.api.collapsedSections.value.connections).toBe(true); // optimistic, before the reject

    await drain();
    expect(c.api.collapsedSections.value.connections).toBe(false); // rolled back
    c.dispose();
  });

  it('cancels an in-flight uiState.get refetch so it cannot clobber the optimistic toggle', async () => {
    // olas refetches `uiState.get` on a stale resume (`staleTime` 5min: hide then show the Sidebar
    // resumes its subscription). The default fetcher here is deferred (`resolveUiStateFetch`),
    // standing in for that in-flight refetch. `onMutate` cancels it before the optimistic `setData`
    // (`uiState.get.cancel()`); without the cancel the refetch resolves with the pre-toggle value
    // and clobbers the collapse.
    const { c } = setup();
    seedUiState({ collapsedSections: { favorites: false, pinned: false, connections: false } });
    expect(c.api.collapsedSections.value.connections).toBe(false);

    c.api.toggleSection('connections');
    expect(c.api.collapsedSections.value.connections).toBe(true); // optimistic overlay

    // The now-cancelled in-flight fetch resolves with the PRE-toggle server value.
    resolveUiStateFetch?.({
      ...DEFAULT_UI_STATE,
      collapsedSections: { favorites: false, pinned: false, connections: false }
    });
    await drain();

    expect(c.api.collapsedSections.value.connections).toBe(true); // survived — the refetch was cancelled
    c.dispose();
  });
});

describe('sidebarController — add connection', () => {
  it('opens the connection modal', () => {
    const { c, commands, toast } = setup();
    c.api.onAddConnection();
    expect(commands.openAddConnectionModal).toHaveBeenCalledTimes(1);
    expect(toast.warning).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('sidebarController — favorites', () => {
  it('activates the existing tab when the favorite is already open', async () => {
    const { c, commands, sidecar } = setup({
      workspace: { tabs: { 'tab-existing': { id: 'tab-existing', favoriteId: 'fav-1' } } }
    });

    await c.api.onOpenQuery(FAVORITE);

    // `tab.activate` is a shared module write called with `ctx.deps.trpc`, so the procedure itself
    // is the seam.
    expect(sidecar.tab.activate.mutate).toHaveBeenCalledWith({ id: 'tab-existing' });
    expect(commands.addQueryTab).not.toHaveBeenCalled();
    c.dispose();
  });

  it('creates a query tab for a query favorite', async () => {
    const { c, commands } = setup();
    await c.api.onOpenQuery(FAVORITE);

    expect(commands.addQueryTab).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: CONN_ID,
        dbName: DB_NAME,
        code: 'db.collection("orders").find({})',
        title: 'All orders',
        favoriteId: 'fav-1'
      })
    );
    c.dispose();
  });

  it('creates a markdown tab for a markdown favorite', async () => {
    const { c, commands } = setup();
    await c.api.onOpenQuery({
      id: 'fav-md',
      type: 'markdown',
      name: 'Notes',
      code: '# Hello',
      createdAt: '2026-01-01'
    });

    expect(commands.addMarkdownTab).toHaveBeenCalledWith({
      content: '# Hello',
      title: 'Notes',
      favoriteId: 'fav-md'
    });
    expect(commands.addQueryTab).not.toHaveBeenCalled();
    c.dispose();
  });

  it('re-reads the workspace before deciding, and stamps lastUsed after', async () => {
    // The fetch is what makes "already open" true: the `enabled: false` store is otherwise empty.
    // `updateLastUsed` is a direct client call (an olas mutation would lose the write when the
    // Sidebar hides mid-flight), so nothing else would notice if the call were dropped.
    const { c, commands, sidecar } = setup();
    await c.api.onOpenQuery(FAVORITE);

    expect(commands.refetchWorkspace).toHaveBeenCalledTimes(1);
    expect(sidecar.favoriteQueries.updateLastUsed.mutate).toHaveBeenCalledWith({ id: 'fav-1' });
    // And it refreshes nothing: `lastUsedAt` only changes the favourites list's sort order on its
    // next fetch. The drain matters, because an `onSuccess` added here would fire a microtask after
    // the write.
    await drain();
    expect(sectionInvalidate).not.toHaveBeenCalled();
    expect(sectionPrefetch).not.toHaveBeenCalled();
    expect(invalidateAll).not.toHaveBeenCalled();
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    c.dispose();
  });

  it('removes a favorite and toasts', async () => {
    const { c, commands, toast } = setup();
    await c.api.onRemoveFavorite('fav-1');

    expect(commands.removeFavorite).toHaveBeenCalledWith({ id: 'fav-1' });
    expect(toast.success).toHaveBeenCalledWith('Removed from favorites');
    c.dispose();
  });

  it('adds no refresh of its own — the shared write owns both, exactly once', async () => {
    // The two refreshes belong to the remove write, not to this handler. The write is a shared
    // module function called with `ctx.deps.trpc` (`data/writes/favorites.ts`), so its refreshes
    // run inside this call stack. What to guard is that there is exactly one of each, not two.
    const { c, sidecar } = setup();
    await c.api.onRemoveFavorite('fav-1');
    await drain();

    expect(sectionInvalidate).toHaveBeenCalledTimes(1);
    expect(sectionInvalidate).toHaveBeenCalledWith('favorites');
    expect(invalidateFavorites).toHaveBeenCalledTimes(1);
    // Still nothing: the connection tree has no favourites in it, and a handler that
    // refetched it would be doing the work twice over.
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    expect(sectionPrefetch).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('sidebarController — pinned collections', () => {
  it('opens a pinned collection as a new tab, deriving the default code from snippets', async () => {
    // The row passes the collection name; the controller derives the code from the olas snippets
    // read (the interpolated default snippet), not from the row.
    const { c, commands } = setup();
    await c.api.onOpenPinnedCollection(CONN_ID, DB_NAME, COLL_NAME, 'shop:orders');

    expect(commands.addQueryTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      code: 'db.collection("orders").find({})',
      title: 'shop:orders'
    });
    c.dispose();
  });

  it('unpins, refreshes both caches by hand, and toasts', async () => {
    // The mirror of the favorites case, and it is not symmetric: the unpin write carries an error
    // toast and nothing else, so these two refreshes are the only thing that updates the pinned
    // list and the pinned tree section. The case fails if either is dropped as a duplicate.
    const { c, sidecar, toast } = setup();
    await c.api.onUnpin(CONN_ID, DB_NAME, COLL_NAME);

    // The route takes the pin's ID, so the write looks the pin up by its names first.
    expect(sidecar.providerCatalog.unpin.mutate).toHaveBeenCalledWith(
      { pinId: 'pin-1' },
      expect.anything()
    );
    expect(invalidatePinned).toHaveBeenCalledTimes(1);
    expect(sectionInvalidate).toHaveBeenCalledWith('pinned');
    // `refreshSidebarSection` is `invalidate` alone: no prefetch join.
    expect(sectionPrefetch).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(`Unpinned "${COLL_NAME}"`);
    c.dispose();
  });

  it('toasts only after the pinned list has been re-read', async () => {
    // The await is a sequencing primitive, not just a refresh: hold the refetch and
    // the success toast must not have fired.
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { c, toast } = setup();
    invalidatePinned.mockImplementation(async () => {
      await held;
    });

    const pending = c.api.onUnpin(CONN_ID, DB_NAME, COLL_NAME);
    await drain();
    expect(toast.success).not.toHaveBeenCalled();

    release?.();
    await pending;
    expect(toast.success).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('builds a collection menu target from the pinned row, schema and stats included', async () => {
    const { c, sidecar } = setup();
    // The pinned row's database may be closed: the menu reads its details first.
    await c.api.onPinnedContextMenu(PIN, { x: 12, y: 34 });
    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: expect.objectContaining({ database: DB_NAME }) },
      expect.anything()
    );

    expect(c.api.activeMenu.value).toEqual({
      target: {
        type: 'collection',
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: COLL_NAME,
        pinned: true,
        schema: { sampleSize: 100, analyzedAt: '2026-01-01' },
        sizeStats: undefined
      },
      position: { x: 12, y: 34 }
    });
    expect(c.api.isMenuOpen.value).toBe(true);
    c.dispose();
  });
});

describe('sidebarController — folders', () => {
  it('creates a root folder in the section it is asked for', async () => {
    const { c, sidecar } = setup();
    c.api.createFolder('favorites');
    await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalledTimes(1));

    expect(sidecar.sidebarTree.createFolder.mutate).toHaveBeenCalledWith({
      name: 'New Folder',
      section: 'favorites',
      parentId: null
    });
    c.dispose();
  });

  it('creates a subfolder under the parent it is given', async () => {
    const { c, sidecar } = setup();
    c.api.createFolder('connections', 'parent-1');
    await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalledTimes(1));

    expect(sidecar.sidebarTree.createFolder.mutate).toHaveBeenCalledWith({
      name: 'New Folder',
      section: 'connections',
      parentId: 'parent-1'
    });
    c.dispose();
  });

  it('sends rename / remove / toggle / move to their own procedures unchanged', async () => {
    const { c, sidecar } = setup();
    c.api.renameFolder('f1', 'Renamed');
    c.api.removeFolder('f1');
    c.api.toggleFolderCollapsed('f1', true);
    c.api.moveNode('n1', 'f1', ['n1', 'n2']);
    await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalledTimes(4));

    expect(sidecar.sidebarTree.renameFolder.mutate).toHaveBeenCalledWith({
      id: 'f1',
      name: 'Renamed'
    });
    expect(sidecar.sidebarTree.removeNode.mutate).toHaveBeenCalledWith({ id: 'f1' });
    expect(sidecar.sidebarTree.toggleCollapsed.mutate).toHaveBeenCalledWith({
      id: 'f1',
      collapsed: true
    });
    expect(sidecar.sidebarTree.moveNode.mutate).toHaveBeenCalledWith({
      id: 'n1',
      parentId: 'f1',
      siblingIds: ['n1', 'n2']
    });
    c.dispose();
  });

  /**
   * Deleting a folder re-parents only its direct children to the section root, so a misclick on a
   * nested folder would flatten a level of organisation. Like every other destructive sidebar
   * action, it confirms and names its target.
   */
  it('asks before deleting a folder, and writes nothing when the answer is no', async () => {
    const { c, sidecar, confirm } = setup({ confirmAnswer: false });
    await c.api.removeFolder('f1');

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete Folder', variant: 'danger' })
    );
    expect(sidecar.sidebarTree.removeNode.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('refreshes every section after each folder write', async () => {
    // `getBySection` is invalidated with no input, because a folder can be moved between sections.
    // `invalidateAll()` has the same reach.
    const { c } = setup();
    c.api.createFolder('favorites');
    c.api.renameFolder('f1', 'x');
    c.api.removeFolder('f1');
    c.api.toggleFolderCollapsed('f1', false);
    c.api.moveNode('n1', null, ['n1']);
    await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalledTimes(5));
    c.dispose();
  });

  it('passes no abort signal, so hiding the sidebar cannot cancel a write', async () => {
    const { c, sidecar } = setup();
    c.api.createFolder('favorites');
    await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalledTimes(1));

    // One argument only: `trpcMutation` would have passed `{ signal }`, and an aborted request is a
    // folder the user never got.
    expect(sidecar.signals).toEqual([undefined]);
    c.dispose();
  });

  /**
   * A failed rename, delete or drag-to-reorder must not leave the tree showing a shape the
   * sidecar never stored. The tree is re-read and the failure is reported.
   *
   * `Mutation.run` rethrows, so the command's own `.catch` is what keeps this from being an
   * unhandled rejection. `not.toThrow()` alone cannot observe that, since the rejection happens a
   * microtask later.
   */
  it('reports a failed write and re-reads the tree', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { c, toast } = setup({ failFolderWriteWith: new Error('sidecar down') });

      expect(() => c.api.createFolder('favorites')).not.toThrow();
      await drain();

      expect(unhandled).toEqual([]);
      expect(toast.error).toHaveBeenCalledWith('Failed to create the folder', {
        detail: 'sidecar down'
      });
      // The re-read is what puts the tree back to what the sidecar actually holds.
      expect(invalidateAll).toHaveBeenCalled();
      c.dispose();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('names the write that failed', async () => {
    const { c, toast } = setup({ failFolderWriteWith: new Error('sidecar down') });

    c.api.renameFolder('folder-1', 'Reports');
    await drain();
    expect(toast.error).toHaveBeenCalledWith('Failed to rename the folder', {
      detail: 'sidecar down'
    });

    c.api.moveNode('node-1', null, []);
    await drain();
    expect(toast.error).toHaveBeenCalledWith('Failed to move the item', { detail: 'sidecar down' });

    c.dispose();
  });
});

describe('sidebarController — the expansion seed', () => {
  it('seeds from the server value once it arrives', () => {
    const { c } = setup();
    // `undefined` means "still loading"; seeding then would wipe the tree open state.
    c.api.seedExpandedItems(undefined);
    expect(c.api.expandedItems.value).toEqual([]);

    c.api.seedExpandedItems([CONN_TREE_ID, DB_ID]);
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    c.dispose();
  });

  it('the seed effect fires when the olas uiState.get read lands', () => {
    // Production drives the seed from a `ctx.effect` over `getUiStateQuery`, not a bridge push:
    // landing data in the shared cache (as the fetch would) must fire `seedExpandedItems`. The case
    // fails if the seed effect is dropped or reads the wrong field.
    const { c, sidecar } = setup();
    expect(c.api.expandedItems.value).toEqual([]);

    seedUiState({ expandedTreeItems: [CONN_TREE_ID, DB_ID] });

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    // Still the raw setter, so the seed never echoes to the sidecar.
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does not re-seed when the server value changes later', () => {
    // A refetch of `uiState.get` mints a new array; the user's current expansion must survive it.
    // The second value differs in contents, not just identity: a `JSON.stringify` comparison guard
    // passes an identity-only version of this case and then wipes local expansion the moment the
    // server value genuinely changes, for example after another window expanded a node.
    const { c } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([]);
    expect(c.api.expandedItems.value).toEqual([]);

    c.api.seedExpandedItems([CONN_TREE_ID, DB_ID]);

    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('does not write the seed back to the sidecar', () => {
    // The seed goes through the raw setter, so it never echoes to
    // `uiState.updateExpandedTreeItems`. The case fails if the seed starts going through
    // `setExpandedItems`.
    vi.useFakeTimers();
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    vi.advanceTimersByTime(2_000);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('sidebarController — the debounced persist', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('writes once, 500ms after the last change', async () => {
    const { c, sidecar } = setup();

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);

    // Still nothing: expanding two nodes in quick succession is one write.
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID, DB_ID]
    });
    c.dispose();
  });

  it('saves nothing while a search term is set, and puts the saved expansion back with no write', async () => {
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.setSearchTerm('order');
    await settle();
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    // A row toggled while filtering is not saved either.
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.advanceTimersByTimeAsync(600);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();

    c.api.setSearchTerm('');
    await vi.advanceTimersByTimeAsync(600);
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();

    // After the filter, a change saves again.
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await vi.advanceTimersByTimeAsync(500);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID, DB_ID]
    });
    c.dispose();
  });

  it("drops a deleted profile's rows from the expansion, with no write of its own", async () => {
    const { c, sidecar } = setup();
    await settle();
    c.api.seedExpandedItems([CONN_TREE_ID, DB_ID, 'connection:gone', 'folder:f1']);

    // The summaries re-read after a delete: `gone` is not in them.
    providerProfilesListQuery.setData(() => [{ id: CONN_ID, providerId: 'mongodb' }] as never);

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID, 'folder:f1']);
    await vi.advanceTimersByTimeAsync(600);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a save scheduled before the delete saves the list without the deleted profile', async () => {
    const { c, sidecar } = setup();
    await settle();
    c.api.onExpandedItemsChange([CONN_TREE_ID, 'connection:gone']);

    providerProfilesListQuery.setData(() => [{ id: CONN_ID, providerId: 'mongodb' }] as never);
    await vi.advanceTimersByTimeAsync(500);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID]
    });
    c.dispose();
  });

  it('persists without refreshing any section', async () => {
    // The one write against `uiState`: it is a bare pass-through, so there is no invalidation to
    // reproduce.
    const { c, sidecar } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(10);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
    expect(invalidateAll).not.toHaveBeenCalled();
    c.dispose();
  });

  it('flushes a pending change when the sidebar is hidden inside the window', async () => {
    // Hiding the sidebar within 500ms of a collapse (Cmd+B) must still reach the sidecar, so
    // dispose writes the pending value through.
    //
    // Both halves are asserted: olas refuses to run a mutation on a disposed controller, so the
    // flush calls the procedure directly, and the timer count still has to reach zero so nothing is
    // left behind to fire twice.
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID, DB_ID]);
    // Two changes inside one window, so the flush has to carry the **latest**: supersession
    // applies to the pending value, not just to the timer.
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([]);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();

    c.dispose();

    expect(vi.getTimerCount()).toBe(0);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({ items: [] });

    // And exactly once: the cleared timer must not also fire.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
  });

  it('flushes nothing when there is nothing pending', async () => {
    // A hide with no unsaved change must not write, and a settled change must not be written
    // twice: the pending slot is cleared when the timer fires.
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);

    c.dispose();

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
  });

  it('seeds the flushed value on the next show, not the stale one', async () => {
    // The whole race, end to end: collapse, hide inside the window, show again. The fresh
    // controller's latch starts unarmed, so it seeds from whatever the sidecar now holds. After the
    // flush that is the collapsed list rather than the pre-collapse one.
    const server = [CONN_TREE_ID, DB_ID];
    const first = setup();
    first.c.api.seedExpandedItems(server);
    first.c.api.onExpandedItemsChange([CONN_TREE_ID]);
    expect(first.c.api.expandedItems.value).toEqual([CONN_TREE_ID]);

    first.c.dispose();

    const flushed = first.sidecar.uiState.updateExpandedTreeItems.mutate.mock.calls[0]?.[0] as {
      items: string[];
    };
    expect(flushed.items).toEqual([CONN_TREE_ID]);

    // `uiState.get` would now return that, so the next show seeds it.
    const second = setup();
    second.c.api.seedExpandedItems(flushed.items);

    expect(second.c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    second.c.dispose();
  });

  it('persists a change that survives the window', async () => {
    // The control case for the one above: given 500ms, the write lands.
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([]);
    await vi.advanceTimersByTimeAsync(500);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({ items: [] });
    c.dispose();
  });
});

describe('sidebarController — the 2s focus auto-clear', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('clears the focused row after the delay', () => {
    const { c } = setup();
    c.api.setFocused(COLL_ID);
    c.api.clearFocusAfterDelay(2_000);
    expect(c.api.focusedItemId.value).toBe(COLL_ID);

    vi.advanceTimersByTime(2_000);

    expect(c.api.focusedItemId.value).toBeNull();
    c.dispose();
  });

  it('a second call supersedes the first timer rather than stacking', () => {
    // Two navigations 1.5s apart must leave the second row focused for its full 2s.
    const { c } = setup();
    c.api.setFocused('a');
    c.api.clearFocusAfterDelay(2_000);
    vi.advanceTimersByTime(1_500);

    c.api.setFocused('b');
    c.api.clearFocusAfterDelay(2_000);
    vi.advanceTimersByTime(1_000);

    // The first timer would have fired by now (2.5s in) and cleared 'b'.
    expect(c.api.focusedItemId.value).toBe('b');

    vi.advanceTimersByTime(1_000);
    expect(c.api.focusedItemId.value).toBeNull();
    c.dispose();
  });

  it('leaves no timer behind on dispose', () => {
    const { c } = setup();
    c.api.setFocused('a');
    c.api.clearFocusAfterDelay(2_000);
    const before = vi.getTimerCount();
    c.dispose();

    expect(vi.getTimerCount()).toBeLessThan(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('sidebarController — the tree projection', () => {
  it('projects connection → database → collection', async () => {
    const { c } = setup();
    await openTree(c);
    const nodes = c.api.treeNodes.value;

    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.id).toBe(CONN_TREE_ID);
    const databases = nodes[0]!.children ?? [];
    expect(databases.map((n) => n.id)).toEqual([DB_ID]);
    expect((databases[0]?.children ?? []).map((n) => n.id)).toEqual([
      COLL_ID,
      encodeTreeId('collection', CONN_ID, DB_NAME, 'users')
    ]);
    c.dispose();
  });

  it('ends a database with its hidden row, closed, holding the hidden collections dim', async () => {
    const rule = { path: [DB_NAME], mode: 'ignore' as const, names: ['users'] };
    const { c } = setup({ connections: [{ ...CONNECTIONS[0]!, childFilters: [rule] }] });
    await openTree(c);
    const database = c.api.treeNodes.value[0]!.children![0]!;
    const ids = (database.children ?? []).map((n) => n.id);
    const hiddenId = hiddenRowId(DB_ID);
    expect(ids).toEqual([COLL_ID, hiddenId]);
    const hidden = database.children![1]!;
    expect(hidden.label).toEqual({ kind: 'hidden', count: 1, noun: 'collections' });
    expect(hidden.stickyLevel).toBeNull();
    expect(c.api.expandedItems.value).not.toContain(hiddenId);
    const users = hidden.children![0]!;
    expect(users.id).toBe(encodeTreeId('collection', CONN_ID, DB_NAME, 'users'));
    expect(users.dimmed).toBe(true);
    expect(users.suffix?.show?.title).toBe('Show again');
    // A click opens the hidden row, and its open state is not saved.
    c.api.onItemClick(hiddenId);
    expect(c.api.expandedItems.value).toContain(hiddenId);
    c.dispose();
  });

  it('draws no hidden row for the system databases alone', async () => {
    const connection = {
      ...CONNECTIONS[0]!,
      filteredDatabases: ['admin'],
      databases: [...CONNECTIONS[0]!.databases, { name: 'admin', collections: [] }]
    };
    const { c } = setup({ connections: [connection] });
    await openTree(c);
    expect((c.api.treeNodes.value[0]!.children ?? []).map((n) => n.id)).toEqual([DB_ID]);
    c.dispose();
  });

  it("Hide on a database's menu writes the connection's rule at once, with no confirm", async () => {
    const { c, sidecar, confirm } = setup();
    await openTree(c);
    clickMenuItem(c, DB_ID, 'hide');
    await settle();
    expect(sidecar.uiState.setTreeVisibility.mutate).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      action: 'hide',
      path: [],
      name: DB_NAME,
      listed: []
    });
    expect(confirm.ask).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a hidden collection offers Show in Every Database where the every-database rule hides it', async () => {
    const connection = { ...CONNECTIONS[0]!, filteredCollections: ['users'] };
    const { c, sidecar } = setup({ connections: [connection] });
    await openTree(c);
    const usersId = encodeTreeId('collection', CONN_ID, DB_NAME, 'users');
    const items = itemsById(openMenu(c, usersId));
    expect(items.get('show')!.label).toBe('Show in Every Database');
    expect(items.has('hide')).toBe(false);
    const hidden = c.api.treeNodes.value[0]!.children![0]!.children!.at(-1)!;
    hidden.children![0]!.suffix!.show!.run();
    await settle();
    expect(sidecar.uiState.setTreeVisibility.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'show', path: [DB_NAME], name: 'users' })
    );
    c.dispose();
  });

  it('re-projects while a loading key is held, and back when it clears', async () => {
    // A computed re-evaluates on the signal write and nothing else, so no stable-keys ref is
    // needed.
    //
    // Driven through the menu's Refresh, which is also the only way a user moves the loading keys.
    const { c, commands } = setup();
    let release: () => void = () => {};
    commands.refreshDatabases.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ ok: 'refreshDatabases' })))
    );
    const before = c.api.treeNodes.value;

    const running = clickMenuItem(c, CONN_TREE_ID, 'refresh') as Promise<void>;
    const during = c.api.treeNodes.value;
    expect(during).not.toBe(before);
    // The row's loading icon: an element, where an idle row's is a plain react-icon.
    expect(during[0]!.icon).toBeTruthy();

    // The connection has no pooled client, so the refresh connects before it syncs.
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalled());
    release();
    await running;
    expect(c.api.treeNodes.value).not.toBe(during);
    c.dispose();
  });

  it('filters to the matching collection while searching', async () => {
    const { c } = setup();
    c.api.setSearchTerm('order');
    await settle();
    const collections = (c.api.treeNodes.value[0]?.children ?? [])[0]?.children ?? [];

    expect(collections.map((n) => n.id)).toEqual([COLL_ID]);
    c.dispose();
  });

  it('sortableIds cover connections, databases and collection leaves', async () => {
    const { c } = setup();
    await openTree(c);
    expect(c.api.sortableIds.value).toContain(CONN_TREE_ID);
    expect(c.api.sortableIds.value).toContain(DB_ID);
    expect(c.api.sortableIds.value).toContain(COLL_ID);
    c.dispose();
  });

  it('sortableIds are empty while searching, so dnd is off', () => {
    const { c } = setup();
    c.api.setSearchTerm('order');
    expect(c.api.sortableIds.value).toEqual([]);
    c.dispose();
  });
});

describe('sidebarController — activeCollectionTreeId', () => {
  // The structure supplies which tab is active (`activePanelId` +
  // `panels[…].activeTabId`); the tab BODY is seeded into `tabGetQuery` via
  // `injectActiveTab`.
  const shellWithActiveTab = () => ({ activePanelId: 'p1', panels: { p1: { activeTabId: 't1' } } });

  it('is null without a workspace', () => {
    const { c } = setup();
    expect(c.api.activeCollectionTreeId.value).toBeNull();
    c.dispose();
  });

  it('prefers the result panel’s collection name', () => {
    const { c } = setup({ workspace: shellWithActiveTab() });
    injectActiveTab({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      result: { collectionName: COLL_NAME }
    });
    expect(c.api.activeCollectionTreeId.value).toBe(COLL_ID);
    c.dispose();
  });

  it('falls back to the collection named in the code', () => {
    const { c } = setup({ workspace: shellWithActiveTab() });
    injectActiveTab({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      code: 'db.collection("orders").find({})'
    });
    expect(c.api.activeCollectionTreeId.value).toBe(COLL_ID);
    c.dispose();
  });

  it('falls back to the last segment of a three-part title', () => {
    const { c } = setup({ workspace: shellWithActiveTab() });
    injectActiveTab({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      title: `Local:${DB_NAME}:${COLL_NAME}`
    });
    expect(c.api.activeCollectionTreeId.value).toBe(COLL_ID);
    c.dispose();
  });

  it('is null for a non-query tab', () => {
    const { c } = setup({ workspace: shellWithActiveTab() });
    injectActiveTab({ type: 'markdown', connectionId: CONN_ID, dbName: DB_NAME });
    expect(c.api.activeCollectionTreeId.value).toBeNull();
    c.dispose();
  });

  it("a Browse draft's table is the SQL row; a hand-written draft has none", () => {
    const { c } = setup({ workspace: shellWithActiveTab() });
    injectActiveTab({ type: 'provider-query', connectionId: 'pg-1', originResource: PG_TABLE });
    expect(c.api.activeSqlTreeId.value).toBe(postgresqlRevealPath('pg-1', PG_TABLE).row);
    expect(c.api.activeCollectionTreeId.value).toBeNull();
    injectActiveTab({ type: 'provider-query', connectionId: 'ch-1', originResource: CH_TABLE });
    expect(c.api.activeSqlTreeId.value).toBe(clickhouseRevealPath('ch-1', CH_TABLE).row);
    injectActiveTab({ type: 'provider-query', connectionId: 'pg-1' });
    expect(c.api.activeSqlTreeId.value).toBeNull();
    // A Redis tab highlights its database row; a bad index none.
    injectActiveTab({ type: 'redis', connectionId: 'rd1', database: '2', view: 'keys' });
    expect(c.api.activeSqlTreeId.value).toBe(
      redisRevealPath('rd1', { version: 1, providerId: 'redis', kind: 'database', database: 2 }).row
    );
    injectActiveTab({ type: 'redis', connectionId: 'rd1', database: 'x', view: 'keys' });
    expect(c.api.activeSqlTreeId.value).toBeNull();
    c.dispose();
  });
});

describe('sidebarController — expand and collapse', () => {
  it('syncs databases, refetches and expands when a connection has none', async () => {
    const { c, commands, sidecar } = setup({ connections: EMPTY_CONNECTIONS });
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledWith(
      { connectionId: CONN_ID },
      expect.anything()
    );
    // The list's details are re-read after the load, not the profiles.
    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: null },
      expect.anything()
    );
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    expect(c.api.expandedItems.value).toContain(CONN_TREE_ID);
    c.dispose();
  });

  it('shows the saved databases at once, and re-checks a list listed over 5 minutes ago', async () => {
    // A list that had rows is fetched again once it is old, so a database made outside the app does
    // not stay missing until a manual Refresh (`sidebar.freshness.ts`). The age is the listing's
    // own `listedAt`.
    const { c, commands, sidecar } = setup();
    setListing(CONN_ID, null, 'complete', Date.now() - 6 * 60 * 1000);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    expect(c.api.expandedItems.value).toContain(CONN_TREE_ID);
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledWith(
      { connectionId: CONN_ID },
      expect.anything()
    );
    // The list's details are re-read after the load, not the profiles.
    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: null },
      expect.anything()
    );
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does not re-check a list it checked in the last few minutes', async () => {
    const { c, commands } = setup();
    setListing(CONN_ID, null, 'complete', Date.now() - 6 * 60 * 1000);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    c.api.onExpandedItemsChange([]);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('does not fetch an empty list again once it was checked, and says it is empty', async () => {
    // Without a freshness mark, an empty connection would fetch on every expand and its open row
    // would show a chevron over nothing.
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    c.api.onExpandedItemsChange([]);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    expect(c.api.treeNodes.value[0]?.children?.[0]?.id).toBe(statusRowId(CONN_TREE_ID));
    c.dispose();
  });

  it('a slow sync does not re-open a row the user closed while it ran', async () => {
    // A sync that resolves after the user closed the row must not re-open it.
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    commands.refreshDatabases.mockImplementation(async () => {
      await held;
      return { ok: 'refreshDatabases' };
    });

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    c.api.onExpandedItemsChange([]);
    release!();
    await drain();

    expect(c.api.expandedItems.value).not.toContain(CONN_TREE_ID);
    c.dispose();
  });

  it('shows and clears a loading key around the sync', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    commands.refreshDatabases.mockImplementation(async () => {
      await held;
      return { ok: 'refreshDatabases' };
    });

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    expect(c.api.treeNodes.value).toBeDefined();
    expect([...(c.api.expandedItems.value as string[])]).toContain(CONN_TREE_ID);

    release?.();
    await drain();
    c.dispose();
  });

  it('syncs collections when an expanded database has none', async () => {
    const { c, commands } = setup({
      connections: [
        { id: CONN_ID, name: 'Local', uri: 'x', databases: [{ name: DB_NAME, collections: [] }] }
      ]
    });
    c.api.onExpandedItemsChange([DB_ID]);
    await drain();

    expect(commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME },
      expect.anything()
    );
    c.dispose();
  });

  it('syncs indexes when an expanded indexes node has none', async () => {
    // The spine's third sync is an olas `trpcMutation`, because the context menu is its only other
    // consumer.
    const { c, sidecar } = setup();
    c.api.onExpandedItemsChange([`indexes:${COLL_ID}`]);
    await drain();

    expect(sidecar.refreshIndexes).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME },
      expect.anything()
    );
    c.dispose();
  });

  it('expanding a collection named y:indexes syncs nothing; its indexes row syncs its indexes', async () => {
    const { c, sidecar } = setup();
    const id = encodeTreeId('collection', CONN_ID, DB_NAME, 'y:indexes');
    c.api.onExpandedItemsChange([id]);
    await drain();
    expect(sidecar.refreshIndexes).not.toHaveBeenCalled();

    c.api.onExpandedItemsChange([id, `indexes:${id}`]);
    await drain();
    expect(sidecar.refreshIndexes).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'y:indexes' },
      expect.anything()
    );
    c.dispose();
  });

  it('collapsing syncs nothing', async () => {
    const { c, commands, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([]);
    await drain();

    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('an unchanged list is a no-op — no write and no persist', async () => {
    vi.useFakeTimers();
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.advanceTimersByTimeAsync(600);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('toggling a folder writes the inverted collapsed flag and syncs nothing', async () => {
    const { c, sidecar, commands } = setup();
    c.api.onExpandedItemsChange(['folder:f1']);
    await vi.waitFor(() =>
      expect(sidecar.sidebarTree.toggleCollapsed.mutate).toHaveBeenCalledWith({
        id: 'f1',
        collapsed: false
      })
    );
    expect(commands.refreshDatabases).not.toHaveBeenCalled();

    c.api.onExpandedItemsChange([]);
    await vi.waitFor(() =>
      expect(sidecar.sidebarTree.toggleCollapsed.mutate).toHaveBeenCalledWith({
        id: 'f1',
        collapsed: true
      })
    );
    c.dispose();
  });
});

/**
 * Expanding a connection that does not store its password.
 *
 * This is the first thing most people do to a `savePassword: false` connection, before the
 * Connect action. The sync answers `PASSWORD_REQUIRED`. These four writes are
 * `reportedByCaller`, so the caller must report it. Otherwise the expand raises an unhandled
 * rejection, clears its spinner and leaves a row that opened onto nothing, with no message.
 *
 * The controller runs the same ask-connect-retry loop as the Connect action, then re-runs the
 * sync. That is why the cases assert the second `syncDatabases` call, not just the prompt.
 */
describe('sidebarController — expanding without a stored password', () => {
  it('prompts, connects, and re-runs the sync that failed', async () => {
    const { c, commands, sidecar, toast, passwordPrompt } = setup({
      connections: EMPTY_CONNECTIONS,
      passwordAnswers: ['s3cret']
    });
    commands.refreshDatabases
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockResolvedValueOnce({ ok: 'refreshDatabases' });

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(passwordPrompt.ask).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('"Local"') })
    );
    expect(sidecar.connectionTree.connect.mutate).toHaveBeenCalledWith(
      { connectionId: CONN_ID, password: 's3cret', configRevision: 1 },
      expect.anything()
    );
    expect(commands.refreshDatabases).toHaveBeenCalledTimes(2);
    // The signal is not a failure, so nothing about it reaches the user as one.
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a cancelled prompt stops, and does not re-run the sync', async () => {
    const { c, commands, toast } = setup({
      connections: EMPTY_CONNECTIONS,
      passwordAnswers: [null]
    });
    commands.refreshDatabases.mockRejectedValue(new Error('PASSWORD_REQUIRED'));

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('shows any other sync failure as the open row’s status line, with Retry', async () => {
    const { c, commands, toast, passwordPrompt } = setup({ connections: EMPTY_CONNECTIONS });
    commands.refreshDatabases.mockRejectedValue(new Error('Connection refused'));

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(passwordPrompt.ask).not.toHaveBeenCalled();
    // The user is looking at the row they opened, so the failure stays there. A toast would be
    // a second mark for the same fact, and it goes away.
    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.expandedItems.value).toContain(CONN_TREE_ID);
    expect(c.api.treeNodes.value[0]?.children?.[0]?.id).toBe(statusRowId(CONN_TREE_ID));

    // Enter on the line runs its first action, Retry.
    commands.refreshDatabases.mockResolvedValue({ ok: 'syncDatabases' });
    c.api.onItemActivate(statusRowId(CONN_TREE_ID));
    await drain();
    expect(commands.refreshDatabases).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('reports a failed collection sync too', async () => {
    const { c, commands, toast } = setup({
      connections: [
        { id: CONN_ID, name: 'Local', uri: 'x', databases: [{ name: DB_NAME, collections: [] }] }
      ]
    });
    commands.refreshCollections.mockRejectedValue(new Error('Connection refused'));
    // The connection's list is open, so the database row shows (a closed list shows none).
    await openTree(c, [CONN_TREE_ID]);

    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await drain();

    expect(toast.error).not.toHaveBeenCalled();
    const database = c.api.treeNodes.value[0]?.children?.[0];
    expect(database?.id).toBe(DB_ID);
    expect(database?.children?.[0]?.id).toBe(statusRowId(DB_ID));
    c.dispose();
  });
});

describe('sidebarController — clicks', () => {
  it('focuses a collection leaf', () => {
    const { c } = setup();
    c.api.onItemClick(COLL_ID);
    expect(c.api.focusedItemId.value).toBe(COLL_ID);
    c.dispose();
  });

  it('opens the schema modal for a schema child', () => {
    const { c, commands } = setup();
    c.api.onItemClick(`schema:${COLL_ID}`);

    expect(commands.openSchemaModal).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    // A `schema:` id is not a collection leaf, so focus does not move.
    expect(c.api.focusedItemId.value).toBeNull();
    c.dispose();
  });

  it('toggles a connection row open and closed', async () => {
    const { c } = setup();
    c.api.onItemClick(CONN_TREE_ID);
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    await drain();

    c.api.onItemClick(CONN_TREE_ID);
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('does not toggle a collection leaf', () => {
    const { c } = setup();
    c.api.onItemClick(COLL_ID);
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('a collection named like a child row is focused as a collection', () => {
    const { c, commands } = setup();
    for (const name of ['x:schema', 'y:indexes']) {
      const id = encodeTreeId('collection', CONN_ID, DB_NAME, name);
      c.api.onItemClick(id);
      expect(c.api.focusedItemId.value).toBe(id);
    }
    expect(commands.openSchemaModal).not.toHaveBeenCalled();
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('a click on a validation or index row changes no expansion', () => {
    const { c } = setup();
    c.api.onItemClick(`validation:${COLL_ID}`);
    c.api.onItemClick(`index:total_-1:${COLL_ID}`);
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it("toggles the indexes row of a collection named y:indexes, and opens x:schema's schema", () => {
    const { c, commands } = setup();
    const indexes = `indexes:${encodeTreeId('collection', CONN_ID, DB_NAME, 'y:indexes')}`;
    c.api.onItemClick(indexes);
    expect(c.api.expandedItems.value).toEqual([indexes]);

    c.api.onItemClick(`schema:${encodeTreeId('collection', CONN_ID, DB_NAME, 'x:schema')}`);
    expect(commands.openSchemaModal).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: 'x:schema'
    });
    c.dispose();
  });
});

/**
 * Enter on the tree's keyboard cursor is not the same command as a click.
 *
 * A single click on a collection only focuses it (the chevron expands and the double-click
 * opens), so Enter must not route through `onItemClick`. The pointer cannot borrow this answer
 * either: a click that expanded would fire twice inside a double click and flicker the children
 * open and shut on the way to the tab.
 */
describe('sidebarController — keyboard activation', () => {
  it('Enter expands a collection, and again collapses it', () => {
    const { c } = setup();

    c.api.onItemActivate(COLL_ID);
    expect(c.api.expandedItems.value).toEqual([COLL_ID]);
    expect(c.api.focusedItemId.value).toBe(COLL_ID);

    c.api.onItemActivate(COLL_ID);
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('Enter on anything else is the click, verbatim', async () => {
    const { c, commands } = setup();

    c.api.onItemActivate(CONN_TREE_ID);
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    await drain();

    c.api.onItemActivate(`schema:${COLL_ID}`);
    expect(commands.openSchemaModal).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    c.dispose();
  });
});

describe('sidebarController — double clicks', () => {
  it('starts a folder rename', () => {
    const { c } = setup({ sections: { connections: [] } });
    void c.api.onItemDoubleClick('folder:f1');
    expect(c.api.treeNodes.value).toBeDefined();
    c.dispose();
  });

  it('opens a query tab with the snippet default code and the three-part title', async () => {
    const { c, commands } = setup();
    await c.api.onItemDoubleClick(COLL_ID);

    // The code is derived from the olas snippets read (the default snippet, `{{collectionName}}`
    // interpolated), not from a pushed command.
    expect(commands.addQueryTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      code: 'db.collection("orders").find({})',
      title: `Local:${DB_NAME}:${COLL_NAME}`
    });
    c.dispose();
  });

  it('opens a collection named x:schema as that collection', async () => {
    const { c, commands } = setup();
    for (const name of ['x:schema', 'y:indexes', 'z:index:1']) {
      await c.api.onItemDoubleClick(encodeTreeId('collection', CONN_ID, DB_NAME, name));
      expect(commands.addQueryTab).toHaveBeenLastCalledWith({
        connectionId: CONN_ID,
        dbName: DB_NAME,
        code: `db.collection("${name}").find({})`,
        title: `Local:${DB_NAME}:${name}`
      });
    }
    expect(commands.addQueryTab).toHaveBeenCalledTimes(3);
    expect(commands.openSchemaModal).not.toHaveBeenCalled();
    c.dispose();
  });

  it('ignores a second double click while the first is still in flight', async () => {
    let release: ((value: { id: string }) => void) | undefined;
    const { c, commands, log } = setup();
    commands.addQueryTab.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );

    const first = c.api.onItemDoubleClick(COLL_ID);
    await c.api.onItemDoubleClick(COLL_ID);

    expect(commands.addQueryTab).toHaveBeenCalledTimes(1);
    expect(log.debug).toHaveBeenCalledWith(
      'Tab creation already in progress, ignoring duplicate click',
      expect.objectContaining({ itemId: COLL_ID })
    );
    release?.({ id: 't' });
    await first;
    c.dispose();
  });

  it('ignores a double click while the shared add-tab mutation is pending', async () => {
    const { c, commands } = setup();
    c.api.addTabPending.set(true);
    await c.api.onItemDoubleClick(COLL_ID);

    expect(commands.addQueryTab).not.toHaveBeenCalled();
    c.dispose();
  });

  it('releases the guard after a failed creation, and rethrows — reporting once', async () => {
    const { c, commands, toast } = setup();
    // `addQueryTab` is the one write of the four that both logs and toasts (`writes/tabs.ts`),
    // deliberately: a failed tab creation is the app's most common "nothing happened when I
    // double-clicked" report. Both sinks are module-level, so the case captures the log and
    // registers the toast service. It proves the guard released and that the user was told.
    const disposeToast = registerToastService(toast);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    commands.addQueryTab.mockRejectedValueOnce(new Error('nope'));

    await expect(c.api.onItemDoubleClick(COLL_ID)).rejects.toThrow('nope');

    // `forward` passes `(message, duration)`, so the second argument is a present `undefined`.
    expect(toast.error.mock.calls.map(([message]) => message)).toEqual(['Failed to create tab']);
    expect(toast.error.mock.calls[0]?.[1]).toEqual({ detail: 'nope' });
    expect(errorSpy.mock.calls[0]?.[0]).toBe('[ERROR] Failed to create tab: nope');
    errorSpy.mockRestore();

    commands.addQueryTab.mockResolvedValue({ id: 't2' });
    await c.api.onItemDoubleClick(COLL_ID);
    expect(commands.addQueryTab).toHaveBeenCalledTimes(2);
    disposeToast();
    c.dispose();
  });

  it('logs and does nothing for a partially encoded collection id', async () => {
    const { c, commands, log } = setup();
    await c.api.onItemDoubleClick(encodeTreeId('collection', CONN_ID));

    expect(commands.addQueryTab).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith('Invalid collection itemId format', undefined, {
      itemId: encodeTreeId('collection', CONN_ID)
    });
    c.dispose();
  });

  it('ignores a non-collection, non-folder row', async () => {
    const { c, commands } = setup();
    await c.api.onItemDoubleClick(DB_ID);
    expect(commands.addQueryTab).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('sidebarController — the context menu', () => {
  it('resolves a target and records the pointer position', () => {
    const { c } = setup();
    c.api.onContextMenu(CONN_TREE_ID, { x: 5, y: 6 });

    expect(c.api.menuTarget.value).toEqual({
      type: 'connection',
      connectionId: CONN_ID,
      connectionName: 'Local'
    });
    expect(c.api.activeMenu.value?.position).toEqual({ x: 5, y: 6 });
    c.dispose();
  });

  it('opens nothing for an id that resolves to no target', () => {
    const { c } = setup({ connections: [] });
    c.api.onContextMenu(CONN_TREE_ID, { x: 0, y: 0 });
    expect(c.api.isMenuOpen.value).toBe(false);
    c.dispose();
  });

  it('mints a fresh activeMenu per open, so the anchor moves', () => {
    // The bridge builds the DOM anchor from this object's identity; re-opening the same
    // row at a new position has to re-run that layout effect.
    const { c } = setup();
    c.api.onContextMenu(CONN_TREE_ID, { x: 1, y: 1 });
    const first = c.api.activeMenu.value;
    c.api.onContextMenu(CONN_TREE_ID, { x: 2, y: 2 });

    expect(c.api.activeMenu.value).not.toBe(first);
    c.dispose();
  });

  it('closes', () => {
    const { c } = setup();
    c.api.onContextMenu(CONN_TREE_ID, { x: 1, y: 1 });
    c.api.closeMenu();
    expect(c.api.activeMenu.value).toBeNull();
    expect(c.api.isMenuOpen.value).toBe(false);
    c.dispose();
  });

  it('owns the target *and* the model, as a computed rather than a pushed signal', () => {
    // The model lives in a `computed`, which re-evaluates only when a signal it read is written, so
    // it cannot loop with the bridge. A `signal` called `menuSectionsData` reappearing here would
    // mean someone reverted it.
    const { c } = setup();
    expect('menuSections' in c.api).toBe(true);
    expect('menuSectionsData' in c.api).toBe(false);
    // A computed, not a signal: no `set` on the handle the bridge subscribes to.
    expect((c.api.menuSections as unknown as { set?: unknown }).set).toBeUndefined();

    c.api.onContextMenu(CONN_TREE_ID, { x: 1, y: 1 });
    expect(c.api.menuTarget.value).not.toBeNull();
    expect(c.api.menuSections.value.length).toBeGreaterThan(0);
    c.dispose();
  });

  it('does not open a menu for a row whose connection is gone', () => {
    const { c } = setup({ connections: [] });
    c.api.onContextMenu(CONN_TREE_ID, { x: 1, y: 1 });
    expect(c.api.activeMenu.value).toBeNull();
    expect(c.api.menuSections.value).toEqual([]);
    c.dispose();
  });
});

describe('sidebarController — drag and drop', () => {
  const FOLDER_ROWS = [
    { id: 'node-conn', nodeType: 'connection', itemId: CONN_ID, parentId: null, sortOrder: 1 },
    { id: 'node-f1', nodeType: 'folder', name: 'F1', parentId: null, sortOrder: 0 },
    { id: 'node-f2', nodeType: 'folder', name: 'F2', parentId: null, sortOrder: 2 }
  ];

  async function withRows() {
    const harness = setup({ sections: { connections: FOLDER_ROWS } });
    await vi.waitFor(() => expect(harness.c.api.connectionsTree.value).toHaveLength(3));
    return harness;
  }

  it('overrides the drop zone to "on" for a collection over a valid target', () => {
    const { c } = setup();
    // Another connection, and another database on this one: the two destinations a copy has.
    expect(c.api.overrideDropZone(COLL_ID, 'connection:other')).toBe('on');
    expect(c.api.overrideDropZone(COLL_ID, encodeTreeId('db', CONN_ID, 'other-db'))).toBe('on');
    c.dispose();
  });

  /**
   * A collection is dragged to be copied somewhere else, so anything that is not somewhere else is
   * refused outright rather than deferred to the tree's reorder geometry. Otherwise dragging a
   * collection would light up folders, draw insertion carets between rows and unroll the root
   * band, none of which the drop honours.
   */
  it('refuses every row a collection drag could not be copied to', () => {
    const { c } = setup();
    expect(c.api.overrideDropZone(COLL_ID, 'folder:f1')).toBe('none');
    expect(c.api.overrideDropZone(COLL_ID, '__root_drop__')).toBe('none');
    // Its own database, and its own connection with no database named: neither is a destination.
    expect(c.api.overrideDropZone(COLL_ID, DB_ID)).toBe('none');
    expect(c.api.overrideDropZone(COLL_ID, `connection:${CONN_ID}`)).toBe('none');
    c.dispose();
  });

  it('refuses a database drag anywhere inside its own connection', () => {
    const { c } = setup();
    expect(c.api.overrideDropZone(DB_ID, `connection:${CONN_ID}`)).toBe('none');
    expect(c.api.overrideDropZone(DB_ID, COLL_ID)).toBe('none');
    expect(c.api.overrideDropZone(DB_ID, 'connection:other')).toBe('on');
    c.dispose();
  });

  it('leaves the drop zone alone for a folder drag', () => {
    const { c } = setup();
    expect(c.api.overrideDropZone('folder:f1', 'folder:f2')).toBeNull();
    expect(c.api.overrideDropZone('folder:f1', '__root_drop__')).toBeNull();
    c.dispose();
  });

  it('opens the collection copy modal when dropped on another connection', () => {
    const { c, commands } = setup();
    c.api.onDragEnd(COLL_ID, 'connection:other');

    expect(commands.openCollectionCopy).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME,
      targetConnectionId: 'other',
      targetDbName: ''
    });
    c.dispose();
  });

  it('ignores a collection dropped inside its own database', () => {
    const { c, commands } = setup();
    c.api.onDragEnd(COLL_ID, DB_ID);
    expect(commands.openCollectionCopy).not.toHaveBeenCalled();
    c.dispose();
  });

  it('opens the database copy modal across connections', () => {
    const { c, commands } = setup();
    c.api.onDragEnd(DB_ID, 'connection:other');
    expect(commands.openDatabaseCopy).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      targetConnectionId: 'other'
    });
    c.dispose();
  });

  it('moves a connection to the root, appended last', async () => {
    const { c, sidecar } = await withRows();
    c.api.onDragEnd(CONN_TREE_ID, '__root_drop__');

    await vi.waitFor(() =>
      expect(sidecar.sidebarTree.moveNode.mutate).toHaveBeenCalledWith({
        id: 'node-conn',
        parentId: null,
        siblingIds: ['node-f1', 'node-f2', 'node-conn']
      })
    );
    c.dispose();
  });

  it('re-parents into a folder on an "on" drop', async () => {
    const { c, sidecar } = await withRows();
    c.api.onDragEnd(CONN_TREE_ID, 'folder:node-f1', 'on');

    await vi.waitFor(() =>
      expect(sidecar.sidebarTree.moveNode.mutate).toHaveBeenCalledWith({
        id: 'node-conn',
        parentId: 'node-f1',
        siblingIds: ['node-conn']
      })
    );
    c.dispose();
  });

  it('inserts after the target on an "after" drop', async () => {
    const { c, sidecar } = await withRows();
    c.api.onDragEnd(CONN_TREE_ID, 'folder:node-f1', 'after');

    await vi.waitFor(() =>
      expect(sidecar.sidebarTree.moveNode.mutate).toHaveBeenCalledWith({
        id: 'node-conn',
        parentId: null,
        siblingIds: ['node-f1', 'node-conn', 'node-f2']
      })
    );
    c.dispose();
  });

  it('inserts before the target on a "before" drop', async () => {
    const { c, sidecar } = await withRows();
    c.api.onDragEnd(CONN_TREE_ID, 'folder:node-f2', 'before');

    await vi.waitFor(() =>
      expect(sidecar.sidebarTree.moveNode.mutate).toHaveBeenCalledWith({
        id: 'node-conn',
        parentId: null,
        siblingIds: ['node-f1', 'node-conn', 'node-f2']
      })
    );
    c.dispose();
  });

  it('ignores a drop onto its own descendant', async () => {
    const child = [
      { id: 'node-f1', nodeType: 'folder', name: 'F1', parentId: null, sortOrder: 0 },
      { id: 'node-f2', nodeType: 'folder', name: 'F2', parentId: 'node-f1', sortOrder: 0 }
    ];
    const harness = setup({ sections: { connections: child } });
    await vi.waitFor(() => expect(harness.c.api.connectionsTree.value).toHaveLength(2));

    harness.c.api.onDragEnd('folder:node-f1', 'folder:node-f2', 'on');
    await drain();

    expect(harness.sidecar.sidebarTree.moveNode.mutate).not.toHaveBeenCalled();
    harness.c.dispose();
  });

  it('ignores a drag whose active row has no tree node', () => {
    const { c, sidecar } = setup();
    c.api.onDragEnd('connection:unknown', '__root_drop__');
    expect(sidecar.sidebarTree.moveNode.mutate).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('sidebarController — search auto-expand', () => {
  // The search reads every cached row, so each term waits for that read to land.
  it('expands the connection and the matching database while filtering', async () => {
    const { c } = setup();
    c.api.setSearchTerm('order');
    await settle();

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    c.dispose();
  });

  it('restores the pre-filter expansion when the term clears', async () => {
    const { c } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID]);
    c.api.setSearchTerm('order');
    await settle();
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);

    c.api.setSearchTerm('');

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    c.dispose();
  });

  it('does not restore anything when no filter was ever applied', () => {
    const { c } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID, DB_ID]);
    c.api.setSearchTerm('');
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    c.dispose();
  });

  it('skips a database whose name does not match and whose collections do not either', async () => {
    const { c } = setup({
      connections: [
        {
          id: CONN_ID,
          name: 'Local',
          uri: 'x',
          databases: [
            { name: DB_NAME, collections: [{ name: COLL_NAME }] },
            { name: 'other', collections: [{ name: 'nothing' }] }
          ]
        }
      ]
    });
    c.api.setSearchTerm('order');
    await settle();

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    c.dispose();
  });

  it('leaves the expansion alone when a term matches nothing', async () => {
    // A term with no matches must not collapse everything, and the pre-filter snapshot must survive
    // it so the eventual restore is still right.
    const { c } = setup();
    c.api.setSearchTerm('s');
    await settle();
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    c.api.setSearchTerm('zzz');
    await settle();
    expect(c.api.matchCount.value).toBe(0);
    // No match means the effect leaves the expansion alone rather than clearing it.
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    c.dispose();
  });
});

describe('sidebarController — the folder reconcile effect', () => {
  it('adds a server-expanded folder to the local expansion', async () => {
    const { c } = setup({
      sections: {
        connections: [
          {
            id: 'f1',
            nodeType: 'folder',
            name: 'F1',
            parentId: null,
            sortOrder: 0,
            isCollapsed: false
          }
        ]
      }
    });

    await vi.waitFor(() => expect(c.api.expandedItems.value).toEqual(['folder:f1']));
    c.dispose();
  });

  it('removes a server-collapsed folder from it', async () => {
    const { c } = setup({
      sections: {
        connections: [
          {
            id: 'f1',
            nodeType: 'folder',
            name: 'F1',
            parentId: null,
            sortOrder: 0,
            isCollapsed: true
          }
        ]
      }
    });
    c.api.seedExpandedItems(['folder:f1', CONN_TREE_ID]);

    await vi.waitFor(() => expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]));
    c.dispose();
  });

  it('writes nothing when the section has no folders', async () => {
    vi.useFakeTimers();
    const { c, sidecar } = setup({
      sections: {
        connections: [{ id: 'n1', nodeType: 'connection', itemId: CONN_ID, sortOrder: 0 }]
      }
    });
    await vi.waitFor(() => expect(c.api.connectionsTree.value).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(600);

    expect(c.api.expandedItems.value).toEqual([]);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does not fight a user collapse of a server-expanded folder', async () => {
    // The previous-value guard: the reconcile ran when the rows changed, and it must not
    // re-run when only `expandedItems` moves. Without the guard — or with a tracked read
    // of `expandedItems` — collapsing this folder locally would be undone at once.
    const { c } = setup({
      sections: {
        connections: [
          {
            id: 'f1',
            nodeType: 'folder',
            name: 'F1',
            parentId: null,
            sortOrder: 0,
            isCollapsed: false
          }
        ]
      }
    });
    await vi.waitFor(() => expect(c.api.expandedItems.value).toEqual(['folder:f1']));

    c.api.onExpandedItemsChange([]);
    await drain();

    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });
});

describe('sidebarController — the hover preview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  const rect = (top: number) => ({ top, left: 0, right: 0, bottom: 0 }) as DOMRect;

  it('shows nothing before 600ms and the node after', () => {
    const { c } = setup();
    c.api.startHover(COLL_ID, () => rect(1));
    expect(c.api.hoveredNode.value).toBeNull();

    vi.advanceTimersByTime(600);

    expect(c.api.hoveredNode.value).toEqual({ itemId: COLL_ID, rect: rect(1) });
    c.dispose();
  });

  it('measures the row when the card shows, not when the pointer arrives', () => {
    // A row can move within 600ms (a sync landing above it), and the card has to be placed where it
    // is.
    let top = 10;
    const { c } = setup();
    c.api.startHover(COLL_ID, () => rect(top));
    top = 99;
    vi.advanceTimersByTime(600);

    expect(c.api.hoveredNode.value?.rect.top).toBe(99);
    c.dispose();
  });

  it('ignores a repeat hover of the row already shown', () => {
    const getRect = vi.fn(() => rect(1));
    const { c } = setup();
    c.api.startHover(COLL_ID, getRect);
    vi.advanceTimersByTime(600);
    expect(getRect).toHaveBeenCalledTimes(1);

    c.api.startHover(COLL_ID, getRect);
    vi.advanceTimersByTime(600);

    expect(getRect).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('restarts the timer for a different row', () => {
    const { c } = setup();
    c.api.startHover(COLL_ID, () => rect(1));
    vi.advanceTimersByTime(400);
    c.api.startHover(DB_ID, () => rect(2));
    vi.advanceTimersByTime(400);
    // Only 400ms into the second hover: nothing is shown yet, and the first was dropped.
    expect(c.api.hoveredNode.value).toBeNull();

    vi.advanceTimersByTime(200);
    expect(c.api.hoveredNode.value?.itemId).toBe(DB_ID);
    c.dispose();
  });

  it('clearHover cancels a pending timer', () => {
    const { c } = setup();
    // The status poll owns a timer of its own, so this is measured as a delta.
    const idle = vi.getTimerCount();
    c.api.startHover(COLL_ID, () => rect(1));
    expect(vi.getTimerCount()).toBe(idle + 1);

    c.api.clearHover();
    expect(vi.getTimerCount()).toBe(idle);
    vi.advanceTimersByTime(1_000);

    expect(c.api.hoveredNode.value).toBeNull();
    c.dispose();
  });

  it('leaves no hover timer behind on dispose', () => {
    const { c } = setup();
    c.api.startHover(COLL_ID, () => rect(1));
    c.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('projects the hovered collection into a preview payload', async () => {
    const { c } = setup();
    // A visible collection row sits in an open list, whose details the card reads.
    await openTree(c);
    c.api.startHover(COLL_ID, () => rect(1));
    vi.advanceTimersByTime(600);

    expect(c.api.hoveredPreviewData.value).toEqual({
      type: 'collection',
      data: expect.objectContaining({
        collectionName: COLL_NAME,
        dbName: DB_NAME,
        connectionName: 'Local',
        writeProtected: false
      })
    });
    c.dispose();
  });

  it('projects nothing while nothing is hovered', () => {
    const { c } = setup();
    expect(c.api.hoveredPreviewData.value).toBeNull();
    c.dispose();
  });
});

describe('sidebarController — navigation listeners', () => {
  it("revealSqlObject opens the SQL table's rows and selects it; a hidden one says why", async () => {
    const { c, events, toast } = setup();
    events.revealSqlObject.emit({ connectionId: 'pg-1', locator: PG_TABLE, label: 'orders' });
    await drain();
    const path = postgresqlRevealPath('pg-1', PG_TABLE);
    expect(c.api.expandedItems.value).toEqual(expect.arrayContaining(path.open));
    expect(c.api.focusedItemId.value).toBe(path.row);
    events.revealSqlObject.emit({
      connectionId: 'pg-1',
      locator: { ...PG_TABLE, schema: 'pg_catalog', name: 'pg_class' },
      label: 'pg_class'
    });
    await drain();
    expect(toast.info).toHaveBeenCalledWith('pg_class is hidden in the tree', {
      detail:
        "The connection's tree options hide system schemas. Change it in the connection's options."
    });
    c.dispose();
  });

  it('navigateToCollection expands both levels and asks for a scroll', async () => {
    const { c, events } = setup();
    events.navigateToCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);
    expect(c.api.focusedItemId.value).toBe(COLL_ID);
    expect(c.api.scrollRequest.value).toEqual({ treeId: COLL_ID, seq: 1 });
    c.dispose();
  });

  it('navigateToCollection syncs both levels when the connection is empty', async () => {
    const { c, events, commands, sidecar } = setup({ connections: EMPTY_CONNECTIONS });
    events.navigateToCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledWith(
      { connectionId: CONN_ID },
      expect.anything()
    );
    // The database's collections were never listed either, so the reveal lists them too.
    expect(commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME },
      expect.anything()
    );
    // Both opened lists read their details; the profiles are not re-read.
    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: null },
      expect.anything()
    );
    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: expect.objectContaining({ database: DB_NAME }) },
      expect.anything()
    );
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    c.dispose();
  });

  it('navigateToDatabase expands the connection and scrolls to the database', async () => {
    const { c, events } = setup();
    events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME });
    await drain();

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    expect(c.api.scrollRequest.value?.treeId).toBe(DB_ID);
    c.dispose();
  });

  it('navigateToConnection only scrolls', async () => {
    const { c, events } = setup();
    events.navigateToConnection.emit({ connectionId: CONN_ID });
    await drain();

    expect(c.api.expandedItems.value).toEqual([]);
    expect(c.api.scrollRequest.value?.treeId).toBe(CONN_TREE_ID);
    c.dispose();
  });

  it('refreshes through refreshList when the palette asks, as F5 does', async () => {
    const h = setup();
    const order = recordOrder(h);
    h.events.navigateToConnection.emit({ connectionId: CONN_ID, refresh: true });
    await drain();
    // The connection list's refresh, the one the menu's Refresh Databases runs: connect first.
    expect(order).toContain('connect');
    expect(order).toContain('refreshDatabases');
    expect(h.c.api.scrollRequest.value?.treeId).toBe(CONN_TREE_ID);

    order.length = 0;
    h.events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME, refresh: true });
    await drain();
    expect(h.commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME },
      expect.anything()
    );
    expect(h.c.api.scrollRequest.value?.treeId).toBe(DB_ID);
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  it('reveals only after the refresh settles, and still reveals when it fails', async () => {
    const h = setup();
    let release: (() => void) | undefined;
    h.commands.refreshCollections.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)) as never
    );
    h.events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME, refresh: true });
    await drain();
    expect(h.c.api.scrollRequest.value?.treeId).not.toBe(DB_ID);
    release?.();
    await drain();
    expect(h.c.api.scrollRequest.value?.treeId).toBe(DB_ID);

    // A failed refresh is reported as F5's is, and the database is still revealed.
    h.commands.refreshCollections.mockRejectedValueOnce(new Error('not authorized'));
    h.events.navigateToConnection.emit({ connectionId: CONN_ID });
    await drain();
    h.events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME, refresh: true });
    await drain();
    expect(h.toast.error).toHaveBeenCalledWith('Failed to refresh database', {
      detail: 'not authorized'
    });
    expect(h.c.api.scrollRequest.value?.treeId).toBe(DB_ID);
    teardown(h);
  });

  it('reveals a connection only after its refresh settles', async () => {
    const h = setup();
    let release: (() => void) | undefined;
    h.commands.refreshDatabases.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)) as never
    );
    h.events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME });
    await drain();
    h.events.navigateToConnection.emit({ connectionId: CONN_ID, refresh: true });
    await drain();
    expect(h.c.api.scrollRequest.value?.treeId).toBe(DB_ID);
    release?.();
    await drain();
    expect(h.c.api.scrollRequest.value?.treeId).toBe(CONN_TREE_ID);
    teardown(h);
  });

  it('reveals with no refresh when the event does not ask for one', async () => {
    const h = setup();
    h.events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME });
    await drain();
    expect(h.commands.refreshCollections).not.toHaveBeenCalled();
    teardown(h);
  });

  it('a repeat scroll request for the same row still re-fires', async () => {
    // `seq` exists because the bridge's effect is keyed on this object: two navigations
    // to the same row must both scroll.
    const { c, events } = setup();
    events.navigateToConnection.emit({ connectionId: CONN_ID });
    await drain();
    const first = c.api.scrollRequest.value;
    events.navigateToConnection.emit({ connectionId: CONN_ID });
    await drain();

    expect(c.api.scrollRequest.value).not.toBe(first);
    expect(c.api.scrollRequest.value?.seq).toBe(2);
    c.dispose();
  });

  it('sidebarExpand with a connection only expands that one row', async () => {
    const { c, events, commands } = setup();
    events.sidebarExpand.emit({ connectionId: CONN_ID });
    await drain();

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    c.dispose();
  });

  it('sidebarExpand with a collection expands all three levels', async () => {
    const { c, events } = setup();
    events.sidebarExpand.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID, COLL_ID]);
    c.dispose();
  });

  it('sidebarExpand syncs collections when the database is empty', async () => {
    const { c, events, commands } = setup({
      connections: [
        { id: CONN_ID, name: 'Local', uri: 'x', databases: [{ name: DB_NAME, collections: [] }] }
      ]
    });
    events.sidebarExpand.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME },
      expect.anything()
    );
    expect(c.api.expandedItems.value).toContain(COLL_ID);
    c.dispose();
  });

  /**
   * The three reveal listeners share the tree's own reveal (`sidebar.sync.ts`).
   *
   * The four sync mutations are `reportedByCaller`, so a listener that does not catch leaves an
   * unhandled rejection with no message. A `savePassword: false` connection reached from the
   * command palette, a deep link or an MCP reveal must prompt for the password, as clicking its
   * row does.
   */
  describe('a reveal whose sync fails', () => {
    it('navigateToCollection reports a failed database sync', async () => {
      const { c, events, commands, toast } = setup({ connections: EMPTY_CONNECTIONS });
      commands.refreshDatabases.mockRejectedValue(new Error('Connection refused'));

      events.navigateToCollection.emit({
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: COLL_NAME
      });
      await drain();

      expect(toast.error).toHaveBeenCalledWith('Failed to sync databases', {
        detail: 'Connection refused'
      });
      c.dispose();
    });

    it('navigateToCollection prompts for a missing password and re-runs the sync', async () => {
      const { c, events, commands, sidecar, toast, passwordPrompt } = setup({
        connections: EMPTY_CONNECTIONS,
        passwordAnswers: ['s3cret']
      });
      commands.refreshDatabases
        .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
        .mockResolvedValue({ ok: 'syncDatabases' });

      events.navigateToCollection.emit({
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: COLL_NAME
      });
      await drain();

      expect(passwordPrompt.ask).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('"Local"') })
      );
      expect(sidecar.connectionTree.connect.mutate).toHaveBeenCalledWith(
        { connectionId: CONN_ID, password: 's3cret', configRevision: 1 },
        expect.anything()
      );
      // The signal is not a failure, so nothing about it reaches the user as one.
      expect(toast.error).not.toHaveBeenCalled();
      c.dispose();
    });

    it('navigateToDatabase reports a failed database sync', async () => {
      const { c, events, commands, toast } = setup({ connections: EMPTY_CONNECTIONS });
      commands.refreshDatabases.mockRejectedValue(new Error('Connection refused'));

      events.navigateToDatabase.emit({ connectionId: CONN_ID, dbName: DB_NAME });
      await drain();

      expect(toast.error).toHaveBeenCalledWith('Failed to sync databases', {
        detail: 'Connection refused'
      });
      c.dispose();
    });

    it('sidebarExpand reports a failed collection sync', async () => {
      const { c, events, commands, toast } = setup({
        connections: [
          { id: CONN_ID, name: 'Local', uri: 'x', databases: [{ name: DB_NAME, collections: [] }] }
        ]
      });
      commands.refreshCollections.mockRejectedValue(new Error('Connection refused'));

      events.sidebarExpand.emit({
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: COLL_NAME
      });
      await drain();

      expect(toast.error).toHaveBeenCalledWith('Failed to sync collections', {
        detail: 'Connection refused'
      });
      c.dispose();
    });

    it('sidebarExpand prompts for a missing password too', async () => {
      const { c, events, commands, passwordPrompt, toast } = setup({
        connections: EMPTY_CONNECTIONS,
        passwordAnswers: ['s3cret']
      });
      commands.refreshDatabases
        .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
        .mockResolvedValue({ ok: 'syncDatabases' });

      events.sidebarExpand.emit({ connectionId: CONN_ID, dbName: DB_NAME });
      await drain();

      expect(passwordPrompt.ask).toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      c.dispose();
    });
  });

  it('sidebarCollapse removes the deepest id it was given', async () => {
    const { c, events } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID, DB_ID, COLL_ID]);

    events.sidebarCollapse.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID, DB_ID]);

    events.sidebarCollapse.emit({ connectionId: CONN_ID, dbName: DB_NAME });
    await drain();
    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);

    events.sidebarCollapse.emit({ connectionId: CONN_ID });
    await drain();
    expect(c.api.expandedItems.value).toEqual([]);
    c.dispose();
  });

  it('refreshActiveCollection syncs indexes and stats in parallel, then toasts', async () => {
    const { c, events, sidecar, toast } = setup();
    events.refreshActiveCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    const vars = { connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME };
    expect(sidecar.refreshIndexes).toHaveBeenCalledWith(vars, expect.anything());
    expect(sidecar.connectionTree.calculateCollectionStats.mutate).toHaveBeenCalledWith(
      vars,
      expect.anything()
    );
    // The database's details are re-read, not the profiles.
    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(`Refreshed "${COLL_NAME}"`);
    c.dispose();
  });

  it('the collection row’s refresh does the same work, with no success toast', async () => {
    // The row's button and F5 (`onRefreshRow`) share the hotkey's refresh. The row spins and
    // updates in place, so the only toast is the hotkey's, which is pressed from the editor.
    const { c, sidecar, toast } = setup();

    c.api.onRefreshRow(COLL_ID);
    await drain();

    const vars = { connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME };
    expect(sidecar.refreshIndexes).toHaveBeenCalledWith(vars, expect.anything());
    expect(sidecar.connectionTree.calculateCollectionStats.mutate).toHaveBeenCalledWith(
      vars,
      expect.anything()
    );
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it("a collection refresh shows its indexes row's refresh as busy until it ends", async () => {
    const { c, sidecar } = setup();
    let release: () => void = () => {};
    sidecar.refreshIndexes.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ ok: 'syncIndexes' })))
    );
    /** The `busy` of the refresh button in the suffix of the row `id`. */
    const busyOf = (id: string): unknown => {
      const find = (nodes: { id: string; children?: any[]; suffix?: unknown }[]): any => {
        for (const node of nodes) {
          if (node.id === id) return node;
          const found = node.children ? find(node.children) : undefined;
          if (found) return found;
        }
        return undefined;
      };
      return find(c.api.treeNodes.value)?.suffix?.refresh?.busy;
    };
    const indexes = `indexes:${COLL_ID}`;
    // The collection's child rows show under an open database.
    await openTree(c);
    expect(busyOf(indexes)).toBe(false);

    c.api.onRefreshRow(COLL_ID);
    expect(busyOf(indexes)).toBe(true);

    // The fake `describe` reaches the held refresh after a microtask.
    await vi.waitFor(() => expect(sidecar.refreshIndexes).toHaveBeenCalled());
    release();
    await vi.waitFor(() => expect(busyOf(indexes)).toBe(false));
    c.dispose();
  });

  it('F5 on a schema, validation or index row refreshes nothing', async () => {
    const { c, sidecar, commands } = setup();

    for (const id of [`schema:${COLL_ID}`, `validation:${COLL_ID}`, `index:total_-1:${COLL_ID}`]) {
      c.api.onRefreshRow(id);
    }
    await drain();

    expect(sidecar.refreshIndexes).not.toHaveBeenCalled();
    expect(sidecar.connectionTree.calculateCollectionStats.mutate).not.toHaveBeenCalled();
    expect(commands.refreshCollections).not.toHaveBeenCalled();
    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    c.dispose();
  });

  it('F5 on a collection named y:indexes refreshes that collection', async () => {
    const { c, sidecar } = setup();

    c.api.onRefreshRow(encodeTreeId('collection', CONN_ID, DB_NAME, 'y:indexes'));
    await drain();

    const vars = { connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'y:indexes' };
    expect(sidecar.refreshIndexes).toHaveBeenCalledTimes(1);
    expect(sidecar.refreshIndexes).toHaveBeenCalledWith(vars, expect.anything());
    expect(sidecar.connectionTree.calculateCollectionStats.mutate).toHaveBeenCalledWith(
      vars,
      expect.anything()
    );
    c.dispose();
  });

  it('a second refresh of a busy collection starts nothing', async () => {
    const { c, sidecar } = setup();

    c.api.onRefreshRow(COLL_ID);
    c.api.onRefreshRow(COLL_ID);
    await drain();

    expect(sidecar.refreshIndexes).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('refreshActiveCollection toasts the failure and still clears its loading keys', async () => {
    const { c, events, sidecar, toast } = setup();
    sidecar.refreshIndexes.mockRejectedValueOnce(new Error('boom'));

    events.refreshActiveCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(toast.error).toHaveBeenCalledWith('Failed to refresh collection', { detail: 'boom' });
    expect(toast.success).not.toHaveBeenCalled();
    // Both keys are released in the `finally`, so the spinner cannot stick.
    expect(c.api.treeNodes.value[0]!.id).toBe(CONN_TREE_ID);
    c.dispose();
  });

  it('stops listening on dispose', async () => {
    const { c, events, sidecar } = setup();
    c.dispose();

    events.navigateToCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
  });
});

describe('sidebarController — the refresh-collection hotkey', () => {
  it('emits refreshActiveCollection for the focused collection', () => {
    const { c, events } = setup();
    const seen: unknown[] = [];
    events.refreshActiveCollection.on((payload) => seen.push(payload));
    c.api.setFocused(COLL_ID);

    c.api.refreshFocusedCollection();

    // The exact payload the listener destructures.
    expect(seen).toEqual([{ connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME }]);
    c.dispose();
  });

  it('emits nothing when the focused id has no collection to refresh', () => {
    // A partially-encoded id: `dbName`/`collectionName` decode to `undefined`, and with
    // no active query tab there is no fallback target either.
    const { c, events } = setup();
    const seen: unknown[] = [];
    events.refreshActiveCollection.on((payload) => seen.push(payload));
    c.api.setFocused(encodeTreeId('collection', CONN_ID));

    c.api.refreshFocusedCollection();

    expect(seen).toEqual([]);
    c.dispose();
  });

  it('emits nothing when nothing is focused', () => {
    const { c, events } = setup();
    const seen: unknown[] = [];
    events.refreshActiveCollection.on((payload) => seen.push(payload));

    c.api.refreshFocusedCollection();

    expect(seen).toEqual([]);
    c.dispose();
  });

  it('falls back to the active query tab when the focused row is not a collection', () => {
    const { c, events } = setup({
      workspace: { activePanelId: 'p1', panels: { p1: { activeTabId: 't1' } } }
    });
    // The active tab's body (with its result collection) comes from tab.get.
    injectActiveTab({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      result: { collectionName: COLL_NAME }
    });
    const seen: unknown[] = [];
    events.refreshActiveCollection.on((payload) => seen.push(payload));
    c.api.setFocused(DB_ID);

    c.api.refreshFocusedCollection();

    expect(seen).toEqual([{ connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME }]);
    c.dispose();
  });
});

/**
 * The Sidebar is a persistent controller that
 * appController SUSPENDS when the sidebar is hidden — instead of a
 * `useSession` session torn down on hide. These pins prove the controller
 * behaves correctly under suspend/resume, which is the lifecycle a
 * `ctx.attach(sidebarController)` + a `sidebarVisible`-driven effect would put
 * it through: `createTestController` makes the sidebar the root, so
 * `c.suspend()` / `c.resume()` exercise the SAME `ControllerInstance.suspend()`
 * / `.resume()` code path an appController attach-driver calls.
 *
 * Mechanism (`@kontsedal/olas-core` `controller/instance.ts` suspend/resume):
 *  - `createQuery` subscriptions are `subscription-cache` entries → suspend RELEASES
 *    the entry (its `refetchInterval` stops); resume re-acquires and refetches
 *    if stale. This is the `getConnectionStatuses` poll (pin 2).
 *  - `ctx.on` subscriptions are `subscription` entries → suspend does NOT touch
 *    them, so a refresh requested while hidden still reaches the live listener
 *    (pin 3 — the BACKLOG #16 win); only `dispose()` unsubscribes them.
 *  - `createMutation` are `cleanup` entries → also untouched by suspend, so the
 *    refresh handler's `syncIndexes` / `calculateCollectionStats` writes still
 *    execute while suspended.
 */
describe('sidebarController — persistent-suspended lifecycle', () => {
  describe('the getConnectionStatuses poll stops when hidden (pin 2)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      // The olas refetchInterval skips ticks while the document is hidden
      // (connectionTree.ts) — pin it visible so a frozen count means suspend,
      // not backgrounding.
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });
    afterEach(() => vi.useRealTimers());

    it('polls while awake, FREEZES while suspended, and refetches on resume', async () => {
      // `resolveUiState` so the always-on `uiState.get` fetch settles and `waitForIdle` resolves.
      const { c, sidecar } = setup({ resolveUiState: true });
      const poll = sidecar.connectionTree.getConnectionStatuses.query;
      await c.waitForIdle();

      const awake = poll.mock.calls.length;
      expect(awake).toBeGreaterThanOrEqual(1); // the initial fetch fired on construction

      // A poll tick fires while the sidebar is on screen (30s refetchInterval).
      await vi.advanceTimersByTimeAsync(60_000); // two intervals of margin
      const afterTicks = poll.mock.calls.length;
      expect(afterTicks).toBeGreaterThan(awake); // actively polling

      // Hide → suspend releases the entry, so its refetchInterval stops entirely.
      c.suspend();
      await vi.advanceTimersByTimeAsync(120_000); // four more intervals
      expect(poll.mock.calls.length).toBe(afterTicks); // FROZEN — the poll stopped

      // Show → resume re-acquires the (now stale, staleTime 10s) entry and refetches.
      c.resume();
      await c.waitForIdle();
      expect(poll.mock.calls.length).toBeGreaterThan(afterTicks); // refetched on re-show
      c.dispose();
    });
  });

  describe('refresh-while-hidden reaches the persistent controller (pin 3, BACKLOG #16)', () => {
    const vars = { connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME };

    it('runs the refresh sync while SUSPENDED — the ctx.on listener survives the suspend', async () => {
      const { c, events, sidecar } = setup();

      // Hide the sidebar: appController suspends the child here (poll stopped,
      // effects torn down), but the controller is NOT disposed.
      c.suspend();

      // A refresh requested while hidden (the hotkey / MCP path emits this) still
      // runs: `ctx.on(refreshActiveCollection)` is alive across suspend, and its
      // `createMutation` writes still execute.
      events.refreshActiveCollection.emit(vars);
      await drain();

      expect(sidecar.refreshIndexes).toHaveBeenCalledWith(vars, expect.anything());
      expect(sidecar.connectionTree.calculateCollectionStats.mutate).toHaveBeenCalledWith(
        vars,
        expect.anything()
      );
      c.dispose();
    });

    it('does NOT run once DISPOSED — proving it is persistence, not the emit, that carries the win', async () => {
      const { c, events, sidecar } = setup();
      // Hiding the sidebar by UNMOUNTING it disposes the controller and
      // unsubscribes its bus listeners — this is the state BACKLOG #16 describes.
      c.dispose();

      events.refreshActiveCollection.emit(vars);
      await drain();

      expect(sidecar.refreshIndexes).not.toHaveBeenCalled();
      expect(sidecar.connectionTree.calculateCollectionStats.mutate).not.toHaveBeenCalled();
    });
  });
});

describe('sidebarController — pushed commands', () => {
  it('does nothing rather than throwing before the bridge has pushed anything', async () => {
    // The frame between construction and the bridge's first effect — before the sidebar
    // has painted. Every command read is optional-called.
    const { c, toast } = setup({ wireCommands: false });

    expect(() => c.api.onAddConnection()).not.toThrow();
    expect(() => c.api.toggleSection('pinned')).not.toThrow();
    await expect(c.api.onUnpin(CONN_ID, DB_NAME, COLL_NAME)).resolves.toBeUndefined();
    await expect(c.api.onOpenQuery(FAVORITE)).resolves.toBeUndefined();
    expect(toast.success).toHaveBeenCalledWith(`Unpinned "${COLL_NAME}"`);
    c.dispose();
  });

  // (The "routes the next call to a swapped command" test is retired: the pinned
  // refresh is a direct `pinnedCollectionsQuery.invalidate()` now, not a re-pushable command,
  // so there is no detached-observer hazard to guard.)
});

// The context menu

/**
 * Records the order of the interesting steps. Nearly every handler below is a
 * `write → refresh → toast` chain whose *sequence* is the load-bearing part, and
 * three separate `toHaveBeenCalled` assertions cannot see a reordering.
 */
function recordOrder(h: ReturnType<typeof setup>) {
  const order: string[] = [];
  // The tree refresh is a real refetch now, so the fetcher is the seam that records it.
  const readProfiles = h.sidecar.providerProfiles.list.query.getMockImplementation();
  h.sidecar.providerProfiles.list.query.mockImplementation(async (...args) => {
    order.push('refetchConnections');
    return readProfiles?.(...args) ?? [];
  });
  invalidatePinned.mockImplementation(async () => {
    order.push('refetchPinnedCollections');
  });
  invalidateFavorites.mockImplementation(async () => {
    order.push('refetchFavoriteQueries');
  });
  // A listing refresh is recorded by its spy (`refreshDatabases`, `refreshCollections`), after
  // the generic loop below.
  invalidateShell.mockImplementation(async () => {
    order.push('workspaceChanged');
  });
  h.toast.success.mockImplementation(() => {
    order.push('toast.success');
  });
  h.toast.error.mockImplementation(() => {
    order.push('toast.error');
  });
  h.confirm.ask.mockImplementation(async () => {
    order.push('confirm');
    return true;
  });
  // olas 0.5.0: the refresh helpers go through `invalidate` (not `prefetch`), so track
  // the section refresh there.
  sectionInvalidate.mockImplementation((section: unknown) => {
    order.push(`refreshSection:${String(section)}`);
    return Promise.resolve();
  });
  const procedures = [
    ...Object.entries(h.sidecar.connectionTree),
    ...Object.entries(h.sidecar.providerProfiles).map(
      ([name, procedure]) => [`providerProfiles.${name}`, procedure] as const
    ),
    ...Object.entries(h.sidecar.providerCatalog).map(
      ([name, procedure]) => [`providerCatalog.${name}`, procedure] as const
    )
  ];
  for (const [name, procedure] of procedures) {
    const write = (procedure as { mutate?: ReturnType<typeof vi.fn> }).mutate;
    if (!write) continue;
    const original = write.getMockImplementation() as
      | ((...args: unknown[]) => Promise<unknown>)
      | undefined;
    write.mockImplementation(async (...args: unknown[]) => {
      order.push(name);
      return original ? await original(...args) : {};
    });
  }
  // A list's details re-read (`rereadDetails`): an open list's
  // `describeChildren` entry is fetched again. A closed list's entry has no reader, so its
  // re-read only marks it stale and records nothing.
  const describe = h.sidecar.providerCatalog.describeChildren.query;
  const describeOriginal = describe.getMockImplementation() as (...args: unknown[]) => unknown;
  describe.mockImplementation((async (...args: unknown[]) => {
    order.push('rereadDetails');
    return describeOriginal(...args);
  }) as never);
  for (const [name, spy] of [
    ['refreshDatabases', h.sidecar.refreshDatabases],
    ['refreshCollections', h.sidecar.refreshCollections],
    ['refreshIndexes', h.sidecar.refreshIndexes]
  ] as const) {
    const original = spy.getMockImplementation() as
      | ((...args: unknown[]) => Promise<unknown>)
      | undefined;
    spy.mockImplementation((async (...args: unknown[]) => {
      order.push(name);
      return original ? await original(...args) : {};
    }) as never);
  }
  return order;
}

const teardown = (h: { c: { dispose: () => void } }): void => h.c.dispose();

describe('sidebarController — the context-menu model', () => {
  it('is one stable empty array while no menu is open', () => {
    const { c } = setup();
    expect(c.api.menuSections.value).toEqual([]);
    // Identity, not just emptiness: the hook minted a fresh `[]` per render, which pushed
    // a new value through the view's memo on every unrelated re-render.
    expect(c.api.menuSections.value).toBe(c.api.menuSections.value);
    c.dispose();
  });

  it('builds the connection menu, offline, with its four canonical items', () => {
    const { c } = setup();
    const sections = openMenu(c, CONN_TREE_ID);

    expect(sections.map((s) => s.id)).toEqual([
      'actions',
      'data-operations',
      'settings',
      'destructive'
    ]);
    const ids = [...itemsById(sections).keys()];
    expect(ids).toEqual([
      'connect',
      'create-database',
      'refresh',
      'refresh-all',
      'cluster-monitor',
      'user-management',
      'import-database',
      'edit',
      'delete'
    ]);
    // The four labels of the menu.
    const items = itemsById(sections);
    // No Connection attempts row (the user, 2026-11-06): Ctrl+K and the Logs window open them.
    expect(items.has('logs')).toBe(false);
    expect(items.get('create-database')!.label).toBe('Create Database');
    expect(items.get('refresh')!.label).toBe('Refresh Databases');
    expect(items.get('edit')!.label).toBe('Edit Connection');
    expect(items.get('delete')!.label).toBe('Delete Connection');
    expect(items.get('delete')!.danger).toBe(true);
    c.dispose();
  });

  it('swaps Connect for Disconnect once the status query says online', async () => {
    const { c } = setup({ statuses: { [CONN_ID]: 'online' } });
    expect(itemsById(openMenu(c, CONN_TREE_ID)).has('connect')).toBe(true);

    await vi.waitFor(() => expect(c.api.connectionStatuses.value).toEqual({ [CONN_ID]: 'online' }));

    const items = itemsById(c.api.menuSections.value);
    expect(items.has('connect')).toBe(false);
    expect(items.get('disconnect')!.label).toBe('Disconnect');
    c.dispose();
  });

  it('builds the database menu, with Calculate Size while there are no stats', () => {
    const { c } = setup();
    const sections = openMenu(c, DB_ID);

    expect(sections.map((s) => s.id)).toEqual([
      'actions',
      'data-operations',
      'analysis',
      'settings',
      'visibility',
      'destructive'
    ]);
    const items = itemsById(sections);
    expect([...items.keys()]).toEqual([
      'create-collection',
      'refresh',
      'import-collection',
      'export-database',
      'database-map',
      'calculate-size',
      'copy-name',
      'rename-database',
      'hide',
      'drop-database'
    ]);
    expect(items.get('hide')!.label).toBe('Hide');
    expect(items.get('calculate-size')!.label).toBe('Calculate Size');
    expect(items.get('refresh')!.label).toBe('Refresh Collections');
    c.dispose();
  });

  it('says Recalculate Size once the database has stats', async () => {
    const { c } = setup({ connections: CONNECTIONS_WITH_INDEX });
    // The menu target takes the row's size from its list's details.
    await openTree(c);
    expect(itemsById(openMenu(c, DB_ID)).get('calculate-size')!.label).toBe('Recalculate Size');
    c.dispose();
  });

  it('builds the collection menu, unpinned, with the snippets submenu', () => {
    const { c } = setup({ pinnedCollections: [] });
    const sections = openMenu(c, COLL_ID);

    expect(sections.map((s) => s.id)).toEqual([
      'actions',
      'analysis',
      'favorites',
      'data-operations',
      'settings',
      'visibility',
      'destructive'
    ]);
    const items = itemsById(sections);
    expect(items.get('hide')!.label).toBe('Hide');
    expect(items.get('open-collection')!.label).toBe('Open');
    expect(items.get('analyze-schema')!.label).toBe('Schema');
    expect(items.get('show-on-database-map')!.label).toBe('Show on Database Map');
    expect(items.get('rename-collection')!.label).toBe('Rename');
    expect(items.get('delete')!.label).toBe('Drop Collection');
    expect(items.get('clear-collection')!.danger).toBe(true);
    expect(items.get('pin')!.label).toBe('Pin');
    expect(items.has('unpin')).toBe(false);

    // The submenu: one row per snippet, then a separator, then Customize…
    const snippetItem = sections[0]!.items.find((i) => i.id === 'snippets')!;
    expect((snippetItem.children ?? []).map((child) => child.id)).toEqual([
      'snippet-snip-1',
      'snippet-sep-customize',
      'snippet-customize'
    ]);
    expect(snippetItem.children![0]!.label).toBe('Count documents');
    expect(snippetItem.children![1]!.separator).toBe(true);
    c.dispose();
  });

  it('offers Unpin instead of Pin for a pinned collection', () => {
    const { c } = setup();
    const items = itemsById(openMenu(c, COLL_ID));
    expect(items.get('unpin')!.label).toBe('Unpin');
    expect(items.has('pin')).toBe(false);
    c.dispose();
  });

  it('flips Pin to Unpin when the pinned list arrives after the menu is open', () => {
    // The pinned read is olas; this is the only place a stale read shows up in the
    // menu: the star item would keep offering to pin an already-pinned collection, 409ing.
    const { c } = setup({ pinnedCollections: [] });
    expect(itemsById(openMenu(c, COLL_ID)).has('pin')).toBe(true);

    setPinned(PINNED);

    expect(itemsById(c.api.menuSections.value).has('unpin')).toBe(true);
    c.dispose();
  });

  it('says Recalculate Size once the collection has stats', async () => {
    const { c } = setup({ connections: CONNECTIONS_WITH_INDEX });
    // The menu target takes the row's size from its list's details.
    await openTree(c);
    expect(itemsById(openMenu(c, COLL_ID)).get('calculate-stats')!.label).toBe('Recalculate Size');
    c.dispose();
  });

  it('re-mints the snippets submenu when snippets.getAll resolves after the open', () => {
    // The menu computed reads `snippetsSub.data.value` directly, so a later
    // `snippets.getAll` resolution re-mints the submenu without reopening. Frozen, it would
    // show only "Customize…". `setSnippets` patches the olas query the computed subscribes to.
    const { c } = setup({ snippets: [] });
    const snippets = () =>
      (c.api.menuSections.value[0]!.items.find((i) => i.id === 'snippets')!.children ?? []).map(
        (child) => child.id
      );
    openMenu(c, COLL_ID);
    expect(snippets()).toEqual(['snippet-sep-customize', 'snippet-customize']);

    setSnippets(SNIPPETS);

    expect(snippets()).toEqual(['snippet-snip-1', 'snippet-sep-customize', 'snippet-customize']);
    c.dispose();
  });

  it('builds the three child-row menus and the index menu', async () => {
    const { c } = setup({ connections: CONNECTIONS_WITH_INDEX });
    // The index row resolves from its database's details.
    await openTree(c);

    expect([...itemsById(openMenu(c, `schema:${COLL_ID}`)).keys()]).toEqual(['view-schema']);
    c.api.closeMenu();

    expect([...itemsById(openMenu(c, `validation:${COLL_ID}`)).keys()]).toEqual([
      'edit-validation',
      'remove-validation'
    ]);
    c.api.closeMenu();

    expect([...itemsById(openMenu(c, `indexes:${COLL_ID}`)).keys()]).toEqual([
      'create-index',
      'refresh'
    ]);
    expect(itemsById(c.api.menuSections.value).get('refresh')!.label).toBe('Refresh Indexes');
    c.api.closeMenu();

    const indexItems = itemsById(openMenu(c, `index:total_-1:${COLL_ID}`));
    expect([...indexItems.keys()]).toEqual(['rebuild', 'drop']);
    expect(indexItems.get('drop')!.danger).toBe(true);
    c.dispose();
  });

  it('gives each target type only its own items', () => {
    // The hook's thirty `if (target?.type !== 'x') return` guards are the builder's shape
    // now, so this is where that check lives.
    const { c } = setup({ connections: CONNECTIONS_WITH_INDEX });
    const seen = new Map<string, string[]>();
    for (const treeId of [
      CONN_TREE_ID,
      DB_ID,
      COLL_ID,
      `schema:${COLL_ID}`,
      `validation:${COLL_ID}`,
      `indexes:${COLL_ID}`,
      `index:total_-1:${COLL_ID}`
    ]) {
      seen.set(treeId, [...itemsById(openMenu(c, treeId)).keys()]);
      c.api.closeMenu();
    }

    // Nothing collection-only leaks into a child row, and nothing connection-only into a
    // database menu.
    expect(seen.get(`schema:${COLL_ID}`)).not.toContain('open-collection');
    expect(seen.get(`indexes:${COLL_ID}`)).not.toContain('rebuild');
    expect(seen.get(`index:total_-1:${COLL_ID}`)).not.toContain('create-index');
    expect(seen.get(DB_ID)).not.toContain('edit');
    expect(seen.get(CONN_TREE_ID)).not.toContain('create-collection');
    c.dispose();
  });

  it('tags the debloater feature ids, submenu children included', () => {
    const { c } = setup();
    const items = itemsById(openMenu(c, COLL_ID));

    expect(items.get('analyze-schema')!.featureId).toBe('ctx.sidebar.analyzeSchema');
    expect(items.get('calculate-stats')!.featureId).toBe('ctx.sidebar.stats');
    expect(items.get('unpin')!.featureId).toBe('ctx.sidebar.pin');
    expect(items.get('generate-data')!.featureId).toBe('ctx.sidebar.generateData');
    // An untagged item stays untagged rather than picking up `undefined`-shaped noise.
    expect(items.get('open-collection')!.featureId).toBeUndefined();
    c.dispose();
  });

  /**
   * ── The computed's read set, gated by **counting evaluations** ──────────
   *
   * The two cases below exist because the round-8 review proved mutations of this boundary
   * pass every other case in the file. Both are invisible in the *value*:
   *
   * - widening the computed with `connections.value` (it is already read at click time, so
   *   every handler still works and every label is still right — the menu just re-mints on
   *   every tree refresh, which is a live-menu re-render storm during a sync);
   * - returning a fresh `[]` when closed instead of `NO_MENU_SECTIONS` (deep-equal, so only
   *   identity changes — and identity is exactly what the view's memo compares).
   *
   * `getSnippetListFor(snippetsSub.data.value, …)` is called **directly in the computed's
   * body**, with no caching computed in between, which makes it a faithful
   * evaluation counter for a collection menu — spied here for the count.
   */
  it('does not re-evaluate when the connection list is refreshed under an open menu', () => {
    const listSpy = vi.spyOn(snippetCode, 'getSnippetListFor');
    const { c } = setup();
    openMenu(c, COLL_ID);
    expect(listSpy).toHaveBeenCalledTimes(1);

    // A tree refresh: same rows, fresh array identity — what every `refetchConnections()`
    // lands. The handlers read `connections` at click time, so the *model* must not care.
    setConnections([...CONNECTIONS]);
    void c.api.menuSections.value;

    expect(listSpy).toHaveBeenCalledTimes(1);
    listSpy.mockRestore();
    c.dispose();
  });

  it('hands out the same empty array every time the menu closes', () => {
    // The view's `memo` compares identity, so the closed value must be *one* array, not one
    // per close. And the assertion has to span a close → open → close cycle: a stable
    // identity across two reads of an unchanged computed is free (the cache returns the same
    // object whatever the body minted), so `return []` is invisible until something
    // invalidates it. Opening and closing does.
    const { c } = setup();
    const closedOnce = c.api.menuSections.value;
    expect(closedOnce).toEqual([]);

    openMenu(c, CONN_TREE_ID);
    expect(c.api.menuSections.value.length).toBeGreaterThan(0);
    c.api.closeMenu();

    expect(c.api.menuSections.value).toBe(closedOnce);
    c.dispose();
  });

  it('closes an open menu whose row leaves the tree, and a row taken before runs nothing', async () => {
    const h = setup();
    await openTree(h.c, [CONN_TREE_ID, DB_ID]);
    const items = itemsById(openMenu(h.c, COLL_ID));
    expect(items.get('delete')).toBeDefined();
    expect(h.c.api.isMenuOpen.value).toBe(true);

    // The collection goes, from another window or the server: the list does not hold it.
    setConnections([
      { ...CONNECTIONS[0], databases: [{ name: DB_NAME, collections: [{ name: 'users' }] }] }
    ]);
    await settle();

    expect(h.c.api.isMenuOpen.value).toBe(false);
    expect(h.c.api.menuSections.value).toEqual([]);
    await items.get('delete')!.onClick?.({} as never);
    expect(h.confirm.ask).not.toHaveBeenCalled();
    // The click says why it ran nothing.
    expect(h.toast.info).toHaveBeenCalledWith('Drop Collection unavailable', {
      detail: 'This item is no longer there'
    });
    teardown(h);
  });

  it('closes an index menu when a refresh drops its index, and Drop runs nothing', async () => {
    const h = setup({ connections: CONNECTIONS_WITH_INDEX });
    await openTree(h.c, [CONN_TREE_ID, DB_ID]);
    const drop = itemsById(openMenu(h.c, `index:total_-1:${COLL_ID}`)).get('drop');
    expect(drop).toBeDefined();
    const [connection] = CONNECTIONS_WITH_INDEX;
    const [database] = connection!.databases;
    const [collection] = database!.collections;
    setConnections([
      {
        ...connection,
        databases: [{ ...database, collections: [{ ...collection, indexes: [] }] }]
      }
    ]);
    await settle();
    expect(h.c.api.isMenuOpen.value).toBe(false);
    await drop!.onClick?.({} as never);
    expect(h.confirm.ask).not.toHaveBeenCalled();
    teardown(h);
  });

  it('keeps a menu open on a row whose list the tree never loaded', async () => {
    const h = setup();
    // No list is open, so the tree holds no database: the row was never there, not gone.
    openMenu(h.c, COLL_ID);
    await settle();
    expect(h.c.api.isMenuOpen.value).toBe(true);
    expect(h.c.api.menuSections.value.length).toBeGreaterThan(0);
    teardown(h);
  });

  it('closes a pinned row’s menu when its pin goes, and keeps it while the pin stays', async () => {
    const h = setup();
    await h.c.api.onPinnedContextMenu(PIN, { x: 1, y: 2 });
    await settle();
    expect(h.c.api.isMenuOpen.value).toBe(true);
    const unpin = itemsById(h.c.api.menuSections.value).get('unpin');
    expect(unpin).toBeDefined();

    setPinned([]);
    await settle();
    expect(h.c.api.isMenuOpen.value).toBe(false);
    teardown(h);
  });

  it('offers Copy Name and Unpin only on a pin whose collection the server no longer lists', async () => {
    const h = setup();
    h.sidecar.providerCatalog.describeChildren.query.mockResolvedValueOnce({
      listing: { state: 'complete', listedAt: 1 },
      items: []
    } as never);
    await h.c.api.onPinnedContextMenu(PIN, { x: 1, y: 2 });
    expect(h.c.api.menuTarget.value).toMatchObject({ pinned: true, unavailable: true });
    expect([...itemsById(h.c.api.menuSections.value).keys()]).toEqual(['copy-name', 'unpin']);
    teardown(h);
  });

  it.each(['never', 'unverified'])(
    'keeps the whole menu on a pin whose database listing is %s',
    async (state) => {
      const h = setup();
      h.sidecar.providerCatalog.describeChildren.query.mockResolvedValueOnce({
        listing: { state, listedAt: null },
        items: []
      } as never);
      await h.c.api.onPinnedContextMenu(PIN, { x: 1, y: 2 });
      expect(h.c.api.menuTarget.value).not.toHaveProperty('unavailable');
      expect([...itemsById(h.c.api.menuSections.value).keys()]).toContain('open-collection');
      teardown(h);
    }
  );

  it('copies a database’s and a collection’s name, and says so (catalog.copyIdentifier)', async () => {
    const h = setup();
    await openTree(h.c, [CONN_TREE_ID, DB_ID]);
    await (clickMenuItem(h.c, COLL_ID, 'copy-name') as Promise<void>);
    await drain();
    await (clickMenuItem(h.c, DB_ID, 'copy-name') as Promise<void>);
    await drain();
    expect(h.clipboard.writeText.mock.calls.map(([text]) => text)).toEqual([COLL_NAME, DB_NAME]);
    expect(h.toast.success).toHaveBeenCalledWith('Copied to clipboard');

    h.clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    clickMenuItem(h.c, DB_ID, 'copy-name');
    await drain();
    expect(h.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    teardown(h);
  });

  it('drops a section whose items are all gone', () => {
    // `buildMenuSections` filters empty sections; the schema row is the only menu with one
    // section, so it is the case that would notice the filter disappearing.
    const { c } = setup();
    expect(openMenu(c, `schema:${COLL_ID}`)).toHaveLength(1);
    c.dispose();
  });
});

describe('sidebarController — the Cluster Monitor and Manage Users rows', () => {
  it('have a plain string label wired to the real action', async () => {
    const { c, commands } = setup();
    const items = itemsById(openMenu(c, CONN_TREE_ID));

    expect(items.get('cluster-monitor')!.label).toBe('Cluster Monitor');
    expect(items.get('user-management')!.label).toBe('Manage Users');
    await items.get('cluster-monitor')!.onClick?.({} as never);

    expect(commands.addClusterMonitorTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      title: 'Monitor: Local'
    });
    expect(commands.openMenuModal).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('sidebarController — the connection menu’s actions', () => {
  it('refresh: connect → refresh → re-read of the details, with no success toast', async () => {
    const h = setup();
    // An open list: its details entry has a reader, so the re-read is a fetch.
    await openTree(h.c, [CONN_TREE_ID]);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, CONN_TREE_ID, 'refresh') as Promise<void>);

    // The status map says nothing about this connection, so it has no pooled client, and the
    // refresh connects first. The syncs use a short-lived client of their own, so without the
    // connect the row would still say "not connected" after the refresh. The list changing is the
    // answer, so a refresh does not toast a success.
    expect(order).toEqual(['connect', 'refreshDatabases', 'rereadDetails']);
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.c.api.isMenuOpen.value).toBe(false);
    teardown(h);
  });

  it('refresh: re-checks the connection’s open databases, and only those', async () => {
    const h = setup({
      connections: [
        {
          id: CONN_ID,
          name: 'Local',
          uri: 'mongodb://x',
          databases: [
            { name: DB_NAME, collections: [{ name: COLL_NAME }] },
            { name: 'logs', collections: [{ name: 'events' }] }
          ]
        }
      ]
    });
    h.c.api.seedExpandedItems([CONN_TREE_ID, DB_ID]);

    await (clickMenuItem(h.c, CONN_TREE_ID, 'refresh') as Promise<void>);

    expect(h.commands.refreshCollections).toHaveBeenCalledTimes(1);
    expect(h.commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME },
      expect.anything()
    );
    teardown(h);
  });

  it('refresh: a failure on an open row is its status line, and a closed row toasts it', async () => {
    const h = setup();
    h.commands.refreshCollections.mockRejectedValue(new Error('not authorized'));

    await (clickMenuItem(h.c, DB_ID, 'refresh') as Promise<void>);
    expect(h.toast.error).toHaveBeenCalledWith('Failed to refresh database', {
      detail: 'not authorized'
    });

    h.toast.error.mockClear();
    h.c.api.seedExpandedItems([CONN_TREE_ID, DB_ID]);
    await (clickMenuItem(h.c, DB_ID, 'refresh') as Promise<void>);
    expect(h.toast.error).not.toHaveBeenCalled();
    const database = h.c.api.treeNodes.value[0]?.children?.[0];
    expect(database?.children?.[0]?.id).toBe(statusRowId(DB_ID));
    teardown(h);
  });

  it('F5 on a status line refreshes the list it is about', async () => {
    const h = setup();
    h.c.api.onRefreshRow(statusRowId(DB_ID));
    await drain();

    expect(h.commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME },
      expect.anything()
    );
    teardown(h);
  });

  it('refresh: a FAILED details re-read still reports the refresh that succeeded', async () => {
    // The one real behavior hazard here, pinned. olas's `refetch()` REJECTS on a real error, and
    // every one of these handlers awaits the refresh inside the `try` whose `catch` toasts the
    // WRITE's failure. So an unswallowed rejection would report "Failed to refresh connection" for
    // a sync that worked. The re-read is the list's details (`rereadDetails`), which swallows the
    // rejection; red if that `.catch` is dropped.
    const h = setup();
    await openTree(h.c, [CONN_TREE_ID]);
    h.sidecar.providerCatalog.describeChildren.query.mockRejectedValue(new Error('sidecar down'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'refresh') as Promise<void>);

    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('refresh: the re-check of open databases reads the refreshed list, so a new database is re-checked', async () => {
    // The re-check reads the refreshed listing page, and the refresh re-reads no profile tree, so
    // no re-read can supersede another. The intent stays: the re-check sees what the refresh
    // listed.
    const logsId = encodeTreeId('db', CONN_ID, 'logs');
    const h = setup();
    h.c.api.seedExpandedItems([CONN_TREE_ID, logsId]);
    await settle();
    // The server lists `logs` now: the refresh's listing page holds it.
    connectionsHolder = [
      {
        ...CONNECTIONS[0]!,
        databases: [...CONNECTIONS[0]!.databases, { name: 'logs', collections: [] }]
      }
    ];

    await (clickMenuItem(h.c, CONN_TREE_ID, 'refresh') as Promise<void>);

    expect(h.commands.refreshCollections).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: 'logs' },
      expect.anything()
    );
    expect(h.sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('refresh: toasts its own failure on top of the wrapper’s, and clears the key', async () => {
    const h = setup();
    h.commands.refreshDatabases.mockRejectedValue(new Error('sidecar down'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'refresh') as Promise<void>);

    expect(h.toast.error).toHaveBeenCalledWith('Failed to refresh connection', {
      detail: 'sidecar down'
    });
    expect(h.sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    // The `finally` — otherwise the row spins forever after one failed refresh.
    expect(h.c.api.treeNodes.value[0]!.icon).toBeTruthy();
    teardown(h);
  });

  it('delete: opens the delete confirmation, and writes and re-reads nothing itself', async () => {
    const h = setup();

    await clickMenuItem(h.c, CONN_TREE_ID, 'delete');

    expect(h.commands.openMenuModal).toHaveBeenCalledWith({
      kind: 'deleteConnection',
      connectionId: CONN_ID,
      connectionName: 'Local'
    });
    expect(h.confirm.ask).not.toHaveBeenCalled();
    expect(h.sidecar.providerProfiles.delete.mutate).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.c.api.isMenuOpen.value).toBe(false);
    teardown(h);
  });

  it('connect: refreshes nothing client-side, and leans on the server push', async () => {
    const h = setup();
    const order = recordOrder(h);

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(order).toEqual(['connect', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith('Connected to "Local"');
    expect(h.sidecar.providerProfiles.list.query).not.toHaveBeenCalled();
    teardown(h);
  });

  it('connect: exactly one toast on failure, reported by the handler', async () => {
    // Connect is the one write here the wrapper does NOT report, because one of its rejections is
    // a signal rather than a failure (see below). The handler owns the toast instead — and owning
    // it means exactly one, not one from each side.
    const h = setup();
    h.sidecar.connectionTree.connect.mutate.mockRejectedValue(new Error('ECONNREFUSED'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.toast.error).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalledWith('Failed to connect', {
      detail: 'ECONNREFUSED',
      key: expect.stringMatching(/^oidc-sign-in:/)
    });
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  /**
   * A connection saved with "Save password" off cannot connect until something asks.
   *
   * The renderer does not decide whether a password is needed — the sidecar answers `connect` with
   * `PASSWORD_REQUIRED`, because the rule is structural (a stored URI with a username and no
   * credential) and only the sidecar can see the stored URI. So these cases drive the SIGNAL, not
   * a connection shape.
   */
  it('connect: prompts on PASSWORD_REQUIRED and retries with the answer', async () => {
    const h = setup({ passwordAnswers: ['s3cret'] });
    h.sidecar.connectionTree.connect.mutate
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockResolvedValueOnce({ ok: 'connect' });

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(h.passwordPrompt.ask).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('"Local"') })
    );
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenLastCalledWith(
      { connectionId: CONN_ID, password: 's3cret', configRevision: 1 },
      expect.anything()
    );
    expect(h.toast.success).toHaveBeenCalledWith('Connected to "Local"');
    // And NOTHING was toasted on the way: `PASSWORD_REQUIRED` is the signal that opens the
    // dialog, not a failure. Reported by the wrapper it read "Failed to connect:
    // PASSWORD_REQUIRED" — a raw constant, shown before the prompt appeared and again for every
    // rejected answer, so a connect that ultimately SUCCEEDED still left an error on screen.
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('connect: a cancelled prompt stops, and does not retry', async () => {
    const h = setup({ passwordAnswers: [null] });
    h.sidecar.connectionTree.connect.mutate.mockRejectedValue(new Error('PASSWORD_REQUIRED'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    // One call only — the first attempt. A cancel must not become an empty-password attempt.
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(1);
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  it('connect: asks again after a rejected password, and says why', async () => {
    const h = setup({ passwordAnswers: ['wrong', 'right'] });
    h.sidecar.connectionTree.connect.mutate
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockResolvedValueOnce({ ok: 'connect' });

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.passwordPrompt.ask).toHaveBeenCalledTimes(2);
    // The second ask carries the error, so the retry says why it is asking again rather than
    // looking like the same dialog reappearing for no reason.
    expect(h.passwordPrompt.ask.mock.calls[0]![0]).not.toHaveProperty('error', expect.anything());
    expect(h.passwordPrompt.ask.mock.calls[1]![0]).toMatchObject({
      error: 'That password was not accepted.'
    });
    expect(h.toast.success).toHaveBeenCalledWith('Connected to "Local"');
    teardown(h);
  });

  it('connect: an EMPTY password is an answer, not a cancel', async () => {
    // A server can have a user whose password is empty, and treating OK-on-an-empty-box as a
    // cancel would make that connection impossible to open.
    const h = setup({ passwordAnswers: [''] });
    h.sidecar.connectionTree.connect.mutate
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockResolvedValueOnce({ ok: 'connect' });

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenLastCalledWith(
      { connectionId: CONN_ID, password: '', configRevision: 1 },
      expect.anything()
    );
    teardown(h);
  });

  it('connect: gives up after three wrong passwords rather than asking forever', async () => {
    // The loop is bounded by a counter, not only by the cancel branch. Probing it the other way
    // round is what showed why: with the cancel guard removed the loop did not fail a case, it
    // killed the vitest worker, because the fake resolves `null` forever once its queue empties.
    const h = setup({ passwordAnswers: ['a', 'b', 'c', 'd'] });
    h.sidecar.connectionTree.connect.mutate.mockRejectedValue(new Error('PASSWORD_REQUIRED'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.passwordPrompt.ask).toHaveBeenCalledTimes(3);
    // Four attempts: the original one that produced the signal, then the three answers.
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(4);
    // One error, at the end. Not four — the three rejected answers are prompts, not failures.
    expect(h.toast.error).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalledWith(
      'Could not connect to "Local": password not accepted'
    );
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  it('connect: an ordinary failure does not prompt', async () => {
    const h = setup({ passwordAnswers: ['never asked'] });
    h.sidecar.connectionTree.connect.mutate.mockRejectedValue(new Error('ECONNREFUSED'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.passwordPrompt.ask).not.toHaveBeenCalled();
    teardown(h);
  });

  it('disconnect: writes, toasts, refreshes nothing', async () => {
    const h = setup({ statuses: { [CONN_ID]: 'online' } });
    await vi.waitFor(() => expect(h.c.api.connectionStatuses.value[CONN_ID]).toBe('online'));
    const order = recordOrder(h);

    await (clickMenuItem(h.c, CONN_TREE_ID, 'disconnect') as Promise<void>);

    expect(order).toEqual(['providerProfiles.disconnect', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith('Disconnected from "Local"');
    teardown(h);
  });

  it('cluster monitor and user management: titles, and ONE toast each from the write', async () => {
    const h = setup();
    h.commands.addClusterMonitorTab.mockRejectedValue(new Error('tab limit'));
    h.commands.addUserManagementTab.mockRejectedValue(new Error('no access'));

    // `createTab` toasts through the MODULE-level `toastService` (`writes/tabs.ts:345`), not
    // through `ctx.deps.toast` — so without this registration the write's toast was dropped
    // with a warn and the only call this could see was the menu action's own. That is exactly
    // what hid the duplicate: the action re-toasted a string the write had already sent.
    // Registering the same mock puts both
    // paths on one sink, which is what the app does (`root.ts:66` — `deps.toast` IS
    // `toastService`), and makes the count below the assertion that holds the fix in place.
    const disposeToast = registerToastService(h.toast);

    await (clickMenuItem(h.c, CONN_TREE_ID, 'cluster-monitor') as Promise<void>);
    await (clickMenuItem(h.c, CONN_TREE_ID, 'user-management') as Promise<void>);

    expect(h.commands.addClusterMonitorTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      title: 'Monitor: Local'
    });
    expect(h.commands.addUserManagementTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      title: 'Users: Local'
    });
    // One each, not two. Restoring either `catch` in `sidebar.menuActions.ts` doubles this.
    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to open cluster monitor',
      'Failed to open user management'
    ]);
    disposeToast();
    teardown(h);
  });

  it('the three connection modals carry their ids and props', async () => {
    const h = setup();

    h.sidecar.providerProfiles.get.query.mockResolvedValueOnce({
      ...EDIT_VIEW,
      id: CONN_ID
    } as never);
    clickMenuItem(h.c, CONN_TREE_ID, 'edit');
    // Edit reads the safe view first.
    await vi.waitFor(() => expect(h.commands.openMenuModal).toHaveBeenCalledTimes(1));
    clickMenuItem(h.c, CONN_TREE_ID, 'import-database');
    clickMenuItem(h.c, CONN_TREE_ID, 'create-database');

    expect(h.sidecar.providerProfiles.get.query).toHaveBeenCalledWith({ connectionId: CONN_ID });
    expect(h.commands.openMenuModal.mock.calls.map(([request]) => request)).toEqual([
      // The editor gets the safe view: no stored secret reaches the modal.
      { kind: 'editConnection', profile: { ...EDIT_VIEW, id: CONN_ID } },
      { kind: 'importDatabase', connectionId: CONN_ID },
      { kind: 'createDatabase', connectionId: CONN_ID, connectionName: 'Local' }
    ]);
    teardown(h);
  });

  it('edit opens nothing when the read fails, says so, and still closes the menu', async () => {
    const h = setup();
    h.sidecar.providerProfiles.get.query.mockRejectedValueOnce(new Error('Connection gone'));
    const item = itemsById(openMenu(h.c, CONN_TREE_ID)).get('edit')!;

    item.onClick?.({} as never);

    await vi.waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith('Could not open the connection', {
        detail: 'Connection gone'
      })
    );
    expect(h.commands.openMenuModal).not.toHaveBeenCalled();
    expect(h.c.api.isMenuOpen.value).toBe(false);
    teardown(h);
  });

  it("edit opens a SQLite profile's editor", async () => {
    const h = setup();
    h.sidecar.providerProfiles.get.query.mockResolvedValueOnce({
      ...EDIT_VIEW,
      id: CONN_ID,
      providerId: 'sqlite'
    } as never);
    clickMenuItem(h.c, CONN_TREE_ID, 'edit');
    await vi.waitFor(() => expect(h.commands.openMenuModal).toHaveBeenCalledTimes(1));
    expect(h.commands.openMenuModal.mock.calls[0]?.[0]).toMatchObject({
      kind: 'editConnection',
      profile: { providerId: 'sqlite' }
    });
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it("edit opens a Redis profile's editor", async () => {
    const h = setup();
    h.sidecar.providerProfiles.get.query.mockResolvedValueOnce({
      ...EDIT_VIEW,
      id: CONN_ID,
      providerId: 'redis'
    } as never);
    clickMenuItem(h.c, CONN_TREE_ID, 'edit');
    await vi.waitFor(() => expect(h.commands.openMenuModal).toHaveBeenCalledTimes(1));
    expect(h.commands.openMenuModal.mock.calls[0]?.[0]).toMatchObject({
      kind: 'editConnection',
      profile: { providerId: 'redis' }
    });
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('edit opens nothing for a profile this version cannot edit', async () => {
    const h = setup();
    h.sidecar.providerProfiles.get.query.mockResolvedValueOnce({
      id: CONN_ID,
      providerId: 'test-kv',
      availability: 'unsupported',
      configRevision: 1,
      name: 'Cache',
      color: null
    } as never);

    clickMenuItem(h.c, CONN_TREE_ID, 'edit');

    await vi.waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith('Could not open the connection', {
        detail: 'This version of Monghoul cannot edit this connection.'
      })
    );
    expect(h.commands.openMenuModal).not.toHaveBeenCalled();
    teardown(h);
  });
});

describe('sidebarController — the database menu’s actions', () => {
  it('refresh collections: refresh → re-read of the details, with no success toast', async () => {
    const h = setup();
    // An open list: its details entry has a reader, so the re-read is a fetch.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, DB_ID, 'refresh') as Promise<void>);

    expect(order).toEqual(['refreshCollections', 'rereadDetails']);
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  it('calculate size: write → the list’s details re-read → toast', async () => {
    const h = setup();
    // An open list's re-read is recorded: the write re-reads the list it changed.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, DB_ID, 'calculate-size') as Promise<void>);

    expect(order).toEqual(['calculateDbSize', 'rereadDetails', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith('Calculated size for database "shop" (Local)');
    teardown(h);
  });

  it('drop database: the long confirm copy, then write → the list re-read → toast', async () => {
    const h = setup();
    // An open list's re-read is recorded: the write re-reads the list it changed.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Drop Database',
      message:
        'Are you sure you want to drop the database "shop" on connection "Local"? This will permanently delete all collections and data. This cannot be undone.'
    });
    expect(order).toEqual(['confirm', 'dropDatabase', 'rereadDetails', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith('Database "shop" dropped from "Local"');
    teardown(h);
  });

  it('drop database re-reads the connection’s database list itself, not only its details', async () => {
    const h = setup();
    await openTree(h.c);
    const list = h.sidecar.providerCatalog.listChildren.query;
    const listed = () =>
      (list.mock.calls as unknown as [{ parent: unknown; refresh: boolean }][]).filter(
        ([input]) => input.parent === null && input.refresh === false
      ).length;
    const before = listed();

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    // The page of the open connection list is read again before the toast, not on a later push.
    expect(listed()).toBeGreaterThan(before);
    teardown(h);
  });

  /**
   * A failing context-menu action toasts ONCE. The handler owns the message (`reportedByCaller` on
   * the write), because it is the one that knows about the refetch and the success message either
   * side of the write; the mutation's own `onError` would toast a second time.
   */
  it('drop database: a failure toasts once, from the handler', async () => {
    const h = setup();
    h.sidecar.connectionTree.dropDatabase.mutate.mockRejectedValue(new Error('not authorized'));

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to drop database'
    ]);
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  it('a rejection that is not an Error falls back to "Unknown error"', async () => {
    // `errorText`'s other branch, verbatim from the `error instanceof Error ? … : 'Unknown error'`
    // shape. The handler owns the message, so the write's own `errorPrefix` ("Failed to sync
    // databases") does not toast first.
    const h = setup();
    h.commands.refreshDatabases.mockRejectedValue('a bare string, as a rejected tRPC call can be');

    await (clickMenuItem(h.c, CONN_TREE_ID, 'refresh') as Promise<void>);

    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to refresh connection'
    ]);
    teardown(h);
  });

  /**
   * A destructive confirm answered AFTER the sidebar is hidden must still be honoured.
   *
   * Sequence: the confirm dialog is up, the user presses Cmd/Ctrl+B, the sidebar unmounts and this
   * controller is disposed, and THEN they click Confirm. The awaited continuation still runs (it is
   * a plain promise) and reaches a mutation's `run()` on a controller that no longer exists.
   *
   * olas rejects a run of a disposed mutation with `Error('Mutation disposed')`, so the drop would
   * never leave the renderer and the only sign would be a "Failed to drop database: Mutation
   * disposed" toast. The seven writes behind a confirm are `detached` (olas §6.5,
   * `sidebar.writes.ts`), so the answer is honoured whatever became of the panel the menu was
   * opened from.
   *
   * The precondition is measured, not assumed: Cmd+B DOES reach `sidebar.toggle` while a modal is
   * open, and a modal cannot stop it. The dispatcher is a capture-phase `window` listener with no
   * modal awareness (`keybindingProvider.client.test.tsx`, "fires a global command from inside a modal").
   * That is what makes the race reachable at all.
   */
  it('drop database: a confirm answered after dispose still performs the write', async () => {
    const h = setup();
    let answer: ((value: boolean) => void) | undefined;
    h.confirm.ask.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );

    const pending = clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>;
    // Cmd+B while the dialog is up: the sidebar goes away, this controller with it.
    h.c.dispose();
    answer?.(true);
    await pending;
    await drain();

    expect(h.sidecar.connectionTree.dropDatabase.mutate).toHaveBeenCalledTimes(1);
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.toast.success.mock.calls.map(([message]) => message)).toEqual([
      'Database "shop" dropped from "Local"'
    ]);
  });

  it('drop database: declined writes nothing', async () => {
    const h = setup({ confirmAnswer: false });
    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);
    expect(h.sidecar.connectionTree.dropDatabase.mutate).not.toHaveBeenCalled();
    teardown(h);
  });

  it('the three database modals carry their ids and props', () => {
    const h = setup();

    clickMenuItem(h.c, DB_ID, 'rename-database');
    clickMenuItem(h.c, DB_ID, 'export-database');
    clickMenuItem(h.c, DB_ID, 'import-collection');
    clickMenuItem(h.c, DB_ID, 'create-collection');

    expect(h.commands.openMenuModal.mock.calls.map(([request]) => request)).toEqual([
      {
        kind: 'renameDatabase',
        connectionId: CONN_ID,
        connectionName: 'Local',
        currentDbName: DB_NAME
      },
      { kind: 'exportDatabase', connectionId: CONN_ID, dbName: DB_NAME },
      { kind: 'importCollectionToDatabase', connectionId: CONN_ID, dbName: DB_NAME },
      {
        kind: 'createCollection',
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME
      }
    ]);
    teardown(h);
  });

  it('falls back to "Unknown" for a connection name it cannot resolve', async () => {
    const h = setup();
    const order = recordOrder(h);
    const item = itemsById(openMenu(h.c, DB_ID)).get('calculate-size')!;
    // The name is resolved at *click* time, as the hook's handler bodies did.
    setConnections([]);

    await (item.onClick?.({} as never) as Promise<void>);

    expect(order).toContain('calculateDbSize');
    expect(h.toast.success).toHaveBeenCalledWith('Calculated size for database "shop" (Unknown)');
    teardown(h);
  });
});

describe('sidebarController — the collection menu’s actions', () => {
  it('drop collection: confirm → write → the list re-read → toast', async () => {
    const h = setup();
    // An open list's re-read is recorded: the write re-reads the list it changed.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, COLL_ID, 'delete') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Delete Collection',
      message:
        'Are you sure you want to delete the collection "orders" from database "shop" on connection "Local"? This cannot be undone.'
    });
    expect(order).toEqual(['confirm', 'deleteCollection', 'rereadDetails', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith('Collection "orders" deleted from "Local > shop"');
    teardown(h);
  });

  it('clear collection: the toast counts the write’s own result, before the re-read', async () => {
    // The one deliberately pre-refresh value in the whole menu: `deletedCount` comes from
    // the mutation, not from the re-read tree. Kept verbatim.
    const h = setup();
    // An open list's re-read is recorded: the write re-reads the list it changed.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, COLL_ID, 'clear-collection') as Promise<void>);

    expect(order).toEqual(['confirm', 'clearCollection', 'rereadDetails', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith(
      'Cleared 3 documents from "orders" (Local > shop)'
    );
    teardown(h);
  });

  it('clear collection: one document is singular', async () => {
    const h = setup();
    h.sidecar.connectionTree.clearCollection.mutate.mockResolvedValue({ deletedCount: 1 });

    await (clickMenuItem(h.c, COLL_ID, 'clear-collection') as Promise<void>);

    expect(h.toast.success).toHaveBeenCalledWith('Cleared 1 document from "orders" (Local > shop)');
    teardown(h);
  });

  it('calculate stats: write → the list’s details re-read → toast', async () => {
    const h = setup();
    // An open list's re-read is recorded: the write re-reads the list it changed.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, COLL_ID, 'calculate-stats') as Promise<void>);

    expect(order).toEqual(['calculateCollectionStats', 'rereadDetails', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith(
      'Calculated stats for collection "orders" (Local > shop)'
    );
    teardown(h);
  });

  it('open: sends the snippet default code and the connection-scoped title', async () => {
    const h = setup();

    await (clickMenuItem(h.c, COLL_ID, 'open-collection') as Promise<void>);

    expect(h.commands.addQueryTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      code: 'db.collection("orders").find({})',
      title: 'Local:shop:orders'
    });
    teardown(h);
  });

  it('open: the in-flight guard drops a second click', async () => {
    const h = setup();
    h.c.api.addTabPending.set(true);

    await (clickMenuItem(h.c, COLL_ID, 'open-collection') as Promise<void>);

    expect(h.commands.addQueryTab).not.toHaveBeenCalled();
    // It returns before closing the menu, exactly as the hook did.
    expect(h.c.api.isMenuOpen.value).toBe(true);
    teardown(h);
  });

  it('a snippet row opens a tab with the template’s code', async () => {
    const h = setup();

    clickMenuItem(h.c, COLL_ID, 'snippet-snip-1');
    // The write formats the code before it calls the sidecar, so the procedure lands a
    // microtask later — where the pushed command it replaced was invoked synchronously.
    // The row itself is still fire-and-forget (it does not await, verbatim).
    await drain();

    expect(h.commands.addQueryTab).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      code: 'db.collection("orders").countDocuments()',
      title: 'Local:shop:orders'
    });
    // Verbatim: the snippet row does not close the menu itself — `Menu` does.
    expect(h.c.api.isMenuOpen.value).toBe(true);
    teardown(h);
  });

  it('a snippet row reports a failed tab creation without an unhandled rejection', async () => {
    // `openSnippet` was `void openQueryTab(...)`. `openQueryTab` REJECTS on a failed
    // `tab.addQuery` — `openCollection` three lines up awaits it in a try/catch for exactly that
    // reason — and a `void`ed rejection is an unhandled promise rejection, so a failure produced
    // the wrapper's toast plus a rejection nothing in the renderer listened for.
    //
    // What this asserts is the pair: the user is told (once), and the returned promise RESOLVES
    // rather than rejecting. `clickMenuItem` hands back whatever the action returned, so awaiting
    // it is what would surface an escaped rejection here.
    const h = setup();
    const disposeToast = registerToastService(h.toast);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.commands.addQueryTab.mockRejectedValueOnce(new Error('at limit'));

    // The discriminator. `void openQueryTab(...)` made this action return `undefined`, so there
    // was nothing for a caller to await and nothing owning the rejection — and awaiting
    // `undefined` resolves instantly, which is why every assertion below it passed under the bug
    // as well. A returned promise is the difference, and it can only settle after the write it
    // awaits has settled.
    const clicked = clickMenuItem(h.c, COLL_ID, 'snippet-snip-1');
    expect(clicked).toBeInstanceOf(Promise);
    await expect(clicked as Promise<void>).resolves.toBeUndefined();

    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual(['Failed to create tab']);

    errorSpy.mockRestore();
    disposeToast();
    teardown(h);
  });

  it('a snippet row respects the in-flight guard too', () => {
    const h = setup();
    h.c.api.addTabPending.set(true);
    clickMenuItem(h.c, COLL_ID, 'snippet-snip-1');
    expect(h.commands.addQueryTab).not.toHaveBeenCalled();
    teardown(h);
  });

  it('Customize… opens the snippets modal from the registry', () => {
    const h = setup();
    clickMenuItem(h.c, COLL_ID, 'snippet-customize');
    expect(h.modals.openRegistry).toHaveBeenCalledWith('snippets', {});
    teardown(h);
  });

  it('pin: write → pinned refetch → pinned section → toast', async () => {
    const h = setup({ pinnedCollections: [] });
    const order = recordOrder(h);

    await (clickMenuItem(h.c, COLL_ID, 'pin') as Promise<void>);

    expect(order).toEqual([
      'providerCatalog.pin',
      'refetchPinnedCollections',
      'refreshSection:pinned',
      'toast.success'
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Pinned "orders"');
    teardown(h);
  });

  it('pin: both refreshes are awaited — the MCP push does not cover this path', async () => {
    // Round-3 fact: `pinnedCollections:*` is broadcast by the MCP tools only, so these two
    // awaited refreshes are the *sole* refresh path for a renderer-side pin.
    const h = setup({ pinnedCollections: [] });
    let releasePinned: () => void = () => {};
    invalidatePinned.mockImplementation(
      () => new Promise<void>((resolve) => (releasePinned = () => resolve()))
    );

    const running = clickMenuItem(h.c, COLL_ID, 'pin') as Promise<void>;
    await drain();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(sectionPrefetch).not.toHaveBeenCalledWith('pinned');

    releasePinned();
    await running;
    expect(sectionInvalidate).toHaveBeenCalledWith('pinned');
    expect(h.toast.success).toHaveBeenCalledWith('Pinned "orders"');
    teardown(h);
  });

  it('pin: any other failure toasts once, from the handler', async () => {
    const h = setup({ pinnedCollections: [] });
    h.sidecar.providerCatalog.pin.mutate.mockRejectedValue(new Error('disk full'));

    await (clickMenuItem(h.c, COLL_ID, 'pin') as Promise<void>);

    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to pin collection'
    ]);
    expect(h.commands.openMenuModal).not.toHaveBeenCalled();
    teardown(h);
  });

  it('unpin: the same chain as the pinned section, plus a catch it never had', async () => {
    const h = setup();
    const order = recordOrder(h);

    await (clickMenuItem(h.c, COLL_ID, 'unpin') as Promise<void>);

    expect(order).toEqual([
      'providerCatalog.unpin',
      'refetchPinnedCollections',
      'refreshSection:pinned',
      'toast.success'
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Unpinned "orders"');
    teardown(h);
  });

  it('unpin: sends the ID of the pin the menu names, not another pin of the profile', async () => {
    const h = setup({
      pinnedCollections: [
        { id: 'pin-other', connectionId: CONN_ID, dbName: DB_NAME, collectionName: 'users' },
        { id: 'pin-1', connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME },
        { id: 'pin-db', connectionId: CONN_ID, dbName: 'archive', collectionName: COLL_NAME }
      ]
    });

    await (clickMenuItem(h.c, COLL_ID, 'unpin') as Promise<void>);

    expect(h.sidecar.providerCatalog.unpin.mutate).toHaveBeenCalledWith(
      { pinId: 'pin-1' },
      expect.anything()
    );
    teardown(h);
  });

  it('unpin: a pin that is already gone sends nothing and is not a failure', async () => {
    const h = setup();
    // The menu still shows the pin; the write's own read finds none.
    h.sidecar.providerCatalog.listPins.query.mockResolvedValue([]);

    await (clickMenuItem(h.c, COLL_ID, 'unpin') as Promise<void>);

    expect(h.sidecar.providerCatalog.unpin.mutate).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('unpin: NOT_FOUND from another window’s unpin is not a failure', async () => {
    const h = setup();
    h.sidecar.providerCatalog.unpin.mutate.mockRejectedValue(
      Object.assign(new Error('The pin is not there'), { data: { code: 'NOT_FOUND' } })
    );

    await (clickMenuItem(h.c, COLL_ID, 'unpin') as Promise<void>);

    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.toast.success).toHaveBeenCalledWith('Unpinned "orders"');
    teardown(h);
  });

  it('unpin: a failure toasts, where the pinned section’s row rethrows', async () => {
    const h = setup();
    h.sidecar.providerCatalog.unpin.mutate.mockRejectedValue(new Error('gone'));

    await (clickMenuItem(h.c, COLL_ID, 'unpin') as Promise<void>);

    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to unpin collection'
    ]);
    // The section's own handler has no catch, so the same failure rejects there.
    await expect(h.c.api.onUnpin(CONN_ID, DB_NAME, COLL_NAME)).rejects.toThrow('gone');
    teardown(h);
  });

  it('the four collection modals and Create Index carry their ids and props', () => {
    const h = setup();

    clickMenuItem(h.c, COLL_ID, 'export-collection');
    clickMenuItem(h.c, COLL_ID, 'generate-data');
    clickMenuItem(h.c, COLL_ID, 'import-collection');
    clickMenuItem(h.c, COLL_ID, 'rename-collection');
    clickMenuItem(h.c, COLL_ID, 'validation-rules');
    clickMenuItem(h.c, COLL_ID, 'create-index');
    clickMenuItem(h.c, COLL_ID, 'analyze-schema');

    expect(h.commands.openMenuModal.mock.calls.map(([request]) => request)).toEqual([
      {
        kind: 'exportCollection',
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: COLL_NAME
      },
      { kind: 'generateData', connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME },
      {
        kind: 'importIntoCollection',
        connectionId: CONN_ID,
        dbName: DB_NAME,
        collectionName: COLL_NAME
      },
      {
        kind: 'renameCollection',
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME,
        currentCollectionName: COLL_NAME
      },
      {
        kind: 'validationRules',
        connectionId: CONN_ID,
        connectionName: 'Local',
        dbName: DB_NAME,
        collectionName: COLL_NAME
      }
    ]);
    // Create Index goes through the registry, not through the JSX command.
    expect(h.modals.openRegistry).toHaveBeenCalledWith('create-index', {
      connectionId: CONN_ID,
      connectionName: 'Local',
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    // Schema reuses the command the `schema:` row click already had.
    expect(h.commands.openSchemaModal).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    teardown(h);
  });
});

describe('sidebarController — the child-row menus', () => {
  it('Open Schema reaches the same modal command as the collection menu', () => {
    const h = setup();
    clickMenuItem(h.c, `schema:${COLL_ID}`, 'view-schema');
    expect(h.commands.openSchemaModal).toHaveBeenCalledWith({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    teardown(h);
  });

  it('Edit Validation Rules reaches the same modal as the collection menu', () => {
    const h = setup();
    clickMenuItem(h.c, `validation:${COLL_ID}`, 'edit-validation');
    expect(h.commands.openMenuModal).toHaveBeenCalledWith({
      kind: 'validationRules',
      connectionId: CONN_ID,
      connectionName: 'Local',
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    teardown(h);
  });

  it('Remove Validation chains two writes before the details re-read', async () => {
    // The order is load-bearing: the collection list is only re-read once, *after* the
    // sync has taught the sidecar that the validator is gone.
    const h = setup();
    // An open list's re-read is recorded: the write re-reads the list it changed.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, `validation:${COLL_ID}`, 'remove-validation') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Remove Validation',
      message:
        'Are you sure you want to remove validation rules from "orders" in "shop" on "Local"?'
    });
    expect(order).toEqual([
      'confirm',
      'removeCollectionValidation',
      'refreshCollections',
      'rereadDetails',
      'toast.success'
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Validation removed from "orders"');
    teardown(h);
  });

  it('Remove Validation invalidates the rules the MODAL reads, keyed to that collection', async () => {
    /**
     * The write strips the validator, but the rules `ValidationRulesModal` shows live in their
     * own `collectionValidationQuery` entry — and syncing collections plus refetching the tree
     * does not touch it. So re-opening the modal on this collection inside the query's 5-minute
     * `staleTime` showed the rules as still present.
     *
     * Spied rather than observed through the fetcher, the same way
     * `validationRulesModal.controller.client.test.ts` pins its own two invalidates: nothing in this
     * file is subscribed to that key, so an un-spied invalidate produces no fetch to count —
     * which is exactly why the existing order assertion did not notice the bug or the fix.
     */
    const spy = vi.spyOn(collectionValidationQuery, 'invalidate').mockResolvedValue(undefined);
    const h = setup();

    await (clickMenuItem(h.c, `validation:${COLL_ID}`, 'remove-validation') as Promise<void>);

    // Keyed to this collection, so no other collection's cached rules are thrown away.
    expect(spy).toHaveBeenCalledWith(CONN_ID, DB_NAME, COLL_NAME);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    teardown(h);
  });

  it('Remove Validation: declined writes nothing', async () => {
    const h = setup({ confirmAnswer: false });
    await (clickMenuItem(h.c, `validation:${COLL_ID}`, 'remove-validation') as Promise<void>);
    expect(h.sidecar.connectionTree.removeCollectionValidation.mutate).not.toHaveBeenCalled();
    expect(h.commands.refreshCollections).not.toHaveBeenCalled();
    teardown(h);
  });

  it('Refresh Indexes: refresh → re-read of the details, with no success toast', async () => {
    const h = setup();
    // An open database: its details entry has a reader, so the re-read is a fetch.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, `indexes:${COLL_ID}`, 'refresh') as Promise<void>);

    expect(order).toEqual(['refreshIndexes', 'rereadDetails']);
    expect(h.toast.success).not.toHaveBeenCalled();
    teardown(h);
  });

  it('Create Index from the indexes row hits the registry with the same props', () => {
    const h = setup();
    clickMenuItem(h.c, `indexes:${COLL_ID}`, 'create-index');
    expect(h.modals.openRegistry).toHaveBeenCalledWith('create-index', {
      connectionId: CONN_ID,
      connectionName: 'Local',
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    teardown(h);
  });

  it('Drop Index: the confirm is a negated early return, and it blocks the write', async () => {
    const h = setup({ connections: CONNECTIONS_WITH_INDEX, confirmAnswer: false });
    // The index row resolves from its database's details: open the list.
    await openTree(h.c);

    await (clickMenuItem(h.c, `index:total_-1:${COLL_ID}`, 'drop') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Drop Index',
      message:
        'Are you sure you want to drop the index "total_-1" from collection "orders" in database "shop" on connection "Local"? This cannot be undone.'
    });
    expect(h.sidecar.connectionTree.dropIndex.mutate).not.toHaveBeenCalled();
    teardown(h);
  });

  it('Drop Index: accepted runs write → the details re-read → toast', async () => {
    const h = setup({ connections: CONNECTIONS_WITH_INDEX });
    // The index row resolves from its database's details: open the list.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, `index:total_-1:${COLL_ID}`, 'drop') as Promise<void>);

    expect(order).toEqual(['confirm', 'dropIndex', 'rereadDetails', 'toast.success']);
    expect(h.sidecar.connectionTree.dropIndex.mutate).toHaveBeenCalledWith(
      { connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME, indexName: 'total_-1' },
      expect.anything()
    );
    expect(h.toast.success).toHaveBeenCalledWith(
      'Index "total_-1" dropped from "orders" (Local > shop)'
    );
    teardown(h);
  });

  it('Rebuild Index: no confirm, write → the details re-read → toast', async () => {
    const h = setup({ connections: CONNECTIONS_WITH_INDEX });
    // The index row resolves from its database's details: open the list.
    await openTree(h.c);
    const order = recordOrder(h);

    await (clickMenuItem(h.c, `index:total_-1:${COLL_ID}`, 'rebuild') as Promise<void>);

    expect(h.confirm.ask).not.toHaveBeenCalled();
    expect(order).toEqual(['rebuildIndex', 'rereadDetails', 'toast.success']);
    expect(h.toast.success).toHaveBeenCalledWith(
      'Index "total_-1" rebuilt in "orders" (Local > shop)'
    );
    teardown(h);
  });

  it('an index failure clears the indexes row’s loading key', async () => {
    const h = setup({ connections: CONNECTIONS_WITH_INDEX });
    // The index row resolves from its database's details: open the list.
    await openTree(h.c);
    h.sidecar.connectionTree.rebuildIndex.mutate.mockRejectedValue(new Error('locked'));

    await (clickMenuItem(h.c, `index:total_-1:${COLL_ID}`, 'rebuild') as Promise<void>);

    expect(h.toast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to rebuild index'
    ]);
    teardown(h);
  });
});

describe('sidebarController — the context menu before its bridge', () => {
  it('every menu action is a no-op rather than a throw with nothing pushed', async () => {
    // The frame between construction and the bridge's first effect. `openRegistry` and
    // `confirm.ask` are deps rather than pushed commands, so they are always there.
    const { c, sidecar } = setup({ wireCommands: false, pinnedCollections: [] });

    const items = itemsById(openMenu(c, CONN_TREE_ID));
    expect(() => items.get('edit')!.onClick?.({} as never)).not.toThrow();
    await expect(items.get('refresh')!.onClick?.({} as never)).resolves.toBeUndefined();
    c.api.closeMenu();

    const collectionItems = itemsById(openMenu(c, COLL_ID));
    await expect(collectionItems.get('open-collection')!.onClick?.({} as never)).resolves.toBe(
      undefined
    );
    await expect(collectionItems.get('pin')!.onClick?.({} as never)).resolves.toBeUndefined();

    // The writes still went out — only the react-query refreshes were skipped.
    expect(sidecar.providerCatalog.pin.mutate).toHaveBeenCalled();
    c.dispose();
  });
});

/**
 * The empty-state panel's lifetime.
 *
 * `NoConnections` is a 0-or-1 `ctx.collection` sourced off `hasConnections`, so this controller
 * decides when it exists. These cases pin the two construct and dispose points.
 *
 * The dispose half is the load-bearing one: make the member persistent instead (source it off a
 * constant) and "mints a fresh member" goes red, because the stale optimistic override survives
 * into the panel's next appearance.
 */
describe('sidebarController — the empty-state panel member', () => {
  it('holds a member exactly while the connection list is empty', () => {
    const { c } = setup({ connections: [] });

    expect(c.api.noConnections.items.peek()).toHaveLength(1);

    // The first connection lands: the panel goes away, and so does its controller.
    setConnections([...CONNECTIONS]);

    expect(c.api.noConnections.items.peek()).toHaveLength(0);
    c.dispose();
  });

  it('never builds one for a connected user', () => {
    const { c } = setup();

    expect(c.api.hasConnections.peek()).toBe(true);
    expect(c.api.noConnections.items.peek()).toHaveLength(0);
    c.dispose();
  });

  it('mints a fresh member when the list empties again, dropping the old overrides', () => {
    const { c } = setup({ connections: [] });

    const first = c.api.noConnections.items.peek()[0]!.api;
    // An optimistic override, the state the member loses on the way out.
    first.onToggleTelemetry();
    expect(first.telemetryEnabled.peek()).toBe(true);

    setConnections([...CONNECTIONS]);
    setConnections([]);

    const second = c.api.noConnections.items.peek()[0]!.api;
    expect(second).not.toBe(first);
    // Back to the `?? false` default: the override died with the disposed member.
    expect(second.telemetryEnabled.peek()).toBe(false);
    c.dispose();
  });

  it('does not churn the member on an unrelated write', () => {
    const { c } = setup({ connections: [] });
    const before = c.api.noConnections.items.peek()[0]!.api;

    // A same-shape refresh of the empty tree: the key is unchanged, so the collection
    // reconciles to a no-op rather than disposing and rebuilding.
    setConnections([]);
    c.api.toggleSection('favorites');

    expect(c.api.noConnections.items.peek()[0]!.api).toBe(before);
    c.dispose();
  });
});

/**
 * Write protection covers the sidebar's own drops, as it covers a `dropDatabase()` typed into a
 * query tab. These cases pin the two halves: the confirmation SAYS the connection is protected,
 * and the write carries the `bypassWriteProtection` flag the sidecar demands.
 */
describe('sidebarController — administration actions honour write protection', () => {
  const protectedWith = (writeProtection: Record<string, unknown>) => [
    { ...CONNECTIONS[0]!, writeProtection }
  ];
  const PROTECTED_ALL = protectedWith({ enabled: true });
  const PROTECTED_COLL = protectedWith({ enabled: true, protectedCollections: [COLL_NAME] });

  it('drop database: names the protection and sends the bypass', async () => {
    const h = setup({ connections: PROTECTED_ALL });

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Drop Database',
        // The scope is STRUCTURED now, not a sentence prefix: `ConfirmProvider` draws it as a
        // labelled strip above the question. See `ConfirmProtection`.
        protection: expect.objectContaining({ dbName: DB_NAME }),
        variant: 'danger'
      })
    );
    expect(h.sidecar.connectionTree.dropDatabase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ dbName: DB_NAME, bypassWriteProtection: true }),
      expect.anything()
    );
    teardown(h);
  });

  it('drop database: an unprotected target keeps its plain confirmation and sends no flag', async () => {
    const h = setup({
      connections: protectedWith({ enabled: true, protectedDatabases: ['somewhere-else'] })
    });

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    const asked = h.confirm.ask.mock.calls[0]![0] as {
      message: string;
      variant?: string;
      protection?: unknown;
    };
    expect(asked.protection).toBeUndefined();
    expect(asked.variant).toBeUndefined();
    expect(h.sidecar.connectionTree.dropDatabase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ bypassWriteProtection: undefined }),
      expect.anything()
    );
    teardown(h);
  });

  /**
   * The fail-safe arm, from the sidebar's side: `protectedCollections` is a connection-wide
   * list of bare names, so a database-wide drop cannot be shown to spare them.
   */
  it('drop database: a collection-only filter still protects the whole-database action', async () => {
    const h = setup({ connections: PROTECTED_COLL });

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    expect(h.sidecar.connectionTree.dropDatabase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ bypassWriteProtection: true }),
      expect.anything()
    );
    teardown(h);
  });

  it('drop collection: protects a listed collection', async () => {
    const h = setup({ connections: PROTECTED_COLL });

    await (clickMenuItem(h.c, COLL_ID, 'delete') as Promise<void>);

    expect(h.sidecar.connectionTree.deleteCollection.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ collectionName: COLL_NAME, bypassWriteProtection: true }),
      expect.anything()
    );
    teardown(h);
  });

  it('drop collection: spares a collection the filter does not list', async () => {
    const h = setup({
      connections: protectedWith({ enabled: true, protectedCollections: ['users'] })
    });

    await (clickMenuItem(h.c, COLL_ID, 'delete') as Promise<void>);

    expect(h.sidecar.connectionTree.deleteCollection.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ bypassWriteProtection: undefined }),
      expect.anything()
    );
    teardown(h);
  });

  it('clear collection: names the protection and sends the bypass', async () => {
    const h = setup({ connections: PROTECTED_COLL });

    await (clickMenuItem(h.c, COLL_ID, 'clear-collection') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Clear Collection', variant: 'danger' })
    );
    expect(h.sidecar.connectionTree.clearCollection.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ bypassWriteProtection: true }),
      expect.anything()
    );
    teardown(h);
  });

  it('a declined protected confirmation writes nothing', async () => {
    const h = setup({ connections: PROTECTED_ALL, confirmAnswer: false });

    await (clickMenuItem(h.c, DB_ID, 'drop-database') as Promise<void>);

    expect(h.sidecar.connectionTree.dropDatabase.mutate).not.toHaveBeenCalled();
    teardown(h);
  });
});

/**
 * The SSH host-key trust dialog behind Connect and behind a tree expand. The sidecar answers an
 * unknown key with `HOST_KEY_UNTRUSTED` and the offered key in the error's data; only the user's
 * "trust" records it.
 */
describe('sidebarController — SSH host keys', () => {
  const OFFERED = {
    host: 'bastion',
    port: 22,
    keyType: 'ssh-ed25519',
    sha256: `SHA256:${'k'.repeat(43)}`
  };
  const untrusted = () =>
    Object.assign(new Error('The SSH host key of bastion:22 is not trusted yet.'), {
      data: {
        code: 'PRECONDITION_FAILED',
        appCode: 'HOST_KEY_UNTRUSTED',
        hostKey: { offered: OFFERED, recorded: null }
      }
    });
  const changed = () =>
    Object.assign(new Error('The SSH host key of bastion:22 changed. Recorded: a. Offered: b.'), {
      data: {
        code: 'PRECONDITION_FAILED',
        appCode: 'HOST_KEY_CHANGED',
        hostKey: { offered: OFFERED, recorded: { keyType: 'ssh-ed25519', sha256: 'SHA256:x' } }
      }
    });

  it('Connect asks to trust an unknown key, records it, and connects again', async () => {
    const h = setup();
    h.sidecar.connectionTree.connect.mutate
      .mockRejectedValueOnce(untrusted())
      .mockResolvedValueOnce({ ok: 'connect' });

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledTimes(1);
    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Trust this SSH server?',
      message:
        "Monghoul has no trusted host key for bastion:22. Check that this fingerprint matches the server's host key, then trust it.",
      details: `ssh-ed25519 ${OFFERED.sha256}`,
      confirmLabel: 'Trust and connect',
      variant: 'primary'
    });
    expect(h.sidecar.providerProfiles.trustHostKey.mutate).toHaveBeenCalledWith(
      { connectionId: CONN_ID, hostKey: OFFERED },
      expect.anything()
    );
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(2);
    expect(h.toast.success).toHaveBeenCalledWith('Connected to "Local"');
    expect(h.toast.error).not.toHaveBeenCalled();
    // The tree reads the profile again, so the editor shows the recorded key.
    await drain();
    expect(h.sidecar.providerProfiles.list.query).toHaveBeenCalled();
    teardown(h);
  });

  it('Cancel records nothing, connects nothing more, and shows no error', async () => {
    const h = setup({ confirmAnswer: false });
    h.sidecar.connectionTree.connect.mutate.mockRejectedValueOnce(untrusted());

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledTimes(1);
    expect(h.sidecar.providerProfiles.trustHostKey.mutate).not.toHaveBeenCalled();
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(1);
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('a changed key asks nothing and shows its text in the connect error toast', async () => {
    const h = setup();
    h.sidecar.connectionTree.connect.mutate.mockRejectedValueOnce(changed());

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.confirm.ask).not.toHaveBeenCalled();
    expect(h.sidecar.providerProfiles.trustHostKey.mutate).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith('Failed to connect', {
      detail: 'The SSH host key of bastion:22 changed. Recorded: a. Offered: b.',
      key: expect.stringMatching(/^oidc-sign-in:/)
    });
    teardown(h);
  });

  it('a failed trust write stops the connect', async () => {
    const h = setup();
    h.sidecar.connectionTree.connect.mutate.mockRejectedValueOnce(untrusted());
    h.sidecar.providerProfiles.trustHostKey.mutate.mockRejectedValueOnce(new Error('gone'));

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(1);
    expect(h.toast.success).not.toHaveBeenCalled();
    // One toast: the connect's, with the trust write's reason.
    expect(h.toast.error).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalledWith('Failed to connect', {
      detail: 'gone',
      key: expect.stringMatching(/^oidc-sign-in:/)
    });
    teardown(h);
  });

  it('a password first, then the key: the retry with the password asks to trust', async () => {
    const h = setup({ passwordAnswers: ['s3cret'] });
    h.sidecar.connectionTree.connect.mutate
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockRejectedValueOnce(untrusted())
      .mockResolvedValueOnce({ ok: 'connect' });

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(h.confirm.ask).toHaveBeenCalledTimes(1);
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenLastCalledWith(
      { connectionId: CONN_ID, password: 's3cret', configRevision: 1 },
      expect.anything()
    );
    expect(h.toast.success).toHaveBeenCalledWith('Connected to "Local"');
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('a password prompt Cancel after a trust asks nothing more', async () => {
    const h = setup({ confirmAnswer: false, passwordAnswers: ['s3cret'] });
    h.sidecar.connectionTree.connect.mutate
      .mockRejectedValueOnce(new Error('PASSWORD_REQUIRED'))
      .mockRejectedValueOnce(untrusted());

    await (clickMenuItem(h.c, CONN_TREE_ID, 'connect') as Promise<void>);

    expect(h.confirm.ask).toHaveBeenCalledTimes(1);
    expect(h.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(h.sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(2);
    expect(h.toast.error).not.toHaveBeenCalled();
    teardown(h);
  });

  it('an expand whose sync meets an unknown key asks, connects, and runs the sync again', async () => {
    const { c, commands, confirm, sidecar, toast } = setup({ connections: EMPTY_CONNECTIONS });
    commands.refreshDatabases
      .mockRejectedValueOnce(untrusted())
      .mockResolvedValueOnce({ ok: 'refreshDatabases' });

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(sidecar.providerProfiles.trustHostKey.mutate).toHaveBeenCalledTimes(1);
    expect(sidecar.connectionTree.connect.mutate).toHaveBeenCalledTimes(1);
    expect(commands.refreshDatabases).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  /** A status row's whole line, its text and its reason, as its tooltip shows it. */
  const statusText = (label: SidebarRowLabel | undefined): string | undefined =>
    label?.kind === 'status'
      ? [label.line.text, label.line.detail].filter(Boolean).join(' ')
      : undefined;

  it('an expand whose trust is cancelled says so on the open row', async () => {
    const { c, commands, sidecar, toast } = setup({
      connections: EMPTY_CONNECTIONS,
      confirmAnswer: false
    });
    commands.refreshDatabases.mockRejectedValue(untrusted());
    sidecar.connectionTree.connect.mutate.mockRejectedValue(untrusted());

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    expect(sidecar.providerProfiles.trustHostKey.mutate).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    const statusRow = c.api.treeNodes.value[0]?.children?.[0];
    expect(statusRow?.id).toBe(statusRowId(CONN_TREE_ID));
    expect(statusText(statusRow?.label)).toContain('The SSH host key was not trusted');
    c.dispose();
  });

  const rowReason = (c: ReturnType<typeof setup>['c']) =>
    statusText(c.api.treeNodes.value[0]?.children?.[0]?.label);

  it('an expand that asks for a password, then a key, names the key the user did not trust', async () => {
    const { c, commands, sidecar } = setup({
      connections: EMPTY_CONNECTIONS,
      confirmAnswer: false,
      passwordAnswers: ['s3cret']
    });
    commands.refreshDatabases.mockRejectedValue(new Error('PASSWORD_REQUIRED'));
    sidecar.connectionTree.connect.mutate.mockRejectedValue(untrusted());

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(rowReason(c)).toContain('The SSH host key was not trusted');
    c.dispose();
  });

  it('an expand that asks for a key, then a password, names the password', async () => {
    const { c, commands, sidecar, confirm, passwordPrompt } = setup({
      connections: EMPTY_CONNECTIONS,
      passwordAnswers: [null]
    });
    commands.refreshDatabases.mockRejectedValue(untrusted());
    sidecar.connectionTree.connect.mutate.mockRejectedValue(new Error('PASSWORD_REQUIRED'));

    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();

    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(sidecar.providerProfiles.trustHostKey.mutate).toHaveBeenCalledTimes(1);
    expect(passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(rowReason(c)).toContain('The password was not entered');
    c.dispose();
  });
});

/**
 * The open lists read their catalog listing. The fake's `listChildren` answers from the seeded
 * tree; `setListing` sets a list's state and time.
 */
describe('sidebarController — the catalog listings', () => {
  const dbNames = (c: Controller): string[] =>
    (c.api.treeNodes.value[0]?.children ?? [])
      .map((node) => node.title ?? node.id)
      .filter((id): id is string => typeof id === 'string');
  const cancelled = () =>
    Object.assign(new Error('Operation cancelled'), {
      data: { code: 'INTERNAL_SERVER_ERROR', appCode: 'OPERATION_CANCELLED' }
    });

  it('a complete empty list says it is empty with no load, also when the app starts with it open', async () => {
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    setListing(CONN_ID, null, 'complete', Date.now() - 60_000);
    // A start: the saved expansion opens the row, and nothing loads.
    c.api.seedExpandedItems([CONN_TREE_ID]);
    await drain();
    expect(c.api.treeNodes.value[0]?.children?.[0]?.id).toBe(statusRowId(CONN_TREE_ID));

    // An expand within five minutes of the listing loads nothing either.
    c.api.onExpandedItemsChange([]);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    expect(c.api.treeNodes.value[0]?.children?.[0]?.id).toBe(statusRowId(CONN_TREE_ID));
    c.dispose();
  });

  it('an unverified list shows no rows and loads on expand', async () => {
    const { c, commands } = setup();
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();
    expect(dbNames(c)).toContain(DB_NAME);
    c.dispose();
  });

  it('a stale list shows its rows at once and re-checks them', async () => {
    const { c, commands } = setup();
    setListing(CONN_ID, null, 'stale', Date.now() - 1000);
    let release = () => {};
    commands.refreshDatabases.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ ok: 'refreshDatabases' })))
    );
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    // The rows show from the cached listing while the re-check still runs (the page is a read of
    // its own, so "at once" is when that read lands, not when the re-check ends).
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    expect(dbNames(c)).toContain(DB_NAME);
    release();
    await drain();
    c.dispose();
  });

  it("an older refresh's answer does not replace a newer one", async () => {
    // The expand's load is held; F5 then lists the server again and lands first.
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    let releaseFirst = () => {};
    commands.refreshDatabases
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseFirst = () => resolve({ ok: 'first' })))
      )
      .mockResolvedValueOnce({ ok: 'second' });
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));

    connectionsHolder = [
      { ...EMPTY_CONNECTIONS[0]!, databases: [{ name: 'newer', collections: [] }] }
    ];
    c.api.onRefreshRow(CONN_TREE_ID);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(2));
    await drain();
    expect(dbNames(c)).toEqual(['newer']);

    // The older answer, read from the server as it is now, lands last and is dropped.
    connectionsHolder = [
      { ...EMPTY_CONNECTIONS[0]!, databases: [{ name: 'older', collections: [] }] }
    ];
    releaseFirst();
    await drain();
    expect(dbNames(c)).toEqual(['newer']);
    c.dispose();
  });

  it('a stopped refresh shows no error and keeps the rows', async () => {
    const { c, commands, toast } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    commands.refreshDatabases.mockRejectedValueOnce(cancelled());
    await (clickMenuItem(c, CONN_TREE_ID, 'refresh') as Promise<void>);
    await drain();

    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.treeNodes.value[0]?.children?.map((n) => n.id)).not.toContain(
      statusRowId(CONN_TREE_ID)
    );
    expect(dbNames(c)).toContain(DB_NAME);
    c.dispose();
  });

  it('a load the user did not finish because it was stopped shows no status line', async () => {
    const { c, commands, toast } = setup({ connections: EMPTY_CONNECTIONS });
    commands.refreshDatabases.mockRejectedValueOnce(cancelled());
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();

    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.treeNodes.value[0]?.children ?? []).toEqual([]);
    c.dispose();
  });

  it('an open list loads again once when its listing turns unverified (an endpoint edit)', async () => {
    const { c, commands } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    expect(commands.refreshDatabases).not.toHaveBeenCalled();

    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();
    expect(dbNames(c)).toContain(DB_NAME);
    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('a list already unverified when the app starts waits for the user', async () => {
    const { c, commands } = setup();
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    c.api.seedExpandedItems([CONN_TREE_ID]);
    await drain();
    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    c.dispose();
  });

  it('an expand that meets an untrusted SSH key asks to trust it, then lists again', async () => {
    const offered = {
      host: 'bastion',
      port: 22,
      keyType: 'ssh-ed25519',
      sha256: `SHA256:${'k'.repeat(43)}`
    };
    const h = setup({ connections: EMPTY_CONNECTIONS });
    h.commands.refreshDatabases.mockRejectedValueOnce(
      Object.assign(new Error('The SSH host key of bastion:22 is not trusted yet.'), {
        data: {
          code: 'PRECONDITION_FAILED',
          appCode: 'HOST_KEY_UNTRUSTED',
          hostKey: { offered, recorded: null }
        }
      })
    );
    h.c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(h.commands.refreshDatabases).toHaveBeenCalledTimes(2));

    expect(h.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Trust this SSH server?' })
    );
    expect(h.sidecar.providerProfiles.trustHostKey.mutate).toHaveBeenCalledWith(
      { connectionId: CONN_ID, hostKey: offered },
      expect.anything()
    );
    teardown(h);
  });
});

describe('sidebarController — the catalog listings, the edges', () => {
  const dbNames = (c: Controller): string[] =>
    (c.api.treeNodes.value[0]?.children ?? [])
      .map((node) => node.title ?? node.id)
      .filter((id): id is string => typeof id === 'string');
  const statusOf = (c: Controller) =>
    c.api.treeNodes.value[0]?.children?.find((n) => n.id === statusRowId(CONN_TREE_ID));
  const held = () => {
    let release: () => void = () => {};
    let fail: (error: Error) => void = () => {};
    const promise = new Promise<{ ok: string }>((resolve, reject) => {
      release = () => resolve({ ok: 'held' });
      fail = reject;
    });
    return { promise, release: () => release(), fail: (error: Error) => fail(error) };
  };

  it("an older load's failure is dropped when a newer refresh of the list replaced it", async () => {
    const { c, commands, toast } = setup({ connections: EMPTY_CONNECTIONS });
    const first = held();
    commands.refreshDatabases
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ ok: 'second' });
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    connectionsHolder = [
      { ...EMPTY_CONNECTIONS[0]!, databases: [{ name: 'newer', collections: [] }] }
    ];
    c.api.onRefreshRow(CONN_TREE_ID);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(2));
    await drain();

    first.fail(new Error('not authorized'));
    await drain();
    expect(statusOf(c)).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
    expect(dbNames(c)).toEqual(['newer']);
    c.dispose();
  });

  it('a stale empty list says it is empty while it re-checks', async () => {
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    const check = held();
    commands.refreshDatabases.mockImplementationOnce(() => check.promise);
    setListing(CONN_ID, null, 'stale', Date.now() - 1000);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();
    expect(statusOf(c)).toBeDefined();
    check.release();
    c.dispose();
  });

  it('a list whose reload was stopped while unverified says nothing about being empty', async () => {
    // Listed in this session, so a time of this session exists; the listing's state wins. A
    // stopped reload marks no failure and shows no spinner, so only that rule keeps the row
    // from saying "No databases" about a list nobody has seen on this server.
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();
    expect(statusOf(c)).toBeDefined();

    commands.refreshDatabases.mockRejectedValueOnce(
      Object.assign(new Error('Operation cancelled'), {
        data: { code: 'INTERNAL_SERVER_ERROR', appCode: 'OPERATION_CANCELLED' }
      })
    );
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(2));
    await drain();
    expect(statusOf(c)).toBeUndefined();
    c.dispose();
  });

  it('a list a write made stale re-checks on the next expand, also one listed this session', async () => {
    const { c, commands } = setup();
    c.api.onRefreshRow(CONN_TREE_ID);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();

    setListing(CONN_ID, null, 'stale', Date.now());
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(2));
    c.dispose();
  });

  it('a reload that failed is not tried again when another list changes', async () => {
    const { c, commands } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await drain();
    commands.refreshDatabases.mockRejectedValueOnce(new Error('not authorized'));
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();

    // Another open list changes; the failed one waits for the user.
    setListing(CONN_ID, DB_NAME, 'stale', Date.now());
    await drain();
    await drain();
    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('a reveal of a listed list loads nothing', async () => {
    const { c, events, commands } = setup();
    events.navigateToCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();
    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    expect(commands.refreshCollections).not.toHaveBeenCalled();
    expect(c.api.expandedItems.value).toEqual(expect.arrayContaining([CONN_TREE_ID, DB_ID]));
    c.dispose();
  });

  it('a second expand while the first load runs starts no second load', async () => {
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    const load = held();
    commands.refreshDatabases.mockImplementationOnce(() => load.promise);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    c.api.onExpandedItemsChange([]);
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await drain();
    expect(commands.refreshDatabases).toHaveBeenCalledTimes(1);
    load.release();
    c.dispose();
  });
});

describe('sidebarController — the catalog listings, reload queue and stale answers', () => {
  it('an edit reloads the open lists as one queue: one prompt, and a cancel stops it', async () => {
    const { c, commands, passwordPrompt } = setup({ passwordAnswers: [null] });
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await drain();
    commands.refreshDatabases.mockRejectedValue(new Error('PASSWORD_REQUIRED'));
    commands.refreshCollections.mockRejectedValue(new Error('PASSWORD_REQUIRED'));

    // The edit turns both lists, and each is re-read on its own.
    setListing(CONN_ID, DB_NAME, 'unverified', Date.now() - 60_000);
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(passwordPrompt.ask).toHaveBeenCalledTimes(1));
    await drain();
    await drain();

    expect(passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(
      commands.refreshDatabases.mock.calls.length + commands.refreshCollections.mock.calls.length
    ).toBe(1);
    c.dispose();
  });

  it("an edit's reload lists the connection, then its open databases, one at a time", async () => {
    const { c, commands } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await drain();
    const order: string[] = [];
    commands.refreshDatabases.mockImplementation(async () => {
      order.push('databases');
      return { ok: 'refreshDatabases' };
    });
    commands.refreshCollections.mockImplementation(async () => {
      order.push('collections');
      return { ok: 'refreshCollections' };
    });

    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    setListing(CONN_ID, DB_NAME, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(order).toEqual(['databases', 'collections']));
    c.dispose();
  });

  it("a connection's list that joins a running reload goes before the databases waiting", async () => {
    const { c, commands } = setup({
      connections: [
        {
          ...CONNECTIONS[0]!,
          databases: [...CONNECTIONS[0]!.databases, { name: 'logs', collections: [{ name: 'l' }] }]
        }
      ]
    });
    const logsId = encodeTreeId('db', CONN_ID, 'logs');
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID, logsId]);
    await drain();
    const order: string[] = [];
    let releaseShop = () => {};
    commands.refreshDatabases.mockImplementation(async () => {
      order.push('databases');
      return { ok: 'refreshDatabases' };
    });
    commands.refreshCollections.mockImplementation(async (vars: unknown) => {
      const { dbName } = vars as { dbName: string };
      order.push(dbName);
      if (dbName === DB_NAME) await new Promise<void>((resolve) => (releaseShop = resolve));
      return { ok: 'refreshCollections' };
    });

    // `shop` turns first and its reload holds; then the connection's list and `logs` join, the
    // connection's first, so neither the first nor the last waiting is picked by chance.
    setListing(CONN_ID, DB_NAME, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(order).toEqual([DB_NAME]));
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    await drain();
    setListing(CONN_ID, 'logs', 'unverified', Date.now() - 60_000);
    await drain();
    releaseShop();
    await vi.waitFor(() => expect(order).toEqual([DB_NAME, 'databases', 'logs']));
    c.dispose();
  });

  it('an open row of a deleted profile reads no listing', async () => {
    const { c, sidecar } = setup();
    c.api.seedExpandedItems([CONN_TREE_ID, 'connection:gone', encodeTreeId('db', 'gone', 'x')]);
    await drain();
    const asked = sidecar.providerCatalog.listChildren.query.mock.calls.map(
      ([input]) => (input as { connectionId: string }).connectionId
    );
    expect(asked).toContain(CONN_ID);
    expect(asked).not.toContain('gone');
    c.dispose();
  });

  it("a refresh's answer older than the page a push already read is dropped", async () => {
    const { c, commands } = setup({ connections: EMPTY_CONNECTIONS });
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    await drain();

    // F5 lists the server, but its answer reaches the window after a push re-read a later
    // listing that holds `newer`.
    let release = () => {};
    commands.refreshDatabases.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ ok: 'late' })))
    );
    c.api.onRefreshRow(CONN_TREE_ID);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(2));
    connectionsHolder = [
      { ...EMPTY_CONNECTIONS[0]!, databases: [{ name: 'newer', collections: [] }] }
    ];
    setListing(CONN_ID, null, 'complete', Date.now() + 60_000);
    await drain();
    // The late answer is read from a server with no databases, and listed earlier.
    connectionsHolder = EMPTY_CONNECTIONS;
    release();
    await drain();
    const names = (c.api.treeNodes.value[0]?.children ?? []).map((node) => node.title ?? node.id);
    expect(names).toEqual(['newer']);
    c.dispose();
  });
});

/**
 * The catalog details. An open list's rows take their details from its `describeChildren`; a closed
 * list holds its cached rows (`listCachedResources`) with no details; an indexes list reads its
 * state from its collection's description and refreshes through `describe` with `refresh`.
 */
describe('sidebarController — the catalog details', () => {
  const INDEXES_ID = `indexes:${COLL_ID}`;
  const DETAILED = [
    {
      id: CONN_ID,
      name: 'Local',
      uri: 'mongodb://localhost:27017',
      databases: [
        {
          name: DB_NAME,
          sizeStats: { dataSize: 1, storageSize: 2, indexSize: 3, calculatedAt: '2026-01-01' },
          collections: [
            {
              name: COLL_NAME,
              indexes: [{ name: 'total_-1', key: { total: -1 } }],
              schema: { fields: [{ name: 'total' }], sampleSize: 100, analyzedAt: '2026-01-01' },
              validation: { level: 'strict', action: 'error' }
            },
            { name: 'users' }
          ]
        },
        {
          name: 'logs',
          sizeStats: { dataSize: 10, storageSize: 20, indexSize: 30, calculatedAt: '2026-01-01' },
          collections: [{ name: 'events' }, { name: 'audits' }]
        }
      ]
    }
  ];

  const find = (nodes: any[], id: string): any => {
    for (const node of nodes) {
      if (node.id === id) return node;
      const found = node.children ? find(node.children, id) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  /** The `busy` of the refresh button in the suffix of the row `id`. */
  const busyOf = (c: Controller, id: string): unknown =>
    find(c.api.treeNodes.value, id)?.suffix?.refresh?.busy;
  const childIds = (c: Controller, id: string): string[] =>
    (find(c.api.treeNodes.value, id)?.children ?? []).map((n: any) => n.id);
  const dbParent = (database: string) => expect.objectContaining({ database });

  it("an open database's collections show their indexes, schema and validation rows from its details", async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    await openTree(c, [CONN_TREE_ID, DB_ID, INDEXES_ID]);

    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: dbParent(DB_NAME) },
      expect.anything()
    );
    expect(childIds(c, COLL_ID)).toEqual([
      INDEXES_ID,
      `schema:${COLL_ID}`,
      `validation:${COLL_ID}`
    ]);
    expect(childIds(c, INDEXES_ID)).toEqual([`index:total_-1:${COLL_ID}`]);
    // A collection with no details stored shows its indexes row only.
    const users = encodeTreeId('collection', CONN_ID, DB_NAME, 'users');
    expect(childIds(c, users)).toEqual([`indexes:${users}`]);
    c.dispose();
  });

  it('a collection whose details have not landed shows with none', async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    const original = sidecar.providerCatalog.describeChildren.query.getMockImplementation()!;
    sidecar.providerCatalog.describeChildren.query.mockImplementation(((input: any) =>
      input.parent ? new Promise(() => {}) : original(input)) as never);
    await openTree(c);

    // The listing's rows show; the details read is still out, so no child row beyond indexes.
    expect(childIds(c, DB_ID)).toContain(COLL_ID);
    expect(childIds(c, COLL_ID)).toEqual([INDEXES_ID]);
    expect(childIds(c, INDEXES_ID)).toEqual([]);
    c.dispose();
  });

  it('the search finds a collection in a closed list from the cached rows', async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    // The database's own listing never answers, so a row the search shows came from the cache.
    const original = sidecar.providerCatalog.listChildren.query.getMockImplementation()!;
    sidecar.providerCatalog.listChildren.query.mockImplementation(((input: any, opts: any) =>
      input.parent ? new Promise(() => {}) : original(input, opts)) as never);

    c.api.setSearchTerm('audit');
    await settle();

    const logsId = encodeTreeId('db', CONN_ID, 'logs');
    expect(childIds(c, logsId)).toEqual([encodeTreeId('collection', CONN_ID, 'logs', 'audits')]);
    expect(sidecar.providerCatalog.listCachedResources.query).toHaveBeenCalled();
    c.dispose();
  });

  it('a closed list shows its cached rows, with no details, and an expand shows them at once with no load of a listed list', async () => {
    const { c, commands } = setup({ connections: DETAILED });
    await settle();

    // Closed: the rows are there, as v1's nested tree had them, with no details.
    expect(childIds(c, CONN_TREE_ID)).toEqual([DB_ID, encodeTreeId('db', CONN_ID, 'logs')]);
    expect(childIds(c, COLL_ID)).toEqual([INDEXES_ID]);

    // The expand shows the same rows in the same frame, and a listed fresh list loads nothing.
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    expect(childIds(c, CONN_TREE_ID)).toContain(DB_ID);
    await drain();
    expect(commands.refreshDatabases).not.toHaveBeenCalled();
    c.dispose();
  });

  it("the connection hover card's totals come from its databases' details, also while its row is closed", async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    vi.useFakeTimers();
    c.api.startHover(CONN_TREE_ID, () => ({}) as DOMRect);
    vi.advanceTimersByTime(600);
    await settle();

    expect(sidecar.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: CONN_ID, parent: null },
      expect.anything()
    );
    expect(c.api.hoveredPreviewData.value).toEqual({
      type: 'connection',
      data: expect.objectContaining({
        databaseCount: 2,
        totalCollections: 4,
        totalDataSize: 11,
        totalStorageSize: 22
      })
    });
    c.dispose();
  });

  it('the schema hover card waits for the stored schemas and shows their fields', async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    let answer: (rows: unknown) => void = () => {};
    (sidecar.connectionTree as any).getDbSchemas = {
      query: vi.fn(() => new Promise((resolve) => (answer = resolve)))
    };
    await openTree(c);
    vi.useFakeTimers();
    c.api.startHover(`schema:${COLL_ID}`, () => ({}) as DOMRect);
    vi.advanceTimersByTime(600);
    await settle();

    // The tree's details carry the schema's size only; the card waits for the fields.
    expect(c.api.hoveredPreviewData.value).toBeNull();
    answer([
      {
        collectionName: COLL_NAME,
        schema: { fields: [{ name: 'total' }], sampleSize: 100, analyzedAt: '2026-01-01' }
      }
    ]);
    await settle();
    expect(c.api.hoveredPreviewData.value).toEqual({
      type: 'schema',
      data: expect.objectContaining({ fields: [{ name: 'total' }], sampleSize: 100 })
    });
    c.dispose();
  });

  it("the pinned row's menu opens with no size or schema when its details read fails", async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    sidecar.providerCatalog.describeChildren.query.mockRejectedValueOnce(new Error('down'));
    await c.api.onPinnedContextMenu(PIN, { x: 1, y: 2 });

    expect(c.api.activeMenu.value?.target).toEqual({
      type: 'collection',
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME,
      pinned: true,
      schema: undefined,
      sizeStats: undefined
    });
    c.dispose();
  });

  it("the pinned row's menu takes the collection's size and schema from its database's details", async () => {
    const sized = structuredClone(DETAILED);
    sized[0]!.databases[0]!.collections[0] = {
      ...sized[0]!.databases[0]!.collections[0]!,
      sizeStats: {
        dataSize: 5,
        storageSize: 6,
        documentCount: 7,
        avgDocumentSize: 8,
        totalIndexSize: 9,
        calculatedAt: '2026-01-02'
      }
    } as never;
    const { c } = setup({ connections: sized });
    await c.api.onPinnedContextMenu(PIN, { x: 1, y: 2 });

    // The labels "Recalculate Size" and the schema age read these.
    expect(c.api.activeMenu.value?.target).toMatchObject({
      type: 'collection',
      schema: { sampleSize: 100, analyzedAt: '2026-01-01' },
      sizeStats: { documentCount: 7, calculatedAt: '2026-01-02' }
    });
    c.dispose();
  });

  it('only the newest pinned right-click opens its menu, whichever read lands last', async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    let releaseFirst: () => void = () => {};
    const original = sidecar.providerCatalog.describeChildren.query.getMockImplementation()!;
    sidecar.providerCatalog.describeChildren.query.mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      await new Promise<void>((resolve) => (releaseFirst = resolve));
      return (original as (...a: unknown[]) => unknown)(...args);
    }) as never);
    const first = c.api.onPinnedContextMenu(PIN, { x: 1, y: 1 });
    await c.api.onPinnedContextMenu({ ...PIN, collectionName: 'users' }, { x: 2, y: 2 });
    releaseFirst();
    await first;

    expect(c.api.activeMenu.value?.target).toMatchObject({ collectionName: 'users' });
    expect(c.api.activeMenu.value?.position).toEqual({ x: 2, y: 2 });
    c.dispose();
  });

  it("a collection refresh re-reads its database's details before its toast", async () => {
    const { c, events, sidecar, toast } = setup({ connections: DETAILED });
    await openTree(c);
    const order: string[] = [];
    const describe = sidecar.providerCatalog.describeChildren.query;
    const original = describe.getMockImplementation()!;
    describe.mockImplementation((async (...args: unknown[]) => {
      order.push('details');
      return (original as (...a: unknown[]) => unknown)(...args);
    }) as never);
    toast.success.mockImplementation(() => {
      order.push('toast');
    });

    events.refreshActiveCollection.emit({
      connectionId: CONN_ID,
      dbName: DB_NAME,
      collectionName: COLL_NAME
    });
    await drain();

    expect(order.indexOf('details')).toBeGreaterThanOrEqual(0);
    expect(order.at(-1)).toBe('toast');
    c.dispose();
  });

  it('an indexes list listed within 5 minutes loads nothing, also when the app starts with it open', async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    setIndexListing(CONN_ID, DB_NAME, COLL_NAME, 'complete', Date.now() - 60_000);
    // A start: the saved expansion opens the row, and nothing loads.
    await openTree(c, [CONN_TREE_ID, DB_ID, INDEXES_ID]);
    expect(childIds(c, INDEXES_ID)).toEqual([`index:total_-1:${COLL_ID}`]);

    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID, INDEXES_ID]);
    await drain();
    expect(sidecar.refreshIndexes).not.toHaveBeenCalled();
    c.dispose();
  });

  it('an indexes list listed over 5 minutes ago, or stale, shows its rows and re-checks them quietly', async () => {
    for (const [state, listedAt] of [
      ['complete', Date.now() - 6 * 60_000],
      ['stale', Date.now() - 60_000]
    ] as const) {
      const { c, sidecar, toast } = setup({ connections: DETAILED });
      setIndexListing(CONN_ID, DB_NAME, COLL_NAME, state, listedAt);
      await openTree(c);

      c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID, INDEXES_ID]);
      expect(childIds(c, INDEXES_ID)).toEqual([`index:total_-1:${COLL_ID}`]);
      await drain();

      expect(sidecar.refreshIndexes).toHaveBeenCalledTimes(1);
      // Quiet: a re-check of a listed list shows no toast.
      expect(toast.error).not.toHaveBeenCalled();
      c.dispose();
    }
  });

  it('an indexes list never listed, or unverified, loads on expand through describe with refresh', async () => {
    for (const state of ['never', 'unverified'] as const) {
      const { c, sidecar } = setup({ connections: DETAILED });
      setIndexListing(CONN_ID, DB_NAME, COLL_NAME, state);
      await openTree(c);

      c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID, INDEXES_ID]);
      await drain();

      expect(sidecar.refreshIndexes).toHaveBeenCalledWith(
        { connectionId: CONN_ID, dbName: DB_NAME, collectionName: COLL_NAME },
        expect.anything()
      );
      expect(sidecar.providerCatalog.describe.query).toHaveBeenCalledWith(
        expect.objectContaining({ refresh: true })
      );
      expect(childIds(c, INDEXES_ID)).toEqual([`index:total_-1:${COLL_ID}`]);
      c.dispose();
    }
  });

  it("an older indexes load's failure is dropped once a newer refresh of the list applied", async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    setIndexListing(CONN_ID, DB_NAME, COLL_NAME, 'never');
    await openTree(c);
    let failFirst: (error: Error) => void = () => {};
    sidecar.refreshIndexes.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failFirst = reject))
    );
    // The expand's load is held; F5 then lists the indexes again and lands first.
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID, INDEXES_ID]);
    await vi.waitFor(() => expect(sidecar.refreshIndexes).toHaveBeenCalledTimes(1));
    c.api.onRefreshRow(INDEXES_ID);
    await vi.waitFor(() => expect(sidecar.refreshIndexes).toHaveBeenCalledTimes(2));
    await drain();

    failFirst(new Error('stale failure'));
    await drain();
    // The older load answered `replaced`: no failure is marked on the row.
    expect(childIds(c, INDEXES_ID)).toEqual([`index:total_-1:${COLL_ID}`]);
    c.dispose();
  });

  it("a refresh's spinner stops only after the list’s details re-read landed", async () => {
    const { c, sidecar } = setup({ connections: DETAILED });
    await openTree(c);
    const original = sidecar.providerCatalog.describeChildren.query.getMockImplementation()!;
    let land: () => void = () => {};
    sidecar.providerCatalog.describeChildren.query.mockImplementation(((input: any) =>
      input.parent
        ? new Promise((resolve) => {
            land = () => resolve(original(input));
          })
        : original(input)) as never);

    c.api.onRefreshRow(DB_ID);
    await vi.waitFor(() => expect(sidecar.refreshCollections).toHaveBeenCalled());
    await drain();
    // The listing refreshed; its details re-read is still out, so the row still spins.
    expect(busyOf(c, DB_ID)).toBe(true);

    land();
    await vi.waitFor(() => expect(busyOf(c, DB_ID)).toBe(false));
    c.dispose();
  });
});

describe('sidebarController — the saved expansion and a filter', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const withGone = (databases?: unknown[]) => ({
    connections: [
      ...CONNECTIONS,
      { ...CONNECTIONS[0]!, id: 'gone', name: 'Other', ...(databases ? { databases } : {}) }
    ]
  });
  const deleteGone = () =>
    providerProfilesListQuery.setData(() => [{ id: CONN_ID, providerId: 'mongodb' }] as never);

  it("a delete during a filter saves the user's expansion pruned, never the filter's rows", async () => {
    const { c, sidecar } = setup(withGone());
    await drain();
    c.api.onExpandedItemsChange([CONN_TREE_ID, 'connection:gone']);
    c.api.setSearchTerm('order');
    await drain();
    expect(c.api.expandedItems.peek()).toContain(DB_ID);

    deleteGone();
    await wait(600);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledTimes(1);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID]
    });
    c.dispose();
  });

  it("a save pending from before the filter saves the user's expansion, also on a dispose", async () => {
    const { c, sidecar } = setup();
    await drain();
    c.api.onExpandedItemsChange([CONN_TREE_ID]);
    c.api.setSearchTerm('order');
    await drain();
    c.dispose();

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID]
    });
  });

  it('clearing the filter shows no row of a profile deleted during it, and no save names one', async () => {
    const { c, sidecar } = setup(withGone([]));
    await drain();
    c.api.seedExpandedItems([CONN_TREE_ID, 'connection:gone']);
    c.api.setSearchTerm('order');
    await drain();

    deleteGone();
    c.api.setSearchTerm('');

    expect(c.api.expandedItems.value).toEqual([CONN_TREE_ID]);
    c.api.onExpandedItemsChange([...c.api.expandedItems.peek(), DB_ID]);
    await wait(600);
    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID, DB_ID]
    });
    c.dispose();
  });

  it('prunes a pending save even when the filter already hid the deleted profile', async () => {
    const { c, sidecar } = setup(withGone([]));
    await drain();
    c.api.onExpandedItemsChange([CONN_TREE_ID, 'connection:gone']);
    c.api.setSearchTerm('order');
    await drain();

    deleteGone();
    await wait(600);

    expect(sidecar.uiState.updateExpandedTreeItems.mutate).toHaveBeenCalledWith({
      items: [CONN_TREE_ID]
    });
    c.dispose();
  });

  it('a collapse stops the queued reloads, and the next expand runs them', async () => {
    const { c, commands } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await drain();
    let release = () => {};
    commands.refreshDatabases.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: 'done' });
        })
    );
    setListing(CONN_ID, null, 'unverified', Date.now() - 60_000);
    await vi.waitFor(() => expect(commands.refreshDatabases).toHaveBeenCalledTimes(1));
    setListing(CONN_ID, DB_NAME, 'unverified', Date.now() - 60_000);
    await drain();
    c.api.onExpandedItemsChange([DB_ID]);
    commands.refreshCollections.mockClear();
    release();
    await drain();
    await drain();
    expect(commands.refreshCollections).not.toHaveBeenCalled();

    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await vi.waitFor(() => expect(commands.refreshCollections).toHaveBeenCalled());
    c.dispose();
  });

  it('a list that turns unverified under a collapsed connection waits for the expand', async () => {
    const { c, commands } = setup();
    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await drain();
    c.api.onExpandedItemsChange([DB_ID]);
    await drain();
    commands.refreshCollections.mockClear();
    setListing(CONN_ID, DB_NAME, 'unverified', Date.now() - 60_000);
    await drain();
    await drain();
    expect(commands.refreshCollections).not.toHaveBeenCalled();

    c.api.onExpandedItemsChange([CONN_TREE_ID, DB_ID]);
    await vi.waitFor(() => expect(commands.refreshCollections).toHaveBeenCalled());
    c.dispose();
  });
});

/**
 * A favorite row's menu. The target names the favorite by its ID, a note gets only what applies to
 * it, and the menu lives as long as the favorite does.
 */
describe('sidebarController — a favorite row menu', () => {
  const NOTE = {
    id: 'fav-md',
    type: 'markdown' as const,
    name: 'Notes',
    code: '# n',
    createdAt: ''
  };

  it('offers a note Open, Edit and Delete only', () => {
    const { c } = setup();
    setFavorites([...FAVORITES, NOTE]);
    c.api.onFavoriteContextMenu(NOTE, { x: 1, y: 2 });
    expect([...itemsById(c.api.menuSections.value).keys()]).toEqual(['open', 'edit', 'delete']);
    c.dispose();
  });

  it('runs an item while the favorite is there, and closes when it goes', () => {
    const { c, clipboard } = setup();
    setFavorites([...FAVORITES, NOTE]);
    c.api.onFavoriteContextMenu(FAVORITE, { x: 1, y: 2 });
    const items = itemsById(c.api.menuSections.value);
    expect([...items.keys()]).toEqual([
      'open',
      'assign-connection',
      'copy-query',
      'edit',
      'delete'
    ]);

    items.get('copy-query')!.onClick();
    expect(clipboard.writeText).toHaveBeenCalledWith('db.collection("orders").find({})');

    c.api.onFavoriteContextMenu(FAVORITE, { x: 1, y: 2 });
    setFavorites([NOTE]);
    expect(c.api.menuSections.value).toEqual([]);
    c.dispose();
  });
});

// A menu that opens is inert.

describe('sidebarController — opening a tree menu is inert', () => {
  /**
   * Each tree menu opens through the real right-click resolver, and the highlight reads every row.
   * The fake sidecar, the prompts, the modals and the commands must count no new call: no read, no
   * connection attempt and no write.
   */
  it.each(['offline', 'online'] as const)(
    'opens every tree menu and reads every row with no sidecar call, prompt or modal, %s',
    async (status) => {
      const h = setup({
        connections: CONNECTIONS_WITH_INDEX,
        statuses: { [CONN_ID]: status },
        favoriteQueries: FAVORITES
      });
      const { c } = h;
      await vi.waitFor(() =>
        expect(c.api.connectionStatuses.value[CONN_ID]).toBe(
          status === 'online' ? 'online' : undefined
        )
      );
      // The tree loads its lists first: the index row resolves from its database's details.
      await openTree(c);
      await settle();
      await drain();
      const watched = () =>
        mockCallsOf({
          sidecar: h.sidecar,
          commands: h.commands,
          modals: h.modals,
          confirm: h.confirm,
          passwordPrompt: h.passwordPrompt,
          clipboard: h.clipboard,
          toast: h.toast
        });
      const before = watched();

      const treeIds = [
        CONN_TREE_ID,
        DB_ID,
        COLL_ID,
        `indexes:${COLL_ID}`,
        `schema:${COLL_ID}`,
        `validation:${COLL_ID}`,
        `index:total_-1:${COLL_ID}`
      ];
      let rows = 0;
      for (const treeId of treeIds) {
        const sections = openMenu(c, treeId);
        expect(sections.length, treeId).toBeGreaterThan(0);
        rows += highlightEveryRow(sections);
        c.api.closeMenu();
      }
      // A favorite's menu opens from its own row, with its target.
      c.api.onFavoriteContextMenu(FAVORITE, { x: 1, y: 1 });
      expect(c.api.menuSections.value.length).toBeGreaterThan(0);
      rows += highlightEveryRow(c.api.menuSections.value);
      c.api.closeMenu();
      await drain();

      expect(rows).toBeGreaterThan(30);
      expect(watched()).toEqual(before);
      c.dispose();
    }
  );
});
