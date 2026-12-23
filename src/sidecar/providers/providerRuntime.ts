/**
 * The one provider runtime of the process: the shared owners, then one runtime per engine.
 * A new engine adds one factory call to `createEngineRuntimes`: see `engineRuntime.ts`.
 * `app.ts` builds it once and passes it to both transports; a test builds its own and disposes it.
 */

import { GenerateService, QueryResultExportService } from '../dataTransfer';
import { createApprovalBroker } from '../mcp/approval/approvalBroker';
import type { ApprovalBroker } from '../mcp/approval/approvalContract';
import { ConnectionAttemptLog } from '../operations/connectionAttempts';
import { broadcastEvent } from '../platform/eventBus';
import { logger, serializeError } from '../platform/logger';
import { SSHTunnelService } from '../platform/sshTunnelService';
import {
  createClickhouseConnections,
  createClickhouseRuntime
} from './clickhouse/clickhouseRuntime';
import type { ClickhouseContexts } from './clickhouse/client/clickhouseContexts';
import { createCommandProviderTable } from './command/commandProviderTable';
import { type CloseStep, type EngineBase, registerEngines } from './engineRuntime';
import { clearAtlasTokenCache } from './mongodb/atlas/atlasApiClient';
import { createMongodbRuntime, type MongodbRuntime } from './mongodb/mongodbRuntime';
import type { PostgresqlContexts } from './postgresql/client/postgresqlContexts';
import {
  createPostgresqlConnections,
  createPostgresqlRuntime
} from './postgresql/postgresqlRuntime';
import { createProfileDeleteEffects, profileGates } from './profile/profileGates';
import { createProfileResources } from './profile/profileResources';
import { ProviderProfilesService } from './profile/providerProfilesService';
import { type ProviderRegistry, providerRegistry } from './providerRegistry';
import type { ProviderRuntime, RuntimeDependencies } from './providerRuntimeTypes';
import type { RedisConnections } from './redis/client/redisConnections';
import { createRedisConnections, createRedisRuntime } from './redis/redisRuntime';
import { createOperationResults } from './run/operationResults';
import { QueryRunCoordinator } from './run/queryRunCoordinator';
import type { RuntimeModels } from './runtimeModels';
import { createSqlProviderTable } from './sql/run/sqlProviderTable';
import type { SqliteContexts } from './sqlite/host/sqliteContexts';
import { createSqliteConnections, createSqliteRuntime } from './sqlite/sqliteRuntime';
import { WriteReviews } from './writes/writeReviews';

export type { ProviderRuntime, RuntimeDependencies } from './providerRuntimeTypes';
export type { RuntimeModels } from './runtimeModels';

export function createProviderRuntime(
  models: RuntimeModels,
  dependencies: RuntimeDependencies
): ProviderRuntime {
  const sshTunnelManager = new SSHTunnelService();
  const base = engineBase(models, sshTunnelManager);
  // MongoDB's runtime and the other engines' connections come before the profile service, which
  // closes them. The other engines' runtimes come after it, because they read its targets.
  const mongodb = createMongodbRuntime({ base, models });
  // A tab close rejects the review waiting on the tab. The workspace model was built before this
  // runtime, so the broker is bound here.
  const approvalBroker = createApprovalBroker();
  models.workspaceModel.bindReviews(approvalBroker);
  // The one owner of query runs for both transports.
  const queryRunCoordinator = new QueryRunCoordinator({
    workspaceModel: models.workspaceModel,
    operationsModel: models.operationsModel,
    operationLogs: models.operationLogsModel.owner,
    ...(dependencies.authorizeRun === undefined ? {} : { authorize: dependencies.authorizeRun })
  });

  const connections: EngineConnectionsById = {
    postgresql: createPostgresqlConnections(base),
    clickhouse: createClickhouseConnections(base),
    sqlite: createSqliteConnections(base),
    redis: createRedisConnections(base)
  };
  const profileService = createProfileService(models, mongodb, connections, {
    approvalBroker,
    queryRunCoordinator
  });
  const runtimes = createEngineRuntimes(mongodb, connections, {
    profiles: profileService,
    coordinator: queryRunCoordinator,
    registry: providerRegistry,
    models
  });
  const engines = registerEngines(providerRegistry, queryRunCoordinator, Object.values(runtimes));
  // A tab close drops the tab's kept run results and ends its engines' work.
  models.workspaceModel.bindResults({
    forgetTab: (tabId) => {
      queryRunCoordinator.forgetResults({ tabId });
      engines.forgetTab(tabId);
    }
  });

  let disposed: Promise<void> | null = null;
  return {
    ...mongodb.services,
    ...runtimes.postgresql.services,
    ...runtimes.clickhouse.services,
    ...runtimes.sqlite.services,
    ...runtimes.redis.services,
    ...providerTables(runtimes, dependencies, { queryRunCoordinator, models }),
    profileService,
    sshTunnelManager,
    connectionAttempts: base.attempts,
    engineConnections: Object.values(connections),
    sqlTableReaders: engines.tableReaders,
    sqlTableWriters: engines.tableWriters,
    sqlMonitoring: engines.monitoring,
    gridDrafts: { pendingCount: (tabId) => engines.pendingGridChanges(tabId) },
    writeReceipts: models.writeReceipts,
    writeReviews: new WriteReviews(),
    queryRunCoordinator,
    operationResults: createOperationResults({
      queryRunCoordinator,
      workspaceModel: models.workspaceModel,
      writeReceipts: models.writeReceipts,
      // An assistant never reads a SQLite file's path in a result.
      sqlitePathOf: (connectionId) =>
        profileService.sqliteTarget(connectionId).then((target) => target.config.path)
    }),
    approvalBroker,
    generateService: new GenerateService(),
    queryResultExportService: new QueryResultExportService(),
    dispose() {
      disposed ??= closeInOrder(approvalBroker, [
        ...engines.closeSteps,
        // The tunnels go after every client that talks through them.
        { name: 'the SSH tunnels', close: () => sshTunnelManager.closeAllTunnels() },
        { name: 'the OIDC sign-ins', close: async () => mongodb.services.oidcSignIns.dispose() }
      ]);
      return disposed;
    }
  };
}

