/**
 * Controller tests on the olas harness: the fakes are a plain object, with no `vi.mock` of the
 * tRPC proxy or of hooks.
 *
 * The two `tab` queries are **real** (`data/queries/tab.ts`), so the constants the palette sends
 * are observable, and the late-data cases below are expressible at all.
 *
 * Two mechanics: the first fetch is issued **synchronously** when the subscription binds at
 * construction, so the fakes must exist before `mount()`, and `flush()` (a zero-length timer
 * advance) is what lets it resolve. Nothing here polls.
 *
 * `createTestController` does not apply the root's `defaultQueryOptions`, so `retry` and
 * `staleTime` differ from the app. Neither is asserted on.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { sqlPinsQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { cachedResourcesQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { cachedSqlObjectsQuery } from '@renderer/data/queries/catalog/sqlCachedObjects';
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { rowActions } from '@renderer/features/commandPalette/commandPalette.actions';
import { commandPaletteController } from '@renderer/features/commandPalette/commandPalette.controller';
import { getResultSubtitle } from '@renderer/features/commandPalette/commandPalette.helpers';
import type {
  ConnectionTreeNode,
  FavoriteQueryRow,
  PaletteActionId,
  PaletteCandidate,
  PinnedCollectionRow
} from '@renderer/features/commandPalette/commandPalette.types';
import { formatChord } from '@renderer/keybindings/chord';
import type { CommandId } from '@renderer/keybindings/types';
import { createAppEvents } from '@renderer/platform/events';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import { flushNow, resetRollup } from '@renderer/utils/telemetryRollup';
import { fakeCatalogRoutes, profilesFrom } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { asKind, fieldOf, rowsOf } from '@tests/helpers/client/paletteRows';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedResourcesFrom } from '../../../../../.storybook/fixtures/catalogFromTree';

/**
 * The palette runs its navigation itself. The spy stands in for `navigateTo`, so a case sees which
 * row was chosen with which verb; `offersRow` stays real.
 */
const navigation = vi.hoisted(() => ({ spy: vi.fn(), env: null as unknown }));
vi.mock('@renderer/features/commandPalette/commandPalette.navigate', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@renderer/features/commandPalette/commandPalette.navigate')
  >()),
  // The env is kept, so a case can run the real navigation through the spy.
  navigateTo: (env: unknown, result: unknown, action: unknown) => {
    navigation.env = env;
    return navigation.spy(result, action);
  }
}));

/** Every telemetry event the renderer sends, in order. */
const telemetry = vi.hoisted(() => ({ sent: [] as Array<[string, unknown]> }));
vi.mock('@renderer/utils/telemetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/utils/telemetry')>()),
  trackEvent: (event: string, properties: unknown) => telemetry.sent.push([event, properties])
}));

/** A new query tab formats its code first. Identity formatting keeps Prettier out of the run. */
vi.mock('@renderer/editor/formatCode', () => ({
  formatCode: async (code: string) => code
}));

const CONNECTIONS = [
  {
    id: 'c1',
    name: 'Local',
    color: '#22c55e',
    databases: [
      {
        name: 'shop',
        collections: [{ name: 'users' }, { name: 'orders' }, { name: 'products' }]
      },
      { name: 'analytics', collections: [{ name: 'events' }] }
    ]
  }
] as unknown as ConnectionTreeNode[];

const PINNED = [
  { connectionId: 'c1', dbName: 'shop', collectionName: 'users' }
] as unknown as PinnedCollectionRow[];

const FAVORITES = [
  {
    id: 'f1',
    name: 'Active Users',
    code: 'db.users.find({ active: true })',
    type: 'query',
    connectionId: 'c1',
    dbName: 'shop'
  },
  {
    id: 'f2',
    name: 'Revenue Report',
    code: 'db.orders.aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }])',
    type: 'query',
    connectionId: 'c1',
    dbName: 'shop'
  }
] as unknown as FavoriteQueryRow[];

const CLOSED_TABS = [
  {
    id: 'ct1',
    type: 'query',
    title: 'old report',
    data: { connectionId: 'c1', dbName: 'shop' },
    code: 'db.products.find({ legacy: true })',
    closedAt: new Date('2026-01-01')
  }
];

const OPEN_TABS = [
  {
    id: 'ot1',
    type: 'query',
    title: 'users dashboard',
    data: { connectionId: 'c1', dbName: 'shop' },
    code: 'db.users.find({})',
    closedAt: null,
    createdAt: new Date('2026-01-02')
  },
  {
    id: 'ot2',
    type: 'markdown',
    title: 'release notes',
    data: {},
    code: null,
    closedAt: null,
    createdAt: new Date('2026-01-02')
  }
];

interface MountOptions {
  openTabs?: typeof OPEN_TABS;
  closedTabs?: typeof CLOSED_TABS;
  /** `undefined` models "not resolved yet". */
  connections?: ConnectionTreeNode[] | undefined;
  pinned?: PinnedCollectionRow[];
  favorites?: FavoriteQueryRow[];
  onNavigate?: (result: PaletteCandidate, action: PaletteActionId) => void;
  /** What `deps.keybindings.registeredCommands()` answers — i.e. which surfaces are mounted. */
  registeredCommands?: CommandId[];
  /** The `workspace.getShell` payload — see `shellWith`. Omitted means "no shell yet". */
  shell?: unknown;
  /** The tab a detached window owns; omitted, the palette is the main window's. */
  detachedTabId?: string;
  /** The user's shortcut overrides. */
  overrides?: Record<string, string[] | null>;
}

/** One connection, one database, `count` collections all matching "users". */
function manyCollections(count: number): ConnectionTreeNode[] {
  return [
    {
      id: 'c1',
      name: 'Local',
      color: '#22c55e',
      databases: [
        {
          name: 'shop',
          collections: Array.from({ length: count }, (_, i) => ({ name: `users_${i}` }))
        }
      ]
    }
  ] as unknown as ConnectionTreeNode[];
}

/**
 * `count` active tabs, all candidates for the recents list, stamped with a strictly DESCENDING
 * `lastActiveAt` so `ot0` is the most recent. The cap case asserts the exact ten it keeps, which
 * a shared timestamp could not express.
 */
function manyOpenTabs(count: number): typeof OPEN_TABS {
  return Array.from({ length: count }, (_, i) => ({
    id: `ot${i}`,
    type: 'query',
    title: `tab ${i}`,
    data: { connectionId: 'c1', dbName: 'shop' },
    code: 'db.users.find({})',
    closedAt: null,
    createdAt: new Date('2026-01-02'),
    lastActiveAt: new Date(Date.UTC(2026, 5, 30 - i))
  }));
}

/**
 * A `workspace.getShell` payload: which panel holds which tab, which panel is active and which
 * tab in it. The palette reads it for the panel label on a row and for the current-tab exclusion.
 */
function shellWith(
  tabToPanel: Record<string, string>,
  activePanelId: string,
  activeTabId: string,
  tabMeta: Record<string, { type: string; title: string; connectionId?: string }> = {}
): unknown {
  const panels: Record<string, { id: string; tabIds: string[]; activeTabId?: string }> = {};
  for (const [tabId, panelId] of Object.entries(tabToPanel)) {
    let panel = panels[panelId];
    if (!panel) {
      panel = { id: panelId, tabIds: [] };
      panels[panelId] = panel;
    }
    panel.tabIds.push(tabId);
    if (panelId === activePanelId) panel.activeTabId = activeTabId;
  }
  return { windows: [], panels, activePanelId, version: 1, tabMeta };
}

function makeDeps(opts: MountOptions) {
  const tips = { show: vi.fn((_key: string) => {}) };
  // The command mode's two reads. `registeredCommands` is a snapshot taken in `open()`, so a
  // test that wants `>` rows sets `opts.registeredCommands` before mounting.
  const keybindings = {
    overrides: () => opts.overrides ?? {},
    registeredCommands: vi.fn(() => opts.registeredCommands ?? []),
    runCommand: vi.fn((_id: string) => true)
  };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  const toast = {
    success: vi.fn((_m: string) => {}),
    error: vi.fn((_m: string) => {}),
    info: vi.fn((_m: string) => {}),
    warning: vi.fn((_m: string) => {})
  };
  const trpc = {
    tab: {
      search: {
        query: vi.fn(async (_input: unknown, _o?: unknown) => opts.openTabs ?? OPEN_TABS)
      },
      listClosedTabs: {
        query: vi.fn(async (_input?: unknown, _o?: unknown) => opts.closedTabs ?? CLOSED_TABS)
      },
      // The real navigation creates a query tab through this.
      addQuery: {
        mutate: vi.fn(async (vars: Record<string, unknown>) => ({
          ...vars,
          id: 'tab-new',
          type: 'query',
          order: 0,
          active: true
        }))
      }
    },
    // A favorite's open reads the workspace for a tab that holds it, and stamps its last use.
    workspace: { get: { query: vi.fn(async () => ({ tabs: {} })) } },
    // `providerCatalog.listPins` + `favoriteQueries.getAll` are olas reads with never-resolving
    // fetchers; `setPinned` / `setFavorites` drive the data synchronously via setData. The catalog
    // reads answer from the tree `setConnections` last set; the cached rows are driven through
    // `setData` like the profiles, so `listCachedResources` never resolves either.
    providerCatalog: {
      ...fakeCatalogRoutes(() => currentTree),
      listCachedResources: { query: vi.fn(() => new Promise<never>(() => {})) },
      listPins: { query: () => new Promise<never>(() => {}) }
    },
    // The profiles are a `createQuery` here too. The list never resolves, for the same reason:
    // `setConnections` drives `profilesQuery` synchronously through `setData`.
    providerProfiles: {
      ...fakeProfileRoutes(() => currentTree as unknown[]),
      list: { query: () => new Promise<never>(() => {}) }
    },
    connectionTree: {
      // A database's stored schemas, read off the same tree: the collection preview's fields.
      getDbSchemas: {
        query: vi.fn(async (input: { connectionId: string; dbName: string }) => {
          const connection = (currentTree as any[]).find((c) => c.id === input.connectionId);
          const database = connection?.databases?.find((d: any) => d.name === input.dbName);
          return (database?.collections ?? []).map((coll: any) => ({
            collectionName: coll.name,
            schema: coll.schema ?? { fields: [], sampleSize: 0, analyzedAt: '0' },
            indexes: []
          }));
        })
      }
    },
    favoriteQueries: {
      getAll: { query: () => new Promise<never>(() => {}) },
      updateLastUsed: { mutate: vi.fn(async () => ({})) }
    }
  };

  const deps = {
    trpc,
    tips,
    keybindings,
    clipboard,
    toast,
    events: createAppEvents(),
    detachedTabId: opts.detachedTabId ?? null
  } as unknown as Record<string, unknown>;
  return { deps, trpc, tips, keybindings, clipboard, toast };
}

