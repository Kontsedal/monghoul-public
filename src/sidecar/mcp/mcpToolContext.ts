/**
 * What the MCP server and its tool registrars are given. Its own module, so a
 * tool module reads these types without importing `mcpServer.ts`, which imports every tool
 * module: that pair would be a type-only import ring of every tool module.
 */

import type { DatabaseMapModel } from '../databaseMap/databaseMapModel';
import type { MapProvider } from '../databaseMap/mapProvider';
import type { ExportService } from '../dataTransfer/export/exportService';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import type { ProviderCatalogService } from '../providers/catalog/providerCatalogService';
import type { CommandProviders } from '../providers/command/commandProviders';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import type { MongoCatalogModel } from '../providers/mongodb/catalog/mongoCatalogModel';
import type { MongoFeatures } from '../providers/mongodb/mongodbFeatures';
import type { PostgresqlPinsRepository } from '../providers/postgresql/contract/postgresqlPinsRepository';
import type { ProviderProfilesService } from '../providers/profile/providerProfilesService';
import type { OperationResults } from '../providers/run/operationResults';
import type { QueryRunCoordinator } from '../providers/run/queryRunCoordinator';
import type { SqlProviders } from '../providers/sql/run/sqlProviders';
import type { FavoriteQueriesModel } from '../sidebar/favoriteQueriesModel';
import type { PinnedCollectionsModel } from '../sidebar/pinnedCollectionsModel';
import type { SidebarTreeModel } from '../sidebar/sidebarTreeModel';
import type { ThemesModel } from '../themes/themesModel';
import type { UIStateModel } from '../workspace/uiState/uiStateModel';
import type { WorkspaceModel } from '../workspace/workspaceModel';
import type { MCPScopeGuard } from './access/mcpScopeGuard';
import type { MCPSettingsManager } from './access/mcpSettings';
import type { MCPWriteProtectionGuard } from './access/mcpWriteProtectionGuard';
import type { MCPActivityModel } from './activity/mcpActivityModel';
import type { ApprovalBroker } from './approval/approvalContract';
import type { ApprovalGate } from './approval/approvalGate';
import type { McpClickhouseCatalog } from './tools/browsing/clickhouseBrowsing';
import type { McpPostgresqlCatalog } from './tools/browsing/postgresqlBrowsing';
import type { McpRedisCatalog } from './tools/browsing/redisBrowsing';
import type { McpSqliteCatalog } from './tools/browsing/sqliteBrowsing';

export interface MCPDependencies {
  mcpSettings: MCPSettingsManager;
  /** The audit trail. Same instance the tRPC router reads — see `app.ts`. */
  mcpActivityModel: MCPActivityModel;
  connectionService: ConnectionService;
  /** The one owner of profile writes; the same instance the tRPC router has. */
  profileService: ProviderProfilesService;
  catalogService: ProviderCatalogService;
  /** A written collection: the clone tools' targets turn stale. */
  catalogModel?: MongoCatalogModel;
  /** The MongoDB features; the same map the tRPC router has. */
  features: MongoFeatures;
  exportService: ExportService;

  /** The one owner of query runs; the same instance the tRPC router has. */
  queryRunCoordinator: QueryRunCoordinator;
  /** The result of an operation, by its ID; `result_get` reads it. */
  operationResults: OperationResults;
  /** The runtime's approval broker; the same instance the tRPC router has. */
  approvalBroker: ApprovalBroker;
  workspaceModel: WorkspaceModel;
  operationsModel: OperationsModel;
  pinnedCollectionsModel: PinnedCollectionsModel;
  /**
   * The PostgreSQL pin rows: `pin_list` and `pin_set` read and write them, and `pin_set`'s cap
   * counts them with MongoDB's.
   */
  postgresqlPins: PostgresqlPinsRepository;
  /**
   * The PostgreSQL catalog's listing and description, as the sidebar's routes use them. Absent in
   * a test that serves MongoDB only.
   */
  postgresqlCatalog?: McpPostgresqlCatalog;
  /**
   * The ClickHouse catalog's listing and description, as the sidebar's routes use them. Absent in
   * a test that serves no ClickHouse.
   */
  clickhouseCatalog?: McpClickhouseCatalog;
  /** The SQLite catalog's listing and description. Absent in a test with no SQLite. */
  sqliteCatalog?: McpSqliteCatalog;
  /** The Redis catalog's database list. Absent in a build or a test with no Redis. */
  redisCatalog?: McpRedisCatalog;
  /**
   * The SQL engines of this runtime, the draft route's table. Absent in a test
   * that serves MongoDB only: `query_execute` then runs no SQL draft.
   */
  sqlProviders?: SqlProviders;
  /**
   * The command engines of this runtime. Absent in a test with no Redis:
   * `query_execute` then runs no command.
   */
  commandProviders?: CommandProviders;
  /**
   * The tabs' pending grid changes: `tab_close`, `window_detach` and
   * `window_reattach` refuse a tab whose window holds a draft. Absent in a test with no SQL tab.
   */
  gridDrafts?: { pendingCount(tabId: string): number };
  /**
   * The tabs' open Manual-commit transactions: `tab_close` refuses a
   * tab that holds one, which only the user commits or rolls back.
   */
  openSessions?: { snapshot(tabId: string): { state: string } };
  favoriteQueriesModel: FavoriteQueriesModel;
  uiStateModel: UIStateModel;
  operationLogsModel: OperationLogsModel;
  themesModel: ThemesModel;
  sidebarTreeModel: SidebarTreeModel;
  /** The same instance the tRPC router has — see `app.ts`. */
  databaseMapModel: DatabaseMapModel;
  /** PostgreSQL's map provider, the one the tRPC routes use. */
  postgresqlMap?: MapProvider;
  /** ClickHouse's map provider, the one the tRPC routes use. */
  clickhouseMap?: MapProvider;
  /** SQLite's map provider, the one the tRPC routes use. */
  sqliteMap?: MapProvider;
}

/** What a tool registrar gets: the services, the access-scope gate and the approval gate. */
export interface MCPToolContext extends MCPDependencies {
  scope: MCPScopeGuard;
  /**
   * Only `query_execute` reaches for these two — every other tool is gated by the wrapper below.
   * Its approval is tab-shaped rather than card-only, so its registrar owns the ask branch, and
   * therefore also owns forcing that branch when the target is write-protected.
   */
  approvals: ApprovalGate;
  writeProtection: MCPWriteProtectionGuard;
}
