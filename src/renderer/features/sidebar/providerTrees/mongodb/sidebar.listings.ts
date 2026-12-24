/**
 * The listings a tree row names: a connection row lists its
 * databases, a database row its collections, and an `indexes` row its collection's indexes. Pure;
 * the sidebar catalog and MongoDB's navigation member both read them.
 */
import { decodeTreeId } from '@renderer/utils/treeIds';
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import { parseCollectionChildId } from '@shared/tree/treeChildIds';

/** The listing a list's tree ID names: a connection's databases or a database's collections. */
export interface ListingKey {
  listId: string;
  connectionId: string;
  database: string | null;
}

/** The listing of a connection row or a database row; undefined for any other ID. */
export function listingKeyOf(listId: string): ListingKey | undefined {
  if (listId.startsWith('connection:')) {
    const [connectionId] = decodeTreeId(listId, 'connection');
    return connectionId ? { listId, connectionId, database: null } : undefined;
  }
  if (listId.startsWith('db:')) {
    const [connectionId, database] = decodeTreeId(listId, 'db');
    return connectionId && database !== undefined ? { listId, connectionId, database } : undefined;
  }
  return undefined;
}

/** The collection an `indexes` row's list belongs to; undefined for any other ID. */
export interface IndexListKey {
  listId: string;
  connectionId: string;
  database: string;
  collection: string;
}

export function indexListKeyOf(listId: string): IndexListKey | undefined {
  const child = parseCollectionChildId(listId);
  if (child?.kind !== 'indexes') return undefined;
  const [connectionId, database, collection] = decodeTreeId(child.collectionId, 'collection');
  if (!connectionId || database === undefined || collection === undefined) return undefined;
  return { listId, connectionId, database, collection };
}

/** Whether the rows of a listing in this state show: listed, or listed and maybe changed. */
export function isListed(page: { listing: CatalogListing } | undefined): boolean {
  return page?.listing.state === 'complete' || page?.listing.state === 'stale';
}
