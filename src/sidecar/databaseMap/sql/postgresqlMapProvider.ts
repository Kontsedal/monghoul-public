/**
 * The PostgreSQL map provider: PostgreSQL's engine of the SQL
 * map provider (`sqlMapProvider.ts`). Each open reads the catalog (`readMapCatalog`, three
 * bounded queries on a metadata client) and builds the map (`buildPostgresqlMap`) with its Likely
 * lines (`likelyLines`) and the one-column primary keys a Scan's score reads.
 */
import { nodeKey, parseNodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import { POSTGRESQL_DISPLAY_NAME, POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { DatabaseMapModel } from '../databaseMapModel';
import type { MapProvider } from '../mapProvider';
import { comparesNatively, likelyLines } from './postgresqlLikely';
import { buildPostgresqlMap, type MapCatalog } from './postgresqlMap';
import { unknownOf } from './postgresqlScan';
import { createSqlMapProvider, type SqlMapEngine, type SqlMapProviderDeps } from './sqlMapProvider';

/** PostgreSQL's map engine over its three catalog reads. */
function postgresqlMapEngine(
  readCatalog: (connectionId: string, database: string, signal?: AbortSignal) => Promise<MapCatalog>
): SqlMapEngine {
  return {
    providerId: POSTGRESQL_PROVIDER_ID,
    displayName: POSTGRESQL_DISPLAY_NAME,
    async readMap(connectionId, database, readAt, signal) {
      const catalog = await readCatalog(connectionId, database, signal);
      const primaryKeys: Record<string, string> = {};
      for (const index of catalog.indexes) {
        if (index.primary && index.columns.length === 1) {
          primaryKeys[nodeKey(index.schema, index.table)] = index.columns[0] as string;
        }
      }
      return {
        parts: buildPostgresqlMap(catalog, readAt),
        primaryKeys,
        likely: likelyLines(catalog, readAt)
      };
    },
    comparesNatively,
    unknownOf,
    uniqueKeys: true,
    relationOfKey: parseNodeKey
  };
}

export type PostgresqlMapProviderDeps = SqlMapProviderDeps & {
  /** The three catalog reads on a metadata client of the database. */
  readCatalog(connectionId: string, database: string, signal?: AbortSignal): Promise<MapCatalog>;
};

export function createPostgresqlMapProvider(deps: PostgresqlMapProviderDeps): MapProvider {
  return createSqlMapProvider(postgresqlMapEngine(deps.readCatalog), deps);
}

/**
 * The one PostgreSQL map provider of an app, for the tRPC routes and the MCP tools alike:
 * it holds the running Scans, so a Scan an assistant starts is the one the tab stops. `undefined`
 * in a build with no PostgreSQL catalog.
 */
export function postgresqlMapOf(deps: {
  catalog:
    | (Pick<PostgresqlMapProviderDeps, 'readRow' | 'checkLine'> & {
        readMap: PostgresqlMapProviderDeps['readCatalog'];
      })
    | undefined;
  databaseMapModel: DatabaseMapModel;
  operations: PostgresqlMapProviderDeps['operations'];
}): MapProvider | undefined {
  const { catalog, databaseMapModel } = deps;
  if (!catalog) return undefined;
  return createPostgresqlMapProvider({
    readCatalog: (id, database, signal) => catalog.readMap(id, database, signal),
    readRow: (id, database, read, signal) => catalog.readRow(id, database, read, signal),
    checkLine: (id, database, check, limits, signal) =>
      catalog.checkLine(id, database, check, limits, signal),
    repository: databaseMapModel.mapRows,
    hiddenFindingIds: (id, dbName) => databaseMapModel.hiddenFindingIds(id, dbName),
    operations: deps.operations,
    broadcast: (id, dbName) => databaseMapModel.mapChanged(id, dbName)
  });
}
