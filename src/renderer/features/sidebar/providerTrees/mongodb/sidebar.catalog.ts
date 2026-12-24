/**
 * The sidebar's catalog reads. One member per open list: an expanded connection reads its databases
 * and an expanded database its collections through `catalogListQuery`, with details through
 * `catalogDescriptionsQuery`. The members belong to MongoDB's navigation member of their connection
 * (`sidebar.mongoNavigation.ts`), suspended while the row is collapsed. The page carries the
 * listing's state and `listedAt`, so the tree tells a never-listed list from an empty one after a
 * restart and knows its age.
 *
 * The sidebar also reads every cached row (`cachedResourcesQuery`), so a closed list keeps its rows
 * (names and types only): an expand shows them at once and search finds them. Reloading an
 * `unverified` list and the freshness read use only the open lists.
 *
 * `refreshListing` and `refreshIndexes` take the next request generation of their list, and an
 * answer applies only while its generation is the newest; an older answer or failure answers
 * `replaced` and changes nothing.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery } from '@kontsedal/olas-core';
import {
  cachedResourcesQuery,
  catalogDescriptionsQuery,
  catalogListQuery,
  describeCollection,
  fetchListing,
  groupCachedResources,
  refreshIndexListing
} from '@renderer/data/queries/catalog/providerCatalog';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { NavigationHost } from '@renderer/workspace/providers/navigation/providerNavigationHost';
import type { NavigationMemberApi } from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import type { CollectionSizeStats, DbSizeStats } from '@shared/connectionTypes';
import type {
  CatalogListing,
  MongoCachedResource,
  MongoCatalogIndex,
  MongoCatalogPage,
  MongoDescriptionsPage,
  MongoResourceDescription
} from '@shared/providers/mongodb/mongoCatalog';
import { indexListKeyOf, listingKeyOf } from './sidebar.listings';
import { isMongoNavigation, type MongoNavigationApi } from './sidebar.mongoNavigation';

export {
  type IndexListKey,
  indexListKeyOf,
  isListed,
  type ListingKey,
  listingKeyOf
} from './sidebar.listings';

export interface SidebarCatalogCollaborators {
  /** The navigation host: MongoDB's members own the open lists. */
  navigation: NavigationHost;
}

export interface SidebarCatalog {
  /** The page of each open list that has one, by the list's tree ID. */
  pages: ReadSignal<ReadonlyMap<string, MongoCatalogPage>>;
  /** The descriptions of each open list that has them, by the list's tree ID. */
  descriptions: ReadSignal<ReadonlyMap<string, MongoDescriptionsPage>>;
  /** Every cached row of every list, open or not; undefined before the read lands. */
  cachedResources: ReadSignal<readonly MongoCachedResource[] | undefined>;
  /**
   * The listing of `listId` as the sidecar's cache holds it now. Undefined for an ID that owns
   * none. It reads the route itself, not the query entry, so an expand or a reveal decides on
   * the listing's current state and not on a page read earlier.
   */
  readListing: (listId: string) => Promise<MongoCatalogPage | undefined>;
  /** The collection an `indexes` row's list belongs to, as the cache describes it now. */
  readIndexList: (listId: string) => Promise<MongoResourceDescription | undefined>;
  /**
   * The listing of `listId`, listed on the server. `applied` when its answer is now the
   * listing's page; `replaced` when a newer refresh of the listing started meanwhile. Rejects
   * with the newest refresh's failure.
   */
  refreshListing: (listId: string) => Promise<'applied' | 'replaced'>;
  /** An `indexes` row's list, listed on the server, with `refreshListing`'s answers. */
  refreshIndexes: (listId: string) => Promise<'applied' | 'replaced'>;
  /**
   * Re-read the details of the list `listId` (a connection, a database or an `indexes` row), and
   * resolve once they landed, so a refresh's spinner stops after the rows show. Never rejects.
   */
  rereadDetails: (listId: string) => Promise<void>;
  /**
   * Re-read a list after a write changed it: a connection's or a database's
   * page and its details, or an `indexes` row's details. Resolves once they landed, so a write's
   * success toast follows the change on screen. Never rejects.
   */
  rereadList: (listId: string) => Promise<void>;
}

const NO_PAGES: ReadonlyMap<string, MongoCatalogPage> = new Map();
const NO_DESCRIPTIONS: ReadonlyMap<string, MongoDescriptionsPage> = new Map();

