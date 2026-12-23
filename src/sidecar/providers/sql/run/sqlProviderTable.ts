/**
 * The runtime's one SQL provider table: each SQL engine this build
 * registers, with the parts the runtime built for it. The tab routes, MCP's `query_execute` and the
 * approval claim read this one table, so every caller dispatches the same way. A test passes extra
 * adapters (the test SQL provider) through the runtime's dependencies.
 */
import {
  CLICKHOUSE_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import {
  type ClickhouseAdapterCatalog,
  type ClickhouseRunDeps,
  clickhouseSqlAdapter
} from '../../clickhouse/run/clickhouseSqlAdapter';
import {
  type PostgresqlAdapterParts,
  postgresqlSqlAdapter
} from '../../postgresql/contract/postgresqlSqlAdapter';
import type { ProviderRegistry } from '../../providerRegistry';
import {
  type SqliteAdapterCatalog,
  type SqliteRunDeps,
  sqliteSqlAdapter
} from '../../sqlite/run/sqliteSqlAdapter';
import { createSqlProviders, type SqlProviderAdapter, type SqlProviders } from './sqlProviders';

export interface SqlProviderTableParts {
  registry: ProviderRegistry;
  postgresql: PostgresqlAdapterParts;
  clickhouse: { catalog?: ClickhouseAdapterCatalog; run?: ClickhouseRunDeps };
  /** Absent in a test that builds no SQLite parts. */
  sqlite?: { run?: SqliteRunDeps; catalog?: SqliteAdapterCatalog };
  /** Adapters a test adds: the test SQL provider. */
  extra?: readonly SqlProviderAdapter[];
}

/** The table of the engines the registry holds, then the extra adapters. */
export function createSqlProviderTable(parts: SqlProviderTableParts): SqlProviders {
  const { registry } = parts;
  return createSqlProviders([
    ...(registry.has(POSTGRESQL_PROVIDER_ID) ? [postgresqlSqlAdapter(parts.postgresql)] : []),
    ...(registry.has(CLICKHOUSE_PROVIDER_ID) ? [clickhouseSqlAdapter(parts.clickhouse)] : []),
    ...(registry.has(SQLITE_PROVIDER_ID) ? [sqliteSqlAdapter(parts.sqlite ?? {})] : []),
    ...(parts.extra ?? [])
  ]);
}
