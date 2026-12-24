import type { CtrlApi } from '@kontsedal/olas-core';
import type { ClickhouseProfileView } from '@shared/providers/clickhouse/clickhouseProfile';
import type { MongoProfileView } from '@shared/providers/mongodb/mongoProfileInput';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import type { noConnectionsController } from './components/noConnections/noConnections.controller';

/** The empty-state panel's api — the type the Sidebar's 0-or-1 collection is built over. */
export type NoConnectionsApi = CtrlApi<typeof noConnectionsController>;

/** Which of the three sections the user has collapsed, as `uiState.get` stores it. */
export type CollapsedSections = { favorites: boolean; pinned: boolean; connections: boolean };

// `ConnectOutcome` lives in `sidebar.freshness.ts`, a leaf, so the freshness module imports
// nothing back from this file (a type ring otherwise).
export type { ConnectOutcome } from './sidebar.freshness';

// `ContextMenuTarget` lives in `sidebar.targets.ts`, a leaf with no import, so the action
// registry (`sidebar.actions.ts`) can type its targets without joining this file's type ring.
import type { ContextMenuTarget } from './sidebar.targets';

export type { ContextMenuTarget } from './sidebar.targets';

export type ConnectionMenuTarget = Extract<ContextMenuTarget, { type: 'connection' }>;
export type DatabaseMenuTarget = Extract<ContextMenuTarget, { type: 'database' }>;
export type CollectionMenuTarget = Extract<ContextMenuTarget, { type: 'collection' }>;
export type SchemaMenuTarget = Extract<ContextMenuTarget, { type: 'schema' }>;
export type ValidationMenuTarget = Extract<ContextMenuTarget, { type: 'validation' }>;
export type IndexesMenuTarget = Extract<ContextMenuTarget, { type: 'indexes' }>;
export type IndexMenuTarget = Extract<ContextMenuTarget, { type: 'index' }>;
export type FavoriteMenuTarget = Extract<ContextMenuTarget, { type: 'favorite' }>;

/**
 * The three coordinates every collection-scoped modal open needs. Four of the menu's target
 * types satisfy it structurally, so each of those modals (schema, validation rules, create index)
 * has one method for all four.
 */
export interface CollectionRef {
  connectionId: string;
  dbName: string;
  collectionName: string;
}

/** Where a context menu was opened, as plain data — the DOM anchor is the bridge's. */
export interface MenuPosition {
  x: number;
  y: number;
  /** Opened by Shift+F10 or the Menu key rather than by a right click. */
  keyboard?: boolean;
}

export interface ActiveMenu {
  target: ContextMenuTarget;
  position: MenuPosition;
}

/**
 * Every modal the context menu opens with **eager JSX content** rather than a registry id, as
 * one request object. The bridge switches on `kind` and supplies the ids and the components.
 *
 * One command with thirteen kinds rather than thirteen commands, and the reason is the bridge
 * rather than the controller: the alternative is thirteen more `signal<Fn|null>`s and thirteen
 * more effects with *identical* dependency arrays (`[api, openModal]`), which is the shape that
 * makes a bridge unreviewable. `deps.modals.openRegistry` is used directly for the three opens
 * that *do* have a registry entry: see `createIndex` and `openSnippetSettings` in
 * `sidebar.menuActions.collection.ts`.
 */
export type MenuModalRequest =
  | {
      kind: 'editConnection';
      /** Open the form at a section: `filter` opens what the tree shows. */
      section?: 'filter';
      profile:
        | MongoProfileView
        | PostgresqlProfileView
        | ClickhouseProfileView
        | SqliteProfileView
        | RedisProfileView;
    }
  | { kind: 'deleteConnection'; connectionId: string; connectionName: string }
  | { kind: 'importDatabase'; connectionId: string }
  | { kind: 'createDatabase'; connectionId: string; connectionName: string }
  | { kind: 'renameDatabase'; connectionId: string; connectionName: string; currentDbName: string }
  | { kind: 'exportDatabase'; connectionId: string; dbName: string }
  | { kind: 'importCollectionToDatabase'; connectionId: string; dbName: string }
  | { kind: 'createCollection'; connectionId: string; connectionName: string; dbName: string }
  | { kind: 'exportCollection'; connectionId: string; dbName: string; collectionName: string }
  | { kind: 'generateData'; connectionId: string; dbName: string; collectionName: string }
  | {
      kind: 'renameCollection';
      connectionId: string;
      connectionName: string;
      dbName: string;
      currentCollectionName: string;
    }
  | { kind: 'importIntoCollection'; connectionId: string; dbName: string; collectionName: string }
  | {
      kind: 'validationRules';
      connectionId: string;
      connectionName: string;
      dbName: string;
      collectionName: string;
    };

/** The actions the sidebar's context menu holds itself, not `createSidebarMenuActions`. */
export type ControllerHeldMenuActions =
  | 'postgresql'
  | 'clickhouse'
  | 'sqlite'
  | 'redis'
  | 'tableDesign'
  | 'connectSqlRoot'
  | 'signOutOidc'
  | 'changeVisibility';