/** One map over every MongoDB member's map of `pick`. */
function foldMembers<V>(
  members: readonly NavigationMemberApi[],
  pick: (member: MongoNavigationApi) => ReadonlyMap<string, V>,
  empty: ReadonlyMap<string, V>
): ReadonlyMap<string, V> {
  let out: Map<string, V> | undefined;
  for (const member of members) {
    if (!isMongoNavigation(member)) continue;
    const map = pick(member);
    if (map.size === 0) continue;
    out ??= new Map();
    for (const [listId, value] of map) out.set(listId, value);
  }
  return out ?? empty;
}

export function createSidebarCatalog(
  ctx: Ctx,
  collaborators: SidebarCatalogCollaborators
): SidebarCatalog {
  const { navigation } = collaborators;

  /**
   * Every open list's page and details, folded over MongoDB's navigation members: each
   * member owns its connection's open lists, and the host builds a member only for a profile in
   * the summaries, so a deleted profile's rows read nothing. A collapsed
   * connection's member is suspended and keeps the pages it read.
   */
  const pages = computed<ReadonlyMap<string, MongoCatalogPage>>(() =>
    foldMembers(navigation.members.value, (member) => member.pages.value, NO_PAGES)
  );
  const descriptions = computed<ReadonlyMap<string, MongoDescriptionsPage>>(() =>
    foldMembers(navigation.members.value, (member) => member.descriptions.value, NO_DESCRIPTIONS)
  );

  const cachedSub = createQuery(ctx, cachedResourcesQuery, { key: () => [] as [] });
  const cachedResources = computed<readonly MongoCachedResource[] | undefined>(
    () => cachedSub.data.value
  );

  async function readListing(listId: string): Promise<MongoCatalogPage | undefined> {
    const key = listingKeyOf(listId);
    if (!key) return undefined;
    return fetchListing(ctx.deps.trpc, key.connectionId, key.database);
  }

  /** One collection's description (`describe`), not its database's. */
  async function readIndexList(listId: string): Promise<MongoResourceDescription | undefined> {
    const key = indexListKeyOf(listId);
    if (!key) return undefined;
    return describeCollection(ctx.deps.trpc, key.connectionId, key.database, key.collection);
  }

  const generations = new Map<string, number>();

  /**
   * Runs `refresh` behind the list's request generation (see the module note). `refresh` gets
   * `newest`, and writes only while it answers true; it answers false when its write did not
   * apply.
   */
  async function behindGeneration(
    listId: string,
    refresh: (newest: () => boolean) => Promise<boolean>
  ): Promise<'applied' | 'replaced'> {
    const generation = (generations.get(listId) ?? 0) + 1;
    generations.set(listId, generation);
    const newest = () => generations.get(listId) === generation;
    try {
      return (await refresh(newest)) ? 'applied' : 'replaced';
    } catch (error) {
      if (!newest()) return 'replaced';
      throw error;
    }
  }

  function refreshListing(listId: string): Promise<'applied' | 'replaced'> {
    const key = listingKeyOf(listId);
    if (!key) return Promise.resolve('replaced');
    return behindGeneration(listId, async (newest) => {
      const page = await fetchListing(ctx.deps.trpc, key.connectionId, key.database, {
        refresh: true
      });
      if (!newest()) return false;
      const listing = bindFor(ctx.deps.trpc, catalogListQuery);
      // A push's re-read of a later commit may have landed first: the newer page stays.
      const held = listing.peek(key.connectionId, key.database)?.listing.listedAt ?? null;
      if (held !== null && page.listing.listedAt !== null && held > page.listing.listedAt) {
        return false;
      }
      listing.replace(key.connectionId, key.database, page);
      return true;
    });
  }

  function refreshIndexes(listId: string): Promise<'applied' | 'replaced'> {
    const key = indexListKeyOf(listId);
    if (!key) return Promise.resolve('replaced');
    // The caller re-reads the database's details (`rereadDetails`) once this answers, so the rows
    // show the new indexes before the spinner stops.
    return behindGeneration(listId, async (newest) => {
      await refreshIndexListing(ctx.deps.trpc, key.connectionId, key.database, key.collection);
      return newest();
    });
  }

  async function rereadDetails(listId: string): Promise<void> {
    const listing = listingKeyOf(listId);
    const indexes = listing ? undefined : indexListKeyOf(listId);
    const connectionId = listing?.connectionId ?? indexes?.connectionId;
    if (connectionId === undefined) return;
    const database = listing ? listing.database : (indexes?.database ?? null);
    await bindFor(ctx.deps.trpc, catalogDescriptionsQuery)
      .invalidate(connectionId, database)
      .catch(() => undefined);
  }

  async function rereadList(listId: string): Promise<void> {
    const key = listingKeyOf(listId);
    if (!key) return rereadDetails(listId);
    await Promise.all([
      bindFor(ctx.deps.trpc, catalogListQuery)
        .invalidate(key.connectionId, key.database)
        .catch(() => undefined),
      rereadDetails(listId)
    ]);
  }

  return {
    pages,
    descriptions,
    cachedResources,
    readListing,
    readIndexList,
    refreshListing,
    refreshIndexes,
    rereadDetails,
    rereadList
  };
}

