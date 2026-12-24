import { TAB_TYPES } from '@shared/tabTypes';
import { relations } from 'drizzle-orm';
import { integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import { jsonColumn } from './jsonColumn';

/** Tables that reference no other table, re-exported so `import * as schema` names every table. */
export * from './appStateTables';

export const workspace = sqliteTable('workspace', {
  id: integer('id').primaryKey().default(1),
  layout: jsonColumn('layout').notNull(), // JSON-encoded LayoutNode
  activePanelId: text('active_panel_id'), // ID of the currently active panel
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const panels = sqliteTable('panels', {
  id: text('id').primaryKey(),
  name: text('name'),
  activeTabId: text('active_tab_id'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const tabs = sqliteTable('tabs', {
  id: text('id').primaryKey(),
  // One list for this enum, `TabType` and the raw CHECK: `src/shared/tabTypes.ts`.
  type: text('type', { enum: TAB_TYPES }).notNull(),
  title: text('title').notNull(),
  order: integer('order').notNull().default(0),

  // Panel ownership (null when detached)
  panelId: text('panel_id').references(() => panels.id, { onDelete: 'set null' }),

  // Favorite link (nullable, no FK constraint — cleanup handled in code)
  favoriteId: text('favorite_id'),

  // JSON: type-specific fields, decoded by `tabRowDecoder.ts`.
  data: jsonColumn('data'),

  // Soft-delete: non-null means the tab is closed and restorable
  closedAt: integer('closed_at', { mode: 'timestamp' }),

  /**
   * Last brought to the front, for the palette's "Recent" order; NULL falls back to `createdAt`.
   */
  lastActiveAt: integer('last_active_at', { mode: 'timestamp' }),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

// One row per tab, kept apart from `tabs` for performance.
export const tabResults = sqliteTable('tab_results', {
  tabId: text('tab_id')
    .primaryKey()
    .references(() => tabs.id, { onDelete: 'cascade' }),
  result: jsonColumn('result'), // JSON-encoded QueryResult
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const detachedWindows = sqliteTable('detached_windows', {
  id: text('id').primaryKey(),
  tabId: text('tab_id')
    .notNull()
    .references(() => tabs.id, { onDelete: 'cascade' }),
  bounds: jsonColumn('bounds').notNull(), // JSON-encoded WindowBounds
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const connections = sqliteTable('connections', {
  id: text('id').primaryKey(),
  // Only the stage and an add write it. A client configuration change raises `config_revision`.
  providerId: text('provider_id').notNull().default('mongodb'),
  configRevision: integer('config_revision').notNull().default(1),
  // NULL for MongoDB, whose configuration is in the columns below and whose `uri` is never NULL.
  providerConfigVersion: integer('provider_config_version').notNull().default(1),
  providerConfig: text('provider_config'),
  name: text('name').notNull().unique(),
  uri: text('uri'),
  color: text('color'),
  timeout: integer('timeout'),
  sortOrder: integer('sort_order').notNull().default(0),

  // Connection mode & form fields
  connectionMode: text('connection_mode', { enum: ['uri', 'form'] }),
  host: text('host'),
  port: integer('port'),
  defaultDatabase: text('default_database'),

  // Replica set
  connectionType: text('connection_type', { enum: ['direct', 'replica-set'] }),
  replicaSetName: text('replica_set_name'),
  readPreference: text('read_preference', {
    enum: ['primary', 'primaryPreferred', 'secondary', 'secondaryPreferred', 'nearest']
  }),

  // Result auto-cap
  resultCap: integer('result_cap'),

  // Auto-explain (collect execution plan stats automatically; null/1 = enabled, 0 = disabled)
  autoExplain: integer('auto_explain'),

  // Auto-run on tab activation (null or 0 off, 1 on).
  autoRunOnOpen: integer('auto_run_on_open'),

  // Schema analysis per-connection override ('default' | 'on' | 'off', null = 'default')
  autoSchemaAnalysis: text('auto_schema_analysis'),
  // Schema sample size per-connection override ('default' | '50' | '100' | '500', null = 'default')
  schemaSampleSize: text('schema_sample_size'),
  // Whether result documents reach disk ('on' | 'off', null = 'on'); see `StoreResultDocs`.
  storeResultDocs: text('store_result_docs'),
  // Inline edits wait in a draft for Apply (1 on; null or 0 off).
  stageEdits: integer('stage_edits'),

  // JSON blobs
  authConfig: jsonColumn('auth_config'), // { method, authSource, username, password, savePassword, x509*, ldap*, kerberos*, aws* }
  sshConfig: jsonColumn('ssh_config'), // { enabled, host, port, username, authMethod, password?, privateKeyPath? }
  sslConfig: jsonColumn('ssl_config'), // { enabled, allowInvalidCertificates, caCertificatePath? }
  filterConfig: jsonColumn('filter_config'), // { dbFilterMode, filteredDatabases, collectionFilterMode, filteredCollections, childFilters? }
  writeProtection: jsonColumn('write_protection'), // { enabled, protectedDatabases?, protectedCollections? }
  // Atlas Admin API creds — main-process only, never mapped into ConnectionData.
  atlasConfig: jsonColumn('atlas_config'), // { authType, publicKey, privateKey(enc), projectId, clusterName? }

  // Cached server metadata, written with the databases listing (MongoCatalogModel.syncDatabases)
  serverVersion: text('server_version'),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const databases = sqliteTable('databases', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),

  stats: jsonColumn('stats'), // { dataSize, storageSize, indexSize, calculatedAt }

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const collections = sqliteTable('collections', {
  id: text('id').primaryKey(),
  databaseId: text('database_id')
    .notNull()
    .references(() => databases.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: text('type').notNull().default('collection'),

  stats: jsonColumn('stats'), // { dataSize, storageSize, documentCount, avgDocumentSize, indexCount, totalIndexSize, calculatedAt }
  schema: jsonColumn('schema'), // { fields, sampleSize, analyzedAt }
  validation: jsonColumn('validation'), // { hasValidator, level, action }

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const indexes = sqliteTable('indexes', {
  id: text('id').primaryKey(),
  collectionId: text('collection_id')
    .notNull()
    .references(() => collections.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  keys: jsonColumn('keys').notNull(), // JSON-encoded key specification

  properties: jsonColumn('properties'), // { unique, sparse, background, partialFilterExpression, expireAfterSeconds }
  stats: jsonColumn('stats'), // { size, accessOps, accessSince }

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

// Which listings the MongoDB catalog cache holds (stage `m04-mongodb-catalog-listings`).
export const mongodbCatalogListings = sqliteTable(
  'mongodb_catalog_listings',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    listing: text('listing', { enum: ['databases', 'collections', 'indexes'] }).notNull(),
    database: text('database').notNull().default(''),
    collection: text('collection').notNull().default(''),
    state: text('state', { enum: ['complete', 'stale', 'unverified'] }).notNull(),
    /** In ms. */
    listedAt: integer('listed_at').notNull()
  },
  (table) => [
    primaryKey({
      columns: [table.connectionId, table.listing, table.database, table.collection]
    })
  ]
);

// Non-MongoDB catalog cache, pins and write receipts (stage `p01-provider-catalog`). Times in ms.

export const providerResources = sqliteTable(
  'provider_resources',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    configRevision: integer('config_revision').notNull(),
    locatorVersion: integer('locator_version').notNull(),
    locatorKey: text('locator_key').notNull(),
    locator: text('locator').notNull(),
    parentKey: text('parent_key').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    metadata: text('metadata').notNull(),
    observedAt: integer('observed_at').notNull(),
    stale: integer('stale').notNull().default(0)
  },
  (table) => [unique().on(table.connectionId, table.locatorKey)]
);

export const providerCatalogScopes = sqliteTable(
  'provider_catalog_scopes',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    configRevision: integer('config_revision').notNull(),
    parentKey: text('parent_key').notNull(),
    filterKey: text('filter_key').notNull(),
    /** The normalized filter JSON `[1,kinds,showSystem]`; `filterKey` is its SHA-256. */
    filter: text('filter').notNull(),
    listingGeneration: integer('listing_generation').notNull(),
    coverage: text('coverage', { enum: ['partial', 'complete', 'stale'] }).notNull(),
    observedAt: integer('observed_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.parentKey, table.filterKey] })]
);

/** The stored copy of each SQL object's description, which Browse reads. */
export const providerDescriptions = sqliteTable(
  'provider_descriptions',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    locatorKey: text('locator_key').notNull(),
    providerId: text('provider_id').notNull(),
    configRevision: integer('config_revision').notNull(),
    description: text('description').notNull(),
    describedAt: integer('described_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.locatorKey] })]
);

export const providerPins = sqliteTable(
  'provider_pins',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    locatorVersion: integer('locator_version').notNull(),
    locatorKey: text('locator_key').notNull(),
    locator: text('locator').notNull(),
    displayName: text('display_name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at').notNull()
  },
  (table) => [unique().on(table.connectionId, table.locatorKey)]
);

export const providerWriteReceipts = sqliteTable('provider_write_receipts', {
  operationId: text('operation_id').primaryKey(),
  connectionId: text('connection_id').references(() => connections.id, { onDelete: 'set null' }),
  providerId: text('provider_id').notNull(),
  requestDigest: text('request_digest').notNull(),
  submittedDigest: text('submitted_digest').notNull(),
  modifiedByUser: integer('modified_by_user').notNull().default(0),
  /** A server-owned principal, never a transport or session ID or a credential. */
  requesterId: text('requester_id').notNull(),
  /** The original target; it stays when the profile is deleted. */
  targetConnectionId: text('target_connection_id').notNull(),
  configRevision: integer('config_revision').notNull(),
  targetDatabase: text('target_database').notNull(),
  /** The tab the write came from; no foreign key, so closing a tab keeps the receipt. */
  sourceTabId: text('source_tab_id'),
  origin: text('origin', { enum: ['user', 'mcp'] }).notNull(),
  phase: text('phase', {
    enum: [
      'registered',
      'executing',
      'commit-pending',
      'not-dispatched',
      'committed',
      'rolled-back',
      'unknown'
    ]
  }).notNull(),
  /** The command tag, such as `INSERT`; never statement text. */
  command: text('command'),
  /** A decimal count, as text: it can exceed a JavaScript number. */
  affectedRows: text('affected_rows'),
  /** 1: the receipt covers a whole transaction of several statements. */
  inTransaction: integer('in_transaction').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
});

// One tree for the sidebar's folders and items.
export const sidebarTreeNodes = sqliteTable('sidebar_tree_nodes', {
  id: text('id').primaryKey(),
  section: text('section', {
    enum: ['favorites', 'pinned', 'connections']
  }).notNull(),
  nodeType: text('node_type', {
    enum: ['folder', 'connection', 'favorite_query', 'pinned_collection', 'pinned_resource']
  }).notNull(),
  parentId: text('parent_id'),
  sortOrder: integer('sort_order').notNull().default(0),
  name: text('name'), // folder name; null for item nodes
  isCollapsed: integer('is_collapsed', { mode: 'boolean' }).default(false),
  itemId: text('item_id'), // references actual item; null for folders
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const favoriteQueries = sqliteTable('favorite_queries', {
  id: text('id').primaryKey(),
  type: text('type').notNull().default('query'), // 'query' | 'markdown'
  name: text('name').notNull(),
  // A deleted connection's favorites are kept with no connection.
  connectionId: text('connection_id').references(() => connections.id, { onDelete: 'set null' }),
  // 'mongodb' for a query favorite, NULL for markdown, which belongs to no provider.
  providerId: text('provider_id'),
  dbName: text('db_name'),
  code: text('code').notNull(), // query code or markdown content
  description: text('description'),
  lastUsedAt: integer('last_used_at', { mode: 'timestamp' }),
  sortOrder: integer('sort_order').notNull().default(0),

  // Saved tab state columns
  viewType: text('view_type'), // ResultViewType
  pinnedColumns: jsonColumn('pinned_columns'), // string[]
  readPreference: text('read_preference'), // ReadPreference
  chartConfig: jsonColumn('chart_config'), // ChartConfig
  tableConfig: jsonColumn('table_config'), // TableConfig
  treeConfig: jsonColumn('tree_config'), // TreeConfig
  pageSize: integer('page_size'), // Documents per page in result viewer

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  // The deleted connection's name, for a favorite kept with no connection.
  formerConnectionName: text('former_connection_name'),
  // A provider favorite's request and view state; NULL for MongoDB or markdown.
  providerRequest: text('provider_request'),
  providerViewState: text('provider_view_state'),
  // 'assistant' for a favorite saved over MCP; NULL for the user's.
  savedBy: text('saved_by')
});

export const pinnedCollections = sqliteTable('pinned_collections', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  dbName: text('db_name').notNull(),
  collectionName: text('collection_name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),

  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const operationLogs = sqliteTable('operation_logs', {
  id: text('id').primaryKey(),
  // NULL on rows with the activity columns, which name category and action.
  operationType: text('operation_type', {
    enum: ['query', 'export', 'import', 'rename', 'copy', 'delete', 'create', 'other']
  }),
  connectionId: text('connection_id').references(() => connections.id, {
    onDelete: 'set null'
  }),
  connectionName: text('connection_name'), // Denormalized for history preservation
  dbName: text('db_name'),
  collectionName: text('collection_name'),
  queryCode: text('query_code'), // For query operations
  queryResponse: jsonColumn('query_response'), // Stripped query response for display
  durationMs: integer('duration_ms'), // NULL while the operation is active
  status: text('status', {
    enum: ['queued', 'running', 'success', 'error', 'cancelled', 'unknown', 'interrupted']
  }).notNull(),
  error: text('error'), // Error message if status is error
  resultMetadata: jsonColumn('result_metadata'), // JSON: { documentCount, affectedRows, createdTables, etc. }
  // NULL reads as 'user'. No DEFAULT or CHECK, so the vocabulary can grow without a rebuild.
  // `system`: driver recovery with no user or MCP operation behind it.
  origin: text('origin', { enum: ['user', 'mcp', 'system'] }),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  // The canonical activity record. NULL on every legacy row: `activityVersion` NULL means legacy.
  providerId: text('provider_id'),
  providerRequest: text('provider_request'),
  operationId: text('operation_id'),
  parentOperationId: text('parent_operation_id'),
  activityVersion: integer('activity_version'),
  category: text('category'),
  action: text('action'),
  source: text('source'),
  targetSnapshot: text('target_snapshot'),
  // Seconds, as `created_at`.
  startedAt: integer('started_at', { mode: 'timestamp' }),
  finishedAt: integer('finished_at', { mode: 'timestamp' }),
  activityMetadata: text('activity_metadata')
});

/** The phases of one operation, in order. Times in ms. */
export const operationLogSteps = sqliteTable(
  'operation_log_steps',
  {
    operationId: text('operation_id')
      .notNull()
      .references(() => operationLogs.operationId, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    phase: text('phase').notNull(),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
    outcome: text('outcome'),
    metadata: text('metadata')
  },
  (table) => [primaryKey({ columns: [table.operationId, table.sequence] })]
);

// Relations, for Drizzle's relational queries.
export const connectionsRelations = relations(connections, ({ many }) => ({
  databases: many(databases),
  favoriteQueries: many(favoriteQueries),
  pinnedCollections: many(pinnedCollections)
}));

export const databasesRelations = relations(databases, ({ one, many }) => ({
  connection: one(connections, {
    fields: [databases.connectionId],
    references: [connections.id]
  }),
  collections: many(collections)
}));

export const collectionsRelations = relations(collections, ({ one, many }) => ({
  database: one(databases, {
    fields: [collections.databaseId],
    references: [databases.id]
  }),
  indexes: many(indexes)
}));

export const indexesRelations = relations(indexes, ({ one }) => ({
  collection: one(collections, {
    fields: [indexes.collectionId],
    references: [collections.id]
  })
}));

export const panelsRelations = relations(panels, ({ many }) => ({
  tabs: many(tabs)
}));

export const tabsRelations = relations(tabs, ({ one }) => ({
  panel: one(panels, {
    fields: [tabs.panelId],
    references: [panels.id]
  }),
  result: one(tabResults),
  detachedWindow: one(detachedWindows)
}));

export const tabResultsRelations = relations(tabResults, ({ one }) => ({
  tab: one(tabs, {
    fields: [tabResults.tabId],
    references: [tabs.id]
  })
}));

export const detachedWindowsRelations = relations(detachedWindows, ({ one }) => ({
  tab: one(tabs, {
    fields: [detachedWindows.tabId],
    references: [tabs.id]
  })
}));

export const sidebarTreeNodesRelations = relations(sidebarTreeNodes, ({ one, many }) => ({
  parent: one(sidebarTreeNodes, {
    fields: [sidebarTreeNodes.parentId],
    references: [sidebarTreeNodes.id],
    relationName: 'treeNodeParent'
  }),
  children: many(sidebarTreeNodes, { relationName: 'treeNodeParent' })
}));

export const favoriteQueriesRelations = relations(favoriteQueries, ({ one }) => ({
  connection: one(connections, {
    fields: [favoriteQueries.connectionId],
    references: [connections.id]
  })
}));

export const pinnedCollectionsRelations = relations(pinnedCollections, ({ one }) => ({
  connection: one(connections, {
    fields: [pinnedCollections.connectionId],
    references: [connections.id]
  })
}));

export const operationLogsRelations = relations(operationLogs, ({ one }) => ({
  connection: one(connections, {
    fields: [operationLogs.connectionId],
    references: [connections.id]
  })
}));

/**
 * One row per relationship, so a rescan updates it and the user's verdict survives. Kept out of
 * `collections.schema`, whose rows diff-sync deletes. No CHECKs; times in epoch ms.
 */
export const databaseMapRelationships = sqliteTable('database_map_relationships', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  dbName: text('db_name').notNull(),
  sourceCollection: text('source_collection').notNull(),
  sourcePath: text('source_path').notNull(),
  targetCollection: text('target_collection').notNull(),
  targetPath: text('target_path').notNull(),
  tier: text('tier', { enum: ['verified', 'likely', 'possible'] }).notNull(),
  score: integer('score').notNull().default(0),
  evidence: jsonColumn('evidence'), // JSON RelationshipEvidence, null for an unchecked manual edge
  verdict: text('verdict', { enum: ['confirmed', 'dismissed'] }),
  verdictOrigin: text('verdict_origin', { enum: ['user', 'mcp'] }),
  verdictAt: integer('verdict_at'),
  origin: text('origin', { enum: ['scan', 'user', 'mcp'] }).notNull(),
  note: text('note'),
  // The client behind the last MCP write to the row.
  mcpClient: text('mcp_client'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
});

/** One row per scan; the latest drives the tab. No sampled value is stored anywhere. */
export const databaseMapScans = sqliteTable('database_map_scans', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  dbName: text('db_name').notNull(),
  status: text('status', { enum: ['running', 'stopped', 'finished', 'failed'] }).notNull(),
  options: jsonColumn('options'), // JSON ScanOptions
  checkpoint: jsonColumn('checkpoint'), // JSON { done: string[] }
  collections: jsonColumn('collections'), // JSON per-collection facts from the scan
  summary: jsonColumn('summary'), // JSON progress, budget, found, gaps, error
  snapshot: jsonColumn('snapshot'), // JSON fields per collection, for comparing two scans
  startedAt: integer('started_at').notNull(),
  finishedAt: integer('finished_at'),
  updatedAt: integer('updated_at').notNull()
});

/**
 * The user's schema curation per collection (`src/shared/schemaCuration.ts`), kept out of
 * `collections.schema` for the same reason. `id` is `JSON.stringify([connectionId, dbName,
 * collectionName])`.
 */
export const schemaCuration = sqliteTable('schema_curation', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  dbName: text('db_name').notNull(),
  collectionName: text('collection_name').notNull(),
  curation: jsonColumn('curation'), // JSON SchemaCuration
  updatedAt: integer('updated_at').notNull()
});

export type NewConnection = typeof connections.$inferInsert;

export type OperationLog = typeof operationLogs.$inferSelect;
export type NewOperationLog = typeof operationLogs.$inferInsert;

export type DatabaseMapRelationshipRow = typeof databaseMapRelationships.$inferSelect;
export type DatabaseMapScanRow = typeof databaseMapScans.$inferSelect;

export type SchemaCurationRow = typeof schemaCuration.$inferSelect;
