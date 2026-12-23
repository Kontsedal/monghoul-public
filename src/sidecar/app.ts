import './platform/dnsSetup';
import { randomBytes } from 'node:crypto';
import { nanoid } from 'nanoid';
import { getRouter } from './api';
import { ConnectionsModel } from './connections/connectionsModel';
import { ConnectionsRepository } from './connections/connectionsRepository';
import { DatabaseMapModel } from './databaseMap/databaseMapModel';
import { DatabaseMapRepository } from './databaseMap/databaseMapRepository';
import { clickhouseMapOf } from './databaseMap/sql/clickhouseMapProvider';
import { postgresqlMapOf } from './databaseMap/sql/postgresqlMapProvider';
import { sqliteMapOf } from './databaseMap/sql/sqliteMapProvider';
import { MCPSettingsManager } from './mcp/access/mcpSettings';
import { MCPSettingsRepository } from './mcp/access/mcpSettingsRepository';
// Deep imports: the `./mcp` barrel would load the MCP SDK at boot.
import { MCPActivityModel } from './mcp/activity/mcpActivityModel';
import { MCPActivityRepository } from './mcp/activity/mcpActivityRepository';
import type { MCPDependencies } from './mcp/mcpServer';
import { MCPHttpHost } from './mcp/transport/mcpHttpHost';
import { LogChanges } from './operations/logChanges';
import { OperationLogsModel } from './operations/operationLogsModel';
import { OperationLogsRepository } from './operations/operationLogsRepository';
import { OperationsModel } from './operations/operationsModel';
import { recoverInterruptedWork } from './operations/restartRecovery';
import { DialogGrants } from './platform/dialogGrants';
import { DisposalStack } from './platform/disposalStack';
import { broadcastEvent } from './platform/eventBus';
import { reportStartupFailed, serverReadyLine } from './platform/hostLines';
import { type HostRoutes, handleHostRoute } from './platform/hostRoutes';
import { shutdownTimeoutMs, watchHost } from './platform/hostWatch';
import { createHttpServer } from './platform/httpServer';
import { distributionChannel } from './platform/installKind';
import { flushLoggerAndExit, logger } from './platform/logger';
import { appPaths, ensureAppDirectories } from './platform/paths';
import { initSecretKey } from './platform/secrets/secretKey';
import { createSecretsProvider, type SecretsProvider } from './platform/secrets/secrets';
import { AppDatabase } from './platform/storage/database';
import { KVRepository } from './platform/storage/repositories';
import {
  migrateSecrets,
  planSecretsMigration,
  sweepPlan
} from './platform/storage/secretsMigration';
import { markStoreServed } from './platform/storage/storeStartup';
import { setBundlePath } from './platform/workerPaths';
import { OidcStoredSignIns } from './providers/mongodb/auth/oidc/oidcStoredSignIns';
import { MongoCatalogModel } from './providers/mongodb/catalog/mongoCatalogModel';
import { MongoCatalogRepository } from './providers/mongodb/catalog/mongoCatalogRepository';
import {
  stopWarmScriptWorker,
  warmScriptWorkers
} from './providers/mongodb/script/worker/scriptHost';
import { PostgresqlPinsRepository } from './providers/postgresql/contract/postgresqlPinsRepository';
import { createProviderProfilesModel } from './providers/profile/profileCodecs';
import { createSecretsFallback } from './providers/profile/secretsFallback';
import { createProviderRuntime, type ProviderRuntime } from './providers/providerRuntime';
import { createRunAuthorizer } from './providers/run/runAuthorization';
import { sqlCatalogModels } from './providers/sql/catalog/sqlCatalogModels';
import { createWriteReceipts } from './providers/writes/providerWriteReceiptsModel';
import { startEventLoopStallWatch, stopEventLoopStallWatch } from './query/eventLoopStall';
import { FavoriteQueriesModel } from './sidebar/favoriteQueriesModel';
import { FavoriteQueriesRepository } from './sidebar/favoriteQueriesRepository';
import { PinnedCollectionsModel } from './sidebar/pinnedCollectionsModel';
import { PinnedCollectionsRepository } from './sidebar/pinnedCollectionsRepository';
import { SidebarTreeModel } from './sidebar/sidebarTreeModel';
import { SidebarTreeRepository } from './sidebar/sidebarTreeRepository';
import { SnippetsModel } from './sidebar/snippetsModel';
import { SnippetsRepository } from './sidebar/snippetsRepository';
import { createReleasesReader } from './system/releaseNotes';
import { createImageFetcher } from './system/remoteImages';
import { durationBucket, TelemetryEvents, TelemetryService } from './telemetry';
import { ThemesModel } from './themes/themesModel';
import { ThemesRepository } from './themes/themesRepository';
import { UIStateModel } from './workspace/uiState/uiStateModel';
import { UIStateRepository } from './workspace/uiState/uiStateRepository';
import { WorkspaceModel } from './workspace/workspaceModel';
import { WorkspaceRepository } from './workspace/workspaceRepository';

