/**
 * The providerCatalog tRPC routes (`listChildren`, `describe`, `listCachedResources` and the rest).
 * Each checks the profile's provider and catalog feature first: PROVIDER_UNAVAILABLE or
 * CAPABILITY_UNAVAILABLE (`trpc.ts` maps both). MongoDB routes read the cache, and only
 * `listChildren` with `refresh` reaches the server; a MongoDB page is the whole listing (stored
 * whole in one transaction). Generation-bound paging is the SQL catalogs'. `describeChildren` is
 * MongoDB's only.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import type {
  ClickhouseCatalogPage,
  ClickhouseObjectDescription
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type {
  MongoCatalogPage,
  MongoResourceDescription
} from '@shared/providers/mongodb/mongoCatalog';
import type {
  PostgresqlCatalogPage,
  PostgresqlCatalogRequest,
  PostgresqlStats
} from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlResourceDescription } from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { MONGODB_PROVIDER_ID, POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { AttemptSecret, ConnectionAttemptLog } from '../../operations/connectionAttempts';
import { procedure, router } from '../../trpc';
import {
  clickhouseCatalogPageSchema,
  clickhouseCatalogRequestSchema,
  clickhouseDescribeInput
} from '../clickhouse/catalog/clickhouseCatalogSchema';
import type { ConnectionService } from '../mongodb/catalog/connectionService';
import type { MongoCatalogModel } from '../mongodb/catalog/mongoCatalogModel';
import type { PostgresqlCatalogCache } from '../postgresql/contract/postgresqlCatalogCache';
import {
  postgresqlCatalogPageSchema,
  postgresqlCatalogRequestSchema
} from '../postgresql/contract/postgresqlCatalogSchema';
import { postgresqlLocatorSchema } from '../postgresql/contract/postgresqlLocator';
import {
  mongodbOnlyRefusal,
  type ProviderRegistry,
  providerRegistry,
  requireProviderFeature
} from '../providerRegistry';
import { CatalogTokenError, ProfileNotFoundError } from '../providerUnavailable';
import type { RedisCatalogCache } from '../redis/catalog/redisCatalogCache';
import {
  catalogPageSchema,
  databaseLocatorSchema,
  mongoCatalogRequestSchema,
  mongoLocatorSchema
} from './catalogSchema';
import {
  type CachedResourcesDeps,
  cachedResourcesProcedure,
  paletteHideOptions
} from './providerCatalogCached';
import {
  type ClickhouseCatalogRoutesDeps,
  clickhouseCatalogRoutes
} from './providerCatalogClickhouse';
import {
  type ProviderCatalogDdlDeps,
  postgresqlCatalogOf,
  postgresqlCatalogRouteError,
  providerCatalogDdlRoutes
} from './providerCatalogDdl';
import { listingErrorOf, loggedCatalog, sqlNativeOf } from './providerCatalogLog';
import { mongodbCatalogRoutes } from './providerCatalogMongodb';
import { providerCatalogPinProcedures } from './providerCatalogPins';
import { type RedisCatalogRoutesDeps, redisCatalogProcedures } from './providerCatalogRedis';
import type { ProviderCatalogService } from './providerCatalogService';
import { type SqliteCatalogRoutesDeps, sqliteCatalogProcedures } from './providerCatalogSqlite';
import type { ProviderPinsModel } from './providerPinsModel';

export interface ProviderCatalogDeps {
  /** The provider a profile row names; undefined for no row. */
  providerOf(connectionId: string): Promise<string | undefined>;
  /** Every profile's ID and provider, for the palette's projection, and the name a row shows. */
  profiles(): Promise<{ id: string; providerId: string; name?: string; configRevision?: number }[]>;
  /** The recorder of the catalog rows; absent in a test that logs nothing. */
  attempts?: Pick<ConnectionAttemptLog, 'begin'>;
  /** The secret list of a catalog row's error. */
  catalogSecrets?(connectionId: string): Promise<AttemptSecret[]>;
  connectionService: ConnectionService;
  catalogModel: MongoCatalogModel;
  catalogService: ProviderCatalogService;
  /** The one pin writer. */
  pinsModel: ProviderPinsModel;
  /** The app's registry; a test passes one with a provider that has no catalog. */
  registry?: ProviderRegistry;
  /** The PostgreSQL catalog cache's palette read; absent in a MongoDB-only test. */
  postgresqlCache?: Pick<PostgresqlCatalogCache, 'cachedDatabases'> &
    CachedResourcesDeps['postgresqlCache'];
  /** The ClickHouse catalog and its cache: `providerCatalogClickhouse.ts`. */
  clickhouseCatalog?: ClickhouseCatalogRoutesDeps['clickhouseCatalog'];
  clickhouseCache?: ClickhouseCatalogRoutesDeps['clickhouseCache'];
  /** The SQLite catalog and its cache: `providerCatalogSqlite.ts`. */
  sqliteCatalog?: SqliteCatalogRoutesDeps['sqliteCatalog'];
  sqliteCache?: CachedResourcesDeps['sqliteCache'];
  /** The Redis catalog cache's database rows, for the AI Access picker and the palette. */
  redisCache?: Pick<RedisCatalogCache, 'cachedDatabases'> & CachedResourcesDeps['redisCache'];
  /** A SQL profile's tree options: the palette's read hides the system objects it hides. */
  providerTree?: CachedResourcesDeps['providerTree'];
  /** A SQL profile's own database, which the palette's read always shows. */
  databaseOf?: CachedResourcesDeps['databaseOf'];
  /** The Redis catalog: `providerCatalogRedis.ts`. */
  redisCatalog?: RedisCatalogRoutesDeps['redisCatalog'];
  /** The PostgreSQL catalog's listings; absent in a test that lists MongoDB only. */
  postgresqlCatalog?: {
    /** A hover card's numbers. */
    stats(
      connectionId: string,
      locator: PostgresqlLocator,
      signal?: AbortSignal
    ): Promise<PostgresqlStats | null>;
    describe(
      connectionId: string,
      locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>,
      signal?: AbortSignal
    ): Promise<PostgresqlResourceDescription>;
    ddl: NonNullable<ProviderCatalogDdlDeps['postgresqlCatalog']>['ddl'];
    listChildren(
      request: PostgresqlCatalogRequest,
      signal?: AbortSignal
    ): Promise<PostgresqlCatalogPage>;
  };
}

