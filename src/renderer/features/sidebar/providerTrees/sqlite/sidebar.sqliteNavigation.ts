/**
 * SQLite's navigation member, one per connection, built when its row first expands. The file's
 * objects are one unpaged listing, read while the root is open and keyed by revision, on the shared
 * listing member (`sidebar.sqlListing.ts`). The root's children are the objects in one flat list by
 * kind (`sidebar.sqliteRows.ts`); an open table or view reads its columns and indexes
 * (`sidebar.sqlRelation.ts`). Saved expansion is every SQL engine's (`sidebar.sqlExpansion.ts`).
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
  refreshSqlitePage,
  type SqliteListingRequest,
  sqliteListingQuery
} from '@renderer/data/queries/catalog/sqliteCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type {
  NavigationMemberApi,
  NavigationMemberProps
} from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import type { SqliteCatalogItem } from '@shared/providers/sqlite/sqliteCatalog';
import { keepSavedExpansion } from '../sidebar.sqlExpansion';
import { createSqlListingMember, type SqlListingView } from '../sidebar.sqlListing';
import { type SqlRelationView, sqlRelationMember } from '../sidebar.sqlRelation';

export type SqliteListingView = SqlListingView<SqliteCatalogItem>;

export const sqliteListingMember = createSqlListingMember<SqliteCatalogItem, SqliteListingRequest>({
  query: sqliteListingQuery,
  refreshPage: refreshSqlitePage
});

export interface SqliteNavigationApi extends NavigationMemberApi {
  readonly providerId: 'sqlite';
  readonly mode: 'tree';
  /** The root's listing view while the root is open, by the root's row ID; empty while closed. */
  readonly listings: ReadSignal<ReadonlyMap<string, SqliteListingView>>;
  /** The catalog item a `pr:` row shows, from the listing. */
  itemOf(rowId: string): SqliteCatalogItem | undefined;
  /** Retry and Refresh: the listing lists the file again; a closed root does when it opens. */
  refresh(): void;
  /**
   * Refresh All: every open listing lists the server again, top level first, then the
   * open relation rows read their columns again. Resolves when the listings end.
   */
  refreshAll(quiet?: boolean): Promise<void>;
  /** An open table's or view's columns and indexes, or undefined while it is closed. */
  relationOf(rowId: string): SqlRelationView | undefined;
  /** Reads an open object row's columns again; nothing for a closed one. */
  refreshRelation(rowId: string): void;
}

/**
 * The profiles whose next member lists the file on its first open: a Refresh on a root that never
 * opened, which has no member yet (as Redis's `markRedisRefreshOnOpen`).
 */
const refreshOnFirstOpen = new Set<string>();

/** Asks the next member of a profile to list the file on its first open. */
export function markSqliteRefreshOnOpen(connectionId: string): void {
  refreshOnFirstOpen.add(connectionId);
}

export const sqliteNavigationController = defineController(
  (ctx, props: NavigationMemberProps): SqliteNavigationApi => {
    const { connectionId } = props;
    const rootId = encodeTreeId('connection', connectionId);

    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const revision = computed<number | undefined>(
      () => summaries.data.value?.find((row) => row.id === connectionId)?.configRevision
    );
    const state = createQuery(ctx, providerStateQuery, { key: () => [connectionId] });

    /** The open listing: the root's, while the root is open. One identity while it stays. */
    let previous: { key: string; request: SqliteListingRequest }[] = [];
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
              } satisfies SqliteListingRequest
            }
          ]
        : [];
      const same =
        next.length === previous.length && next.every((entry, i) => entry.key === previous[i]?.key);
      if (!same) previous = next;
      return previous;
    });

    /** A Refresh of a closed root: its first listing goes to the file when it opens. */
    const refreshOnOpen = signal(refreshOnFirstOpen.delete(connectionId));
    const lists = ctx.collection({
      source: openListings,
      keyOf: (open) => open.key,
      controller: sqliteListingMember,
      propsOf: (open) => ({
        rowId: rootId,
        request: open.request,
        takeRefresh: () => {
          const asked = refreshOnOpen.peek();
          refreshOnOpen.set(false);
          return asked;
        }
      })
    });
    const listings = computed<ReadonlyMap<string, SqliteListingView>>(
      () => new Map(lists.items.value.map((item) => [item.api.rowId, item.api.view.value]))
    );

    const items = computed(() => listings.value.get(rootId)?.listing?.items ?? []);

    // An open table or view row reads its columns and indexes.
    const openRelations = computed(() => {
      const rev = revision.value;
      const expanded = props.expandedItems.value;
      if (rev === undefined || expanded.length === 0) return [];
      const open = new Set(expanded);
      return items.value
        .filter((item) => open.has(item.id) && (item.kind === 'table' || item.kind === 'view'))
        .map((item) => ({ key: `${item.id}|${rev}`, rowId: item.id, locator: item.locator }));
    });
    const relations = ctx.collection({
      source: openRelations,
      keyOf: (open) => open.key,
      controller: sqlRelationMember,
      propsOf: (open) => ({
        providerId: 'sqlite' as const,
        rowId: open.rowId,
        connectionId,
        revision: revision.peek() ?? 0,
        locator: open.locator
      })
    });
    const relationViews = computed<ReadonlyMap<string, SqlRelationView>>(
      () => new Map(relations.items.value.map((item) => [item.api.rowId, item.api.view.value]))
    );

    // An object row the listing holds keeps its open state after a reload.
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
      providerId: 'sqlite',
      mode: 'tree',
      listings,
      itemOf: (rowId) => items.peek().find((item) => item.id === rowId),
      relationOf: (rowId) => relationViews.value.get(rowId),
      refreshRelation(rowId: string): void {
        relations.items
          .peek()
          .find((item) => item.api.rowId === rowId)
          ?.api.refresh();
      },
      async refreshAll(quiet = false): Promise<void> {
        await lists.items.peek()[0]?.api.refresh(quiet);
        for (const item of relations.items.peek()) void item.api.refresh();
      },
      refresh(): void {
        const open = lists.items.peek()[0];
        if (open) void open.api.refresh();
        else refreshOnOpen.set(true);
      }
    };
  }
);

export function isSqliteNavigation(api: NavigationMemberApi): api is SqliteNavigationApi {
  return api.providerId === 'sqlite' && api.mode === 'tree';
}
