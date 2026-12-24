/**
 * Redis's runtime: its connections, the console's executor, the database list and the Cluster
 * Monitor, built once by `createProviderRuntime`.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { broadcastEvent } from '../../platform/eventBus';
import type { RedisRunDeps } from '../command/redisCommandAdapter';
import type { EngineBase, EngineCoordinator, EngineRuntime } from '../engineRuntime';
import type { ProviderProfilesService } from '../profile/providerProfilesService';
import type { ProviderRegistry, REDIS_PROVIDER } from '../providerRegistry';
import type { RuntimeModels } from '../runtimeModels';
import { forgetTypedPassword } from '../sql/profile/sqlTypedPassword';
import type { RedisCatalogCache } from './catalog/redisCatalogCache';
import { RedisCatalog } from './catalog/redisCatalogService';
import type { RedisPinsRepository } from './catalog/redisPinsRepository';
import { REDIS_IDLE_MS, REDIS_KILL_TIMEOUT_MS, RedisConnections } from './client/redisConnections';
import { redisMonitoringFeature } from './monitor/redisMonitoring';
import { createRedisExecutor } from './run/redisExecutor';
import { RedisServerCommandsCache } from './run/redisServerCommands';

/** What the routes and MCP read of Redis. */
export interface RedisServices {
  /** The Redis connections of each profile generation. */
  readonly redisConnections: RedisConnections;
  /** The Redis catalog reads; absent in a build with no Redis catalog. */
  readonly redisCatalog?: RedisCatalog;
  readonly redisPins: RedisPinsRepository;
  /** The Redis database cache, for the AI Access picker's rows. */
  readonly redisCatalogCache: RedisCatalogCache;
}

export interface RedisRuntimeDeps {
  readonly connections: RedisConnections;
  readonly profiles: Pick<
    ProviderProfilesService,
    'redisTarget' | 'redisProfileOf' | 'redisRunProfile' | 'redisRunProfileForRefusal'
  >;
  readonly coordinator: EngineCoordinator;
  readonly registry: ProviderRegistry;
  readonly models: Pick<
    RuntimeModels,
    'writeReceipts' | 'workspaceModel' | 'providerProfilesModel' | 'redisCatalogCache' | 'redisPins'
  >;
}

export interface RedisRuntime extends EngineRuntime<typeof REDIS_PROVIDER> {
  readonly services: RedisServices;
  /** Redis's row of the command provider table. */
  readonly commandTable: RedisRunDeps;
}

/** Redis's connections: a lease is a new connection. */
export function createRedisConnections(base: EngineBase): RedisConnections {
  return new RedisConnections(
    base.tunnels,
    base.onStatus,
    REDIS_IDLE_MS,
    REDIS_KILL_TIMEOUT_MS,
    base.attempts
  );
}

export function createRedisRuntime(deps: RedisRuntimeDeps): RedisRuntime {
  const { connections, profiles, models, coordinator } = deps;
  return {
    providerId: REDIS_PROVIDER_ID,
    connections,
    services: {
      redisConnections: connections,
      // The databases on the browse connection; none in a build with no Redis.
      ...(deps.registry.hasFeature(REDIS_PROVIDER_ID, 'catalog')
        ? {
            redisCatalog: new RedisCatalog({
              connections,
              targetOf: (connectionId) => profiles.redisTarget(connectionId),
              profileOf: (connectionId) => profiles.redisProfileOf(connectionId),
              forgetPassword: forgetTypedPassword,
              cache: models.redisCatalogCache,
              broadcast: broadcastEvent
            })
          }
        : {}),
      redisPins: models.redisPins,
      redisCatalogCache: models.redisCatalogCache
    },
    commandTable: {
      profile: (id) => profiles.redisRunProfile(id),
      profileForRefusal: (id) => profiles.redisRunProfileForRefusal(id),
      run: (input) => coordinator.run(input),
      receiptOf: (operationId) => models.writeReceipts.get(operationId),
      // A write's review reads the keys only the server can check.
      read: (profile, request, signal) => connections.read(profile.target, request, signal)
    },
    registerExecutors: (registrar) => registerRedisExecutor(registrar, deps),
    closeSteps: [{ name: 'the Redis connections', close: () => connections.closeAll() }],
    monitoring: () =>
      redisMonitoringFeature({
        connections,
        targetOf: (connectionId) => profiles.redisTarget(connectionId),
        runProfileOf: (connectionId) => profiles.redisRunProfile(connectionId)
      })
  };
}

/**
 * The console's runs. The server's own commands are read once a profile revision on the browse
 * connection, which needs no permit.
 */
function registerRedisExecutor(coordinator: EngineCoordinator, deps: RedisRuntimeDeps): void {
  const { connections, profiles, models } = deps;
  const serverCommands = new RedisServerCommandsCache(async (connectionId) => {
    const target = await profiles.redisTarget(connectionId);
    const [reply] = await connections.read(target, { database: 0, commands: [['COMMAND']] });
    if (!reply) throw new Error('The server sent no reply to COMMAND.');
    return reply;
  });
  coordinator.register(
    createRedisExecutor({
      connections,
      serverCommands: (connectionId, revision) => serverCommands.of(connectionId, revision),
      tabResults: models.workspaceModel.redisTabRuns,
      // A console write's receipts and its recheck before the send.
      writeReceipts: models.writeReceipts,
      currentRevision: (connectionId) => models.providerProfilesModel.redisRevision(connectionId)
    })
  );
}
