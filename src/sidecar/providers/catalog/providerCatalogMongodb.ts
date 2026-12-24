/**
 * The MongoDB branch of the providerCatalog routes: a listing, one description and a listing's
 * descriptions, from the cache. Only a `refresh` reads the server first, as one catalog row. The
 * router (`providerCatalog.ts`) chooses the branch.
 */
import type { CollectionSizeStats, ConnectionData, DbSizeStats } from '@shared/connectionTypes';
import {
  type CatalogListing,
  type MongoCatalogIndex,
  type MongoCatalogItem,
  type MongoCatalogPage,
  type MongoCatalogRequest,
  type MongoDescriptionsPage,
  type MongoLocator,
  type MongoResourceDescription,
  mongoCatalogItemId
} from '@shared/providers/mongodb/mongoCatalog';
import { TRPCError } from '@trpc/server';
import type { MongoCatalogModel } from '../mongodb/catalog/mongoCatalogModel';
import { collectionLocator, collectionType, databaseLocator } from './providerCatalogCached';
import { type CatalogLogDeps, loggedCatalog } from './providerCatalogLog';
import type { ProviderCatalogService } from './providerCatalogService';

interface MongodbCatalogRoutesDeps extends CatalogLogDeps {
  catalogModel: MongoCatalogModel;
  catalogService: ProviderCatalogService;
}

const NEVER_LISTED: CatalogListing = { state: 'never', listedAt: null };

/** The object without its undefined fields: a description carries only what the cache holds. */
const definedOnly = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;

function databaseDescription(
  locator: Extract<MongoLocator, { kind: 'database' }>,
  listing: CatalogListing,
  stats: DbSizeStats | undefined,
  collectionCount: number
): MongoResourceDescription {
  return { locator, kind: 'database', listing, stats: stats ?? null, collectionCount };
}

/** A stored JSON object's fields; an empty record for anything else. */
const fieldsOfJson = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};

/** A cached collection row as the catalog describes it. Nothing is read from the server. */
function collectionDescription(
  locator: Extract<MongoLocator, { kind: 'collection' }>,
  coll: { type?: string; sizeStats?: CollectionSizeStats; schema?: unknown; validation?: unknown },
  indexes: readonly MongoCatalogIndex[],
  listing: CatalogListing
): MongoResourceDescription {
  const schema = fieldsOfJson(coll.schema);
  const validation = fieldsOfJson(coll.validation);
  const fields: unknown[] = Array.isArray(schema['fields']) ? schema['fields'] : [];
  return {
    locator,
    kind: 'collection',
    collectionType: collectionType(coll.type),
    listing,
    indexes: indexes.map((idx): MongoCatalogIndex => definedOnly(idx)),
    validation: coll.validation
      ? {
          hasValidator: Boolean(validation['hasValidator']),
          level: String(validation['level'] ?? 'strict'),
          action: String(validation['action'] ?? 'error')
        }
      : null,
    stats: coll.sizeStats ?? null,
    hasSchema: fields.length > 0,
    schema: coll.schema
      ? {
          fieldCount: fields.length,
          sampleSize: Number(schema['sampleSize'] ?? 0),
          analyzedAt: String(schema['analyzedAt'] ?? '')
        }
      : null
  };
}

