/**
 * Typed app-wide event bus. Subscribe with `ctx.on(ctx.deps.events.x, handler)`, bound to the
 * controller's lifetime. Real DOM events stay DOM listeners.
 */

import { createEmitter, type Emitter } from '@kontsedal/olas-core';
import type { ThemeConfig } from '@renderer/theme/types';
import type { MCPActivityEntry } from '@shared/mcp/mcpActivity';
import type { OidcSignInEnded, OidcSignInStarted } from '@shared/oidcSignIn';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { RedisLocator } from '@shared/providers/redis/redisLocator';
import type { SqlSessionSnapshot } from '@shared/providers/sql/sqlSession';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';

/** Sidebar tree navigation targets. */
export interface CollectionTarget {
  connectionId: string;
  dbName: string;
  collectionName: string;
}
export interface DatabaseTarget {
  connectionId: string;
  dbName: string;
  /** Refresh the list first, as F5 does (the palette's Mod+Enter). */
  refresh?: boolean;
}
export interface ConnectionTarget {
  connectionId: string;
  /** As `DatabaseTarget.refresh`. */
  refresh?: boolean;
}
/** Connection only, connection and database, or the full path. */
export interface TreeNodeTarget {
  connectionId: string;
  dbName?: string;
  collectionName?: string;
}

/** A SQL object to reveal in the tree: its connection, its locator and its name for a toast. */
export interface SqlObjectTarget {
  connectionId: string;
  locator: PostgresqlLocator | ClickhouseLocator | SqliteLocator | RedisLocator;
  label: string;
}

export interface AppEvents {
  /** Reveal + select a node in the connection tree. */
  navigateToCollection: Emitter<CollectionTarget>;
  navigateToDatabase: Emitter<DatabaseTarget>;
  navigateToConnection: Emitter<ConnectionTarget>;
  /** Reveal + select a SQL tab's table or database in the connection tree. */
  revealSqlObject: Emitter<SqlObjectTarget>;
  /** Re-fetch the tree node for the currently active collection. */
  refreshActiveCollection: Emitter<CollectionTarget>;

  /** Sidebar visibility, driven by hotkeys and by the MCP server. */
  sidebarToggle: Emitter<void>;
  sidebarShow: Emitter<void>;
  sidebarHide: Emitter<void>;
  sidebarExpand: Emitter<TreeNodeTarget>;
  sidebarCollapse: Emitter<TreeNodeTarget>;

  /** Monaco bridge — the editor lives outside the controller tree. */
  editorCodeSync: Emitter<{ tabId: string; code: string }>;
  editorFormatCode: Emitter<{ tabId: string }>;
  editorModeSwitch: Emitter<{ tabId: string; mode: string }>;

  /** `operationId` only on hotkey runs. */
  queryExecuteStart: Emitter<{ tabId: string; operationId?: string }>;
  /** `operationId` names the run that wrote the tab, when the sidecar sends one. */
  queryExecuteComplete: Emitter<{ tabId: string; operationId?: string }>;

  /** A SQL write that may have committed; no database for ClickHouse, which reaches them all. */
  providerDataChanged: Emitter<{ connectionId: string; database?: string; operationId: string }>;
  /** A tab's open transaction changed (`providerSession:changed`). */
  providerSessionChanged: Emitter<{ tabId: string; snapshot: SqlSessionSnapshot }>;
  /** The editor's column loader rereads its listings. */
  sqlCatalogChanged: Emitter<{ connectionId: string }>;
  /** The sidebar relists the connection's open levels. */
  sqlCatalogDdl: Emitter<{ connectionId: string }>;
  /** A grid batch's apply ended (`providerMutations:complete`). */
  providerMutationComplete: Emitter<{
    operationId: string;
    tabId: string;
    snapshotId: string;
    outcome: 'committed' | 'rolled-back' | 'not-dispatched' | 'unknown';
  }>;