function engineBase(models: RuntimeModels, tunnels: SSHTunnelService): EngineBase {
  return {
    tunnels,
    // A test, an open or a reconnect of a connection is one log row.
    attempts: new ConnectionAttemptLog(models.operationLogsModel.owner),
    onStatus: (connectionId, open) =>
      broadcastEvent({
        type: 'connectionStatus:changed',
        payload: { connectionId, status: open ? 'online' : 'offline' }
      })
  };
}

/** Each engine's runtime, in registration order. */
function createEngineRuntimes(
  mongodb: MongodbRuntime,
  connections: EngineConnectionsById,
  shared: {
    profiles: ProviderProfilesService;
    coordinator: QueryRunCoordinator;
    registry: ProviderRegistry;
    models: RuntimeModels;
  }
) {
  return {
    mongodb,
    postgresql: createPostgresqlRuntime({ ...shared, contexts: connections.postgresql }),
    clickhouse: createClickhouseRuntime({ ...shared, contexts: connections.clickhouse }),
    sqlite: createSqliteRuntime({ ...shared, contexts: connections.sqlite }),
    redis: createRedisRuntime({ ...shared, connections: connections.redis })
  };
}

/**
 * The SQL and command provider tables: each engine's row, then the adapters a test adds. The tab
 * routes, the approval claim and MCP's `query_execute` read them.
 */
function providerTables(
  runtimes: ReturnType<typeof createEngineRuntimes>,
  dependencies: RuntimeDependencies,
  parts: { queryRunCoordinator: QueryRunCoordinator; models: RuntimeModels }
): Pick<ProviderRuntime, 'sqlProviders' | 'commandProviders'> {
  return {
    sqlProviders: createSqlProviderTable({
      registry: providerRegistry,
      postgresql: runtimes.postgresql.sqlTable,
      clickhouse: runtimes.clickhouse.sqlTable,
      sqlite: runtimes.sqlite.sqlTable,
      ...(dependencies.sqlAdapters ? { extra: dependencies.sqlAdapters(parts) } : {})
    }),
    commandProviders: createCommandProviderTable({
      registry: providerRegistry,
      redis: runtimes.redis.commandTable,
      ...(dependencies.commandAdapters ? { extra: dependencies.commandAdapters(parts) } : {})
    })
  };
}

/** Each engine's connections, which the profile service closes and gates. */
interface EngineConnectionsById {
  readonly postgresql: PostgresqlContexts;
  readonly clickhouse: ClickhouseContexts;
  readonly sqlite: SqliteContexts;
  readonly redis: RedisConnections;
}

/**
 * The one owner of profile writes. A profile's edit, delete and disconnect close its clients on
 * every engine, and its delete refuses their callers first.
 */
function createProfileService(
  models: RuntimeModels,
  mongodb: MongodbRuntime,
  engines: EngineConnectionsById,
  runs: { approvalBroker: ApprovalBroker; queryRunCoordinator: QueryRunCoordinator }
): ProviderProfilesService {
  const { services } = mongodb;
  return new ProviderProfilesService(
    models.providerProfilesModel,
    services.connectionService,
    createProfileResources({
      connectionPool: services.connectionPool,
      monitoringClientPool: services.monitoringClientPool,
      catalogClients: mongodb.catalogClients,
      adminClients: services.adminClients,
      forgetCatalog: (connectionId) => models.catalogModel.forgetProfile(connectionId),
      // The credentials went with the row, so every cached token goes.
      forgetAtlasTokens: () => clearAtlasTokenCache(),
      forgetOidcSignIn: (connectionId) => services.oidcSignIns.signOut(connectionId),
      stopSchema: (connectionId, reason) =>
        services.schemaService.stopProfile(connectionId, reason),
      closePostgresql: (connectionId, below) => engines.postgresql.close(connectionId, below),
      closeClickhouse: (connectionId, below) => engines.clickhouse.close(connectionId, below),
      closeSqlite: (connectionId, below) => engines.sqlite.close(connectionId, below),
      closeRedis: (connectionId, below) => engines.redis.close(connectionId, below)
    }),
    createProfileDeleteEffects({
      gates: profileGates([
        services.connectionPool,
        engines.postgresql,
        engines.clickhouse,
        engines.sqlite,
        engines.redis
      ]),
      models,
      rejectApprovals: (connectionId) => runs.approvalBroker.rejectForProfile(connectionId),
      forgetResults: (connectionId) => runs.queryRunCoordinator.forgetResults({ connectionId })
    })
  );
}

/** Stops the broker's timers, then runs each close in order. A failed close logs; the next runs. */
async function closeInOrder(broker: ApprovalBroker, steps: readonly CloseStep[]): Promise<void> {
  broker.dispose();
  for (const step of steps) {
    try {
      await step.close();
    } catch (error) {
      logger.error({ error: serializeError(error) }, `Error closing ${step.name}`);
    }
  }
}
