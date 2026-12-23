// Types shared by the sidecar and the renderer; see also connectionTypes.ts, sidebarTypes.ts,
// events.ts.
import type { ReadPreference } from './connectionTypes';

export type {
  AuthMethod,
  CollectionSchema,
  ConnectionData,
  ConnectionType,
  ReadPreference,
  SchemaCuration,
  SchemaCurationEdit,
  SchemaField,
  SchemaRules
} from './connectionTypes';
export type { AtomicEvent } from './events';
export type { SidebarTreeNode } from './tree/sidebarTypes';

import type { ChartConfig } from './chart/chartConfig';
import type { ProviderQueryTab } from './providers/providerTab';
import type { RedisTab } from './providers/redis/redisTab';
import type { SelectedCode } from './query/querySelection';
import type { BaseTab, TabType } from './tabTypes';

// The chart's configuration lives in its own module, so a tab type can name it without a cycle.
export type {
  ChartAggregation,
  ChartConfig,
  ChartType,
  DateAggregationConfig,
  DateInterval
} from './chart/chartConfig';
export type { ProviderQueryTab } from './providers/providerTab';
export type { RedisTab } from './providers/redis/redisTab';
export type { TabType } from './tabTypes';

export interface TreeConfig {
  keyColWidth?: number;
}

/**
 * Persisted preview-drawer state on the result viewer.
 */
export interface PreviewDrawerConfig {
  open: boolean;
  width: number;
}

export interface TableConfig {
  pinnedColumns?: string[];
  columnOrder?: string[];
  columnWidths?: Record<string, number>;
  sortColumn?: string | null;
  sortDirection?: 'asc' | 'desc' | null;
}

/** Compact execution stats from MongoDB explain, collected automatically. */
export interface ExplainStats {
  docsExamined: number;
  keysExamined: number;
  nReturned: number;
  /** Server execution time in ms. */
  executionTimeMs: number;
  /** Plan summary, such as "IXSCAN" or "COLLSCAN". */
  planSummary: string;
  indexName?: string;
  /** A SQL plan's estimate, for a plan that ran nothing; unknown parts are absent, not 0. */
  estimate?: {
    rows?: number;
    cost?: number;
    marks?: number;
    /** ClickHouse's rows to read (`EXPLAIN ESTIMATE`), in place of `rows`. */
    rowsToRead?: number;
    /** A PostgreSQL data change's rows to change: the estimate under `ModifyTable`. */
    rowsToChange?: number;
  };
  /** EXPLAIN ANALYZE's root rows and execution time. Absent for a plan that ran nothing. */
  actual?: { rows: number; timeMs: number };
  /** A PostgreSQL plan has a filtered scan: the badge takes the caution tone. */
  filteredScan?: boolean;
}

/** One `console.log`, `print()` or `printjson()` call captured from the query sandbox. */
export type QueryLogEntry = {
  level: 'log' | 'warn' | 'error' | 'info' | 'debug';
  message: string;
  ts: number;
};

/** Where the rows came from; document actions target this, not the tab's current target. */
export type ResultSource = {
  connectionId: string;
  /** The database of the collection the run read, else the run's. */
  database: string;
  operationId: string;
  configRevision: number;
  /** The rows are stored documents, so a write may address them by `_id`. False for a `$group`. */
  documents: boolean;
};

export type QueryResult = {
  /** Absent for a v1 payload, `1` for the first v2 payload (`@shared/providers/mongodb/mongoResult`). */
  version?: number;
  /** The auto-run on open stopped at a command that can change data; the tab offers Run. */
  autoRunStopped?: boolean;
  value?: SerializedMongoValue;
  error?: string;
  /**
   * `unknown`: the run stopped after it sent a write, or a write's reply was lost, so some changes
   * may be saved. `error` says so.
   */
  outcome?: 'unknown';
  executedAt?: string;
  executionTimeMs?: number;
  connectionTimeMs?: number;
  executing?: boolean;
  /** ISO timestamp, set by the server. */
  startedAt?: string;
  /** Set when the query used exactly one collection. */
  collectionName?: string;
  /** Absent on a failed run and on a v1 result. */
  source?: ResultSource;
  chartConfig?: ChartConfig;
  /** Results were capped and the cursor has more. */
  hasMore?: boolean;
  resultLimit?: number;
  explainStats?: ExplainStats;
  logs?: QueryLogEntry[];
  /** The exact types `value`'s text loses, by path, for edit, copy and export. */
  exactTypes?: ExactTypeMark[];
  /** The list passed its bound and was dropped. */
  exactTypesTruncated?: boolean;
  /** The operation that wrote this result, failures included. `result_get` finds results by it. */
  operationId?: string;
  executingOperationId?: string;
  /** Fixed at write time, for `result_get`'s MCP scope check. */
  runTarget?: RunResultTarget;
  /** The selection the run took. Load more reruns it while the code holds it at this place. */
  selection?: SelectedCode;
};

