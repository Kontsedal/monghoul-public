/**
 * ClickHouse's navigation member, one per connection, built when its row first expands. The root
 * lists databases; an open database lists its four groups (Tables, Views, Materialized Views,
 * Dictionaries) separately, each with its count and pages, as a `clickhouseListingMember` keyed by
 * row and revision. System databases are listed and hidden by the database filter
 * (`DEFAULT_CLICKHOUSE_TREE`), never the profile's own (`isShownDatabase`). Known rows are the
 * root's databases by `pr:` ID. Saved expansion is every SQL engine's (`sidebar.sqlExpansion.ts`).
 */

import {
  computed,
  createQuery,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import {
  type ClickhouseListingRequest,
  type ClickhouseObjectLocator,
  clickhouseListingQuery,
  refreshClickhousePage
} from '@renderer/data/queries/catalog/clickhouseCatalog';
import {
  providerStateQuery,
  sqlProfileViewQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type {
  NavigationMemberApi,
  NavigationMemberProps
} from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import { askSessionPassword } from '@renderer/workspace/providers/sessionPassword';
import {
  CLICKHOUSE_OBJECT_GROUPS,
  type ClickhouseCatalogItem
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseGroupRowId,
  clickhouseLocatorKey
} from '@shared/providers/clickhouse/clickhouseNavigation';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import {
  DEFAULT_CLICKHOUSE_TREE,
  type PostgresqlTreeOptions
} from '@shared/providers/providerUiState';
import { hiddenRowId } from '../../utils/hiddenRowIds';
import { keepSavedExpansion } from '../sidebar.sqlExpansion';
import {
  createSqlListingMember,
  refreshInWaves,
  type SqlListingApi,
  type SqlListingView
} from '../sidebar.sqlListing';
import { type SqlRelationView, sqlRelationMember } from '../sidebar.sqlRelation';
import { isShownDatabase } from '../sidebar.sqlRows';

type DatabaseLocator = Extract<ClickhouseLocator, { kind: 'database' }>;

export type ClickhouseListingView = SqlListingView<ClickhouseCatalogItem>;

export const clickhouseListingMember = createSqlListingMember<
  ClickhouseCatalogItem,
  ClickhouseListingRequest
>({
  query: clickhouseListingQuery,
  refreshPage: refreshClickhousePage
});

/** A database's group row: its ID and the group. */
export interface ClickhouseGroupRow {
  id: string;
  groupId: string;
  label: string;
  noun: string;
  kinds: ClickhouseObjectKind[];
}

export interface ClickhouseNavigationApi extends NavigationMemberApi {
  readonly providerId: 'clickhouse';
  readonly mode: 'tree';
  /** Each open listing's view, by its row ID (`connection:<id>` or a group's `nav:` ID). */
  readonly listings: ReadSignal<ReadonlyMap<string, ClickhouseListingView>>;
  /** The connection's tree options; the defaults until the stored value is read. */
  readonly tree: ReadSignal<PostgresqlTreeOptions>;
  /** The profile's own database, which the filter never hides; undefined until it is read. */
  readonly ownDatabase: ReadSignal<string | undefined>;
  /** The four groups of a database item, in their order. */
  groupsOf(database: ClickhouseCatalogItem): readonly ClickhouseGroupRow[];
  /** The catalog item a `pr:` row shows, from the open listings. */
  itemOf(rowId: string): ClickhouseCatalogItem | undefined;
  /** The group a `nav:` row is, and its database. */
  groupOf(
    rowId: string
  ): { database: ClickhouseCatalogItem; group: ClickhouseGroupRow } | undefined;
  /** Load more of one open listing. Nothing for a row with no listing. */
  loadMore(rowId: string): void;
  /** Retry and Refresh: an open listing lists the server again; a closed one when it opens. */
  refresh(rowId: string): void;
  /**
   * Refresh All: every open listing lists the server again, top level first, then the
   * open relation rows read their columns again. Resolves when the listings end.
   */
  refreshAll(quiet?: boolean): Promise<void>;
  /** An open object row's columns and skip indexes, or undefined while it is closed. */
  relationOf(rowId: string): SqlRelationView | undefined;
  /** Reads an open object row's columns again; nothing for a closed one. */
  refreshRelation(rowId: string): void;
}

interface OpenListing {
  key: string;
  rowId: string;
  request: ClickhouseListingRequest;
}

export const clickhouseNavigationController = defineController(
  (ctx, props: NavigationMemberProps): ClickhouseNavigationApi => {
    const { connectionId } = props;
    const rootId = encodeTreeId('connection', connectionId);

    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const revision = computed<number | undefined>(
      () => summaries.data.value?.find((row) => row.id === connectionId)?.configRevision
    );
    const state = createQuery(ctx, providerStateQuery, { key: () => [connectionId] });
    const tree = computed(() => state.data.value?.tree ?? DEFAULT_CLICKHOUSE_TREE);
    const view = createQuery(ctx, sqlProfileViewQuery, { key: () => [connectionId] });
    const ownDatabase = computed<string | undefined>(() => {
      const profile = view.data.value;
      return profile?.availability === 'available' && profile.providerId === 'clickhouse'
        ? profile.config.database
        : undefined;
    });

    /** The databases the root listing returned, by row ID. Grows; never shrinks. */
    const known = signal<ReadonlyMap<string, ClickhouseCatalogItem>>(new Map());
    /** The groups of each database, by its row ID: hashed once. */
    const groupRows = new Map<string, readonly ClickhouseGroupRow[]>();
    function groupsOf(database: ClickhouseCatalogItem): readonly ClickhouseGroupRow[] {
      let rows = groupRows.get(database.id);
      if (!rows) {
        const locator = database.locator as DatabaseLocator;
        rows = CLICKHOUSE_OBJECT_GROUPS.map((group) => ({
          id: clickhouseGroupRowId(connectionId, locator, group.id),
          groupId: group.id,
          label: group.label,
          // The status line's plural: `No tables`, `No materialized views`.
          noun: group.label.toLowerCase(),
          kinds: group.kinds
        }));
        groupRows.set(database.id, rows);
      }
      return rows;
    }

    /** One password prompt for all the member's listings. */
    let asking: Promise<boolean> | null = null;
    function askPassword(refused?: string): Promise<boolean> {
      asking ??= (async () => {
        try {
          const profile = summaries.data.peek()?.find((row) => row.id === connectionId);
          return profile ? await askSessionPassword(ctx.deps, profile, refused) : false;
        } finally {
          asking = null;
        }
      })();
      return asking;
    }

    /** The open listings. One identity while the set does not change. */
    let previous: OpenListing[] = [];
    const openListings = computed<OpenListing[]>(() => {
      const rev = revision.value;
      if (rev === undefined) return previous;
      const expanded = new Set(props.expandedItems.value);
      const request = (
        parent: DatabaseLocator | null,
        kinds?: ClickhouseObjectKind[]
      ): ClickhouseListingRequest => ({
        connectionId,
        revision: rev,
        parent,
        parentKey: parent === null ? 'root' : clickhouseLocatorKey(parent),
        kinds,
        // The database filter hides the system databases, so the listing holds them all.
        showSystem: true
      });
      const next: OpenListing[] = [];
      const add = (rowId: string, listing: ClickhouseListingRequest) =>
        next.push({ key: `${rowId}|${rev}`, rowId, request: listing });
      // A closed root opens nothing below it.
      if (expanded.has(rootId)) {
        add(rootId, request(null));
        const options = tree.value;
        const own = ownDatabase.value;
        for (const item of known.value.values()) {
          // A database the filter hides draws no row while the root's hidden row is closed, so
          // nothing lists under it.
          const shown =
            isShownDatabase(item.locator.database, options, own) ||
            expanded.has(hiddenRowId(rootId));
          if (!shown) continue;
          if (!expanded.has(item.id) || item.locator.kind !== 'database') continue;
          for (const group of groupsOf(item)) add(group.id, request(item.locator, group.kinds));
        }
      }
      const same =
        next.length === previous.length && next.every((open, i) => open.key === previous[i]?.key);
      if (!same) previous = next;
      return previous;
    });

    /** The closed rows a Refresh opened: each one's first listing goes to the server. */
    const refreshOnOpen = new Set<string>();
    const lists = ctx.collection({
      source: openListings,
      keyOf: (open: OpenListing) => open.key,
      controller: clickhouseListingMember,
      propsOf: (open: OpenListing) => ({
        rowId: open.rowId,
        request: open.request,
        askPassword,
        takeRefresh: () => refreshOnOpen.delete(open.rowId)
      })
    });

    const listingApis = computed<ReadonlyMap<string, SqlListingApi<ClickhouseCatalogItem>>>(
      () => new Map(lists.items.value.map((item) => [item.api.rowId, item.api]))
    );
    const listings = computed<ReadonlyMap<string, ClickhouseListingView>>(() => {
      const byRow = new Map<string, ClickhouseListingView>();
      for (const api of listingApis.value.values()) byRow.set(api.rowId, api.view.value);
      return byRow;
    });

    // An open object row reads its columns and skip indexes.
    const openRelations = computed(() => {
      const rev = revision.value;
      const expanded = props.expandedItems.value;
      if (rev === undefined || expanded.length === 0) return [];
      const open = new Set(expanded);
      const next: { key: string; rowId: string; locator: ClickhouseObjectLocator }[] = [];
      for (const view of listings.value.values()) {
        for (const item of view.listing?.items ?? []) {
          if (!open.has(item.id) || item.kind === 'database') continue;
          next.push({
            key: `${item.id}|${rev}`,
            rowId: item.id,
            locator: item.locator as ClickhouseObjectLocator
          });
        }
      }
      return next;
    });
    const relations = ctx.collection({
      source: openRelations,
      keyOf: (open) => open.key,
      controller: sqlRelationMember,
      propsOf: (open) => ({
        providerId: 'clickhouse' as const,
        rowId: open.rowId,
        connectionId,
        revision: revision.peek() ?? 0,
        locator: open.locator
      })
    });
    /** The object rows the open listings hold, so a saved expansion keeps them. */
    // Learned, never forgotten while the member lives: a closed database hides its listing, and
    // the saved expansion keeps its open relation rows all the same.
    const listedRelations = signal<ReadonlySet<string>>(new Set());
    ctx.effect(() => {
      const seen = listedRelations.peek();
      let next: Set<string> | undefined;
      for (const view of listings.value.values()) {
        for (const item of view.listing?.items ?? []) {
          if (!(item.kind !== 'database') || seen.has(item.id)) continue;
          next ??= new Set(seen);
          next.add(item.id);
        }
      }
      if (next) listedRelations.set(next);
    });
    const relationViews = computed<ReadonlyMap<string, SqlRelationView>>(
      () => new Map(relations.items.value.map((item) => [item.api.rowId, item.api.view.value]))
    );

    // Learn the databases the root listing returns, so their rows can open.
    ctx.effect(() => {
      const seen = known.peek();
      let next: Map<string, ClickhouseCatalogItem> | undefined;
      for (const item of listings.value.get(rootId)?.listing?.items ?? []) {
        if (item.kind !== 'database' || seen.get(item.id) === item) continue;
        next ??= new Map(seen);
        next.set(item.id, item);
      }
      if (next) known.set(next);
    });

    keepSavedExpansion(ctx, {
      connectionId,
      saved: state.data,
      expandedItems: props.expandedItems,
      expandItems: props.expandItems,
      ownRows(expanded, restored) {
        const rows = known.value;
        return expanded.filter((id) => {
          if (!isPostgresqlNavigationRowId(id)) return false;
          if (rows.has(id) || restored.has(id)) return true;
          // An open object row keeps its columns open after a reload.
          if (listedRelations.value.has(id)) return true;
          for (const groups of groupRows.values()) {
            if (groups.some((row) => row.id === id)) return true;
          }
          return false;
        });
      }
    });

    return {
      connectionId,
      providerId: 'clickhouse',
      mode: 'tree',
      listings,
      tree,
      ownDatabase,
      groupsOf,
      itemOf(rowId: string): ClickhouseCatalogItem | undefined {
        for (const view of listings.peek().values()) {
          const found = view.listing?.items.find((row) => row.id === rowId);
          if (found) return found;
        }
        return undefined;
      },
      groupOf(rowId: string) {
        for (const database of known.peek().values()) {
          const group = groupsOf(database).find((row) => row.id === rowId);
          if (group) return { database, group };
        }
        return undefined;
      },
      loadMore: (rowId) => listingApis.peek().get(rowId)?.loadMore(),
      relationOf: (rowId) => relationViews.value.get(rowId),
      // An open object row reads its columns again.
      refreshRelation(rowId: string): void {
        relations.items
          .peek()
          .find((item) => item.api.rowId === rowId)
          ?.api.refresh();
      },
      async refreshAll(quiet = false): Promise<void> {
        // The connection's level, then databases, then the groups of a database.
        await refreshInWaves(
          () => listingApis.peek(),
          (rowId) => clickhouseRefreshWave(rowId, known.peek().get(rowId)?.kind),
          quiet
        );
        for (const item of relations.items.peek()) void item.api.refresh();
      },
      refresh(rowId: string): void {
        const open = listingApis.peek().get(rowId);
        if (open) open.refresh();
        else refreshOnOpen.add(rowId);
      }
    };
  }
);

/**
 * Refresh All's wave of a ClickHouse listing row: the connection's own listing, then a
 * database's, then a group's (`nav:`). `kind` is the row's catalog kind.
 */
export function clickhouseRefreshWave(rowId: string, kind: string | undefined): number {
  if (kind === 'database') return 1;
  return rowId.startsWith('nav:') ? 2 : 0;
}

export function isClickhouseNavigation(api: NavigationMemberApi): api is ClickhouseNavigationApi {
  return api.providerId === 'clickhouse' && api.mode === 'tree';
}
