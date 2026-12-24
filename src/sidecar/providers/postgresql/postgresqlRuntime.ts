/**
 * PostgreSQL's runtime: its connections, executors, catalog, grid edits, transactions, table
 * transfers and Cluster Monitor, built once by `createProviderRuntime`.
 */
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import { broadcastEvent } from '../../platform/eventBus';
import { CatalogTokens } from '../catalog/catalogTokens';
import type { EngineBase, EngineCoordinator, EngineRuntime } from '../engineRuntime';
import type { ProviderProfilesService } from '../profile/providerProfilesService';
import type { POSTGRESQL_PROVIDER } from '../providerRegistry';
import type { RuntimeModels } from '../runtimeModels';
import { forgetTypedPassword, passwordRefusalOf } from '../sql/profile/sqlTypedPassword';
import { sqlWriteEffects } from '../sql/writes/sqlWriteEffects';
import { PostgresqlCatalog } from './catalog/postgresqlCatalog';
import {
  clearLibpqEnvironment,
  METADATA_IDLE_MS,
  PostgresqlContexts
} from './client/postgresqlContexts';
import { PostgresqlLeases } from './client/postgresqlLeases';
import { PostgresqlServerVersions } from './client/postgresqlServerVersion';
import type { PostgresqlCatalogCache } from './contract/postgresqlCatalogCache';
import type { PostgresqlPinsRepository } from './contract/postgresqlPinsRepository';
import type { PostgresqlAdapterParts } from './contract/postgresqlSqlAdapter';
import { postgresqlMonitoringFeature } from './monitor/postgresqlMonitoring';
import { registerPostgresqlExecutors } from './run/postgresqlExecutors';
import { PostgresqlParameterTypes } from './run/postgresqlParameterTypes';
import { PostgresqlReads } from './run/postgresqlReads';
import { postgresqlRunDepsOf } from './run/postgresqlRunDeps';
import {
  type PostgresqlSessionControl,
  postgresqlSessionControl
} from './sessions/postgresqlSessionControl';
import { PostgresqlSessions } from './sessions/postgresqlSessions';
import { analyzePostgresqlSql, selectPostgresqlStatement } from './statements/postgresqlAnalysis';
import { destructiveReasons } from './statements/postgresqlClassify';
import {
  createPostgresqlImportExecutor,
  PostgresqlImportBatches
} from './transfer/postgresqlImportExecutor';
import { postgresqlTableReader } from './transfer/postgresqlTableExport';
import { postgresqlTableWriter } from './transfer/postgresqlTableImport';
import { PostgresqlEditSnapshots } from './writes/postgresqlEditSnapshots';
import { createPostgresqlMutationExecutor } from './writes/postgresqlMutationExecutor';
import { PostgresqlMutations } from './writes/postgresqlMutations';
import { PostgresqlWrites } from './writes/postgresqlWrites';

/** What the routes and MCP read of PostgreSQL. */
export interface PostgresqlServices {
  /** The PostgreSQL connections of each profile generation. */
  readonly postgresqlContexts: PostgresqlContexts;
  /** The leases of PostgreSQL user queries: permits, data clients, control clients. */
  readonly postgresqlLeases: PostgresqlLeases;
  /** The read executor of PostgreSQL user queries. */
  readonly postgresqlReads: PostgresqlReads;
  /** The write executor of PostgreSQL user statements. */
  readonly postgresqlWrites: PostgresqlWrites;
  /** The tabs' open transactions. */
  readonly postgresqlSessions: PostgresqlSessions;
  /** What the routes do with a tab's transaction. */
  readonly postgresqlSessionControl: PostgresqlSessionControl;
  readonly postgresqlCatalog: PostgresqlCatalog;
  /** The PostgreSQL catalog cache, for its local reads. */
  readonly postgresqlCatalogCache: PostgresqlCatalogCache;
  /** The PostgreSQL pin rows, for the pin writer and the sidebar. */
  readonly postgresqlPins: PostgresqlPinsRepository;
  /** The parser's analysis of SQL source; it never connects. */
  readonly postgresqlAnalysis: {
    analyze: typeof analyzePostgresqlSql;
    /** The statement a run takes: `providerTabs.execute` reads it through here. */
    select: typeof selectPostgresqlStatement;
    /** Why a write needs the user's review. */
    reasons: typeof destructiveReasons;
  };
  /** The edit snapshots of SQL results: session-only. */
  readonly postgresqlEditSnapshots: PostgresqlEditSnapshots;
  /** The grid mutations of SQL drafts. */
  readonly postgresqlMutations: PostgresqlMutations;
  /** A PostgreSQL profile's configuration revision now, or null for none. */
  postgresqlRevision(connectionId: string): number | null;
}