/** A tree row's collection, in the shape the projection, the hover card and the menu read. */
export interface TreeCollection {
  name: string;
  type: string;
  sizeStats?: CollectionSizeStats | undefined;
  indexes?: MongoCatalogIndex[];
  /** The stored schema's size and age; absent when no schema is stored. */
  schema?: { fieldCount: number; sampleSize: number; analyzedAt: string };
  validation?: { hasValidator: boolean; level: string; action: string };
  /** The state of the collection's indexes listing. */
  indexListing?: CatalogListing;
}

export interface TreeDatabase {
  name: string;
  sizeStats?: DbSizeStats | undefined;
  /** How many collections the cache holds for the database. */
  collectionCount?: number;
  collections: TreeCollection[];
}

/** A MongoDB connection with the databases the tree shows under it. */
export type TreeConnection = ProfileRecord & { databases: TreeDatabase[] };

function collectionRow(
  name: string,
  type: string,
  details: MongoResourceDescription | undefined
): TreeCollection {
  if (details?.kind !== 'collection') return { name, type };
  return {
    name,
    type,
    sizeStats: details.stats ?? undefined,
    indexes: details.indexes,
    ...(details.schema ? { schema: details.schema } : {}),
    ...(details.validation ? { validation: details.validation } : {}),
    indexListing: details.listing
  };
}

function detailsByName(page: MongoDescriptionsPage | undefined) {
  const byName = new Map<string, MongoResourceDescription>();
  for (const d of page?.items ?? []) {
    byName.set(d.kind === 'database' ? d.locator.database : d.locator.collection, d);
  }
  return byName;
}

/**
 * The connections the tree renders. An open list shows its listing page's rows, each with
 * its details from the list's descriptions; a row whose details have not landed shows with none.
 * A closed list shows its cached rows (`cached`): names and collection types, with no details.
 */
export function treeConnectionsOf<Profile extends { id: string }>(
  connections: readonly Profile[],
  pages: ReadonlyMap<string, MongoCatalogPage>,
  descriptions: ReadonlyMap<string, MongoDescriptionsPage>,
  cached: readonly MongoCachedResource[] | undefined
): (Profile & { databases: TreeDatabase[] })[] {
  // One pass over the cached rows, so each closed list is a lookup.
  const grouped = cached ? groupCachedResources(cached) : undefined;
  return connections.map((connection) => {
    const connectionListId = encodeTreeId('connection', connection.id);
    const databasePage = pages.get(connectionListId);
    const databaseDetails = detailsByName(descriptions.get(connectionListId));
    const own = grouped?.get(connection.id);
    const databaseNames = databasePage
      ? databasePage.items.map((item) => item.name)
      : (own?.databases ?? []);
    const databases: TreeDatabase[] = databaseNames.map((name) => {
      const details = databaseDetails.get(name);
      const databaseListId = encodeTreeId('db', connection.id, name);
      const collectionPage = pages.get(databaseListId);
      const collectionDetails = detailsByName(descriptions.get(databaseListId));
      const collections = collectionPage
        ? collectionPage.items.map((item) =>
            collectionRow(
              item.name,
              item.kind === 'collection' ? item.metadata.collectionType : 'collection',
              collectionDetails.get(item.name)
            )
          )
        : (own?.collections.get(name) ?? []).map((row) =>
            collectionRow(row.name, row.collectionType, undefined)
          );
      return {
        name,
        collections,
        ...(details?.kind === 'database'
          ? { sizeStats: details.stats ?? undefined, collectionCount: details.collectionCount }
          : {})
      };
    });
    return { ...connection, databases };
  });
}
