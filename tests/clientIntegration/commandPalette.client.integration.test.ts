/**
 * The command palette.
 *
 * `BRANCHES.md` calls the feature **pure T**: a search over data the root already holds. That
 * is true of the scoring, and it is exactly why the interesting part is **S**: the five lists it
 * searches are five real subscriptions (`connectionTree.get`, `providerCatalog.listPins`,
 * `favoriteQueries.getAll`, `tab.search`, `tab.listClosedTabs`), so an item exists in the palette
 * only because the sidecar holds the row behind it: a pinned collection, a saved favourite, an
 * open tab, a tab someone closed.
 *
 * The two pushed commands (`onNavigate` / `onClose`, App's own callbacks) are recorded here:
 * they are the palette's only exit, so `select` cannot be driven without them.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`. The
 * cached SQL object cases also use the PostgreSQL, ClickHouse and Redis fixtures when they are up,
 * and a SQLite file of their own.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import type { PaletteCandidate } from '@renderer/features/commandPalette/commandPalette.types';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import { CATALOG_TOKEN_INVALID } from '@shared/providers/providerErrors';
import {
  arrangeConnection,
  type ConnectedCollection,
  openCollectionTab
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { installModalCatalog, resetModalCatalog } from '@tests/clientIntegration/modalCatalog';
import { type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { createTestTrpcClient } from '@tests/clientIntegration/testTrpcClient';
import { fieldOf, rowsOf } from '@tests/helpers/client/paletteRows';
import { installPublishedServices } from '@tests/helpers/client/publishedServices';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import {
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { restartSidecar, startSidecar } from '../../scripts/lib/appSidecar';

/**
 * The palette runs its navigation itself now. The spy stands in for `navigateTo`, so a case sees
 * which row was chosen with which verb, as it saw the pushed `onNavigate` before; `offersRow` stays
 * real.
 */
const navigation = vi.hoisted(() => ({ spy: vi.fn(), real: false }));
vi.mock('@renderer/features/commandPalette/commandPalette.navigate', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('@renderer/features/commandPalette/commandPalette.navigate')
    >();
  return {
    ...original,
    // `real` runs the app's own navigation, for the cases that check what a choice opens.
    navigateTo: (env: unknown, result: unknown, action: unknown) =>
      navigation.real
        ? original.navigateTo(env as never, result as never, action as never)
        : navigation.spy(result, action)
  };
});

const PRIMARY_COLLECTION = 'orders';

/**
 * Sixty collections in one database, because the display cap is fifty: a search that matches
 * every one of them is the only way to reach the cap and the `isCapped` gauge behind it.
 */
const BULK = Object.fromEntries(
  Array.from({ length: 60 }, (_, i) => [`bulk${String(i).padStart(2, '0')}`, []])
) as Record<string, Record<string, unknown>[]>;

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let palette: ReturnType<IntegrationHarness['root']['api']['ensureCommandPalette']>;
let navigated: PaletteCandidate[];
let closes: number;

/** A long line whose match sits past the lead window — the snippet's two windowing arms. */
const LONG_CODE = `db.collection('${PRIMARY_COLLECTION}').aggregate([{ $match: { archived: false, region: 'emea', channel: 'web', tier: 'gold' } }, { $group: { _id: '$region', unusualBeacon: { $sum: 1 } } }])`;

function results(): PaletteCandidate[] {
  return Object.values(palette.grouped.peek())
    .flat()
    .map((scored) => scored.result);
}