export interface PostgresqlRuntimeDeps {
  readonly contexts: PostgresqlContexts;
  readonly profiles: Pick<
    ProviderProfilesService,
    'postgresqlTarget' | 'postgresqlRevision' | 'postgresqlRunProfile'
  >;
  readonly coordinator: EngineCoordinator;
  readonly models: Pick<
    RuntimeModels,
    | 'writeReceipts'
    | 'workspaceModel'
    | 'operationLogsModel'
    | 'operationsModel'
    | 'providerProfilesModel'
    | 'postgresqlCatalogCache'
    | 'postgresqlPins'
    | 'descriptions'
  >;
}

export interface PostgresqlRuntime extends EngineRuntime<typeof POSTGRESQL_PROVIDER> {
  readonly services: PostgresqlServices;
  /** PostgreSQL's row of the SQL provider table. */
  readonly sqlTable: PostgresqlAdapterParts;
}

/** PostgreSQL's connections. No PostgreSQL setting comes from the sidecar's environment. */
export function createPostgresqlConnections(base: EngineBase): PostgresqlContexts {
  clearLibpqEnvironment();
  const contexts = new PostgresqlContexts(
    base.tunnels,
    base.onStatus,
    METADATA_IDLE_MS,
    base.attempts
  );
  // Every open asks again for a typed password the server refused.
  contexts.onPasswordRefusal(passwordRefusalOf(forgetTypedPassword));
  return contexts;
}

/** The parts the runtime builds once, which the executors, the routes and the table share. */
interface PostgresqlParts {
  readonly leases: PostgresqlLeases;
  readonly edits: PostgresqlEditSnapshots;
  readonly reads: PostgresqlReads;
  readonly writes: PostgresqlWrites;
  readonly sessions: PostgresqlSessions;
  readonly sessionControl: PostgresqlSessionControl;
  readonly catalog: PostgresqlCatalog;
  readonly mutations: PostgresqlMutations;
  readonly importBatches: PostgresqlImportBatches;
  /** What a committed or unknown write changes: a SQL write's and a grid batch's. */
  readonly afterWrite: ReturnType<typeof sqlWriteEffects>;
  readonly currentRevision: (connectionId: string) => number | null;
}

export function createPostgresqlRuntime(deps: PostgresqlRuntimeDeps): PostgresqlRuntime {
  const { contexts, profiles } = deps;
  const parts = postgresqlParts(deps);
  return {
    providerId: POSTGRESQL_PROVIDER_ID,
    connections: contexts,
    services: postgresqlServices(deps, parts),
    sqlTable: postgresqlSqlTable(deps, parts),
    registerExecutors: (coordinator) => registerExecutors(coordinator, deps, parts),
    // The open transactions roll back first, never commit; the queued leases go next; the
    // contexts' close then ends the idle clients.
    closeSteps: [
      { name: 'the PostgreSQL sessions', close: () => parts.sessions.closeAll() },
      { name: 'the PostgreSQL leases', close: async () => parts.leases.closeAll() },
      { name: 'the PostgreSQL contexts', close: () => contexts.closeAll() }
    ],
    pendingGridChanges: (tabId) => parts.mutations.pendingCount(tabId),
    // A closed tab's open transaction rolls back.
    forgetTab: (tabId) => {
      void parts.sessions.forgetTab(tabId);
    },
    transfer: () => ({
      reader: postgresqlTableReader({
        leases: parts.leases,
        contexts,
        targetOf: (connectionId) => profiles.postgresqlTarget(connectionId)
      }),
      writer: postgresqlTableWriter({
        contexts,
        targetOf: (connectionId) => profiles.postgresqlTarget(connectionId),
        batches: parts.importBatches,
        run: (input) => deps.coordinator.run(input),
        afterWrite: parts.afterWrite
      })
    }),
    // The monitor reads on the metadata clients.
    monitoring: () =>
      postgresqlMonitoringFeature({
        contexts,
        targetOf: (connectionId) => profiles.postgresqlTarget(connectionId),
        runProfileOf: (connectionId) => profiles.postgresqlRunProfile(connectionId)
      })
  };
}

