/** The four built-in views of the Logs modal (`logsModal.views.ts`). */
export type LogsViewId = 'all' | 'work' | 'connections' | 'failed-connections';

/**
 * A closed filter the Logs modal applies once when it opens. It holds no text, no time
 * and no free value. Each control holds one value, so a list applies its first value only. It
 * lives here, with the props, so the modal's logic and its openers share one type.
 */
export interface LogsPresetFilter {
  viewId?: LogsViewId;
  connectionId?: string;
  providers?: string[];
  categories?: string[];
  actions?: string[];
  states?: ('running' | 'success' | 'error' | 'cancelled' | 'interrupted' | 'unknown')[];
  /** The attempts of one run: the list of that operation's children. */
  parentOperationId?: string;
}

/**
 * The modal props contract — `openModal('id', props)`'s type map, one entry per openable modal.
 *
 * It lives on the logic side because both sides need it and only one of them may be imported:
 * `platform/services/index.ts` types `modals.openRegistry`, `workspace/modals/controllerRegistry.ts` keys
 * its loader map, and `workspace/modals/registry.tsx` keys its lazy COMPONENT map — and a controller may
 * not import a view. The component map stays with the components.
 */

import type { CreateIndexSqlProps } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import type { RedisExportKind } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.redis';
import type {
  AddColumnModalProps,
  CreateTableModalProps
} from '@renderer/features/modals/sql/tableDialogs.types';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { ClickhouseProfileView } from '@shared/providers/clickhouse/clickhouseProfile';
import type { MongoProfileView } from '@shared/providers/mongodb/mongoProfileInput';
import type {
  PostgresqlLocator,
  PostgresqlSchemaObjectLocator
} from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import type { BrowseLocator, ClickhouseObjectLocator } from '@shared/providers/providerTab';
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import type { MongoUser } from '@shared/types';

// Every modal openable via openModal('id', props) has an entry here.
// TypeScript enforces correct props at every call site.

export interface ModalPropsMap {
  'create-collection': {
    connectionId: string;
    connectionName: string;
    dbName: string;
  };
  'create-database': {
    connectionId: string;
    connectionName: string;
  };
  'create-index': {
    connectionId: string;
    connectionName: string;
    dbName: string;
    collectionName: string;
    initialKeys?: Record<string, number>;
    /** The collation of the query an explain offer is for. */
    initialCollation?: Record<string, unknown>;
    /** The offer's index name. */
    initialName?: string;
    /** A SQL table's index: the same window with the engine's options. */
    sql?: CreateIndexSqlProps;
  };
  /** The SQL table dialogs. */
  'sql-create-table': CreateTableModalProps;
  'sql-add-column': AddColumnModalProps;
  'rename-collection': {
    connectionId: string;
    connectionName: string;
    dbName: string;
    currentCollectionName: string;
    /**
     * A PostgreSQL table, view, materialized view or schema, a ClickHouse object,
     * or a SQLite table; the name is its own.
     */
    sql?: { locator: PostgresqlLocator | ClickhouseLocator | SqliteLocator };
  };
  'rename-database': {
    connectionId: string;
    connectionName: string;
    currentDbName: string;
  };
  'rename-panel': {
    panelId: string;
    currentName?: string;
  };
  /** Database Map's Export image. The map is the tab's, as it was when the dialog opened. */
  'export-map-image': {
    connectionName: string;
    dbName: string;
    map: import('@shared/databaseMap/databaseMap').DatabaseMap;
    shown: import('@shared/databaseMap/databaseMap').DatabaseMapRelationship[];
    screen: import('@renderer/features/databaseMap/canvas/mapImage').ScreenState;
  };
  /** Database Map's Add relationship. The collections and their fields come from the map. */
  'add-relationship': {
    connectionId: string;
    dbName: string;
    collections: { name: string; fields: string[] }[];
    source?: { collection: string; path: string };
  };
  /** Database Map's Delete Map. The two counts say what "Keep your decisions" keeps. */
  'delete-map': {
    connectionId: string;
    connectionName: string;
    dbName: string;
    decisions: number;
    hiddenFindings: number;
  };
  'edit-favorite': {
    favoriteQueryId: string;
    currentName: string;
    currentDescription?: string;
    connectionName: string;
    connectionColor?: string;
  };
  /**
   * The connection picker of a saved query with no connection. `open`
   * opens a tab on the pick and offers to keep the connection; `assign` only keeps it. The modal
   * reads the favorite from `favoriteQueriesQuery` by its ID.
   */
  'pick-connection': { purpose: 'open' | 'assign'; favoriteId: string };
  'validation-rules': {
    connectionId: string;
    connectionName: string;
    dbName: string;
    collectionName: string;
  };