beforeAll(async () => {
  fixture = await seedDatabase('palette', {
    [PRIMARY_COLLECTION]: [{ _id: 'o1', region: 'eu' }],
    ...BULK
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'command-palette',
    dbName: fixture.dbName,
    collectionName: PRIMARY_COLLECTION
  });

  // An open tab, a favourite of each kind and a pinned collection — one row per item type the
  // palette can offer.
  await openCollectionTab(harness, target);
  await harness.trpc.favoriteQueries.add.mutate({
    type: 'query',
    name: 'Unusual beacon report',
    code: LONG_CODE,
    connectionId: target.connectionId,
    dbName: fixture.dbName
  });
  await harness.trpc.favoriteQueries.add.mutate({
    type: 'markdown',
    name: 'Runbook notes',
    code: '# how to run the thing'
  });
  await harness.trpc.providerCatalog.pin.mutate({
    connectionId: target.connectionId,
    locator: {
      providerId: 'mongodb',
      version: 1,
      kind: 'collection',
      database: fixture.dbName,
      collection: PRIMARY_COLLECTION
    }
  });
  // Neither write broadcasts (both are "the app's own writer refreshes its window"), so the
  // arrangement asks through the app's own refreshes.
  await favoriteQueriesQuery.invalidate();
  await pinnedCollectionsQuery.invalidate();

  palette = harness.root.api.ensureCommandPalette();
  navigated = [];
  closes = 0;
  navigation.spy.mockImplementation((result: PaletteCandidate) => {
    navigated.push(result);
  });
  palette.onCloseCommand.set(() => {
    closes += 1;
  });
  palette.open();
  await waitFor(() => palette.recents.peek().length > 0, { label: 'the palette’s first items' });
  // The database and collection rows come from the palette's own read of the cached rows
  // which lands after the open; the cases below search them synchronously.
  palette.setSearch(PRIMARY_COLLECTION);
  await waitFor(() => results().some((result) => result.category === 'collection'), {
    label: 'the cached rows'
  });
  palette.setSearch('');
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the empty-query view', () => {
  it('offers the open tabs, then what was closed, then the favourites', () => {
    expect(palette.mode.peek()).toBe('recents');
    const recents = palette.recents.peek();
    expect(recents.length).toBeGreaterThan(0);
    expect(recents.length).toBeLessThanOrEqual(10);
    // The three passes run in order, so an open tab can never sit below a favourite.
    const order = recents.map((r) => r.result.category);
    const firstFavourite = order.indexOf('favoriteQuery');
    const lastTab = order.lastIndexOf('openTab');
    expect(firstFavourite).toBeGreaterThan(lastTab);
    // A recents row is unscored and unhighlighted — it is a suggestion, not a match.
    expect(recents[0]?.score).toBe(0);
    expect(recents[0]?.titlePositions).toEqual([]);
    expect(recents[0]?.snippet).toBeNull();

    // The counters read the recents list while there is no query, and the cap gauge is off.
    expect(palette.matchedCount.peek()).toBe(recents.length);
    expect(palette.hasResults.peek()).toBe(true);
    expect(palette.isCapped.peek()).toBe(false);
    expect(palette.grouped.peek()).toEqual({});
  });
});

describe('searching', () => {
  it('matches a title, a breadcrumb and a line of code', () => {
    palette.setSearch('orders');
    expect(palette.mode.peek()).toBe('search');
    const byId = new Map(
      Object.values(palette.grouped.peek())
        .flat()
        .map((scored) => [scored.result.id, scored])
    );

    // The collection itself matches by TITLE, and it is pinned, so it outscores the database
    // row that only matches through its breadcrumb.
    const collection = byId.get(
      `collection:${target.connectionId}:${fixture.dbName}:${PRIMARY_COLLECTION}`
    );
    expect(collection).toBeDefined();
    expect(collection?.result.isPinned).toBe(true);
    expect(collection?.titlePositions.length).toBeGreaterThan(0);

    // `unusualBeacon` matches the favourite's CODE — and its title too, because the matcher
    // is a subsequence one ("**Unusual** **beacon**" contains every character in order).
    palette.setSearch('unusualBeacon');
    const both = Object.values(palette.grouped.peek())
      .flat()
      .find(
        (scored) =>
          scored.result.kind === 'favorite' && scored.result.label === 'Unusual beacon report'
      );
    expect(both?.titlePositions.length).toBeGreaterThan(0);
    expect(both?.snippet).not.toBeNull();

    // A term that appears ONLY in the code carries a snippet and no title positions —
    // windowed around the match, with an ellipsis at each end that was cut.
    palette.setSearch('archived');
    const favourite = Object.values(palette.grouped.peek())
      .flat()
      .find(
        (scored) =>
          scored.result.kind === 'favorite' && scored.result.label === 'Unusual beacon report'
      );
    expect(favourite).toBeDefined();
    expect(favourite?.titlePositions).toEqual([]);
    expect(favourite?.snippet?.text.startsWith('…')).toBe(true);
    expect(favourite?.snippet?.text.endsWith('…')).toBe(true);
    expect(favourite?.snippet?.text.length).toBeLessThanOrEqual(92);
    expect(favourite?.snippet?.positions).toHaveLength('archived'.length);

    // Nothing matches at all: no groups, no categories, and the empty-state gauge.
    palette.setSearch('zzz-nothing-here');
    expect(palette.grouped.peek()).toEqual({});
    expect(palette.availableCategories.peek()).toEqual([]);
    expect(palette.hasResults.peek()).toBe(false);
    expect(palette.matchedCount.peek()).toBe(0);
  });

  it('ranks a run of characters above a scattered subsequence', () => {
    // `bulk01` is a contiguous substring of one collection's name and a subsequence of many.
    palette.setSearch('bulk01');
    const scored = Object.values(palette.grouped.peek()).flat();
    expect(fieldOf(scored[0]?.result, 'collectionName')).toBe('bulk01');
    const others = scored.filter((s) => fieldOf(s.result, 'collectionName') !== 'bulk01');
    for (const other of others) {
      expect(scored[0]!.score).toBeGreaterThan(other.score);
    }
  });

  it('caps the display at fifty while counting every match', () => {
    palette.setSearch('bulk');
    // Sixty collections match, the groups hold fifty, and the gauge says so.
    expect(palette.counts.peek()['collection']).toBe(60);
    expect(results()).toHaveLength(50);
    expect(palette.matchedCount.peek()).toBe(60);
    expect(palette.isCapped.peek()).toBe(true);
  });
});

