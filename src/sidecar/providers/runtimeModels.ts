/**
 * The models the provider runtime reads. Its own file, so each engine's runtime can name the models
 * it needs without importing the runtime's types.
 */

import type { ConnectionsModel } from '../connections/connectionsModel';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import type { SidebarTreeModel } from '../sidebar/sidebarTreeModel';
import type { UIStateModel } from '../workspace/uiState/uiStateModel';
import type { WorkspaceModel } from '../workspace/workspaceModel';
import type { ClickhouseCatalogCache } from './clickhouse/catalog/clickhouseCatalogCache';
import type { ClickhousePinsRepository } from './clickhouse/catalog/clickhousePinsRepository';
import type { OidcStoredSignIns } from './mongodb/auth/oidc/oidcStoredSignIns';
import type { MongoCatalogModel } from './mongodb/catalog/mongoCatalogModel';
import type { PostgresqlCatalogCache } from './postgresql/contract/postgresqlCatalogCache';
import type { PostgresqlPinsRepository } from './postgresql/contract/postgresqlPinsRepository';
import type { ProviderProfilesModel } from './profile/providerProfilesModel';
import type { RedisCatalogCache } from './redis/catalog/redisCatalogCache';
import type { RedisPinsRepository } from './redis/catalog/redisPinsRepository';
import type { SqlDescriptionStore } from './sql/catalog/sqlDescriptionStore';
import type { SqliteCatalogCache } from './sqlite/catalog/sqliteCatalogCache';
import type { SqlitePinsRepository } from './sqlite/catalog/sqlitePinsRepository';
import type { ProviderWriteReceiptsModel } from './writes/providerWriteReceiptsModel';

/** The models the runtime's services read from. Services take models, never repositories. */
export interface RuntimeModels {
  connectionsModel: ConnectionsModel;
  /** The one writer of the MongoDB catalog cache and the schema store. */
  catalogModel: MongoCatalogModel;
  /** The one profile writer's model. */
  providerProfilesModel: ProviderProfilesModel;
  workspaceModel: WorkspaceModel;
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  /** A profile delete removes the profile's sidebar nodes. */
  sidebarTreeModel: SidebarTreeModel;
  /** A profile delete removes the profile's saved expansion IDs. */
  uiStateModel: UIStateModel;
  /** The one writer of the PostgreSQL catalog cache. */
  postgresqlCatalogCache: PostgresqlCatalogCache;
  postgresqlPins: PostgresqlPinsRepository;
  /** The ClickHouse catalog cache and pin rows. */
  clickhouseCatalogCache: ClickhouseCatalogCache;
  clickhousePins: ClickhousePinsRepository;
  /** The SQLite catalog cache and pin rows. */
  sqliteCatalogCache: SqliteCatalogCache;
  sqlitePins: SqlitePinsRepository;
  redisCatalogCache: RedisCatalogCache;
  redisPins: RedisPinsRepository;
  /**
   * The stored copy of each SQL object's description; absent in a test runtime
   * that builds its own models, which then stores none.
   */
  descriptions?: SqlDescriptionStore;
  /** The one writer of the write receipts. */
  writeReceipts: ProviderWriteReceiptsModel;
  /**
   * The MONGODB-OIDC sign-ins kept between app starts; absent in a test runtime that builds its
   * own models, whose sign-ins then stay in memory.
   */
  oidcStoredSignIns?: OidcStoredSignIns;
}
