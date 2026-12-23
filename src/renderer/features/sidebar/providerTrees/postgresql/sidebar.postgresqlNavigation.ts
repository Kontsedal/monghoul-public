/**
 * PostgreSQL's navigation member. One per PostgreSQL connection, built by the navigation host
 * when the connection row first expands.
 *
 * - **Open listings.** The root row lists the databases and a database row its schemas. An open
 *   schema lists each relation kind in its own listing, so the tree never mixes kinds, and each
 *   other kind too when the tree options show all object types. A schema is open when its row is
 *   expanded, or when its database shows one schema and the tree folds the schema row into it.
 *   Each open listing is one `postgresqlListingMember`, keyed by the row, the revision and `Show
 *   system schemas`, so an edit or the option restarts it.
 * - **Tree options.** The connection form saves them with `uiState.setProviderTree`; the
 *   member reads them with the saved expansion (`uiState.getProviderState`).
 * - **Known rows.** The databases and schemas the listings returned, by their `pr:` ID: the IDs
 *   name no object, so this map is how an expanded row finds its locator.
 * - **Saved expansion.** The member's expanded `pr:` and `nav:` rows are saved
 *   under the connection's navigation key (`sidebar.sqlExpansion.ts`, every SQL engine's).
 */

import {
  computed,
  createQuery,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import {
  type PostgresqlListingRequest,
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
import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  isPostgresqlNavigationRowId,
  postgresqlLocatorKey,
  postgresqlResourceRowId
} from '@shared/providers/postgresql/postgresqlNavigation';
import {
  DEFAULT_POSTGRESQL_TREE,
  type PostgresqlTreeOptions
} from '@shared/providers/providerUiState';
import { isChildVisible } from '@shared/tree/treeChildFilters';
import { hiddenRowId } from '../../utils/hiddenRowIds';
import { keepSavedExpansion } from '../sidebar.sqlExpansion';
import { refreshInWaves } from '../sidebar.sqlListing';
import type { SqlRelationView } from '../sidebar.sqlRelation';
import { isShownDatabase } from '../sidebar.sqlRows';
import {
  createGroupRows,
  type PostgresqlGroupRow,
  type SchemaLocator
} from './sidebar.postgresqlGroups';
import {
  type PostgresqlListingApi,
  type PostgresqlListingView,
  postgresqlListingMember
} from './sidebar.postgresqlListing';
import { createOpenRelations } from './sidebar.postgresqlRelations';

export type { PostgresqlGroupRow } from './sidebar.postgresqlGroups';

type DatabaseLocator = Extract<PostgresqlLocator, { kind: 'database' }>;

export interface PostgresqlNavigationApi extends NavigationMemberApi {
  readonly providerId: 'postgresql';
  readonly mode: 'tree';
  /** Each open listing's view, by its row ID (`connection:<id>`, a `pr:` or a `nav:` ID). */
  readonly listings: ReadSignal<ReadonlyMap<string, PostgresqlListingView>>;
  /** The connection's tree options; the defaults until the stored value is read. */
  readonly tree: ReadSignal<PostgresqlTreeOptions>;
  /** The profile's own database, which the filter never hides. */
  readonly ownDatabase: ReadSignal<string | undefined>;
  /** The kind groups of a schema item: the relations, then the other kinds. */
  groupsOf(schema: PostgresqlCatalogItem): readonly PostgresqlGroupRow[];
  /** The `Other objects` row of a schema item; its children are the other kinds' listings. */
  otherRowOf(schema: PostgresqlCatalogItem): PostgresqlGroupRow;
  /**
   * The one schema a database row shows in place of its schema rows: its listing is whole
   * and holds one schema, and the options do not always show schemas. Undefined otherwise.
   */
  foldedSchemaOf(databaseRowId: string): PostgresqlCatalogItem | undefined;
  /** The catalog item a `pr:` row shows, from the open listings. */
  itemOf(rowId: string): PostgresqlCatalogItem | undefined;
  /** The group a `nav:` row is, and its schema. */
  groupOf(rowId: string): { schema: PostgresqlCatalogItem; group: PostgresqlGroupRow } | undefined;
  /** Load more of one open listing. Nothing for a row with no listing. */
  loadMore(rowId: string): void;
  /**
   * Retry and Refresh: an open listing lists the server again; a closed row does when it opens
   * next.
   */
  refresh(rowId: string): void;
  /** An open relation row's columns and indexes, or undefined while it is closed. */
  relationOf(rowId: string): SqlRelationView | undefined;
  /** Reads an open relation row's columns again; nothing for a closed one. */
  refreshRelation(rowId: string): void;
  /**
   * Refresh All: every open listing lists the server again, top level first, then the
   * open relation rows read their columns again. Resolves when the listings end.
   */
  refreshAll(quiet?: boolean): Promise<void>;
}

interface OpenListing {
  key: string;
  rowId: string;
  request: PostgresqlListingRequest;
}

export const postgresqlNavigationController = defineController(
  (ctx, props: NavigationMemberProps): PostgresqlNavigationApi => {
    const { connectionId } = props;
    const rootId = encodeTreeId('connection', connectionId);

    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const revision = computed<number | undefined>(
      () => summaries.data.value?.find((row) => row.id === connectionId)?.configRevision
    );
    const state = createQuery(ctx, providerStateQuery, { key: () => [connectionId] });
    const tree = computed(() => state.data.value?.tree ?? DEFAULT_POSTGRESQL_TREE);
    const showSystem = computed(() => tree.value.showSystemSchemas);
    const view = createQuery(ctx, sqlProfileViewQuery, { key: () => [connectionId] });
    // A profile whose own database is `postgres` shows it, though the default filter hides it.
    const ownDatabase = computed<string | undefined>(() => {
      const profile = view.data.value;
      return profile?.availability === 'available' && profile.providerId === 'postgresql'
        ? profile.config.database
        : undefined;
    });

    /** The databases and schemas the listings returned, by row ID. Grows; never shrinks. */
    const known = signal<ReadonlyMap<string, PostgresqlCatalogItem>>(new Map());
    /** Each database row whose whole listing holds one schema, with that schema's row ID. */
    const single = signal<ReadonlyMap<string, string>>(new Map());
    /**
     * A database's one schema, when the tree folds it into the database row. A schema the
     * database's rule hides does not fold: the database shows its hidden row instead.
     */
    const foldedIdOf = (databaseRowId: string): string | undefined => {
      if (tree.value.alwaysShowSchemas) return undefined;
      const id = single.value.get(databaseRowId);
      const schema = id === undefined ? undefined : known.value.get(id);
      if (schema?.locator.kind !== 'schema') return id;
      const { database, schema: name } = schema.locator;
      return isChildVisible(tree.value, [database], name) ? id : undefined;
    };
    const { groupsOf, otherRowOf, isRelationGroup, hasGroupRow } = createGroupRows(connectionId);

    /**
     * A profile that saves no password asks for it once for all its listings, keeps it for the
     * session (`providerProfiles.setSessionPassword`), and the listing lists again. Cancel leaves
     * the listing with its Password needed line.
     */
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
      const system = showSystem.value;
      const expanded = new Set(props.expandedItems.value);
      const request = (
        parent: DatabaseLocator | SchemaLocator | null,
        kinds?: PostgresqlListingRequest['kinds']
      ): PostgresqlListingRequest => ({
        connectionId,
        revision: rev,
        parent,
        parentKey: parent === null ? 'root' : postgresqlLocatorKey(parent),
        kinds,
        showSystem: system
      });
      const { showAllKinds } = tree.value;
      const next: OpenListing[] = [];
      const add = (rowId: string, listing: PostgresqlListingRequest) =>
        next.push({ key: `${rowId}|${rev}|${system}`, rowId, request: listing });
      // A closed root opens nothing below it.
      if (expanded.has(rootId)) add(rootId, request(null));
      const options = tree.value;
      const own = ownDatabase.value;
      for (const item of expanded.has(rootId) ? known.value.values() : []) {
        const { locator } = item;
        // A database the filter hides draws no row while the root's hidden row is closed, so
        // nothing lists under it.
        if (
          !isShownDatabase(locator.database, options, own) &&
          !expanded.has(hiddenRowId(rootId))
        ) {
          continue;
        }
        if (locator.kind === 'database') {
          if (expanded.has(item.id)) add(item.id, request(locator));
          continue;
        }
        if (locator.kind !== 'schema') continue;
        // A schema lists only while its database row is open too: a closed database hides it.
        const database = postgresqlResourceRowId(connectionId, {
          version: 1,
          providerId: 'postgresql',
          kind: 'database',
          database: locator.database
        });
        if (!expanded.has(database)) continue;
        if (!expanded.has(item.id) && foldedIdOf(database) !== item.id) continue;
        // A schema the database's rule hides lists only while the database's hidden row is open.
        if (
          !isChildVisible(options, [locator.database], locator.schema) &&
          !expanded.has(hiddenRowId(database))
        ) {
          continue;
        }
        // Each kind lists on its own, so the rows never mix kinds. The other kinds
        // list with their schema, so an empty `Other objects` row is never drawn.
        for (const group of groupsOf(item)) {
          if (isRelationGroup(group) || showAllKinds) add(group.id, request(locator, group.kinds));
        }
      }
      const same =
        next.length === previous.length && next.every((open, i) => open.key === previous[i]?.key);
      if (!same) previous = next;
      return previous;
    });

    /** The closed rows a Refresh opened: each one's first listing goes to the server. */
    const refreshOnOpen = new Set<string>();
    /**
     * The closed database rows a Refresh opened. Once the database's listing is read, its folded
     * schema's kinds list from the server too, not from the cache.
     */
    const refreshFolded = new Set<string>();
    const lists = ctx.collection({
      source: openListings,
      keyOf: (open: OpenListing) => open.key,
      controller: postgresqlListingMember,
      propsOf: (open: OpenListing) => ({
        rowId: open.rowId,
        request: open.request,
        askPassword,
        takeRefresh: () => refreshOnOpen.delete(open.rowId)
      })
    });

    const listingApis = computed<ReadonlyMap<string, PostgresqlListingApi>>(
      () => new Map(lists.items.value.map((item) => [item.api.rowId, item.api]))
    );
    const listings = computed<ReadonlyMap<string, PostgresqlListingView>>(() => {
      const byRow = new Map<string, PostgresqlListingView>();
      for (const api of listingApis.value.values()) byRow.set(api.rowId, api.view.value);
      return byRow;
    });

    const { relations, listedRelations, relationViews } = createOpenRelations(ctx, {
      connectionId,
      revision,
      expandedItems: props.expandedItems,
      listings
    });

    // Learn the databases and schemas the listings return, so their rows can open, and each
    // database whose whole listing holds one schema.
    ctx.effect(() => {
      const seen = known.peek();
      let next: Map<string, PostgresqlCatalogItem> | undefined;
      const ones = new Map<string, string>();
      for (const [rowId, view] of listings.value) {
        const items = view.listing?.items ?? [];
        for (const item of items) {
          if (item.kind !== 'database' && item.kind !== 'schema') continue;
          if (seen.get(item.id) === item) continue;
          next ??= new Map(seen);
          next.set(item.id, item);
        }
        const only = items[0];
        // A failed refresh keeps the rows it had, so it keeps the fold too. A stale
        // listing did not finish, so its one schema may not be the only one.
        if (
          items.length === 1 &&
          only?.kind === 'schema' &&
          !view.canLoadMore &&
          view.listing?.coverage === 'complete'
        ) {
          ones.set(rowId, only.id);
        }
      }
      // A Refresh of a closed database: its folded schema's kinds take a server listing when
      // they open, which is in this same turn.
      for (const databaseRowId of [...refreshFolded]) {
        if (!listings.value.get(databaseRowId)?.listing) continue;
        refreshFolded.delete(databaseRowId);
        const schemaId = tree.peek().alwaysShowSchemas ? undefined : ones.get(databaseRowId);
        const schema = schemaId === undefined ? undefined : (next ?? seen).get(schemaId);
        if (schema) for (const group of groupsOf(schema)) refreshOnOpen.add(group.id);
      }
      if (next) known.set(next);
      const was = single.peek();
      if (was.size !== ones.size || [...ones].some(([id, schema]) => was.get(id) !== schema)) {
        single.set(ones);
      }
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
          // An open relation row keeps its columns open after a reload.
          if (listedRelations.value.has(id)) return true;
          return hasGroupRow(id);
        });
      }
    });

    return {
      connectionId,
      providerId: 'postgresql',
      mode: 'tree',
      listings,
      tree,
      ownDatabase,
      groupsOf,
      otherRowOf,
      foldedSchemaOf(databaseRowId: string): PostgresqlCatalogItem | undefined {
        const id = foldedIdOf(databaseRowId);
        return id === undefined ? undefined : known.value.get(id);
      },
      itemOf(rowId: string): PostgresqlCatalogItem | undefined {
        for (const view of listings.peek().values()) {
          const found = view.listing?.items.find((row) => row.id === rowId);
          if (found) return found;
        }
        return undefined;
      },
      groupOf(rowId: string) {
        for (const schema of known.peek().values()) {
          if (schema.kind !== 'schema') continue;
          const group =
            groupsOf(schema).find((row) => row.id === rowId) ??
            (otherRowOf(schema).id === rowId ? otherRowOf(schema) : undefined);
          if (group) return { schema, group };
        }
        return undefined;
      },
      loadMore: (rowId) => listingApis.peek().get(rowId)?.loadMore(),
      relationOf: (rowId) => relationViews.value.get(rowId),
      // An open relation row reads its columns again.
      refreshRelation(rowId: string): void {
        relations.items
          .peek()
          .find((item) => item.api.rowId === rowId)
          ?.api.refresh();
      },
      async refreshAll(quiet = false): Promise<void> {
        // The connection's level, then databases, then schemas, then the kinds of a schema.
        await refreshInWaves(
          () => listingApis.peek(),
          (rowId) => postgresqlRefreshWave(rowId, known.peek().get(rowId)?.kind),
          quiet
        );
        for (const item of relations.items.peek()) void item.api.refresh();
      },
      refresh(rowId: string): void {
        const open = listingApis.peek().get(rowId);
        // A closed row lists from the server when it opens.
        if (open) {
          open.refresh();
          return;
        }
        refreshOnOpen.add(rowId);
        if (known.peek().get(rowId)?.kind === 'database') refreshFolded.add(rowId);
      }
    };
  }
);

/**
 * Refresh All's wave of a PostgreSQL listing row: the connection's own listing, then a
 * database's, then a schema's, then a group's (`nav:`). `kind` is the row's catalog kind.
 */
export function postgresqlRefreshWave(rowId: string, kind: string | undefined): number {
  if (kind === 'database') return 1;
  if (kind === 'schema') return 2;
  return rowId.startsWith('nav:') ? 3 : 0;
}

export function isPostgresqlNavigation(api: NavigationMemberApi): api is PostgresqlNavigationApi {
  return api.providerId === 'postgresql' && api.mode === 'tree';
}
