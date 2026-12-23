/**
 * The command palette's olas queries: every read the palette subscribes to, in the order the
 * controller made them. A sibling module on the controller's `ctx` (`client-architecture.md`
 * "Splitting a big controller").
 */
import type { Ctx } from '@kontsedal/olas-core';
import { createQuery } from '@kontsedal/olas-core';
import { sqlPinsQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { cachedResourcesQuery } from '@renderer/data/queries/catalog/providerCatalog';
import {
  cachedSqlObjectsQuery,
  paletteDatabasesQuery
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { closedTabsQuery, type TabSearchInput, tabSearchQuery } from '@renderer/data/queries/tab';
import { getShellQuery } from '@renderer/data/queries/workspace';

/** The only input `tab.search` ever gets. */
const OPEN_TABS_INPUT: TabSearchInput = { status: 'active', limit: 200 };

export function createPaletteSources(ctx: Ctx) {
  const closedTabsSubscription = createQuery(ctx, closedTabsQuery, { key: () => [] as [] });
  const openTabsSubscription = createQuery(ctx, tabSearchQuery, {
    key: (): [TabSearchInput] => [OPEN_TABS_INPUT]
  });
  const pinnedCollectionsSubscription = createQuery(ctx, pinnedCollectionsQuery, {
    key: () => [] as []
  });
  const favoriteQueriesSubscription = createQuery(ctx, favoriteQueriesQuery, {
    key: () => [] as []
  });
  /**
   * `profilesQuery`: the profiles, for each connection row and every row's connection name and
   * colour. The `?? EMPTY` defaulting below means `undefined` while the read is in flight shows
   * an empty item list.
   */
  const connectionsSubscription = createQuery(ctx, profilesQuery, { key: () => [] as [] });
  /** Every engine's summaries, for a SQL draft's connection name. */
  const summariesSubscription = createQuery(ctx, providerProfilesListQuery, {
    key: () => [] as []
  });
  /**
   * `providerCatalog.listCachedResources`: every cached database and collection, the database
   * and collection rows. Local only: it never reaches a server.
   */
  const resourcesSubscription = createQuery(ctx, cachedResourcesQuery, { key: () => [] as [] });
  // The SQL engines' cached objects, which Browse opens.
  const sqlObjectsSubscription = createQuery(ctx, cachedSqlObjectsQuery, { key: () => [] as [] });
  // Redis's rows and the connection preview: the cached databases the trees show, and the pins,
  // never a scan.
  const databasesSubscription = createQuery(ctx, paletteDatabasesQuery, { key: () => [] as [] });
  const pinsSubscription = createQuery(ctx, sqlPinsQuery, { key: () => [] as [] });
  /**
   * `workspace.getShell` — the root is always subscribed, so this is a free read off the shared
   * cache. It supplies the two things that tell same-titled tabs apart: which panel each one is
   * in, and which one the user is currently looking at.
   */
  const shellSubscription = createQuery(ctx, getShellQuery, { key: () => [] as [] });
  /**
   * `snippets.getAll` — also already cached (the root derives its own `getDefaultCode` from it).
   * Here it is only so the collection preview's footnote quotes the query Enter will ACTUALLY
   * open, custom default snippet included.
   */
  const snippetsSubscription = createQuery(ctx, snippetsQuery, { key: () => [] as [] });

  return {
    closedTabsSubscription,
    openTabsSubscription,
    pinnedCollectionsSubscription,
    favoriteQueriesSubscription,
    connectionsSubscription,
    summariesSubscription,
    resourcesSubscription,
    sqlObjectsSubscription,
    databasesSubscription,
    pinsSubscription,
    shellSubscription,
    snippetsSubscription
  };
}