describe('the category pills', () => {
  it('filters to one type, and back', () => {
    palette.setSearch('orders');
    const categories = palette.availableCategories.peek();
    expect(categories.length).toBeGreaterThan(1);
    // The pills keep a FIXED order while the groups below them are ordered by score, and the two
    // are deliberately different: a filter bar that reshuffled itself on every keystroke would be
    // unusable. Searching something else must not move a pill that both searches offer.
    palette.setSearch('bulk');
    const otherCategories = palette.availableCategories.peek();
    const shared = categories.filter((type) => otherCategories.includes(type));
    expect(otherCategories.filter((type) => shared.includes(type))).toEqual(shared);
    palette.setSearch('orders');

    palette.toggleCategory('collection');
    expect(palette.activeCategory.peek()).toBe('collection');
    expect(results().every((r) => r.category === 'collection')).toBe(true);
    expect(palette.matchedCount.peek()).toBeGreaterThan(results().length - 1);

    // The same pill again clears it rather than re-applying it.
    palette.toggleCategory('collection');
    expect(palette.activeCategory.peek()).toBeNull();
    expect(results().some((r) => r.category !== 'collection')).toBe(true);
  });

  it('cycles through the pills in both directions, wrapping through All', () => {
    palette.setSearch('orders');
    palette.toggleCategory(null);
    const categories = palette.availableCategories.peek();

    palette.cycleCategory(1);
    expect(palette.activeCategory.peek()).toBe(categories[0]);
    palette.cycleCategory(-1);
    expect(palette.activeCategory.peek()).toBeNull();
    // Backwards from All lands on the LAST pill.
    palette.cycleCategory(-1);
    expect(palette.activeCategory.peek()).toBe(categories.at(-1));
    palette.cycleCategory(1);
    expect(palette.activeCategory.peek()).toBeNull();

    // With nothing matching there is nothing to cycle through.
    palette.setSearch('zzz-nothing-here');
    palette.cycleCategory(1);
    expect(palette.activeCategory.peek()).toBeNull();
  });

  it('keeps the filter through a trailing space and drops it on a real change', () => {
    palette.setSearch('orders');
    palette.toggleCategory('collection');

    // A trailing space does not change the TRIMMED term, so the filter survives — the exact
    // dependency the effect this replaced was keyed on.
    palette.setSearch('orders ');
    expect(palette.activeCategory.peek()).toBe('collection');
    expect(palette.search.peek()).toBe('orders ');

    palette.setSearch('order');
    expect(palette.activeCategory.peek()).toBeNull();
  });
});

describe('selecting and closing', () => {
  it('hands the chosen result to App and closes behind it', () => {
    palette.setSearch('bulk01');
    const chosen = results()[0]!;
    const before = closes;

    palette.select(chosen.id);
    expect(navigated.at(-1)?.id).toBe(chosen.id);
    // `close()` runs immediately — the navigation is deliberately not awaited.
    expect(closes).toBe(before + 1);
    expect(palette.search.peek()).toBe('');
    expect(palette.activeCategory.peek()).toBeNull();
    expect(palette.mode.peek()).toBe('recents');
  });

  it('does nothing for an id that is not in the list', () => {
    const beforeNav = navigated.length;
    const beforeClose = closes;
    palette.select('collection:nothing-like-this');
    expect(navigated).toHaveLength(beforeNav);
    expect(closes).toBe(beforeClose);
  });

  it('selects a recents row as readily as a search hit', () => {
    palette.setSearch('');
    const recent = palette.recents.peek()[0]!;
    palette.select(recent.result.id);
    expect(navigated.at(-1)?.id).toBe(recent.result.id);
  });
});