  'add-connection': { mode: 'add' };
  /** The safe view the opener read with `providerProfiles.get`: no secret value. */
  'edit-connection': {
    mode: 'edit';
    profile:
      | MongoProfileView
      | PostgresqlProfileView
      | ClickhouseProfileView
      | SqliteProfileView
      | RedisProfileView;
    /** Open the form at a section: `filter` opens what the tree shows. */
    section?: 'filter';
  };
  /** The connection delete confirmation: it reads what goes and what stays itself. */
  'delete-connection': { connectionId: string; connectionName: string };
  /** A PostgreSQL object's details: the locator the menu captured. */
  'postgresql-resource-details': {
    connectionId: string;
    connectionName: string;
    locator: PostgresqlSchemaObjectLocator;
  };
  /** A ClickHouse object's details: the locator the menu captured. */
  'clickhouse-resource-details': {
    connectionId: string;
    connectionName: string;
    locator: ClickhouseObjectLocator;
  };
  'redis-server-info': {
    connectionId: string;
    connectionName: string;
  };
  /** A SQLite object's details: the locator the menu captured. */
  'sqlite-resource-details': {
    connectionId: string;
    connectionName: string;
    locator: SqliteLocator;
  };
  /** One cell of a PostgreSQL result, read only. */
  'postgresql-value-inspector': {
    column: SqlColumn;
    cell: SqlCell;
    rowNumber?: number;
    /** The header's `#n` of a repeated column name. */
    ordinal?: number;
  };

  // Registry entries, because `userManagementController` opens all three and a controller
  // may only open by id. See `ModalService.openRegistry`.
  'user-editor': {
    connectionId: string;
    connectionName?: string;
    mode: 'create' | 'edit' | 'password';
    user?: MongoUser;
  };
  'role-editor': {
    connectionId: string;
    connectionName?: string;
    mode: 'create' | 'edit';
    role?: { role: string; db: string };
  };
  'atlas-api-keys': {
    connectionId: string;
    connectionName?: string;
  };

  'import-collection': {
    connectionId: string;
    dbName: string;
  };
  'import-into-collection': {
    connectionId: string;
    dbName: string;
    collectionName: string;
    /** A SQL table's import: the table, and `collectionName` is its shown name. */
    sql?: { locator: BrowseLocator };
    /** A Redis database's Import keys: `collectionName` is `db<N>`. */
    redis?: { database: number };
  };
  'import-database': {
    connectionId: string;
    dbName: string;
  };
  'export-collection': {
    connectionId: string;
    dbName: string;
    collectionName: string;
    prefillTarget?: { connectionId: string; dbName: string };
    /** A SQL table's export: the table, and `collectionName` is its shown name. */
    sql?: { locator: BrowseLocator };
    /** A Redis database's Export keys: `collectionName` is `db<N>`. */
    redis?: RedisExportKind;
  };
  'export-database': {
    connectionId: string;
    dbName: string;
    prefillTarget?: { connectionId: string; dbName?: string };
    /** A SQL database's export. */
    sql?: { providerId: 'postgresql' | 'clickhouse' | 'sqlite' };
  };
  'export-query-progress': {
    tabId: string;
    format: 'json' | 'csv' | 'xlsx';
    filePath: string;
    /** The save dialog's grant for `filePath`. */
    grant: string;
    options?: {
      ejsonMode?: 'canonical' | 'relaxed';
      jsonFormat?: 'array' | 'ndjson';
      prettyPrint?: boolean;
      csvDelimiter?: string;
      csvFlattenArrays?: boolean;
      compress?: boolean;
    };
  };

  'analyze-schema': {
    connectionId: string;
    dbName: string;
    collectionName: string;
    /** A SQL table's analysis: the table, and `collectionName` is its shown name. */
    sql?: { locator: BrowseLocator };
  };
  'generate-data': {
    connectionId: string;
    dbName: string;
    collectionName: string;
    /** A SQL table's generation: the table, and `collectionName` is its shown name. */
    sql?: { locator: BrowseLocator };
  };

  /**
   * MongoDB's documents, or a SQL result's rows as JSON text with their exact values
   * (`sqlRowDiffEntries`); one window for both.
   */
  'document-diff':
    | { documents: Record<string, unknown>[] }
    | {
        /** `cut`: the row holds a cut value, so equal text is not called identical. */
        rows: { json: string; labels: Record<string, string | null>; cut?: boolean }[];
        labelFields: { value: string; label: string }[];
        /** A key column's name, or `__row__` for the row number. */
        defaultLabel: string;
        /** The window's title; `Row Diff` without one. A JSON cell's edit names its column. */
        title?: string;
      };
  'report-issue': Record<string, never>;

  hotkeys: Record<string, never>;
  /**
   * `initialLogId` selects a row on open (the AI Activity cross-link's target is rarely on the
   * first page). `openedFrom` names the window directly under this one, so a link back closes this
   * one instead of stacking a second copy. `initialFilter` is applied once (the "Connection
   * attempts" row passes the Connections view and its profile); a window that comes back from under
   * another shows its kept place.
   */
  logs: { initialLogId?: string; openedFrom?: 'ai-activity'; initialFilter?: LogsPresetFilter };
  /**
   * `initialActivityId` is the mirror of `logs`' `initialLogId`, and for the same reason: the AI
   * Activity drawer's feed links a row into this window's detail pane, and that row is almost
   * never on the first page — the feed shows the newest 50 and this window pages 50 at a time
   * under whatever filters were left set.
   */
  'ai-activity': { initialActivityId?: string; openedFrom?: 'logs' };
  mcp: Record<string, never>;
  snippets: Record<string, never>;
}
