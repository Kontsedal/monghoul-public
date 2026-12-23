import { mock } from 'bun:test';
import { Client as MCPClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getRouter } from '@sidecar/api';
import { ConnectionsModel } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { DatabaseMapModel } from '@sidecar/databaseMap/databaseMapModel';
import { DatabaseMapRepository } from '@sidecar/databaseMap/databaseMapRepository';
import { clickhouseMapOf } from '@sidecar/databaseMap/sql/clickhouseMapProvider';
import { postgresqlMapOf } from '@sidecar/databaseMap/sql/postgresqlMapProvider';
import { sqliteMapOf } from '@sidecar/databaseMap/sql/sqliteMapProvider';
import { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { MCPActivityModel } from '@sidecar/mcp/activity/mcpActivityModel';
import { MCPActivityRepository } from '@sidecar/mcp/activity/mcpActivityRepository';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import type { MCPServerState } from '@sidecar/mcp/transport/mcpHttpHost';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { DialogGrants, type GrantPurpose } from '@sidecar/platform/dialogGrants';
import { createSecretsProvider } from '@sidecar/platform/secrets/secrets';
import { ensureDefaultWorkspace } from '@sidecar/platform/storage/defaultWorkspace';
import { KVRepository } from '@sidecar/platform/storage/repositories/kvRepository';
import * as schema from '@sidecar/platform/storage/schema';
import { planSecretsMigration } from '@sidecar/platform/storage/secretsMigration';
import { OidcStoredSignIns } from '@sidecar/providers/mongodb/auth/oidc/oidcStoredSignIns';
import { MongoCatalogModel } from '@sidecar/providers/mongodb/catalog/mongoCatalogModel';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import { PostgresqlPinsRepository } from '@sidecar/providers/postgresql/contract/postgresqlPinsRepository';
import { createProviderProfilesModel } from '@sidecar/providers/profile/profileCodecs';
import { createSecretsFallback } from '@sidecar/providers/profile/secretsFallback';
import {
  createProviderRuntime,
  type RuntimeDependencies
} from '@sidecar/providers/providerRuntime';
import { createRunAuthorizer } from '@sidecar/providers/run/runAuthorization';
import { sqlCatalogModels } from '@sidecar/providers/sql/catalog/sqlCatalogModels';
import { createWriteReceipts } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { FavoriteQueriesModel } from '@sidecar/sidebar/favoriteQueriesModel';
import { FavoriteQueriesRepository } from '@sidecar/sidebar/favoriteQueriesRepository';
import { PinnedCollectionsModel } from '@sidecar/sidebar/pinnedCollectionsModel';
import { PinnedCollectionsRepository } from '@sidecar/sidebar/pinnedCollectionsRepository';
import { SidebarTreeModel } from '@sidecar/sidebar/sidebarTreeModel';
import { SidebarTreeRepository } from '@sidecar/sidebar/sidebarTreeRepository';
import { SnippetsModel } from '@sidecar/sidebar/snippetsModel';
import { SnippetsRepository } from '@sidecar/sidebar/snippetsRepository';
import type { ReleasesReader } from '@sidecar/system/releaseNotes';
import type { ImageFetcher } from '@sidecar/system/remoteImages';
import { ThemesModel } from '@sidecar/themes/themesModel';
import { ThemesRepository } from '@sidecar/themes/themesRepository';
import { createCallerFactory } from '@sidecar/trpc';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { nanoid } from 'nanoid';
import { cleanupTestDatabase, createTestDatabase, openTestDatabase } from './database';
import { testKeyInfo } from './secrets';

/**
 * Create a fully-wired test application with its own isolated DB.
 * Returns a tRPC caller for integration testing via the router layer.
 *
 * @param testName - Unique name used for the temp DB file (supports parallel runs)
 */
export async function createTestApp(
  testName: string,
  opts: {
    storePath?: string;
    /** SQL adapters the runtime's table adds: the test SQL provider. */
    sqlAdapters?: RuntimeDependencies['sqlAdapters'];
    /** Command adapters the runtime's command table adds. */
    commandAdapters?: RuntimeDependencies['commandAdapters'];
    /** No root key: the `legacy` state of a device with no credential store. */
    noKey?: boolean;
    /** The release notes reader; with none, the route answers null, as with no network. */
    readReleases?: ReleasesReader;
    /** The remote image reader; with none, every image is refused, as with no network. */
    fetchImage?: ImageFetcher;
    /**
     * Checks each assistant run and review claim against the AI Access settings, as `app.ts`
     * does. Off by default: MCP starts off in a test app, and most suites run with it off.
     */
    authorizeRuns?: boolean;
  } = {}
) {
  // `storePath`: an existing store, such as one the v1 upgrade made. It keeps
  // its own workspace; the app reads it as it is.
  const {
    db,
    sqlite,
    path: dbPath
  } = opts.storePath ? openTestDatabase(opts.storePath) : createTestDatabase(testName);

  // The default workspace. A new store gets it from the app's own writer, so the panel, its name
  // `Panel 1` and the active panel are what a fresh install has. An existing store keeps
  // its own workspace, and its first panel is the default one.
  let defaultPanelId = 'default-panel';

  if (opts.storePath) {
    const first = sqlite.query('SELECT id FROM panels ORDER BY created_at LIMIT 1').get() as {
      id: string;
    } | null;
    defaultPanelId = first?.id ?? defaultPanelId;
  } else {
    const created = ensureDefaultWorkspace(sqlite);
    if (created === null) throw new Error('the test database already had a workspace');
    defaultPanelId = created;
  }

  // Repositories
  const uiStateRepo = new UIStateRepository(db);
  // A root key, so the integration suites exercise the shipped envelope rather than the legacy
  // fallback. Without one, every test database would sit in the pre-1.12.0 state forever.
  const getSecrets = createSecretsProvider({
    getDeviceId: () => uiStateRepo.ensureDeviceId(),
    getStoredFingerprint: () => uiStateRepo.getSecretKeyId(),
    keyInfo: opts.noKey ? { key: null, source: 'none', fingerprint: null } : testKeyInfo()
  });
  const connectionsRepo = new ConnectionsRepository(db, getSecrets);
  const workspaceRepo = new WorkspaceRepository(db);
  const favoriteQueriesRepo = new FavoriteQueriesRepository(db);
  const pinnedCollectionsRepo = new PinnedCollectionsRepository(db);
  const operationLogsRepo = new OperationLogsRepository(db);
  const themesRepo = new ThemesRepository(db);
  const mcpSettingsRepo = new MCPSettingsRepository(db, getSecrets);
  const mcpActivityRepo = new MCPActivityRepository(db);
  const sidebarTreeRepo = new SidebarTreeRepository(db);
  const snippetsRepo = new SnippetsRepository(db);
  const kvRepo = new KVRepository(db);

  // Models
  const operationsModel = new OperationsModel();
  // As `app.ts` builds it: a tab close stops the tab's runs.
  const workspaceModel = new WorkspaceModel(workspaceRepo, operationsModel);
  const connectionsModel = new ConnectionsModel(connectionsRepo);
  const catalogModel = new MongoCatalogModel(new MongoCatalogRepository(db));
  const pinnedCollectionsModel = new PinnedCollectionsModel(pinnedCollectionsRepo);
  const uiStateModel = new UIStateModel(uiStateRepo);
  const operationLogsModel = new OperationLogsModel(operationLogsRepo, uiStateModel);
  const themesModel = new ThemesModel(themesRepo, uiStateModel);
  const sidebarTreeModel = new SidebarTreeModel(sidebarTreeRepo);
  const favoriteQueriesModel = new FavoriteQueriesModel(favoriteQueriesRepo, sidebarTreeModel);
  const snippetsModel = new SnippetsModel(snippetsRepo);
  const databaseMapModel = new DatabaseMapModel({
    repository: new DatabaseMapRepository(db),
    kv: kvRepo,
    operationsModel,
    catalogModel,
    refreshCollections: (connection, dbName) =>
      runtime.catalogService.refreshCollections(connection, dbName),
    favoriteQueriesModel,
    operationLogsModel
  });
  const mcpSettingsManager = new MCPSettingsManager(mcpSettingsRepo);
  await mcpSettingsManager.init();
  // One instance for both graphs, exactly as `app.ts` wires it.
  const mcpActivityModel = new MCPActivityModel(mcpActivityRepo, mcpSettingsManager);

  const postgresqlPins = new PostgresqlPinsRepository(db);

  const onMCPSettingsChange = mock(() => {});
  /** What the MCP host would report; `undefined` derives it from the port and `enabled`. */
  const mcpServer: { state: MCPServerState | undefined } = { state: undefined };

  /**
   * What `cleanup()` closes, in order: the MCP clients and servers `connectMCP` made, then the
   * runtime. Without the runtime's dispose every pooled MongoClient a test opens stays open for
   * the life of the runner.
   */
  const cleanupFns: Array<() => Promise<void>> = [];

  // One runtime for this app's tRPC router and its MCP clients, as `app.ts` builds it.
  const runtime = createProviderRuntime(
    {
      connectionsModel,
      catalogModel,
      providerProfilesModel: createProviderProfilesModel(connectionsRepo, db, getSecrets),
      ...sqlCatalogModels(db),
      postgresqlPins,
      writeReceipts: createWriteReceipts(db),
      workspaceModel,
      operationsModel,
      operationLogsModel,
      sidebarTreeModel,
      uiStateModel,
      // As `app.ts` builds it: an OIDC sign-in is kept in this app's store between starts.
      oidcStoredSignIns: new OidcStoredSignIns({ db, getSecrets })
    },
    {
      ...(opts.sqlAdapters ? { sqlAdapters: opts.sqlAdapters } : {}),
      ...(opts.commandAdapters ? { commandAdapters: opts.commandAdapters } : {}),
      ...(opts.authorizeRuns
        ? { authorizeRun: createRunAuthorizer(() => mcpSettingsManager.runAccess()) }
        : {})
    }
  );

  // Build tRPC router (same factory the real app uses)
  // The session's dialog grants: `grant` issues one, as the host route does.
  const dialogGrants = new DialogGrants();
  // One PostgreSQL map provider for the router and the MCP server, as `app.ts` builds it.
  const postgresqlMap = postgresqlMapOf({
    catalog: runtime.postgresqlCatalog,
    databaseMapModel,
    operations: operationsModel
  });
  const clickhouseMap = clickhouseMapOf({
    catalog: runtime.clickhouseCatalog,
    databaseMapModel,
    operations: operationsModel
  });
  const sqliteMap = sqliteMapOf({
    catalog: runtime.sqliteMapReader,
    databaseMapModel,
    operations: operationsModel
  });
  const appRouter = getRouter({
    runtime,
    dialogGrants,
    getSecrets,
    getSecretsMigratedAt: () => uiStateRepo.getSecretsMigratedAt(),
    // The same live count production uses, over the harness's own database.
    getUnreadableSecrets: async () =>
      planSecretsMigration(sqlite, await getSecrets()).result.unreadable,
    getPendingSecrets: async () => {
      const { result } = planSecretsMigration(sqlite, await getSecrets());
      return result.secrets + result.uris;
    },
    secretsFallback: createSecretsFallback({
      getSecrets,
      kv: kvRepo,
      sqlite: () => sqlite,
      hold: (held) => runtime.profileService.holdTypedPassword(held)
    }),
    readReleases: opts.readReleases ?? (async () => null),
    fetchImage: opts.fetchImage ?? (async () => ({ error: 'No network in the test app.' })),
    workspaceModel,
    catalogModel,
    operationsModel,
    pinnedCollectionsModel,
    favoriteQueriesModel,
    sidebarTreeModel,
    uiStateModel,
    operationLogsModel,
    themesModel,
    databaseMapModel,
    mcpSettings: mcpSettingsManager,
    mcpActivityModel,
    getMCPUrl: () => '',
    getMCPPort: () => null,
    getMCPServerState: () => mcpServer.state,
    onMCPSettingsChange,
    kvRepo,
    snippetsModel,
    ...(postgresqlMap ? { postgresqlMap } : {}),
    ...(clickhouseMap ? { clickhouseMap } : {}),
    ...(sqliteMap ? { sqliteMap } : {})
  });

  // Create tRPC caller for testing
  const createCaller = createCallerFactory(appRouter);
  const caller = createCaller({});

  /**
   * A real MCP client over an in-memory transport, wired to the SAME models and services this
   * app's tRPC caller uses — the way `initializeMCPDeps()` wires the real one, so a tool that
   * writes through the assistant is visible to `caller` and the other way round.
   *
   * Both transports share the one runtime, in production and here.
   *
   * Only the essential tools are live on a fresh connection; the rest are lazily enabled. Pass
   * `enableAll: false` to test that gate itself — the default loads everything. `sessionId` names
   * the session the tools see, as the HTTP transport does; the in-memory one names none.
   */
  async function connectMCP(options?: {
    enableAll?: boolean;
    sessionId?: string;
  }): Promise<MCPClient> {
    const services = runtime;
    const deps: MCPDependencies = {
      mcpSettings: mcpSettingsManager,
      mcpActivityModel,
      connectionService: services.connectionService,
      profileService: services.profileService,
      catalogService: services.catalogService,
      catalogModel,
      features: services.features,
      exportService: services.exportService,
      queryRunCoordinator: services.queryRunCoordinator,
      operationResults: services.operationResults,
      approvalBroker: services.approvalBroker,
      workspaceModel,
      operationsModel,
      gridDrafts: services.gridDrafts,
      pinnedCollectionsModel,
      postgresqlPins: services.postgresqlPins,
      postgresqlCatalog: services.postgresqlCatalog,
      clickhouseCatalog: services.clickhouseCatalog,
      sqliteCatalog: services.sqliteCatalog,
      ...(services.redisCatalog ? { redisCatalog: services.redisCatalog } : {}),
      // The runtime's one SQL table, as the app's MCP has it.
      sqlProviders: services.sqlProviders,
      commandProviders: services.commandProviders,
      favoriteQueriesModel,
      uiStateModel,
      operationLogsModel,
      themesModel,
      sidebarTreeModel,
      databaseMapModel,
      ...(postgresqlMap ? { postgresqlMap } : {}),
      ...(clickhouseMap ? { clickhouseMap } : {}),
      ...(sqliteMap ? { sqliteMap } : {})
    };

    const server = createMCPServer(deps);
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    if (options?.sessionId !== undefined) serverTransport.sessionId = options.sessionId;
    const client = new MCPClient({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    if (options?.enableAll !== false) {
      await client.callTool({ name: 'enable_tools', arguments: { categories: ['*'] } });
    }
    cleanupFns.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  return {
    caller,
    /** The app's tRPC router, for checks that read its procedure list. */
    router: appRouter,
    /** The workspace repository, for reads and writes the renderer's routes do not offer. */
    workspaceRepo,
    /** The runtime's command provider table. */
    commandProviders: runtime.commandProviders,
    connectMCP,
    /**
     * Every registered profile decoded, secrets included, with no database tree, in the sidebar's
     * order. The renderer reads only the routes that hold no secret, so a test that checks a stored
     * secret reads here.
     */
    profiles: async () => await connectionsRepo.getAll(),
    /** The app's one provider runtime. */
    runtime,
    /**
     * The models `initializeMCPDeps()` reaches for, exposed so a test can build an
     * `MCPDependencies` of its own — `transport.integration.test.ts` drives `handleMCPRequest` directly and
     * needs the dependency set without the client that `connectMCP` wraps around it.
     */
    mcpModels: {
      mcpSettings: mcpSettingsManager,
      mcpActivityModel,
      connectionsModel,
      catalogModel,
      workspaceModel,
      operationsModel,
      operationLogsModel,
      pinnedCollectionsModel,
      favoriteQueriesModel,
      uiStateModel,
      themesModel,
      sidebarTreeModel,
      databaseMapModel
    },
    /** The app's secrets, so a test can seed an envelope as the row codec would. */
    getSecrets,
    db,
    sqlite,
    dbPath,
    defaultPanelId,
    onMCPSettingsChange,
    mcpServer,
    operationsModel,
    /**
     * Exposed because retention runs inside the log owner's `finish` (`operationLogsModel.owner`),
     * so a test that seeds rows with a direct SQLite insert bypasses the very thing it means to
     * exercise (`routers/operations/operationLogsRetention.integration.test.ts`). The router has no "create a log"
     * procedure: production writes go through the owner, so the model is the narrowest seam that
     * still runs the real write path.
     */
    operationLogsModel,
    /** A grant for `path`, as the host's dialog would get one. */
    grant: (path: string, purpose: GrantPurpose) => dialogGrants.issue(path, purpose),
    dialogGrants,
    /**
     * Async since the cleanup callbacks close network resources. Callers that already do
     * `afterEach(() => app.cleanup())` await it for free — the arrow returns the promise.
     */
    cleanup: async () => {
      // The runtime's dispose below stops the broker's timers; clearing it first drops what an
      // unfinished case left pending.
      runtime.approvalBroker.clearForTests();
      for (const fn of cleanupFns) {
        await fn().catch(() => {});
      }
      await runtime.dispose();
      try {
        sqlite.close();
      } catch {}
      cleanupTestDatabase(dbPath);
    }
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;

/**
 * Helper: insert a connection row directly into the DB for test setup.
 */
export function seedConnection(
  app: TestApp,
  overrides: Partial<schema.NewConnection> & { name: string; uri: string }
) {
  const now = new Date();
  const id = overrides.id || nanoid();
  app.db
    .insert(schema.connections)
    .values({ id, createdAt: now, updatedAt: now, ...overrides })
    .run();
  return id;
}