describe('reopening', () => {
  it('re-reads the open and recently-closed tabs, because neither query has an invalidator', async () => {
    // A second tab, opened and then closed while the palette is "shut": nothing invalidates
    // `tab.search` / `tab.listClosedTabs`, so only `open()` can make the palette notice.
    const doomed = await openCollectionTab(harness, target);
    const title = harness.root.api.tabs.items.peek().find((item) => item.key === doomed)?.key;
    expect(title).toBeDefined();

    palette.open();
    // Searched, not read off `recents`: creating a tab ACTIVATES it, and the recents list
    // deliberately leaves out the tab you are looking at — it was reliably at the top and is the
    // one row that cannot be useful to open. The refetch is what is under test either way.
    await waitFor(
      () => {
        palette.setSearch(fixture.dbName);
        return (palette.grouped.peek().openTab ?? []).some(
          (r) => fieldOf(r.result, 'tabId') === doomed && r.result.kind === 'openTab'
        );
      },
      { label: 'the new tab in the palette' }
    );
    expect(
      palette.grouped.peek().openTab?.some((r) => fieldOf(r.result, 'isCurrentTab') === true)
    ).toBe(true);
    palette.setSearch('');
    expect(
      palette.recents
        .peek()
        .some((r) => fieldOf(r.result, 'tabId') === doomed && r.result.kind === 'openTab')
    ).toBe(false);

    await harness.trpc.tab.remove.mutate({ id: doomed });
    palette.open();
    await waitFor(
      () =>
        palette.recents
          .peek()
          .some((r) => fieldOf(r.result, 'tabId') === doomed && r.result.kind === 'closedTab'),
      {
        label: 'the closed tab in the palette'
      }
    );
    expect(
      palette.recents
        .peek()
        .some((r) => fieldOf(r.result, 'tabId') === doomed && r.result.kind === 'openTab')
    ).toBe(false);
    // A closed row carries when it was closed, which is what orders that section.
    const closed = palette.recents
      .peek()
      .find((r) => fieldOf(r.result, 'tabId') === doomed && r.result.kind === 'closedTab');
    expect(fieldOf(closed?.result, 'closedAt')).toBeDefined();
  });

  it('clears the search and the filter on every open', () => {
    palette.setSearch('bulk');
    palette.toggleCategory('collection');
    palette.open();
    expect(palette.search.peek()).toBe('');
    expect(palette.activeCategory.peek()).toBeNull();
    expect(palette.mode.peek()).toBe('recents');
  });
});

describe('the corners of the matcher', () => {
  /**
   * Twelve markdown tabs and two more favourites, added LAST because they change what the
   * recents list holds: a tab with no connection at all, and the two code shapes the snippet
   * windower treats differently.
   */
  beforeAll(async () => {
    for (let i = 0; i < 12; i++) {
      await harness.trpc.tab.addMarkdown.mutate({ title: `note ${i}`, content: '# note' });
    }
    await harness.trpc.favoriteQueries.add.mutate({
      type: 'query',
      name: 'camelCaseName',
      code: "db.collection('orders').find({})",
      connectionId: target.connectionId,
      dbName: fixture.dbName
    });
    await harness.trpc.favoriteQueries.add.mutate({
      type: 'query',
      name: 'Windowed sample',
      // One line long enough to window, with the match far enough in to cut the head — and a
      // second line, so the snippet's line end is a newline rather than the end of the code.
      code: `${'a'.repeat(60)}kiwifruit${'b'.repeat(51)}\ndb.collection('orders').find({})`,
      connectionId: target.connectionId,
      dbName: fixture.dbName
    });
    await favoriteQueriesQuery.invalidate();
    palette.open();
    await waitFor(
      () => palette.recents.peek().filter((r) => r.result.category === 'openTab').length >= 10,
      { label: 'the markdown tabs' }
    );
  }, 60_000);

  it('fills the recents list to its limit, and offers a tab that has no connection', () => {
    const recents = palette.recents.peek();
    // The limit is what stops the first pass, so the later passes never get a turn.
    expect(recents).toHaveLength(10);
    expect(recents.every((r) => r.result.category === 'openTab')).toBe(true);
    // A markdown tab has no connection behind it, so its item carries the empty defaults.
    const markdown = recents.find((r) => fieldOf(r.result, 'tabType') === 'markdown');
    expect(markdown).toBeDefined();
    expect(markdown?.result.connectionId).toBe('');
    expect(markdown?.result.connectionName).toBe('');
    expect(fieldOf(markdown?.result, 'dbName')).toBeUndefined();
  });

  it('scores a camelCase boundary, and answers nothing for the other mode', () => {
    palette.setSearch('cn');
    const camel = Object.values(palette.grouped.peek())
      .flat()
      .find(
        (scored) => scored.result.kind === 'favorite' && scored.result.label === 'camelCaseName'
      );
    expect(camel).toBeDefined();
    // `c` at the very start and `n` at the start of `Name` — the two positional bonuses.
    expect(camel?.titlePositions).toEqual([0, 9]);

    // The recents list is empty while a query is set, and the search list is empty without
    // one: each mode's computed answers `EMPTY` for the other.
    expect(palette.recents.peek()).toEqual([]);
    palette.setSearch('');
    expect(palette.grouped.peek()).toEqual({});
  });

  it('windows a long line from both ends, and stops at the line the match is on', () => {
    palette.setSearch('kiwifruit');
    const windowed = Object.values(palette.grouped.peek())
      .flat()
      .find(
        (scored) => scored.result.kind === 'favorite' && scored.result.label === 'Windowed sample'
      );
    expect(windowed).toBeDefined();
    const snippet = windowed?.snippet;
    // Head cut (the match sat past the lead), no tail cut (what is left fits), and the second
    // line is not in it at all.
    expect(snippet?.text.startsWith('…')).toBe(true);
    expect(snippet?.text.endsWith('…')).toBe(false);
    expect(snippet?.text).not.toContain('db.collection');
    expect(snippet?.text.length).toBeLessThanOrEqual(90);
    expect(snippet?.positions).toHaveLength('kiwifruit'.length);
  });

  it('counts only the filtered category when one is active', () => {
    palette.setSearch('bulk');
    expect(palette.isCapped.peek()).toBe(true);
    // With a category on, the gauges read that category's own count rather than the total —
    // sixty collections is still over the cap.
    palette.toggleCategory('collection');
    expect(palette.hasResults.peek()).toBe(true);
    expect(palette.isCapped.peek()).toBe(true);
    palette.toggleCategory('connection');
    // …and a category with no matches at all reads zero, so the empty state shows.
    expect(palette.hasResults.peek()).toBe(false);
    palette.toggleCategory('connection');
    palette.setSearch('');
  });
});