// Injected by build-server.ts; undefined in dev, which reads process.env.
declare const __MIXPANEL_TOKEN__: string;

// The worker bundle path: Bun.main is right on every platform, compiled or not.
setBundlePath(Bun.main);

/**
 * What the sidecar closes at shutdown. Each start-up step pushes the close of what it built, so a
 * shutdown, or a start-up that fails, closes exactly what was built, in reverse.
 */
const disposals = new DisposalStack();

/** A start-up step that found the shutdown begun: the shutdown ends the process. */
class StartupStopped extends Error {}

/** The models and repositories both transports read. */
interface AppModels {
  connectionsRepo: ConnectionsRepository;
  uiStateRepo: UIStateRepository;
  kvRepo: KVRepository;
  mcpSettingsRepo: MCPSettingsRepository;
  mcpActivityRepo: MCPActivityRepository;
  operationsModel: OperationsModel;
  workspaceModel: WorkspaceModel;
  uiStateModel: UIStateModel;
  operationLogsModel: OperationLogsModel;
  connectionsModel: ConnectionsModel;
  catalogModel: MongoCatalogModel;
  pinnedCollectionsModel: PinnedCollectionsModel;
  sidebarTreeModel: SidebarTreeModel;
  favoriteQueriesModel: FavoriteQueriesModel;
  themesModel: ThemesModel;
  snippetsModel: SnippetsModel;
}

/** The sidecar once it serves. */
interface Application {
  readonly port: number;
  readonly runtime: ProviderRuntime;
  readonly models: AppModels;
  readonly mcpHost: MCPHttpHost;
  readonly telemetry: TelemetryService;
}

/** Throws `StartupStopped` once the shutdown began, so no later step builds anything. */
function checkNotStopping(): void {
  if (disposals.closing) throw new StartupStopped('The sidecar is shutting down.');
}

/** The store, opened and migrated. It closes last. */
function openStore(): AppDatabase {
  const db = AppDatabase.getInstance();
  disposals.push({
    name: 'database',
    close: () => db.close(),
    closedLine: 'Database closed',
    failedLine: 'Error closing database'
  });
  return db;
}

/** The secrets provider, after the sweep that moves stored secrets onto the current key. */
async function openSecrets(db: AppDatabase, uiStateRepo: UIStateRepository) {
  // Early, so the key source and fingerprint are logged; `secretKeyEnv.ts` scrubbed the env at
  // import.
  const secretKey = initSecretKey();
  const getSecrets = createSecretsProvider({
    getDeviceId: () => uiStateRepo.ensureDeviceId(),
    getStoredFingerprint: () => uiStateRepo.getSecretKeyId(),
    keyInfo: secretKey
  });
  // Sweep secrets before MCP settings read the token; one transaction, a failure is logged.
  const secretsContext = await getSecrets();
  const plan = sweepPlan(secretsContext.state, secretsContext.fingerprint);
  if (plan.sweep) {
    try {
      migrateSecrets(db.getSqlite(), secretsContext, plan.stampWith);
    } catch (err) {
      logger.error({ err }, 'Secrets sweep failed; the database is unchanged');
    }
  } else {
    // Re-encrypting under a mismatched key would strand secrets if the database moved back.
    logger.warn(
      { state: secretsContext.state, source: secretsContext.source },
      secretsContext.canWriteSecrets
        ? 'Some stored secrets were written under a different key and cannot be read; they are left untouched, and new ones are saved under the current key'
        : 'Stored secrets cannot be read this launch, and will not be rewritten'
    );
  }
  return getSecrets;
}

