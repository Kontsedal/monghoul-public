import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisListingFacts } from '@renderer/data/queries/catalog/redisCatalog';
import {
  isRedisNavigation,
  type RedisNavigationApi,
  redisNavigationController
} from '@renderer/features/sidebar/providerTrees/redis/sidebar.redisNavigation';
import {
  buildRedisRoot,
  redisDatabaseTitle,
  redisListingNotes
} from '@renderer/features/sidebar/providerTrees/redis/sidebar.redisRows';
import { createRedisTree } from '@renderer/features/sidebar/providerTrees/redis/sidebar.redisTree';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import { SHIPPED_NAVIGATION } from '@renderer/workspace/providers/navigation/providerNavigationRegistry';
import type {
  RedisCountSource,
  RedisDatabaseItem,
  RedisDatabasePage
} from '@shared/providers/redis/redisCatalog';
import type { RedisDatabaseLocator } from '@shared/providers/redis/redisLocator';
import {
  redisEntryRowId,
  redisResourceRowId,
  redisRevealPath
} from '@shared/providers/redis/redisNavigation';
import { describe, expect, it, vi } from 'vitest';

/**
 * Redis's navigation member, rows and tree. A fake catalog keeps the server's databases and the
 * sidecar's cache, as SQLite's cases do (`sidebar.sqliteNavigation.client.test.ts`).
 */

const CONNECTION = 'rd1';
const ROOT = `connection:${CONNECTION}`;

const locatorOf = (database: number): RedisDatabaseLocator => ({
  version: 1,
  providerId: 'redis',
  kind: 'database',
  database
});

function item(database: number, keys: number, expires: number, source: RedisCountSource = 'info') {
  return {
    id: redisResourceRowId(CONNECTION, locatorOf(database)),
    locator: locatorOf(database),
    kind: 'database',
    name: String(database),
    parentKey: 'root',
    hasChildren: true,
    metadata: { keys, expires, source }
  } satisfies RedisDatabaseItem;
}

const SERVER: RedisDatabaseItem[] = [item(0, 24, 3), item(1, 200_000, 0), item(15, 1, 0)];

const FACTS: RedisListingFacts = {
  databases: 16,
  databasesAssumed: false,
  own: 0,
  counts: 'info',
  counted: 16,
  cut: false
};

/** The fake sidecar: the server, the cache, and every request. */
function fakeCatalog(
  facts: Partial<RedisListingFacts> = {},
  items = SERVER,
  /** The cache a past run of the sidecar left: rows, with no facts in memory. */
  kept: RedisDatabaseItem[] | null = null
) {
  let cached: RedisDatabaseItem[] | null = kept;
  let known = false;
  const requests: { refresh: boolean }[] = [];
  const failures: Error[] = [];
  const redisListDatabases = vi.fn(
    async (input: { connectionId: string; refresh: boolean }): Promise<RedisDatabasePage> => {
      requests.push({ refresh: input.refresh });
      // A failure is the server's: a cached read never reaches it.
      const failure = input.refresh ? failures.shift() : undefined;
      if (failure) throw failure;
      // The sidecar lists the server on a refresh; a cached read with no cache says `never`, and
      // it has the facts only after a listing of this run.
      if (input.refresh) {
        cached = [...items];
        known = true;
      }
      return {
        providerId: 'redis',
        items: cached ?? [],
        ...FACTS,
        ...facts,
        observedAt: 1,
        complete: cached !== null,
        coverage: cached === null ? 'never' : 'complete',
        listedAt: cached === null ? null : 1,
        factsKnown: known
      };
    }
  );
  return { requests, failures, redisListDatabases };
}