// Cached SQL objects (card C20b).

const pgUp = await postgresFixtureUp();
const chUp = await clickhouseFixtureUp();
const rdUp = await redisFixtureUp();

/** The reads the palette may make while the user opens it, types, moves and previews. */
const LOCAL_READS = new Set([
  'tab.search',
  'tab.listClosedTabs',
  'providerCatalog.listCachedResources',
  'providerCatalog.listCachedDatabases',
  'providerCatalog.listPins',
  'providerCatalog.describeChildren',
  'connectionTree.getDbSchemas',
  'providerProfiles.list',
  'providerProfiles.get',
  'favoriteQueries.getAll',
  'workspace.getShell',
  'snippets.getAll',
  // The window's own poll of the connection states, every 30 s: it reads the sidecar's pool, no
  // server, and it can land in any wait of a test.
  'connectionTree.getConnectionStatuses'
]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The object rows of one engine in the current search. */
const objectsOf = (providerId: string) =>
  rowsOf(results(), 'sqlObject').filter((result) => result.providerId === providerId);

/** The paths the tree sent since `from`, each once. */
const sentSince = (from: number) => [
  ...new Set(harness.faults.observed.slice(from).map((call) => call.path))
];

/** A SQLite file with one table and one view, for the palette's SQLite rows. */
function sqliteFile(dir: string): string {
  const file = join(dir, 'palette.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE orders_local (id INTEGER PRIMARY KEY, total REAL)');
  db.exec('CREATE VIEW orders_local_view AS SELECT id FROM orders_local');
  db.close();
  return file;
}

async function sqliteProfile(trpc: IntegrationHarness['trpc'], grant: string): Promise<string> {
  const view = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'sqlite',
      name: 'Local palette file',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
      file: { grant, intent: 'open' }
    }
  });
  return view.id;
}

