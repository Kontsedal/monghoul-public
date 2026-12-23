/**
 * ClickHouse's runtime: its connections, executors, catalog, grid edits, table transfers and
 * Cluster Monitor, built once by `createProviderRuntime`.
 */
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { broadcastEvent } from '../../platform/eventBus';
import { CatalogTokens } from '../catalog/catalogTokens';
import type {
  EngineBase,
  EngineCoordinator,
  EngineRuntime,
  EngineTransfer
} from '../engineRuntime';
import type { ProviderProfilesService } from '../profile/providerProfilesService';
import type { CLICKHOUSE_PROVIDER } from '../providerRegistry';
import type { RuntimeModels } from '../runtimeModels';
import { forgetTypedPassword, passwordRefusalOf } from '../sql/profile/sqlTypedPassword';
import { ClickhouseCatalog } from './catalog/clickhouseCatalog';
import type { ClickhouseCatalogCache } from './catalog/clickhouseCatalogCache';
import type { ClickhousePinsRepository } from './catalog/clickhousePinsRepository';
import { CLICKHOUSE_IDLE_MS, ClickhouseContexts } from './client/clickhouseContexts';
import { clickhouseMonitoringFeature } from './monitor/clickhouseMonitoring';
import { type ClickhouseExecutors, clickhouseExecutors } from './run/clickhouseExecutors';
import { ClickhouseRunInsights } from './run/clickhouseRunInsights';
import type { ClickhouseAdapterCatalog, ClickhouseRunDeps } from './run/clickhouseSqlAdapter';
import { clickhouseTableReader } from './transfer/clickhouseTableExport';
import { clickhouseTableWriter } from './transfer/clickhouseTableImport';
import type { ClickhouseEditSnapshots } from './writes/clickhouseEditSnapshots';
import type { ClickhouseMutations } from './writes/clickhouseMutations';

/** What the routes and MCP read of ClickHouse. */
export interface ClickhouseServices {
  /** The ClickHouse requests of each profile generation. */
  readonly clickhouseContexts: ClickhouseContexts;
  /** The ClickHouse catalog's listings and details, and its pins. */
  readonly clickhouseCatalog: ClickhouseCatalog;
  readonly clickhouseCatalogCache: ClickhouseCatalogCache;
  readonly clickhousePins: ClickhousePinsRepository;
  readonly clickhouseEditSnapshots: ClickhouseEditSnapshots;
  readonly clickhouseMutations: ClickhouseMutations;
  clickhouseRevision(connectionId: string): number | null;
}

export interface ClickhouseRuntimeDeps {
  readonly contexts: ClickhouseContexts;
  readonly profiles: Pick<
    ProviderProfilesService,
    'clickhouseTarget' | 'clickhouseRevision' | 'clickhouseRunProfile'
  >;
  readonly coordinator: EngineCoordinator;
  readonly models: Pick<
    RuntimeModels,
    | 'writeReceipts'
    | 'workspaceModel'
    | 'operationLogsModel'
    | 'operationsModel'
    | 'providerProfilesModel'
    | 'clickhouseCatalogCache'
    | 'clickhousePins'
    | 'descriptions'
  >;
}

export interface ClickhouseRuntime extends EngineRuntime<typeof CLICKHOUSE_PROVIDER> {
  readonly services: ClickhouseServices;
  /** ClickHouse's row of the SQL provider table. */
  readonly sqlTable: { catalog: ClickhouseAdapterCatalog; run: ClickhouseRunDeps };
}

/** ClickHouse's connections. A generation's first open is one log row, as on every engine. */
export function createClickhouseConnections(base: EngineBase): ClickhouseContexts {
  const contexts = new ClickhouseContexts(
    base.tunnels,
    base.onStatus,
    CLICKHOUSE_IDLE_MS,
    base.attempts
  );
  // Every open asks again for a typed password the server refused.
  contexts.onPasswordRefusal(passwordRefusalOf(forgetTypedPassword));
  return contexts;
}