/** Drain the microtasks a fetch resolves through, without moving the clock. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Drive the olas `listPins` read. */
const setPinned = (rows: PinnedCollectionRow[]) => pinnedCollectionsQuery.setData(() => rows);

/** Drive the SQL pins, as the pin list would give them. */
const setSqlPins = (rows: unknown[]) => sqlPinsQuery.setData(() => rows as never);

/** Drive the olas `favoriteQueries.getAll` read. */
const setFavorites = (rows: FavoriteQueryRow[]) => favoriteQueriesQuery.setData(() => rows);

/** The nested tree the catalog fakes answer from; `setConnections` sets it. */
let currentTree: unknown = [];

/**
 * Same, for `profilesQuery`. The profiles carry no tree: the rows come from the cached resources,
 * set here from the same tree.
 */
const setConnections = (rows: unknown[]) => {
  currentTree = rows;
  profilesQuery.setData(() => profilesFrom(rows) as never);
  cachedResourcesQuery.setData(
    () => cachedResourcesFrom(rows, { pageSize: 100_000 }).items as never
  );
};

/**
 * And for `workspace.getShell`. The root owns this query in the app, so the palette is a second
 * subscriber to a shared cache — here nothing else is subscribed, so the test writes it directly.
 */
const setShell = (shell: unknown) => getShellQuery.setData(() => shell as never);

async function mount(opts: MountOptions = {}) {
  currentTree = [];
  const fakes = makeDeps(opts);
  navigation.spy.mockReset();
  if (opts.onNavigate) navigation.spy.mockImplementation(opts.onNavigate);
  const onNavigate = navigation.spy;
  const onClose = vi.fn(() => {});

  const c = createTestController(commandPaletteController, {
    deps: fakes.deps as never,
    props: undefined
  });

  // The three olas reads, seeded through the shared cache.
  setConnections(('connections' in opts ? opts.connections : CONNECTIONS) ?? []);
  setShell(opts.shell ?? undefined);
  setPinned(opts.pinned ?? PINNED);
  setFavorites(opts.favorites ?? FAVORITES);
  c.api.onCloseCommand.set(onClose);

  await flush();
  return { ...fakes, c, onNavigate, onClose };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('commandPaletteController — what it asks the sidecar for', () => {
  it('sends the palette’s constant filter set to tab.search', async () => {
    const { c, trpc } = await mount();

    // Both fetches fire at construction, because the palette is only mounted while open.
    expect(trpc.tab.search.query).toHaveBeenCalledWith(
      { status: 'active', limit: 200 },
      expect.anything()
    );
    expect(trpc.tab.listClosedTabs.query).toHaveBeenCalledWith(undefined, expect.anything());
    c.dispose();
  });
});

describe('commandPaletteController — the tip (fires on open, Phase 4 stage 3)', () => {
  it('does NOT fire at construction; fires on open()', async () => {
    const { c, tips } = await mount();

    // The controller persists, so the tip fires from `open()` (which the view calls on each mount,
    // that is each open), not from construction. Construction alone must not fire it.
    expect(tips.show).not.toHaveBeenCalled();

    c.api.open();
    expect(tips.show).toHaveBeenCalledTimes(1);
    expect(tips.show).toHaveBeenCalledWith('command-palette');
    c.dispose();
  });

  it('does not fire again just from typing / filtering within an open palette', async () => {
    const { c, tips } = await mount();
    c.api.open();
    tips.show.mockClear();

    c.api.setSearch('users');
    c.api.toggleCategory('collection');
    await flush();

    expect(tips.show).not.toHaveBeenCalled();
    c.dispose();
  });

  it('fires again on the next open — the controller asks per open, TipProvider dedupes', async () => {
    const { c, tips } = await mount();

    c.api.open();
    c.api.open(); // reopen
    expect(tips.show).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('open() resets search + category — a fresh palette per open', async () => {
    const { c } = await mount();

    c.api.setSearch('users');
    c.api.toggleCategory('collection');
    expect(c.api.search.value).toBe('users');

    c.api.open();
    expect(c.api.search.value).toBe('');
    expect(c.api.activeCategory.value).toBeNull();
    c.dispose();
  });

  it('refetches open + closed tabs on open, so a reopened palette is FRESH not stale', async () => {
    // The controller persists, so its `tab.search` / `tab.listClosedTabs` subscriptions stay warm
    // across a close and neither has an invalidator. `open()` `invalidateAll()`s both so a reopen
    // reflects the current tabs. Model that: mount shows tab A; the data changes while "closed";
    // reopen.
    const closedA = [
      {
        id: 'ctA',
        type: 'query',
        title: 'first',
        data: { connectionId: 'c1', dbName: 'shop' },
        code: 'db.a.find()',
        closedAt: new Date('2026-01-01')
      }
    ];
    const closedB = [
      {
        id: 'ctB',
        type: 'query',
        title: 'second',
        data: { connectionId: 'c1', dbName: 'shop' },
        code: 'db.b.find()',
        closedAt: new Date('2026-02-01')
      }
    ];
    const { c, trpc } = await mount({ closedTabs: closedA });

    expect(c.api.recents.value.map((r) => r.result.id)).toContain('closedTab:ctA');

    // The underlying recently-closed set changes while the palette is closed.
    trpc.tab.listClosedTabs.query.mockResolvedValue(closedB);

    // Reopen → open()'s invalidateAll refetches → fresh.
    c.api.open();
    await flush();

    const ids = c.api.recents.value.map((r) => r.result.id);
    expect(ids).toContain('closedTab:ctB'); // fresh
    expect(ids).not.toContain('closedTab:ctA'); // stale is gone
    c.dispose();
  });
});

describe('commandPaletteController — recents', () => {
  it('shows recents (open + closed + favorites) when the query is empty', async () => {
    const { c } = await mount();

    expect(c.api.mode.value).toBe('recents');
    const ids = c.api.recents.value.map((r) => r.result.id);
    expect(ids).toContain('openTab:ot1');
    expect(ids).toContain('closedTab:ct1');
    // Closed tabs carry their close timestamp for display
    const closed = c.api.recents.value.find((r) => r.result.id === 'closedTab:ct1');
    expect(fieldOf(closed?.result, 'closedAt')).toBeTruthy();
    expect(c.api.recents.value.length).toBeLessThanOrEqual(10);
    c.dispose();
  });

  it('interleaves the three kinds by TIME, not by kind', async () => {
    // The closed tab is the newest thing here and the favourite is second. Ordering by kind would
    // put both below every open tab regardless of when they happened.
    const { c } = await mount({
      openTabs: [
        {
          id: 'ot-old',
          type: 'query',
          title: 'stale tab',
          data: { connectionId: 'c1', dbName: 'shop' },
          code: 'db.users.find({})',
          closedAt: null,
          createdAt: new Date('2026-01-01'),
          lastActiveAt: new Date('2026-03-01')
        }
      ] as never,
      closedTabs: [
        {
          id: 'ct-new',
          type: 'query',
          title: 'just closed',
          data: { connectionId: 'c1', dbName: 'shop' },
          code: 'db.orders.find({})',
          closedAt: new Date('2026-05-01')
        }
      ],
      favorites: [
        {
          id: 'f-mid',
          name: 'Used in April',
          code: 'db.users.find({})',
          type: 'query',
          connectionId: 'c1',
          dbName: 'shop',
          lastUsedAt: new Date('2026-04-01').toISOString()
        }
      ] as unknown as FavoriteQueryRow[]
    });

    expect(c.api.recents.value.map((r) => r.result.id)).toEqual([
      'closedTab:ct-new',
      'favorite:f-mid',
      'openTab:ot-old'
    ]);
    c.dispose();
  });

  it('falls back to createdAt for a tab that predates lastActiveAt', async () => {
    // Every row in an upgrading install has a NULL `last_active_at`. Without the fallback the
    // whole workspace would sort at epoch and "Recent" would be arbitrary until each tab had
    // been clicked once.
    const { c } = await mount({
      openTabs: [
        {
          id: 'ot-a',
          type: 'query',
          title: 'older',
          data: {},
          code: null,
          closedAt: null,
          createdAt: new Date('2026-01-01')
        },
        {
          id: 'ot-b',
          type: 'query',
          title: 'newer',
          data: {},
          code: null,
          closedAt: null,
          createdAt: new Date('2026-02-01')
        }
      ] as never,
      closedTabs: [],
      favorites: []
    });

    expect(c.api.recents.value.map((r) => r.result.id)).toEqual(['openTab:ot-b', 'openTab:ot-a']);
    c.dispose();
  });

  it('leaves the tab you are already on out of the list', async () => {
    // It would reliably be at the top, and it is the one row that cannot be useful to open.
    const { c } = await mount({ shell: shellWith({ ot1: 'p1', ot2: 'p1' }, 'p1', 'ot1') });

    const ids = c.api.recents.value.map((r) => r.result.id);
    expect(ids).not.toContain('openTab:ot1');
    expect(ids).toContain('openTab:ot2');
    c.dispose();
  });
});

describe('commandPaletteController — search', () => {
  it('includes open tabs in search results', async () => {
    const { c } = await mount();

    c.api.setSearch('users');

    const openIds = (c.api.grouped.value.openTab ?? []).map((r) => r.result.id);
    expect(openIds).toContain('openTab:ot1');
    c.dispose();
  });

  it("names a SQL draft's connection from every engine's summaries", async () => {
    const { c } = await mount({
      openTabs: [
        {
          id: 'pg-draft',
          type: 'provider-query',
          title: 'sql draft',
          data: { connectionId: 'pg1', request: { database: 'warehouse', text: 'SELECT 1' } },
          code: 'SELECT 1',
          closedAt: null,
          lastActiveAt: null,
          createdAt: new Date('2026-10-21T00:00:00Z')
        }
      ] as never
    });
    providerProfilesListQuery.setData(
      () =>
        [
          {
            id: 'pg1',
            providerId: 'postgresql',
            name: 'Analytics',
            color: null,
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ] as never
    );
    c.api.setSearch('sql draft');
    const row = (c.api.grouped.value.openTab ?? []).find((r) => r.result.id === 'openTab:pg-draft');
    expect(row?.result).toMatchObject({ connectionName: 'Analytics', dbName: 'warehouse' });
    c.dispose();
  });

  it('matches fuzzily (usrs → users collection)', async () => {
    const { c } = await mount();

    c.api.setSearch('usrs');

    const collIds = (c.api.grouped.value.collection ?? []).map((r) =>
      fieldOf(r.result, 'collectionName')
    );
    expect(collIds).toContain('users');
    c.dispose();
  });

  it('computes per-category counts over the full match set', async () => {
    const { c } = await mount();

    c.api.setSearch('users');

    // 'users' appears as a collection, an open tab title, and a favorite name/code
    expect(c.api.counts.value.collection).toBeGreaterThanOrEqual(1);
    expect(c.api.counts.value.openTab).toBeGreaterThanOrEqual(1);
    expect(c.api.availableCategories.value.length).toBeGreaterThan(1);
    c.dispose();
  });

  it('extracts a code snippet when the match is only in code', async () => {
    const { c } = await mount();

    c.api.setSearch('aggregate');

    const fav = (c.api.grouped.value.favoriteQuery ?? []).find(
      (r) => r.result.kind === 'favorite' && r.result.favorite.id === 'f2'
    );
    expect(fav).toBeTruthy();
    expect(fav?.snippet?.text).toContain('aggregate');
    c.dispose();
  });
});

/**
 * Four numbers the palette's *visible* behavior rests on, and each one is a value nothing
 * else would notice if it moved: the 50-row display cap, the 10-row recents limit, the fact
 * that the pill counts are taken BEFORE the cap (so a category showing 8 of 200 still says
 * 200), and the +5 boost that floats a pinned collection above an unpinned exact match.
 */
describe('commandPaletteController — the caps and the pin boost', () => {
  /** No tabs, no favorites: the only matches are the collections. */
  const onlyCollections = (count: number) => ({
    connections: manyCollections(count),
    openTabs: [],
    closedTabs: [],
    favorites: []
  });

  it('shows at most 50 results and flags the list as capped', async () => {
    const { c } = await mount(onlyCollections(60));

    c.api.setSearch('users');

    const shown = Object.values(c.api.grouped.value).reduce(
      (total, bucket) => total + (bucket?.length ?? 0),
      0
    );
    expect(shown).toBe(50);
    expect(c.api.isCapped.value).toBe(true);
    c.dispose();
  });

  it('does not flag a list that fits', async () => {
    const { c } = await mount(onlyCollections(10));

    c.api.setSearch('users');

    expect(c.api.isCapped.value).toBe(false);
    c.dispose();
  });

  it('counts matches before the display cap, not after', async () => {
    // The pill says how many there are; the list shows the first 50. Computing the
    // counts over `grouped` instead would silently under-report every big result set.
    const { c } = await mount(onlyCollections(60));

    c.api.setSearch('users');

    expect(c.api.counts.value.collection).toBe(60);
    expect(c.api.matchedCount.value).toBe(60);
    expect((c.api.grouped.value.collection ?? []).length).toBe(50);
    c.dispose();
  });

  it('shows at most 10 recents', async () => {
    // `manyOpenTabs` stamps a descending `lastActiveAt`, so the twelve are strictly ordered and
    // the cap takes the ten most recent — the closed tab and the favourites are older.
    const { c } = await mount({ openTabs: manyOpenTabs(12) });

    expect(c.api.mode.value).toBe('recents');
    expect(c.api.recents.value).toHaveLength(10);
    expect(c.api.recents.value.map((r) => r.result.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `openTab:ot${i}`)
    );
    c.dispose();
  });

  it('ranks a pinned collection above an equally-matching unpinned one', async () => {
    // Identical titles, and neither breadcrumb beats its title match, so the +5 pin
    // boost is the only thing separating the two scores. The pinned one is built
    // *second*, so a stable sort on its own would leave it underneath.
    const connections = [
      {
        id: 'c1',
        name: 'Local',
        color: '#22c55e',
        databases: [
          { name: 'shop', collections: [{ name: 'users' }] },
          { name: 'analytics', collections: [{ name: 'users' }] }
        ]
      }
    ] as unknown as ConnectionTreeNode[];
    const { c } = await mount({
      connections,
      pinned: [
        { connectionId: 'c1', dbName: 'analytics', collectionName: 'users' }
      ] as unknown as PinnedCollectionRow[],
      openTabs: [],
      closedTabs: [],
      favorites: []
    });

    c.api.setSearch('users');

    const collections = c.api.grouped.value.collection ?? [];
    expect(collections.map((s) => fieldOf(s.result, 'dbName'))).toEqual(['analytics', 'shop']);
    expect(collections[0]?.result.isPinned).toBe(true);
    c.dispose();
  });
});

describe('commandPaletteController — the category filter', () => {
  it('narrows to a single category when one is toggled', async () => {
    const { c } = await mount();
    c.api.setSearch('users');
    const before = c.api.counts.value.collection;

    c.api.toggleCategory('collection');

    expect(c.api.activeCategory.value).toBe('collection');
    expect(Object.keys(c.api.grouped.value)).toEqual(['collection']);
    // Counts are unaffected by the active filter
    expect(c.api.counts.value.collection).toBe(before);
    // Toggling again clears the filter
    c.api.toggleCategory('collection');
    expect(c.api.activeCategory.value).toBeNull();
    c.dispose();
  });

  it('resets the category filter when the search term changes', async () => {
    const { c } = await mount();
    c.api.setSearch('users');
    c.api.toggleCategory('collection');
    expect(c.api.activeCategory.value).toBe('collection');

    c.api.setSearch('orders');

    expect(c.api.activeCategory.value).toBeNull();
    c.dispose();
  });

  it('keeps the filter when only whitespace changes', async () => {
    // The effect is keyed on the *trimmed* term, so a trailing space does not re-run it. Resetting
    // on every keystroke instead would silently drop the user's filter on a space.
    const { c } = await mount();
    c.api.setSearch('users');
    c.api.toggleCategory('collection');

    c.api.setSearch('users ');

    expect(c.api.search.value).toBe('users ');
    expect(c.api.activeCategory.value).toBe('collection');

    // …and a real change still resets it.
    c.api.setSearch('users x');
    expect(c.api.activeCategory.value).toBeNull();
    c.dispose();
  });

  it('cycles All → each available category → All, and back with -1', async () => {
    const { c } = await mount();
    c.api.setSearch('users');
    const available = c.api.availableCategories.value;
    expect(available.length).toBeGreaterThan(1);

    c.api.cycleCategory(1);
    expect(c.api.activeCategory.value).toBe(available[0]);

    // Walk to the last one…
    for (let i = 1; i < available.length; i++) c.api.cycleCategory(1);
    expect(c.api.activeCategory.value).toBe(available[available.length - 1]);

    // …and one more step wraps back to "All".
    c.api.cycleCategory(1);
    expect(c.api.activeCategory.value).toBeNull();

    // Shift+Tab from "All" goes to the last one.
    c.api.cycleCategory(-1);
    expect(c.api.activeCategory.value).toBe(available[available.length - 1]);
    c.dispose();
  });

  it('cycles to nothing when no category matches', async () => {
    const { c } = await mount();
    c.api.setSearch('zzzzzz');
    expect(c.api.availableCategories.value).toEqual([]);

    c.api.cycleCategory(1);

    expect(c.api.activeCategory.value).toBeNull();
    c.dispose();
  });
});

describe('commandPaletteController — select and close', () => {
  it('navigates and closes on select', async () => {
    const { c, onNavigate, onClose } = await mount();
    c.api.setSearch('users');

    c.api.select('openTab:ot1');

    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'openTab', tabId: 'ot1' }),
      'primary'
    );
    expect(onClose).toHaveBeenCalled();
    // Order: navigate first, then close.
    expect(onNavigate.mock.invocationCallOrder[0]).toBeLessThan(
      onClose.mock.invocationCallOrder[0] as number
    );
    c.dispose();
  });

  it('selects out of the recents list too, with no search term', async () => {
    const { c, onNavigate } = await mount();
    expect(c.api.mode.value).toBe('recents');

    c.api.select('closedTab:ct1');

    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'closedTab', tabId: 'ct1' }),
      'primary'
    );
    c.dispose();
  });

  it('does nothing for an id that matches no result', async () => {
    const { c, onNavigate, onClose } = await mount();
    c.api.setSearch('users');

    c.api.select('openTab:does-not-exist');

    expect(onNavigate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // The palette stays open and keeps its state.
    expect(c.api.search.value).toBe('users');
    c.dispose();
  });

  it('does not await onNavigate', async () => {
    // App's handler is `async` and the palette drops its promise, so the palette closes immediately
    // rather than after a tab-creation round trip.
    let navigationFinished = false;
    // Returns a promise, as App's `async` handler does — the contract's `void` return
    // type accepts it, which is exactly how the promise gets dropped.
    const onNavigate = vi.fn(
      (_result: PaletteCandidate, _action: PaletteActionId) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            navigationFinished = true;
            resolve();
          }, 1000);
        })
    );
    const { c, onClose } = await mount({ onNavigate });

    c.api.select('closedTab:ct1');

    // Synchronously after `select` returns, with the navigation still in flight.
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(navigationFinished).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(navigationFinished).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('close resets the search term and the filter, after calling onClose', async () => {
    const { c, onClose } = await mount();
    c.api.setSearch('users');
    c.api.toggleCategory('collection');

    c.api.close();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(c.api.search.value).toBe('');
    expect(c.api.activeCategory.value).toBeNull();
    expect(c.api.mode.value).toBe('recents');
    c.dispose();
  });
});

