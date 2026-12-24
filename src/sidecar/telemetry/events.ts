/**
 * All telemetry event names used across the app.
 * Add new events here to keep tracking centralized and discoverable.
 */
export const TelemetryEvents = {
  // App lifecycle
  APP_STARTED: 'app:started',
  APP_SHUTDOWN: 'app:shutdown',
  /** The first boot on this device. The activation funnel starts here. */
  APP_FIRST_RUN: 'app:first_run',
  /** The version changed since the last boot. How fast a release reaches people. */
  APP_UPDATED: 'app:updated',

  // Connections
  CONNECTION_CREATED: 'connection:created',
  CONNECTION_TESTED: 'connection:tested',
  CONNECTION_DELETED: 'connection:deleted',
  /** A saved connection was actually opened, which a created one may never be. */
  CONNECTION_OPENED: 'connection:opened',
  /** Write protection was configured on a connection, a database or a collection. */
  WRITE_PROTECTION_CONFIGURED: 'write_protection:configured',
  /** An Atlas service account was attached to a connection. */
  ATLAS_LINKED: 'atlas:linked',

  // Queries
  QUERY_EXECUTED: 'query:executed',
  QUERY_FAILED: 'query:failed',
  /** The user stopped a running query. Not a failure, and counted separately from one. */
  QUERY_CANCELLED: 'query:cancelled',

  // Writes
  /** A SQL grid's changes were applied. MongoDB's grid sends `document:edited`. */
  MUTATION_APPLIED: 'mutation:applied',

  // Export / Import
  EXPORT_COMPLETED: 'export:completed',
  IMPORT_COMPLETED: 'import:completed',
  /** An import that did not finish. `import:completed` alone cannot show a format that fails. */
  IMPORT_FAILED: 'import:failed',
  COLLECTION_COPIED: 'collection:copied',

  // Schema & Data
  SCHEMA_ANALYZED: 'schema:analyzed',
  /** A Database Map scan started: the whole database, a resume, or one collection. */
  DATABASE_MAP_SCANNED: 'database_map:scanned',
  DATA_GENERATED: 'data:generated',
  INDEX_CREATED: 'index:created',
  INDEX_DROPPED: 'index:dropped',
  VALIDATION_CONFIGURED: 'validation:configured',

  // Database and collection administration
  DATABASE_CREATED: 'database:created',
  DATABASE_DROPPED: 'database:dropped',
  COLLECTION_CREATED: 'collection:created',
  COLLECTION_DROPPED: 'collection:dropped',
  COLLECTION_CLEARED: 'collection:cleared',

  // Settings
  TELEMETRY_DISABLED: 'telemetry:disabled',

  // MCP
  MCP_TOGGLED: 'mcp:toggled',
  MCP_SESSION_STARTED: 'mcp:session_started',
  MCP_TOOL_CALLED: 'mcp:tool_called',
  /** A gated tool call put a decision in front of the user. */
  MCP_APPROVAL_REQUESTED: 'mcp:approval_requested',
  /** Carries `decision`, `inline` (was the AI still holding the call) and a bucketed latency. */
  MCP_APPROVAL_RESOLVED: 'mcp:approval_resolved',
  /** Nobody answered within the TTL, so it auto-rejected. */
  MCP_APPROVAL_EXPIRED: 'mcp:approval_expired',

  // UI / Features
  THEME_CHANGED: 'theme:changed',
  THEME_CREATED: 'theme:created',
  TAB_CREATED: 'tab:created',
  TAB_CLOSED: 'tab:closed',
  FAVORITE_SAVED: 'favorite:saved',
  PANEL_SPLIT: 'panel:split',
  WINDOW_DETACHED: 'window:detached',
  PREFERENCE_CHANGED: 'preference:changed',

  // Everything below arrives through `telemetryRouter`, which accepts only the names in
  // `rendererEvents.ts` and parses each payload with that event's schema. See that file for why
  // the channel is closed at both ends.
  RESULT_VIEW_CHANGED: 'result:view_changed',
  EXPLAIN_OPENED: 'explain:opened',
  DOCUMENT_EDITED: 'document:edited',
  DOCUMENT_DELETED: 'document:deleted',
  AGG_BUILDER_OPENED: 'agg_builder:opened',
  AGG_BUILDER_STAGE_ADDED: 'agg_builder:stage_added',
  /** Fired by the sidecar when a chart config is PERSISTED, not when its type is picked. */
  CHART_CREATED: 'chart:created',
  CLUSTER_MONITOR_OPENED: 'cluster_monitor:opened',
  USERS_OPENED: 'users:opened',

  // The rollup. One event per DISTINCT action per window, never one per use.
  SHORTCUT_USED: 'shortcut:used',
  AUTOCOMPLETE_ACCEPTED: 'autocomplete:accepted',
  PALETTE_USED: 'palette:used'
} as const;

