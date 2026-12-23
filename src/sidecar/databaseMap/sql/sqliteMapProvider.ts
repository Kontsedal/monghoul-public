/**
 * The SQLite map provider: SQLite's engine of the SQL map provider
 * (`sqlMapProvider.ts`), as ClickHouse's (`clickhouseMapProvider.ts`). Each open reads the file's
 * catalog in one host read (`SqliteMapReader`) and builds the map with its declared lines, its
 * Likely lines and the finding of a foreign key with no index. SQLite has unique keys, so a checked
 * line can be Verified (`uniqueKeys: true`).
 */
import { SQLITE_DISPLAY_NAME, SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { ReadTimeLimitError } from '../../providers/sql/transfer/sqlTableReader';
import { SqliteHostEnded, SqliteHostFailure } from '../../providers/sqlite/host/sqliteHostProcess';
import type { DatabaseMapModel } from '../databaseMapModel';
import type { MapProvider } from '../mapProvider';
import { RowReadDeniedError } from './postgresqlMapRow';
import type { CheckUnknown } from './postgresqlScan';
import {
  buildSqliteMap,
  type SqliteMapCatalog,
  sqliteComparesNatively,
  sqliteLikelyLines,
  sqlitePrimaryKeys
} from './sqliteMap';
import { createSqlMapProvider, type SqlMapEngine, type SqlMapProviderDeps } from './sqlMapProvider';

/** SQLite's codes of a read that waited past its time for a lock, or was ended. */
const TIMEOUT_CODES = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_INTERRUPT']);
/** SQLite's codes of a file or a statement it may not read. */
const REFUSED_CODES = new Set(['SQLITE_AUTH', 'SQLITE_PERM', 'SQLITE_CANTOPEN']);

/**
 * Why a SQLite check gave no counts: its time limit or a lock held past it, a refused read, or
 * another error (a table that changed since the map, a damaged file, a host that ended).
 */
export function sqliteUnknownOf(error: unknown): CheckUnknown {
  if (error instanceof RowReadDeniedError) return 'unauthorized';
  if (error instanceof ReadTimeLimitError) return 'timeout';
  if (error instanceof SqliteHostFailure) {
    // The extended code (`SQLITE_BUSY_SNAPSHOT`) names its primary code first.
    const primary = error.code.replace(/^(SQLITE_[A-Z]+?)(?:_[A-Z_]+)?$/, '$1');
    if (TIMEOUT_CODES.has(error.code) || TIMEOUT_CODES.has(primary)) return 'timeout';
    if (REFUSED_CODES.has(error.code) || REFUSED_CODES.has(primary)) return 'unauthorized';
    return 'error';
  }
  if (error instanceof SqliteHostEnded) return 'error';
  return 'error';
}

/** SQLite's map engine over its catalog read. */
function sqliteMapEngine(
  readCatalog: (
    connectionId: string,
    database: string,
    signal?: AbortSignal
  ) => Promise<SqliteMapCatalog>
): SqlMapEngine {
  return {
    providerId: SQLITE_PROVIDER_ID,
    displayName: SQLITE_DISPLAY_NAME,
    async readMap(connectionId, database, readAt, signal) {
      const catalog = await readCatalog(connectionId, database, signal);
      return {
        parts: buildSqliteMap(catalog, readAt),
        primaryKeys: sqlitePrimaryKeys(catalog),
        likely: sqliteLikelyLines(catalog, readAt)
      };
    },
    comparesNatively: sqliteComparesNatively,
    unknownOf: sqliteUnknownOf,
    uniqueKeys: true
  };
}

/**
 * The one SQLite map provider of an app, for the tRPC routes: it holds the running Scans.
 * `undefined` in a build with no SQLite.
 */
export function sqliteMapOf(deps: {
  catalog:
    | (Pick<SqlMapProviderDeps, 'readRow' | 'checkLine'> & {
        readMap(
          connectionId: string,
          database: string,
          signal?: AbortSignal
        ): Promise<SqliteMapCatalog>;
      })
    | undefined;
  databaseMapModel: DatabaseMapModel;
  operations: SqlMapProviderDeps['operations'];
}): MapProvider | undefined {
  const { catalog, databaseMapModel } = deps;
  if (!catalog) return undefined;
  return createSqlMapProvider(
    sqliteMapEngine((id, database, signal) => catalog.readMap(id, database, signal)),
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
