/**
 * The server-push listener's cases. The controller takes its seams from `ctx.deps`, so one
 * `createAppRoot({ …fakes })` covers them: `trpc` is `fakeTrpc` (whose Proxy captures the
 * subscription), `toast` / `editorBuffer` / `platform` record, and `events` is the REAL emitter, so
 * the emission cases assert on a real bus instead of a spy.
 *
 * Why any of it needs pinning: an olas `invalidate()` from a push handler is a plain function call
 * on a module handle. Delete one and nothing fails (no type error, no lint, no other test). The app
 * just stops noticing a server-side change until the next `staleTime` boundary.
 */

import { operationsMap, resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  postgresqlListingQuery,
  providerStateQuery,
  sqlPinsQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  cachedResourcesQuery,
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { redisListingQuery } from '@renderer/data/queries/catalog/redisCatalog';
import {
  cachedSqlDatabasesQuery,
  cachedSqlObjectsQuery,
  paletteDatabasesQuery
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import { sqliteListingQuery } from '@renderer/data/queries/catalog/sqliteCatalog';
import {
  connectionStatusesQuery,
  dbSchemasQuery,
  indexesQuery,
  pinnedCollectionsQuery
} from '@renderer/data/queries/connections/connectionTree';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import {
  mcpActivityCountQuery,
  mcpActivityDetailQuery,
  mcpActivityGateCountQuery,
  mcpActivityListQuery,
  mcpPendingApprovalsQuery,
  mcpSettingsQuery
} from '@renderer/data/queries/mcp';
import {
  activityCountQuery,
  activityFacetsQuery,
  activityPageQuery,
  operationLogsStorageSizeQuery
} from '@renderer/data/queries/operationLogs';
import { operationsQuery } from '@renderer/data/queries/operations';
import { sidebarTreeQuery } from '@renderer/data/queries/sidebarTree';
import { closedTabsQuery, tabGetQuery } from '@renderer/data/queries/tab';
import { getKeybindingOverridesQuery } from '@renderer/data/queries/uiState';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { applyWorkspaceEvent } from '@renderer/data/serverPush/serverPush.workspace';
import { takeRedisIntent } from '@renderer/features/redis/browser/redisBrowserIntents';
import { createAppRoot } from '@renderer/root';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import type { MCPActivityEntry } from '@shared/mcp/mcpActivity';
import type { MCPApprovalStatus, MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import type { OperationInfo } from '@shared/operations';
import type { WorkspaceShell } from '@shared/types';
import { createFakeDeps, type FakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc, type FakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

// A single-root test whose spies sit on the query objects: bind through the query's own helpers
// so those spies see the calls. The two-root behaviour of `bindFor` is proven in
// `rootQueries.client.test.ts` and the client-integration suite.
vi.mock('@renderer/data/queries/rootQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/data/queries/rootQueries')>()),
  bindFor: (_trpc: unknown, query: unknown) => query
}));

let fakes: FakeDeps;
let trpc: FakeTrpc;
let root: ReturnType<typeof createAppRoot>;

let treeInvalidate: MockInstance;
let treeInvalidateAll: MockInstance;
let statusesInvalidate: MockInstance;
let pinnedInvalidate: MockInstance;
let favInvalidate: MockInstance;
let closedTabsInvalidateAll: MockInstance;
let shellInvalidateAll: MockInstance;
let tabWrite: MockInstance;
let tabReplace: MockInstance;
/** The structure write: `getShellQuery.write`. */
let shellWrite: MockInstance;
/** The structure presence check, answered by the cache. */
let shellPeek: MockInstance;
/** The poisoning gate's cache read. Default: nothing cached. */
let tabPeek: MockInstance;
/** `getIndexes` is olas, and this push is its ONLY invalidator. */
let indexesInvalidate: MockInstance;
/** The reconnect handler refetches every tab body. */
let tabInvalidateAll: MockInstance;
/**
 * The KEYED sibling, spied separately: `tab:invalidate` and both no-tab execute branches call
 * `invalidate(tabId)`, which reaches one entry, while `invalidateAll()` refetches every tab body in
 * the root. Asserting only that the broadcast did NOT happen would pass with the keyed call deleted
 * too.
 */
let tabInvalidate: MockInstance;
/** The reconnect handler also re-syncs the operation feed, which has no replay either. */
let operationsInvalidate: MockInstance;
/** The reads `LogsModal` shows, all refreshed by the MCP clear (`operationLogs:invalidate`). */
let logsListInvalidateAll: MockInstance;
let logsCountInvalidateAll: MockInstance;
let logsFacetsInvalidateAll: MockInstance;
let logsStorageInvalidate: MockInstance;
/**
 * The approval queue's four operations. `peek` is the poisoning gate's read — default
 * `undefined`, i.e. "nothing cached" — and `write` is a no-op spy, so a case that cares about the
 * RESULT runs the updater by hand (the reorder case above does the same).
 */
let approvalsPeek: MockInstance;
let approvalsWrite: MockInstance;
let approvalsInvalidate: MockInstance;
/** The AI activity trail's two list-ish reads, both refreshed by an `mcp:activity` push. */
let mcpActivityListInvalidateAll: MockInstance;
let mcpActivityCountInvalidateAll: MockInstance;
/**
 * The Logs modal's switcher gate: the unfiltered count that decides whether the AI half exists. It
 * has no poll, so this push is how the switcher appears on an assistant's first call.
 */
let mcpActivityGateCountInvalidateAll: MockInstance;
/** The detail read, which the same push WRITES rather than invalidates — it has no poll. */
let activityDetailPeek: MockInstance;
let activityDetailReplace: MockInstance;
/** `activeSessions` rides the settings record, so a session change invalidates it. */
let mcpSettingsInvalidate: MockInstance;

/** "The sidecar pushed this." */
const push = (type: string, payload?: unknown) => trpc.push(type, payload);

/** One approval summary, as the broker broadcasts it. */
const anApproval = (over: Partial<MCPApprovalSummary> = {}): MCPApprovalSummary => ({
  id: 'ap-1',
  kind: 'tool',
  toolName: 'mongodb_database_copy',
  risk: 'destructive',
  sessionId: 's-1',
  summary: 'Clone database shop',
  argsPreview: { dbName: 'shop' },
  requestedAt: 1000,
  holdUntil: 56_000,
  expiresAt: 601_000,
  status: 'pending',
  ...over
});

/** One recorded audit row, as the activity model broadcasts it. */
const anActivity = (over: Partial<MCPActivityEntry> = {}): MCPActivityEntry => ({
  id: 'act-1',
  type: 'tool_call',
  toolName: 'profile_list',
  outcome: 'success',
  createdAt: 5000,
  ...over
});

