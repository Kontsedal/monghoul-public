/**
 * Route deps with the runtime's SQL table built from PostgreSQL's parts. The tab routes take one
 * table; a router test that builds its deps by hand names the PostgreSQL parts it fakes (the
 * catalog, the analysis, the run) and its registry, and this builds the table the runtime would.
 */
import type { ClickhouseAdapterCatalog } from '@sidecar/providers/clickhouse/run/clickhouseSqlAdapter';
import type { PostgresqlRunDeps } from '@sidecar/providers/postgresql/contract/postgresqlRunPlan';
import type { PostgresqlAdapterParts } from '@sidecar/providers/postgresql/contract/postgresqlSqlAdapter';
import { type ProviderRegistry, providerRegistry } from '@sidecar/providers/providerRegistry';
import { createSqlProviderTable } from '@sidecar/providers/sql/run/sqlProviderTable';
import type { ProviderTabsDeps } from '@sidecar/query/providerTabs/providerTabsShared';

export type LegacyTabsDeps = Omit<ProviderTabsDeps, 'sqlProviders'> & {
  postgresqlCatalog?: PostgresqlAdapterParts['catalog'];
  postgresqlAnalysis?: PostgresqlAdapterParts['analysis'];
  postgresqlRun?: PostgresqlRunDeps;
  clickhouseCatalog?: ClickhouseAdapterCatalog;
};

/** The deps with `sqlProviders` built from the named parts and the registry. */
export function withSqlTable(deps: LegacyTabsDeps): ProviderTabsDeps {
  const { postgresqlCatalog, postgresqlAnalysis, postgresqlRun, clickhouseCatalog, ...rest } = deps;
  const registry: ProviderRegistry = deps.registry ?? providerRegistry;
  return {
    ...rest,
    sqlProviders: createSqlProviderTable({
      registry,
      postgresql: {
        ...(postgresqlRun ? { run: postgresqlRun } : {}),
        ...(postgresqlCatalog ? { catalog: postgresqlCatalog } : {}),
        ...(postgresqlAnalysis ? { analysis: postgresqlAnalysis } : {})
      },
      clickhouse: clickhouseCatalog ? { catalog: clickhouseCatalog } : {}
    })
  };
}