function postgresqlParts(deps: PostgresqlRuntimeDeps): PostgresqlParts {
  const { contexts, profiles, models } = deps;
  const currentRevision = (connectionId: string) =>
    models.providerProfilesModel.postgresqlRevision(connectionId);
  // A run's data clients share its generation's tunnel; a closed generation ends them.
  const leases = new PostgresqlLeases(contexts);
  const edits = new PostgresqlEditSnapshots();
  // A tab's open transaction: a pinned lease that a generation close, a tab close and the
  // shutdown roll back.
  const sessions = new PostgresqlSessions({
    acquire: (target, database, signal) => leases.acquire(target, database, signal),
    // A transaction that ends with no COMMIT rolls back its receipt.
    settleRolledBack: (operationId) => {
      models.writeReceipts.settle(operationId, 'rolled-back');
    },
    onChanged: (tabId, snapshot) =>
      broadcastEvent({ type: 'providerSession:changed', payload: { tabId, snapshot } })
  });
  contexts.onGenerationClose((connectionId) => {
    void sessions.closeConnection(connectionId);
  });
  const afterWrite = sqlWriteEffects({
    listing: 'postgresql',
    cache: models.postgresqlCatalogCache,
    broadcast: broadcastEvent,
    edits,
    ...(models.descriptions ? { descriptions: models.descriptions } : {})
  });
  // The catalog lists on the profile's generation; the target is the saved profile's.
  const catalog = new PostgresqlCatalog({
    contexts,
    targetOf: (connectionId) => profiles.postgresqlTarget(connectionId),
    revisionOf: (connectionId) => profiles.postgresqlRevision(connectionId),
    tokens: new CatalogTokens(),
    cache: models.postgresqlCatalogCache,
    operationsModel: models.operationsModel,
    broadcast: broadcastEvent,
    ...(models.descriptions ? { descriptions: models.descriptions } : {})
  });
  return {
    leases,
    edits,
    reads: new PostgresqlReads(leases, undefined, edits),
    writes: new PostgresqlWrites(leases),
    sessions,
    sessionControl: postgresqlSessionControl({
      sessions,
      writeReceipts: models.writeReceipts,
      currentRevision,
      afterWrite
    }),
    catalog,
    mutations: new PostgresqlMutations({
      snapshots: edits,
      fingerprint: (connectionId, database, relationOid, signal) =>
        catalog.editFingerprint(connectionId, database, relationOid, signal)
    }),
    importBatches: new PostgresqlImportBatches(),
    afterWrite,
    currentRevision
  };
}

function postgresqlServices(
  deps: PostgresqlRuntimeDeps,
  parts: PostgresqlParts
): PostgresqlServices {
  return {
    postgresqlContexts: deps.contexts,
    postgresqlLeases: parts.leases,
    postgresqlReads: parts.reads,
    postgresqlWrites: parts.writes,
    postgresqlSessions: parts.sessions,
    postgresqlSessionControl: parts.sessionControl,
    postgresqlCatalog: parts.catalog,
    postgresqlCatalogCache: deps.models.postgresqlCatalogCache,
    postgresqlPins: deps.models.postgresqlPins,
    postgresqlAnalysis: {
      analyze: analyzePostgresqlSql,
      select: selectPostgresqlStatement,
      reasons: destructiveReasons
    },
    postgresqlEditSnapshots: parts.edits,
    postgresqlMutations: parts.mutations,
    postgresqlRevision: parts.currentRevision
  };
}

function postgresqlSqlTable(
  deps: PostgresqlRuntimeDeps,
  parts: PostgresqlParts
): PostgresqlAdapterParts {
  const { contexts, profiles } = deps;
  return {
    run: postgresqlRunDepsOf({
      profileService: profiles,
      queryRunCoordinator: deps.coordinator,
      writeReceipts: deps.models.writeReceipts,
      postgresqlSessionControl: parts.sessionControl
    }),
    catalog: parts.catalog,
    analysis: { analyze: analyzePostgresqlSql },
    parameterTypes: new PostgresqlParameterTypes({
      contexts,
      targetOf: (connectionId) => profiles.postgresqlTarget(connectionId),
      revisionOf: (connectionId) => profiles.postgresqlRevision(connectionId)
    }),
    // The server's version for the Explain menu.
    serverVersions: new PostgresqlServerVersions({
      contexts,
      targetOf: (connectionId) => profiles.postgresqlTarget(connectionId)
    })
  };
}

/** A statement's and a script's run, a grid batch's apply and an import's batches. */
function registerExecutors(
  coordinator: EngineCoordinator,
  deps: PostgresqlRuntimeDeps,
  parts: PostgresqlParts
): void {
  const { models } = deps;
  registerPostgresqlExecutors({
    coordinator,
    leases: parts.leases,
    reads: parts.reads,
    writes: parts.writes,
    writeReceipts: models.writeReceipts,
    edits: parts.edits,
    tabResults: models.workspaceModel.providerTabRuns,
    operationLogsModel: models.operationLogsModel,
    currentRevision: parts.currentRevision,
    afterWrite: parts.afterWrite,
    sessions: parts.sessions
  });
  coordinator.register(
    createPostgresqlMutationExecutor({
      writes: parts.writes,
      writeReceipts: models.writeReceipts,
      mutations: parts.mutations,
      snapshots: parts.edits,
      currentRevision: parts.currentRevision,
      afterWrite: parts.afterWrite,
      broadcast: broadcastEvent
    })
  );
  coordinator.register(
    createPostgresqlImportExecutor({
      writes: parts.writes,
      writeReceipts: models.writeReceipts,
      batches: parts.importBatches,
      currentRevision: parts.currentRevision
    })
  );
}
