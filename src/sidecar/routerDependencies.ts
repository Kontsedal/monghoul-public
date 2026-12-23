/**
 * What the router takes from `app.ts`, and what several groups of routers share. Each group names
 * the part it takes with a `Pick`.
 */

import type { DatabaseMapModel } from './databaseMap/databaseMapModel';
import type { MapProvider } from './databaseMap/mapProvider';
import type { GrantRedeemer } from './dataTransfer/grantedPaths';
import type { MCPSettingsManager } from './mcp/access/mcpSettings';
import type { MCPActivityModel } from './mcp/activity/mcpActivityModel';
import type { MCPServerState } from './mcp/transport/mcpHttpHost';
import type { OperationLogsModel } from './operations/operationLogsModel';
import type { OperationsModel } from './operations/operationsModel';
import type { SecretsProvider } from './platform/secrets/secrets';
import type { KVRepository } from './platform/storage/repositories/kvRepository';
import type { ProviderPinsModel } from './providers/catalog/providerPinsModel';
import type { MongoCatalogModel } from './providers/mongodb/catalog/mongoCatalogModel';
import type { SecretsFallback } from './providers/profile/secretsFallback';
import type { ProviderRuntime } from './providers/providerRuntime';
import type { FavoriteQueriesModel } from './sidebar/favoriteQueriesModel';
import type { PinnedCollectionsModel } from './sidebar/pinnedCollectionsModel';
import type { SidebarTreeModel } from './sidebar/sidebarTreeModel';
import type { SnippetsModel } from './sidebar/snippetsModel';
import type { ReleasesReader } from './system/releaseNotes';
import type { ImageFetcher } from './system/remoteImages';
import type { TelemetryService } from './telemetry';
import type { ThemesModel } from './themes/themesModel';
import type { UIStateModel } from './workspace/uiState/uiStateModel';
import type { WorkspaceModel } from './workspace/workspaceModel';

export interface RouterDependencies {
  workspaceModel: WorkspaceModel;
  catalogModel: MongoCatalogModel;
  operationsModel: OperationsModel;
  pinnedCollectionsModel: PinnedCollectionsModel;
  favoriteQueriesModel: FavoriteQueriesModel;
  sidebarTreeModel: SidebarTreeModel;
  uiStateModel: UIStateModel;
  operationLogsModel: OperationLogsModel;
  themesModel: ThemesModel;
  /** One instance for tRPC and MCP, so a scan either starts shows in the other. */
  databaseMapModel: DatabaseMapModel;
  mcpSettings: MCPSettingsManager;
  /** Shared with the MCP server, so the trail the tools write is the one this router reads. */
  mcpActivityModel: MCPActivityModel;
  getMCPUrl: () => string;
  getMCPPort: () => number | null;
  /** The MCP server's state for the AI Access screens (`mcpHttpHost.ts`). */
  getMCPServerState?: () => MCPServerState | undefined;
  telemetry?: TelemetryService;
  /** Awaited by `mcp.updateSettings` — see the note on `onSettingsChange` in `mcp/mcp.ts`. */
  onMCPSettingsChange?: () => void | Promise<void>;
  /** Built once in `app.ts`, which owns its disposal. */
  runtime: ProviderRuntime;
  kvRepo: KVRepository;
  snippetsModel: SnippetsModel;
  getSecrets: SecretsProvider;
  getSecretsMigratedAt: () => Promise<Date | null>;
  getUnreadableSecrets: () => Promise<number>;
  getPendingSecrets: () => Promise<number>;
  /** Where a typed password goes on a device with no credential store. */
  secretsFallback: SecretsFallback;
  /** The release notes from GitHub, for the first launch after an update (`releaseNotes.ts`). */
  readReleases: ReleasesReader;
  /** A Markdown preview's remote image, read on the user's click (`remoteImages.ts`). */
  fetchImage: ImageFetcher;
  /** The session's dialog grants, which the export and import routes redeem. */
  dialogGrants: GrantRedeemer;
  /** PostgreSQL's map provider (`postgresqlMapOf`), the one instance the MCP tools use too. */
  postgresqlMap?: MapProvider;
  /** ClickHouse's map provider (`clickhouseMapOf`), the one instance the MCP tools use too. */
  clickhouseMap?: MapProvider;
  /** SQLite's map provider (`sqliteMapOf`), the one instance the MCP tools use too. */
  sqliteMap?: MapProvider;
}

/** What several groups read: a profile's provider and name, and the one pins model. */
export interface SharedDeps {
  /** The provider a profile row names; undefined for no row. */
  providerOf(connectionId: string): Promise<string | undefined>;
  /** A SQL profile's name and revision, which the export and import routes name; another has none. */
  sqlProfileOf(connectionId: string): Promise<ProfileName | undefined>;
  /** A Redis profile's name and revision, for a console export's log row. */
  redisProfileOf(connectionId: string): Promise<ProfileName | undefined>;
  /** One pins model for the catalog and the key inspector, so a pin's mark has one source. */
  pinsModel: ProviderPinsModel;
}

interface ProfileName {
  name: string;
  configRevision: number;
}
