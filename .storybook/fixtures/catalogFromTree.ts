/**
 * The providerCatalog answers, read off a nested connection tree.
 *
 * A world, or a client test, keeps its connections as v1's nested tree (`databases`, each with
 * `collections`, each with `sizeStats`, `indexes`, `schema` and `validation`). The renderer reads
 * that data through the catalog routes, so these functions answer each route from
 * the same tree: a scene or a test that changes the tree shows the same rows in every read. Every
 * listing reads as `complete`, listed now.
 */
import { mongoCatalogItemId } from '@shared/providers/mongodb/mongoCatalog';

/** A nested tree as the worlds and the tests hold it: loose, because fixtures are partial. */
type Tree = unknown;
type NestedCollection = {
  name: string;
  type?: string;
  sizeStats?: unknown;
  indexes?: unknown[];
  schema?: { fields?: unknown[]; sampleSize?: number; analyzedAt?: string } | null;
  validation?: { hasValidator?: boolean; level?: string; action?: string } | null;
};
type NestedDatabase = { name: string; sizeStats?: unknown; collections?: NestedCollection[] };
type NestedConnection = { id: string; databases?: NestedDatabase[] };

export type CatalogParentInput = { connectionId: string; parent: { database: string } | null };

const databaseLocator = (database: string) =>
  ({ providerId: 'mongodb', version: 1, kind: 'database', database }) as const;
const collectionLocator = (database: string, collection: string) =>
  ({ providerId: 'mongodb', version: 1, kind: 'collection', database, collection }) as const;

const collectionType = (type: string | undefined) =>
  type === 'view' || type === 'timeseries' ? type : 'collection';

function connectionsOf(tree: Tree): NestedConnection[] {
  return Array.isArray(tree) ? (tree as NestedConnection[]) : [];
}

function databasesOf(tree: Tree, connectionId: string): NestedDatabase[] {
  return connectionsOf(tree).find((c) => c.id === connectionId)?.databases ?? [];
}

function collectionsOf(tree: Tree, connectionId: string, database: string): NestedCollection[] {
  return databasesOf(tree, connectionId).find((db) => db.name === database)?.collections ?? [];
}

const listedNow = () => ({ state: 'complete' as const, listedAt: Date.now() });

/** `providerCatalog.listChildren`: one complete listing page of the parent. */
export function listingFrom(tree: Tree, input: CatalogParentInput) {
  const { connectionId } = input;
  const listing = listedNow();
  const page = (items: unknown[]) => ({
    items,
    nextToken: null,
    observedAt: listing.listedAt,
    complete: true,
    listing
  });
  if (input.parent === null) {
    return page(
      databasesOf(tree, connectionId).map((db) => ({
        id: mongoCatalogItemId(connectionId, databaseLocator(db.name)),
        locator: databaseLocator(db.name),
        kind: 'database',
        name: db.name,
        parentId: null,
        hasChildren: true
      }))
    );
  }
  const database = input.parent.database;
  return page(
    collectionsOf(tree, connectionId, database).map((coll) => ({
      id: mongoCatalogItemId(connectionId, collectionLocator(database, coll.name)),
      locator: collectionLocator(database, coll.name),
      kind: 'collection',
      name: coll.name,
      parentId: mongoCatalogItemId(connectionId, databaseLocator(database)),
      hasChildren: true,
      metadata: { collectionType: collectionType(coll.type) }
    }))
  );
}

function describeCollection(database: string, coll: NestedCollection) {
  const fields = Array.isArray(coll.schema?.fields) ? coll.schema.fields : [];
  return {
    locator: collectionLocator(database, coll.name),
    kind: 'collection' as const,
    collectionType: collectionType(coll.type),
    listing: listedNow(),
    indexes: coll.indexes ?? [],
    validation: coll.validation
      ? {
          // A v1 fixture names no `hasValidator`: a validation it holds is a validator.
          hasValidator: coll.validation.hasValidator ?? true,
          level: String(coll.validation.level ?? 'strict'),
          action: String(coll.validation.action ?? 'error')
        }
      : null,
    stats: coll.sizeStats ?? null,
    hasSchema: fields.length > 0,
    schema: coll.schema
      ? {
          fieldCount: fields.length,
          sampleSize: Number(coll.schema.sampleSize ?? 0),
          analyzedAt: String(coll.schema.analyzedAt ?? '')
        }
      : null
  };
}

/** `providerCatalog.describeChildren`: the descriptions of the parent's children. */
export function descriptionsFrom(tree: Tree, input: CatalogParentInput) {
  const { connectionId } = input;
  if (input.parent === null) {
    return {
      listing: listedNow(),
      items: databasesOf(tree, connectionId).map((db) => ({
        locator: databaseLocator(db.name),
        kind: 'database' as const,
        listing: listedNow(),
        stats: db.sizeStats ?? null,
        collectionCount: db.collections?.length ?? 0
      }))
    };
  }
  const database = input.parent.database;
  return {
    listing: listedNow(),
    items: collectionsOf(tree, connectionId, database).map((coll) =>
      describeCollection(database, coll)
    )
  };
}

/** `providerCatalog.describe`: one database's or collection's description. */
export function descriptionFrom(
  tree: Tree,
  input: {
    connectionId: string;
    locator: { kind: 'database' | 'collection'; database: string; collection?: string };
  }
) {
  const { connectionId, locator } = input;
  if (locator.kind === 'database') {
    return descriptionsFrom(tree, { connectionId, parent: null }).items.find(
      (d) => d.locator.database === locator.database
    );
  }
  const coll = collectionsOf(tree, connectionId, locator.database).find(
    (c) => c.name === locator.collection
  );
  return coll ? describeCollection(locator.database, coll) : undefined;
}

/** `providerCatalog.listCachedResources`: every cached row, in the tree's order, one page. */
export function cachedResourcesFrom(
  tree: Tree,
  input: { connectionId?: string; cursor?: string; pageSize: number }
) {
  const rows: unknown[] = [];
  for (const connection of connectionsOf(tree)) {
    if (input.connectionId && connection.id !== input.connectionId) continue;
    for (const db of connection.databases ?? []) {
      const dbLocator = databaseLocator(db.name);
      rows.push({
        connectionId: connection.id,
        listing: listedNow(),
        item: {
          id: mongoCatalogItemId(connection.id, dbLocator),
          locator: dbLocator,
          kind: 'database',
          name: db.name,
          parentId: null,
          hasChildren: true
        }
      });
      for (const coll of db.collections ?? []) {
        const locator = collectionLocator(db.name, coll.name);
        rows.push({
          connectionId: connection.id,
          listing: listedNow(),
          item: {
            id: mongoCatalogItemId(connection.id, locator),
            locator,
            kind: 'collection',
            name: coll.name,
            parentId: mongoCatalogItemId(connection.id, dbLocator),
            hasChildren: true,
            metadata: { collectionType: collectionType(coll.type) }
          }
        });
      }
    }
  }
  const start = input.cursor ? Number(input.cursor) : 0;
  const end = start + input.pageSize;
  return {
    items: rows.slice(start, end),
    nextCursor: end < rows.length ? String(end) : null
  };
}

/** The profiles of a tree, as `connectionTree.get` answers them. */
export function profilesFrom(tree: Tree): unknown[] {
  return connectionsOf(tree).map(({ databases: _tree, ...profile }) => profile);
}