  /** A hint, not state: the trail is `mcpActivityListQuery`; never accumulate a feed from these. */
  mcpActivity: Emitter<MCPActivityEntry>;
  /** A hint for the Logs window's "New activity" mark. */
  operationLogsChanged: Emitter<{ operationIds: string[] }>;
  /** For the approval corner's `aria-live` announcer: one sentence and a risk. */
  mcpApprovalRequested: Emitter<{
    approvalId: string;
    risk: 'write' | 'destructive';
    summary: string;
  }>;
  /** Once per approval, when it leaves the pending cache; the review banner keys on `tabId`. */
  mcpApprovalSettled: Emitter<{
    approvalId: string;
    outcome: 'approved' | 'rejected' | 'expired';
    tabId?: string;
    /** `user` for a decision on a card or a banner; `system` for one Monghoul made. */
    decidedBy?: 'user' | 'timeout' | 'system';
  }>;
  /** Theme editor changed the Monaco font; carries the whole draft theme. */
  themeEditorFontChanged: Emitter<ThemeConfig>;
  saveFavoriteHotkey: Emitter<{ tabId: string }>;
  /** The `query.explain` command for a MongoDB query tab: its toolbar's Explain. */
  explainHotkey: Emitter<{ tabId: string }>;
  /** The `query.reviewChanges` command: the review of a draft's pending grid changes. */
  reviewChangesHotkey: Emitter<{ tabId: string }>;
  /** The `result.export` command: the export menu of a tab's result. */
  exportResultHotkey: Emitter<{ tabId: string }>;
  /** Select a collection or a relationship in an open map tab: MCP's `mongodb_map_open`. */
  databaseMapFocus: Emitter<DatabaseMapFocus>;

  /** The main window opens the sign-in page (`features/oidcSignIn/`). */
  oidcSignInStarted: Emitter<OidcSignInStarted>;
  /** The sign-in ended (`oidcSignIn:ended`). One follows every `started`. */
  oidcSignInEnded: Emitter<OidcSignInEnded>;
  /** The dialog shows its own sign-in, so the app-wide toast stays away. */
  oidcSignInShown: Emitter<{ operationId: string; shown: boolean }>;
}

export interface DatabaseMapFocus {
  tabId: string;
  collection?: string;
  relationshipId?: string;
}

export function createAppEvents(): AppEvents {
  return {
    navigateToCollection: createEmitter<CollectionTarget>(),
    navigateToDatabase: createEmitter<DatabaseTarget>(),
    navigateToConnection: createEmitter<ConnectionTarget>(),
    revealSqlObject: createEmitter<SqlObjectTarget>(),
    refreshActiveCollection: createEmitter<CollectionTarget>(),

    sidebarToggle: createEmitter(),
    sidebarShow: createEmitter(),
    sidebarHide: createEmitter(),
    sidebarExpand: createEmitter<TreeNodeTarget>(),
    sidebarCollapse: createEmitter<TreeNodeTarget>(),

    editorCodeSync: createEmitter<{ tabId: string; code: string }>(),
    editorFormatCode: createEmitter<{ tabId: string }>(),
    editorModeSwitch: createEmitter<{ tabId: string; mode: string }>(),

    queryExecuteStart: createEmitter<{ tabId: string; operationId?: string }>(),
    queryExecuteComplete: createEmitter<{ tabId: string; operationId?: string }>(),
    sqlCatalogChanged: createEmitter<{ connectionId: string }>(),
    sqlCatalogDdl: createEmitter<{ connectionId: string }>(),
    providerSessionChanged: createEmitter<{ tabId: string; snapshot: SqlSessionSnapshot }>(),
    providerDataChanged: createEmitter<{
      connectionId: string;
      database?: string;
      operationId: string;
    }>(),
    providerMutationComplete: createEmitter<{
      operationId: string;
      tabId: string;
      snapshotId: string;
      outcome: 'committed' | 'rolled-back' | 'not-dispatched' | 'unknown';
    }>(),

    mcpActivity: createEmitter<MCPActivityEntry>(),
    operationLogsChanged: createEmitter<{ operationIds: string[] }>(),
    mcpApprovalRequested: createEmitter<{
      approvalId: string;
      risk: 'write' | 'destructive';
      summary: string;
    }>(),
    mcpApprovalSettled: createEmitter<{
      approvalId: string;
      outcome: 'approved' | 'rejected' | 'expired';
      tabId?: string;
      decidedBy?: 'user' | 'timeout' | 'system';
    }>(),
    themeEditorFontChanged: createEmitter<ThemeConfig>(),
    saveFavoriteHotkey: createEmitter<{ tabId: string }>(),
    explainHotkey: createEmitter<{ tabId: string }>(),
    reviewChangesHotkey: createEmitter<{ tabId: string }>(),
    exportResultHotkey: createEmitter<{ tabId: string }>(),
    databaseMapFocus: createEmitter<DatabaseMapFocus>(),
    oidcSignInStarted: createEmitter<OidcSignInStarted>(),
    oidcSignInEnded: createEmitter<OidcSignInEnded>(),
    oidcSignInShown: createEmitter<{ operationId: string; shown: boolean }>()
  };
}