describe('commandPaletteController — pushed inputs', () => {
  it('picks up connection-tree data that arrives after construction', async () => {
    // The profile read resolves on its own schedule, so a snapshot at construction would leave the
    // palette permanently unable to find a collection.
    const { c } = await mount({ connections: undefined });
    c.api.setSearch('users');
    expect(c.api.grouped.value.collection ?? []).toEqual([]);

    setConnections(CONNECTIONS);

    const collIds = (c.api.grouped.value.collection ?? []).map((r) =>
      fieldOf(r.result, 'collectionName')
    );
    expect(collIds).toContain('users');
    c.dispose();
  });

  it('marks a pinned collection when the pin list arrives late', async () => {
    const { c } = await mount();
    setPinned([]); // pins not arrived yet
    c.api.setSearch('users');
    const unpinned = (c.api.grouped.value.collection ?? []).find(
      (r) => fieldOf(r.result, 'collectionName') === 'users'
    );
    expect(unpinned?.result.isPinned).toBe(false);

    setPinned(PINNED);

    const pinned = (c.api.grouped.value.collection ?? []).find(
      (r) => fieldOf(r.result, 'collectionName') === 'users'
    );
    expect(pinned?.result.isPinned).toBe(true);
    c.dispose();
  });

  it('calls the latest pushed onClose', async () => {
    const { c, onClose } = await mount();
    const replacement = vi.fn(() => {});
    c.api.onCloseCommand.set(replacement);

    c.api.close();

    expect(replacement).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });
});

