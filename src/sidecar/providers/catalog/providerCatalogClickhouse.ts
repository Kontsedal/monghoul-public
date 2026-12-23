/**
 * The ClickHouse branch of the providerCatalog routes: a listing page and an
 * object's details after the provider and feature checks, with the refusals PostgreSQL's branch
 * gives. The router (`providerCatalog.ts`) chooses the branch by the request's `providerId`.
 */
import type {
  ClickhouseCatalogPage,
  ClickhouseCatalogRequest,
  ClickhouseObjectDescription
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { TRPCError } from '@trpc/server';
import type { ClickhouseCatalogCache } from '../clickhouse/catalog/clickhouseCatalogCache';
import {
  CatalogParentError,
  CatalogTokenError,
  ProviderCapabilityError,
  StaleProfileRevisionError
} from '../providerUnavailable';
import type { CachedResourcesDeps } from './providerCatalogCached';

export interface ClickhouseCatalogRoutesDeps {
  /**
   * The ClickHouse cache's palette read (`providerCatalogCached.ts`) and the AI
   * Access picker's databases; absent in a test that lists another engine.
   */
  clickhouseCache?: Pick<ClickhouseCatalogCache, 'cachedDatabases'> &
    CachedResourcesDeps['clickhouseCache'];
  /** The ClickHouse catalog; absent in a test that lists another engine only. */
  clickhouseCatalog?: {
    listChildren(
      request: ClickhouseCatalogRequest,
      signal?: AbortSignal
    ): Promise<ClickhouseCatalogPage>;
    describe(
      connectionId: string,
      locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>,
      signal?: AbortSignal
    ): Promise<ClickhouseObjectDescription>;
  };
}

/** A catalog error in the route's words: a token, a stale revision, a gone or refused parent. */
export function catalogRouteError(error: unknown): never {
  if (error instanceof CatalogTokenError) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
  }
  if (error instanceof StaleProfileRevisionError) {
    throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
  }
  if (error instanceof CatalogParentError) {
    throw new TRPCError({
      code: error.code === 'CATALOG_NOT_FOUND' ? 'NOT_FOUND' : 'FORBIDDEN',
      message: error.message,
      cause: error
    });
  }
  throw error;
}

export function clickhouseCatalogRoutes(
  deps: ClickhouseCatalogRoutesDeps,
  catalogProvider: (connectionId: string) => Promise<string>
) {
  /** The ClickHouse catalog of a ClickHouse profile, after the provider and feature checks. */
  async function catalogOf(connectionId: string) {
    const providerId = await catalogProvider(connectionId);
    if (providerId !== CLICKHOUSE_PROVIDER_ID) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Connection ${connectionId} is not a ClickHouse connection`
      });
    }
    if (!deps.clickhouseCatalog) {
      throw new ProviderCapabilityError(connectionId, providerId, 'catalog');
    }
    return deps.clickhouseCatalog;
  }

  return {
    async list(
      request: ClickhouseCatalogRequest,
      signal: AbortSignal | undefined
    ): Promise<ClickhouseCatalogPage> {
      const catalog = await catalogOf(request.connectionId);
      return catalog.listChildren(request, signal).catch(catalogRouteError);
    },

    async describe(
      input: { connectionId: string; locator: ClickhouseLocator },
      signal: AbortSignal | undefined
    ): Promise<ClickhouseObjectDescription> {
      const catalog = await catalogOf(input.connectionId);
      return catalog
        .describe(
          input.connectionId,
          input.locator as Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>,
          signal
        )
        .catch(catalogRouteError);
    },

    /** The provider check of a ClickHouse pin. */
    async assertPinnable(connectionId: string): Promise<void> {
      await catalogOf(connectionId);
    }
  };
}