/**
 * The engines whose cached databases the AI Access scope picker reads: PostgreSQL's and
 * ClickHouse's databases, and Redis's numbered databases.
 */
const cachedDatabasesInput = z.strictObject({
  providerId: z.enum(['postgresql', 'clickhouse', 'redis']),
  /**
   * Leave out what each profile's tree hides, as the palette's object rows do: the palette's
   * connection preview. The AI Access scope picker reads every database.
   */
  filtered: z.literal(true).optional()
});

const describeInput = z.strictObject({
  connectionId: z.string().min(1),
  locator: mongoLocatorSchema,
  /** A collection's indexes are listed on the server first. */
  refresh: z.boolean().optional()
});

/** A PostgreSQL describe names its provider, as its listing does. */
const postgresqlDescribeInput = z.strictObject({
  connectionId: z.string().min(1),
  providerId: z.literal('postgresql'),
  locator: postgresqlLocatorSchema.refine(
    (locator) => locator.kind !== 'database' && locator.kind !== 'schema',
    'A database or a schema has no description; list its children'
  ),
  /** The Details window's read: one catalog row. */
  log: z.boolean().optional()
});

/** A hover card's numbers: a database, or a relation. */
const postgresqlStatsInput = z.strictObject({
  connectionId: z.string().min(1),
  locator: postgresqlLocatorSchema.refine(
    (locator) =>
      ['database', 'table', 'view', 'materialized-view', 'foreign-table'].includes(locator.kind),
    'Only a database or a relation has stats'
  )
});

const describeChildrenInput = z.strictObject({
  connectionId: z.string().min(1),
  parent: databaseLocatorSchema.nullable()
});

