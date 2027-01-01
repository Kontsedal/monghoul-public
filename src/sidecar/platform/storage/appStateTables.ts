/**
 * The Drizzle tables that reference no other table, re-exported by `schema.ts`. A change here
 * also goes into `schemaSql.ts` and a new stage (`.wiki/guides/db-guide.md`).
 */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { accessJsonColumn, jsonColumn } from './jsonColumn';

export const themes = sqliteTable('themes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  config: jsonColumn('config').notNull(), // JSON-encoded ThemeConfig
  isBuiltIn: integer('is_built_in', { mode: 'boolean' }).default(false),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

// A singleton: one row, id 1.
export const uiState = sqliteTable('ui_state', {
  id: integer('id').primaryKey().default(1),
  sidebarWidth: integer('sidebar_width').default(20), // percentage
  expandedTreeItems: jsonColumn('expanded_tree_items'), // JSON array of string[]
  collapsedSections: jsonColumn('collapsed_sections'), // JSON { favorites: boolean, pinned: boolean, connections: boolean }
  mainWindowBounds: jsonColumn('main_window_bounds'), // JSON { x, y, width, height, isMaximized }
  activeThemeId: text('active_theme_id'), // ID of the currently active theme
  logRetentionLimit: integer('log_retention_limit').default(500), // Max number of operation logs to keep
  logResponseMode: text('log_response_mode', { enum: ['none', 'stripped', 'full'] }).default(
    'stripped'
  ), // How to store query responses in logs
  logResponseMaxSizeKb: integer('log_response_max_size_kb').default(10), // Max response size in KB
  // No code reads this. Releases before 3.1.0 sent telemetry when it was true. The column stays, so a
  // store still opens in an older release. The SQL default is 1, so `UIStateRepository` writes
  // `false` in a new row, and an older release that opens the store sends nothing.
  telemetryEnabled: integer('telemetry_enabled', { mode: 'boolean' }).default(false),
  // No code reads these two: only telemetry did.
  installedAt: integer('installed_at', { mode: 'timestamp' }),
  launchCount: integer('launch_count').default(0),
  // The version that ran last. `storeBackup.ts` names the backup before an upgrade after it.
  lastVersion: text('last_version'),
  // No code reads these three: only telemetry did.
  sessionStartedAt: integer('session_started_at', { mode: 'timestamp' }),
  sessionEndedAt: integer('session_ended_at', { mode: 'timestamp' }),
  sessionVersion: text('session_version'),
  tipsEnabled: integer('tips_enabled', { mode: 'boolean' }).default(true),
  autoUpdateEnabled: integer('auto_update_enabled', { mode: 'boolean' }).default(true),
  dismissedTips: jsonColumn('dismissed_tips'), // JSON string[]
  deviceId: text('device_id'),
  // First 32 hex characters of the root key's SHA-256, an id and not a secret. NULL means no root
  // key ever wrote here, unlike a missing keychain entry (`platform/secrets/secrets.ts`).
  secretKeyId: text('secret_key_id'),
  secretsMigratedAt: integer('secrets_migrated_at', { mode: 'timestamp' }),
  sidebarVisible: integer('sidebar_visible', { mode: 'boolean' }).default(true),
  defaultResultView: text('default_result_view'), // 'table' | 'tree' | null (use auto-detect)
  autoSchemaAnalysis: integer('auto_schema_analysis', { mode: 'boolean' }).default(true),
  schemaSampleSize: integer('schema_sample_size').default(50), // 50 | 100 | 500
  dateDisplayFormat: text('date_display_format').default('iso'), // 'iso' | 'local' | 'relative' | 'unix'
  keybindingOverrides: jsonColumn('keybinding_overrides'), // JSON Record<commandId, string[] | null>
  featureVisibility: jsonColumn('feature_visibility'), // JSON Record<featureId, boolean> — UI debloater (only hidden=false overrides stored)
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

// A singleton: one row, id 1.
export const mcpSettings = sqliteTable('mcp_settings', {
  id: integer('id').primaryKey().default(1),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  token: text('token').notNull(),
  reviewModeEnabled: integer('review_mode_enabled', { mode: 'boolean' }).notNull().default(false),
  port: integer('port').notNull().default(27320),
  scope: jsonColumn('scope'), // { mode: 'all' | 'selected', connections: [{ connectionId, databases }] }
  // { workspace, appDelete, database, toolOverrides? }; NULL reads from `review_mode_enabled`, kept
  // in sync. A damaged value reads as every row on Ask (`mcp/access/mcpSettingsSchema.ts`).
  toolPolicy: accessJsonColumn('tool_policy'),
  // How much of a call's arguments the audit keeps (`mcp/activity/mcpArgsSummary.ts`). NULL is 'summary';
  // no CHECK, so the vocabulary can widen without a migration.
  activityArgsMode: text('activity_args_mode', { enum: ['metadata', 'summary', 'full'] }),
  // JSON string[] of forbidden categories. NULL, never set, blocks nothing; a damaged value blocks
  // every category (`mcp/access/mcpSettingsSchema.ts`).
  blockedCategories: accessJsonColumn('blocked_categories'),
  // Forbidden individual tools, read the same way; a damaged value blocks every tool.
  blockedTools: accessJsonColumn('blocked_tools'),
  // NULL reads as false, so no install silently stops watching what an assistant runs.
  skipQueryTabs: integer('skip_query_tabs', { mode: 'boolean' }),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  // JSON string[] of tools left off until the user decides (stage `m07-mcp-tools-to-review`).
  toolsToReview: jsonColumn('tools_to_review')
});

/**
 * The audit trail of AI tool calls; no MCP tool may clear it. No CHECKs, since enums grow and
 * SQLite
 * widens one only by a rebuild. No foreign key: a call to a missing connection must be recorded.
 */
export const mcpActivity = sqliteTable('mcp_activity', {
  id: text('id').primaryKey(),
  type: text('type', { enum: ['session_init', 'tool_call'] }).notNull(),
  toolName: text('tool_name'),
  sessionId: text('session_id'),
  // Denormalized to outlive the session. Self-reported in `initialize`: a label, never an
  // authorisation.
  clientName: text('client_name'),
  clientVersion: text('client_version'),
  riskClass: text('risk_class', { enum: ['read', 'write', 'destructive'] }),
  connectionId: text('connection_id'),
  connectionName: text('connection_name'), // Denormalized — resolved at write, survives deletion
  dbName: text('db_name'),
  argsSummary: jsonColumn('args_summary'), // JSON Record<string, unknown>
  argsFull: jsonColumn('args_full'), // JSON, only under activityArgsMode 'full'
  outcome: text('outcome', {
    enum: ['success', 'error', 'denied_scope', 'rejected', 'expired', 'unknown', 'pending']
  }).notNull(),
  error: text('error'),
  approvalDecision: text('approval_decision', { enum: ['approved', 'rejected', 'expired'] }),
  // Epoch ms, so the approval latency is not rounded.
  approvalDecidedAt: integer('approval_decided_at'),
  approvalLatencyMs: integer('approval_latency_ms'),
  durationMs: integer('duration_ms'),
  operationLogId: text('operation_log_id'), // Soft link — the log row may be deleted
  tabId: text('tab_id'), // Soft link — the tab may be closed
  /** Epoch ms, raw: Drizzle's `timestamp` rounds to seconds and would misorder a burst. */
  createdAt: integer('created_at').notNull(),
  /** The operation and digests (stage `m07-mcp-activity-identity`); NULL with no operation. */
  operationId: text('operation_id'),
  submittedDigest: text('submitted_digest'),
  executedDigest: text('executed_digest'),
  modifiedByUser: integer('modified_by_user', { mode: 'boolean' })
});

// User-configurable code templates for collections.
export const snippets = sqliteTable('snippets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  code: text('code').notNull(),
  order: integer('order').notNull().default(0),
  isDefaultQuery: integer('is_default_query', { mode: 'boolean' }).default(false),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$defaultFn(() => new Date())
});

export const kv = sqliteTable('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
});

export type Theme = typeof themes.$inferSelect;
export type NewTheme = typeof themes.$inferInsert;

export type MCPActivityRow = typeof mcpActivity.$inferSelect;
export type NewMCPActivityRow = typeof mcpActivity.$inferInsert;

export type SnippetRow = typeof snippets.$inferSelect;
export type NewSnippetRow = typeof snippets.$inferInsert;