function setup(
  options: {
    facts?: Partial<RedisListingFacts>;
    items?: RedisDatabaseItem[];
    kept?: RedisDatabaseItem[];
  } = {}
) {
  const catalog = fakeCatalog(options.facts, options.items, options.kept ?? null);
  const passwords: string[] = [];
  const trpc = {
    providerProfiles: {
      list: {
        query: async () => [
          {
            id: CONNECTION,
            providerId: 'redis',
            name: 'Sessions',
            color: '#dc2626',
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ]
      },
      setSessionPassword: {
        mutate: async (input: { password: string }) => {
          passwords.push(input.password);
        }
      }
    },
    uiState: {
      getProviderState: { query: async () => ({ tree: null, navigation: null }) },
      setProviderNavigation: { mutate: async () => {} }
    },
    providerCatalog: { redisListDatabases: { query: catalog.redisListDatabases } },
    // The key browser's open: a new tab of the database.
    redisTabs: {
      open: { mutate: vi.fn(async () => ({ tab: { id: 'kt1' }, existed: false })) },
      openConsole: { mutate: vi.fn(async () => ({ tab: { id: 'ct1' } })) }
    }
  };
  const expandedItems = signal<readonly string[]>([]);
  const toast = { error: vi.fn(), info: vi.fn(), success: vi.fn() };
  const ask = vi.fn(async (): Promise<string | null> => 'secret');
  const deps = { trpc, toast, passwordPrompt: { ask } } as never;
  const c = createTestController(redisNavigationController, {
    deps,
    props: {
      connectionId: CONNECTION,
      expandedItems,
      expandItems: (ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids])
    }
  });
  const api = c.api as RedisNavigationApi;
  const navigation = {
    members: signal([api]),
    member: (id: string) => (id === CONNECTION ? api : undefined),
    isSuspended: () => false
  } as unknown as NavigationHost;
  const treeExpand = vi.fn((ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]));
  const treeDef = defineController((ctx) =>
    createRedisTree(ctx, { navigation, searchTerm: signal(''), expandItems: treeExpand })
  );
  const treeController = createTestController(treeDef, { deps, props: undefined as never });
  const tree = treeController.api;
  const expand = (...ids: string[]) => expandedItems.set([...expandedItems.peek(), ...ids]);
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const root = () => tree.roots.peek().get(CONNECTION)?.row as SidebarRow;
  const dispose = () => {
    treeController.dispose();
    c.dispose();
  };
  return {
    api,
    tree,
    catalog,
    expand,
    settle,
    root,
    toast,
    ask,
    passwords,
    treeExpand,
    dispose,
    deps,
    trpc
  };
}

const labels = (rows: readonly SidebarRow[] | undefined) =>
  (rows ?? []).map((row) =>
    row.label.kind === 'name'
      ? `${row.label.text}${row.suffix?.count === undefined ? '' : ` (${row.suffix.count})`}`
      : row.label.kind === 'status'
        ? row.label.line.text
        : ''
  );