export function createProviderCatalogRouter(deps: ProviderCatalogDeps) {
  const registry = deps.registry ?? providerRegistry;
  const clickhouse = clickhouseCatalogRoutes(deps, (connectionId) => catalogProvider(connectionId));
  const mongodb = mongodbCatalogRoutes(deps, (connectionId) => catalogProfile(connectionId));

  /** The profile's provider after the catalog check; NOT_FOUND for no profile. */
  async function catalogProvider(connectionId: string): Promise<string> {
    const providerId = await deps.providerOf(connectionId);
    if (providerId === undefined) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Connection ${connectionId} not found`,
        cause: new ProfileNotFoundError(connectionId)
      });
    }
    requireProviderFeature(registry, connectionId, providerId, 'catalog');
    return providerId;
  }

  /** The provider check first, then the decoded MongoDB profile. */
  async function catalogProfile(connectionId: string): Promise<ConnectionData> {
    const providerId = await catalogProvider(connectionId);
    if (providerId !== MONGODB_PROVIDER_ID) {
      throw mongodbOnlyRefusal(registry, connectionId, providerId);
    }
    const connection = await deps.connectionService.getById(connectionId);
    if (!connection) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Connection ${connectionId} not found`,
        cause: new ProfileNotFoundError(connectionId)
      });
    }
    return connection;
  }

  /** One PostgreSQL object's description, after the provider and feature checks. */
  async function describePostgresql(
    input: z.infer<typeof postgresqlDescribeInput>,
    signal: AbortSignal | undefined
  ): Promise<PostgresqlResourceDescription> {
    const catalog = await postgresqlCatalogOf(
      deps.postgresqlCatalog,
      catalogProvider,
      input.connectionId
    );
    return catalog
      .describe(
        input.connectionId,
        input.locator as Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>,
        signal
      )
      .catch(postgresqlCatalogRouteError);
  }

  /** One page of a PostgreSQL listing, after the provider and feature checks. */
  async function listPostgresql(
    request: PostgresqlCatalogRequest,
    signal: AbortSignal | undefined
  ): Promise<PostgresqlCatalogPage> {
    const catalog = await postgresqlCatalogOf(
      deps.postgresqlCatalog,
      catalogProvider,
      request.connectionId
    );
    return catalog.listChildren(request, signal).catch((error: unknown) => {
      if (error instanceof CatalogTokenError) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      // A policy edit lets the page read on and refuses its write.
      return postgresqlCatalogRouteError(error);
    });
  }

  return router({
    // Redis's databases; a profile of another engine is refused.
    ...redisCatalogProcedures(deps, catalogProvider, deps),
    // SQLite's listing, details, DDL, pin and palette rows.
    ...sqliteCatalogProcedures(deps, catalogProvider, deps),
    // The CREATE text of a SQL relation.
    ...providerCatalogDdlRoutes(deps, catalogProvider, async (input, signal) => {
      const described = await clickhouse.describe(input, signal);
      return described.definition;
    }),
    /**
     * One listing. MongoDB's comes from the cache, and with `refresh` it is listed on the server
     * first. A PostgreSQL or ClickHouse listing is one page from the server.
     */
    listChildren: procedure
      .input(
        z.union([
          mongoCatalogRequestSchema,
          postgresqlCatalogRequestSchema,
          clickhouseCatalogRequestSchema
        ])
      )
      .output(
        z.union([catalogPageSchema, postgresqlCatalogPageSchema, clickhouseCatalogPageSchema])
      )
      .query(
        async (req): Promise<MongoCatalogPage | PostgresqlCatalogPage | ClickhouseCatalogPage> => {
          if ('providerId' in req.input) {
            const input = req.input;
            const list = (): Promise<PostgresqlCatalogPage | ClickhouseCatalogPage> =>
              input.providerId === 'clickhouse'
                ? clickhouse.list(input, req.signal)
                : listPostgresql(input, req.signal);
            // A first page that reads the server is one catalog row.
            if (!input.refresh || input.nextToken !== undefined) return list();
            const { providerId, connectionId } = input;
            const native = input.parent ? sqlNativeOf(providerId, input.parent) : undefined;
            const row = {
              providerId,
              connectionId,
              action: 'list' as const,
              native,
              failureOf: listingErrorOf
            };
            return loggedCatalog(deps, row, req.signal, list);
          }
          return mongodb.list(req.input, req.signal);
        }
      ),

    /**
     * A PostgreSQL hover card's numbers: a database's size, or a relation's
     * sizes, index count and row estimate. One catalog read; `null` for an object that is gone.
     */
    postgresqlStats: procedure
      .input(postgresqlStatsInput)
      .query(async (req): Promise<PostgresqlStats | null> => {
        const catalog = await postgresqlCatalogOf(
          deps.postgresqlCatalog,
          catalogProvider,
          req.input.connectionId
        );
        return catalog.stats(
          req.input.connectionId,
          req.input.locator as PostgresqlLocator,
          req.signal
        );
      }),

    /**
     * What the cache knows of one MongoDB database or collection. With `refresh`, a collection's
     * indexes are listed on the server first, through the catalog service. A database's lists
     * refresh through `listChildren`, so `refresh` on a database is refused. A PostgreSQL or
     * ClickHouse object's details come from its catalog.
     */
    describe: procedure
      .input(z.union([describeInput, postgresqlDescribeInput, clickhouseDescribeInput]))
      .query(
        async (
          req
        ): Promise<
          MongoResourceDescription | PostgresqlResourceDescription | ClickhouseObjectDescription
        > => {
          if ('providerId' in req.input) {
            const { log, ...input } = req.input;
            const describe = (): Promise<
              PostgresqlResourceDescription | ClickhouseObjectDescription
            > =>
              input.providerId === 'clickhouse'
                ? clickhouse.describe(input, req.signal)
                : describePostgresql(input, req.signal);
            // The Details window's read is one catalog row; completion and hover cards write none.
            if (!log) return describe();
            const { providerId, connectionId } = input;
            const native = sqlNativeOf(providerId, input.locator);
            const row = { providerId, connectionId, action: 'describe' as const, native };
            return loggedCatalog(deps, row, req.signal, describe);
          }
          return mongodb.describe(req.input, req.signal);
        }
      ),

    /**
     * The descriptions of one listing's cached children, from the cache only: the
     * databases (parent null) or one database's collections, in the order `listChildren` gives
     * them. One read gives an open list's details, so a reader makes no read per row.
     */
    describeChildren: procedure
      .input(describeChildrenInput)
      .query((req) => mongodb.describeChildren(req.input.connectionId, req.input.parent)),

    /**
     * Every cached database of each profile of a SQL engine, by profile:
     * the AI Access scope picker lists them under each connection, as it lists MongoDB's. Local
     * only: the sidebar's listings stored them, and nothing reaches a server.
     */
    listCachedDatabases: procedure.input(cachedDatabasesInput).query(async (req) => {
      const { providerId } = req.input;
      const cache =
        providerId === POSTGRESQL_PROVIDER_ID
          ? deps.postgresqlCache
          : providerId === 'redis'
            ? deps.redisCache
            : deps.clickhouseCache;
      if (!cache) return [];
      const profiles = (await deps.profiles()).filter(
        (p) => p.providerId === providerId && registry.hasFeature(p.providerId, 'catalog')
      );
      const ids = profiles.map((p) => p.id);
      if (req.input.filtered !== true) return cache.cachedDatabases(ids);
      return cache.cachedDatabases(ids, await paletteHideOptions(providerId, profiles, deps));
    }),

    // The palette's read of the cache (`providerCatalogCached.ts`).
    listCachedResources: cachedResourcesProcedure(deps, registry, {
      catalogProvider,
      catalogProfile
    }),

    // Pin, unpin and the list of pins (`providerCatalogPins.ts`).
    ...providerCatalogPinProcedures(deps, {
      catalogProvider,
      catalogProfile,
      assertClickhousePinnable: (connectionId) => clickhouse.assertPinnable(connectionId)
    })
  });
}
