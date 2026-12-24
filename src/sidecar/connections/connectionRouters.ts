/** The connection tree, the saved profiles, their catalogs, user management and Atlas. */

import { createProviderCatalogRouter } from '../providers/catalog/providerCatalog';
import { createAtlasRouter } from '../providers/mongodb/atlas/atlas';
import { createUsersRouter } from '../providers/mongodb/users/users';
import { profileSecretsOf } from '../providers/profile/profileSecrets';
import { createProviderProfilesRouter } from '../providers/profile/providerProfiles';
import { createRedisConnect } from '../providers/redis/client/redisConnect';
import { createSqlConnect } from '../providers/sql/profile/sqlConnect';
import type { RouterDependencies, SharedDeps } from '../routerDependencies';
import { createConnectionTreeRouter } from './connectionTree';

/** The connection tree, the saved profiles, their catalogs, user management and Atlas. */
export function connectionRouters(
  deps: Pick<
    RouterDependencies,
    | 'runtime'
    | 'secretsFallback'
    | 'catalogModel'
    | 'operationsModel'
    | 'operationLogsModel'
    | 'uiStateModel'
    | 'dialogGrants'
  >,
  { providerOf, pinsModel }: SharedDeps
) {
  const { runtime, operationsModel, operationLogsModel, dialogGrants } = deps;
  const { connectionService, catalogService, features, profileService } = runtime;
  return {
    connectionTree: createConnectionTreeRouter({
      // A SQL or Redis root shows connected while its generation is open.
      sqlOpenIds: () => runtime.engineConnections.flatMap((connections) => connections.openIds()),
      connectionService,
      catalogService,
      schemaService: runtime.schemaService,
      features,
      providerOf,
      operationsModel,
      operationLogsModel,
      catalog: deps.catalogModel,
      dialogGrants,
      connectionPool: runtime.connectionPool,
      sessionPasswords: profileService,
      oidc: {
        signIns: runtime.oidcSignIns,
        disconnect: (connectionId) => profileService.disconnect(connectionId)
      }
    }),
    providerProfiles: createProviderProfilesRouter({
      profileService,
      connectionService,
      operationsModel,
      tunnels: runtime.sshTunnelManager,
      dialogGrants,
      // Connect for a SQL root: one client of the engine, opened and given back.
      connectSql: createSqlConnect(runtime),
      // Connect for a Redis root: a PING on the browse connection.
      connectRedis: createRedisConnect(runtime),
      // Each test writes one `connection.test` row.
      attempts: runtime.connectionAttempts,
      storesPasswords: () => deps.secretsFallback.storesPasswords()
    }),
    providerCatalog: createProviderCatalogRouter({
      providerOf,
      profiles: () => profileService.list(),
      attempts: runtime.connectionAttempts,
      catalogSecrets: profileSecretsOf({ connectionService, profileService }),
      connectionService,
      catalogModel: deps.catalogModel,
      catalogService,
      pinsModel,
      postgresqlCatalog: runtime.postgresqlCatalog,
      postgresqlCache: runtime.postgresqlCatalogCache,
      clickhouseCatalog: runtime.clickhouseCatalog,
      clickhouseCache: runtime.clickhouseCatalogCache,
      sqliteCatalog: runtime.sqliteCatalog,
      sqliteCache: runtime.sqliteCatalogCache,
      redisCache: runtime.redisCatalogCache,
      // The palette's read hides the system objects a profile's tree hides.
      providerTree: (id) => deps.uiStateModel.getProviderState(id).tree,
      // A profile's own database shows whatever its tree filter hides.
      databaseOf: (id) => profileService.databaseOf(id),
      ...(runtime.redisCatalog ? { redisCatalog: runtime.redisCatalog } : {})
    }),
    users: createUsersRouter({
      connectionService,
      features,
      providerOf,
      operationsModel,
      operationLogsModel
    }),
    atlas: createAtlasRouter({ connectionService, features, providerOf })
  };
}