describe('cached SQL objects in Ctrl+K', () => {
  let dir = '';
  let pgId = '';
  let chId = '';
  let rdId = '';
  let liteId = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'monghoul-palette-sql-'));
    const file = sqliteFile(dir);
    liteId = await sqliteProfile(harness.trpc, await harness.sidecar.grant(file, 'read'));
    await harness.trpc.providerCatalog.sqliteListChildren.query({
      connectionId: liteId,
      refresh: true
    });

    if (pgUp) {
      const created = await harness.trpc.providerProfiles.create.mutate({
        profile: {
          providerId: 'postgresql',
          name: 'Palette PG',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          savePassword: true,
          config: {
            version: 1,
            host: fixtureHost(),
            port: FIXTURE_SERVERS.pg18.port,
            database: FIXTURE_DATABASE,
            username: FIXTURE_ROLES.reader.user,
            tls: { mode: 'disable' },
            connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
            queryTimeoutMs: 30_000,
            resultCap: 1000,
            accessMode: 'read-only'
          },
          secrets: {
            password: { action: 'set', value: FIXTURE_ROLES.reader.password, persist: true },
            sshPassword: { action: 'keep' }
          }
        }
      });
      pgId = created.id;
      // The sidebar's listings, which write the cache the palette reads: the databases, the
      // schemas, then three schemas' objects of every kind.
      const database = {
        version: 1,
        providerId: 'postgresql',
        kind: 'database',
        database: FIXTURE_DATABASE
      } as const;
      const schema = (name: string) => ({ ...database, kind: 'schema', schema: name }) as const;
      for (const parent of [null, database, schema('catalog'), schema('sales'), schema('public')]) {
        let nextToken: string | undefined;
        do {
          const page = (await harness.trpc.providerCatalog.listChildren.query({
            connectionId: pgId,
            providerId: 'postgresql',
            parent,
            pageSize: 200,
            refresh: true,
            showSystem: false,
            ...(nextToken ? { nextToken } : {})
          } as never)) as { nextToken: string | null };
          nextToken = page.nextToken ?? undefined;
        } while (nextToken);
      }
    }

    if (chUp) {
      const created = await harness.trpc.providerProfiles.create.mutate({
        profile: {
          providerId: 'clickhouse',
          name: 'Palette CH',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          savePassword: true,
          config: {
            version: 1,
            host: chFixtureHost(),
            port: CH_SERVERS.ch268.port,
            database: CH_FIXTURE_DATABASE,
            username: CH_FIXTURE_USERS.reader.user,
            tls: { mode: 'disable' },
            connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
            queryTimeoutMs: 30_000,
            resultCap: 1000,
            accessMode: 'read-only'
          },
          secrets: {
            password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
            sshPassword: { action: 'keep' }
          }
        }
      });
      chId = created.id;
      for (const parent of [
        null,
        { version: 1, providerId: 'clickhouse', kind: 'database', database: CH_FIXTURE_DATABASE }
      ]) {
        await harness.trpc.providerCatalog.listChildren.query({
          connectionId: chId,
          providerId: 'clickhouse',
          parent,
          pageSize: 200,
          refresh: true,
          showSystem: false
        } as never);
      }
    }

    if (rdUp) {
      const created = await harness.trpc.providerProfiles.create.mutate({
        profile: {
          providerId: 'redis',
          name: 'Palette Redis',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          savePassword: true,
          config: {
            version: 1,
            host: rdFixtureHost(),
            port: RD_SERVERS.valkey8.port,
            database: 0,
            username: RD_FIXTURE_USERS.admin.user,
            tls: { mode: 'disable' },
            connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
            queryTimeoutMs: 30_000,
            accessMode: 'read-write',
            keySeparator: ':',
            scanCount: 500,
            databaseFilter: 'with-keys'
          },
          secrets: {
            password: { action: 'set', value: RD_FIXTURE_USERS.admin.password, persist: true },
            sshPassword: { action: 'keep' }
          }
        }
      });
      rdId = created.id;
      await harness.trpc.providerCatalog.redisListDatabases.query({
        connectionId: rdId,
        refresh: true
      });
    }

    palette.open();
    palette.retryIndex();
    await waitFor(
      () => {
        palette.setSearch('orders_local');
        return objectsOf('sqlite').length > 0;
      },
      { label: 'the SQLite objects in the palette', timeoutMs: 30_000 }
    );
    if (pgUp) {
      await waitFor(
        () => {
          palette.setSearch('area');
          return objectsOf('postgresql').length >= 4;
        },
        { label: 'the PostgreSQL objects in the palette', timeoutMs: 30_000 }
      );
      // A read the listings' events started can land after the last listing and hold an older
      // cache, so read again until both schemas' `orders` are in.
      const bothSchemas = () => {
        palette.setSearch('orders');
        const schemas = objectsOf('postgresql')
          .filter((r) => r.label === 'orders')
          .map((r) => r.schemaName);
        return schemas.includes('public') && schemas.includes('sales');
      };
      for (let attempt = 0; attempt < 20 && !bothSchemas(); attempt++) {
        palette.retryIndex();
        await sleep(500);
      }
      expect(bothSchemas()).toBe(true);
    }
    palette.setSearch('');
  }, 240_000);

  afterAll(() => {
    navigation.real = false;
    harness?.fakes.deps.modals?.closeAll();
    try {
      if (dir) rmSync(dir, { recursive: true, force: true });
    } catch {
      // The shared sidecar still holds the SQLite file open; the temp dir is disposable.
    }
  });

  it.skipIf(!pgUp)(
    'two overloads and two schemas are four rows, and searching reads nothing remote',
    async () => {
      palette.open();
      const from = harness.faults.observed.length;
      palette.setSearch('area');
      // The fixture's four overloads of `catalog.area`.
      const areas = objectsOf('postgresql').filter(
        (r) => r.object.kind === 'function' && r.label?.startsWith('area(')
      );
      expect(areas.length).toBe(4);
      expect(new Set(areas.map((r) => r.id)).size).toBe(4);
      expect(new Set(areas.map((r) => r.label)).size).toBe(4);
      // The user moves, toggles the preview, narrows by type and types again.
      for (const row of areas) palette.setSelected(row.id);
      palette.togglePreview();
      palette.togglePreview();
      expect(palette.preview.peek()?.badge).toBe('function');
      palette.setTypeFilter('postgresql');
      palette.setSearch('orders');
      const orders = objectsOf('postgresql').filter((r) => r.label === 'orders');
      // Equal names in two schemas are two rows, each under its own schema.
      expect(orders.map((r) => r.schemaName).sort()).toEqual(['public', 'sales']);
      await sleep(300);
      const remote = sentSince(from).filter((path) => !LOCAL_READS.has(path));
      expect(remote).toEqual([]);
      palette.setTypeFilter(null);
    }
  );

  it.skipIf(!pgUp)(
    'Enter opens Browse, which runs once; Mod+Enter opens a draft that runs nothing',
    async () => {
      navigation.real = true;
      try {
        const tabIds = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));
        const newTab = async (before: Set<string>) => {
          await waitFor(() => [...tabIds()].some((id) => !before.has(id)), {
            label: 'the new draft',
            timeoutMs: 30_000
          });
          return [...tabIds()].find((id) => !before.has(id)) as string;
        };
        const tableRow = () => {
          palette.setSearch('orders');
          palette.setTypeFilter('postgresql');
          const row = objectsOf('postgresql').find(
            (r) => r.label === 'orders' && r.object.kind === 'table'
          );
          if (!row) throw new Error('no PostgreSQL orders table in the palette');
          return row;
        };
        const from = harness.faults.observed.length;

        palette.open();
        let before = tabIds();
        palette.select(tableRow().id);
        const browse = await newTab(before);
        // Browse marks its draft fresh, so the draft runs once when it shows.
        expect(consumeFreshTab(browse)).toBe(true);

        palette.open();
        before = tabIds();
        const row = tableRow();
        palette.setSelected(row.id);
        palette.runAction('secondary');
        const draft = await newTab(before);
        // The draft has no fresh mark: it waits for the user's Run.
        expect(consumeFreshTab(draft)).toBe(false);
        await sleep(300);
        const sent = sentSince(from);
        expect(sent).toContain('providerTabs.create');
        expect(sent.filter((path) => /execute/i.test(path))).toEqual([]);
      } finally {
        navigation.real = false;
      }
    }
  );

  it.skipIf(!pgUp)(
    'Enter on a routine or a sequence opens its details and invokes nothing',
    async () => {
      navigation.real = true;
      try {
        const modals = harness.fakes.modals.opened;
        const from = harness.faults.observed.length;
        const detailsOf = async (term: string, kind: string) => {
          palette.open();
          palette.setSearch(term);
          const row = objectsOf('postgresql').find((r) => r.object.kind === kind);
          if (!row) throw new Error(`no ${kind} named like ${term} in the palette`);
          expect(palette.actions.peek().length).toBeGreaterThan(0);
          palette.setSelected(row.id);
          expect(palette.actions.peek()[0]?.label).toBe('View details');
          const count = modals.length;
          palette.select(row.id);
          await waitFor(() => modals.length > count, { label: `the ${kind} details` });
          return modals.at(-1);
        };
        const routine = await detailsOf('area', 'function');
        expect(routine).toMatchObject({
          id: 'postgresql-resource-details',
          props: { connectionId: pgId, locator: { kind: 'function', name: 'area' } }
        });
        harness.fakes.deps.modals?.closeAll();
        const sequence = await detailsOf('counter', 'sequence');
        expect(sequence).toMatchObject({
          props: { locator: { kind: 'sequence', name: 'counter' } }
        });
        harness.fakes.deps.modals?.closeAll();
        await sleep(300);
        const sent = sentSince(from);
        expect(sent.filter((path) => /execute|providerTabs\./i.test(path))).toEqual([]);
      } finally {
        navigation.real = false;
      }
    }
  );

  it.skipIf(!pgUp)(
    'Retry reads the local cache only, and a stale cursor starts the read again once',
    async () => {
      const stalePage = {
        providerId: 'postgresql',
        items: [],
        nextCursor: 'not-a-cursor',
        snapshot: 'old',
        coverage: []
      };
      const settled = async (from: number) => {
        // The SQLite read is the index's last one.
        await waitFor(
          () =>
            harness.faults.observed
              .slice(from)
              .some(
                (call) =>
                  call.path === 'providerCatalog.listCachedResources' &&
                  (call.input as { providerId?: string })?.providerId === 'sqlite'
              ),
          { label: 'the index read again', timeoutMs: 30_000 }
        );
        await sleep(200);
      };
      palette.open();
      // One stale cursor: the PostgreSQL read starts again, and the objects are all there.
      let from = harness.faults.observed.length;
      harness.faults.answerNext('providerCatalog.listCachedResources', stalePage);
      palette.retryIndex();
      await settled(from);
      expect(sentSince(from)).toEqual(['providerCatalog.listCachedResources']);
      palette.setSearch('area');
      expect(objectsOf('postgresql').length).toBeGreaterThanOrEqual(4);

      // Two in a row: the read keeps what it has and the palette says it covers cached items.
      from = harness.faults.observed.length;
      harness.faults.answerNext('providerCatalog.listCachedResources', stalePage);
      harness.faults.answerNext('providerCatalog.listCachedResources', stalePage);
      palette.retryIndex();
      await settled(from);
      expect(sentSince(from)).toEqual(['providerCatalog.listCachedResources']);
      palette.setSearch('orders_local');
      expect(objectsOf('postgresql')).toEqual([]);
      expect(palette.coverageNote.peek()?.text).toMatch(/^Search covers cached items\./);

      // A clean retry brings the rows back.
      from = harness.faults.observed.length;
      palette.retryIndex();
      await settled(from);
      palette.setSearch('area');
      expect(objectsOf('postgresql').length).toBeGreaterThanOrEqual(4);
    }
  );

  it('a SQLite file gives its table and view, Browse on Enter and a draft on Mod+Enter', () => {
    palette.open();
    palette.setSearch('orders_local');
    const rows = objectsOf('sqlite');
    expect(rows.map((r) => `${r.object.kind}:${r.label}`).sort()).toEqual([
      'table:orders_local',
      'view:orders_local_view'
    ]);
    const table = rows.find((r) => r.object.kind === 'table');
    palette.setSelected(table?.id ?? '');
    expect(palette.actions.peek().map((a) => a.label)).toEqual([
      'Open Browse',
      'Open SELECT draft',
      'Copy name'
    ]);
    expect(palette.preview.peek()?.footnote).toMatch(
      /^Enter opens Browse, which runs its SELECT once\./
    );
  });

  it.skipIf(!chUp)('a ClickHouse profile gives its listed objects, by its type filter', () => {
    palette.open();
    palette.setSearch('events');
    palette.setTypeFilter('clickhouse');
    const rows = objectsOf('clickhouse');
    expect(rows.some((r) => r.label === 'events' && r.dbName === CH_FIXTURE_DATABASE)).toBe(true);
    expect(results().every((r) => r.providerId === 'clickhouse')).toBe(true);
    palette.setTypeFilter(null);
  });

  it.skipIf(!rdUp)(
    'a Redis profile gives its databases from the cache, and nothing scans',
    async () => {
      palette.open();
      const from = harness.faults.observed.length;
      palette.setSearch('Palette Redis');
      await waitFor(
        () => results().some((r) => r.category === 'connection' && r.connectionId === rdId),
        {
          label: 'the Redis profile row'
        }
      );
      palette.setSearch('db0');
      await waitFor(
        () => results().some((r) => r.connectionId === rdId && fieldOf(r, 'database') === 0),
        {
          label: 'the Redis db0 row'
        }
      );
      await sleep(300);
      expect(sentSince(from).filter((path) => path.startsWith('redis'))).toEqual([]);
    }
  );
});