/** The repositories and models, after what a crash left is settled. */
async function buildModels(
  db: AppDatabase,
  uiStateRepo: UIStateRepository,
  getSecrets: SecretsProvider
): Promise<AppModels> {
  const drizzle = db.getDb();
  const mcpActivityRepo = new MCPActivityRepository(drizzle);
  // A request a quit left `pending` can never settle; cleared before MCP starts.
  try {
    const expired = await mcpActivityRepo.expireStalePending();
    if (expired > 0) logger.info({ count: expired }, 'Settled stale pending MCP activity rows');
  } catch (err) {
    logger.warn({ err }, 'Failed to settle stale pending MCP activity rows');
  }
  // Before the workspace model, which takes it: closing a tab cancels the tab's operations.
  const operationsModel = new OperationsModel();
  const workspaceModel = new WorkspaceModel(new WorkspaceRepository(drizzle), operationsModel);
  const uiStateModel = new UIStateModel(uiStateRepo);
  const operationLogsModel = new OperationLogsModel(
    new OperationLogsRepository(drizzle),
    uiStateModel
  );
  // Before any new work marks a tab or begins a log row: what a crash left settles, in order.
  await recoverInterruptedWork({
    db: drizzle,
    workspaceModel,
    operationLogs: operationLogsModel.owner
  });
  const connectionsRepo = new ConnectionsRepository(drizzle, getSecrets);
  const sidebarTreeModel = new SidebarTreeModel(new SidebarTreeRepository(drizzle));
  // Each log write tells an open Logs window which rows changed.
  operationLogsModel.owner.watch(
    new LogChanges((operationIds) =>
      broadcastEvent({ type: 'operationLogs:changed', payload: { operationIds } })
    )
  );
  return {
    connectionsRepo,
    uiStateRepo,
    kvRepo: new KVRepository(drizzle),
    mcpSettingsRepo: new MCPSettingsRepository(drizzle, getSecrets),
    mcpActivityRepo,
    operationsModel,
    workspaceModel,
    uiStateModel,
    operationLogsModel,
    connectionsModel: new ConnectionsModel(connectionsRepo),
    // The one writer of the MongoDB catalog cache and the schema store.
    catalogModel: new MongoCatalogModel(new MongoCatalogRepository(drizzle)),
    pinnedCollectionsModel: new PinnedCollectionsModel(new PinnedCollectionsRepository(drizzle)),
    sidebarTreeModel,
    favoriteQueriesModel: new FavoriteQueriesModel(
      new FavoriteQueriesRepository(drizzle),
      sidebarTreeModel
    ),
    themesModel: new ThemesModel(new ThemesRepository(drizzle), uiStateModel),
    snippetsModel: new SnippetsModel(new SnippetsRepository(drizzle))
  };
}

/** Telemetry, whose shutdown flushes its pending events. */
async function startTelemetry(models: AppModels, version: string): Promise<TelemetryService> {
  // The device fingerprint is the telemetry identity; the random `deviceId` is its fallback.
  const { getDeviceFingerprint } = await import('./telemetry/deviceFingerprint');
  const { uiStateModel } = models;
  const channel = distributionChannel();
  const telemetry = new TelemetryService(
    {
      token:
        (typeof __MIXPANEL_TOKEN__ !== 'undefined' ? __MIXPANEL_TOKEN__ : undefined) ??
        process.env['MIXPANEL_TOKEN'] ??
        '',
      provider: 'mixpanel'
    },
    {
      getDeviceId: () => uiStateModel.getDeviceId().then((id) => id ?? ''),
      ensureDeviceId: () => uiStateModel.ensureDeviceId(),
      getFingerprint: () => getDeviceFingerprint(),
      isTelemetryEnabled: () => uiStateModel.isTelemetryEnabled(),
      setTelemetryEnabled: (enabled) => uiStateModel.setTelemetryEnabled(enabled),
      getAppVersion: () => version,
      getDistributionChannel: () => channel
    }
  );
  await telemetry.init();
  disposals.push({
    name: 'telemetry',
    close: () => telemetry.shutdown(),
    failedLine: 'Error shutting down telemetry'
  });
  return telemetry;
}

