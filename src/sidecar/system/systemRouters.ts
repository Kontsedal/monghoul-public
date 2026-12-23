/** The operations, the Cluster Monitor, the Database Map, MCP and support data. */
import { createDatabaseMapRouter } from '../databaseMap/databaseMapRouter';
import type { MapProvider } from '../databaseMap/mapProvider';
import { createMCPRouter } from '../mcp/mcp';
import { createMonitoringRouter } from '../monitoring/monitoring';
import { createOperationLogsRouter } from '../operations/operationLogs';
import { createOperationsRouter } from '../operations/operations';
import type { RouterDependencies, SharedDeps } from '../routerDependencies';
import { createSystemRouter } from './system';

/** The operations, the Cluster Monitor, the Database Map, MCP and the system's support data. */
export function systemRouters(deps: RouterDependencies, { providerOf }: SharedDeps) {
  const { runtime, operationsModel, operationLogsModel, dialogGrants } = deps;
  return {
    operations: createOperationsRouter({ operationsModel }),
    operationLogs: createOperationLogsRouter({ operationLogsModel, dialogGrants }),
    monitoring: createMonitoringRouter({
      connectionService: runtime.connectionService,
      features: runtime.features,
      providerOf,
      monitoringClientPool: runtime.monitoringClientPool,
      sqlMonitoring: runtime.sqlMonitoring
    }),
    databaseMap: createDatabaseMapRouter({
      connectionService: runtime.connectionService,
      databaseMapModel: deps.databaseMapModel,
      features: runtime.features,
      providerOf,
      // Each SQL engine's map from its catalog.
      mapProviders: [deps.postgresqlMap, deps.clickhouseMap, deps.sqliteMap].filter(
        (provider): provider is MapProvider => provider !== undefined
      ),
      kv: deps.kvRepo
    }),
    mcp: createMCPRouter({
      approvalBroker: runtime.approvalBroker,
      mcpSettings: deps.mcpSettings,
      mcpActivityModel: deps.mcpActivityModel,
      getMCPUrl: deps.getMCPUrl,
      getMCPPort: deps.getMCPPort,
      ...(deps.getMCPServerState ? { getMCPServerState: deps.getMCPServerState } : {}),
      onSettingsChange: deps.onMCPSettingsChange
    }),
    system: createSystemRouter({
      kvRepo: deps.kvRepo,
      getSecrets: deps.getSecrets,
      getSecretsMigratedAt: deps.getSecretsMigratedAt,
      getUnreadableSecrets: deps.getUnreadableSecrets,
      getPendingSecrets: deps.getPendingSecrets,
      secretsFallback: deps.secretsFallback,
      readReleases: deps.readReleases,
      fetchImage: deps.fetchImage,
      // `getDeviceId`, so reading support info never mints an identity.
      getDeviceId: () => deps.uiStateModel.getDeviceId().then((id) => id ?? ''),
      getActiveThemeId: () => deps.themesModel.getActiveThemeId(),
      dialogGrants
    })
  };
}