/** See `QueryResult.runTarget`. */
export type RunResultTarget = { connectionId: string; database?: string; configRevision: number };

/** Documents kept off disk: `result_get` answers `suppressed` once the session copy is gone. */
export type StoredQueryResult = QueryResult & { documentsWithheld?: true };

/** A type a result's relaxed value loses. See `sidecar/platform/exactTypes.ts`. */
type ExactType = 'double' | 'negZero' | 'long' | 'undefined' | 'literalKey';

/** One value's exact type at its path. A `long` carries its exact digits. */
export type ExactTypeMark = { path: (string | number)[]; type: ExactType; value?: string };

export type ResultViewType = 'tree' | 'table' | 'raw' | 'visual' | 'advanced_explain' | 'chart';

/** `tab` fills the tab area, `window` the whole window. */
export type ResultFullscreenMode = 'tab' | 'window';

/**
 * A single stage in the aggregation builder.
 */
export interface BuilderStage {
  id: string;
  operator: string;
  body: string;
  enabled: boolean;
  collapsed: boolean;
}

export type SetCodeResult =
  | { status: 'saved'; revision: number }
  | { status: 'conflict'; revision: number; code: string }
  | { status: 'missing' };

export type QueryTab = BaseTab & {
  type: 'query';
  /** Saved by a newer app version: the tab is read-only and nothing rewrites the row. */
  payloadUnavailable?: true;
  connectionId: string;
  dbName: string;
  code: string;
  /** Raised by each saved write; `tab.setCode` with `expectedRevision` writes only over it. */
  codeRevision?: number;
  result?: QueryResult;
  readPreference?: ReadPreference;
  viewType?: ResultViewType;
  pinnedColumns?: string[];
  tableConfig?: TableConfig;
  treeConfig?: TreeConfig;
  previewDrawer?: PreviewDrawerConfig;
  favoriteId?: string;
  /** The editor's share of the split, in percent. */
  editorSplitSize?: number;
  resultFullscreen?: ResultFullscreenMode;
  pageSize?: number;
  editorMode?: 'code' | 'builder';
  builderStages?: BuilderStage[];
  builderCollectionName?: string;
  /** Absent means `user`. Server-assigned and immutable: no input accepts it. */
  origin?: 'user' | 'mcp';
  /** The cap an MCP caller asked for, write-once, since the approved run uses the user path. */
  mcpResultLimit?: number;
};

export type MarkdownTab = BaseTab & {
  type: 'markdown';
  content: string;
  /** Such as a file path. */
  sourceLabel?: string;
  favoriteId?: string;
  /** See `QueryTab.origin`. */
  origin?: 'user' | 'mcp';
};

export type JSONViewerTab = BaseTab & {
  type: 'json-viewer';
  content: string;
  /** Defaults to 'json'. */
  language?: string;
};

export type ClusterMonitorTab = BaseTab & {
  type: 'cluster-monitor';
  connectionId: string;
  pollIntervalMs: number;
  /** The non-MongoDB provider, added by `tab.get` from the profile; the store does not hold it. */
  providerId?: string;
};

export type UserManagementTab = BaseTab & {
  type: 'user-management';
  connectionId: string;
};

/** The Database Map of one database. Opening it again focuses the open one. */
export type DatabaseMapTab = BaseTab & {
  type: 'database-map';
  connectionId: string;
  dbName: string;
  /** The collection to select first. Write-once. */
  selectedCollection?: string;
  /** An assistant opened it over MCP. Write-once, like `QueryTab.origin`. */
  origin?: 'user' | 'mcp';
};

export type Tab =
  | ProviderQueryTab
  | RedisTab
  | QueryTab
  | MarkdownTab
  | JSONViewerTab
  | ClusterMonitorTab
  | UserManagementTab
  | DatabaseMapTab;

/** A tab with no result; distributive, since `Omit` over a union loses the discriminant. */
type WithoutResult<T> = T extends unknown ? Omit<T, 'result'> : never;
export type TabWithoutResult = WithoutResult<Tab>;

/** Where a privilege applies. Mirrors MongoDB's resource document. */
export type ResourceSpec =
  { db: string; collection: string } | { cluster: true } | { anyResource: true };

