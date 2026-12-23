/**
 * The ClickHouse map provider: ClickHouse's engine of
 * the SQL map provider (`sqlMapProvider.ts`). Each open reads the database's tables and columns
 * (`readClickhouseMapCatalog`, three bounded reads) and builds the map with its Likely lines; no
 * line is declared and no key is unique, so no line is Verified (`uniqueKeys: false`).
 */
import { CLICKHOUSE_DISPLAY_NAME, CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { UnboundedReadError } from '../../providers/clickhouse/catalog/clickhouseCatalogSql';
import {
  CLICKHOUSE_CODES,
  ClickhouseServerError
} from '../../providers/clickhouse/client/clickhouseErrors';
import type { DatabaseMapModel } from '../databaseMapModel';
import type { MapProvider } from '../mapProvider';
import {
  buildClickhouseMap,
  type ClickhouseMapCatalog,
  clickhouseComparesNatively,
  clickhouseLikelyLines
} from './clickhouseMap';
import { RowReadDeniedError } from './postgresqlMapRow';
import type { CheckUnknown } from './postgresqlScan';
import { createSqlMapProvider, type SqlMapEngine, type SqlMapProviderDeps } from './sqlMapProvider';

/**
 * Why a ClickHouse check gave no counts: its time or row limit, a refused read, a check that
 * cannot be bounded and so does not run, or another error.
 */
export function clickhouseUnknownOf(error: unknown): CheckUnknown {
  if (error instanceof RowReadDeniedError) return 'unauthorized';
  if (error instanceof UnboundedReadError) return 'not-checked';
  if (error instanceof ClickhouseServerError) {
    if (
      error.code === CLICKHOUSE_CODES.TIMEOUT_EXCEEDED ||
      error.code === CLICKHOUSE_CODES.TOO_MANY_ROWS
    ) {
      return 'timeout';
    }
    if (error.code === CLICKHOUSE_CODES.ACCESS_DENIED) return 'unauthorized';
  }
  return 'error';
}

/** ClickHouse's map engine over its catalog read. */
function clickhouseMapEngine(
  readCatalog: (
    connectionId: string,
    database: string,
    signal?: AbortSignal
  ) => Promise<ClickhouseMapCatalog>
): SqlMapEngine {
  return {
    providerId: CLICKHOUSE_PROVIDER_ID,
    displayName: CLICKHOUSE_DISPLAY_NAME,
    async readMap(connectionId, database, readAt, signal) {
      const catalog = await readCatalog(connectionId, database, signal);
      return {
        parts: buildClickhouseMap(catalog, database),
        primaryKeys: {},
        likely: clickhouseLikelyLines(catalog, readAt)
      };
    },
    comparesNatively: clickhouseComparesNatively,
    unknownOf: clickhouseUnknownOf,
    uniqueKeys: false
  };
}

/**
 * The one ClickHouse map provider of an app, for the tRPC routes and the MCP tools: it holds
 * the running Scans. `undefined` in a build with no ClickHouse catalog.
 */
export function clickhouseMapOf(deps: {
  catalog:
    | (Pick<SqlMapProviderDeps, 'readRow' | 'checkLine'> & {
        readMap(
          connectionId: string,
          database: string,
          signal?: AbortSignal
        ): Promise<ClickhouseMapCatalog>;
      })
    | undefined;
  databaseMapModel: DatabaseMapModel;
  operations: SqlMapProviderDeps['operations'];
}): MapProvider | undefined {
  const { catalog, databaseMapModel } = deps;
  if (!catalog) return undefined;
  return createSqlMapProvider(
    clickhouseMapEngine((id, database, signal) => catalog.readMap(id, database, signal)),
    {
      readRow: (id, database, read, signal) => catalog.readRow(id, database, read, signal),
      checkLine: (id, database, check, limits, signal) =>
        catalog.checkLine(id, database, check, limits, signal),
      repository: databaseMapModel.mapRows,
      hiddenFindingIds: (id, dbName) => databaseMapModel.hiddenFindingIds(id, dbName),
      operations: deps.operations,
      broadcast: (id, dbName) => databaseMapModel.mapChanged(id, dbName)
    }
  );
}
