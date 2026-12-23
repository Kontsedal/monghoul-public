/**
 * Redis's navigation member, one per connection, built when its row first expands. The databases
 * are one unpaged listing, read while the root is open and keyed by revision, on the shared listing
 * member (`sidebar.sqlListing.ts`: cache first, server when the cache is incomplete, Refresh lists
 * again). A profile without a saved password asks once, then lists again. Each database opens to
 * two entry rows, the key browser and the console (`sidebar.redisRows.ts`). Saved expansion is
 * every SQL engine's (`sidebar.sqlExpansion.ts`).
 */
import {
  computed,
  createQuery,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  type RedisListingFacts,
  type RedisListingRequest,
  redisListingQuery,
  refreshRedisPage
} from '@renderer/data/queries/catalog/redisCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type {
  NavigationMemberApi,
  NavigationMemberProps
} from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import { askSessionPassword } from '@renderer/workspace/providers/sessionPassword';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import type { RedisDatabaseItem } from '@shared/providers/redis/redisCatalog';
import { type RedisEntry, redisEntryRowId } from '@shared/providers/redis/redisNavigation';
import { keepSavedExpansion } from '../sidebar.sqlExpansion';
import { createSqlListingMember, type SqlListingView } from '../sidebar.sqlListing';

export type RedisListingView = SqlListingView<RedisDatabaseItem, RedisListingFacts>;

export const redisListingMember = createSqlListingMember<
  RedisDatabaseItem,
  RedisListingRequest,
  RedisListingFacts
>({ query: redisListingQuery, refreshPage: refreshRedisPage });

/** An entry row: which database it is under, and what it opens. */
export interface RedisEntryRow {
  database: number;
  entry: RedisEntry;
}

export interface RedisNavigationApi extends NavigationMemberApi {
  readonly providerId: 'redis';
  readonly mode: 'tree';
  /** The root's listing view while the root is open, by the root's row ID; empty while closed. */
  readonly listings: ReadSignal<ReadonlyMap<string, RedisListingView>>;
  /** The database a `pr:` row shows, from the listing. */
  itemOf(rowId: string): RedisDatabaseItem | undefined;
  /** The entry row a `nav:` row is, under a listed database. */
  entryOf(rowId: string): RedisEntryRow | undefined;
  /** Retry and Refresh: the listing lists the server again; a closed root does when it opens. */
  refresh(): void;
  /** Refresh All: the databases list the server again. Resolves when the listing ends. */
  refreshAll(quiet?: boolean): Promise<void>;
}

const ENTRIES: readonly RedisEntry[] = ['browse', 'console'];

/**
 * The profiles whose root F5 opened before it had a member: the member built on that open lists
 * the server first, not the cache. Held in memory only, by profile.
 */
const refreshOnFirstOpen = new Set<string>();

/** Asks the next member of a profile to list the server on its first open. */
export function markRedisRefreshOnOpen(connectionId: string): void {
  refreshOnFirstOpen.add(connectionId);
}

export const redisNavigationController = defineController(
  (ctx, props: NavigationMemberProps): RedisNavigationApi => {
    const { connectionId } = props;
    const rootId = encodeTreeId('connection', connectionId);

    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const revision = computed<number | undefined>(
      () => summaries.data.value?.find((row) => row.id === connectionId)?.configRevision
    );
    const state = createQuery(ctx, providerStateQuery, { key: () => [connectionId] });

    /** One password prompt for the member's listing. */
    let asking: Promise<boolean> | null = null;
    function askPassword(): Promise<boolean> {
      asking ??= (async () => {
        try {
          const profile = summaries.data.peek()?.find((row) => row.id === connectionId);
          return profile ? await askSessionPassword(ctx.deps, profile) : false;
        } finally {
          asking = null;
        }
      })();
      return asking;
    }

    /** The open listing: the root's, while the root is open. One identity while it stays. */
    let previous: { key: string; request: RedisListingRequest }[] = [];
    const openListings = computed(() => {
      const rev = revision.value;
      if (rev === undefined) return previous;
      const open = props.expandedItems.value.includes(rootId);
      const next = open
        ? [
            {
              key: `${rootId}|${rev}`,
              request: {
                connectionId,
                revision: rev,
                parent: null,
                parentKey: 'root',
                kinds: undefined,
                showSystem: false
              } satisfies RedisListingRequest
            }
          ]
        : [];
      const same =
        next.length === previous.length && next.every((entry, i) => entry.key === previous[i]?.key);
      if (!same) previous = next;
      return previous;
    });

    /** A Refresh of a closed root: its first listing goes to the server when it opens. */
    const refreshOnOpen = signal(refreshOnFirstOpen.delete(connectionId));
    const lists = ctx.collection({
      source: openListings,
      keyOf: (open) => open.key,
      controller: redisListingMember,
      propsOf: (open) => ({
        rowId: rootId,
        request: open.request,
        askPassword,
        takeRefresh: () => {
          const asked = refreshOnOpen.peek();
          refreshOnOpen.set(false);
          return asked;
        }
      })
    });
    const listings = computed<ReadonlyMap<string, RedisListingView>>(
      () => new Map(lists.items.value.map((item) => [item.api.rowId, item.api.view.value]))
    );

    const items = computed(() => listings.value.get(rootId)?.listing?.items ?? []);
    /** Each listed database's two entry rows, by row ID. */
    const entries = computed(() => {
      const byRow = new Map<string, RedisEntryRow>();
      for (const item of items.value) {
        const database = item.locator.database;
        for (const entry of ENTRIES) {
          byRow.set(redisEntryRowId(connectionId, database, entry), { database, entry });
        }
      }
      return byRow;
    });

    // A database row the listing holds keeps its open state after a reload.
    keepSavedExpansion(ctx, {
      connectionId,
      saved: state.data,
      expandedItems: props.expandedItems,
      expandItems: props.expandItems,
      ownRows: (expanded, restored) =>
        expanded.filter(
          (id) =>
            isPostgresqlNavigationRowId(id) &&
            (restored.has(id) || items.value.some((item) => item.id === id))
        )
    });

    return {
      connectionId,
      providerId: 'redis',
      mode: 'tree',
      listings,
      itemOf: (rowId) => items.peek().find((item) => item.id === rowId),
      entryOf: (rowId) => entries.peek().get(rowId),
      async refreshAll(quiet = false): Promise<void> {
        await lists.items.peek()[0]?.api.refresh(quiet);
      },
      refresh(): void {
        const open = lists.items.peek()[0];
        if (open) void open.api.refresh();
        else refreshOnOpen.set(true);
      }
    };
  }
);

export function isRedisNavigation(api: NavigationMemberApi): api is RedisNavigationApi {
  return api.providerId === 'redis' && api.mode === 'tree';
}