/** The one provider runtime for tRPC and MCP. */
function startRuntime(
  db: AppDatabase,
  models: AppModels,
  getSecrets: SecretsProvider,
  mcpSettings: MCPSettingsManager
): ProviderRuntime {
  const drizzle = db.getDb();
  const runtime = createProviderRuntime(
    {
      connectionsModel: models.connectionsModel,
      catalogModel: models.catalogModel,
      providerProfilesModel: createProviderProfilesModel(
        models.connectionsRepo,
        drizzle,
        getSecrets
      ),
      ...sqlCatalogModels(drizzle),
      postgresqlPins: new PostgresqlPinsRepository(drizzle),
      writeReceipts: createWriteReceipts(drizzle),
      workspaceModel: models.workspaceModel,
      operationsModel: models.operationsModel,
      operationLogsModel: models.operationLogsModel,
      sidebarTreeModel: models.sidebarTreeModel,
      uiStateModel: models.uiStateModel,
      oidcStoredSignIns: new OidcStoredSignIns({ db: drizzle, getSecrets })
    },
    {
      // Read per run: switching AI Access off or narrowing its scope stops the next MCP run.
      authorizeRun: createRunAuthorizer(() => mcpSettings.runAccess())
    }
  );
  // The runtime logs its own failures.
  disposals.push({
    name: 'provider runtime',
    close: () => runtime.dispose(),
    failedLine: 'Error disposing the provider runtime'
  });
  return runtime;
}

/** Starts the sidecar and returns it once it serves; `SERVER_READY` is its last start-up line. */
async function startApplication(): Promise<Application> {
  // Restrict the directories to 0700, whatever the log level made the logger do.
  ensureAppDirectories();
  const { APP_VERSION } = await import('./platform/version');
  logger.info({ version: APP_VERSION }, 'Starting Monghoul');
  logger.info({ path: appPaths.userData }, 'App data path');

  const db = openStore();
  const uiStateRepo = new UIStateRepository(db.getDb());
  const getSecrets = await openSecrets(db, uiStateRepo);
  checkNotStopping();
  const models = await buildModels(db, uiStateRepo, getSecrets);
  const mcpSettings = new MCPSettingsManager(models.mcpSettingsRepo);
  await mcpSettings.init();
  // After the settings manager, which it reads `activityArgsMode` off per write. One instance for
  // both transports: tRPC reads the trail, MCP writes it.
  const mcpActivityModel = new MCPActivityModel(models.mcpActivityRepo, mcpSettings);
  const telemetry = await startTelemetry(models, APP_VERSION);
  checkNotStopping();
  const runtime = startRuntime(db, models, getSecrets, mcpSettings);
  const mcpHost = new MCPHttpHost({
    settings: mcpSettings,
    operations: models.operationsModel,
    approvals: () => runtime.approvalBroker
  });
  const dialogGrants = new DialogGrants();
  const transports = buildTransports({
    db,
    models,
    runtime,
    getSecrets,
    mcpSettings,
    mcpActivityModel,
    mcpHost,
    telemetry,
    dialogGrants
  });

  // Before any route serves: marks that this store served the app. A failure stops startup.
  markStoreServed(db.getSqlite());
  checkNotStopping();
  // Before the server listens, so a stall during the first query is already measured.
  startEventLoopStallWatch();
  // Pushed here, so the shutdown runs them in the order the comments name.
  disposals.push({
    name: 'timers',
    close: () => stopEventLoopStallWatch(),
    failedLine: 'Error stopping the timers'
  });
  // The idle script workers; a running one ended with its operation.
  disposals.push({
    name: 'script workers',
    close: () => stopWarmScriptWorker(),
    failedLine: 'Error stopping the script workers'
  });
  disposals.push({
    name: 'operations',
    close: () => models.operationsModel.stopAll(),
    closedLine: 'All operations terminated',
    failedLine: 'Error stopping operations'
  });
  // Before the operations stop, since a missing end time reads as a crash.
  disposals.push({
    name: 'session record',
    close: () => models.uiStateModel.markSessionEnded(),
    failedLine: 'Could not close the session record'
  });
  disposals.push({
    name: 'MCP server',
    close: () => mcpHost.stop(),
    failedLine: 'Error stopping the MCP server'
  });
  const port = startHttpServer(transports, dialogGrants);

  // The UI waits on this line.
  console.log(serverReadyLine(port, transports.authToken, transports.hostSecret));
  logger.info({ port }, 'Monghoul server started successfully');
  // After the ready line, so the first script finds a worker and the start-up does not wait.
  warmScriptWorkers();

  // Everything past this point is off the renderer's critical path.
  mcpHost.setDependencies(transports.mcpDeps);
  logger.info('MCP dependencies initialized');
  // After SERVER_READY, so the renderer never waits for the MCP port.
  if (mcpSettings.get().enabled) await mcpHost.start();
  await recordLaunch(models.uiStateModel, telemetry, APP_VERSION);
  return { port, runtime, models, mcpHost, telemetry };
}

