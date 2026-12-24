/**
 * `providerCatalog.ddl`: the CREATE text of a SQL relation for the details
 * window and Copy DDL. PostgreSQL's is built from the catalog (`postgresqlDdlReads.ts`);
 * ClickHouse's is the `create_table_query` its description already reads. Both are cut at 1 MiB.
 * It is a read with no operation row, as `describe` is. The PostgreSQL route errors live here and
 * `describe` uses them too.
 */
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { procedure } from '../../trpc';
import { clickhouseDescribeInput } from '../clickhouse/catalog/clickhouseCatalogSchema';
import type { RelationLocator } from '../postgresql/catalog/postgresqlDdlReads';
import { postgresqlLocatorSchema } from '../postgresql/contract/postgresqlLocator';
import {
  CatalogParentError,
  ProviderCapabilityError,
  StaleProfileRevisionError
} from '../providerUnavailable';

/** The CREATE text, and whether it was cut at the cap. */
export interface SqlDdl {
  text: string;
  truncated: boolean;
}

const RELATION_KINDS = ['table', 'view', 'materialized-view', 'foreign-table'];

const ddlInput = z.union([
  z.strictObject({
    connectionId: z.string().min(1),
    providerId: z.literal('postgresql'),
    locator: postgresqlLocatorSchema.refine(
      (locator) => RELATION_KINDS.includes(locator.kind),
      'Only a table, a view, a materialized view or a foreign table has a CREATE text here'
    )
  }),
  clickhouseDescribeInput
]);

export interface ProviderCatalogDdlDeps {
  postgresqlCatalog?: {
    ddl(connectionId: string, locator: RelationLocator, signal?: AbortSignal): Promise<SqlDdl>;
  };
}

/** A PostgreSQL catalog error as the route's: a stale profile, a missing or refused object. */
export function postgresqlCatalogRouteError(error: unknown): never {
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

/** The PostgreSQL profile check: BAD_REQUEST for another engine; a refusal with no catalog. */
export async function postgresqlCatalogOf<T>(
  catalog: T | undefined,
  catalogProvider: (connectionId: string) => Promise<string>,
  connectionId: string
): Promise<T> {
  const providerId = await catalogProvider(connectionId);
  if (providerId !== POSTGRESQL_PROVIDER_ID) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Connection ${connectionId} is not a PostgreSQL connection`
    });
  }
  if (!catalog) throw new ProviderCapabilityError(connectionId, providerId, 'catalog');
  return catalog;
}

export function providerCatalogDdlRoutes(
  deps: ProviderCatalogDdlDeps,
  catalogProvider: (connectionId: string) => Promise<string>,
  clickhouseDdl: (
    input: z.infer<typeof clickhouseDescribeInput>,
    signal?: AbortSignal
  ) => Promise<SqlDdl>
) {
  return {
    ddl: procedure.input(ddlInput).query(async (req): Promise<SqlDdl> => {
      if (req.input.providerId === 'clickhouse') return clickhouseDdl(req.input, req.signal);
      const catalog = await postgresqlCatalogOf(
        deps.postgresqlCatalog,
        catalogProvider,
        req.input.connectionId
      );
      return catalog
        .ddl(req.input.connectionId, req.input.locator as RelationLocator, req.signal)
        .catch(postgresqlCatalogRouteError);
    })
  };
}