/**
 * The palette's worst bug, and the reason `groupOrder` is a computed.
 *
 * `allScored` is sorted by score. A view that re-buckets it and renders the buckets in a
 * hardcoded `openTab → favoriteQuery → collection → …` order breaks the default selection: cmdk
 * selects the first row in the DOM, so any open tab that matched AT ALL would take the selection
 * away from a far better match, and Enter would open the wrong thing.
 */
describe('commandPaletteController — groups render by score, not by type', () => {
  /** A tab whose title only matches "orders" as a scattered subsequence. */
  const WEAK_TAB = [
    {
      id: 'ot-weak',
      type: 'query',
      title: 'order backlog notes',
      data: { connectionId: 'c1', dbName: 'shop' },
      code: null,
      closedAt: null,
      createdAt: new Date('2026-01-02')
    }
  ] as never;

  it('puts the best-scoring group first even when a weak open tab matches', async () => {
    const { c } = await mount({ openTabs: WEAK_TAB, closedTabs: [], favorites: [], pinned: [] });

    c.api.setSearch('orders');

    // Both types matched…
    expect(c.api.counts.value.openTab).toBe(1);
    expect(c.api.counts.value.collection).toBe(1);
    // …and the exact collection wins the first slot, which is the row Enter fires.
    expect(c.api.groupOrder.value[0]).toBe('collection');
    expect(c.api.selectedId.value).toBe('collection:c1:shop:orders');
    c.dispose();
  });

  it('keeps the static order as the tiebreak when scores are equal', async () => {
    // A bare prefix browse scores nothing, so every group ties — and an arbitrary order there
    // would reshuffle the list on every keystroke.
    const { c } = await mount();

    c.api.setSearch('@');

    expect(c.api.groupOrder.value).toEqual(['collection']);
    c.dispose();
  });
});

