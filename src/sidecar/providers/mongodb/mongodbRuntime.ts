/**
 * MongoDB's runtime: its clients, its services, its native features and its executor, built once
 * by `createProviderRuntime`. Every MongoDB client of the process comes from here.
 */
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { DatabaseMapFeature } from '../../databaseMap/databaseMapFeature';
import { ExportService, ImportService } from '../../dataTransfer';
import { TransferFeature } from '../../dataTransfer/transferFeature';
import { WorkerTargets } from '../../dataTransfer/workerTargets';
import { broadcastEvent } from '../../platform/eventBus';
import { getBundlePath } from '../../platform/workerPaths';
import { ProviderCatalogService } from '../catalog/providerCatalogService';
import type { EngineBase, EngineCoordinator, RegisteredEngine } from '../engineRuntime';
import type { ProviderRuntime } from '../providerRuntimeTypes';
import type { RuntimeModels } from '../runtimeModels';
import { AtlasCredentialStore } from './atlas/atlasCredentialStore';
import { createOidcSignIns } from './auth/oidc/createOidcSignIns';
import { ConnectionService } from './catalog/connectionService';
import { AdminClients, withAdminClient } from './client/adminClients';
import { CatalogClients } from './client/catalogClients';
import { ConnectionPool } from './client/connectionPool';
import { MongoClientFactory } from './client/mongoClientFactory';
import { MonitoringClientPool } from './client/monitoringClientPool';
import { createMongoFeatures, type MongoFeatures } from './mongodbFeatures';
import { SchemaService } from './schema/schemaService';
import { StatsService } from './schema/statsService';
import { createMongoQueryExecutor } from './script/mongoQueryExecutor';
import { PreviewFeatures } from './script/previewFeature';
import { StreamFeature } from './script/streamFeature';
import { UsersService } from './users/usersService';

/** What the routes and MCP read of MongoDB. */
type MongodbServices = Pick<
  ProviderRuntime,
  | 'oidcSignIns'
  | 'clientFactory'
  | 'connectionPool'
  | 'monitoringClientPool'
  | 'adminClients'
  | 'atlasCredentialStore'
  | 'usersService'
  | 'schemaService'
  | 'statsService'
  | 'exportService'
  | 'importService'
  | 'connectionService'
  | 'catalogService'
  | 'features'
>;

export interface MongodbRuntimeDeps {
  readonly base: EngineBase;
  readonly models: Pick<
    RuntimeModels,
    | 'connectionsModel'
    | 'catalogModel'
    | 'operationsModel'
    | 'operationLogsModel'
    | 'oidcStoredSignIns'
  >;
}

/**
 * MongoDB registers like the other engines, with two differences. Its transfers and its monitor
 * are entries of `features`, which `requireFeature` types, not a SQL table transfer or a SQL
 * monitor. Its connections are the pool and the client roles, which the profile service closes.
 */
export interface MongodbRuntime extends RegisteredEngine {
  readonly providerId: typeof MONGODB_PROVIDER_ID;
  readonly services: MongodbServices;
  /** The catalog client role, which only the profile service reaches. */
  readonly catalogClients: CatalogClients;
}

