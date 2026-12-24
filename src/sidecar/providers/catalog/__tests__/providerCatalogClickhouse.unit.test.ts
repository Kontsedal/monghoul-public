import { describe, expect, it } from 'bun:test';
import type {
  ClickhouseCatalogPage,
  ClickhouseCatalogRequest
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  type ClickhouseCatalogRoutesDeps,
  catalogRouteError,
  clickhouseCatalogRoutes
} from '@sidecar/providers/catalog/providerCatalogClickhouse';
import {
  CatalogParentError,
  CatalogTokenError,
  ProviderCapabilityError,
  StaleProfileRevisionError
} from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { TRPCError } from '@trpc/server';

/**
 * The ClickHouse branch of the catalog routes: the error mapping and the provider and feature
 * checks, on a fake catalog.
 */

const REQUEST: ClickhouseCatalogRequest = {
  connectionId: 'ch-1',
  providerId: 'clickhouse',
  parent: null,
  pageSize: 10,
  refresh: false,
  showSystem: false
};
const LOCATOR = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'shop',
  name: 'orders'
} as const;
const PAGE = {
  providerId: 'clickhouse',
  items: [],
  nextToken: null,
  observedAt: 1,
  complete: true,
  coverage: 'complete',
  listedAt: 1
} as ClickhouseCatalogPage;

function thrown(error: unknown): unknown {
  try {
    return catalogRouteError(error);
  } catch (caught) {
    return caught;
  }
}

describe('catalogRouteError', () => {
  it('maps a token error to BAD_REQUEST and keeps the cause', () => {
    const cause = new CatalogTokenError('expired');
    const error = thrown(cause) as TRPCError;
    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.message).toBe(cause.message);
    expect(error.cause).toBe(cause);
  });

  it('maps a stale revision to CONFLICT', () => {
    const error = thrown(new StaleProfileRevisionError('ch-1')) as TRPCError;
    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('CONFLICT');
  });

  it('maps a missing parent to NOT_FOUND and a refused one to FORBIDDEN', () => {
    expect((thrown(new CatalogParentError('missing', 'database')) as TRPCError).code).toBe(
      'NOT_FOUND'
    );
    expect((thrown(new CatalogParentError('denied', 'database')) as TRPCError).code).toBe(
      'FORBIDDEN'
    );
  });

  it('throws any other error as it is', () => {
    const other = new Error('boom');
    expect(thrown(other)).toBe(other);
  });
});

describe('clickhouseCatalogRoutes', () => {
  function routes(
    deps: ClickhouseCatalogRoutesDeps,
    provider = 'clickhouse'
  ): ReturnType<typeof clickhouseCatalogRoutes> {
    return clickhouseCatalogRoutes(deps, async () => provider);
  }

  it('lists through the catalog and passes the signal', async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const signal = new AbortController().signal;
    const api = routes({
      clickhouseCatalog: {
        listChildren: async (_request, given) => {
          seen.push(given);
          return PAGE;
        },
        describe: async () => {
          throw new Error('not used');
        }
      }
    });
    expect(await api.list(REQUEST, signal)).toBe(PAGE);
    expect(seen).toEqual([signal]);
  });

  it('turns a catalog error into the route error on list and on describe', async () => {
    const api = routes({
      clickhouseCatalog: {
        listChildren: async () => {
          throw new CatalogTokenError('expired');
        },
        describe: async () => {
          throw new CatalogParentError('missing', 'object');
        }
      }
    });
    const listed = await rejection<TRPCError>(api.list(REQUEST, undefined));
    expect(listed).toBeInstanceOf(TRPCError);
    expect(listed.code).toBe('BAD_REQUEST');
    const described = await rejection<TRPCError>(
      api.describe({ connectionId: 'ch-1', locator: LOCATOR as ClickhouseLocator }, undefined)
    );
    expect(described).toBeInstanceOf(TRPCError);
    expect(described.code).toBe('NOT_FOUND');
  });

  it('refuses a connection of another provider with BAD_REQUEST', async () => {
    const api = routes({ clickhouseCatalog: undefined }, 'postgresql');
    const listed = await rejection<TRPCError>(api.list(REQUEST, undefined));
    expect(listed).toBeInstanceOf(TRPCError);
    expect(listed.code).toBe('BAD_REQUEST');
    const described = await rejection<TRPCError>(
      api.describe({ connectionId: 'ch-1', locator: LOCATOR }, undefined)
    );
    expect(described.code).toBe('BAD_REQUEST');
  });

  it('refuses a ClickHouse connection when the catalog feature is absent', async () => {
    const api = routes({});
    const listed = await rejection(api.list(REQUEST, undefined));
    expect(listed).toBeInstanceOf(ProviderCapabilityError);
    expect(await rejection(api.assertPinnable('ch-1'))).toBeInstanceOf(ProviderCapabilityError);
  });
});
