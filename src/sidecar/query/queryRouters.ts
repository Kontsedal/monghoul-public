/** The query tabs of every engine, their grid edits, and the approval of an assistant's query. */
import { createProviderApprovalsRouter } from '../providers/assistant/providerApprovals';
import type { ProviderRuntime } from '../providers/providerRuntime';
import { createRedisInspectorRouter } from '../providers/redis/inspector/redisInspector';
import type { RouterDependencies, SharedDeps } from '../routerDependencies';
import type { WorkspaceModel } from '../workspace/workspaceModel';
import { createProviderActionsRouter } from './actions/providerActions';
import {
  createProviderMutationsRouter,
  type ProviderMutationsDeps
} from './actions/providerMutations';
import { createTabsRouter } from './mongodbTabs';
import { createProviderTabsRouter } from './providerTabs/providerTabs';
import { createRedisBulkRouter } from './redisTabs/redisBulkRouter';
import { createRedisTabsRouter } from './redisTabs/redisTabs';

/** MongoDB's query tab, and the approval of an assistant's query on any engine. */
export function queryRouters(
  deps: Pick<
    RouterDependencies,
    | 'runtime'
    | 'workspaceModel'
    | 'operationsModel'
    | 'operationLogsModel'
    | 'favoriteQueriesModel'
    | 'mcpSettings'
  >,
  { providerOf }: SharedDeps
) {
  const { runtime, workspaceModel } = deps;
  return {
    tab: createTabsRouter({
      workspaceModel,
      connectionService: runtime.connectionService,
      features: runtime.features,
      providerOf,
      operationsModel: deps.operationsModel,
      operationLogsModel: deps.operationLogsModel,
      queryRunCoordinator: runtime.queryRunCoordinator,
      approvalBroker: runtime.approvalBroker,
      favoriteQueriesModel: deps.favoriteQueriesModel,
      connectionPool: runtime.connectionPool
    }),
    providerApprovals: createProviderApprovalsRouter({
      workspaceModel,
      connectionService: runtime.connectionService,
      queryRunCoordinator: runtime.queryRunCoordinator,
      approvalBroker: runtime.approvalBroker,
      // The run of an approved SQL draft: the runtime's one SQL table.
      sqlProviders: runtime.sqlProviders,
      // The run of an approved Redis console.
      commandProviders: runtime.commandProviders,
      mcpScope: () => deps.mcpSettings.get().scope
    })
  };
}

/** The SQL and Redis tabs: their runs, writes, grid edits and the Redis key inspector. */
export function providerQueryRouters(
  deps: Pick<
    RouterDependencies,
    'runtime' | 'workspaceModel' | 'operationsModel' | 'operationLogsModel' | 'favoriteQueriesModel'
  >,
  { providerOf, pinsModel }: SharedDeps
) {
  const { runtime, workspaceModel } = deps;
  const coordinator = runtime.queryRunCoordinator;
  return {
    providerTabs: createProviderTabsRouter({
      workspaceModel,
      providerOf,
      sqlProviders: runtime.sqlProviders,
      stopRun: (operationId) => coordinator.stop(operationId),
      writeRunning: (tabId) => coordinator.writeRunning(tabId),
      writeReviews: runtime.writeReviews,
      approvalBroker: runtime.approvalBroker
    }),
    // The tree's Drop and Clear All Rows of a SQL object: the drafts' review tokens.
    providerActions: createProviderActionsRouter({
      workspaceModel,
      providerOf,
      sqlProviders: runtime.sqlProviders,
      writeReviews: runtime.writeReviews,
      // A table dialog's Stop (`stopDesign`), also while the route plans the design.
      stopRun: (operationId) => coordinator.stop(operationId),
      earlyStops: coordinator.earlyStops
    }),
    // The grid mutation routes of a SQL draft.
    providerMutations: createProviderMutationsRouter(
      gridEditsOf(runtime, workspaceModel, providerOf)
    ),
    // The Redis key inspector's read: a key's facts and a page of its value.
    redisInspector: createRedisInspectorRouter({
      providerOf,
      // The inspector's edits: the profile's access mode.
      writeOf: async (id) => {
        const { config } = await runtime.profileService.redisProfileOf(id);
        return config.accessMode === 'read-only' ? 'read-only' : 'allowed';
      },
      pinsModel,
      ...(runtime.redisCatalog ? { redisCatalog: runtime.redisCatalog } : {})
    }),
    // The Redis tab: the key browser and the console.
    redisTabs: createRedisTabsRouter({
      workspaceModel,
      providerOf,
      commandProviders: runtime.commandProviders,
      stopRun: (operationId) => coordinator.stop(operationId),
      approvalBroker: runtime.approvalBroker,
      // A console that opens a favorite.
      favoriteQueriesModel: deps.favoriteQueriesModel,
      // A console write's review: the tokens SQL's drafts use, and the tab's write.
      writeReviews: runtime.writeReviews,
      writeRunning: (tabId) => coordinator.writeRunning(tabId)
    }),
    // Key browser bulk Delete and Set TTL, and pattern delete with a count first; each asks.
    redisBulk: createRedisBulkRouter({
      workspaceModel,
      operationsModel: deps.operationsModel,
      operationLogsModel: deps.operationLogsModel,
      connections: runtime.redisConnections,
      writeReviews: runtime.writeReviews,
      runProfile: (id) => runtime.profileService.redisRunProfile(id)
    })
  };
}

type GridApply = NonNullable<ProviderMutationsDeps['apply']>;

/** The grid edits of each SQL engine: its snapshots, its claim store and its apply. */
function gridEditsOf(
  runtime: ProviderRuntime,
  workspaceModel: WorkspaceModel,
  providerOf: SharedDeps['providerOf']
): ProviderMutationsDeps {
  const { profileService } = runtime;
  return {
    workspaceModel,
    providerOf,
    edits: runtime.postgresqlEditSnapshots,
    currentRevision: (id) => runtime.postgresqlRevision(id),
    clickhouse: {
      edits: runtime.clickhouseEditSnapshots,
      currentRevision: (id) => runtime.clickhouseRevision(id),
      mutations: runtime.clickhouseMutations,
      apply: gridApplyOf(runtime, (id) => profileService.clickhouseRunProfile(id))
    },
    sqlite: {
      edits: runtime.sqliteEditSnapshots,
      currentRevision: (id) => runtime.sqliteRevision(id),
      mutations: runtime.sqliteMutations,
      apply: gridApplyOf(runtime, (id) => profileService.sqliteRunProfile(id))
    },
    // A grid batch waits while the tab's transaction is open.
    sessions: runtime.postgresqlSessionControl,
    mutations: runtime.postgresqlMutations,
    apply: gridApplyOf(runtime, (id) => profileService.postgresqlRunProfile(id))
  };
}

/** A SQL engine's grid apply: the review's protection, the run profile and the coordinator. */
function gridApplyOf(
  runtime: ProviderRuntime,
  runProfile: (
    connectionId: string
  ) => Promise<
    Awaited<ReturnType<GridApply['profile']>> & { name: string; writeProtection: boolean }
  >
): GridApply {
  return {
    protectionOf: async (id) => {
      const profile = await runProfile(id);
      return { name: profile.name, writeProtected: profile.writeProtection };
    },
    profile: (id) => runProfile(id),
    run: (input) => runtime.queryRunCoordinator.run(input),
    receiptOf: (operationId) => runtime.writeReceipts.get(operationId)
  };
}