/** The tRPC router and the MCP dependencies, over one runtime and one Database Map model. */
function buildTransports(parts: {
  db: AppDatabase;
  models: AppModels;
  runtime: ProviderRuntime;
  getSecrets: SecretsProvider;
  mcpSettings: MCPSettingsManager;
  mcpActivityModel: MCPActivityModel;
  mcpHost: MCPHttpHost;
  telemetry: TelemetryService;
  dialogGrants: DialogGrants;
}) {
  const { db, models, runtime, getSecrets } = parts;
  const { operationsModel } = models;
  // One model for tRPC and MCP: a scan an assistant starts shows in the tab, and Stop reaches it.
  const databaseMapModel = new DatabaseMapModel({
    repository: new DatabaseMapRepository(db.getDb()),
    kv: models.kvRepo,
    operationsModel,
    catalogModel: models.catalogModel,
    refreshCollections: (connection, dbName) =>
      runtime.catalogService.refreshCollections(connection, dbName),
    favoriteQueriesModel: models.favoriteQueriesModel,
    operationLogsModel: models.operationLogsModel
  });
  // Each SQL engine's map provider: one for the tRPC routes and the MCP tools.
  const maps = {
    postgresqlMap: postgresqlMapOf({
      catalog: runtime.postgresqlCatalog,
      databaseMapModel,
      operations: operationsModel
    }),
    clickhouseMap: clickhouseMapOf({
      catalog: runtime.clickhouseCatalog,
      databaseMapModel,
      operations: operationsModel
    }),
    sqliteMap: sqliteMapOf({
      catalog: runtime.sqliteMapReader,
      databaseMapModel,
      operations: operationsModel
    })
  };
  const definedMaps = {
    ...(maps.postgresqlMap ? { postgresqlMap: maps.postgresqlMap } : {}),
    ...(maps.clickhouseMap ? { clickhouseMap: maps.clickhouseMap } : {}),
    ...(maps.sqliteMap ? { sqliteMap: maps.sqliteMap } : {})
  };
  const secretsFallback = createSecretsFallback({
    getSecrets,
    kv: models.kvRepo,
    sqlite: () => db.getSqlite(),
    hold: (held) => runtime.profileService.holdTypedPassword(held)
  });
  const router = getRouter({
    runtime,
    dialogGrants: parts.dialogGrants,
    getSecrets,
    getSecretsMigratedAt: () => models.uiStateRepo.getSecretsMigratedAt(),
    /** Counted on demand, so the drawer is right after a failed sweep or a replaced credential. */
    getUnreadableSecrets: async () =>
      planSecretsMigration(db.getSqlite(), await getSecrets()).result.unreadable,
    // What a sweep would still move onto the root key: a sweep that threw leaves these behind.
    getPendingSecrets: async () => {
      const { result } = planSecretsMigration(db.getSqlite(), await getSecrets());
      return result.secrets + result.uris;
    },
    secretsFallback,
    // A source run can point the read at a stand-in, as `csp:check` does. A release build cannot.
    readReleases: createReleasesReader({
      url:
        process.env.NODE_ENV === 'production'
          ? undefined
          : process.env['MONGHOUL_RELEASES_API'] || undefined
    }),
    fetchImage: createImageFetcher(),
    workspaceModel: models.workspaceModel,
    catalogModel: models.catalogModel,
    operationsModel,
    pinnedCollectionsModel: models.pinnedCollectionsModel,
    favoriteQueriesModel: models.favoriteQueriesModel,
    sidebarTreeModel: models.sidebarTreeModel,
    uiStateModel: models.uiStateModel,
    operationLogsModel: models.operationLogsModel,
    themesModel: models.themesModel,
    databaseMapModel,
    mcpSettings: parts.mcpSettings,
    mcpActivityModel: parts.mcpActivityModel,
    telemetry: parts.telemetry,
    getMCPUrl: () => parts.mcpHost.url() ?? '',
    getMCPPort: () => parts.mcpHost.port() ?? null,
    getMCPServerState: () => parts.mcpHost.state(),
    onMCPSettingsChange: () => parts.mcpHost.applySettings(),
    kvRepo: models.kvRepo,
    snippetsModel: models.snippetsModel,
    ...definedMaps
  });
  return {
    router,
    mcpDeps: mcpDependencies(parts, databaseMapModel, definedMaps),
    // Per-startup tRPC token, passed to the renderer via the host, so other local processes
    // cannot call it.
    authToken: nanoid(32),
    // The host routes' secret, kept by the host; the renderer never holds it.
    hostSecret: randomBytes(32).toString('base64url')
  };
}

