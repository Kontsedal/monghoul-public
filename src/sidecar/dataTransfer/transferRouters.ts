/** The exports, imports and Generate Data of every engine, and Schema Analysis. */

import type { RouterDependencies, SharedDeps } from '../routerDependencies';
import { createSqlSchemaRouter } from '../schema/sqlSchemaRouter';
import { createExportRouter } from './export/exports';
import { createRedisKeysExportRouter } from './export/redisKeysExportRouter';
import { createSqlTableExportRouter } from './export/sqlTableExportRouter';
import { createGenerateRouter } from './generate/generate';
import { createSqlTableGenerateRouter } from './generate/sqlTableGenerateRouter';
import { createImportRouter } from './import/imports';
import { createRedisKeysImportRouter } from './import/redisKeysImportRouter';
import { createSqlTableImportRouter } from './import/sqlTableImportRouter';

/** The exports, imports and Generate Data of every engine, and a SQL table's Schema Analysis. */
export function transferRouters(
  deps: Pick<
    RouterDependencies,
    | 'runtime'
    | 'workspaceModel'
    | 'operationsModel'
    | 'operationLogsModel'
    | 'catalogModel'
    | 'dialogGrants'
  >,
  { providerOf, sqlProfileOf, redisProfileOf }: SharedDeps
) {
  const { runtime, operationsModel, operationLogsModel, dialogGrants } = deps;
  const { connectionService, features } = runtime;
  const logs = { operationsModel, operationLogsModel };
  return {
    export: createExportRouter({
      connectionService,
      exportService: runtime.exportService,
      queryResultExportService: runtime.queryResultExportService,
      ...logs,
      workspaceModel: deps.workspaceModel,
      features,
      providerOf,
      approvalBroker: runtime.approvalBroker,
      catalog: deps.catalogModel,
      dialogGrants,
      // The log row of a SQL result's export names its profile.
      sqlProfileOf,
      redisProfileOf
    }),
    import: createImportRouter({
      connectionService,
      ...logs,
      catalog: deps.catalogModel,
      features,
      providerOf,
      dialogGrants
    }),
    generate: createGenerateRouter({
      connectionService,
      generateService: runtime.generateService,
      ...logs,
      catalog: deps.catalogModel,
      features,
      providerOf
    }),
    ...sqlTransferRouters(deps, { providerOf, sqlProfileOf }),
    // A Redis database's keys to a JSON lines file.
    redisExport: createRedisKeysExportRouter({
      ...logs,
      connections: runtime.redisConnections,
      dialogGrants,
      providerOf,
      runProfile: (id) => runtime.profileService.redisRunProfile(id)
    }),
    // A keys file into a Redis database, with a review before a replace.
    redisImport: createRedisKeysImportRouter({
      ...logs,
      connections: runtime.redisConnections,
      dialogGrants,
      writeReviews: runtime.writeReviews,
      providerOf,
      runProfile: (id) => runtime.profileService.redisRunProfile(id)
    })
  };
}

/** A SQL table to and from files, Generate Data into it, and its Schema Analysis. */
function sqlTransferRouters(
  deps: Pick<
    RouterDependencies,
    'runtime' | 'workspaceModel' | 'operationsModel' | 'operationLogsModel' | 'dialogGrants'
  >,
  { providerOf, sqlProfileOf }: Pick<SharedDeps, 'providerOf' | 'sqlProfileOf'>
) {
  const { runtime, operationsModel, operationLogsModel } = deps;
  const tables = { providerOf, profileOf: sqlProfileOf, operationsModel };
  const writes = { sqlProviders: runtime.sqlProviders, writeReviews: runtime.writeReviews };
  return {
    // Each engine's reader; a SQL draft's query to a file.
    sqlExport: createSqlTableExportRouter({
      readers: runtime.sqlTableReaders,
      ...tables,
      operationLogsModel,
      dialogGrants: deps.dialogGrants,
      queries: {
        workspaceModel: deps.workspaceModel,
        sqlProviders: runtime.sqlProviders,
        approvalBroker: runtime.approvalBroker
      }
    }),
    // Each engine's writer, and the drafts' review tokens.
    sqlImport: createSqlTableImportRouter({
      writers: runtime.sqlTableWriters,
      ...tables,
      ...writes,
      operationLogsModel,
      dialogGrants: deps.dialogGrants
    }),
    sqlGenerate: createSqlTableGenerateRouter({
      writers: runtime.sqlTableWriters,
      ...tables,
      ...writes,
      operationLogsModel
    }),
    sqlSchema: createSqlSchemaRouter({ readers: runtime.sqlTableReaders, ...tables })
  };
}
