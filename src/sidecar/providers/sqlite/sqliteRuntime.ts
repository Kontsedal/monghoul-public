/**
 * SQLite's runtime: its host processes, executors, catalog, grid edits, table transfers and the
 * Database Map's reads, built once by `createProviderRuntime`.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { broadcastEvent } from '../../platform/eventBus';
import type {
  EngineBase,
  EngineCoordinator,
  EngineRuntime,
  EngineTransfer
} from '../engineRuntime';
import type { ProviderProfilesService } from '../profile/providerProfilesService';
import type { ProviderRegistry, SQLITE_PROVIDER } from '../providerRegistry';
import type { RuntimeModels } from '../runtimeModels';
import type { SqliteCatalogCache } from './catalog/sqliteCatalogCache';
import { SqliteCatalog } from './catalog/sqliteCatalogService';
import { SqliteMapReader } from './catalog/sqliteMapCatalog';
import type { SqlitePinsRepository } from './catalog/sqlitePinsRepository';
import { SqliteContexts } from './host/sqliteContexts';
import { type SqliteExecutors, sqliteExecutors } from './run/sqliteExecutors';
import type { SqliteAdapterCatalog, SqliteRunDeps } from './run/sqliteSqlAdapter';
import { sqliteTableReader } from './transfer/sqliteTableExport';
import { sqliteTableWriter } from './transfer/sqliteTableImport';
import type { SqliteEditSnapshots } from './writes/sqliteEditSnapshots';
import type { SqliteMutations } from './writes/sqliteMutations';

/** What the routes and MCP read of SQLite. */
export interface SqliteServices {
  /** The SQLite host processes of each profile generation. */
  readonly sqliteContexts: SqliteContexts;
  /** The SQLite catalog reads of a saved profile. */
  readonly sqliteCatalog: SqliteCatalog;
  /** The Database Map's reads of a SQLite file; absent in a build with no SQLite. */
  readonly sqliteMapReader?: SqliteMapReader;
  readonly sqlitePins: SqlitePinsRepository;
  readonly sqliteCatalogCache: SqliteCatalogCache;
  readonly sqliteEditSnapshots: SqliteEditSnapshots;
  readonly sqliteMutations: SqliteMutations;
  /** A SQLite profile's configuration revision now, or null for none. */
  sqliteRevision(connectionId: string): number | null;
}

export interface SqliteRuntimeDeps {
  readonly contexts: SqliteContexts;
  readonly profiles: Pick<ProviderProfilesService, 'sqliteTarget' | 'sqliteRunProfile'>;
  readonly coordinator: EngineCoordinator;
  readonly registry: ProviderRegistry;
  readonly models: Pick<
    RuntimeModels,
    | 'writeReceipts'
    | 'workspaceModel'
    | 'operationLogsModel'
    | 'providerProfilesModel'
    | 'sqliteCatalogCache'
    | 'sqlitePins'
  >;
}

export interface SqliteRuntime extends EngineRuntime<typeof SQLITE_PROVIDER> {
  readonly services: SqliteServices;
  /** SQLite's row of the SQL provider table. */
  readonly sqlTable: { catalog: SqliteAdapterCatalog; run: SqliteRunDeps };
}

/** SQLite's host processes. */
export function createSqliteConnections(base: EngineBase): SqliteContexts {
  return new SqliteContexts({ onStatus: base.onStatus, attempts: base.attempts });
}

export function createSqliteRuntime(deps: SqliteRuntimeDeps): SqliteRuntime {
  const { contexts, profiles, models, coordinator } = deps;
  const targetOf = (connectionId: string) => profiles.sqliteTarget(connectionId);
  const currentRevision = (connectionId: string) =>
    models.providerProfilesModel.sqliteRevision(connectionId);
  // Reads and writes through the host pool.
  const executors = sqliteExecutors({
    contexts,
    writeReceipts: models.writeReceipts,
    tabResults: models.workspaceModel.providerTabRuns,
    operationLogsModel: models.operationLogsModel,
    cache: models.sqliteCatalogCache,
    broadcast: broadcastEvent,
    currentRevision
  });
  // The catalog reads on a host of the profile's generation.
  const catalog = new SqliteCatalog(contexts, targetOf, models.sqliteCatalogCache);
  return {
    providerId: SQLITE_PROVIDER_ID,
    connections: contexts,
    services: {
      sqliteContexts: contexts,
      sqliteCatalog: catalog,
      ...(deps.registry.hasFeature(SQLITE_PROVIDER_ID, 'databaseMap')
        ? {
            sqliteMapReader: new SqliteMapReader({
              lease: (target, signal) => contexts.lease(target, signal),
              targetOf
            })
          }
        : {}),
      sqlitePins: models.sqlitePins,
      sqliteCatalogCache: models.sqliteCatalogCache,
      sqliteEditSnapshots: executors.edits,
      sqliteMutations: executors.mutations,
      sqliteRevision: currentRevision
    },
    sqlTable: {
      // Browse reads a table's description, so a table with no key reads its rowid.
      catalog: {
        describe: (connectionId, locator, signal) => catalog.describe(connectionId, locator, signal)
      },
      run: {
        profile: (id) => profiles.sqliteRunProfile(id),
        run: (input) => coordinator.run(input),
        runScript: (input) => coordinator.run(input),
        receiptOf: (operationId) => models.writeReceipts.get(operationId)
      }
    },
    registerExecutors: (registrar) => executors.register(registrar),
    closeSteps: [{ name: 'the SQLite host processes', close: () => contexts.closeAll() }],
    pendingGridChanges: (tabId) => executors.mutations.pendingCount(tabId),
    transfer: () => sqliteTransfer(deps, catalog, executors)
  };
}

function sqliteTransfer(
  deps: SqliteRuntimeDeps,
  catalog: SqliteCatalog,
  executors: SqliteExecutors
): EngineTransfer {
  const { contexts, profiles } = deps;
  return {
    reader: sqliteTableReader({
      lease: (target, signal) => contexts.lease(target, signal),
      targetOf: (connectionId) => profiles.sqliteTarget(connectionId),
      catalog
    }),
    writer: sqliteTableWriter({
      lease: (target, signal) => contexts.lease(target, signal),
      targetOf: (connectionId) => profiles.sqliteTarget(connectionId),
      catalog,
      batches: executors.imports,
      run: (input) => deps.coordinator.run(input),
      afterWrite: executors.afterWrite
    })
  };
}