/** What the MCP tools read: the same runtime, models and map providers as the routes. */
function mcpDependencies(
  parts: Pick<
    Parameters<typeof buildTransports>[0],
    'models' | 'runtime' | 'mcpSettings' | 'mcpActivityModel'
  >,
  databaseMapModel: DatabaseMapModel,
  maps: Pick<MCPDependencies, 'postgresqlMap' | 'clickhouseMap' | 'sqliteMap'>
): MCPDependencies {
  const { models, runtime } = parts;
  return {
    mcpSettings: parts.mcpSettings,
    mcpActivityModel: parts.mcpActivityModel,
    connectionService: runtime.connectionService,
    profileService: runtime.profileService,
    catalogService: runtime.catalogService,
    catalogModel: models.catalogModel,
    features: runtime.features,
    exportService: runtime.exportService,
    queryRunCoordinator: runtime.queryRunCoordinator,
    operationResults: runtime.operationResults,
    approvalBroker: runtime.approvalBroker,
    workspaceModel: models.workspaceModel,
    operationsModel: models.operationsModel,
    gridDrafts: runtime.gridDrafts,
    openSessions: runtime.postgresqlSessionControl,
    pinnedCollectionsModel: models.pinnedCollectionsModel,
    postgresqlPins: runtime.postgresqlPins,
    postgresqlCatalog: runtime.postgresqlCatalog,
    clickhouseCatalog: runtime.clickhouseCatalog,
    sqliteCatalog: runtime.sqliteCatalog,
    ...(runtime.redisCatalog ? { redisCatalog: runtime.redisCatalog } : {}),
    sqlProviders: runtime.sqlProviders,
    commandProviders: runtime.commandProviders,
    favoriteQueriesModel: models.favoriteQueriesModel,
    uiStateModel: models.uiStateModel,
    operationLogsModel: models.operationLogsModel,
    themesModel: models.themesModel,
    sidebarTreeModel: models.sidebarTreeModel,
    databaseMapModel,
    ...maps
  };
}

