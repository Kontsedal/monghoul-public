/** MongoDB catalog contracts. A resource is a database or a collection, found by its locator. */
import type { CollectionSizeStats, DbSizeStats } from '../../connectionTypes';
import { TREE_ID_SEPARATOR } from '../../tree/treeIdSeparator';

/** A MongoDB database or collection, version 1. */
export type MongoLocator =
  | { providerId: 'mongodb'; version: 1; kind: 'database'; database: string }
  | { providerId: 'mongodb'; version: 1; kind: 'collection'; database: string; collection: string };

/** What `listCollections` reports a collection to be. */
type MongoCollectionType = 'collection' | 'view' | 'timeseries';

/**
 * `stale`: a write may have changed it, rows show and a refresh is due. `unverified`: the client
 * key changed, so rows stay hidden until a refresh.
 */
export type CatalogListingState = 'never' | 'complete' | 'stale' | 'unverified';

export interface CatalogListing {
  state: CatalogListingState;
  /** When the last successful listing committed, in ms; null for `never`. */
  listedAt: number | null;
}

export type MongoCatalogItem =
  | {
      id: string;
      locator: Extract<MongoLocator, { kind: 'database' }>;
      kind: 'database';
      name: string;
      parentId: null;
      hasChildren: boolean;
    }
  | {
      id: string;
      locator: Extract<MongoLocator, { kind: 'collection' }>;
      kind: 'collection';
      name: string;
      parentId: string;
      hasChildren: boolean;
      metadata: { collectionType: MongoCollectionType };
    };

/** A MongoDB page is the whole listing; `listing.state` tells never-listed from empty. */
export interface MongoCatalogPage {
  items: MongoCatalogItem[];
  nextToken: string | null;
  observedAt: number;
  complete: boolean;
  listing: CatalogListing;
}

/** A key's value is a direction or a type name, as the driver reports it. */
export interface MongoCatalogIndex {
  name: string;
  key: Record<string, number | string>;
  unique?: boolean;
  sparse?: boolean;
  background?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  size?: number;
  accessOps?: number;
  accessSince?: string;
}

/** From the cache only. */
export type MongoResourceDescription =
  | {
      locator: Extract<MongoLocator, { kind: 'database' }>;
      kind: 'database';
      /** The state of the databases listing the database was cached in. */
      listing: CatalogListing;
      stats: DbSizeStats | null;
      /** How many collections the cache holds for the database. */
      collectionCount: number;
    }
  | {
      locator: Extract<MongoLocator, { kind: 'collection' }>;
      kind: 'collection';
      collectionType: MongoCollectionType;
      /** The state of the collection's indexes listing. */
      listing: CatalogListing;
      indexes: MongoCatalogIndex[];
      validation: { hasValidator: boolean; level: string; action: string } | null;
      stats: CollectionSizeStats | null;
      /** A stored schema with at least one field. */
      hasSchema: boolean;
      /** The stored schema's size and age, when one is stored. */
      schema: { fieldCount: number; sampleSize: number; analyzedAt: string } | null;
    };

/** Cached children's descriptions, in cache order. */
export interface MongoDescriptionsPage {
  listing: CatalogListing;
  items: MongoResourceDescription[];
}

/** One entry of the palette's local projection: a cached resource and its listing's state. */
export interface MongoCachedResource {
  connectionId: string;
  item: MongoCatalogItem;
  /** The state of the listing the resource was cached in, and when it was listed. */
  listing: CatalogListing;
}

/** A MongoDB listing request: the databases (parent null) or a database's collections. */
export interface MongoCatalogRequest {
  connectionId: string;
  parent: Extract<MongoLocator, { kind: 'database' }> | null;
  refresh: boolean;
  /** The common contract's bound. A MongoDB page is the whole listing and is not cut by it. */
  pageSize: number;
}

/** The sidebar's node id, unchanged from v1, so saved expansion keeps its meaning. */
export function mongoCatalogItemId(connectionId: string, locator: MongoLocator): string {
  return locator.kind === 'database'
    ? `db:${[connectionId, locator.database].join(TREE_ID_SEPARATOR)}`
    : `collection:${[connectionId, locator.database, locator.collection].join(TREE_ID_SEPARATOR)}`;
}