describe('Redis navigation', () => {
  it('ships as a tree member, and lists nothing while the root is closed', async () => {
    expect(SHIPPED_NAVIGATION.modeOf('redis')).toBe('tree');
    const t = setup();
    await t.settle();
    expect(t.catalog.requests).toEqual([]);
    expect(isRedisNavigation(t.api)).toBe(true);
    t.expand(ROOT);
    await t.settle();
    // The cache had nothing, so the member lists the server once and reads the cache again.
    expect(t.catalog.requests).toEqual([{ refresh: false }, { refresh: true }, { refresh: false }]);
    t.dispose();
  });

  it('the root says Redis to a screen reader, and each database shows its count and two entry rows', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const root = t.root();
    expect(root.label).toMatchObject({ text: 'Sessions', quiet: 'Redis' });
    const children = root.children ?? [];
    expect(labels(children)).toEqual(['db0 (24)', 'db1 (200000)', 'db15 (1)']);
    expect(children.map((row) => row.id)).toEqual(SERVER.map((one) => one.id));
    expect(children[0]?.label).toMatchObject({ spoken: 'database 0' });
    expect(children.every((row) => row.expandable && !row.opensFromChevron)).toBe(true);
    const entries = children[0]?.children ?? [];
    expect(labels(entries)).toEqual(['Browse keys', 'Command console']);
    expect(entries.map((row) => row.id)).toEqual([
      redisEntryRowId(CONNECTION, 0, 'browse'),
      redisEntryRowId(CONNECTION, 0, 'console')
    ]);
    expect(entries.map((row) => (row.icon as { catalog?: string }).catalog)).toEqual([
      'browse',
      'console'
    ]);
    // An entry row is a leaf: it opens nothing below it.
    expect(entries.some((row) => row.expandable)).toBe(false);
    t.dispose();
  });

  it("a database's tooltip names its keys and its keys with an expiry", () => {
    expect(SERVER.map((one) => redisDatabaseTitle(one, FACTS))).toEqual([
      'db0 · 24 keys, 3 with an expiry',
      'db1 · 200,000 keys',
      'db15 · 1 key'
    ]);
    expect(redisDatabaseTitle(item(0, 0, 0), FACTS)).toBe('db0 · 0 keys');
    expect(redisDatabaseTitle(item(0, 0, 0, 'none'), FACTS)).toBe('db0 · keys not counted');
    // A cached count, with no facts of this run, says when it was read.
    const at = new Date(2026, 9, 31, 9, 5).getTime();
    expect(redisDatabaseTitle(item(1, 7, 0), undefined, at)).toBe(
      'db1 · 7 keys · counted Oct 31, 2026, 9:05 AM'
    );
    expect(redisDatabaseTitle(item(1, 7, 0), FACTS, at)).toBe('db1 · 7 keys');
  });

  it('a count nobody read shows no count: `none`, or past `counted` and not the own database', async () => {
    const t = setup({
      facts: { counts: 'dbsize', counted: 2, own: 15 },
      items: [item(0, 5, 0, 'dbsize'), item(3, 0, 0, 'dbsize'), item(15, 7, 0, 'dbsize')]
    });
    t.expand(ROOT);
    await t.settle();
    // db3 is past `counted`, so a note says where DBSIZE stopped.
    expect(labels(t.root().children)).toEqual([
      'Key counts stop at db1.',
      'db0 (5)',
      'db3',
      'db15 (7)'
    ]);
    t.dispose();
  });

  it('the facts add their notes after the shared line', async () => {
    expect(redisListingNotes(undefined)).toEqual([]);
    expect(redisListingNotes(FACTS)).toEqual([]);
    expect(
      redisListingNotes({ ...FACTS, cut: true, databasesAssumed: true, counts: 'none' })
    ).toEqual([
      'Showing the first 1,024 databases.',
      'The server may have more databases.',
      'Key counts need the INFO or DBSIZE permission.'
    ]);
    const t = setup({
      facts: { counts: 'none', databasesAssumed: true },
      items: [item(0, 0, 0, 'none')]
    });
    t.expand(ROOT);
    await t.settle();
    expect(labels(t.root().children)).toEqual([
      'The server may have more databases.',
      'Key counts need the INFO or DBSIZE permission.',
      'db0'
    ]);
    t.dispose();
  });

  it('the notes follow a shared line: a failed refresh over a cached list', async () => {
    const t = setup({ facts: { databasesAssumed: true } });
    t.expand(ROOT);
    await t.settle();
    t.catalog.failures.push(new Error('ECONNRESET'));
    t.tree.refresh(ROOT);
    await t.settle();
    expect(labels(t.root().children)).toEqual([
      'Cached list. The last refresh failed',
      'The server may have more databases.',
      'db0 (24)',
      'db1 (200000)',
      'db15 (1)'
    ]);
    t.dispose();
  });

  it('an empty server says No databases; a failure says Could not list with a Retry', async () => {
    const t = setup({ items: [] });
    t.expand(ROOT);
    await t.settle();
    expect(labels(t.root().children)).toEqual(['No databases']);
    t.dispose();

    const f = setup();
    f.catalog.failures.push(new Error('ECONNREFUSED'));
    f.expand(ROOT);
    await f.settle();
    const status = f.root().children?.[0];
    expect(labels([status as SidebarRow])).toEqual(['Could not list']);
    expect(f.tree.targetOf(status?.id ?? '')).toMatchObject({
      type: 'catalogStatus',
      connectionId: CONNECTION,
      action: 'retry'
    });
    f.dispose();
  });

  it('a profile that saves no password asks once, then lists again', async () => {
    const t = setup();
    t.catalog.failures.push(new Error('PASSWORD_REQUIRED'));
    t.expand(ROOT);
    await t.settle();
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.passwords).toEqual(['secret']);
    expect(labels(t.root().children)).toEqual(['db0 (24)', 'db1 (200000)', 'db15 (1)']);
    t.dispose();
  });

  it('a cancelled password prompt says Password needed', async () => {
    const t = setup();
    t.ask.mockResolvedValueOnce(null);
    t.catalog.failures.push(new Error('PASSWORD_REQUIRED'));
    t.expand(ROOT);
    await t.settle();
    expect(labels(t.root().children)).toEqual(['Password needed']);
    t.dispose();
  });

  it('Refresh from a database or an entry row lists the server again; a closed root opens', async () => {
    const t = setup();
    expect(t.tree.refresh(ROOT)).toBe(true);
    expect(t.treeExpand).toHaveBeenCalledWith([ROOT]);
    await t.settle();
    // The Refresh of the closed root is its first listing's: one server read, no second.
    expect(t.catalog.requests).toEqual([{ refresh: false }, { refresh: true }, { refresh: false }]);
    const db1 = redisResourceRowId(CONNECTION, locatorOf(1));
    expect(t.tree.refresh(db1)).toBe(true);
    expect(t.tree.refresh(redisEntryRowId(CONNECTION, 1, 'console'))).toBe(true);
    await t.settle();
    expect(t.catalog.requests.filter((one) => one.refresh)).toHaveLength(3);
    expect(t.tree.refresh('pr:unknown')).toBe(false);
    t.dispose();
  });

  it('owns its rows; a database opens on a click; a root and a database have a target', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const db0 = redisResourceRowId(CONNECTION, locatorOf(0));
    const browse = redisEntryRowId(CONNECTION, 0, 'browse');
    expect([ROOT, db0, browse].map((id) => t.tree.owns(id))).toEqual([true, true, true]);
    expect(t.tree.owns('connection:other')).toBe(false);
    expect(t.tree.owns(redisEntryRowId(CONNECTION, 4, 'browse'))).toBe(false);
    expect(t.tree.isExpandable(db0)).toBe(true);
    expect(t.tree.isExpandable(browse)).toBe(false);
    expect(t.tree.targetOf(ROOT)).toEqual({
      type: 'redisRoot',
      connectionId: CONNECTION,
      configRevision: 1,
      connectionName: 'Sessions',
      rowId: ROOT
    });
    const database = t.tree.targetOf(db0);
    expect(database).toEqual({
      type: 'redisDatabase',
      connectionId: CONNECTION,
      configRevision: 1,
      rowId: db0,
      locator: locatorOf(0)
    });
    // An entry row has no menu, but its tree knows its connection (Shift+F5, 2.2.0).
    expect(t.tree.targetOf(browse)).toBeNull();
    expect([ROOT, db0, browse].map((id) => t.tree.connectionOf(id))).toEqual([
      CONNECTION,
      CONNECTION,
      CONNECTION
    ]);
    expect(t.tree.connectionOf(redisEntryRowId(CONNECTION, 4, 'browse'))).toBeUndefined();
    expect(t.tree.isLive(database as never)).toBe(true);
    expect(t.tree.isLive({ ...(database as object), configRevision: 2 } as never)).toBe(false);
    expect(
      t.tree.isLive({
        ...(database as object),
        rowId: redisResourceRowId(CONNECTION, locatorOf(4))
      } as never)
    ).toBe(false);
    expect(t.tree.profileOf(CONNECTION)).toEqual({ configRevision: 1, name: 'Sessions' });
    t.dispose();
  });

  it('Browse keys opens the key browser of its database; Command console opens a new console', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    expect(t.tree.openEntry(redisEntryRowId(CONNECTION, 15, 'browse'))).toBe(true);
    await t.settle();
    expect(t.trpc.redisTabs.open.mutate).toHaveBeenCalledWith({
      connectionId: CONNECTION,
      database: 15
    });
    expect(t.toast.info).not.toHaveBeenCalled();
    expect(t.tree.openEntry(redisEntryRowId(CONNECTION, 15, 'console'))).toBe(true);
    await t.settle();
    expect(t.trpc.redisTabs.open.mutate).toHaveBeenCalledTimes(1);
    expect(t.trpc.redisTabs.openConsole.mutate).toHaveBeenCalledWith({
      connectionId: CONNECTION,
      database: 15
    });
    // Each open adds a console.
    expect(t.tree.openEntry(redisEntryRowId(CONNECTION, 15, 'console'))).toBe(true);
    await t.settle();
    expect(t.trpc.redisTabs.openConsole.mutate).toHaveBeenCalledTimes(2);
    expect(t.toast.info).not.toHaveBeenCalled();
    expect(t.tree.openEntry(redisResourceRowId(CONNECTION, locatorOf(15)))).toBe(false);
    expect(t.tree.openEntry(ROOT)).toBe(false);
    expect(t.api.entryOf(redisEntryRowId(CONNECTION, 1, 'console'))).toEqual({
      database: 1,
      entry: 'console'
    });
    t.dispose();
  });

  it("a hover card's row: the root with its listing, a database, and none for an entry row", async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    const root = t.tree.previewRowOf(ROOT);
    expect(root).toMatchObject({ connectionId: CONNECTION, connectionName: 'Sessions' });
    expect(root?.item).toBeUndefined();
    expect(root?.listing?.facts?.databases).toBe(16);
    const db1 = redisResourceRowId(CONNECTION, locatorOf(1));
    expect(t.tree.previewRowOf(db1)?.item?.metadata.keys).toBe(200_000);
    expect(t.tree.previewRowOf(redisEntryRowId(CONNECTION, 1, 'browse'))).toBeUndefined();
    expect(t.tree.previewRowOf('pr:unknown')).toBeUndefined();
    expect(t.tree.previewRowOf('connection:other')).toBeUndefined();
    t.dispose();
  });

  it("Reveal opens the root and focuses the database, a key's too", async () => {
    const t = setup();
    await t.settle();
    const key = {
      version: 1 as const,
      providerId: 'redis' as const,
      kind: 'key' as const,
      database: 1,
      key: { base64: 'YQ==' }
    };
    expect(await t.tree.revealOf(CONNECTION, key)).toEqual({
      open: [ROOT],
      row: redisResourceRowId(CONNECTION, locatorOf(1))
    });
    expect(redisRevealPath(CONNECTION, locatorOf(1))).toEqual(redisRevealPath(CONNECTION, key));
    expect(await t.tree.revealOf('gone', key)).toEqual({ hidden: 'The connection is gone.' });
    t.dispose();
  });

  it('a listed root that holds no row of the database says it is hidden', async () => {
    const t = setup();
    t.expand(ROOT);
    await t.settle();
    expect(await t.tree.revealOf(CONNECTION, locatorOf(5))).toEqual({
      hidden: 'db5 has no keys, so the list does not show it.'
    });
    expect(await t.tree.revealOf(CONNECTION, locatorOf(1))).toEqual({
      open: [ROOT],
      row: redisResourceRowId(CONNECTION, locatorOf(1))
    });
    t.dispose();
  });

  it('the filter shows a root by its name only', () => {
    const input = {
      connectionId: CONNECTION,
      name: 'Sessions',
      color: undefined,
      typeLabel: 'Redis',
      source: undefined
    };
    expect(buildRedisRoot({ ...input, searchTerm: 'sess' })?.row.children).toEqual([]);
    expect(buildRedisRoot({ ...input, searchTerm: 'db0' })).toBeNull();
  });

  it('after a restart the cached rows show their counts, with no note and no server read', async () => {
    // The facts a listing of this run would read hold a note; a cached read has none.
    const t = setup({
      kept: [item(0, 24, 3), item(3, 9, 0, 'none')],
      facts: { databasesAssumed: true }
    });
    t.expand(ROOT);
    await t.settle();
    expect(t.catalog.requests).toEqual([{ refresh: false }]);
    expect(labels(t.root().children)).toEqual(['db0 (24)', 'db3']);
    t.dispose();
  });

  it('F5 on a note line lists the databases, and the line has no menu', async () => {
    const t = setup({ facts: { databasesAssumed: true } });
    t.expand(ROOT);
    await t.settle();
    const note = t.root().children?.[0];
    expect(labels([note as SidebarRow])).toEqual(['The server may have more databases.']);
    const parent = (note?.id ?? '').slice('status:'.length);
    expect(t.tree.owns(parent)).toBe(true);
    expect(t.tree.refresh(note?.id ?? '')).toBe(true);
    expect(t.tree.targetOf(note?.id ?? '')).toBeNull();
    await t.settle();
    expect(t.catalog.requests.filter((one) => one.refresh)).toHaveLength(2);
    t.dispose();
  });

  it('Refresh on a root that never opened opens it, and lists the server', async () => {
    const t = setup();
    const navigation = {
      members: signal([]),
      member: () => undefined,
      isSuspended: () => false
    } as unknown as NavigationHost;
    const expandItems = vi.fn();
    const def = defineController((ctx) =>
      createRedisTree(ctx, { navigation, searchTerm: signal(''), expandItems })
    );
    const c = createTestController(def, { deps: t.deps, props: undefined as never });
    await t.settle();
    expect(c.api.refresh(ROOT)).toBe(true);
    expect(expandItems).toHaveBeenCalledWith([ROOT]);
    expect(c.api.refresh('connection:other')).toBe(false);
    c.dispose();
    t.dispose();
    // The member the open builds lists the server after the cached read; the next one does not.
    const opened = setup({ kept: [item(0, 24, 3)] });
    opened.expand(ROOT);
    await opened.settle();
    expect(opened.catalog.requests).toEqual([
      { refresh: false },
      { refresh: true },
      { refresh: false }
    ]);
    opened.dispose();
    const next = setup({ kept: [item(0, 24, 3)] });
    next.expand(ROOT);
    await next.settle();
    expect(next.catalog.requests).toEqual([{ refresh: false }]);
    next.dispose();
  });

  it('DBSIZE counts that stop say where', () => {
    const facts = { ...FACTS, counts: 'dbsize' as const, counted: 4, own: 0 };
    expect(redisListingNotes(facts, [item(0, 1, 0, 'dbsize'), item(3, 1, 0, 'dbsize')])).toEqual(
      []
    );
    expect(redisListingNotes(facts, [item(0, 1, 0, 'dbsize'), item(9, 0, 0, 'none')])).toEqual([
      'Key counts stop at db3.'
    ]);
    expect(redisListingNotes({ ...facts, counted: 0 }, [item(9, 0, 0, 'none')])).toEqual([
      'Key counts need the INFO permission.'
    ]);
  });
});
