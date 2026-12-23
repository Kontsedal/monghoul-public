/**
 * The SQLite procedures of the providerCatalog router: the file's listing,
 * an object's details and DDL, and a pin. The palette reads the cached objects through
 * `listCachedResources`. SQLite has one listing per
 * profile with no pages, so it has its own procedures and its own input shapes; the router merges
 * them in (`providerCatalog.ts`). Each one checks first that the profile is SQLite and that the
 * build ships its catalog.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type {
  SqliteCatalogPage,
  SqliteCatalogRequest,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { broadcastEvent } from '../../platform/eventBus';
import { procedure } from '../../trpc';
import { ProviderCapabilityError } from '../providerUnavailable';
import { SqliteObjectMissingError } from '../sqlite/catalog/sqliteCatalog';
import { sqliteLocatorSchema } from '../sqlite/catalog/sqliteLocator';
import { catalogRouteError } from './providerCatalogClickhouse';
import type { SqlDdl } from './providerCatalogDdl';
import { type CatalogLogDeps, listingErrorOf, loggedCatalog } from './providerCatalogLog';
import type { ProviderPinsModel } from './providerPinsModel';

/** The CREATE text is cut here, as every engine's. */
const DDL_BYTES = 1024 * 1024;

export interface SqliteCatalogRoutesDeps {
  /** The SQLite catalog; absent in a test that lists another engine only. */
  sqliteCatalog?: {
    listChildren(request: SqliteCatalogRequest, signal?: AbortSignal): Promise<SqliteCatalogPage>;
    describe(
      connectionId: string,
      locator: SqliteLocator,
      signal?: AbortSignal
    ): Promise<SqliteObjectDescription>;
  };
  pinsModel: Pick<ProviderPinsModel, 'pinSqlite'>;
}

const connectionId = z.string().min(1);
const objectInput = z.strictObject({ connectionId, locator: sqliteLocatorSchema });

/** A missing object in the route's words; every other catalog error as ClickHouse's. */
function routeError(error: unknown): never {
  if (error instanceof SqliteObjectMissingError) {
    throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
  }
  return catalogRouteError(error);
}

/** The UTF-8 prefix of `text` within `limit` bytes, with no split character. */
function cutDdl(text: string): SqlDdl {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= DDL_BYTES) return { text, truncated: false };
  let end = DDL_BYTES;
  // A continuation byte (10xxxxxx) cannot start a character: step back to a start byte.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true };
}

export function sqliteCatalogProcedures(
  deps: SqliteCatalogRoutesDeps,
  catalogProvider: (connectionId: string) => Promise<string>,
  /** The catalog rows' recorder; absent in a test that logs nothing. */
  log: CatalogLogDeps = { profiles: async () => [] }
) {
  /** The SQLite catalog of a SQLite profile, after the provider and feature checks. */
  async function catalogOf(id: string) {
    const providerId = await catalogProvider(id);
    if (providerId !== SQLITE_PROVIDER_ID) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Connection ${id} is not a SQLite connection`
      });
    }
    if (!deps.sqliteCatalog) throw new ProviderCapabilityError(id, providerId, 'catalog');
    return deps.sqliteCatalog;
  }

  return {
    /** The file's objects: from the cache when its listing is complete, else from the file. */
    sqliteListChildren: procedure
      .input(z.strictObject({ connectionId, refresh: z.boolean() }))
      .query(async (req): Promise<SqliteCatalogPage> => {
        const catalog = await catalogOf(req.input.connectionId);
        const list = () =>
          catalog
            .listChildren({ ...req.input, providerId: SQLITE_PROVIDER_ID }, req.signal)
            .catch(routeError);
        // An explicit refresh reads the file: one catalog row.
        if (!req.input.refresh) return list();
        const { connectionId } = req.input;
        const row = {
          providerId: SQLITE_PROVIDER_ID,
          connectionId,
          action: 'refresh' as const,
          failureOf: listingErrorOf
        };
        return loggedCatalog(log, row, req.signal, list);
      }),

    sqliteDescribe: procedure
      .input(objectInput.extend({ log: z.boolean().optional() }))
      .query(async (req): Promise<SqliteObjectDescription> => {
        const { connectionId, locator } = req.input;
        const catalog = await catalogOf(connectionId);
        const describe = () =>
          catalog.describe(connectionId, locator, req.signal).catch(routeError);
        // The Details window's read is one catalog row; a hover card writes none.
        if (!req.input.log) return describe();
        const row = { providerId: SQLITE_PROVIDER_ID, connectionId, action: 'describe' as const };
        return loggedCatalog(log, row, req.signal, describe);
      }),

    /** The CREATE text the file keeps (`sqlite_schema.sql`), for the details and Copy DDL. */
    sqliteDdl: procedure.input(objectInput).query(async (req): Promise<SqlDdl> => {
      const catalog = await catalogOf(req.input.connectionId);
      const described = await catalog
        .describe(req.input.connectionId, req.input.locator, req.signal)
        .catch(routeError);
      if (described.sql === null) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message:
            'SQLite made this index for a constraint, and the file keeps no CREATE text for it'
        });
      }
      return cutDdl(described.sql);
    }),

    /** Pins an object, as a ClickHouse pin: the pin and its sidebar node commit together. */
    sqlitePin: procedure.input(objectInput).mutation(async (req) => {
      const { connectionId: id, locator } = req.input;
      await catalogOf(id);
      const pinned = deps.pinsModel.pinSqlite(id, locator);
      if (pinned.created) {
        broadcastEvent({ type: 'providerPins:changed', payload: { connectionId: id } });
      }
      return pinned;
    })
  };
}