beforeEach(() => {
  fakes = createFakeDeps();
  trpc = createFakeTrpc();

  treeInvalidate = vi
    .spyOn(sidebarTreeQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  treeInvalidateAll = vi
    .spyOn(sidebarTreeQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  statusesInvalidate = vi
    .spyOn(connectionStatusesQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  pinnedInvalidate = vi
    .spyOn(pinnedCollectionsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  favInvalidate = vi
    .spyOn(favoriteQueriesQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  closedTabsInvalidateAll = vi
    .spyOn(closedTabsQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  shellInvalidateAll = vi
    .spyOn(getShellQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  // The tab-body and structure writes are canonical `write`s, with no snapshot to return.
  tabWrite = vi.spyOn(tabGetQuery, 'write').mockImplementation((() => {}) as never);
  // The execute pair and the tab-added seed hand over a WHOLE record the sidecar built, so they
  // go through `replace` (which supersedes an outstanding `tab.get`), not `write` (which patches
  // and deliberately does not). Both are spied because the handlers pick between them.
  tabReplace = vi.spyOn(tabGetQuery, 'replace').mockImplementation((() => {}) as never);
  shellWrite = vi.spyOn(getShellQuery, 'write').mockImplementation((() => {}) as never);
  // Nothing is bound to either query in this file, so the real `peek`s would always
  // answer `undefined`; the spies are what let a case say "this key holds data".
  shellPeek = vi.spyOn(getShellQuery, 'peek').mockReturnValue(undefined);
  tabPeek = vi.spyOn(tabGetQuery, 'peek').mockReturnValue(undefined);
  indexesInvalidate = vi
    .spyOn(indexesQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  tabInvalidateAll = vi
    .spyOn(tabGetQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  tabInvalidate = vi.spyOn(tabGetQuery, 'invalidate').mockImplementation(() => Promise.resolve());
  logsListInvalidateAll = vi
    .spyOn(activityPageQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  logsCountInvalidateAll = vi
    .spyOn(activityCountQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  logsFacetsInvalidateAll = vi
    .spyOn(activityFacetsQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  logsStorageInvalidate = vi
    .spyOn(operationLogsStorageSizeQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  operationsInvalidate = vi
    .spyOn(operationsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  approvalsPeek = vi.spyOn(mcpPendingApprovalsQuery, 'peek').mockReturnValue(undefined);
  approvalsWrite = vi
    .spyOn(mcpPendingApprovalsQuery, 'write')
    .mockImplementation((() => {}) as never);
  approvalsInvalidate = vi
    .spyOn(mcpPendingApprovalsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
  mcpActivityListInvalidateAll = vi
    .spyOn(mcpActivityListQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  mcpActivityCountInvalidateAll = vi
    .spyOn(mcpActivityCountQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  mcpActivityGateCountInvalidateAll = vi
    .spyOn(mcpActivityGateCountQuery, 'invalidateAll')
    .mockImplementation(() => Promise.resolve());
  // Stubbed rather than driven: a module query's writes only reach roots that have BOUND it,
  // and nothing this root constructs ever opens an activity detail. What the handler decides is
  // the subject here; what the decision does to the pane belongs to the Logs modal's suite.
  activityDetailPeek = vi.spyOn(mcpActivityDetailQuery, 'peek').mockReturnValue(undefined);
  activityDetailReplace = vi
    .spyOn(mcpActivityDetailQuery, 'replace')
    .mockImplementation(() => undefined);
  mcpSettingsInvalidate = vi
    .spyOn(mcpSettingsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());

  root = createAppRoot({ ...fakes.deps, trpc: trpc.client });
  root.api.ensureServerPush();
});

afterEach(() => {
  root.dispose();
  vi.restoreAllMocks();
  // The feed is module state — rows one case pushed would be visible to the next.
  resetOperationsFeed();
});

describe('the getIndexes inverse bridge', () => {
  it('refreshes exactly the collection whose indexes changed', () => {
    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'indexes',
      database: 'shop',
      collection: 'orders'
    });

    // Positional key args, not the procedure's input object — the olas handle's shape.
    expect(indexesInvalidate).toHaveBeenCalledTimes(1);
    expect(indexesInvalidate).toHaveBeenCalledWith('c1', 'shop', 'orders');
  });

  it('leaves the index lists alone on the other tree pushes', () => {
    // A databases or collections listing and the whole-tree `:invalidate` refresh the tree, but
    // an index list can only change under its own listing's event.
    push('connectionTree:invalidate');
    push('providerCatalog:invalidate', { connectionId: 'c1', listing: 'databases' });
    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'collections',
      database: 'shop'
    });

    expect(indexesInvalidate).not.toHaveBeenCalled();
  });
});

describe('the PostgreSQL reads', () => {
  it('a PostgreSQL listing event re-reads the open listings, and no MongoDB read', () => {
    const listings = vi
      .spyOn(
        postgresqlListingQuery as unknown as { invalidateAll: () => Promise<void> },
        'invalidateAll'
      )
      .mockImplementation(() => Promise.resolve());
    const mongo = vi
      .spyOn(catalogListQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    push('providerCatalog:invalidate', {
      connectionId: 'pg',
      listing: 'postgresql',
      parentKey: 'root'
    });
    expect(listings).toHaveBeenCalledTimes(1);
    expect(mongo).not.toHaveBeenCalled();
  });

  it('2.1.0: a DDL push tells the sidebar to list the open levels again; a page push does not', () => {
    const seen: string[] = [];
    root.api.events.sqlCatalogDdl.on(({ connectionId }) => seen.push(connectionId));
    push('providerCatalog:invalidate', {
      connectionId: 'pg',
      listing: 'postgresql',
      parentKey: 'p'
    });
    expect(seen).toEqual([]);
    push('providerCatalog:invalidate', {
      connectionId: 'pg',
      listing: 'postgresql',
      parentKey: '',
      ddl: true
    });
    expect(seen).toEqual(['pg']);
  });

  it("a SQLite DDL's listing event re-reads the file's listing and the pins", () => {
    const listings = vi
      .spyOn(
        sqliteListingQuery as unknown as { invalidateAll: () => Promise<void> },
        'invalidateAll'
      )
      .mockImplementation(() => Promise.resolve());
    const pins = vi
      .spyOn(sqlPinsQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const postgresql = vi
      .spyOn(
        postgresqlListingQuery as unknown as { invalidateAll: () => Promise<void> },
        'invalidateAll'
      )
      .mockImplementation(() => Promise.resolve());
    push('providerCatalog:invalidate', { connectionId: 'lite', listing: 'sqlite', parentKey: '' });
    expect(listings).toHaveBeenCalledTimes(1);
    expect(pins).toHaveBeenCalledTimes(1);
    expect(postgresql).not.toHaveBeenCalled();
  });

  it('a Redis listing event re-reads the Redis tree, and no MongoDB index or pin', () => {
    const listings = vi
      .spyOn(
        redisListingQuery as unknown as { invalidateAll: () => Promise<void> },
        'invalidateAll'
      )
      .mockImplementation(() => Promise.resolve());
    const pins = vi
      .spyOn(sqlPinsQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const databases = vi
      .spyOn(
        cachedSqlDatabasesQuery as unknown as { invalidate: () => Promise<void> },
        'invalidate'
      )
      .mockImplementation(() => Promise.resolve());
    push('providerCatalog:invalidate', { connectionId: 'rd', listing: 'redis', parentKey: 'root' });
    expect(listings).toHaveBeenCalledTimes(1);
    // The AI Access picker reads the cache's Redis databases.
    expect(databases).toHaveBeenCalledTimes(1);
    expect(indexesInvalidate).not.toHaveBeenCalled();
    expect(pins).not.toHaveBeenCalled();
  });

  it("a PostgreSQL listing event and a profile edit re-read the pins' state", () => {
    vi.spyOn(
      postgresqlListingQuery as unknown as { invalidateAll: () => Promise<void> },
      'invalidateAll'
    ).mockImplementation(() => Promise.resolve());
    const pins = vi
      .spyOn(sqlPinsQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    push('providerCatalog:invalidate', {
      connectionId: 'pg',
      listing: 'postgresql',
      parentKey: 'p'
    });
    expect(pins).toHaveBeenCalledTimes(1);
    push('providerProfiles:invalidate');
    expect(pins).toHaveBeenCalledTimes(2);
  });

  it('a PostgreSQL pin event re-reads the pins and the pinned section', () => {
    const pins = vi
      .spyOn(sqlPinsQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const section = vi
      .spyOn(
        sidebarTreeQuery as unknown as { invalidate: (s: string) => Promise<void> },
        'invalidate'
      )
      .mockImplementation(() => Promise.resolve());
    push('providerPins:changed', { connectionId: 'pg' });
    expect(pins).toHaveBeenCalledTimes(1);
    expect(section.mock.calls).toEqual([['pinned']]);
  });

  it("a coverage event re-reads the palette's cached objects and databases only", () => {
    const objects = vi
      .spyOn(cachedSqlObjectsQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const databases = vi
      .spyOn(paletteDatabasesQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const pins = vi
      .spyOn(sqlPinsQuery as unknown as { invalidate: () => Promise<void> }, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    push('providerCatalog:coverage', { connectionId: 'pg' });
    expect(objects).toHaveBeenCalledTimes(1);
    // A tree options write sends this event, and it changes which databases the palette lists.
    expect(databases).toHaveBeenCalledTimes(1);
    expect(pins).not.toHaveBeenCalled();
  });
});

describe('the catalog reads', () => {
  const spy = <T extends object>(query: T, method: 'invalidate' | 'invalidateAll') =>
    vi
      .spyOn(query as unknown as Record<typeof method, () => Promise<void>>, method)
      .mockImplementation(() => Promise.resolve());

  it("a databases event refreshes that connection's list, its descriptions and the cached rows", () => {
    const list = spy(catalogListQuery, 'invalidate');
    const details = spy(catalogDescriptionsQuery, 'invalidate');
    const cached = spy(cachedResourcesQuery, 'invalidate');

    push('providerCatalog:invalidate', { connectionId: 'c1', listing: 'databases' });

    expect(list.mock.calls).toEqual([['c1', null]]);
    expect(details.mock.calls).toEqual([['c1', null]]);
    expect(cached).toHaveBeenCalledTimes(1);
  });

  it("a collections event refreshes that list, its descriptions, the connection's descriptions and the cached rows", () => {
    const list = spy(catalogListQuery, 'invalidate');
    const details = spy(catalogDescriptionsQuery, 'invalidate');
    const cached = spy(cachedResourcesQuery, 'invalidate');

    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'collections',
      database: 'shop'
    });

    expect(list.mock.calls).toEqual([['c1', 'shop']]);
    // The connection's descriptions carry each database's collection count.
    expect(details.mock.calls).toEqual([
      ['c1', 'shop'],
      ['c1', null]
    ]);
    expect(cached).toHaveBeenCalledTimes(1);
  });

  it("an indexes event refreshes the database's descriptions and that collection's indexes, and no list", () => {
    const list = spy(catalogListQuery, 'invalidate');
    const details = spy(catalogDescriptionsQuery, 'invalidate');
    const cached = spy(cachedResourcesQuery, 'invalidate');

    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'indexes',
      database: 'shop',
      collection: 'orders'
    });

    expect(details.mock.calls).toEqual([['c1', 'shop']]);
    expect(indexesInvalidate).toHaveBeenCalledWith('c1', 'shop', 'orders');
    expect(list).not.toHaveBeenCalled();
    expect(cached).not.toHaveBeenCalled();
  });

  it('a collections or indexes listing re-reads no profile (only a databases listing does)', () => {
    const tree = spy(profilesQuery, 'invalidate');

    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'collections',
      database: 'shop'
    });
    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'indexes',
      database: 'shop',
      collection: 'orders'
    });

    expect(tree).not.toHaveBeenCalled();
  });

  it('the whole-tree push refreshes every catalog entry and every stored schema', () => {
    const lists = spy(catalogListQuery, 'invalidateAll');
    const details = spy(catalogDescriptionsQuery, 'invalidateAll');
    const cached = spy(cachedResourcesQuery, 'invalidate');
    const schemas = spy(dbSchemasQuery, 'invalidateAll');

    push('connectionTree:invalidate');

    expect(lists).toHaveBeenCalledTimes(1);
    expect(details).toHaveBeenCalledTimes(1);
    expect(cached).toHaveBeenCalledTimes(1);
    // A schema write sends this push; the hover card and the palette read the fields there.
    expect(schemas).toHaveBeenCalledTimes(1);
  });

  it('a profile delete refreshes every catalog entry', () => {
    const lists = spy(catalogListQuery, 'invalidateAll');
    const details = spy(catalogDescriptionsQuery, 'invalidateAll');
    const cached = spy(cachedResourcesQuery, 'invalidate');

    push('providerProfiles:invalidate');

    expect(lists).toHaveBeenCalledTimes(1);
    expect(details).toHaveBeenCalledTimes(1);
    expect(cached).toHaveBeenCalledTimes(1);
  });
});

describe('the sidebarTree inverse bridge', () => {
  it('refreshes the pinned section on all three pinned-collection pushes', () => {
    // MCP is the only producer of these (`sidecar/mcp/tools/browsing/pinnedTools.ts`), and the
    // sidebar is their only reader — so this is the whole path by which pinning from an
    // agent shows up in the tree.
    push('pinnedCollections:added', { connectionId: 'c1', dbName: 'd', collectionName: 'u' });
    push('pinnedCollections:removed', { connectionId: 'c1', dbName: 'd', collectionName: 'u' });
    push('pinnedCollections:invalidate');

    expect(treeInvalidate.mock.calls).toEqual([['pinned'], ['pinned'], ['pinned']]);
    // `providerCatalog.listPins` is an olas query, so all three pushes ALSO invalidate its entry
    // directly (the second inverse bridge on this path). Without this the palette + Pin/Unpin gate
    // would go stale on an MCP pin.
    expect(pinnedInvalidate).toHaveBeenCalledTimes(3);
  });

  it('connectionTree:invalidate reads no profile', () => {
    const profiles = vi
      .spyOn(profilesQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const listInvalidate = vi
      .spyOn(providerProfilesListQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());

    push('connectionTree:invalidate');

    expect(profiles).not.toHaveBeenCalled();
    expect(listInvalidate).not.toHaveBeenCalled();
  });

  it('refreshes the profiles on a databases listing, which writes the server version', () => {
    const profiles = vi
      .spyOn(profilesQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());

    push('connectionStatus:changed');
    push('providerCatalog:invalidate', {
      connectionId: 'c1',
      listing: 'collections',
      database: 'd'
    });
    expect(profiles).not.toHaveBeenCalled();

    push('providerCatalog:invalidate', { connectionId: 'c1', listing: 'databases' });
    expect(profiles).toHaveBeenCalledTimes(1);
  });

  it('refreshes the favourites and the pins on a profile delete only', () => {
    // The one event a profile write sends; a delete marks it.
    const listInvalidate = vi
      .spyOn(providerProfilesListQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    const profiles = vi
      .spyOn(profilesQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());

    push('providerProfiles:invalidate');

    // A save: the profiles (whose read writes the summaries) and the connections section.
    expect(treeInvalidate.mock.calls).toEqual([['connections']]);
    expect(favInvalidate).not.toHaveBeenCalled();
    expect(pinnedInvalidate).not.toHaveBeenCalled();
    expect(profiles).toHaveBeenCalledTimes(1);

    push('providerProfiles:invalidate', { deleted: true });

    // The connections section too: the deleted profile's row leaves every window.
    expect(treeInvalidate.mock.calls).toEqual([
      ['connections'],
      ['connections'],
      ['favorites'],
      ['pinned']
    ]);
    expect(favInvalidate).toHaveBeenCalledTimes(1);
    expect(pinnedInvalidate).toHaveBeenCalledTimes(1);
    expect(profiles).toHaveBeenCalledTimes(2);
    expect(listInvalidate).not.toHaveBeenCalled();
  });

  it('refreshes the favourites section on all three favourite-query pushes', () => {
    push('favoriteQueries:added', { id: 'f1', type: 'query', name: 'x', code: 'y' });
    push('favoriteQueries:removed', { id: 'f1', tabIds: [] });
    push('favoriteQueries:invalidate');

    expect(treeInvalidate.mock.calls).toEqual([['favorites'], ['favorites'], ['favorites']]);
    expect(favInvalidate).toHaveBeenCalledTimes(3);
  });

  it('refreshes every section on a folder push', () => {
    // An MCP folder move changes two sections at once, so the push refreshes all of them.
    push('sidebarFolders:invalidate');

    expect(treeInvalidateAll).toHaveBeenCalledTimes(1);
    expect(treeInvalidate).not.toHaveBeenCalled();
  });

  it('leaves the tree alone on an unrelated push', () => {
    push('themes:invalidate');

    expect(treeInvalidate).not.toHaveBeenCalled();
    expect(treeInvalidateAll).not.toHaveBeenCalled();
  });
});

describe('the provider state push', () => {
  it("makes the connection's provider state read run again, as another window chose Explain", () => {
    const invalidate = vi
      .spyOn(providerStateQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    push('uiState:providerState', { connectionId: 'conn-pg' });

    expect(invalidate).toHaveBeenCalledWith('conn-pg');
    invalidate.mockRestore();
  });
});

describe('the keybinding overrides push', () => {
  it('makes the overrides read run again in every window', () => {
    const invalidate = vi
      .spyOn(getKeybindingOverridesQuery, 'invalidate')
      .mockImplementation(() => Promise.resolve());
    push('uiState:keybindingOverrides');

    expect(invalidate).toHaveBeenCalledTimes(1);
    invalidate.mockRestore();
  });
});

describe('the connection-status inverse bridge', () => {
  it('refreshes statuses when the sidecar reports a status change', () => {
    push('connectionStatus:changed');

    expect(statusesInvalidate).toHaveBeenCalledTimes(1);
  });

  it('refreshes statuses after a query finishes executing', () => {
    // A completed query means the pool was used, so a previously-offline connection may
    // now be online. The dot is the only place this is visible.
    push('tab:execute-complete', { tabId: 't1' });

    expect(statusesInvalidate).toHaveBeenCalledTimes(1);
  });

  it('leaves statuses alone on an unrelated push', () => {
    push('favoriteQueries:invalidate');

    expect(statusesInvalidate).not.toHaveBeenCalled();
  });
});

describe('the closed-tabs inverse bridge', () => {
  it('refreshes the palette recents when a tab is removed elsewhere', () => {
    // An MCP `close_tab` or another window never runs the renderer's own remove path, so
    // this is the only path.
    push('workspace:tab-removed', { tabId: 't1' });

    expect(closedTabsInvalidateAll).toHaveBeenCalledTimes(1);
  });

  it('refreshes the palette recents on a coarse workspace invalidate', () => {
    // The only event a restore broadcasts, hence the coarser site.
    push('workspace:invalidate');

    expect(closedTabsInvalidateAll).toHaveBeenCalledTimes(1);
  });

  it('refetches the olas-owned structure on a coarse workspace invalidate (2b-1b)', () => {
    // Delete this call and a layout change (split/detach/remove-panel) stops reaching the
    // structure until the next staleTime boundary — the silent class this file pins.
    push('workspace:invalidate');

    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
  });
});

describe('the tab-updated poisoning gate', () => {
  it('SKIPS the tab.get merge when the key holds no data — no poisoned entry', () => {
    // An MCP edit to a tab whose entry does not exist (never activated) or has not settled
    // (its first fetch is still in flight). `peek` answers `undefined` for BOTH, and both
    // must skip: writing into such a key binds `{ data: undefined, status: 'success' }`, and
    // the tab shows "Tab not found" on activation within `staleTime`.
    push('workspace:tab-updated', { tabId: 'bg', changes: { code: 'db.x.find()' } });

    expect(tabWrite).not.toHaveBeenCalled();
  });

  it('MERGES the tab.get body when the key holds data', () => {
    tabPeek.mockReturnValue({ id: 'warm', type: 'query' });
    push('workspace:tab-updated', { tabId: 'warm', changes: { code: 'db.x.find()' } });

    expect(tabWrite).toHaveBeenCalledTimes(1);
    expect(tabWrite.mock.calls[0]![0]).toBe('warm');
  });

  it('MERGES for a parked-but-still-cached tab (what the old proxy gate got wrong)', () => {
    // Asking the cache tells a released-and-gc'd entry from a released-but-still-cached one: inside
    // `gcTime` the entry still holds data, so the patch lands in the cached body and the resume
    // shows it.
    tabPeek.mockReturnValue({ id: 'parked', type: 'query' });
    push('workspace:tab-updated', { tabId: 'parked', changes: { code: 'db.x.find()' } });

    expect(tabWrite).toHaveBeenCalledTimes(1);
    expect(tabWrite.mock.calls[0]![0]).toBe('parked');
  });

  it('asks about the SAME tab id it writes (the gate cannot be read off another key)', () => {
    tabPeek.mockReturnValue({ id: 't9', type: 'query' });
    push('workspace:tab-updated', { tabId: 't9', changes: { code: 'x' } });

    expect(tabPeek).toHaveBeenCalledWith('t9');
    expect(tabWrite.mock.calls[0]![0]).toBe('t9');
  });

  it('patches the strip title into the structure when an external rename lands', () => {
    // `title` is a strip field in `tabMeta`; an external (MCP) rename patches the structure so the
    // tab strip reflects it. Gated on structure presence, which the cache answers
    // (`getShellQuery.peek()`).
    shellPeek.mockReturnValue({ tabMeta: { t1: { type: 'query', title: 'old' } } } as never);
    push('workspace:tab-updated', { tabId: 't1', changes: { title: 'renamed' } });

    expect(shellWrite).toHaveBeenCalled();
  });

  it('writes tab-activated onto getShell so the structure tracks the active tab', () => {
    // An activation from another window / MCP moves the strip's highlight and the suspend
    // driver's active-tab set. Red if this reverts to a dead `workspace.get` write.
    shellPeek.mockReturnValue({
      panels: { p1: { id: 'p1', tabIds: ['t1'], activeTabId: undefined } },
      activePanelId: 'p1'
    } as unknown as WorkspaceShell);
    push('workspace:tab-activated', { tabId: 't1', panelId: 'p1' });

    expect(shellWrite).toHaveBeenCalled();
    expect(shellInvalidateAll).not.toHaveBeenCalled();
  });

  it('falls back to a full refetch when the pushed panel is not in the structure', () => {
    // The presence branch the `peek` guard exists for: a panel this document has never
    // seen means the local structure is behind, and patching it would invent a panel.
    push('workspace:tab-activated', { tabId: 't1', panelId: 'unknown-panel' });

    expect(shellWrite).not.toHaveBeenCalled();
    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
  });
});

/**
 * Switch arms the rest of the file does not drive. Each is the silent class this file's header
 * names, and two of them have a BRANCH: a fast local patch, and a fallback for when the local copy
 * cannot support it.
 */
describe('the switch arms nothing was driving', () => {
  it('patches a reorder into the panel it names, leaving its sibling alone', () => {
    shellPeek.mockReturnValue({
      panels: {
        p1: { id: 'p1', tabIds: ['t1', 't2', 't3'], activeTabId: 't1' },
        p2: { id: 'p2', tabIds: ['t9'], activeTabId: 't9' }
      },
      activePanelId: 'p1'
    } as unknown as WorkspaceShell);

    push('workspace:tabs-reordered', { panelId: 'p1', tabIds: ['t3', 't1', 't2'] });

    expect(shellInvalidateAll).not.toHaveBeenCalled();
    expect(shellWrite).toHaveBeenCalledTimes(1);
    // `shellWrite` is a no-op spy, so the updater has to be run by hand to see its output —
    // asserting only that `write` was CALLED would pass with the updater returning `s`.
    const updater = shellWrite.mock.calls[0]?.[0] as (s: WorkspaceShell) => WorkspaceShell;
    const next = updater({
      panels: {
        p1: { id: 'p1', tabIds: ['t1', 't2', 't3'], activeTabId: 't1' },
        p2: { id: 'p2', tabIds: ['t9'], activeTabId: 't9' }
      },
      activePanelId: 'p1'
    } as unknown as WorkspaceShell);
    expect(next.panels['p1']?.tabIds).toEqual(['t3', 't1', 't2']);
    // The order arrives from the sidecar; the active tab is not part of a reorder.
    expect(next.panels['p1']?.activeTabId).toBe('t1');
    expect(next.panels['p2']?.tabIds).toEqual(['t9']);
  });

  it('falls back to a full refetch when the reordered panel is not in the structure', () => {
    // Same `peek` guard as `tab-activated`, and the same reason: patching a panel this
    // document has never seen would invent one out of the pushed tab ids.
    push('workspace:tabs-reordered', { panelId: 'unknown-panel', tabIds: ['t1'] });

    expect(shellWrite).not.toHaveBeenCalled();
    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
  });

  it('refreshes exactly the tab a keyed tab:invalidate names', () => {
    push('tab:invalidate', { tabId: 't7' });

    expect(tabInvalidate).toHaveBeenCalledWith('t7');
    // Keyed reaches one entry; `invalidateAll` reaches every entry (and every live root), which
    // turned 1 fetch into 23.
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });

  it('refreshes every tab body when tab:invalidate names none', () => {
    push('tab:invalidate');
    push('tab:invalidate', {});

    expect(tabInvalidateAll).toHaveBeenCalledTimes(2);
    expect(tabInvalidate).not.toHaveBeenCalled();
  });

  it('seeds a new tab body with the whole record the push carried', () => {
    // The seed is what makes a pushed tab cost zero `tab.get`
    // (`tests/clientIntegration/tabRecord.client.integration.test.ts` measures that end of it); this pins the call
    // shape.
    const tab = { id: 't1', type: 'query', title: 'Fresh', code: 'db.x.find()' };
    push('workspace:tab-added', { tab, panelId: 'p1' });

    expect(tabReplace).toHaveBeenCalledWith('t1', tab);
    // `replace`, not `write`: the sidecar built this record and hands it over WHOLE. This is a
    // call-shape assertion only. For a BRAND-NEW id the two behave the same, because there is no
    // outstanding `tab.get` for `replace`'s supersede to act on, so no behavioural test can tell
    // them apart.
    expect(tabWrite).not.toHaveBeenCalled();
  });

  it('refetches exactly the tab bodies a favourite removal unlinked', () => {
    // `favoriteId` is a body field the structure's `tabMeta` does not carry, so the sidecar names
    // the rows it cleared and only those bodies are refetched.
    push('favoriteQueries:removed', { id: 'fav-1', tabIds: ['t4', 't8'] });

    expect(tabInvalidate.mock.calls).toEqual([['t4'], ['t8']]);
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });

  it('touches no tab body when the removed favourite had none linked', () => {
    push('favoriteQueries:removed', { id: 'fav-1', tabIds: [] });

    expect(tabInvalidate).not.toHaveBeenCalled();
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });

  it('re-broadcasts MCP activity for the Footer badge, with the recorded row', () => {
    // The emit the Footer's dot rides, and the drawer feed's row: the payload is the whole recorded
    // entry.
    const seen: MCPActivityEntry[] = [];
    root.api.events.mcpActivity.on((entry) => seen.push(entry));

    const activity = anActivity();
    push('mcp:activity', { activity });

    expect(seen).toEqual([activity]);
  });

  /**
   * The detail read has no poll and the root's five-minute `staleTime`, and the broker RESOLVES
   * a `pending` row in place — so without this write the Logs modal's detail pane sat on the
   * pre-decision record, reading "waiting" beside a list row reading "approved in 12s".
   *
   * The write is asserted here and its EFFECT on the pane in the Logs modal's own suite, where
   * the query is really subscribed. A module query only reaches roots that have bound it, and
   * nothing in this root ever opens an activity detail.
   */
  it('writes the settled row into an open detail entry', () => {
    activityDetailPeek.mockReturnValue(anActivity({ outcome: 'pending' }));
    const settled = anActivity({
      outcome: 'success',
      approvalDecision: 'approved',
      approvalLatencyMs: 12_000
    });

    push('mcp:activity', { activity: settled });

    expect(activityDetailReplace).toHaveBeenCalledWith('act-1', settled);
  });

  /**
   * Peek-gated: `replace` BINDS an entry that does not exist, so writing unconditionally would
   * leave one cached record per tool call for rows nobody ever opened. An absent entry cannot be
   * stale, so there is nothing to fix.
   */
  it('binds no detail entry for a row nobody has opened', () => {
    activityDetailPeek.mockReturnValue(undefined);

    push('mcp:activity', { activity: anActivity({ id: 'act-unopened' }) });

    expect(activityDetailReplace).not.toHaveBeenCalled();
  });
});

/**
 * The seams the controller reaches through `ctx.deps`: the toast, the editor buffer and the window.
 */
describe('the deps seams the move created', () => {
  it('routes a server toast through the toast dep, by level', () => {
    push('toast:show', { message: 'export finished', level: 'success' });
    push('toast:show', { message: 'export failed', level: 'error' });
    push('toast:show', { message: 'heads up', level: 'anything-else' });
    push('toast:show', { message: 'check the database', level: 'warning' });

    expect(fakes.toasts).toEqual([
      { level: 'success', message: 'export finished', duration: undefined, source: undefined },
      { level: 'error', message: 'export failed', duration: undefined, source: undefined },
      // A level the app does not know is info.
      { level: 'info', message: 'heads up', duration: undefined, source: undefined },
      { level: 'warning', message: 'check the database', duration: undefined, source: undefined }
    ]);
  });

  it('carries the toast source through, and only when it is the AI', () => {
    push('toast:show', { message: 'an AI said so', level: 'info', source: 'mcp' });
    // `'user'` is what the absence of a source already means, so it stays unmarked rather than
    // being threaded as a value the toast would have to know to ignore.
    push('toast:show', { message: 'you did this', level: 'info', source: 'user' });

    expect(fakes.toasts.map((call) => call.source)).toEqual(['mcp', undefined]);
  });

  it('a toast that persists has no timer: duration 0', () => {
    push('toast:show', { message: 'lines to fix', level: 'info', persist: true });
    push('toast:show', { message: 'plain', level: 'info' });

    expect(fakes.toasts.map((call) => call.duration)).toEqual([0, undefined]);
  });

  it('clears both editor buffers for a tab closed anywhere', () => {
    // A tab closed by MCP or another window must not leave its code and builder/code mode
    // behind for whatever reuses the id.
    push('workspace:tab-removed', { tabId: 't1', panelId: 'p1' });

    expect(fakes.editorBuffer.cleared).toEqual(['t1']);
  });

  /**
   * `WorkspaceModel.removeTab` broadcasts the coarse `workspace:invalidate` when the panel empties,
   * and `workspace:tab-removed` otherwise. Only the granular payload carries a `tabId`, which the
   * clear needs, so without this case the last tab in a panel would leave its code and editor mode
   * in the in-memory stores until the window reloaded.
   */
  it('clears them for the last tab in a panel too, which arrives as an invalidate', () => {
    push('workspace:invalidate', { closedTabId: 't9' });

    expect(fakes.editorBuffer.cleared).toEqual(['t9']);
  });

  it('clears nothing for the invalidations that are not a close', () => {
    // Every other emitter — a split, a detach, a restore, an MCP panel write — sends no id.
    push('workspace:invalidate');

    expect(fakes.editorBuffer.cleared).toEqual([]);
    expect(tabInvalidate).not.toHaveBeenCalled();
  });

  it('reads the record of a reattached tab again', () => {
    // The tab was saved in its detached window; this window may hold its record from before.
    push('workspace:invalidate', { reattachedTabId: 't4' });

    expect(tabInvalidate).toHaveBeenCalledWith('t4');
    expect(fakes.editorBuffer.cleared).toEqual([]);
  });

  it('hands window bounds to the platform dep', () => {
    push('window:set-bounds', { windowId: 'main', x: 10, y: 20, width: 800, height: 600 });

    expect(fakes.platform.windowBounds).toEqual([
      { windowId: 'main', x: 10, y: 20, width: 800, height: 600 }
    ]);
  });
});

/**
 * The emission half: six pushes exist only to re-broadcast on the app's own bus. The bus is REAL
 * here (the root's `createAppEvents()`), so these assert that the payload actually arrives.
 */
describe('the events the stream re-broadcasts', () => {
  it('emits navigation and sidebar commands with their payloads', () => {
    const seen: unknown[] = [];
    root.api.events.navigateToCollection.on((p) => seen.push(['collection', p]));
    root.api.events.navigateToDatabase.on((p) => seen.push(['database', p]));
    root.api.events.navigateToConnection.on((p) => seen.push(['connection', p]));
    root.api.events.sidebarExpand.on((p) => seen.push(['expand', p]));
    root.api.events.sidebarToggle.on(() => seen.push(['toggle']));

    push('navigate-to-collection', {
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'orders'
    });
    push('navigate-to-database', { connectionId: 'c1', dbName: 'shop' });
    push('navigate-to-connection', { connectionId: 'c1' });
    push('sidebar:expand', { connectionId: 'c1', dbName: 'shop' });
    push('sidebar:toggle');

    expect(seen).toEqual([
      ['collection', { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' }],
      ['database', { connectionId: 'c1', dbName: 'shop' }],
      ['connection', { connectionId: 'c1' }],
      ['expand', { connectionId: 'c1', dbName: 'shop' }],
      ['toggle']
    ]);
  });

  it('emits the execute pair around a query, with the operation id on the start', () => {
    // The tab strip's spinner rides this pair, and the result viewer's executing state
    // rides the cache write beside it.
    const seen: unknown[] = [];
    root.api.events.queryExecuteStart.on((p) => seen.push(['start', p]));
    root.api.events.queryExecuteComplete.on((p) => seen.push(['complete', p]));

    push('tab:execute-start', { tabId: 't1', operationId: 'op1', tab: { id: 't1' } });
    push('tab:execute-complete', { tabId: 't1', tab: { id: 't1' } });

    expect(seen).toEqual([
      ['start', { tabId: 't1', operationId: 'op1' }],
      ['complete', { tabId: 't1' }]
    ]);
    // Both write the sidecar's authoritative record rather than invalidating.
    expect(tabReplace.mock.calls.map((c) => c[0])).toEqual(['t1', 't1']);
  });

  it('passes the operation id of the run that wrote the tab to the complete', () => {
    const seen: unknown[] = [];
    root.api.events.queryExecuteComplete.on((p) => seen.push(p));

    push('tab:execute-complete', { tabId: 't1', operationId: 'op7', tab: { id: 't1' } });

    expect(seen).toEqual([{ tabId: 't1', operationId: 'op7' }]);
  });

  it('passes a PostgreSQL write and a grid apply to the grid drafts', () => {
    const seen: unknown[] = [];
    root.api.events.providerDataChanged.on((p) => seen.push(['data', p]));
    root.api.events.providerMutationComplete.on((p) => seen.push(['apply', p]));

    push('providerData:changed', { connectionId: 'pg1', database: 'shop', operationId: 'w1' });
    push('providerMutations:complete', {
      operationId: 'a1',
      tabId: 't1',
      snapshotId: 's1',
      outcome: 'committed'
    });

    expect(seen).toEqual([
      ['data', { connectionId: 'pg1', database: 'shop', operationId: 'w1' }],
      ['apply', { operationId: 'a1', tabId: 't1', snapshotId: 's1', outcome: 'committed' }]
    ]);
  });

  it('invalidates instead of writing when an execute event ships no tab', () => {
    // Forward-compat with a sidecar that does not carry the record: without this the
    // result viewer stays pinned at executing:true.
    push('tab:execute-start', { tabId: 't1', operationId: 'op1' });
    push('tab:execute-complete', { tabId: 't1' });

    expect(tabWrite).not.toHaveBeenCalled();
    expect(tabReplace).not.toHaveBeenCalled();
    // Both key args, so invalidating the wrong tab fails too. Asserting only that the BROADCAST did
    // not fire would pass with `tabGetQuery.invalidate(tabId)` deleted from both branches.
    expect(tabInvalidate.mock.calls).toEqual([['t1'], ['t1']]);
    expect(tabInvalidateAll).not.toHaveBeenCalled();
  });

  it('emits the sidebar visibility commands the stream can drive', () => {
    // `:expand` and `:toggle` are covered above. Each of these is one line in the switch, where a
    // deleted `return` merges two arms unnoticed.
    const seen: unknown[] = [];
    root.api.events.sidebarCollapse.on((p) => seen.push(['collapse', p]));
    root.api.events.sidebarShow.on(() => seen.push(['show']));
    root.api.events.sidebarHide.on(() => seen.push(['hide']));
    root.api.events.sidebarToggle.on(() => seen.push(['toggle']));

    push('sidebar:collapse', { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' });
    push('sidebar:show');
    push('sidebar:hide');

    // `toggle` is in the listener list precisely to catch a fallthrough: `:show` and `:hide`
    // sit either side of it in the switch, so a missing `return` shows up as an extra entry.
    expect(seen).toEqual([
      ['collapse', { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' }],
      ['show'],
      ['hide']
    ]);
  });
});

describe('the subscription lifecycle', () => {
  it('subscribes once when the root attaches it, and unsubscribes on dispose', () => {
    // `beforeEach` attached one. A leaked subscription would double-handle every push —
    // two toasts per event, two invalidations per change.
    expect(trpc.subscription.subscribes).toBe(1);
    expect(trpc.subscription.unsubscribes).toBe(0);

    root.dispose();
    expect(trpc.subscription.unsubscribes).toBe(1);
  });

  it('attaches at most one listener however many times ensure is called', () => {
    // `attachOnce` is idempotent by construction, and both mount points call it in an
    // effect — a StrictMode double-mount must not open a second stream.
    root.api.ensureServerPush();
    root.api.ensureServerPush();

    expect(trpc.subscription.subscribes).toBe(1);
  });

  it('reconciles the two caches that can go stale mid-execution on a (re)connect', () => {
    // There is no replay buffer, so anything broadcast while the stream was down is lost.
    // `onStarted` refetches the structure and every tab body — the two that can shift while a
    // query is running — plus the operation list, whose feed missed every `operation:*` push in
    // the meantime.
    trpc.subscription.onStarted?.();

    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
    expect(tabInvalidateAll).toHaveBeenCalledTimes(1);
    expect(operationsInvalidate).toHaveBeenCalledTimes(1);
    // The approval queue is the fourth, and the one with a user-visible failure mode either way:
    // a card that never appeared for a blocked AI client, or a dead card whose click the broker
    // answers `applied: false` — silently, by design.
    expect(approvalsInvalidate).toHaveBeenCalledTimes(1);
  });
});

describe('the operation-log clear (the MCP `activity_clear` push)', () => {
  it('refreshes the list, the total and the storage figure', () => {
    // All three are on screen together in `LogsModal`, and the clear is the one moment they are
    // guaranteed to disagree: the list emptied while the pager still said "1 of 240" and the
    // badge still showed the old megabytes, until the 5s/10s polls happened to catch up.
    push('operationLogs:invalidate');

    expect(logsListInvalidateAll).toHaveBeenCalledTimes(1);
    expect(logsCountInvalidateAll).toHaveBeenCalledTimes(1);
    expect(logsFacetsInvalidateAll).toHaveBeenCalledTimes(1);
    expect(logsStorageInvalidate).toHaveBeenCalledTimes(1);
  });

  it('leaves them alone on a push that is about something else', () => {
    push('themes:invalidate');
    push('connectionTree:invalidate');

    expect(logsListInvalidateAll).not.toHaveBeenCalled();
    expect(logsCountInvalidateAll).not.toHaveBeenCalled();
    expect(logsFacetsInvalidateAll).not.toHaveBeenCalled();
    expect(logsStorageInvalidate).not.toHaveBeenCalled();
  });
});

describe('the operation lifecycle pushes (the Footer feed)', () => {
  /**
   * Stamped a minute in the past so every row is past the feed's 500ms display gate on
   * arrival — the gate itself is `operationsFeed.client.test.ts`'s subject, and this file is
   * about whether the four pushes reach the merge at all.
   */
  const anOperation = (over: Partial<OperationInfo> = {}): OperationInfo => ({
    id: 'op-1',
    kind: 'export',
    status: 'running',
    progress: 10,
    title: 'Export orders',
    progressDescription: 'Writing rows…',
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    connectionId: 'c1',
    cancellable: true,
    ...over
  });

  it('materializes a started operation in the feed', () => {
    push('operation:started', { operation: anOperation() });

    expect(operationsMap.value.get('op-1')?.info.title).toBe('Export orders');
    expect(operationsMap.value.get('op-1')?.displayed).toBe(true);
  });

  it('applies progress updates', () => {
    push('operation:started', { operation: anOperation() });
    push('operation:updated', { operation: anOperation({ progress: 80 }) });

    expect(operationsMap.value.get('op-1')?.info.progress).toBe(80);
  });

  it('keeps a settled operation with its verdict', () => {
    push('operation:started', { operation: anOperation() });
    push('operation:settled', { operation: anOperation({ status: 'failed', progress: 30 }) });

    expect(operationsMap.value.get('op-1')?.info.status).toBe('failed');
  });

  it('drops the row when the registry evicts it', () => {
    push('operation:started', { operation: anOperation() });
    push('operation:removed', { operationId: 'op-1' });

    expect(operationsMap.value.size).toBe(0);
  });

  it('does not invalidate the poll per push — only the reconnect does', () => {
    // A push already carries the whole `OperationInfo`; refetching on each one would turn
    // a progress stream into a request storm.
    push('operation:started', { operation: anOperation() });
    push('operation:updated', { operation: anOperation({ progress: 50 }) });
    push('operation:settled', { operation: anOperation({ status: 'completed' }) });
    push('operation:removed', { operationId: 'op-1' });

    expect(operationsInvalidate).not.toHaveBeenCalled();
  });
});

/**
 * The approval queue's push half. All three events carry the FULL summary, so every handler is
 * an upsert-or-remove by id rather than a patch — an SSE reconnect can deliver a later
 * transition first, and `-resolved` fires again on every step of a deferred run.
 *
 * Two things here can only be got wrong silently, which is why each has its own case: writing
 * into a queue that holds no data (a `{data: undefined, status:'success'}` entry hides every card
 * until the 15s poll), and announcing the same settle three times (the review banner's timeout
 * note would come back on a tab the user already dealt with).
 */
describe('the MCP approval queue', () => {
  it('appends a requested approval to the cached queue', () => {
    approvalsPeek.mockReturnValue([]);
    const approval = anApproval();

    push('mcp:approval-requested', { approval });

    expect(approvalsInvalidate).not.toHaveBeenCalled();
    expect(approvalsWrite).toHaveBeenCalledTimes(1);
    const updater = approvalsWrite.mock.calls[0]?.[0] as (
      prev: MCPApprovalSummary[] | undefined
    ) => MCPApprovalSummary[];
    expect(updater([])).toEqual([approval]);
  });

  it('invalidates instead of writing when the queue holds no data (the poisoning gate)', () => {
    // `peek` answers `undefined` for "never fetched" AND "first fetch in flight". Writing into
    // either binds a loaded-and-empty queue, which reads as "no approvals" — the exact opposite
    // of what just happened.
    push('mcp:approval-requested', { approval: anApproval() });

    expect(approvalsWrite).not.toHaveBeenCalled();
    expect(approvalsInvalidate).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate a re-delivered request, and does not restart its countdown', () => {
    const approval = anApproval();
    approvalsPeek.mockReturnValue([approval]);

    push('mcp:approval-requested', { approval: { ...approval, holdUntil: 99_000 } });

    const updater = approvalsWrite.mock.calls[0]?.[0] as (
      prev: MCPApprovalSummary[] | undefined
    ) => MCPApprovalSummary[];
    // The same array back — the stored row keeps its original `holdUntil`.
    expect(updater([approval])).toEqual([approval]);
  });

  it('announces each request on the bus for the live-region announcer', () => {
    const seen: unknown[] = [];
    root.api.events.mcpApprovalRequested.on((p) => seen.push(p));
    approvalsPeek.mockReturnValue([]);

    push('mcp:approval-requested', { approval: anApproval() });

    expect(seen).toEqual([
      { approvalId: 'ap-1', risk: 'destructive', summary: 'Clone database shop' }
    ]);
  });

  it.each<{ status: MCPApprovalStatus; outcome: string }>([
    { status: 'approved', outcome: 'approved' },
    // The deferred thunk's own lifecycle: the user's decision already happened, so all three
    // report `approved`. Mapping them to anything else tells the banner a second story.
    { status: 'executing', outcome: 'approved' },
    { status: 'completed', outcome: 'approved' },
    { status: 'failed', outcome: 'approved' },
    { status: 'rejected', outcome: 'rejected' }
  ])('removes a $status approval and settles it as $outcome', ({ status, outcome }) => {
    const approval = anApproval();
    approvalsPeek.mockReturnValue([approval]);
    const seen: unknown[] = [];
    root.api.events.mcpApprovalSettled.on((p) => seen.push(p));

    push('mcp:approval-resolved', { approval: { ...approval, status } });

    const updater = approvalsWrite.mock.calls[0]?.[0] as (
      prev: MCPApprovalSummary[] | undefined
    ) => MCPApprovalSummary[];
    expect(updater([approval])).toEqual([]);
    expect(seen).toEqual([{ approvalId: 'ap-1', outcome }]);
  });

  it('settles ONCE across the multi-fire of a deferred run', () => {
    // approved -> executing -> completed, each re-broadcast with the full summary. Only the first
    // finds the row in the queue; the other two must change nothing and say nothing.
    const approval = anApproval();
    approvalsPeek.mockReturnValueOnce([approval]).mockReturnValue([]);
    const seen: unknown[] = [];
    root.api.events.mcpApprovalSettled.on((p) => seen.push(p));

    push('mcp:approval-resolved', { approval: { ...approval, status: 'approved' } });
    push('mcp:approval-resolved', { approval: { ...approval, status: 'executing' } });
    push('mcp:approval-resolved', { approval: { ...approval, status: 'completed' } });

    expect(approvalsWrite).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);
  });

  it('carries the tabId of an expired query approval, for the review banner', () => {
    const approval = anApproval({ kind: 'query', toolName: 'query_execute', tabId: 't1' });
    approvalsPeek.mockReturnValue([approval]);
    const seen: unknown[] = [];
    root.api.events.mcpApprovalSettled.on((p) => seen.push(p));

    push('mcp:approval-expired', { approval: { ...approval, status: 'expired' } });

    expect(seen).toEqual([{ approvalId: 'ap-1', outcome: 'expired', tabId: 't1' }]);
  });

  /** Who declined it: the review banner's note says so. */
  it('carries who declined a query approval', () => {
    const approval = anApproval({ kind: 'query', toolName: 'query_execute', tabId: 't1' });
    approvalsPeek.mockReturnValue([approval]);
    const seen: unknown[] = [];
    root.api.events.mcpApprovalSettled.on((p) => seen.push(p));

    push('mcp:approval-resolved', {
      approval: { ...approval, status: 'rejected', decidedBy: 'system' }
    });

    expect(seen).toEqual([
      { approvalId: 'ap-1', outcome: 'rejected', tabId: 't1', decidedBy: 'system' }
    ]);
  });

  it('leaves a still-pending payload in the queue', () => {
    // Defensive: the contract says these events are post-pending. A `pending` one would mean the
    // approval is still waiting, and dropping it would lose the card.
    const approval = anApproval();
    approvalsPeek.mockReturnValue([approval]);

    push('mcp:approval-resolved', { approval });

    expect(approvalsWrite).not.toHaveBeenCalled();
  });

  it('reconciles instead of guessing when the queue is not cached', () => {
    const seen: unknown[] = [];
    root.api.events.mcpApprovalSettled.on((p) => seen.push(p));

    push('mcp:approval-resolved', { approval: anApproval({ status: 'rejected' }) });

    expect(approvalsWrite).not.toHaveBeenCalled();
    expect(approvalsInvalidate).toHaveBeenCalledTimes(1);
    // Nothing cached means no answer to "was this one still waiting?", so no announcement — a
    // settle emitted for a row that left the queue an hour ago is a lie the banner would act on.
    expect(seen).toEqual([]);
  });

  it('leaves the queue alone on an unrelated push', () => {
    push('themes:invalidate');
    push('mcp:sessions-changed');

    expect(approvalsWrite).not.toHaveBeenCalled();
    expect(approvalsInvalidate).not.toHaveBeenCalled();
  });
});

describe('the AI activity trail', () => {
  it('refreshes both list-ish reads on a recorded row', () => {
    // Keyed by the whole filter object, so an upsert would have to re-run the server's filter and
    // ordering per cached page — and the total beside the list would still be wrong.
    push('mcp:activity', { activity: anActivity() });

    expect(mcpActivityListInvalidateAll).toHaveBeenCalledTimes(1);
    expect(mcpActivityCountInvalidateAll).toHaveBeenCalledTimes(1);
  });

  /**
   * The one that has no fallback. The other two poll; the gate does not, so a push this handler
   * forgets is a switcher that never appears until the modal is reopened — for exactly the user
   * whose first assistant call it is.
   */
  it('refreshes the switcher gate too, which nothing else would', () => {
    push('mcp:activity', { activity: anActivity() });

    expect(mcpActivityGateCountInvalidateAll).toHaveBeenCalledTimes(1);
  });

  it('refreshes the settings read when a client connects or disconnects', () => {
    // `activeSessions` is a field ON the settings record, so this push is its only server-side
    // invalidator — without it the drawer's session chip is stuck at whatever the 10s poll saw.
    push('mcp:sessions-changed');

    expect(mcpSettingsInvalidate).toHaveBeenCalledTimes(1);
  });

  it('leaves all four alone on an unrelated push', () => {
    push('operationLogs:invalidate');

    expect(mcpActivityListInvalidateAll).not.toHaveBeenCalled();
    expect(mcpActivityCountInvalidateAll).not.toHaveBeenCalled();
    expect(mcpActivityGateCountInvalidateAll).not.toHaveBeenCalled();
    expect(mcpSettingsInvalidate).not.toHaveBeenCalled();
  });
});

describe('a tab another window opened', () => {
  const aShell = () =>
    ({
      panels: { p1: { id: 'p1', tabIds: [], activeTabId: undefined } },
      tabMeta: {},
      activePanelId: 'p1'
    }) as unknown as WorkspaceShell;

  it('the main window marks a tab the push says to run on open', () => {
    shellPeek.mockReturnValue(aShell());
    push('workspace:tab-added', {
      tab: { id: 'auto-1', type: 'query', title: 'Q' },
      panelId: 'p1',
      source: 'user',
      autorun: true
    });
    expect(consumeFreshTab('auto-1')).toBe(true);
  });

  it('marks no tab with no autorun, nor an assistant tab, nor in a detached window', () => {
    shellPeek.mockReturnValue(aShell());
    push('workspace:tab-added', { tab: { id: 'plain', type: 'query', title: 'Q' }, panelId: 'p1' });
    push('workspace:tab-added', {
      tab: { id: 'mcp', type: 'query', title: 'Q' },
      panelId: 'p1',
      source: 'mcp',
      autorun: true
    });
    applyWorkspaceEvent(
      'workspace:tab-added',
      { tab: { id: 'elsewhere', type: 'query', title: 'Q' }, panelId: 'p1', autorun: true },
      fakes.deps.editorBuffer as never,
      trpc.client,
      false
    );
    // A provider tab's push has no source: its own origin says an assistant opened it.
    push('workspace:tab-added', {
      tab: { id: 'mcp-draft', type: 'provider-query', title: 'Q', origin: 'mcp' },
      panelId: 'p1',
      autorun: true
    });
    expect(consumeFreshTab('mcp-draft')).toBe(false);
    expect(consumeFreshTab('plain')).toBe(false);
    expect(consumeFreshTab('mcp')).toBe(false);
    expect(consumeFreshTab('elsewhere')).toBe(false);
  });
});

describe('a tab opened in the background', () => {
  const twoPanels = () =>
    ({
      panels: {
        p1: { id: 'p1', tabIds: ['q1'], activeTabId: 'q1' },
        p2: { id: 'p2', tabIds: ['q2'], activeTabId: 'q2' }
      },
      tabMeta: {},
      activePanelId: 'p2'
    }) as unknown as WorkspaceShell;

  it('joins its panel and moves neither the active tab nor the active panel', () => {
    shellPeek.mockReturnValue(twoPanels());
    push('workspace:tab-added', {
      tab: { id: 'map', type: 'database-map', title: 'Map' },
      panelId: 'p1',
      background: true
    });
    const updater = shellWrite.mock.calls[0]?.[0] as (s: WorkspaceShell) => WorkspaceShell;
    const next = updater(twoPanels());
    expect(next.panels['p1']).toMatchObject({ tabIds: ['q1', 'map'], activeTabId: 'q1' });
    expect(next.activePanelId).toBe('p2');
  });

  it('a tab with no background flag is focused, as before', () => {
    shellPeek.mockReturnValue(twoPanels());
    push('workspace:tab-added', {
      tab: { id: 'map', type: 'database-map', title: 'Map' },
      panelId: 'p1'
    });
    const updater = shellWrite.mock.calls[0]?.[0] as (s: WorkspaceShell) => WorkspaceShell;
    const next = updater(twoPanels());
    expect(next.panels['p1']?.activeTabId).toBe('map');
    expect(next.activePanelId).toBe('p1');
  });
});

describe('tab origin (the strip AI badge)', () => {
  const aShell = () =>
    ({
      panels: { p1: { id: 'p1', tabIds: [], activeTabId: undefined } },
      tabMeta: {},
      activePanelId: 'p1'
    }) as unknown as WorkspaceShell;

  it('carries an MCP tab origin into the structure metadata', () => {
    // The sidecar persists `origin` in the tab blob and the shell projection reads it back, so
    // this only decides whether the badge appears NOW or after the next `getShell`. Dropping it
    // is invisible until someone notices the badge arriving a beat late.
    shellPeek.mockReturnValue(aShell());
    const tab = { id: 't1', type: 'query', title: 'MCP Query (Review)', origin: 'mcp' };

    push('workspace:tab-added', { tab, panelId: 'p1', source: 'mcp' });

    const updater = shellWrite.mock.calls[0]?.[0] as (s: WorkspaceShell) => WorkspaceShell;
    expect(updater(aShell()).tabMeta['t1']?.origin).toBe('mcp');
  });

  it('leaves it undefined for an ordinary tab', () => {
    shellPeek.mockReturnValue(aShell());

    push('workspace:tab-added', {
      tab: { id: 't2', type: 'query', title: 'Query' },
      panelId: 'p1'
    });

    const updater = shellWrite.mock.calls[0]?.[0] as (s: WorkspaceShell) => WorkspaceShell;
    expect(updater(aShell()).tabMeta['t2']?.origin).toBeUndefined();
  });
});

describe("a key browser tab's first action (redisBrowser:intent)", () => {
  const goTo = { kind: 'goTo', key: 'YQ==' } as const;

  it('the main window marks a tab the sidecar names in no detached window, and keeps it for its controller', () => {
    // No tab controller exists yet: the mark waits until one takes it.
    push('redisBrowser:intent', { tabId: 'kt', intent: goTo, windowId: null });
    expect(takeRedisIntent('kt')).toEqual(goTo);
    push('redisBrowser:intent', { tabId: 'kt', intent: { kind: 'scan' }, windowId: 'w-7' });
    expect(takeRedisIntent('kt')).toBeUndefined();
  });

  it('the sidecar names the window, not a stale shell: a reattach and a detach with the refetch pending', () => {
    // A reattach: the shell still names the old detached window, the sidecar the main one.
    shellPeek.mockReturnValue({
      windows: [
        { type: 'main', id: 'main' },
        { type: 'detached', id: 'w-7', tabId: 'kt' }
      ]
    });
    push('redisBrowser:intent', { tabId: 'kt', intent: goTo, windowId: null });
    expect(takeRedisIntent('kt')).toEqual(goTo);
    // A detach: the shell still has the tab in the main window, the sidecar the new window.
    shellPeek.mockReturnValue({ windows: [{ type: 'main', id: 'main' }] });
    push('redisBrowser:intent', { tabId: 'kt', intent: goTo, windowId: 'w-8' });
    expect(takeRedisIntent('kt')).toBeUndefined();
    // No shell yet: the main window marks only what the sidecar gives it.
    shellPeek.mockReturnValue(undefined);
    push('redisBrowser:intent', { tabId: 'kt', intent: goTo, windowId: 'w-8' });
    expect(takeRedisIntent('kt')).toBeUndefined();
  });

  it('a detached window marks its own tab only, when the sidecar names a detached window', () => {
    root.dispose();
    root = createAppRoot({ ...fakes.deps, detachedTabId: 'kt', trpc: trpc.client });
    root.api.ensureServerPush();
    push('redisBrowser:intent', { tabId: 'other', intent: goTo, windowId: 'w-9' });
    expect(takeRedisIntent('other')).toBeUndefined();
    // The tab was reattached before the intent: this window no longer shows it.
    push('redisBrowser:intent', { tabId: 'kt', intent: goTo, windowId: null });
    expect(takeRedisIntent('kt')).toBeUndefined();
    push('redisBrowser:intent', { tabId: 'kt', intent: goTo, windowId: 'w-7' });
    expect(takeRedisIntent('kt')).toEqual(goTo);
  });
});