describe('the cached catalog after a sidecar restart', () => {
  it('keeps its rows and coverage, and refuses a cursor of the old process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-palette-restart-'));
    let sidecar = await startSidecar();
    try {
      const file = sqliteFile(dir);
      const first = createTestTrpcClient(sidecar.url, sidecar.token);
      const id = await sqliteProfile(first as never, await sidecar.grant(file, 'read'));
      await first.providerCatalog.sqliteListChildren.query({ connectionId: id, refresh: true });
      const read = (client: typeof first, cursor?: string) =>
        client.providerCatalog.listCachedResources.query({
          providerId: 'sqlite',
          pageSize: 1,
          ...(cursor ? { cursor } : {})
        });
      const before = await read(first);
      expect(before.nextCursor).not.toBeNull();

      sidecar = await restartSidecar(sidecar);
      const second = createTestTrpcClient(sidecar.url, sidecar.token);
      const after = await read(second);
      expect(after.items).toEqual(before.items);
      expect((after as { coverage?: unknown }).coverage).toEqual(
        (before as { coverage?: unknown }).coverage
      );
      let code: string | undefined;
      try {
        await read(second, before.nextCursor as string);
      } catch (error) {
        code = (error as { data?: { appCode?: string } }).data?.appCode;
      }
      // A new process has a new snapshot mark: the old cursor starts the read again.
      expect(code).toBe(CATALOG_TOKEN_INVALID);
    } finally {
      await sidecar.stop();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // A Windows file lock on the SQLite file; the temp dir is disposable.
      }
    }
  }, 180_000);
});