export interface MongoPrivilege {
  resource: ResourceSpec;
  actions: string[];
}

/** A role, always qualified by its database. */
export interface RoleRef {
  role: string;
  db: string;
}

export interface RoleMembers {
  users: Array<{ user: string; db: string }>;
  roles: RoleRef[];
}

export interface AuthRestriction {
  clientSource?: string[];
  serverAddress?: string[];
}

/** Atlas-managed database-user shapes from the Atlas Admin API. See `AtlasUserProvider`. */
export type AtlasUserScope = { name: string; type: 'CLUSTER' | 'DATA_LAKE' | 'STREAM' };
export type AtlasLabel = { key: string; value: string };
export type AtlasX509Type = 'NONE' | 'CUSTOMER' | 'MANAGED';
export type AtlasAwsIamType = 'NONE' | 'USER' | 'ROLE';
export type AtlasOidcAuthType = 'NONE' | 'USER' | 'IDP_GROUP';
export type AtlasLdapAuthType = 'NONE' | 'USER' | 'GROUP';

/** A database user, as `usersInfo` returns it. */
export interface MongoUser {
  _id: string;
  userId?: string;
  user: string;
  db: string;
  mechanisms: string[];
  customData?: Record<string, unknown>;
  roles: RoleRef[];
  authenticationRestrictions?: AuthRestriction[];
  /** Only with the single-user `showPrivileges` form. */
  inheritedRoles?: RoleRef[];
  /** Flattened privileges, only with `showPrivileges`. */
  inheritedPrivileges?: MongoPrivilege[];
  // Atlas-managed connections only.
  /** Empty means every cluster in the project. */
  scopes?: AtlasUserScope[];
  /** Auto-expiry, an ISO date-time within 7 days of creation. */
  deleteAfterDate?: string;
  /** At most 100 characters. */
  description?: string;
  labels?: AtlasLabel[];
  x509Type?: AtlasX509Type;
  awsIAMType?: AtlasAwsIamType;
  oidcAuthType?: AtlasOidcAuthType;
  ldapAuthType?: AtlasLdapAuthType;
}

/** A role, built-in or custom, as `rolesInfo` returns it. */
export interface MongoRole {
  role: string;
  db: string;
  isBuiltin: boolean;
  roles: RoleRef[];
  inheritedRoles: RoleRef[];
  /** Only with `showPrivileges`. */
  privileges?: MongoPrivilege[];
  /** Flattened privileges, only with `showPrivileges`. */
  inheritedPrivileges?: MongoPrivilege[];
  authenticationRestrictions?: AuthRestriction[];
}

/**
 * User administration ability: `full`, `self-only`, `atlas-managed` (Admin API keys),
 * `atlas-readonly` (no keys) or `auth-disabled`.
 */
export type UserMgmtMode =
  'full' | 'self-only' | 'atlas-managed' | 'atlas-readonly' | 'auth-disabled';

/** The capability probe run when the User Management tab opens. */
export interface UserMgmtCapability {
  mode: UserMgmtMode;
  isAtlas: boolean;
  authEnabled: boolean;
  canManageUsers: boolean;
  canManageRoles: boolean;
  canViewOtherUsers: boolean;
  serverType: 'atlas' | 'self-hosted';
  connectedUser: { user: string; db: string } | null;
  /** Set in `atlas-managed`. */
  atlasProjectId?: string;
  /** Set in `atlas-managed`. */
  atlasClusterName?: string;
  /** Why the mode is degraded, shown in a banner. */
  message?: string;
}

/** The renderer's only view of Atlas credentials. It never holds a key. */
export interface AtlasConfigState {
  configured: boolean;
  authType?: 'api-key' | 'service-account';
  projectId?: string;
  clusterName?: string;
  /** ISO expiry of a service-account secret; never set for an API key. The renderer warns on it. */
  secretExpiresAt?: string;
}

export type Panel = {
  id: string;
  name?: string;
  tabIds: string[];
  activeTabId?: string;
};

type SplitLayoutNode = {
  type: 'split';
  direction: 'horizontal' | 'vertical';
  children: LayoutNode[];
  /** Each child's size in percent; they sum to 100. */
  sizes: number[];
};

type PanelLayoutNode = {
  type: 'panel';
  panelId: string;
};

export type LayoutNode = SplitLayoutNode | PanelLayoutNode;

/** Where the new panel lands: `after` (default) is right or bottom, `before` left or top. */
export type SplitPlacement = 'before' | 'after';