export function createClickhouseRuntime(deps: ClickhouseRuntimeDeps): ClickhouseRuntime {
  const { contexts, profiles, models } = deps;
  const targetOf = (connectionId: string) => profiles.clickhouseTarget(connectionId);
  const currentRevision = (connectionId: string) =>
    models.providerProfilesModel.clickhouseRevision(connectionId);
  const executors = clickhouseExecutors({
    lease: (target, signal) => contexts.lease(target, signal),
    targetOf,
    writeReceipts: models.writeReceipts,
    tabResults: models.workspaceModel.providerTabRuns,
    operationLogsModel: models.operationLogsModel,
    cache: models.clickhouseCatalogCache,
    ...(models.descriptions ? { descriptions: models.descriptions } : {}),
    broadcast: broadcastEvent,
    currentRevision
  });
  // The catalog on the same tokens, cache rules and operations as PostgreSQL's.
  const catalog = new ClickhouseCatalog({
    contexts,
    targetOf,
    revisionOf: (connectionId) => profiles.clickhouseRevision(connectionId),
    tokens: new CatalogTokens(),
    cache: models.clickhouseCatalogCache,
    operationsModel: models.operationsModel,
    broadcast: broadcastEvent,
    ...(models.descriptions ? { descriptions: models.descriptions } : {})
  });
  return {
    providerId: CLICKHOUSE_PROVIDER_ID,
    connections: contexts,
    services: {
      clickhouseContexts: contexts,
      clickhouseCatalog: catalog,
      clickhouseCatalogCache: models.clickhouseCatalogCache,
      clickhousePins: models.clickhousePins,
      clickhouseEditSnapshots: executors.edits,
      clickhouseMutations: executors.mutations,
      clickhouseRevision: currentRevision
    },
    sqlTable: { catalog, run: clickhouseRunDeps(deps) },
    registerExecutors: (coordinator) => executors.register(coordinator),
    closeSteps: [{ name: 'the ClickHouse contexts', close: () => contexts.closeAll() }],
    pendingGridChanges: (tabId) => executors.mutations.pendingCount(tabId),
    transfer: () => clickhouseTransfer(deps, executors),
    // The monitor reads outside the query queue.
    monitoring: () =>
      clickhouseMonitoringFeature({
        contexts,
        targetOf,
        runProfileOf: (connectionId) => profiles.clickhouseRunProfile(connectionId)
      })
  };
}

/** The run of ClickHouse's SQL table row, with its query-log profile and Analyze probe. */
function clickhouseRunDeps(deps: ClickhouseRuntimeDeps): ClickhouseRunDeps {
  const { profiles, coordinator } = deps;
  // A run's profile from the query log and the EXPLAIN ANALYZE probe.
  const insights = new ClickhouseRunInsights({
    contexts: deps.contexts,
    targetOf: async (id) => (await profiles.clickhouseRunProfile(id)).target
  });
  return {
    profile: (id) => profiles.clickhouseRunProfile(id),
    run: (input) => coordinator.run(input),
    runScript: (input) => coordinator.run(input),
    receiptOf: (operationId) => deps.models.writeReceipts.get(operationId),
    // A finished run's profile from system.query_log.
    queryLogProfile: (input, signal) => insights.queryLogProfile(input, signal),
    // The EXPLAIN ANALYZE probe, for the Explain menu and Analyze's check.
    explainAnalyzeSupport: (connectionId, signal) =>
      insights.explainAnalyzeSupport(connectionId, signal)
  };
}

function clickhouseTransfer(
  deps: ClickhouseRuntimeDeps,
  executors: ClickhouseExecutors
): EngineTransfer {
  const { contexts, profiles } = deps;
  return {
    reader: clickhouseTableReader({
      contexts,
      targetOf: (connectionId) => profiles.clickhouseTarget(connectionId)
    }),
    writer: clickhouseTableWriter({
      contexts,
      targetOf: (connectionId) => profiles.clickhouseTarget(connectionId),
      batches: executors.importBatches,
      run: (input) => deps.coordinator.run(input),
      afterWrite: executors.afterWrite
    })
  };
}