describe('the log commands', () => {
  it('"Failed connection attempts" opens the Logs window on that view, and reads nothing else', async () => {
    await installModalCatalog();
    const published = installPublishedServices();
    try {
      // The app root registers the four commands; here the published service plays it.
      published.keybindings.registered = ['logs.failedAttempts'];
      palette.open();
      palette.setSearch('>failed connection');
      const row = rowsOf(results(), 'command').find((r) => r.commandId === 'logs.failedAttempts');
      expect(row?.scope).toBe('Failed connection attempts of every connection');
      const before = harness.faults.observed.length;

      palette.select(row!.id);
      await waitFor(() => harness.root.api.modal.api.peek() !== null, { label: 'the Logs window' });
      const logs = harness.root.api.modal.api.peek() as { viewId: { peek: () => string } };
      expect(logs.viewId.peek()).toBe('failed-connections');
      // The command ran nothing through the palette's own runner: it opened the window only.
      expect(published.keybindings.ran).toEqual([]);
      // No connect, no retry, no read of a target.
      // What the command caused: nothing that reaches a target. The palette's own reads of
      // its open are local cache reads and may still land.
      const BARRED = new Set([
        'connectionTree.connect',
        'providerProfiles.connect',
        'providerProfiles.test',
        'tab.execute',
        'providerTabs.execute',
        'providerCatalog.listChildren',
        'providerCatalog.describe',
        'providerCatalog.describeChildren'
      ]);
      const caused = harness.faults.observed.slice(before).map((op) => op.path);
      expect(caused.filter((path) => BARRED.has(path))).toEqual([]);
      harness.fakes.deps.modals?.close('logs');
    } finally {
      published.dispose();
      resetModalCatalog();
    }
  });
});