/** `catalogProfile` checks the provider and gives the decoded MongoDB profile. */
export function mongodbCatalogRoutes(
  deps: MongodbCatalogRoutesDeps,
  catalogProfile: (connectionId: string) => Promise<ConnectionData>
) {
  const { catalogModel } = deps;

  async function databaseItems(connectionId: string): Promise<MongoCatalogItem[]> {
    return (await catalogModel.getDatabases(connectionId)).map((db) => {
      const locator = databaseLocator(db.name);
      return {
        id: mongoCatalogItemId(connectionId, locator),
        locator,
        kind: 'database',
        name: db.name,
        parentId: null,
        hasChildren: true
      };
    });
  }

  async function collectionItems(
    connectionId: string,
    database: string
  ): Promise<MongoCatalogItem[]> {
    const parentId = mongoCatalogItemId(connectionId, databaseLocator(database));
    return (await catalogModel.getCollections(connectionId, database)).map((coll) => {
      const locator = collectionLocator(database, coll.name);
      return {
        id: mongoCatalogItemId(connectionId, locator),
        locator,
        kind: 'collection',
        name: coll.name,
        parentId,
        hasChildren: true,
        metadata: { collectionType: collectionType(coll.type) }
      };
    });
  }

  return {
    async list(
      request: MongoCatalogRequest,
      signal: AbortSignal | undefined
    ): Promise<MongoCatalogPage> {
      const { connectionId, parent, refresh } = request;
      const connection = await catalogProfile(connectionId);
      if (refresh) {
        // A MongoDB listing refresh reads the server: one catalog row.
        const native = {
          providerId: 'mongodb' as const,
          ...(parent ? { database: parent.database } : {})
        };
        await loggedCatalog(
          deps,
          { providerId: 'mongodb', connectionId, action: 'refresh', native },
          signal,
          () =>
            parent
              ? deps.catalogService.refreshCollections(connection, parent.database)
              : deps.catalogService.refreshDatabases(connection)
        );
      }
      const items = parent
        ? await collectionItems(connectionId, parent.database)
        : await databaseItems(connectionId);
      const listing: CatalogListing = parent
        ? catalogModel.getListing(connectionId, 'collections', parent.database)
        : catalogModel.getListing(connectionId, 'databases');
      const page: MongoCatalogPage = {
        items,
        nextToken: null,
        observedAt: listing.listedAt ?? Date.now(),
        complete: true,
        listing
      };
      return page;
    },

    /** One database, or one collection, whose indexes a `refresh` lists on the server first. */
    async describe(
      input: { connectionId: string; locator: MongoLocator; refresh?: boolean | undefined },
      signal: AbortSignal | undefined
    ): Promise<MongoResourceDescription> {
      const { connectionId, locator, refresh } = input;
      const connection = await catalogProfile(connectionId);
      if (locator.kind === 'database') {
        if (refresh) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'A database refreshes its lists through listChildren'
          });
        }
        const db = (await catalogModel.getDatabases(connectionId)).find(
          (d) => d.name === locator.database
        );
        if (!db) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'The database is not in the list'
          });
        }
        return databaseDescription(
          locator,
          catalogModel.getListing(connectionId, 'databases'),
          db.sizeStats,
          catalogModel.collectionCounts(connectionId).get(db.name) ?? 0
        );
      }
      if (refresh) {
        const native = {
          providerId: 'mongodb' as const,
          database: locator.database,
          collection: locator.collection
        };
        await loggedCatalog(
          deps,
          { providerId: 'mongodb', connectionId, action: 'refresh', native },
          signal,
          () => deps.catalogService.refreshIndexes(connection, locator.database, locator.collection)
        );
      }
      const coll = (await catalogModel.getCollections(connectionId, locator.database)).find(
        (c) => c.name === locator.collection
      );
      if (!coll) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'The collection is not in the list'
        });
      }
      const indexes = await catalogModel.getIndexes(
        connectionId,
        locator.database,
        locator.collection
      );
      return collectionDescription(
        locator,
        coll,
        indexes,
        catalogModel.getListing(connectionId, 'indexes', locator.database, locator.collection)
      );
    },

    async describeChildren(
      connectionId: string,
      parent: Extract<MongoLocator, { kind: 'database' }> | null
    ): Promise<MongoDescriptionsPage> {
      await catalogProfile(connectionId);
      if (!parent) {
        const counts = catalogModel.collectionCounts(connectionId);
        const listing = catalogModel.getListing(connectionId, 'databases');
        const page: MongoDescriptionsPage = {
          listing,
          items: (await catalogModel.getDatabases(connectionId)).map((db) =>
            databaseDescription(
              databaseLocator(db.name),
              listing,
              db.sizeStats,
              counts.get(db.name) ?? 0
            )
          )
        };
        return page;
      }
      const { indexes, listings } = catalogModel.indexDetails(connectionId, parent.database);
      const page: MongoDescriptionsPage = {
        listing: catalogModel.getListing(connectionId, 'collections', parent.database),
        items: (await catalogModel.getCollections(connectionId, parent.database)).map((coll) =>
          collectionDescription(
            collectionLocator(parent.database, coll.name),
            coll,
            indexes.get(coll.name) ?? [],
            listings.get(coll.name) ?? NEVER_LISTED
          )
        )
      };
      return page;
    }
  };
}