export function createMongodbRuntime(deps: MongodbRuntimeDeps): MongodbRuntime {
  const { base, models } = deps;
  const { attempts } = base;
  // The one MONGODB-OIDC token store: every MongoDB client of the process asks it (oidcSignIns.ts).
  const oidcSignIns = createOidcSignIns(models.operationsModel, models.oidcStoredSignIns);
  const clientFactory = new MongoClientFactory(base.tunnels, oidcSignIns);
  const connectionPool = new ConnectionPool(base.tunnels, models.operationsModel, {
    attempts,
    oidc: oidcSignIns
  });
  // The monitoring, admin and worker clients refuse a configuration an edit ended.
  const assertCurrent = (connection: Parameters<ConnectionPool['assertCurrent']>[0]) =>
    connectionPool.assertCurrent(connection);
  const monitoringClientPool = new MonitoringClientPool(clientFactory, assertCurrent, attempts);
  // The catalog client role, shared by overlapping refreshes. The other MongoDB clients write a
  // log row only for a failed open.
  const catalogClients = new CatalogClients(clientFactory, attempts);
  const adminClients = new AdminClients(clientFactory, assertCurrent, attempts);
  const atlasCredentialStore = new AtlasCredentialStore(models.connectionsModel);
  // User management, schema and stats open their clients through the admin role. A schema run
  // reuses the pool's open connection.
  const usersService = new UsersService(adminClients, { credentialStore: atlasCredentialStore });
  const schemaService = new SchemaService(
    models.catalogModel,
    adminClients,
    models.operationsModel,
    { pool: connectionPool }
  );
  const statsService = new StatsService(models.catalogModel, adminClients);
  const services = {
    oidcSignIns,
    clientFactory,
    connectionPool,
    monitoringClientPool,
    adminClients,
    atlasCredentialStore,
    usersService,
    schemaService,
    statsService,
    // The transfers' services, shared by the transfer feature and the routes.
    exportService: new ExportService(),
    importService: new ImportService(),
    connectionService: new ConnectionService(
      models.connectionsModel,
      models.catalogModel,
      clientFactory,
      oidcSignIns
    ),
    catalogService: new ProviderCatalogService({
      catalogModel: models.catalogModel,
      operationsModel: models.operationsModel,
      catalogClients,
      assertCurrent,
      broadcast: broadcastEvent
    })
  };
  return {
    providerId: MONGODB_PROVIDER_ID,
    services: { ...services, features: mongodbFeatures(models, services) },
    catalogClients,
    registerExecutors: (coordinator) => registerMongodbExecutor(coordinator, deps, connectionPool),
    closeSteps: [
      { name: 'the connection pool', close: () => connectionPool.closeAll() },
      { name: 'the monitoring clients', close: () => monitoringClientPool.closeAll() },
      { name: 'the catalog clients', close: () => catalogClients.closeAll() },
      { name: 'the admin clients', close: () => adminClients.closeAll() }
    ]
  };
}

/** MongoDB's native features, by name, over its clients and services. */
function mongodbFeatures(
  models: MongodbRuntimeDeps['models'],
  services: Omit<MongodbServices, 'features' | 'connectionService' | 'catalogService'>
): MongoFeatures {
  const { connectionPool, adminClients, clientFactory, oidcSignIns } = services;
  // The preview, Explain and generated writes run on the runtime's pool.
  const previewFeatures = new PreviewFeatures({
    pool: connectionPool,
    catalog: models.catalogModel
  });
  return createMongoFeatures({
    schema: services.schemaService,
    stats: services.statsService,
    collectionAdmin: {
      withClient: (connection, signal, run) =>
        withAdminClient(adminClients, connection, signal, run)
    },
    preview: previewFeatures,
    generated: previewFeatures,
    stream: new StreamFeature({ pool: connectionPool }),
    monitoring: {
      client: (connection) => services.monitoringClientPool.getClient(connection.id, connection)
    },
    users: services.usersService,
    atlas: services.atlasCredentialStore,
    // The Map's scan and check lease admin clients; a reference lookup reads the pool.
    databaseMap: new DatabaseMapFeature({ adminClients, pool: connectionPool }),
    // The collection transfers' workers, under their entry's operation.
    transfer: new TransferFeature({
      workerTargets: new WorkerTargets({
        factory: clientFactory,
        assertCurrent: (connection) => connectionPool.assertCurrent(connection),
        oidc: oidcSignIns
      }),
      rows: models.operationsModel,
      workerPath: getBundlePath,
      adminClients,
      exportService: services.exportService,
      importService: services.importService
    })
  });
}

/** MongoDB's executor. A write from the editor marks the stored schema "may have changed". */
function registerMongodbExecutor(
  coordinator: EngineCoordinator,
  deps: MongodbRuntimeDeps,
  connectionPool: ConnectionPool
): void {
  const { models } = deps;
  coordinator.register(
    createMongoQueryExecutor({
      connectionPool,
      operationLogsModel: models.operationLogsModel,
      onCollectionsWritten: (connectionId, written) => {
        for (const { dbName, collectionName } of written) {
          void models.catalogModel
            .collectionWritten({ connectionId, dbName, collectionName })
            .catch(() => {});
        }
      }
    })
  );
}
