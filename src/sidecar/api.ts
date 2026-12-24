/**
 * The tRPC router of the sidecar, composed from one group of routers per domain. Each group lives
 * beside its routers, names the dependencies it takes, and gives each router its own.
 */
import { connectionRouters } from './connections/connectionRouters';
import { transferRouters } from './dataTransfer/transferRouters';
import { ProviderPinsModel } from './providers/catalog/providerPinsModel';
import { providerQueryRouters, queryRouters } from './query/queryRouters';
import type { RouterDependencies, SharedDeps } from './routerDependencies';
import { sidebarRouters } from './sidebar/sidebarRouters';
import { systemRouters } from './system/systemRouters';
import { router } from './trpc';
import { workspaceRouters } from './workspace/workspaceRouters';

export const getRouter = (deps: RouterDependencies) => {
  const shared = sharedOf(deps);
  return router({
    ...connectionRouters(deps, shared),
    ...queryRouters(deps, shared),
    ...providerQueryRouters(deps, shared),
    ...transferRouters(deps, shared),
    ...sidebarRouters(deps, shared),
    ...workspaceRouters(deps),
    ...systemRouters(deps, shared)
  });
};

function sharedOf(
  deps: Pick<RouterDependencies, 'runtime' | 'pinnedCollectionsModel' | 'sidebarTreeModel'>
): SharedDeps {
  const { runtime } = deps;
  const { profileService } = runtime;
  const viewOf = (connectionId: string) => profileService.get(connectionId).catch(() => undefined);
  return {
    providerOf: (connectionId) => profileService.providerOf(connectionId),
    sqlProfileOf: async (connectionId) => {
      const view = await viewOf(connectionId);
      return view?.providerId === 'postgresql' ||
        view?.providerId === 'clickhouse' ||
        view?.providerId === 'sqlite'
        ? { name: view.name, configRevision: view.configRevision }
        : undefined;
    },
    redisProfileOf: async (connectionId) => {
      const view = await viewOf(connectionId);
      return view?.providerId === 'redis'
        ? { name: view.name, configRevision: view.configRevision }
        : undefined;
    },
    pinsModel: new ProviderPinsModel(
      deps.pinnedCollectionsModel,
      deps.sidebarTreeModel,
      runtime.postgresqlPins,
      Date.now,
      runtime.clickhousePins,
      runtime.sqlitePins,
      runtime.redisPins
    )
  };
}