describe('commandPaletteController — the selection', () => {
  it('defaults to the first visible row', async () => {
    const { c } = await mount();
    c.api.setSearch('users');
    const first = c.api.grouped.value[c.api.groupOrder.value[0] as 'collection']?.[0];

    expect(c.api.selectedId.value).toBe(first?.result.id);
    c.dispose();
  });

  it('keeps a row the user moved to', async () => {
    const { c } = await mount();
    c.api.setSearch('users');

    c.api.setSelected('openTab:ot1');

    expect(c.api.selectedId.value).toBe('openTab:ot1');
    c.dispose();
  });

  it('falls back when the row the user picked leaves the list', async () => {
    // Every keystroke rebuilds the list under the selection. Holding a stale id would blank the
    // preview and leave Enter doing nothing.
    const { c } = await mount();
    c.api.setSearch('users');
    c.api.setSelected('openTab:ot1');

    c.api.setSearch('orders');

    expect(c.api.selectedId.value).not.toBe('openTab:ot1');
    expect(c.api.selectedId.value).toBe(c.api.grouped.value.collection?.[0]?.result.id);
    c.dispose();
  });

  it('selects nothing when the chosen row leaves while the text stays, and Enter runs nothing', async () => {
    const { c, onNavigate } = await mount();
    c.api.setSearch('report');
    c.api.setSelected('favorite:f2');
    expect(c.api.selectedId.value).toBe('favorite:f2');

    // A background change removes the row; another row still matches.
    setFavorites([FAVORITES[0]!, { ...FAVORITES[1]!, id: 'f3', name: 'Revenue Report copy' }]);

    expect(c.api.selectedId.value).toBeNull();
    expect(c.api.selectionLost.value).toBe(true);
    expect(c.api.actions.value).toEqual([]);
    c.api.runAction('primary');
    expect(onNavigate).not.toHaveBeenCalled();

    // An arrow or a click picks a row again.
    c.api.setSelected('favorite:f3');
    expect(c.api.selectedId.value).toBe('favorite:f3');
    expect(c.api.selectionLost.value).toBe(false);
    c.dispose();
  });

  it('selects the first command when `>` follows the recents, whose row it held', async () => {
    const { c } = await mount({ registeredCommands: ['sidebar.toggle', 'tab.restore'] });
    c.api.open();
    expect(c.api.selectedId.value).not.toBeNull();

    c.api.setSearch('>');

    expect(c.api.selectionLost.value).toBe(false);
    expect(c.api.selectedId.value).toBe('command:sidebar.toggle');
    c.dispose();
  });

  it('drops a picked category when a prefix is typed, so `>` lists the commands', async () => {
    const { c } = await mount({ registeredCommands: ['sidebar.toggle', 'tab.restore'] });
    c.api.open();
    c.api.setSearch('orders');
    c.api.toggleCategory('collection');

    c.api.setSearch('>orders');

    expect(c.api.activeCategory.value).toBeNull();
    c.dispose();
  });

  it('selects the first recents row when `>` is deleted after an arrow move', async () => {
    const { c } = await mount({ registeredCommands: ['sidebar.toggle', 'tab.restore'] });
    c.api.open();
    const firstRecent = c.api.selectedId.value;
    c.api.setSearch('>');
    c.api.setSelected('command:tab.restore');

    c.api.setSearch('');

    expect(c.api.selectionLost.value).toBe(false);
    expect(c.api.selectedId.value).toBe(firstRecent);
    c.dispose();
  });

  it('treats the best row, once shown, as chosen: its removal selects nothing', async () => {
    const { c, onNavigate } = await mount();
    c.api.setSearch('revenue');
    const shown = c.api.selectedId.value;
    expect(shown).toBe('favorite:f2');

    setFavorites([FAVORITES[0]!, { ...FAVORITES[1]!, id: 'f3', name: 'Revenue Report copy' }]);

    expect(c.api.selectedId.value).toBeNull();
    expect(c.api.selectionLost.value).toBe(true);
    c.api.runAction('primary');
    expect(onNavigate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('ignores the empty value cmdk sends with no row, so arriving rows are selected', async () => {
    const { c } = await mount({ connections: [], favorites: [], openTabs: [], closedTabs: [] });
    c.api.setSearch('users');
    c.api.setSelected('');
    expect(c.api.selectionLost.value).toBe(false);

    setConnections(CONNECTIONS as unknown[]);

    expect(c.api.selectionLost.value).toBe(false);
    expect(c.api.selectedId.value).not.toBeNull();
    c.dispose();
  });

  it('keeps the chosen row when it is listed again, and a text edit selects the best row', async () => {
    const { c } = await mount();
    c.api.setSearch('report');
    c.api.setSelected('favorite:f2');
    setFavorites([FAVORITES[0]!]);
    expect(c.api.selectedId.value).toBeNull();

    setFavorites(FAVORITES);
    expect(c.api.selectedId.value).toBe('favorite:f2');

    setFavorites([FAVORITES[0]!]);
    c.api.setSearch('repor');
    expect(c.api.selectionLost.value).toBe(false);
    expect(c.api.selectedId.value).toBe(
      c.api.grouped.value[c.api.groupOrder.value[0]!]?.[0]?.result.id
    );
    c.dispose();
  });

  it('is null when nothing matches', async () => {
    const { c } = await mount();
    c.api.setSearch('zzzzzz');
    expect(c.api.selectedId.value).toBeNull();
    expect(c.api.preview.value).toBeNull();
    c.dispose();
  });
});

/**
 * The pane reads the tree the palette ALREADY subscribes to — the cached resources carry each
 * collection with its `sizeStats`, `indexes` and inferred `schema` attached. These cases exist to
 * pin that: if the preview ever starts needing a fetch, the fixture below stops feeding it.
 */
describe('commandPaletteController — the preview pane', () => {
  const RICH = [
    {
      id: 'c1',
      name: 'Local',
      color: '#22c55e',
      host: 'localhost',
      port: 27017,
      databases: [
        {
          name: 'shop',
          sizeStats: { dataSize: 2048, storageSize: 4096, indexSize: 512, calculatedAt: '' },
          collections: [
            {
              name: 'orders',
              sizeStats: {
                dataSize: 1024,
                storageSize: 2048,
                documentCount: 1234,
                avgDocumentSize: 512,
                totalIndexSize: 256,
                indexCount: 2,
                calculatedAt: ''
              },
              indexes: [
                { name: '_id_', key: { _id: 1 } },
                { name: 'status_1_createdAt_-1', key: { status: 1, createdAt: -1 }, unique: true }
              ],
              schema: {
                fields: [
                  { name: '_id', types: ['ObjectId'], count: 1 },
                  { name: 'status', types: ['string'], count: 1 }
                ],
                sampleSize: 100,
                analyzedAt: ''
              }
            }
          ]
        },
        { name: 'analytics', collections: [] }
      ]
    }
  ] as unknown as ConnectionTreeNode[];

  it("fills a collection from its database's descriptions and stored schemas — stats, indexes and fields", async () => {
    const { c, trpc } = await mount({
      connections: RICH,
      openTabs: [],
      closedTabs: [],
      favorites: [],
      pinned: []
    });
    c.api.setSearch('orders');
    await flush();

    // The stats and indexes are the database's descriptions; the fields its stored schemas.
    expect(trpc.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      {
        connectionId: 'c1',
        parent: { providerId: 'mongodb', version: 1, kind: 'database', database: 'shop' }
      },
      expect.anything()
    );
    expect(trpc.connectionTree.getDbSchemas.query).toHaveBeenCalledWith(
      { connectionId: 'c1', dbName: 'shop' },
      expect.anything()
    );
    const preview = c.api.preview.value;
    expect(preview?.title).toBe('orders');
    // `formatCount` goes through `toLocaleString`, so the thousands separator is whatever the
    // runner's locale uses — assert the digits, not the punctuation.
    expect(preview?.stats?.map((s) => s.label)).toEqual([
      'Documents',
      'Data size',
      'Avg document',
      'Indexes'
    ]);
    expect(preview?.stats?.[0]?.value).toMatch(/^1\D?234$/);
    expect(preview?.stats?.slice(1).map((s) => s.value)).toEqual(['1 KB', '512 B', '2']);
    const sections = Object.fromEntries((preview?.sections ?? []).map((s) => [s.label, s.lines]));
    expect(sections['Indexes']?.[1]).toContain('status ↑, createdAt ↓');
    expect(sections['Indexes']?.[1]).toContain('unique');
    expect(sections['Fields']?.[0]).toContain('ObjectId');
    // And it says what Enter will do, quoting the code it will actually write — the first line
    // of the user's own default snippet, not a guess at it.
    expect(preview?.footnote).toContain("db.collection('orders')");
    c.dispose();
  });

  it('says so when a database has never been synced', async () => {
    const { c } = await mount({
      connections: RICH,
      openTabs: [],
      closedTabs: [],
      favorites: [],
      pinned: []
    });
    c.api.setSearch('#analytics');

    const preview = c.api.preview.value;
    expect(preview?.badge).toBe('not indexed');
    expect(preview?.description).toContain('never been loaded');
    expect(fieldOf(c.api.grouped.value.database?.[0]?.result, 'isUnsynced')).toBe(true);
    c.dispose();
  });

  it("takes a database's collection names from the cached rows and its data size from the connection's descriptions", async () => {
    const { c, trpc } = await mount({
      connections: RICH,
      openTabs: [],
      closedTabs: [],
      favorites: [],
      pinned: []
    });
    c.api.setSearch('#shop');
    await flush();

    expect(trpc.providerCatalog.describeChildren.query).toHaveBeenCalledWith(
      { connectionId: 'c1', parent: null },
      expect.anything()
    );
    const preview = c.api.preview.value;
    expect(preview?.title).toBe('shop');
    expect(preview?.stats).toEqual([
      { label: 'Collections', value: '1' },
      { label: 'Data size', value: '2 KB' }
    ]);
    expect(preview?.sections).toEqual([{ label: 'Collections', lines: ['orders'] }]);
    c.dispose();
  });

  it("lists only the database's own collections, not another database's", async () => {
    const { c } = await mount({
      connections: [
        {
          ...(RICH[0] as unknown as { databases: unknown[] }),
          databases: [
            ...(RICH[0] as unknown as { databases: unknown[] }).databases,
            { name: 'logs', collections: [{ name: 'events' }, { name: 'audits' }] }
          ]
        }
      ] as unknown as typeof RICH,
      openTabs: [],
      closedTabs: [],
      favorites: [],
      pinned: []
    });
    c.api.setSearch('#shop');
    await flush();

    const preview = c.api.preview.value;
    expect(preview?.title).toBe('shop');
    expect(preview?.stats?.[0]).toEqual({ label: 'Collections', value: '1' });
    expect(preview?.sections).toEqual([{ label: 'Collections', lines: ['orders'] }]);
    c.dispose();
  });

  it("lists a connection's cached databases, in the cached rows' order", async () => {
    const { c } = await mount({
      connections: RICH,
      openTabs: [],
      closedTabs: [],
      favorites: [],
      pinned: []
    });
    c.api.setSearch('Local');
    await flush();

    const preview = c.api.preview.value;
    expect(preview?.title).toBe('Local');
    expect(preview?.stats).toEqual([{ label: 'Databases', value: '2' }]);
    // The rows' order is the route's (the sidebar's name order, tested on the sidecar); the fake
    // answers in the tree's order.
    expect(preview?.sections).toEqual([{ label: 'Databases', lines: ['shop', 'analytics'] }]);
    c.dispose();
  });

  it('reads no description and no stored schema while the pane is hidden', async () => {
    const { c, trpc } = await mount({
      connections: RICH,
      openTabs: [],
      closedTabs: [],
      favorites: [],
      pinned: []
    });
    c.api.togglePreview();
    c.api.setSearch('orders');
    await flush();
    expect(fieldOf(c.api.grouped.value.collection?.[0]?.result, 'collectionName')).toBe('orders');
    expect(trpc.providerCatalog.describeChildren.query).not.toHaveBeenCalled();
    expect(trpc.connectionTree.getDbSchemas.query).not.toHaveBeenCalled();

    // Opening the pane reads them.
    c.api.togglePreview();
    expect(c.api.preview.value?.title).toBe('orders');
    await flush();
    expect(trpc.providerCatalog.describeChildren.query).toHaveBeenCalledTimes(1);
    expect(trpc.connectionTree.getDbSchemas.query).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('previews a tab’s own code, and reports a tab that has none', async () => {
    const { c } = await mount();
    c.api.setSearch('users dashboard');
    expect(c.api.preview.value?.code?.text).toContain('db.users.find');
    expect(c.api.preview.value?.badge).toBe('query');

    c.api.setSearch('release notes');
    expect(c.api.preview.value?.badge).toBe('markdown');
    expect(c.api.preview.value?.description).toContain('no saved text');
    c.dispose();
  });

  it('cuts a tab’s code at 40 lines and 16 KiB, at a whole character, and says so', async () => {
    const tab = (id: string, title: string, code: string) => ({
      id,
      type: 'query',
      title,
      data: { connectionId: 'c1', dbName: 'shop' },
      code,
      closedAt: null,
      createdAt: new Date('2026-01-02')
    });
    const { c, clipboard } = await mount({
      openTabs: [
        tab('long', 'long line', 'x'.repeat(100_000)),
        tab('wide', 'wide chars', 'é'.repeat(10_000)),
        // One byte first, so the 16 KiB cut falls inside a two-byte character.
        tab('odd', 'odd wide', `x${'é'.repeat(10_000)}`),
        tab('tall', 'many lines', Array.from({ length: 41 }, (_, i) => `line ${i}`).join('\n')),
        tab('fits', 'fits', 'db.users.find()')
      ]
    });
    const bytes = (text: string) => new TextEncoder().encode(text).length;

    c.api.setSearch('long line');
    let code = c.api.preview.value?.code;
    expect(bytes(code?.text ?? '')).toBe(16 * 1024);
    expect(code?.truncated).toBe(true);

    c.api.setSearch('wide chars');
    code = c.api.preview.value?.code;
    expect(code?.text).toBe('é'.repeat(8192));
    expect(code?.truncated).toBe(true);

    c.api.setSearch('odd wide');
    expect(c.api.preview.value?.code?.text).toBe(`x${'é'.repeat(8191)}`);

    c.api.setSearch('many lines');
    code = c.api.preview.value?.code;
    expect(code?.text.split('\n')).toHaveLength(40);
    expect(code?.truncated).toBe(true);

    c.api.setSearch('fits');
    expect(c.api.preview.value?.code).toEqual({
      text: 'db.users.find()',
      language: 'javascript',
      truncated: false
    });

    // A huge text is never encoded whole: the cut reads at most 16 KiB of it.
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    c.api.setSearch('fits');
    c.api.setSearch('long line');
    expect(c.api.preview.value?.code?.truncated).toBe(true);
    expect(Math.max(...encode.mock.calls.map(([text]) => (text ?? '').length))).toBeLessThanOrEqual(
      16 * 1024
    );
    encode.mockRestore();

    // Copy takes the whole text.
    c.api.setSearch('long line');
    c.api.runAction('copy');
    await flush();
    expect(clipboard.writeText).toHaveBeenCalledWith('x'.repeat(100_000));
    c.dispose();
  });

  it('costs nothing while it is hidden', async () => {
    const { c } = await mount();
    c.api.setSearch('users');
    expect(c.api.preview.value).not.toBeNull();

    c.api.togglePreview();

    expect(c.api.isPreviewOpen.value).toBe(false);
    expect(c.api.preview.value).toBeNull();
    c.dispose();
  });
});

describe('commandPaletteController — the per-row actions', () => {
  it('offers reveal on Enter and sync on the modifier, for a database', async () => {
    // Enter is the cheap verb: on a database it must not fire `syncCollections` over the network at
    // someone who is navigating.
    const { c } = await mount();
    c.api.setSearch('#shop');

    expect(c.api.actions.value).toEqual([
      { id: 'primary', keys: formatChord('Enter'), label: 'Reveal in sidebar' },
      { id: 'secondary', keys: formatChord('mod+Enter'), label: 'Reload collections' }
    ]);
    c.dispose();
  });

  it('never shows the Apple ⌘ glyph off macOS', async () => {
    // The chords go through the app's own `formatChord`, which folds `mod` to the platform-primary
    // modifier, so no Windows or Linux user is shown a modifier their keyboard does not have. The
    // runner is not a Mac.
    const { c } = await mount();
    c.api.setSearch('users dashboard');

    expect(c.api.actions.value.length).toBeGreaterThan(1);
    for (const action of c.api.actions.value) {
      expect(action.keys).not.toContain('⌘');
    }
    expect(c.api.previewChord.value).not.toContain('⌘');
    expect(c.api.previewChord.value).toBe(formatChord('mod+KeyY'));
    c.dispose();
  });

  it('passes the action through to onNavigate', async () => {
    const { c, onNavigate } = await mount();
    c.api.setSearch('#shop');

    c.api.runAction('secondary');

    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'database', dbName: 'shop' }),
      'secondary'
    );
    c.dispose();
  });

  it('copies the row and stays open', async () => {
    // The one verb that does not close: copying a query is something you may want twice, and
    // there is nowhere to go afterwards.
    const { c, clipboard, toast, onClose } = await mount();
    c.api.setSearch('users dashboard');

    c.api.runAction('copy');
    await flush();

    expect(clipboard.writeText).toHaveBeenCalledWith('db.users.find({})');
    expect(toast.success).toHaveBeenCalledWith('Copied to clipboard');
    expect(onClose).not.toHaveBeenCalled();
    expect(c.api.search.value).toBe('users dashboard');
    c.dispose();
  });

  it('copies a collection as its path, not as code it has none of', async () => {
    const { c, clipboard } = await mount();
    c.api.setSearch('orders');
    c.api.setSelected('collection:c1:shop:orders');

    c.api.runAction('copy');
    await flush();

    expect(clipboard.writeText).toHaveBeenCalledWith('shop.orders');
    c.dispose();
  });

  it('quotes a collection name that holds a dot in the copied path', async () => {
    const { c, clipboard } = await mount({
      connections: [
        {
          id: 'c1',
          name: 'Local',
          databases: [
            { name: 'shop', collections: [{ name: 'order.items' }, { name: 'say "hi"' }] }
          ]
        }
      ] as unknown as ConnectionTreeNode[]
    });
    c.api.setSearch('@');

    c.api.setSelected('collection:c1:shop:order.items');
    c.api.runAction('copy');
    await flush();
    c.api.setSelected('collection:c1:shop:say "hi"');
    c.api.runAction('copy');
    await flush();

    expect(clipboard.writeText.mock.calls.map(([text]) => text)).toEqual([
      'shop."order.items"',
      'shop."say \\"hi\\""'
    ]);
    c.dispose();
  });

  it('prints the chords the user bound, and none for an unbound verb', async () => {
    const { c } = await mount({
      overrides: { 'palette.row.secondary': ['alt+Enter'], 'palette.preview.toggle': null }
    });
    c.api.setSearch('#shop');
    c.api.setSelected('db:c1:shop');

    expect(c.api.actions.value.find((a) => a.id === 'secondary')?.keys).toBe(
      formatChord('alt+Enter')
    );
    expect(c.api.previewChord.value).toBe('');
    c.dispose();
  });

  it('ignores a verb the selected row does not offer', async () => {
    const { c, onNavigate } = await mount();
    c.api.setSearch('users dashboard'); // an open tab: primary + copy, no secondary

    c.api.runAction('secondary');

    expect(onNavigate).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('commandPaletteController — in a detached window', () => {
  it('offers no database or connection row; collections and tabs stay', async () => {
    const { c } = await mount({ detachedTabId: 't-detached' });

    c.api.setSearch('#shop');
    expect(c.api.grouped.value).toEqual({});
    c.api.setSearch('@users');
    expect(Object.keys(c.api.grouped.value)).toEqual(['collection']);
    c.dispose();
  });
});

describe('commandPaletteController — the prefix modes', () => {
  it('narrows the haystack to one type', async () => {
    const { c } = await mount();

    c.api.setSearch('@users');
    expect(Object.keys(c.api.grouped.value)).toEqual(['collection']);
    expect(c.api.prefix.value).toBe('collection');

    c.api.setSearch('#shop');
    expect(Object.keys(c.api.grouped.value)).toEqual(['database']);
    expect(c.api.prefix.value).toBe('database');
    c.dispose();
  });

  it('browses everything of that type when the term is empty', async () => {
    // `@` alone is a browse, not a search — scoring an empty term would reject every row.
    const { c } = await mount();

    c.api.setSearch('@');

    expect(c.api.mode.value).toBe('search');
    expect((c.api.grouped.value.collection ?? []).length).toBe(4);
    c.dispose();
  });

  it('stays in recents mode for a bare empty box', async () => {
    const { c } = await mount();
    expect(c.api.prefix.value).toBeNull();
    expect(c.api.mode.value).toBe('recents');
    c.dispose();
  });

  it('lists only commands whose surface is actually mounted', async () => {
    const { c } = await mount({ registeredCommands: ['sidebar.toggle', 'tab.restore'] });
    c.api.open();

    c.api.setSearch('>');

    const titles = (c.api.grouped.value.command ?? []).map((r) => r.result.label);
    expect(titles).toContain('Toggle sidebar');
    expect(titles).toContain('Restore closed tab');
    expect(titles).toHaveLength(2);
    c.dispose();
  });

  it('never offers the palette’s own keys', async () => {
    const { c } = await mount({
      registeredCommands: [
        'palette.category.next',
        'palette.category.previous',
        'palette.preview.toggle',
        'palette.row.copy',
        'palette.row.secondary'
      ]
    });
    c.api.open();

    c.api.setSearch('>');

    expect(c.api.grouped.value.command ?? []).toEqual([]);
    c.dispose();
  });

  it('never offers the palette’s own toggle, or Escape, or go-to-tab-N', async () => {
    const { c } = await mount({
      registeredCommands: ['app.toggleCommandPalette', 'app.closeDialog', 'tab.goToNumber']
    });
    c.api.open();

    c.api.setSearch('>');

    expect(c.api.grouped.value.command ?? []).toEqual([]);
    c.dispose();
  });

  it('keeps commands OUT of the default search', async () => {
    // Mixing them in would put "Close tab" above your tabs the moment you typed `clo`.
    const { c } = await mount({ registeredCommands: ['sidebar.toggle'] });
    c.api.open();

    c.api.setSearch('toggle');

    expect(c.api.counts.value.command).toBeUndefined();
    c.dispose();
  });

  it('runs a command through deps and closes, without going near onNavigate', async () => {
    const { c, keybindings, onNavigate, onClose } = await mount({
      registeredCommands: ['sidebar.toggle']
    });
    c.api.open();
    c.api.setSearch('>toggle');

    c.api.select('command:sidebar.toggle');

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNavigate).not.toHaveBeenCalled();
    // Deferred one macrotask: the palette is an overlay, and a command that opens a modal or
    // moves focus must not do it underneath one.
    expect(keybindings.runCommand).not.toHaveBeenCalled();
    await flush();
    expect(keybindings.runCommand).toHaveBeenCalledWith('sidebar.toggle');
    c.dispose();
  });

  it('lists a tab command only when the current tab is of its type, and names the tab', async () => {
    const meta = {
      t1: { type: 'query', title: 'shop:orders', connectionId: 'c1' },
      t2: { type: 'markdown', title: 'notes' }
    };
    const { c } = await mount({
      registeredCommands: ['query.execute', 'sidebar.toggle'],
      shell: shellWith({ t1: 'p1', t2: 'p1' }, 'p1', 't2', meta)
    });
    c.api.open();
    c.api.setSearch('>');
    expect((c.api.grouped.value.command ?? []).map((r) => fieldOf(r.result, 'commandId'))).toEqual([
      'sidebar.toggle'
    ]);

    setShell(shellWith({ t1: 'p1', t2: 'p1' }, 'p1', 't1', meta));
    c.api.open();
    c.api.setSearch('>');
    const rows = rowsOf(
      (c.api.grouped.value.command ?? []).map((r) => r.result),
      'command'
    );
    expect(rows.map((r) => r.commandId)).toEqual(['sidebar.toggle', 'query.execute']);
    expect(rows[1]?.targetTitle).toBe('shop:orders');
    expect(rows[0]?.targetTitle).toBeUndefined();
    // The row's second line and the preview name the tab.
    expect(getResultSubtitle(rows[1]!)).toContain('shop:orders');
    c.api.setSelected('command:query.execute');
    expect(c.api.preview.value?.sections).toEqual([{ label: 'Runs on', lines: ['shop:orders'] }]);
    c.dispose();
  });

  it('in a detached window, names the window’s own tab, which is in no panel', async () => {
    const { c } = await mount({
      detachedTabId: 'ot1',
      registeredCommands: ['query.execute'],
      shell: shellWith({}, 'p1', 'other')
    });
    await flush();
    c.api.open();
    c.api.setSearch('>');

    const row = c.api.grouped.value.command?.[0]?.result;
    expect(fieldOf(row, 'commandId')).toBe('query.execute');
    expect(fieldOf(row, 'targetTitle')).toBe('users dashboard');
    expect(fieldOf(row, 'targetTabId')).toBe('ot1');
    c.dispose();
  });

  it('lists Refresh collection over a query tab only, naming it', async () => {
    const meta = {
      t1: { type: 'query', title: 'shop:orders', connectionId: 'c1' },
      t2: { type: 'markdown', title: 'notes' }
    };
    const { c } = await mount({
      registeredCommands: ['query.refreshCollection'],
      shell: shellWith({ t1: 'p1', t2: 'p1' }, 'p1', 't2', meta)
    });
    c.api.open();
    c.api.setSearch('>');
    expect(c.api.grouped.value.command ?? []).toEqual([]);

    setShell(shellWith({ t1: 'p1', t2: 'p1' }, 'p1', 't1', meta));
    c.api.open();
    c.api.setSearch('>');
    expect(fieldOf(c.api.grouped.value.command?.[0]?.result, 'targetTitle')).toBe('shop:orders');
    c.dispose();
  });

  it('runs nothing when the current tab changed after the palette opened', async () => {
    const meta = {
      t1: { type: 'query', title: 'shop:orders', connectionId: 'c1' },
      t2: { type: 'query', title: 'shop:users', connectionId: 'c1' }
    };
    const { c, keybindings, toast } = await mount({
      registeredCommands: ['query.execute'],
      shell: shellWith({ t1: 'p1', t2: 'p1' }, 'p1', 't1', meta)
    });
    c.api.open();
    c.api.setSearch('>run query');

    c.api.select('command:query.execute');
    setShell(shellWith({ t1: 'p1', t2: 'p1' }, 'p1', 't2', meta));
    await flush();

    expect(keybindings.runCommand).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith('The active tab changed. Open the palette again.');
    c.dispose();
  });

  it('says so when the command’s surface has gone since the palette opened', async () => {
    const { c, keybindings, toast } = await mount({ registeredCommands: ['sidebar.toggle'] });
    c.api.open();
    keybindings.runCommand.mockReturnValue(false);
    c.api.setSearch('>toggle');

    c.api.select('command:sidebar.toggle');
    await flush();

    expect(toast.info).toHaveBeenCalledWith('That command is not available right now.');
    c.dispose();
  });
});

describe('commandPaletteController — visibleCount', () => {
  it('is the filtered count, while matchedCount stays the whole set', async () => {
    // The footer must print the filtered count, so filtering to three collections does not still
    // read "128 results".
    const { c } = await mount();
    c.api.setSearch('users');
    const total = c.api.matchedCount.value;
    expect(total).toBeGreaterThan(1);

    c.api.toggleCategory('collection');

    expect(c.api.matchedCount.value).toBe(total);
    expect(c.api.visibleCount.value).toBe(c.api.counts.value.collection);
    expect(c.api.visibleCount.value).toBeLessThan(total);
    c.dispose();
  });
});

describe('commandPaletteController — the connection filter', () => {
  const TWO = [
    {
      id: 'c1',
      name: 'Local',
      color: '#22c55e',
      databases: [{ name: 'shop', collections: [{ name: 'users' }] }]
    },
    {
      id: 'c2',
      name: 'Remote',
      databases: [{ name: 'crm', collections: [{ name: 'users' }] }]
    }
  ] as unknown as ConnectionTreeNode[];

  it('narrows the rows and the counts to one connection, and every open starts at all', async () => {
    const { c } = await mount({ connections: TWO, favorites: [], openTabs: [], closedTabs: [] });
    c.api.setSearch('users');
    expect(c.api.counts.value.collection).toBe(2);

    c.api.setConnectionFilter('c2');
    const ids = Object.values(c.api.grouped.value).flatMap((rows) =>
      (rows ?? []).map((r) => r.result.connectionId)
    );
    expect(ids).toEqual(['c2']);
    expect(c.api.counts.value.collection).toBe(1);
    expect(c.api.matchedCount.value).toBe(1);

    c.api.open();
    expect(c.api.connectionFilter.value).toBeNull();
    c.api.setConnectionFilter('c2');
    c.api.close();
    expect(c.api.connectionFilter.value).toBeNull();
    c.dispose();
  });

  it('narrows the recents too', async () => {
    const { c } = await mount({ connections: TWO });
    expect(c.api.recents.value.length).toBeGreaterThan(0);

    c.api.setConnectionFilter('c2');

    expect(c.api.recents.value).toEqual([]);
    c.dispose();
  });

  it('offers the current tab’s connection, and keeps a removed one as unavailable', async () => {
    const { c } = await mount({
      connections: TWO,
      shell: shellWith({ t1: 'p1' }, 'p1', 't1', {
        t1: { type: 'query', title: 'crm:users', connectionId: 'c2' }
      })
    });
    expect(c.api.currentConnectionId.value).toBe('c2');
    expect(c.api.connectionFilter.value).toBeNull();

    c.api.setConnectionFilter('gone');
    expect(c.api.connectionChoices.value).toEqual([
      { id: 'c1', name: 'Local', color: '#22c55e' },
      { id: 'c2', name: 'Remote' },
      { id: 'gone', name: 'Unavailable connection', unavailable: true }
    ]);
    c.api.setSearch('users');
    expect(c.api.hasResults.value).toBe(false);
    c.dispose();
  });

  it('in > mode hides a tab command whose tab is on another connection, and keeps global ones', async () => {
    const { c } = await mount({
      connections: TWO,
      registeredCommands: ['query.execute', 'sidebar.toggle'],
      shell: shellWith({ t1: 'p1' }, 'p1', 't1', {
        t1: { type: 'query', title: 'crm:users', connectionId: 'c2' }
      })
    });
    c.api.open();
    c.api.setSearch('>');
    const listed = () =>
      (c.api.grouped.value.command ?? []).map((r) => fieldOf(r.result, 'commandId'));

    c.api.setConnectionFilter('c1');
    expect(listed()).toEqual(['sidebar.toggle']);
    c.api.setConnectionFilter('c2');
    expect(listed()).toEqual(['sidebar.toggle', 'query.execute']);
    c.dispose();
  });

  it('selects the best row again when the filter changes', async () => {
    const { c } = await mount({ connections: TWO, favorites: [], openTabs: [], closedTabs: [] });
    c.api.setSearch('users');
    c.api.setSelected('collection:c1:shop:users');

    c.api.setConnectionFilter('c2');

    expect(c.api.selectionLost.value).toBe(false);
    expect(c.api.selectedId.value).toBe('collection:c2:crm:users');
    c.dispose();
  });
});

describe('commandPaletteController — equal scores', () => {
  it('orders rows of equal score by their ID, not by the order the cache gave', async () => {
    const { c } = await mount({
      connections: [
        {
          id: 'c1',
          name: 'Local',
          databases: [
            { name: 'b', collections: [{ name: 'users' }] },
            { name: 'a', collections: [{ name: 'users' }] }
          ]
        }
      ] as unknown as ConnectionTreeNode[],
      pinned: [],
      favorites: [],
      openTabs: [],
      closedTabs: []
    });

    c.api.setSearch('users');

    expect((c.api.grouped.value.collection ?? []).map((r) => r.result.id)).toEqual([
      'collection:c1:a:users',
      'collection:c1:b:users'
    ]);
    expect(c.api.groupLabels.collection).toBe('Objects');
    expect(c.api.groupLabels.database).toBe('Locations');
    c.dispose();
  });
});

/** Choosing a row runs the real navigation, with the env the palette built. */
async function useRealNavigation(): Promise<void> {
  const actual = await vi.importActual<
    typeof import('@renderer/features/commandPalette/commandPalette.navigate')
  >('@renderer/features/commandPalette/commandPalette.navigate');
  navigation.spy.mockImplementation((result: PaletteCandidate, action: PaletteActionId) =>
    actual.navigateTo(navigation.env as never, result, action)
  );
}

describe('commandPaletteController — a name that starts with @, # or >', () => {
  const NAMES = ['@audit', '#tmp', '>jobs', '"quoted"'];
  /** Each name with its first character removed, as a plain search types it. */
  const PLAIN: Record<string, string> = {
    '@audit': 'audit',
    '#tmp': 'tmp',
    '>jobs': 'jobs',
    '"quoted"': 'quoted'
  };
  const PREFIXED = [
    {
      id: 'c1',
      name: 'Local',
      // Each plain name is a collection too, so a search that drops the first character of the
      // name finds the other collection first.
      databases: [
        {
          name: 'shop',
          collections: [...NAMES, ...Object.values(PLAIN), 'orders'].map((name) => ({ name }))
        }
      ]
    }
  ] as unknown as ConnectionTreeNode[];

  it('finds the collection by its whole name in the @ mode', async () => {
    const { c } = await mount({ connections: PREFIXED });
    for (const name of NAMES) {
      c.api.setSearch(`@${name}`);
      expect(c.api.prefix.value).toBe('collection');
      expect(c.api.grouped.value.collection?.[0]?.result.id).toBe(`collection:c1:shop:${name}`);
    }
    // `@audit` is the @ mode and the term `audit`, which lists the collection `@audit` too.
    c.api.setSearch('@audit');
    expect((c.api.grouped.value.collection ?? []).map((scored) => scored.result.id)).toContain(
      'collection:c1:shop:@audit'
    );
    c.dispose();
  });

  it('finds the collection through a plain category filter, with no mode, and Enter opens it', async () => {
    const { c, onNavigate } = await mount({ connections: PREFIXED });
    for (const name of NAMES) {
      c.api.setSearch(PLAIN[name]!);
      c.api.toggleCategory('collection');
      expect(c.api.prefix.value).toBeNull();
      expect(c.api.activeCategory.value).toBe('collection');
      expect(Object.keys(c.api.grouped.value)).toEqual(['collection']);
      const id = `collection:c1:shop:${name}`;
      const ids = (c.api.grouped.value.collection ?? []).map((scored) => scored.result.id);
      expect(ids).toContain(id);

      onNavigate.mockClear();
      c.api.select(id);
      expect(onNavigate).toHaveBeenCalledWith(
        expect.objectContaining({ collectionName: name }),
        'primary'
      );
    }
    c.dispose();
  });
});

describe('commandPaletteController — telemetry', () => {
  beforeEach(() => {
    resetRollup();
    telemetry.sent.length = 0;
  });
  afterEach(() => resetRollup());

  it('sends only the usage event with the command ID, and no typed text, path or code', async () => {
    const { c, trpc } = await mount({ registeredCommands: ['sidebar.toggle'] });
    await useRealNavigation();

    // A search with a collection name and a code fragment, then a command.
    c.api.open();
    c.api.setSearch('orders db.users.find({ ssn: "123-45-6789" })');
    c.api.setSearch('>toggle');
    c.api.select('command:sidebar.toggle');
    await flush();

    // A row open: a new tab for `shop.orders`.
    c.api.open();
    c.api.setSearch('@orders');
    c.api.select('collection:c1:shop:orders');
    await flush();
    await flush();
    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledTimes(1);

    flushNow();
    expect(telemetry.sent).toEqual([
      ['palette:used', { action: 'sidebar.toggle', count_bucket: '1', window_minutes: 1 }]
    ]);
    const sent = JSON.stringify(telemetry.sent);
    for (const fragment of ['orders', 'shop', 'ssn', '123-45-6789', 'db.users', 'find', 'c1']) {
      expect(sent).not.toContain(fragment);
    }
    c.dispose();
  });
});

describe('commandPaletteController — the palette Enter opens a tab that auto-runs', () => {
  it('opens a collection as a new query tab marked to auto-run on open', async () => {
    const { c, trpc } = await mount();
    await useRealNavigation();
    c.api.open();
    c.api.setSearch('@orders');

    c.api.select('collection:c1:shop:orders');
    await flush();
    await flush();

    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledTimes(1);
    const [vars] = trpc.tab.addQuery.mutate.mock.calls[0]!;
    expect(vars).toMatchObject({ connectionId: 'c1', dbName: 'shop' });
    // The auto-run mark stays in the client, and the sidecar gets the plain create.
    expect(vars).not.toHaveProperty('allowAutorun');
    // The tab's first show consumes the mark one time, and the bridge then auto-runs it.
    expect(consumeFreshTab('tab-new')).toBe(true);
    expect(consumeFreshTab('tab-new')).toBe(false);
    c.dispose();
  });

  it('in a detached window, asks the main window to auto-run the tab, and marks nothing here', async () => {
    const { c, trpc } = await mount({ detachedTabId: 't-detached' });
    await useRealNavigation();
    c.api.open();
    c.api.setSearch('@orders');

    c.api.select('collection:c1:shop:orders');
    await flush();
    await flush();

    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledTimes(1);
    // The sidecar's push carries it to the main window, which shows the tab and marks it.
    expect(trpc.tab.addQuery.mutate.mock.calls[0]![0]).toMatchObject({ autorun: true });
    expect(consumeFreshTab('tab-new')).toBe(false);
    c.dispose();
  });

  it('in a detached window, a favorite asks the main window to auto-run it', async () => {
    const { c, trpc } = await mount({ detachedTabId: 't-detached' });
    await useRealNavigation();
    c.api.open();
    c.api.setSearch('Active Users');

    c.api.select('favorite:f1');
    await flush();
    await flush();

    expect(trpc.tab.addQuery.mutate.mock.calls[0]![0]).toMatchObject({ autorun: true });
    expect(trpc.tab.addQuery.mutate.mock.calls[0]![0]).not.toHaveProperty('allowAutorun');
    expect(consumeFreshTab('tab-new')).toBe(false);
    c.dispose();
  });

  it('opens a favorite query as a new query tab marked to auto-run on open', async () => {
    const { c, trpc } = await mount();
    await useRealNavigation();
    c.api.open();
    c.api.setSearch('Active Users');

    c.api.select('favorite:f1');
    await flush();
    await flush();

    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledTimes(1);
    expect(trpc.tab.addQuery.mutate.mock.calls[0]![0]).toMatchObject({
      connectionId: 'c1',
      dbName: 'shop',
      code: 'db.users.find({ active: true })'
    });
    expect(consumeFreshTab('tab-new')).toBe(true);
    c.dispose();
  });
});

describe('the Database type filter and the cached-object notes', () => {
  const SUMMARIES = [
    {
      id: 'c1',
      providerId: 'mongodb',
      name: 'Local',
      color: '#22c55e',
      sortOrder: 0,
      configRevision: 1,
      availability: 'available'
    },
    {
      id: 'pg1',
      providerId: 'postgresql',
      name: 'Analytics',
      color: null,
      sortOrder: 1,
      configRevision: 1,
      availability: 'available'
    }
  ];
  const pgLocator = (name: string) => ({
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'shop',
    schema: 'sales',
    name
  });
  const pgTable = (name: string) => ({
    connectionId: 'pg1',
    providerId: 'postgresql',
    locator: pgLocator(name),
    locatorKey: `k:${name}`,
    name,
    kind: 'table',
    database: 'shop',
    schema: 'sales',
    parentKey: 'sales',
    cachedAt: 1
  });
  /** Every engine's summaries and the shared local index, as the reads would give them. */
  const seed = (coverage: { parentKey: string; state: string }[] = []) => {
    providerProfilesListQuery.setData(() => SUMMARIES as never);
    cachedSqlObjectsQuery.setData(
      () =>
        ({
          objects: [pgTable('users'), pgTable('orders')],
          coverage: coverage.map((c) => ({ connectionId: 'pg1', listedAt: 1, ...c })),
          truncated: false
        }) as never
    );
  };
  const enginesOfObjects = (c: Awaited<ReturnType<typeof mount>>['c']) => [
    ...new Set((c.api.grouped.value.collection ?? []).map((r) => r.result.providerId ?? 'mongodb'))
  ];

  it('narrows the rows, the counts and the match count to one engine; All types keeps every row', async () => {
    const { c } = await mount();
    seed();
    c.api.open();
    c.api.setSearch('users');
    expect(enginesOfObjects(c).sort()).toEqual(['mongodb', 'postgresql']);
    expect(c.api.typeChoices.value).toEqual(['mongodb', 'postgresql']);
    c.api.setTypeFilter('postgresql');
    expect(enginesOfObjects(c)).toEqual(['postgresql']);
    // The counts and the match count read the same filtered rows.
    expect(c.api.counts.value.collection).toBe(1);
    const total = Object.values(c.api.counts.value).reduce((sum, n) => sum + (n ?? 0), 0);
    expect(c.api.matchedCount.value).toBe(total);
    c.api.setTypeFilter(null);
    expect(enginesOfObjects(c).sort()).toEqual(['mongodb', 'postgresql']);
    c.dispose();
  });

  it('a type change clears a connection of another engine and keeps one of the same engine', async () => {
    const { c } = await mount();
    seed();
    c.api.open();
    c.api.setConnectionFilter('c1');
    c.api.setTypeFilter('mongodb');
    expect(c.api.connectionFilter.value).toBe('c1');
    c.api.setTypeFilter('postgresql');
    expect(c.api.connectionFilter.value).toBeNull();
    // The connection filter lists the chosen engine's profiles only.
    expect(c.api.connectionChoices.value.map((choice) => choice.id)).toEqual(['pg1']);
    c.dispose();
  });

  it('resets the type on each open and on close', async () => {
    const { c } = await mount();
    seed();
    c.api.open();
    c.api.setTypeFilter('postgresql');
    c.api.close();
    expect(c.api.typeFilter.value).toBeNull();
    c.api.setTypeFilter('postgresql');
    c.api.open();
    expect(c.api.typeFilter.value).toBeNull();
    c.dispose();
  });

  it('leaves the commands alone: a type filter never hides or retargets one', async () => {
    const { c } = await mount({ registeredCommands: ['sidebar.toggle'] });
    seed();
    c.api.open();
    c.api.setTypeFilter('postgresql');
    c.api.setSearch('>');
    expect((c.api.grouped.value.command ?? []).map((r) => fieldOf(r.result, 'commandId'))).toEqual([
      'sidebar.toggle'
    ]);
    c.dispose();
  });

  it('cycles the type from the keyboard through every engine and back to All types', async () => {
    const { c } = await mount();
    seed();
    c.api.open();
    expect(c.api.cycleTypeFilter()).toBe(true);
    expect(c.api.typeFilter.value).toBe('mongodb');
    expect(c.api.cycleTypeFilter()).toBe(true);
    expect(c.api.typeFilter.value).toBe('postgresql');
    expect(c.api.cycleTypeFilter()).toBe(true);
    expect(c.api.typeFilter.value).toBeNull();
    expect(c.api.typeChord.value).toBe(formatChord('alt+KeyT'));
    providerProfilesListQuery.setData(() => [SUMMARIES[0]] as never);
    expect(c.api.cycleTypeFilter()).toBe(false);
    c.dispose();
  });

  it('Browse from a detached window asks the main window to run it; the main window marks it here', async () => {
    const browse = async (detachedTabId?: string) => {
      const { c, trpc, deps } = await mount(detachedTabId ? { detachedTabId } : {});
      const create = vi.fn(async (_vars: Record<string, unknown>) => ({ id: 'draft-new' }));
      Object.assign(trpc, { providerTabs: { create: { mutate: create } } });
      Object.assign(deps, { editorBuffer: { requestFocus: vi.fn() } });
      await useRealNavigation();
      seed();
      c.api.open();
      c.api.setSearch('users');
      c.api.select('object:postgresql:pg1:k:users');
      await flush();
      await flush();
      c.dispose();
      return { vars: create.mock.calls[0]?.[0], marked: consumeFreshTab('draft-new') };
    };
    const detached = await browse('t-detached');
    expect(detached.vars).toMatchObject({ connectionId: 'pg1', autorun: true });
    expect(detached.marked).toBe(false);
    const main = await browse();
    expect(main.vars).not.toHaveProperty('autorun');
    expect(main.marked).toBe(true);
  });

  it('hides the type filter when every profile is of one engine', async () => {
    const { c } = await mount();
    providerProfilesListQuery.setData(() => [SUMMARIES[0]] as never);
    expect(c.api.typeChoices.value).toEqual([]);
    c.dispose();
  });

  it('says the search covers cached items, and Open catalog shows the profile and lists nothing', async () => {
    const { c, deps } = await mount();
    seed([{ parentKey: 'sales', state: 'partial' }]);
    c.api.open();
    c.api.setSearch('users');
    expect(c.api.coverageNote.value).toEqual({
      text: 'Search covers cached items.',
      openCatalogFor: 'pg1'
    });
    const events = deps['events'] as ReturnType<typeof createAppEvents>;
    const shown = vi.fn();
    const off = events.navigateToConnection.on(shown);
    c.api.openCatalog('pg1');
    expect(shown).toHaveBeenCalledWith({ connectionId: 'pg1' });
    // The note's key runs the same action: Tab never reaches the button.
    c.api.open();
    c.api.setSearch('users');
    expect(c.api.noteChord.value).toBe(formatChord('mod+KeyO'));
    expect(c.api.runNoteAction()).toBe(true);
    expect(shown).toHaveBeenCalledTimes(2);
    // With no note there is nothing to run, and the key press goes on.
    c.api.setSearch('');
    expect(c.api.runNoteAction()).toBe(false);
    off();
    c.dispose();
  });

  it('says nothing of the cache above a search that matched MongoDB rows only', async () => {
    const { c } = await mount();
    seed([{ parentKey: 'sales', state: 'never' }]);
    c.api.open();
    // `shop` is a MongoDB database, and no PostgreSQL row is called so.
    c.api.setSearch('#shop');
    expect(c.api.hasResults.value).toBe(true);
    expect(c.api.coverageNote.value).toBeNull();
    c.api.setSearch('users');
    expect(c.api.coverageNote.value?.text).toBe('Search covers cached items.');
    c.dispose();
  });

  it('reads only the rows the list shows: an Open Tabs pill over a matching table has no note', async () => {
    const { c } = await mount();
    seed([{ parentKey: 'sales', state: 'never' }]);
    c.api.open();
    c.api.setSearch('users');
    expect(c.api.coverageNote.value?.text).toBe('Search covers cached items.');
    expect(c.api.availableCategories.value).toContain('openTab');
    c.api.toggleCategory('openTab');
    expect(c.api.coverageNote.value).toBeNull();
    c.dispose();
  });

  it('says nothing above a search whose SQL catalogs are cached whole', async () => {
    const { c } = await mount();
    seed([
      { parentKey: 'sales', state: 'complete' },
      { parentKey: 'root', state: 'complete' }
    ]);
    c.api.open();
    c.api.setSearch('users');
    expect(c.api.coverageNote.value).toBeNull();
    c.api.setSearch('zzzz');
    expect(c.api.emptyNote.value).toEqual({ text: 'No matching cached items.' });
    c.dispose();
  });

  it('Enter on a pinned object a listing found gone keeps the palette open', async () => {
    const { c, onClose } = await mount();
    providerProfilesListQuery.setData(() => SUMMARIES as never);
    cachedSqlObjectsQuery.setData(() => ({ objects: [], coverage: [], truncated: false }) as never);
    setSqlPins([
      {
        id: 'pp:gone',
        connectionId: 'pg1',
        providerId: 'postgresql',
        displayName: 'sales.gone',
        pinnedAt: '2026-11-01T00:00:00.000Z',
        state: 'unavailable',
        locator: pgLocator('gone')
      }
    ]);
    c.api.open();
    c.api.setSearch('gone');
    const row = (c.api.grouped.value.collection ?? [])[0]?.result;
    expect(asKind(row, 'sqlObject').object.availability).toBe('unavailable');
    c.api.select(row?.id ?? '');
    expect(onClose).not.toHaveBeenCalled();
    expect(navigation.spy).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('commandPaletteController — the log commands', () => {
  const LOGS = ['logs.open', 'logs.failedAttempts'] as CommandId[];
  const commandIds = (c: {
    api: { grouped: { value: Record<string, { result: PaletteCandidate }[]> } };
  }) =>
    Object.values(c.api.grouped.value)
      .flat()
      .map((scored) => fieldOf(scored.result, 'commandId') as string | undefined);

  it('lists the log commands in the main window while their handlers are registered', async () => {
    const { c } = await mount({ registeredCommands: LOGS });
    c.api.open();
    c.api.setSearch('>');
    expect(commandIds(c)).toEqual(expect.arrayContaining(['logs.open', 'logs.failedAttempts']));
    c.dispose();
  });

  it('lists none in a detached window, which has no Logs window', async () => {
    const { c } = await mount({ registeredCommands: LOGS, detachedTabId: 't-detached' });
    c.api.open();
    c.api.setSearch('>');
    expect(commandIds(c).filter((id) => id?.startsWith('logs.'))).toEqual([]);
    c.dispose();
  });
});

/** No chords: the Enter verb is what the case compares. */
const NO_ACTION_CHORDS = { enter: '', modEnter: '', modC: '' };

describe('commandPaletteController — one name, three kinds', () => {
  it('a tab, a favorite and a collection named orders are three rows with three Enter intents', async () => {
    const { c, onNavigate } = await mount({
      connections: CONNECTIONS,
      openTabs: [
        {
          id: 'ot-orders',
          type: 'query',
          title: 'orders',
          data: { connectionId: 'c1', dbName: 'shop' },
          code: 'db.orders.find({})',
          closedAt: null,
          createdAt: new Date('2026-01-02')
        }
      ],
      favorites: [
        {
          id: 'f-orders',
          name: 'orders',
          code: 'db.orders.find({ open: true })',
          type: 'query',
          connectionId: 'c1',
          dbName: 'shop'
        }
      ] as unknown as FavoriteQueryRow[]
    });
    c.api.open();
    c.api.setSearch('orders');
    const rows = Object.values(c.api.grouped.value)
      .flat()
      .map((scored) => scored.result)
      .filter((result) => /orders/.test(result.id));
    const byKind = new Map(rows.map((row) => [row.category, row]));
    expect([...byKind.keys()].sort()).toEqual(['collection', 'favoriteQuery', 'openTab']);

    // Three different Enter verbs, and each Enter hands its own row on, not a merged one.
    const verbs = [...byKind.values()].map(
      (row) => rowActions(row, NO_ACTION_CHORDS).find((a) => a.id === 'primary')?.label
    );
    expect(new Set(verbs).size).toBe(3);
    for (const row of byKind.values()) {
      c.api.open();
      c.api.setSearch('orders');
      c.api.select(row.id);
      expect(onNavigate).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: row.id, category: row.category }),
        'primary'
      );
    }
    c.dispose();
  });
});