export type WindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  isMaximized?: boolean;
};

export type MainWindow = {
  id: string;
  type: 'main';
  bounds?: WindowBounds;
  layout: LayoutNode;
};

export type DetachedWindow = {
  id: string;
  type: 'detached';
  tabId: string;
  bounds?: WindowBounds;
};

type WorkspaceWindow = MainWindow | DetachedWindow;

/** The workspace, with tabs that carry no results (`TabWithoutResult`). `tab.get` has them. */
export type Workspace = {
  windows: WorkspaceWindow[];
  panels: Record<string, Panel>;
  tabs: Record<string, TabWithoutResult>;
  version: number;
  /** The panel keyboard shortcuts target. */
  activePanelId?: string;
};

export type TabMeta = {
  type: TabType;
  title: string;
  /** For query, cluster-monitor, user-management and database-map tabs. */
  connectionId?: string;
  /** Absent means `user`. Drives the tab strip's AI badge. */
  origin?: 'user' | 'mcp';
};

/** A panel tab as the strip renders it. Bodies read the tab through `tabGetQuery`. */
export type TabStripItem = TabMeta & { id: string };

/** The workspace structure with tab ids only; tabs load lazily. */
export type WorkspaceShell = {
  windows: WorkspaceWindow[];
  panels: Record<string, Panel>;
  activePanelId?: string;
  version: number;
  /** Identity metadata of every panel tab, by id. Detached tabs own their root and are absent. */
  tabMeta: Record<string, TabMeta>;
};

// Defined here so the renderer does not bundle the mongodb driver.
const MongoDataType = {
  STRING: 'string',
  BOOLEAN: 'boolean',
  DATE: 'date',
  NULL: 'null',
  UNDEFINED: 'undefined',
  INTEGER: 'integer',
  FLOAT: 'float',
  DECIMAL128: 'decimal128',
  OBJECT_ID: 'objectId',
  BINARY: 'binary',
  LONG: 'long',
  TIMESTAMP: 'timestamp',
  MIN_KEY: 'minKey',
  MAX_KEY: 'maxKey',
  CODE: 'code',
  DBREF: 'dbRef',
  REGEXP: 'regexp',
  SYMBOL: 'symbol',
  DOUBLE: 'double',
  INT32: 'int32'
} as const;
type MongoDataType = (typeof MongoDataType)[keyof typeof MongoDataType];

export type SerializedMongoValue =
  | {
      __type: MongoDataType;
      value?: unknown;
      [key: string]: unknown;
    }
  | SerializedMongoValue[]
  | { [key: string]: SerializedMongoValue }
  // Scalars: a document is far more often `{_id: 1}` than a type envelope.
  | string
  | number
  | boolean
  | null
  | undefined;

export type ExportDestination = 'csv' | 'json' | 'excel' | 'collection';

type FieldGenerationMode = 'faker' | 'literal' | 'list' | 'range';

type PrimitiveType = 'string' | 'number' | 'boolean' | 'date' | 'objectId';

export type FieldType = PrimitiveType | 'object' | 'array';

export interface PrimitiveValueConfig {
  mode: FieldGenerationMode;
  /** Such as 'name', 'internet' or 'address'. */
  fakerCategory?: string;
  /** Such as 'firstName', 'email' or 'city'. */
  fakerMethod?: string;
  literalValue?: string;
  valueList?: string[];
  /** For a 'number' type in mode 'range'. */
  numberRange?: {
    min: number;
    max: number;
    decimals?: number;
  };
}

export interface FieldNode {
  id: string;
  /** The key in the document. */
  name: string;
  type: FieldType;
  enabled: boolean;
  /** From 0 to 100. */
  nullProbability: number;
  /** A unique index covers it, so values derive from the sequence to avoid E11000. */
  unique?: boolean;

  valueConfig?: PrimitiveValueConfig;

  children?: FieldNode[];

  arrayConfig?: {
    minLength: number;
    maxLength: number;
    elementType: FieldType;
    elementValueConfig?: PrimitiveValueConfig;
    /** Per-position configs, such as GeoJSON's `[longitude, latitude]`; primitives only. */
    elementValueConfigByIndex?: PrimitiveValueConfig[];
    elementChildren?: FieldNode[];
    nestedArrayConfig?: FieldNode['arrayConfig'];
    /** Repeat the first element so a GeoJSON ring closes; it adds one to the length. */
    closeRing?: boolean;
  };
}

export interface DocumentGenerationConfig {
  fields: FieldNode[];
}