// The bucketing helpers send a range, never an exact value, for privacy.

export function durationBucket(ms: number): string {
  if (ms < 100) return '<100ms';
  if (ms < 1000) return '100ms-1s';
  if (ms < 5000) return '1s-5s';
  if (ms < 30000) return '5s-30s';
  return '>30s';
}

export function docCountBucket(count: number): string {
  if (count < 100) return '<100';
  if (count < 1000) return '100-1k';
  if (count < 10000) return '1k-10k';
  if (count < 100000) return '10k-100k';
  return '>100k';
}

export function errorCategory(message: string): string {
  const lower = message.toLowerCase();
  // Check 'permission' / 'not authorized' before 'auth' — "not authorized" contains the
  // substring "auth" and would otherwise be misclassified as an auth error.
  if (lower.includes('permission') || lower.includes('not authorized')) return 'permission';
  if (lower.includes('authentication') || lower.includes('auth') || lower.includes('unauthorized'))
    return 'auth';
  if (lower.includes('timeout') || lower.includes('timed out')) return 'timeout';
  if (lower.includes('econnrefused') || lower.includes('enotfound') || lower.includes('network'))
    return 'network';
  if (lower.includes('syntax') || lower.includes('unexpected token') || lower.includes('parse'))
    return 'syntax';
  if (lower.includes('cancelled') || lower.includes('canceled')) return 'cancelled';
  return 'other';
}

/**
 * What a query did, from the methods the proxy watched it call: not a substring test over the
 * source, which counts commented-out calls and misses aliases. `dbProxy` records the resolved call,
 * so bracket notation and runtime names arrive the same. `operation` is the first method called (a
 * tab almost always holds one statement); `operation_count` marks when that is approximate. A query
 * that reached no collection reports `none`. Method names only; no collection, database or field
 * name.
 */
export function queryShape(operations: string[]): {
  operation: string;
  operation_count: number;
} {
  return {
    operation: operations[0] ?? 'none',
    operation_count: operations.length
  };
}

/**
 * One preference write, as `preference:changed`.
 *
 * This is how a wrong DEFAULT gets found: if most people turn something off, the default is the
 * bug.
 *
 * The value is safe to send unredacted because every preference behind this helper is a boolean,
 * a bounded number or one of the app's own enums — `iso`/`local`/`relative`/`unix`, `table`/
 * `tree`. None of them can hold text a user typed. A preference that ever could must not be
 * passed here, which is why this takes a narrow union rather than `unknown`.
 */
export function preferenceChange(
  preference: string,
  value: boolean | number | string | null
): { preference: string; value: boolean | number | string } {
  return { preference, value: value === null ? 'none' : value };
}

export function sampleSizeBucket(size: number): string {
  if (size < 100) return '<100';
  if (size < 500) return '100-500';
  if (size < 1000) return '500-1k';
  if (size < 5000) return '1k-5k';
  return '>5k';
}