/** The HTTP server, which stops first at shutdown. Returns its port. */
function startHttpServer(
  transports: Pick<ReturnType<typeof buildTransports>, 'router' | 'authToken' | 'hostSecret'>,
  dialogGrants: DialogGrants
): number {
  const hostRoutes: HostRoutes = { secret: transports.hostSecret, grants: dialogGrants };
  const server = createHttpServer({
    authToken: transports.authToken,
    router: transports.router,
    hostRoute: (request) => handleHostRoute(request, hostRoutes)
  });
  disposals.push({
    name: 'HTTP server',
    close: () => server.stop(),
    closedLine: 'HTTP server stopped',
    failedLine: 'Error stopping the HTTP server'
  });
  const port = server.port ?? 0;
  logger.info({ port }, 'HTTP server started');
  return port;
}

/** The launch's telemetry, after the handshake; telemetry never fails a boot. */
async function recordLaunch(
  uiStateModel: UIStateModel,
  telemetry: TelemetryService,
  version: string
): Promise<void> {
  try {
    const launch = await uiStateModel.recordLaunch(version);
    telemetry.setLifecycle(launch.installedAt, launch.launchNumber);
    // An open previous record means it crashed.
    const previous = launch.previousSession;
    if (previous) {
      const clean = previous.endedAt !== null;
      telemetry.track(TelemetryEvents.APP_SHUTDOWN, {
        clean,
        session_version: previous.version ?? 'unknown',
        // Only a clean end has a duration.
        ...(clean && previous.endedAt
          ? {
              uptime_bucket: durationBucket(
                previous.endedAt.getTime() - previous.startedAt.getTime()
              )
            }
          : {})
      });
    }
    if (launch.isFirstRun) {
      telemetry.track(TelemetryEvents.APP_FIRST_RUN, { os: process.platform });
    } else if (launch.previousVersion && launch.previousVersion !== version) {
      // Only a version change counts.
      telemetry.track(TelemetryEvents.APP_UPDATED, {
        from_version: launch.previousVersion,
        to_version: version
      });
    }
  } catch (error) {
    logger.debug({ error }, 'Could not record the launch lifecycle');
  }
  telemetry.track(TelemetryEvents.APP_STARTED, { os: process.platform });
}

let shuttingDown = false;

async function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Graceful shutdown initiated');
  // Before the shell's own kill, so a cleanup that hangs still leaves this line in the log.
  const timeoutMs = shutdownTimeoutMs();
  const forceExitTimer = setTimeout(() => {
    logger.warn({ timeoutMs }, 'Shutdown timed out, forcing exit');
    flushLoggerAndExit(1);
  }, timeoutMs);
  if (forceExitTimer.unref) forceExitTimer.unref();
  // The HTTP and MCP servers, the session record, the operations, the timers, the runtime,
  // telemetry and the store: the reverse of the order start-up built them in.
  await disposals.dispose();
  logger.info('Shutdown complete');
  flushLoggerAndExit(0);
}

process.on('uncaughtException', (error) => {
  logger.fatal({ error }, 'Uncaught exception');
  flushLoggerAndExit(1);
});

// An unhandled rejection is usually a recoverable async hiccup, so log it and keep running.
process.on('unhandledRejection', (reason) => {
  logger.error({ error: reason }, 'Unhandled rejection (kept process alive)');
  try {
    const message = reason instanceof Error ? reason.message : String(reason);
    broadcastEvent({
      type: 'toast:show',
      payload: {
        message: `An unexpected background error occurred (the app is still running): ${message}`,
        level: 'error'
      }
    });
  } catch {
    // Never let toast broadcasting turn into a second unhandled rejection.
  }
});

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// A closed stdin (a real quit) or a dead parent ends the sidecar the graceful way.
watchHost((reason) => void gracefulShutdown(reason));

startApplication().catch(async (err) => {
  // A signal during start-up: the shutdown that began ends the process.
  if (err instanceof StartupStopped) return;
  // The host's line first, so the renderer shows the stop even without a log.
  reportStartupFailed(err, appPaths.userData);
  // `err`: pino serializes errors only under this key.
  logger.error({ err }, 'Failed to start application');
  // What start-up built closes, in reverse, before the exit.
  await disposals.dispose();
  flushLoggerAndExit(1);
});
