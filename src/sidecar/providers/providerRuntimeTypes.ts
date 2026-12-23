/**
 * The types of the provider runtime (`providerRuntime.ts`): the dependencies a caller passes and
 * what it answers. `providerRuntime.ts` exports them again.
 */

import type {
  ExportService,
  GenerateService,
  ImportService,
  QueryResultExportService
} from '../dataTransfer';
import type { ApprovalBroker } from '../mcp/approval/approvalContract';
import type { SqlMonitoringFeature } from '../monitoring/sqlMonitoringFeature';
import type { ConnectionAttemptLog } from '../operations/connectionAttempts';
import type { SSHTunnelService } from '../platform/sshTunnelService';
import type { ProviderCatalogService } from './catalog/providerCatalogService';
import type { ClickhouseServices } from './clickhouse/clickhouseRuntime';
import type { CommandProviderAdapter, CommandProviders } from './command/commandProviders';
import type { EngineConnections } from './engineRuntime';
import type { AtlasCredentialStore } from './mongodb/atlas/atlasCredentialStore';
import type { OidcSignIns } from './mongodb/auth/oidc/oidcSignIns';
import type { ConnectionService } from './mongodb/catalog/connectionService';
import type { AdminClients } from './mongodb/client/adminClients';
import type { ConnectionPool } from './mongodb/client/connectionPool';
import type { MongoClientFactory } from './mongodb/client/mongoClientFactory';
import type { MonitoringClientPool } from './mongodb/client/monitoringClientPool';
import type { MongoFeatures } from './mongodb/mongodbFeatures';
import type { SchemaService } from './mongodb/schema/schemaService';
import type { StatsService } from './mongodb/schema/statsService';
import type { UsersService } from './mongodb/users/usersService';
import type { PostgresqlServices } from './postgresql/postgresqlRuntime';
import type { ProviderProfilesService } from './profile/providerProfilesService';
import type { RedisServices } from './redis/redisRuntime';
import type { OperationResults } from './run/operationResults';
import type { QueryRunCoordinator } from './run/queryRunCoordinator';
import type { RunAuthorizer } from './run/runAuthorization';
import type { RuntimeModels } from './runtimeModels';
import type { SqlProviderAdapter, SqlProviders } from './sql/run/sqlProviders';
import type { SqlTableReader } from './sql/transfer/sqlTableReader';
import type { SqlTableWriter } from './sql/transfer/sqlTableWriter';
import type { SqliteServices } from './sqlite/sqliteRuntime';
import type { ProviderWriteReceiptsModel } from './writes/providerWriteReceiptsModel';
import type { WriteReviews } from './writes/writeReviews';

/** What the runtime's services need besides the models. */
export interface RuntimeDependencies {
  /**
   * The coordinator's check of an MCP run against the current AI Access settings. Absent in tests that build a runtime with no MCP settings: every run is allowed.
   */
  authorizeRun?: RunAuthorizer;
  /**
   * SQL adapters a test adds to the table (the test SQL provider), built from the runtime's
   * coordinator and models, which its executor and its results use.
   */
  sqlAdapters?: (parts: {
    queryRunCoordinator: QueryRunCoordinator;
    models: RuntimeModels;
  }) => readonly SqlProviderAdapter[];
  /**
   * Command adapters a test adds to the command table (the key-value test engine), built from the
   * runtime's coordinator and models, as `sqlAdapters`.
   */
  commandAdapters?: (parts: {
    queryRunCoordinator: QueryRunCoordinator;
    models: RuntimeModels;
  }) => readonly CommandProviderAdapter[];
}

/**
 * The one provider runtime of the process: the shared owners, MongoDB's services, and what each
 * other engine's runtime gives the routes and MCP.
 */
export interface ProviderRuntime
  extends PostgresqlServices,
    ClickhouseServices,
    SqliteServices,
    RedisServices {
  /** The one owner of profile writes for both transports. */
  readonly profileService: ProviderProfilesService;
  readonly sshTunnelManager: SSHTunnelService;
  /** The recorder of connection tests and attempts over the one log owner. */
  readonly connectionAttempts: ConnectionAttemptLog;
  /** The connections of each engine other than MongoDB, in registration order. */
  readonly engineConnections: readonly EngineConnections[];
  /** The table readers of the SQL engines this build registers, for an export. */
  readonly sqlTableReaders: readonly SqlTableReader[];
  /** The table writers of the SQL engines this build registers, for an import. */
  readonly sqlTableWriters: readonly SqlTableWriter[];
  /** The durable receipts of SQL and Redis writes and their commit outcomes. */
  readonly writeReceipts: ProviderWriteReceiptsModel;
  /** The single-use review tokens of SQL and Redis writes. */
  readonly writeReviews: WriteReviews;
  /** A tab's pending grid changes, in the store of its engine; the others hold 0. */
  readonly gridDrafts: { pendingCount(tabId: string): number };
  readonly clientFactory: MongoClientFactory;
  readonly connectionPool: ConnectionPool;
  /** The one MONGODB-OIDC token store: every MongoDB client of the process asks it. */
  readonly oidcSignIns: OidcSignIns;
  readonly monitoringClientPool: MonitoringClientPool;
  readonly atlasCredentialStore: AtlasCredentialStore;
  readonly usersService: UsersService;
  readonly connectionService: ConnectionService;
  /** The owner of every catalog refresh. */
  readonly catalogService: ProviderCatalogService;
  /** The admin client role: one client per caller, closed with its generation. */
  readonly adminClients: AdminClients;
  /** The MongoDB native features, by name. */
  readonly features: MongoFeatures;
  readonly schemaService: SchemaService;
  readonly statsService: StatsService;
  /** The one owner of query runs: tab.execute and MCP query_execute. */
  readonly queryRunCoordinator: QueryRunCoordinator;
  /**
   * The SQL engines of this runtime, one table for the tab routes, MCP's `query_execute` and the
   * approval claim.
   */
  readonly sqlProviders: SqlProviders;
  /** The command engines of this runtime, one table for the tab routes and MCP. */
  readonly commandProviders: CommandProviders;
  /** The Cluster Monitor of each engine other than MongoDB, by provider ID. */
  readonly sqlMonitoring: Readonly<Record<string, SqlMonitoringFeature>>;
  /** An operation's own result, by its ID: `result_get` and the bounded wait read it. */
  readonly operationResults: OperationResults;
  /**
   * The one approval broker of both transports: an assistant's request waits here
   * for the user. The workspace model's tab close and a profile delete settle its requests.
   */
  readonly approvalBroker: ApprovalBroker;
  readonly exportService: ExportService;
  readonly importService: ImportService;
  readonly generateService: GenerateService;
  readonly queryResultExportService: QueryResultExportService;
  /**
   * Closes MongoDB's clients, then each engine's, then the SSH tunnels and the OIDC sign-ins. The
   * clients go before the tunnels they talk through. A second call returns the first call's promise.
   */
  dispose(): Promise<void>;
}
