/**
 * The tab types that are not a query: cluster monitor, user management, markdown and the JSON
 * viewer. Fixtures are the only way to see their hard-to-reach states side by side.
 */

import type { MCPPendingApproval } from '@renderer/data/queries/mcp';
import { redisBulkConfirm } from '@renderer/workspace/providers/redis/redisBulkConfirm';
import { redisWriteConfirm } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import { sqlWriteConfirm } from '@renderer/workspace/providers/sql/sqlWriteConfirm';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { RedisApplyAnswer } from '@shared/providers/redis/redisApply';
import type { RedisBulkReview, RedisBulkSummary } from '@shared/providers/redis/redisBulk';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { Meta, StoryObj } from '@storybook/react';
import {
  ANALYTICS_ID,
  ANALYTICS_POSTGRESQL,
  ANALYTICS_SUMMARY,
  ATLAS_CONFIG_SET,
  CAPABILITY_ATLAS_MANAGED,
  CAPABILITY_ATLAS_READONLY,
  CAPABILITY_AUTH_DISABLED,
  CAPABILITY_SELF_ONLY,
  CONNECTIONS,
  EVENTS_CH_ID,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  idleServerStatus,
  MCP_SETTINGS_ON,
  mockError,
  movingServerStatus,
  NEVER_RESOLVE,
  PENDING_APPROVALS,
  profileRoutesOf,
  SESSIONS_REDIS,
  SESSIONS_REDIS_ID,
  SESSIONS_REDIS_SUMMARY,
  SHOP_SQLITE,
  SHOP_SQLITE_ID,
  SHOP_SQLITE_SUMMARY
} from '../../../.storybook/fixtures';
import {
  CH_SNAPSHOT_SINGLE,
  CLICKHOUSE_CLUSTER_MONITOR,
  chQueryLogBySort,
  movingClickhouseOperations,
  movingClickhouseSnapshot
} from '../../../.storybook/fixtures/monitoringClickhouse';
import {
  movingPostgresqlOperations,
  movingPostgresqlSnapshot,
  PG_MONITOR_DATABASES,
  PG_OPERATIONS_OWN,
  PG_SNAPSHOT_PLAIN_STANDBY,
  PG_STATEMENTS_MISSING,
  POSTGRESQL_CLUSTER_MONITOR,
  pgStatementsBySort
} from '../../../.storybook/fixtures/monitoringPostgresql';
import {
  movingRedisSnapshot,
  RD_OPERATIONS,
  RD_SLOW_LOG,
  REDIS_CLUSTER_MONITOR
} from '../../../.storybook/fixtures/monitoringRedis';
import {
  CLUSTER_MONITOR,
  JSON_VIEWER,
  MARKDOWN,
  MCP_QUERY_REVIEW,
  POSTGRESQL_DRAFT,
  USER_MANAGEMENT
} from '../../../.storybook/fixtures/workspaces';
import {
  CLICKHOUSE_DRAFT_CAPPED,
  CLICKHOUSE_DRAFT_CHART,
  CLICKHOUSE_DRAFT_ERROR,
  CLICKHOUSE_DRAFT_PARAMETER_DATES,
  CLICKHOUSE_DRAFT_PARAMETERS,
  CLICKHOUSE_DRAFT_PLAN_ANALYZE,
  CLICKHOUSE_DRAFT_PLAN_FULL,
  CLICKHOUSE_DRAFT_PLAN_PRUNED,
  CLICKHOUSE_DRAFT_STOPPED,
  CLICKHOUSE_DRAFT_VALUES
} from '../../../.storybook/fixtures/workspacesClickhouse';
import {
  ACCOUNTS_EDIT,
  CLICKHOUSE_ACCOUNTS,
  CLICKHOUSE_COMMITTED_ANSWER,
  CLICKHOUSE_CONFLICT_ANSWER,
  CLICKHOUSE_PARTIAL_ANSWER,
  CLICKHOUSE_QUEUED_ANSWER,
  CLICKHOUSE_UNKNOWN_ANSWER,
  clickhousePreviewOf
} from '../../../.storybook/fixtures/workspacesClickhouseEdits';
import {
  CLICKHOUSE_WRITE_DELETE,
  CLICKHOUSE_WRITE_INSERT,
  CLICKHOUSE_WRITE_QUEUED,
  CLICKHOUSE_WRITE_REFUSED,
  CLICKHOUSE_WRITE_UNKNOWN
} from '../../../.storybook/fixtures/workspacesClickhouseWrites';
import {
  POSTGRESQL_PLAN_HISTORY,
  planHistoryPushes,
  sqliteExplainRun
} from '../../../.storybook/fixtures/workspacesPlanHistory';
import {
  PARAMETER_TYPES_ANSWER,
  POSTGRESQL_DRAFT_CANCELLED,
  POSTGRESQL_DRAFT_CHART,
  POSTGRESQL_DRAFT_CHART_ROUNDED,
  POSTGRESQL_DRAFT_COMPLETE,
  POSTGRESQL_DRAFT_DOCUMENTS,
  POSTGRESQL_DRAFT_EMPTY,
  POSTGRESQL_DRAFT_ERROR,
  POSTGRESQL_DRAFT_FORMAT,
  POSTGRESQL_DRAFT_JSON,
  POSTGRESQL_DRAFT_NOT_SAVED,
  POSTGRESQL_DRAFT_OVERSIZED_WINDOW,
  POSTGRESQL_DRAFT_PARAMETER_TYPES,
  POSTGRESQL_DRAFT_PARAMETERS,
  POSTGRESQL_DRAFT_PINNED,
  POSTGRESQL_DRAFT_RESULT,
  POSTGRESQL_DRAFT_REVIEW,
  POSTGRESQL_DRAFT_RUNNING,
  POSTGRESQL_DRAFT_SIZE_LIMIT,
  POSTGRESQL_DRAFT_SOURCED,
  POSTGRESQL_DRAFT_STATEMENTS,
  POSTGRESQL_DRAFT_VALUES,
  POSTGRESQL_DRAFT_WINDOW,
  POSTGRESQL_DRAFT_WINDOW_EDITED,
  REVIEW_SQL,
  STATEMENTS_SQL
} from '../../../.storybook/fixtures/workspacesPostgresql';
import {
  CONFLICT_ANSWER,
  INBOX_EDIT,
  POSTGRESQL_INBOX,
  POSTGRESQL_TICKETS,
  POSTGRESQL_TICKETS_FULLSCREEN,
  POSTGRESQL_TICKETS_WINDOW,
  previewOf,
  TICKETS_EDIT,
  UNKNOWN_ANSWER
} from '../../../.storybook/fixtures/workspacesPostgresqlEdits';
import {
  POSTGRESQL_DRAFT_PLAN,
  POSTGRESQL_DRAFT_PLAN_WRITE
} from '../../../.storybook/fixtures/workspacesPostgresqlPlans';
import {
  POSTGRESQL_SCRIPT_CONTINUED,
  POSTGRESQL_SCRIPT_DRAFT,
  POSTGRESQL_SCRIPT_FAILED,
  POSTGRESQL_SCRIPT_PREVIOUS,
  POSTGRESQL_SCRIPT_RESULT,
  POSTGRESQL_SCRIPT_REVIEW_DRAFT,
  POSTGRESQL_SCRIPT_REVIEW_IN_TRANSACTION,
  POSTGRESQL_SCRIPT_ROLLED_BACK,
  POSTGRESQL_SCRIPT_RUNNING,
  POSTGRESQL_SCRIPT_STOPPED,
  POSTGRESQL_SCRIPT_UNKNOWN,
  SCRIPT_OPERATION_ID,
  SCRIPT_REVIEW_REASONS,
  SCRIPT_REVIEW_SQL
} from '../../../.storybook/fixtures/workspacesPostgresqlScripts';
import {
  COMMITTING_OPERATION_ID,
  DESTRUCTIVE_SQL,
  POSTGRESQL_WRITE_COMMAND,
  POSTGRESQL_WRITE_COMMITTING,
  POSTGRESQL_WRITE_DESTRUCTIVE,
  POSTGRESQL_WRITE_LIMITED,
  POSTGRESQL_WRITE_RESTORED,
  POSTGRESQL_WRITE_RETURNING,
  POSTGRESQL_WRITE_REVIEW,
  POSTGRESQL_WRITE_ROLLED_BACK,
  POSTGRESQL_WRITE_UNKNOWN,
  REVIEW_WRITE_SQL
} from '../../../.storybook/fixtures/workspacesPostgresqlWrites';
import {
  REDIS_KEYS,
  REDIS_KEYS_OTHER_TYPE,
  REDIS_SCAN_PAGE,
  redisInspectorReadFrom,
  redisKeyFactsFrom
} from '../../../.storybook/fixtures/workspacesRedis';
import {
  SQLITE_DRAFT_ERROR,
  SQLITE_DRAFT_PARAMETERS,
  SQLITE_DRAFT_PLAN,
  SQLITE_DRAFT_VALUES,
  SQLITE_SCRIPT_FAILED
} from '../../../.storybook/fixtures/workspacesSqlite';
import {
  SQLITE_GIFT_WRAP,
  SQLITE_GIFT_WRAP_EDIT,
  SQLITE_ORDERS,
  SQLITE_ORDERS_EDIT,
  sqlitePreviewOf
} from '../../../.storybook/fixtures/workspacesSqliteEdits';
import {
  SQLITE_WRITE_INSERT,
  SQLITE_WRITE_ROLLED_BACK,
  SQLITE_WRITE_UNKNOWN
} from '../../../.storybook/fixtures/workspacesSqliteWrites';
import {
  CLICKHOUSE_RUN_PROFILE,
  POSTGRESQL_DRAFT_PLAN_CTE,
  POSTGRESQL_DRAFT_PLAN_ESTIMATE,
  POSTGRESQL_DRAFT_PLAN_LARGE,
  POSTGRESQL_DRAFT_PLAN_PARALLEL,
  POSTGRESQL_DRAFT_PLAN_SPILL,
  POSTGRESQL_DRAFT_PLAN_TOP_N
} from '../../../.storybook/fixtures/workspacesSqlPlans';
import type { MockWorld, SubscriptionDriver } from '../../../.storybook/mocks/trpc';
import { FULL_MINUTE } from '../../../.storybook/monitorSteps';
import {
  caret,
  click,
  command,
  confirm,
  doubleClick,
  fill,
  focus,
  press,
  rightClick,
  type SceneStep,
  scrollTo,
  typeInEditor,
  wait,
  waitFor
} from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Tab Views', ...fullscreen };
export default meta;

/** A replica set under load: a read queue, a lagging secondary, a full cache and a long scan. */
export const ClusterMonitor: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  // A moving serverStatus: sparklines and rates need successive `collectedAt` values.
  world: { 'monitoring.getServerStatus': movingServerStatus() }
});

/**
 * With history: three Pause and Resume pairs refetch through the app's own path, ending resumed.
 */
export const ClusterMonitorWithHistory: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { 'monitoring.getServerStatus': movingServerStatus() },
  steps: [
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]'),
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]'),
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]')
  ]
});

/** Paused: the button's verb, icon and tint are the only signs the numbers stopped. */
export const ClusterMonitorPaused: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { 'monitoring.getServerStatus': movingServerStatus() },
  steps: [
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]'),
    click('[aria-label="Pause monitoring"]')
  ]
});

/** Idle: uneven card heights, no replica set, and no tickets, which must not read as `0 free`. */
export const ClusterMonitorIdle: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { 'monitoring.getServerStatus': idleServerStatus() },
  steps: [
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]'),
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]'),
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]')
  ]
});

/**
 * The Operations view behind the Metrics and Operations toggle; a table, so it breaks narrow first.
 */
export const ClusterMonitorOperations: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { 'monitoring.getServerStatus': movingServerStatus() },
  steps: [click('[data-testid="monitor-view-operations"]')]
});

/** An operation opened; below the 540px floor its row is two short lines. */
export const ClusterMonitorOperationsOpen: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { 'monitoring.getServerStatus': movingServerStatus() },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('[aria-label="Live operations"] tbody tr'),
    wait(200)
  ]
});

/** The Profiler mode and its toolbar; each query is a stacked row below the floor. */
export const ClusterMonitorProfiler: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { 'monitoring.getServerStatus': movingServerStatus() },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('input[aria-label="Profiler"]'),
    wait(300)
  ]
});

/** The profiler off (`level: 0`): the screen explains and offers to enable it. */
export const ClusterMonitorProfilerOff: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: {
    'monitoring.getServerStatus': movingServerStatus(),
    'monitoring.getProfilerStatus': { level: 0, slowms: 100 }
  },
  // The Profiler segment too: the operations view opens in Live.
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('input[aria-label="Profiler"]'),
    wait(300)
  ]
});

/** The user lacks `clusterMonitor`: the tab names the missing privilege. */
export const ClusterMonitorUnauthorized: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: {
    'monitoring.getServerStatus': mockError(
      'Not authorized to view server status. The connected user needs the clusterMonitor role.'
    )
  }
});

/** Full access: four users, seven roles, both manageable. */
export const UserManagement: StoryObj = scene({ workspace: USER_MANAGEMENT });

/** The Roles tab with a role open; the whole row is the click target. */
export const UserManagementRoles: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  steps: [click('[aria-label="Roles"]'), click('[data-role-key="shop.shopOperator"]')]
});

/** The heaviest built-in role in the list: `restore`, 17 groups and 125 actions. */
export const UserManagementRoleHeavy: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  steps: [click('[aria-label="Roles"]'), click('[data-role-key="admin.restore"]')]
});

/** The connected user cannot see anyone but itself. */
export const UserManagementSelfOnly: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  world: { 'users.getCapability': CAPABILITY_SELF_ONLY }
});

/** An Atlas cluster with API keys configured — CRUD goes through the Admin API. */
export const UserManagementAtlas: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  world: {
    'users.getCapability': CAPABILITY_ATLAS_MANAGED,
    'atlas.getConfigState': ATLAS_CONFIG_SET
  }
});

/** The same cluster with no keys: read-only, with the call to action that fixes it. */
export const UserManagementAtlasReadonly: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  world: { 'users.getCapability': CAPABILITY_ATLAS_READONLY }
});

/** A server running without access control at all. */
export const UserManagementAuthDisabled: StoryObj = scene({
  workspace: USER_MANAGEMENT,
  world: { 'users.getCapability': CAPABILITY_AUTH_DISABLED }
});

/** Markdown with headings, a fenced code block, a table and a task list. */
export const Markdown: StoryObj = scene({ workspace: MARKDOWN });

/** A read-only JSON tab — where an explain plan opened from the result header lands. */
export const JsonViewer: StoryObj = scene({ workspace: JSON_VIEWER });

/** A PostgreSQL draft with Browse's SELECT; nothing runs. */
const POSTGRESQL_DRAFT_WORLD = {
  // Every profile route, so the world serves its MongoDB connections too.
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    ANALYTICS_SUMMARY
  ],
  // The PostgreSQL profile's view; the MongoDB ones as the world serves them.
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === ANALYTICS_ID
      ? ANALYTICS_POSTGRESQL
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

export const PostgresqlDraft: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT,
  world: POSTGRESQL_DRAFT_WORLD
});

/** Pause and Resume three times: three refetches, so the rates and the sparklines draw. */
const BUILD_HISTORY: SceneStep[] = [
  click('[aria-label="Pause monitoring"]'),
  click('[aria-label="Resume monitoring"]'),
  click('[aria-label="Pause monitoring"]'),
  click('[aria-label="Resume monitoring"]'),
  click('[aria-label="Pause monitoring"]'),
  click('[aria-label="Resume monitoring"]')
];

/**
 * PostgreSQL: a primary with two standbys, one behind, two lock waiters and one idle in
 * transaction.
 */
export const ClusterMonitorPostgresql: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES
  },
  steps: BUILD_HISTORY
});

/** A full minute of history in the 1m window, so every chart draws edge to edge. */
export const ClusterMonitorPostgresqlFullCharts: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES
  },
  steps: FULL_MINUTE
});

/** The PostgreSQL Operations view, following a waiter's blocked-by link to the open blocker. */
export const ClusterMonitorPostgresqlOperations: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES,
    'monitoring.operations': movingPostgresqlOperations()
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('[aria-label="Show the blocking session 51907"]')
  ]
});

/** A role without pg_monitor: its own sessions only, with a notice. */
export const ClusterMonitorPostgresqlOperationsOwnSessions: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(PG_SNAPSHOT_PLAIN_STANDBY),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES,
    'monitoring.operations': movingPostgresqlOperations(PG_OPERATIONS_OWN)
  },
  steps: [click('[data-testid="monitor-view-operations"]')]
});

/** Terminate's destructive confirm for the session holding the lock. */
export const ClusterMonitorPostgresqlTerminate: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES,
    'monitoring.operations': movingPostgresqlOperations()
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('[aria-label="More actions for session 51907"]'),
    click('[role="menuitem"]')
  ]
});

/** The Statements mode with the monthly report; another role's text is hidden. */
export const ClusterMonitorPostgresqlStatements: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES,
    'monitoring.operations': movingPostgresqlOperations(),
    'monitoring.statements': pgStatementsBySort()
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('input[aria-label="Statements"]'),
    click('[aria-label="Statements"] tbody tr')
  ]
});

/** No pg_stat_statements: the steps to enable it, which Monghoul never runs. */
export const ClusterMonitorPostgresqlStatementsMissing: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(PG_SNAPSHOT_PLAIN_STANDBY),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES,
    'monitoring.operations': movingPostgresqlOperations(PG_OPERATIONS_OWN),
    'monitoring.statements': PG_STATEMENTS_MISSING
  },
  steps: [click('[data-testid="monitor-view-operations"]'), click('input[aria-label="Statements"]')]
});

export const ClusterMonitorPostgresqlPlainRole: StoryObj = scene({
  workspace: POSTGRESQL_CLUSTER_MONITOR,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'monitoring.snapshot': movingPostgresqlSnapshot(PG_SNAPSHOT_PLAIN_STANDBY),
    'monitoring.listMonitorDatabases': PG_MONITOR_DATABASES
  },
  steps: BUILD_HISTORY
});

// Cluster monitor on ClickHouse.

const CLICKHOUSE_MONITOR_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    EVENTS_CH_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === EVENTS_CH_ID
      ? EVENTS_CLICKHOUSE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'monitoring.listMonitorDatabases': { databases: [] }
};

/** ClickHouse: three replicas, one behind with 612 parts, so two chips warn. */
export const ClusterMonitorClickhouse: StoryObj = scene({
  workspace: CLICKHOUSE_CLUSTER_MONITOR,
  world: { ...CLICKHOUSE_MONITOR_WORLD, 'monitoring.snapshot': movingClickhouseSnapshot() },
  steps: BUILD_HISTORY
});

/** No READ ON REMOTE: the connected replica only, with the missing grants named. */
export const ClusterMonitorClickhouseSingleNode: StoryObj = scene({
  workspace: CLICKHOUSE_CLUSTER_MONITOR,
  world: {
    ...CLICKHOUSE_MONITOR_WORLD,
    'monitoring.snapshot': movingClickhouseSnapshot(CH_SNAPSHOT_SINGLE)
  },
  steps: BUILD_HISTORY
});

/** ClickHouse operations, longest first; Kill only on the connected replica's rows. */
export const ClusterMonitorClickhouseOperations: StoryObj = scene({
  workspace: CLICKHOUSE_CLUSTER_MONITOR,
  world: {
    ...CLICKHOUSE_MONITOR_WORLD,
    'monitoring.snapshot': movingClickhouseSnapshot(),
    'monitoring.operations': movingClickhouseOperations()
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('[aria-label="Live operations"] tbody tr')
  ]
});

/** The query log mode with a failed "too many parts" insert open. */
export const ClusterMonitorClickhouseQueryLog: StoryObj = scene({
  workspace: CLICKHOUSE_CLUSTER_MONITOR,
  world: {
    ...CLICKHOUSE_MONITOR_WORLD,
    'monitoring.snapshot': movingClickhouseSnapshot(),
    'monitoring.operations': movingClickhouseOperations(),
    'monitoring.statements': chQueryLogBySort()
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('input[aria-label="Query log"]'),
    click('[aria-label="Query log"] tbody tr:nth-child(2)')
  ]
});

// Cluster monitor on Redis.

const REDIS_MONITOR_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    SESSIONS_REDIS_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SESSIONS_REDIS_ID
      ? SESSIONS_REDIS
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'monitoring.listMonitorDatabases': { databases: [] }
};

/** Redis: a master and one replica, memory at 82% of maxmemory. */
export const ClusterMonitorRedis: StoryObj = scene({
  workspace: REDIS_CLUSTER_MONITOR,
  world: { ...REDIS_MONITOR_WORLD, 'monitoring.snapshot': movingRedisSnapshot() },
  steps: BUILD_HISTORY
});

/** Redis clients, blocked first; Kill names the client by id and address. */
export const ClusterMonitorRedisOperations: StoryObj = scene({
  workspace: REDIS_CLUSTER_MONITOR,
  world: {
    ...REDIS_MONITOR_WORLD,
    'monitoring.snapshot': movingRedisSnapshot(),
    'monitoring.operations': RD_OPERATIONS
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('[aria-label="Live operations"] tbody tr')
  ]
});

/** The slow log; the CONFIG SET row hides its password. */
export const ClusterMonitorRedisSlowLog: StoryObj = scene({
  workspace: REDIS_CLUSTER_MONITOR,
  world: {
    ...REDIS_MONITOR_WORLD,
    'monitoring.snapshot': movingRedisSnapshot(),
    'monitoring.operations': RD_OPERATIONS,
    'monitoring.statements': RD_SLOW_LOG
  },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    click('input[aria-label="Slow log"]'),
    click('table[aria-label="Slow log"] tbody tr:nth-child(3)')
  ]
});

/** The statements of `text` split at each `;`, as the sidecar's analysis answers. */
function analysisOf(text: string): SqlAnalysis {
  const statements: { startUtf16: number; endUtf16: number }[] = [];
  let from = 0;
  for (let at = text.indexOf(';'); at !== -1; at = text.indexOf(';', at + 1)) {
    let start = from;
    while (start < at && /\s/.test(text[start] ?? '')) start++;
    statements.push({ startUtf16: start, endUtf16: at });
    from = at + 1;
  }
  return {
    sourceHash: 'story',
    requestRevision: 1,
    statements: statements.map((range) => ({
      ...range,
      command: 'SELECT',
      statementClass: 'read',
      allowed: true,
      requiresDestructiveReview: false
    })),
    diagnostics: [],
    selection: { state: 'refused', reasonCode: 'EMPTY_QUERY' }
  };
}

/** Three statements with the caret in the second: the band marks it. */
export const PostgresqlDraftStatementBand: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_STATEMENTS,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'providerTabs.analyzeSql': (input: { text: string }) => analysisOf(input.text ?? STATEMENTS_SQL)
  },
  steps: [wait(700), caret(4, 6), wait(200)]
});

/** MongoDB's date helper on a SQL draft, in PostgreSQL's words: a range on column_name. */
export const PostgresqlDraftDateHelper: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-testid="date-helper-btn"]'), wait(300)]
});

/** Format on a SQL draft: the focused editor shows the Format button. */
const FORMAT_WORLD = {
  ...POSTGRESQL_DRAFT_WORLD,
  // A format is an edit, so the draft saves 250 ms later.
  'providerTabs.updateRequest': () => ({ status: 'saved' as const, requestRevision: 2 })
};

export const PostgresqlFormat: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_FORMAT,
  world: FORMAT_WORLD,
  steps: [wait(500), caret(1, 8), wait(200)]
});

/** After Ctrl+S: each clause on its own line, every word in the case it was typed. */
export const PostgresqlFormatted: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_FORMAT,
  world: FORMAT_WORLD,
  steps: [wait(500), caret(1, 8), command('editor.format'), wait(1500)]
});

const PARAMETER_TYPES_WORLD = {
  ...FORMAT_WORLD,
  'providerTabs.describeParameters': PARAMETER_TYPES_ANSWER
};

/** The parameter strip: `$1` saved, `$2` not entered. */
export const PostgresqlParameters: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PARAMETERS,
  world: FORMAT_WORLD,
  steps: [wait(500)]
});

/** Server-typed parameters: a bad integer marked, an enum, a boolean and an unknown type. */
export const PostgresqlParameterTypes: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PARAMETER_TYPES,
  world: PARAMETER_TYPES_WORLD,
  steps: [wait(500), focus('[data-parameter="5"] [data-testid="edit-value"]'), wait(400)]
});

/** `$2`'s calendar, which the server's `timestamp with time zone` gives it. */
export const PostgresqlParameterCalendar: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PARAMETER_TYPES,
  world: PARAMETER_TYPES_WORLD,
  // The focus in the strip asks for the types; then `$2` has its calendar.
  steps: [
    wait(500),
    focus('[data-parameter="5"] [data-testid="edit-value"]'),
    wait(400),
    click('[data-parameter="2"] [data-testid="edit-date-picker-btn"]'),
    wait(400)
  ]
});

/** Run with `$2` empty: nothing runs, a warning names it, and its field takes the focus. */
export const PostgresqlParametersMissing: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PARAMETERS,
  world: FORMAT_WORLD,
  steps: [wait(500), click('[data-testid="query-run-btn"]'), wait(400)]
});

/** Another window saved first: the conflict banner offers Use theirs and Use mine. */
export const PostgresqlDraftConflict: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'providerTabs.updateRequest': (input: { request: SqlRequest }) => ({
      status: 'conflict' as const,
      code: 'REQUEST_CONFLICT' as const,
      requestRevision: 2,
      // The other window's text: the same SELECT with another limit.
      request: { ...input.request, text: input.request.text.replace('LIMIT 50', 'LIMIT 100') }
    })
  },
  // The save waits 250 ms after the last change.
  steps: [caret(4, Number.POSITIVE_INFINITY), typeInEditor('\nLIMIT 50'), wait(800)]
});

/** A capped read: `1,000+ rows`, `capped`, the time and the grid. */
export const PostgresqlDraftResult: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A later window: rows 2,001 to 3,000 with the paging controls. */
export const PostgresqlDraftWindow: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_WINDOW,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A later window after an edit: a `Previous result` badge and no window bar. */
export const PostgresqlDraftWindowEdited: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_WINDOW_EDITED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A window starting on an oversized row; Next rows goes on from the row after. */
export const PostgresqlDraftOversizedWindow: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_OVERSIZED_WINDOW,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A read that failed: the error once, with its code, SQLSTATE and hint, Copy error and Retry. */
export const PostgresqlDraftError: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_ERROR,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A run over an edited draft: Stop, the run-phase line and `Previous result`. */
export const PostgresqlDraftRunning: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RUNNING,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The same run waiting for an admission slot. */
export const PostgresqlDraftWaitingForSlot: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RUNNING,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'operations.listOperations': [
      {
        id: 'op-next',
        kind: 'query',
        status: 'running',
        progress: null,
        title: 'Query on warehouse',
        progressDescription: 'Waiting for a slot',
        createdAt: new Date(Date.now() - 2300).toISOString(),
        connectionId: 'conn-analytics',
        cancellable: true,
        waitingForSlot: true
      }
    ]
  }
});

/** A result cell's menu. */
export const PostgresqlResultCellMenu: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [rightClick('[data-testid="cell total, row 2"]'), wait(200)]
});

/** A column header's menu. */
export const PostgresqlResultHeaderMenu: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [rightClick('[data-testid="table-header-c4"]'), wait(200)]
});

/** The find bar over a SQL result: non-matching rows dimmed. */
export const PostgresqlResultFind: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    click('[data-testid="result-search-btn"]'),
    fill('[data-testid="result-search-input"]', 'cancelled'),
    wait(600)
  ]
});

/** Two selected rows: the checkboxes, the selected band and MongoDB's selection bar. */
export const PostgresqlResultSelection: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[aria-label="Select row 2"]'), click('[aria-label="Select row 3"]'), wait(200)]
});

/** The Row Diff of two selected rows: MongoDB's Document Diff window, with exact values. */
export const PostgresqlResultDiff: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    click('[aria-label="Select row 2"]'),
    click('[aria-label="Select row 3"]'),
    click('[data-testid="selection-diff-btn"]'),
    wait(800)
  ]
});

/** The preview drawer of the focused row (Ctrl or Cmd+I). */
export const PostgresqlResultPreview: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  // The arrow keys focus a cell, as a user does: the first focuses row 1, the next moves to row 2.
  steps: [
    press('[data-testid="table-view-container"]', 'ArrowDown'),
    press('[data-testid="table-view-container"]', 'ArrowDown'),
    command('result.togglePreview'),
    wait(300)
  ]
});

// The SQL result states.

/** A read that returned all its rows: `50 rows` and the pagination bar with no cap. */
export const PostgresqlDraftComplete: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_COMPLETE,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The complete read with `status` pinned at the left, as Pin Column leaves it. */
export const PostgresqlDraftPinned: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PINNED,
  world: POSTGRESQL_DRAFT_WORLD
});

/**
 * A column header's menu over the previous result of an edited draft: the rows that run a new
 * query are off, each with its reason written under it.
 */
export const PostgresqlPreviousResultHeaderMenu: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_WINDOW_EDITED,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [rightClick('[data-testid="table-header-c4"]'), wait(200)]
});

/** A read with no rows: the header and `No rows matched this query.` */
export const PostgresqlDraftEmpty: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_EMPTY,
  world: POSTGRESQL_DRAFT_WORLD
});

/** Every value category of `showcase.value_types`. */
export const PostgresqlDraftValues: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_VALUES,
  world: POSTGRESQL_DRAFT_WORLD
});

/** An assistant's PostgreSQL read under review: Approve and run, and Reject. */
export const PostgresqlDraftReview: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_REVIEW,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [
      {
        ...PENDING_APPROVALS[0]!,
        id: 'apr-pg-review',
        toolName: 'query_execute',
        risk: 'write' as const,
        summary: 'An AI assistant wants to run a read query on Analytics / warehouse.',
        presentation: {
          title: 'Run a read (SELECT) on Analytics / warehouse',
          consequence: 'The query reads rows. It changes nothing.',
          verb: 'Run query'
        },
        argsPreview: { code: REVIEW_SQL },
        tabId: 'tab-pg-review',
        operationId: 'op-pg-review',
        connectionId: 'conn-analytics',
        connectionName: 'Analytics',
        dbName: 'warehouse',
        destructiveHints: [],
        writeProtection: undefined
      }
    ]
  }
});

/** `showcase.documents`: JSON values draw a nested preview; scalars stay text. */
export const PostgresqlDraftDocuments: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_DOCUMENTS,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A click on a JSON cell opens MongoDB's nested viewer under its row, as on a MongoDB tab. */
export const PostgresqlDraftDocumentsExpanded: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_DOCUMENTS,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-testid="cell doc, row 2"]'), wait(300)]
});

/** The export menu of a SQL result: MongoDB's, with the loaded rows only. */
export const PostgresqlDraftExport: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-testid="result-export-btn"]'), wait(300)]
});

/** A read the 8 MiB result limit stopped: `9 rows` and the `size limit` badge. */
export const PostgresqlDraftSizeLimit: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_SIZE_LIMIT,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The JSON view of a read: the lossless `{columns, rows, completeness}`. */
export const PostgresqlDraftJson: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_JSON,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A run in flight after Stop: `Stopping` until the server confirms. */
export const PostgresqlDraftStopping: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RUNNING,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    // The server has not confirmed the stop yet.
    'tab.stopOperation': NEVER_RESOLVE
  },
  steps: [click('[data-testid="query-stop-btn"]'), wait(300)]
});

/** A read the user stopped, confirmed by the server. */
export const PostgresqlDraftCancelled: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_CANCELLED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A reopened draft whose rows were kept off disk: the columns, and the rows were not saved. */
export const PostgresqlDraftNotSaved: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_NOT_SAVED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The inspector of a cut value; a double-click on a non-editable cell warns. */
export const PostgresqlValueInspectorCut: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_VALUES,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    rightClick('[data-testid="cell label, row 4"]'),
    wait(200),
    click('[data-testid="menu-item-result.inspectValue"] button'),
    wait(300)
  ]
});

/** A row number's menu: Copy Row as TSV and as JSON, and Select Row. */
export const PostgresqlResultRowMenu: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  // The third row's number cell (the header row is row 1 of the grid).
  steps: [rightClick('[role="row"][aria-rowindex="4"] [aria-colindex="1"]'), wait(200)]
});

/** The result menu from a right-click on the grid's empty area. */
export const PostgresqlResultBackgroundMenu: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [rightClick('[data-testid="table-scroll"]'), wait(200)]
});

/** Export Loaded Results opens MongoDB's export menu on Loaded, with TSV. */
export const PostgresqlResultBackgroundExport: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    rightClick('[data-testid="table-scroll"]'),
    wait(200),
    click('button[aria-label="Export Loaded Results"]'),
    wait(300)
  ]
});

/** Open Table, when every column comes from one table. */
export const PostgresqlResultOpenTable: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_SOURCED,
  world: POSTGRESQL_DRAFT_WORLD,
  // A cell's menu holds Open Table too.
  steps: [rightClick('[data-testid="cell id, row 1"]'), wait(200)]
});

/** The world of a SQL result's lookups: column sources and a declared key. */
const POSTGRESQL_LOOKUP_WORLD = {
  ...POSTGRESQL_DRAFT_WORLD,
  'providerTabs.resultSources': () =>
    Object.fromEntries(
      ['id', 'customer_id', 'status', 'total', 'placed_at'].map((column, i) => [
        `c${i}`,
        { collection: 'sales.orders', column }
      ])
    ),
  'databaseMap.getHints': {
    relationships: [
      {
        id: 'catalog:sales.orders:orders_customer_id_fkey',
        source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id'] },
        target: { collection: 'sales.customers', path: 'id', columns: ['id'] },
        shown: 'verified' as const,
        summary: 'Declared foreign key orders_customer_id_fkey.',
        many: false,
        as: 'customers'
      }
    ],
    scannedAt: '2026-10-22T13:00:00.000Z'
  },
  'databaseMap.followReference': (input: { value: unknown }) => ({
    document: {
      id: Number(input.value),
      name: 'Lena Ortiz',
      email: 'lena.ortiz@example.com',
      region: 'eu',
      vip: true,
      created_at: '2025-03-14 09:12:00+00'
    },
    ms: 3
  })
};

/** A SQL lookup: `customer_id` peeks at the customer, with Open row and Find references. */
export const PostgresqlResultLookup: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_SOURCED,
  world: POSTGRESQL_LOOKUP_WORLD,
  steps: [
    click('button[aria-label="Select row 2"]'),
    click('.tv-row--selected [data-column="c1"] .tv-ref-link'),
    wait(200)
  ]
});

/** A `jsonb` value in a lookup opens in the peek tree. */
export const PostgresqlResultLookupJson: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_SOURCED,
  world: {
    ...POSTGRESQL_LOOKUP_WORLD,
    'databaseMap.followReference': (input: { value: unknown }) => ({
      document: {
        id: Number(input.value),
        name: 'Lena Ortiz',
        profile:
          '{"tier": "gold", "address": {"city": "Lisbon", "zip": "1100-148"}, "tags": ["vip", "eu"], "credit": 12345678901234567890}',
        region: 'eu',
        vip: true
      },
      ms: 3,
      json: ['profile']
    })
  },
  steps: [
    click('button[aria-label="Select row 2"]'),
    click('.tv-row--selected [data-column="c1"] .tv-ref-link'),
    wait(200),
    click('[data-testid="peek-tree"] button[aria-expanded]'),
    wait(100),
    click('[data-testid="peek-tree"] li li button[aria-expanded]'),
    wait(200)
  ]
});

/** A key cell's menu on a SQL result: MongoDB's Show Referenced Row. */
export const PostgresqlResultLookupMenu: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_SOURCED,
  world: POSTGRESQL_LOOKUP_WORLD,
  steps: [rightClick('[data-testid="cell customer_id, row 2"]'), wait(200)]
});

/** MongoDB's chart view over a SQL result: orders by region. */
export const PostgresqlDraftChart: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_CHART,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [wait(600)]
});

/** A chart over a numeric column: it draws the sums and notes that it rounds them. */
export const PostgresqlDraftChartRounded: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_CHART_ROUNDED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** Explain ANALYZE BUFFERS of a join as a tree-table, the Seq Scan selected. */
export const PostgresqlDraftPlan: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0.0"]'), wait(200)]
});

/** Estimate plan of the same join: the planner's self cost and its share, nothing ran. */
export const PostgresqlDraftPlanEstimate: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_ESTIMATE,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The estimate in the Time view: the bars' widths are the planner's cost. */
export const PostgresqlDraftPlanEstimateTime: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_ESTIMATE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** The orders join in the Time view, the Seq Scan's panel open. */
export const PostgresqlDraftPlanTime: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    click('input[aria-label="Time"]'),
    wait(200),
    click('[data-testid="plan-time-bar-0.0.0"]'),
    wait(200)
  ]
});

/** The plan in a narrow split; shoot at `--width 333`. */
export const PostgresqlDraftPlanNarrowTable: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD
});

export const PostgresqlDraftPlanNarrowTableLight: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  themeId: 'monghoul-light'
});

/** Shoot at `--width 333`: the Time view in a 260 px plan. */
export const PostgresqlDraftPlanNarrowTime: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

export const PostgresqlDraftPlanNarrowTimeLight: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  themeId: 'monghoul-light',
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** Shoot at `--width 333`: the Seq Scan's step panel in a 260 px plan, its rows stacked. */
export const PostgresqlDraftPlanNarrowPanel: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0.0"]'), wait(200)]
});

export const PostgresqlDraftPlanNarrowPanelLight: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN,
  world: POSTGRESQL_DRAFT_WORLD,
  themeId: 'monghoul-light',
  steps: [click('[data-plan-node="0.0.0"]'), wait(200)]
});

/** Explain of a SQL data change: a plain EXPLAIN of an UPDATE, with its rows to change. */
export const PostgresqlDraftPlanWrite: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_WRITE,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A parallel plan: two workers under a Gather Merge, which is selected. */
export const PostgresqlDraftPlanParallel: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_PARALLEL,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0"]'), wait(200)]
});

/** An Incremental Sort for the first 10 orders, with its index finding. */
export const PostgresqlDraftPlanTopN: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_TOP_N,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0"]'), wait(200)]
});

/** A CTE read by two scans, in the Time view. */
export const PostgresqlDraftPlanCteTime: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_CTE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('input[aria-label="Time"]'), wait(300)]
});

export const PostgresqlDraftPlanSpill: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_SPILL,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-plan-node="0"]'), wait(200)]
});

/** A 65-node plan: quiet partitions start closed. */
export const PostgresqlDraftPlanLarge: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The idle partitions' group row of the large plan. */
const LARGE_GROUP = 'group:0.0.0:Bitmap Heap Scan:analytics.events';

/** The large plan with the idle partitions' group open: its members under it. */
export const PostgresqlDraftPlanLargeGroup: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click(`[data-testid="plan-toggle-${LARGE_GROUP}"]`), wait(200)]
});

/** The group row's step panel: its summed numbers and its members with theirs. */
export const PostgresqlDraftPlanLargeGroupPanel: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click(`[data-plan-node="${LARGE_GROUP}"]`), wait(200)]
});

/** The large plan in the Time view: 65 steps, the two busy partitions wide. */
export const PostgresqlDraftPlanLargeTime: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** The large plan in the Time view, zoomed to the first partition's scan. */
export const PostgresqlDraftPlanLargeTimeZoomed: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    click('input[aria-label="Time"]'),
    wait(200),
    doubleClick('[data-testid="plan-time-bar-0.0.0.0"]'),
    wait(200)
  ]
});

/** The large plan in the Time view with a filter on one partition. */
export const PostgresqlDraftPlanLargeTimeFiltered: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    click('input[aria-label="Time"]'),
    wait(200),
    click('[data-testid="plan-filter-button"]'),
    wait(100),
    fill('[aria-label="Filter the plan"]', 'events_p02'),
    wait(300)
  ]
});

/** The large plan's filter opened from the header's button, matching one partition. */
export const PostgresqlDraftPlanLargeFiltered: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_PLAN_LARGE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    click('[data-testid="plan-filter-button"]'),
    wait(100),
    fill('[aria-label="Filter the plan"]', 'events_p02'),
    wait(300)
  ]
});

// The tab's plan history: three Explain runs of the orders join.

/** The draft world with the sidecar's pushes of the two later runs. */
const PLAN_HISTORY_WORLD = {
  ...POSTGRESQL_DRAFT_WORLD,
  'system.onTaskEvent': planHistoryPushes
};
const historyArrived = waitFor('[data-testid="plan-history-menu"]');

/** The plan history menu. */
export const PostgresqlPlanHistory: StoryObj = scene({
  workspace: POSTGRESQL_PLAN_HISTORY,
  world: PLAN_HISTORY_WORLD,
  steps: [historyArrived, wait(300), click('[data-testid="plan-history-menu"]'), wait(200)]
});

/** A compare of the index plan against the first Seq Scan plan. */
export const PostgresqlPlanCompare: StoryObj = scene({
  workspace: POSTGRESQL_PLAN_HISTORY,
  world: PLAN_HISTORY_WORLD,
  steps: [
    historyArrived,
    wait(300),
    click('[data-testid="plan-history-menu"]'),
    click('[data-testid="menu-item-compare-op-plan-1"] button'),
    wait(200)
  ]
});

/** An older plan shown in the latest's place, with the way back. */
export const PostgresqlPlanOlder: StoryObj = scene({
  workspace: POSTGRESQL_PLAN_HISTORY,
  world: PLAN_HISTORY_WORLD,
  steps: [
    historyArrived,
    wait(300),
    click('[data-testid="plan-history-menu"]'),
    click('[data-testid="menu-item-plan-op-plan-1"] button'),
    wait(200)
  ]
});

// ClickHouse draft: the same draft, grid and Explain view as PostgreSQL's, on the `Events`
// profile.

const CLICKHOUSE_DRAFT_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    EVENTS_CH_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === EVENTS_CH_ID
      ? EVENTS_CLICKHOUSE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

/** A ClickHouse draft with a value of every kind; no schema picker. */
export const ClickhouseDraft: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_VALUES,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** Explain's menu on a ClickHouse server whose probe passed: Plan, Analyze, Pipeline, Syntax. */
export const ClickhouseExplainMenu: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_VALUES,
  world: {
    ...CLICKHOUSE_DRAFT_WORLD,
    'providerTabs.explainSupport': { serverVersion: null, analyze: 'supported' }
  },
  steps: [click('[data-testid="query-explain-menu"]'), wait(200)]
});

// SQLite draft: the same draft, grid and toolbar on the `Inventory` file.

const SQLITE_DRAFT_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    SHOP_SQLITE_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SHOP_SQLITE_ID
      ? SHOP_SQLITE
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input)
};

/** A SQLite Browse draft with every storage class. */
export const SqliteDraft: StoryObj = scene({
  workspace: SQLITE_DRAFT_VALUES,
  world: SQLITE_DRAFT_WORLD
});

/** The date helper on a SQLite draft, in SQLite's words: datetime()'s text in UTC. */
export const SqliteDraftDateHelper: StoryObj = scene({
  workspace: SQLITE_DRAFT_VALUES,
  world: SQLITE_DRAFT_WORLD,
  steps: [click('[data-testid="date-helper-btn"]'), wait(300)]
});

/** SQLite placeholders; mixing named and numbered ones is refused at Run. */
export const SqliteParameters: StoryObj = scene({
  workspace: SQLITE_DRAFT_PARAMETERS,
  world: SQLITE_DRAFT_WORLD,
  steps: [wait(500)]
});

/** EXPLAIN QUERY PLAN of a SQLite join as a tree. */
export const SqliteDraftPlan: StoryObj = scene({
  workspace: SQLITE_DRAFT_PLAN,
  world: SQLITE_DRAFT_WORLD
});

/** The SQLite plan with its first read selected: the step panel of a SQLite step. */
export const SqliteDraftPlanStep: StoryObj = scene({
  workspace: SQLITE_DRAFT_PLAN,
  world: SQLITE_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0"]'), wait(200)]
});

/** The same plan run from this window: reads name their table with its alias. */
export const SqliteDraftPlanStatement: StoryObj = scene({
  workspace: SQLITE_DRAFT_PLAN,
  world: {
    ...SQLITE_DRAFT_WORLD,
    ...sqliteExplainRun(SQLITE_DRAFT_PLAN.tabs[0] as ProviderQueryTab)
  },
  steps: [click('[data-testid="query-explain-btn"]'), wait(600)]
});

/** A SQLite script that stopped at its third read, opened on Statements. */
export const SqliteScriptFailed: StoryObj = scene({
  workspace: SQLITE_SCRIPT_FAILED,
  world: SQLITE_DRAFT_WORLD
});

/** The first kept grid of the same script: the read's rows, read only, as SQLite gave them. */
export const SqliteScriptResult: StoryObj = scene({
  workspace: SQLITE_SCRIPT_FAILED,
  world: SQLITE_DRAFT_WORLD,
  steps: [click('[data-testid="script-tab-result:0"]'), wait(200)]
});

/** A SQLite INSERT: MongoDB's write card with SQLite's count. */
export const SqliteWriteInsert: StoryObj = scene({
  workspace: SQLITE_WRITE_INSERT,
  world: SQLITE_DRAFT_WORLD
});

/** SQLite's error: autocommit rolled the whole statement back, "Nothing changed". */
export const SqliteWriteRolledBack: StoryObj = scene({
  workspace: SQLITE_WRITE_ROLLED_BACK,
  world: SQLITE_DRAFT_WORLD
});

/** A Stop after the send: "Write outcome unknown", and the file holds the write only if it finished. */
export const SqliteWriteUnknown: StoryObj = scene({
  workspace: SQLITE_WRITE_UNKNOWN,
  world: SQLITE_DRAFT_WORLD
});

/** A SQLite error: SQLite's text and its code name. */
export const SqliteDraftError: StoryObj = scene({
  workspace: SQLITE_DRAFT_ERROR,
  world: SQLITE_DRAFT_WORLD
});

/** The same helper on a ClickHouse draft, in ClickHouse's words. */
export const ClickhouseDraftDateHelper: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_VALUES,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [click('[data-testid="date-helper-btn"]'), wait(300)]
});

/** The ClickHouse date helper on 1850: a note says the server moves it to 1900. */
export const ClickhouseDraftDateHelperOldYear: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_VALUES,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [
    click('[data-testid="date-helper-btn"]'),
    click('[data-testid="date-helper-mode-single"]'),
    fill('input[aria-label="Year"]', '1850'),
    wait(300)
  ]
});

/** ClickHouse's `{name:Type}`: a UInt32, a String with nothing entered, a Nullable NULL. */
export const ClickhouseParameters: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_PARAMETERS,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [wait(500)]
});

/** ClickHouse date parameters with the calendar open; `limit` holds an invalid `ten`. */
export const ClickhouseParameterCalendar: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_PARAMETER_DATES,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [
    // A cold Storybook loads the tab view late: the first shot of a run needs the longer wait.
    wait(1000),
    click('[data-parameter="from"] [data-testid="edit-date-picker-btn"]'),
    wait(400)
  ]
});

/** A read the cap stopped: `1,000 rows (limited)` beside the server's read rows and bytes. */
export const ClickhouseDraftCapped: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_CAPPED,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** A ClickHouse read on the Chart view, drawing the first suggestion. */
export const ClickhouseDraftChart: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_CHART,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [wait(600)]
});

/** A read the user stopped, which the server's KILL confirmed. */
export const ClickhouseDraftStopped: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_STOPPED,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** A syntax error: MongoDB's Query Error panel, `QUERY_SYNTAX · Code: 62 SYNTAX_ERROR`. */
export const ClickhouseDraftError: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_ERROR,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** Explain of a read pruned to 3 of 1,256 granules, the read selected. */
export const ClickhouseDraftPlan: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_PLAN_PRUNED,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0.0.0"]'), wait(200)]
});

/** Explain Analyze on ClickHouse 26.8, the read selected. */
export const ClickhouseDraftPlanAnalyze: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_PLAN_ANALYZE,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [click('[data-plan-node="0.0.0.0.0"]'), wait(200)]
});

/** ClickHouse's EXPLAIN ANALYZE in the Time view. */
export const ClickhouseDraftPlanAnalyzeTime: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_PLAN_ANALYZE,
  world: CLICKHOUSE_DRAFT_WORLD,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** Explain of a full read a key could prune: the caution and its insight. */
export const ClickhouseDraftPlanFull: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_PLAN_FULL,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** The run profile from the server's query log; nothing runs again. */
export const ClickhouseDraftRunProfile: StoryObj = scene({
  workspace: CLICKHOUSE_DRAFT_CAPPED,
  world: { ...CLICKHOUSE_DRAFT_WORLD, 'providerTabs.runProfile': CLICKHOUSE_RUN_PROFILE },
  steps: [
    click('[data-testid="run-profile-toggle"]'),
    click('[data-testid="run-profile-load"]'),
    wait(300)
  ]
});

/** A ClickHouse INSERT: MongoDB's write card with the count from the server. */
export const ClickhouseWriteInsert: StoryObj = scene({
  workspace: CLICKHOUSE_WRITE_INSERT,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** A lightweight DELETE: ClickHouse reports no count, so the line says "not counted". */
export const ClickhouseWriteDelete: StoryObj = scene({
  workspace: CLICKHOUSE_WRITE_DELETE,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** A mutation whose wait ended while one of its table is queued: unknown, it can be another. */
export const ClickhouseWriteQueued: StoryObj = scene({
  workspace: CLICKHOUSE_WRITE_QUEUED,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** A write the server refused before it started: "Nothing changed". */
export const ClickhouseWriteRefused: StoryObj = scene({
  workspace: CLICKHOUSE_WRITE_REFUSED,
  world: CLICKHOUSE_DRAFT_WORLD
});

/** A write that failed after it started: "Write outcome unknown", part may be saved. */
export const ClickhouseWriteUnknown: StoryObj = scene({
  workspace: CLICKHOUSE_WRITE_UNKNOWN,
  world: CLICKHOUSE_DRAFT_WORLD
});

// SQL writes: each state of a write's result, the two confirms and an assistant's write under
// review, on the demo's `scratch` schema.

/** A committed UPDATE with no RETURNING: MongoDB's write card under the result header. */
export const PostgresqlWriteCommand: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_COMMAND,
  world: POSTGRESQL_DRAFT_WORLD
});

/** An UPDATE with RETURNING: the stored rows, "12 rows returned" and "12 rows affected". */
export const PostgresqlWriteReturning: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_RETURNING,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A RETURNING write over the cap: 1,000 rows kept of 4,200 changed, and no Load more. */
export const PostgresqlWriteLimited: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_LIMITED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A deferred foreign key failed at COMMIT: "Changes rolled back" and "Review and run again". */
export const PostgresqlWriteRolledBack: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_ROLLED_BACK,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A lost COMMIT reply: "Write outcome unknown", Inspect database and Copy SQL, no Retry. */
export const PostgresqlWriteUnknown: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_UNKNOWN,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A reopened write whose rows stayed off disk: no rerun. */
export const PostgresqlWriteRestored: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_RESTORED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** COMMIT is out: the operation's Cancel is off, so Stop says Committing and is off. */
export const PostgresqlWriteCommitting: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_COMMITTING,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'operations.listOperations': [
      {
        id: COMMITTING_OPERATION_ID,
        kind: 'query',
        status: 'running',
        progress: null,
        title: 'UPDATE scratch.accounts',
        progressDescription: 'Committing',
        createdAt: new Date(Date.now() - 1800).toISOString(),
        connectionId: 'conn-analytics',
        cancellable: false
      }
    ]
  }
});

/** A destructive write on an unprotected connection: MongoDB's confirm with the reasons. */
export const PostgresqlWriteDestructiveConfirm: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_DESTRUCTIVE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    confirm(
      sqlWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: DESTRUCTIVE_SQL,
        command: 'TRUNCATE',
        statementClass: 'dml',
        reasons: ['truncate'],
        writeProtected: false,
        connectionName: 'Analytics',
        database: 'shop',
        schema: 'scratch'
      })
    )
  ]
});

/** A write on a write-protected connection: MongoDB's own question, the target and the statement. */
export const PostgresqlWriteProtectedConfirm: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_DESTRUCTIVE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    confirm(
      sqlWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: DESTRUCTIVE_SQL,
        command: 'TRUNCATE',
        statementClass: 'dml',
        reasons: ['truncate'],
        writeProtected: true,
        connectionName: 'Analytics',
        database: 'shop',
        schema: 'scratch'
      })
    )
  ]
});

/** A write with query parameters: the values it binds under the statement, NULL as NULL. */
export const PostgresqlWriteParametersConfirm: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_DESTRUCTIVE,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    confirm(
      sqlWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: 'DELETE FROM scratch.orders WHERE status = $1 OR note = $2',
        parameters: [
          { name: '1', text: 'cancelled' },
          { name: '2', text: null }
        ],
        command: 'DELETE',
        statementClass: 'dml',
        reasons: [],
        writeProtected: true,
        connectionName: 'Analytics',
        database: 'shop',
        schema: 'scratch'
      })
    )
  ]
});

/** An assistant's destructive write under review, with the protection notice. */
export const PostgresqlWriteReview: StoryObj = scene({
  workspace: POSTGRESQL_WRITE_REVIEW,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [
      {
        ...PENDING_APPROVALS[0]!,
        id: 'apr-pg-write-review',
        toolName: 'query_execute',
        risk: 'destructive' as const,
        summary: 'An AI assistant wants to run a destructive write (DELETE) on Analytics / shop.',
        presentation: {
          title: 'Run a write (DELETE) on Analytics / shop',
          consequence:
            'Runs code with database access. Open the tab to read it first — you can edit it, and your version is what runs.',
          verb: 'Approve & Run'
        },
        argsPreview: { code: REVIEW_WRITE_SQL },
        // The card names `connection › database · schema`.
        schema: 'scratch',
        tabId: 'tab-pg-write-review',
        operationId: 'op-pg-write-review',
        connectionId: 'conn-analytics',
        connectionName: 'Analytics',
        dbName: 'shop',
        destructiveHints: ['every row (no WHERE)'],
        writeProtection: { connectionName: 'Analytics', target: 'shop', scope: 'database' as const }
      }
    ]
  },
  // The AI Access panel opens on the card, as MongoDB's ApprovalWaiting scene does.
  steps: [command('mcp.focusApprovals')]
});

// SQL scripts: Run script, each way a script's result can end, its confirm and its On error
// menu.

/** A script that succeeded: the tabs, the counts, and its first kept grid, read only. */
export const PostgresqlScriptResult: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD
});

/** The Statements tab of the same script: each statement's status, rows, time and links. */
export const PostgresqlScriptStatements: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_RESULT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-testid="script-tab-statements"]'), wait(200)]
});

/** A script that stopped at its second statement: the error line, the skipped statements. */
export const PostgresqlScriptFailed: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_FAILED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A script in one transaction whose last statement failed: every statement rolled back. */
export const PostgresqlScriptRolledBack: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_ROLLED_BACK,
  world: POSTGRESQL_DRAFT_WORLD
});

/** On error Continue: the statements after the failure ran, and the counts say so. */
export const PostgresqlScriptContinued: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_CONTINUED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A script the user stopped during its third statement. */
export const PostgresqlScriptStopped: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_STOPPED,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A write whose commit is not known stopped the script: Inspect database and Copy SQL, no run. */
export const PostgresqlScriptUnknown: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_UNKNOWN,
  world: POSTGRESQL_DRAFT_WORLD
});

/** A result of an older text: Previous result, and no statement links to the query. */
export const PostgresqlScriptPrevious: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_PREVIOUS,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-testid="script-tab-statements"]'), wait(200)]
});

/** A script on its way: the spinner says which statement runs. */
export const PostgresqlScriptRunning: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_RUNNING,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'operations.listOperations': [
      {
        id: SCRIPT_OPERATION_ID,
        kind: 'query',
        status: 'running',
        progress: 16,
        title: 'Script on shop',
        progressDescription: 'Statement 3 of 4',
        createdAt: new Date(Date.now() - 4200).toISOString(),
        connectionId: 'conn-analytics',
        cancellable: true
      }
    ]
  }
});

/** The confirm of a script with a destructive write: the counts and Run All Anyway. */
export const PostgresqlScriptConfirm: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_REVIEW_DRAFT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    confirm(
      sqlWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: SCRIPT_REVIEW_SQL,
        command: 'SCRIPT',
        statementClass: 'dml',
        reasons: SCRIPT_REVIEW_REASONS,
        writeProtected: false,
        connectionName: 'Analytics',
        database: 'shop',
        schema: 'scratch',
        script: { statements: 4, writes: 2 }
      })
    )
  ]
});

/** A draft with an open Manual-commit transaction: the band under the toolbar. */
export const PostgresqlDraftTransaction: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_REVIEW_IN_TRANSACTION,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'providerTabs.sessionState': {
      state: 'open',
      openedAt: 0,
      busy: false,
      connectionId: 'conn-analytics',
      database: 'shop',
      wrote: true,
      affectedRows: '61'
    }
  },
  steps: [click('[data-testid="script-tab-statements"]'), wait(200)]
});

/** The same draft with no transaction: Run with its chevron, and no band. */
export const PostgresqlDraftNoTransaction: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_REVIEW_DRAFT,
  world: { ...POSTGRESQL_DRAFT_WORLD, 'providerTabs.sessionState': { state: 'none' } }
});

/** The confirm of Run all in the tab's transaction: nothing is saved until Commit. */
export const PostgresqlScriptTransactionConfirm: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_REVIEW_DRAFT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [
    confirm(
      sqlWriteConfirm({
        token: 'review-token',
        expiresAt: 0,
        text: SCRIPT_REVIEW_SQL,
        command: 'SCRIPT',
        statementClass: 'dml',
        reasons: SCRIPT_REVIEW_REASONS,
        writeProtected: false,
        connectionName: 'Analytics',
        database: 'shop',
        schema: 'scratch',
        script: { statements: 4, writes: 2, session: true }
      })
    )
  ]
});

/** Run's menu: Run all, Commit (Auto-commit or Manual commit) and On error. */
export const PostgresqlRunMenu: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_DRAFT,
  world: POSTGRESQL_DRAFT_WORLD,
  steps: [click('[data-testid="query-run-menu"]'), wait(200)]
});

/** Explain's menu on PostgreSQL 15. */
export const PostgresqlExplainMenu: StoryObj = scene({
  workspace: POSTGRESQL_SCRIPT_DRAFT,
  world: { ...POSTGRESQL_DRAFT_WORLD, 'providerTabs.explainSupport': { serverVersion: 150004 } },
  steps: [click('[data-testid="query-explain-menu"]'), wait(200)]
});

// PostgreSQL grid edits.

/** The draft world with the edit routes: the facts of the read, its batch, and the apply. */
const EDIT_WORLD = {
  ...POSTGRESQL_DRAFT_WORLD,
  'providerMutations.editState': (input: { operationId: string }) =>
    input.operationId === 'op-inbox' ? INBOX_EDIT : TICKETS_EDIT,
  'providerMutations.prepare': previewOf,
  'providerMutations.applyBatch': CONFLICT_ANSWER
};

const cellOf = (column: string, row: number) => `[data-testid="cell ${column}, row ${row}"]`;
const rowNumberOf = (row: number) => `[role="row"][aria-rowindex="${row + 1}"] [aria-colindex="1"]`;
/** The field of the open edit, a cell's or a JSON node's: the anchored editor's layer. */
const LAYER_VALUE = '[data-testid="anchored-editor"] [data-testid="edit-value"]';
/** The anchored editor's field; one edit is open at a time. */
const cellValueOf = (_column: string, _row: number) =>
  '[data-testid="anchored-editor"] [data-testid="edit-value"]';

/** The edit facts arrive after the read draws: a double-click before them opens the inspector. */
const factsLoaded = wait(400);

/** Stage a new title on row 2, through the editor in the cell. */
const stageTitle: SceneStep[] = [
  factsLoaded,
  doubleClick(cellOf('title', 2)),
  fill(cellValueOf('title', 2), 'Update the price list before Friday'),
  press(cellValueOf('title', 2), 'Enter')
];

/** The editable grid with a staged draft of every kind. */
export const PostgresqlEditGrid: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    ...stageTitle,
    rightClick(cellOf('note', 4)),
    click('[data-testid="menu-item-grid.setNull"] button'),
    rightClick(cellOf('state', 3)),
    click('[data-testid="menu-item-grid.setDefault"] button'),
    rightClick(rowNumberOf(6)),
    click('[data-testid="menu-item-grid.deleteRow"] button'),
    rightClick('[data-testid="table-scroll"]'),
    click('[data-testid="menu-item-grid.addRow"] button'),
    fill('[data-testid="add-row-field code"] [data-testid="edit-value"]', 'T-2001'),
    fill('[data-testid="add-row-field title"] [data-testid="edit-value"]', 'Call the courier'),
    click('[data-testid="add-row-stage"]'),
    wait(200)
  ]
});

/** An enum cell's label list. */
export const PostgresqlEditGridEnum: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('state', 2)), wait(200)]
});

/** A timestamptz cell's calendar. */
export const PostgresqlEditGridCalendar: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('opened_at', 2)), wait(200)]
});

/** The editor in a NOT NULL text cell, with no type chip. */
export const PostgresqlEditGridEditing: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('title', 3)), wait(200)]
});

/** The type chip's list open on a nullable, defaulted column. */
export const PostgresqlEditGridToolbar: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    factsLoaded,
    doubleClick(cellOf('priority', 3)),
    // The list places itself once, in the window: the panel settles first.
    wait(400),
    click('[data-testid="anchored-editor"] [data-testid="edit-type"] [role="combobox"]'),
    wait(200)
  ]
});

/** Scrolling under an open edit hides the layer and restores it with the typed text. */
export const PostgresqlEditGridScrolled: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    factsLoaded,
    doubleClick(cellOf('title', 3)),
    fill(cellValueOf('title', 3), 'Kept through the scroll'),
    scrollTo(cellOf('note', 3)),
    wait(200),
    scrollTo(cellOf('title', 3)),
    wait(300)
  ]
});

/** The grid's keyboard host, where the arrows move the focused cell. */
const GRID_KEYS = '[data-testid="table-view-container"]';

/** A typed character opens the focused cell's editor. */
export const PostgresqlEditGridTyping: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    factsLoaded,
    press(GRID_KEYS, 'ArrowDown'),
    press(GRID_KEYS, 'ArrowDown'),
    press(GRID_KEYS, 'ArrowRight'),
    press(GRID_KEYS, 'U'),
    wait(200)
  ]
});

/** A multi-line text opens the text box over the cell. */
export const PostgresqlEditGridMultiline: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('title', 5)), wait(200)]
});

/** A read-only cell's menu: Edit Value is off and says why. */
export const PostgresqlEditGridReadOnly: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [factsLoaded, rightClick(cellOf('seq', 2)), wait(200)]
});

/** An empty table: the result menu's Insert Row opens the form, the required field first. */
export const PostgresqlEditGridInsert: StoryObj = scene({
  workspace: POSTGRESQL_INBOX,
  world: EDIT_WORLD,
  steps: [
    factsLoaded,
    rightClick('[data-testid="table-scroll"]'),
    click('[data-testid="menu-item-grid.addRow"] button'),
    wait(200)
  ]
});

/** Click-to-filter's rows, off with their reason until a run gives the result a place. */
export const PostgresqlFilterMenu: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [factsLoaded, rightClick(cellOf('state', 2)), wait(200)]
});

/** A JSON node's row in the open tree of `labels`. */
const nodeOf = (path: string) => `[data-node-path="labels.${path}"] button`;
/** Row 2's `labels` opens its tree. */
const openLabels = [factsLoaded, click(cellOf('labels', 2)), wait(200)];

/** A JSON node under edit in the open tree. */
export const PostgresqlEditJsonNode: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [...openLabels, doubleClick(nodeOf('votes')), wait(200)]
});

/** A JSON node's menu: MongoDB's Edit Value, Unset Field and the copies. */
export const PostgresqlEditJsonNodeMenu: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [...openLabels, rightClick(nodeOf('team')), wait(200)]
});

/** A staged node edit: the cell is staged, and the open tree shows the new value. */
export const PostgresqlEditJsonStaged: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    ...openLabels,
    doubleClick(nodeOf('votes')),
    fill(LAYER_VALUE, '42'),
    press(LAYER_VALUE, 'Enter'),
    wait(200)
  ]
});

/** The review of a staged node edit: the JSON cell's update has Show Diff. */
export const PostgresqlEditJsonReview: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    ...openLabels,
    doubleClick(nodeOf('votes')),
    fill(LAYER_VALUE, '42'),
    press(LAYER_VALUE, 'Enter'),
    wait(200),
    click('[data-testid="draft-review"]'),
    wait(300)
  ]
});

/** Show Diff of a staged node edit. */
export const PostgresqlEditJsonReviewDiff: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    ...openLabels,
    doubleClick(nodeOf('votes')),
    fill(LAYER_VALUE, '42'),
    press(LAYER_VALUE, 'Enter'),
    wait(200),
    click('[data-testid="draft-review"]'),
    wait(300),
    click('[data-testid="review-diff"]'),
    wait(1500)
  ]
});

/** A conflict: the batch rolled back, the row is named, and the draft stays. */
export const PostgresqlEditConflicts: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [
    ...stageTitle,
    click('[data-testid="draft-review"]'),
    click('[data-testid="review-apply"]'),
    wait(300)
  ]
});

/** Apply with no review dialog: the committed line over the grid. */
export const PostgresqlEditApplied: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [...stageTitle, click('[data-testid="draft-apply"]'), wait(300)]
});

/** The profile's view with Stage edits off: each grid edit is written when it is saved. */
const DIRECT_EDIT_WORLD = {
  ...EDIT_WORLD,
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === ANALYTICS_ID
      ? { ...ANALYTICS_POSTGRESQL, config: { ...ANALYTICS_POSTGRESQL.config, stageEdits: false } }
      : POSTGRESQL_DRAFT_WORLD['providerProfiles.get'](input)
};

/** Stage edits off: the button is Save. */
export const PostgresqlDirectEditing: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: DIRECT_EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('title', 3)), wait(300)]
});

/** A direct write refused by another session's change. */
export const PostgresqlDirectConflict: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: DIRECT_EDIT_WORLD,
  steps: [...stageTitle, wait(400)]
});

/** A result in tab fullscreen: it fills the tab, and no separator shows, as on a query tab. */
export const PostgresqlResultTabFullscreen: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS_FULLSCREEN,
  world: EDIT_WORLD,
  steps: [factsLoaded]
});

/** The review of staged changes over a result in tab fullscreen. */
export const PostgresqlEditReviewFullscreen: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS_FULLSCREEN,
  world: EDIT_WORLD,
  steps: [...stageTitle, click('[data-testid="draft-review"]'), wait(300)]
});

/** The review of staged changes over a result in window fullscreen. */
export const PostgresqlEditReviewWindow: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS_WINDOW,
  world: EDIT_WORLD,
  steps: [...stageTitle, click('[data-testid="draft-review"]'), wait(300)]
});

/** An unknown outcome: the draft freezes and the line says to check the database. */
export const PostgresqlEditConflictsUnknown: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: { ...EDIT_WORLD, 'providerMutations.applyBatch': UNKNOWN_ANSWER },
  steps: [
    ...stageTitle,
    click('[data-testid="draft-review"]'),
    click('[data-testid="review-apply"]'),
    wait(300)
  ]
});

/** An apply on its way: Applying and Stop; the draft is held. */
export const PostgresqlEditConflictsApplying: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: { ...EDIT_WORLD, 'providerMutations.applyBatch': NEVER_RESOLVE },
  steps: [
    ...stageTitle,
    click('[data-testid="draft-review"]'),
    click('[data-testid="review-apply"]'),
    wait(300)
  ]
});

/** A close with pending changes: MongoDB's confirm, Discard Changes or Cancel. */
export const PostgresqlEditConflictsDirtyClose: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: EDIT_WORLD,
  steps: [...stageTitle, command('tab.close'), wait(300)]
});

/** A result the login may not edit: every cell stays read only, and the menu says why. */
export const PostgresqlEditConflictsNotEditable: StoryObj = scene({
  workspace: POSTGRESQL_TICKETS,
  world: {
    ...EDIT_WORLD,
    'providerMutations.editState': { editable: false, refusal: 'no-select-privilege' }
  },
  steps: [factsLoaded, rightClick(cellOf('title', 2)), wait(200)]
});

// ClickHouse grid edits: the same grid, editor, review and outcome as PostgreSQL's, on the
// `Events` profile's `events.accounts`.

/** The ClickHouse draft world with the edit routes: the facts of the read, its batch, the apply. */
const CLICKHOUSE_EDIT_WORLD = {
  ...CLICKHOUSE_DRAFT_WORLD,
  'providerMutations.editState': ACCOUNTS_EDIT,
  'providerMutations.prepare': clickhousePreviewOf,
  'providerMutations.applyBatch': CLICKHOUSE_CONFLICT_ANSWER
};

/** Stage a new name on row 2 (`id` 2) in the cell, then mark row 7 (`id` 6) for deletion. */
const stageAccount: SceneStep[] = [
  factsLoaded,
  doubleClick(cellOf('name', 2)),
  fill(cellValueOf('name', 2), 'Adatum Corp'),
  press(cellValueOf('name', 2), 'Enter'),
  rightClick(rowNumberOf(7)),
  click('[data-testid="menu-item-grid.deleteRow"] button')
];

/** The editable ClickHouse grid; rows sharing a key are read only. */
export const ClickhouseEditGrid: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: CLICKHOUSE_EDIT_WORLD,
  steps: [...stageAccount, wait(200)]
});

/** A row whose key another row shares: its menu has Edit Value and Delete Row off, with why. */
export const ClickhouseEditGridDuplicateKey: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: CLICKHOUSE_EDIT_WORLD,
  steps: [factsLoaded, rightClick(cellOf('name', 4)), wait(200)]
});

/** A partition key cell: Edit Value is off, and the menu says why. */
export const ClickhouseEditGridPartitionKey: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: CLICKHOUSE_EDIT_WORLD,
  steps: [factsLoaded, rightClick(cellOf('region', 2)), wait(200)]
});

/** A ClickHouse DateTime cell: no zone and no DEFAULT. */
export const ClickhouseEditGridDate: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: CLICKHOUSE_EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('updated_at', 2)), wait(200)]
});

/** A result of a table that is not of the MergeTree family: every cell is read only, with why. */
export const ClickhouseEditGridRefused: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: {
    ...CLICKHOUSE_EDIT_WORLD,
    'providerMutations.editState': { editable: false, refusal: 'engine' }
  },
  steps: [factsLoaded, rightClick(cellOf('name', 2)), wait(200)]
});

/** The review of the staged draft: two stages, and no transaction. */
export const ClickhouseEditReview: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: CLICKHOUSE_EDIT_WORLD,
  steps: [...stageAccount, click('[data-testid="draft-review"]'), wait(300)]
});

/** Every change applied: the committed line, with the race the check cannot close. */
export const ClickhouseEditApplied: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: { ...CLICKHOUSE_EDIT_WORLD, 'providerMutations.applyBatch': CLICKHOUSE_COMMITTED_ANSWER },
  steps: [...stageAccount, click('[data-testid="draft-apply"]'), wait(300)]
});

/** The check read found the row changed: nothing went out, and the line keeps the server's text. */
export const ClickhouseEditConflicts: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: CLICKHOUSE_EDIT_WORLD,
  steps: [
    ...stageAccount,
    click('[data-testid="draft-review"]'),
    click('[data-testid="review-apply"]'),
    wait(300)
  ]
});

/** A ClickHouse batch that ended in part. */
export const ClickhouseEditConflictsPartial: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: { ...CLICKHOUSE_EDIT_WORLD, 'providerMutations.applyBatch': CLICKHOUSE_PARTIAL_ANSWER },
  steps: [...stageAccount, click('[data-testid="draft-apply"]'), wait(300)]
});

/** The ALTER's wait ended with its mutation queued: the server's text and each change's status. */
export const ClickhouseEditConflictsQueued: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: { ...CLICKHOUSE_EDIT_WORLD, 'providerMutations.applyBatch': CLICKHOUSE_QUEUED_ANSWER },
  steps: [...stageAccount, click('[data-testid="draft-apply"]'), wait(300)]
});

/** The reply was lost: no status of any change, so the line says to check the database. */
export const ClickhouseEditConflictsUnknown: StoryObj = scene({
  workspace: CLICKHOUSE_ACCOUNTS,
  world: { ...CLICKHOUSE_EDIT_WORLD, 'providerMutations.applyBatch': CLICKHOUSE_UNKNOWN_ANSWER },
  steps: [...stageAccount, click('[data-testid="draft-apply"]'), wait(300)]
});

// SQLite grid edits: the same grid, editor and review as PostgreSQL's, on the `Inventory` file's
// `orders`.

/** The SQLite draft world with the edit routes: the facts of the Browse read and its batch. */
const SQLITE_EDIT_WORLD = {
  ...SQLITE_DRAFT_WORLD,
  'providerMutations.editState': SQLITE_ORDERS_EDIT,
  'providerMutations.prepare': sqlitePreviewOf
};

/** Stage a new status on row 2 (`id` 2) in the cell, then mark row 3 (`id` 3) for deletion. */
const stageOrder: SceneStep[] = [
  factsLoaded,
  doubleClick(cellOf('status', 2)),
  fill(cellValueOf('status', 2), 'packed'),
  press(cellValueOf('status', 2), 'Enter'),
  rightClick(rowNumberOf(3)),
  click('[data-testid="menu-item-grid.deleteRow"] button')
];

/** The editable SQLite grid; the key and the BLOB stay read only. */
export const SqliteEditGrid: StoryObj = scene({
  workspace: SQLITE_ORDERS,
  world: SQLITE_EDIT_WORLD,
  steps: [...stageOrder, wait(200)]
});

/** A SQLite DATETIME cell opens the calendar. */
export const SqliteEditGridCalendar: StoryObj = scene({
  workspace: SQLITE_ORDERS,
  world: SQLITE_EDIT_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('placed_at', 2)), wait(200)]
});

/** The review of the staged draft: one statement a change, the key bound last, in one transaction. */
export const SqliteEditReview: StoryObj = scene({
  workspace: SQLITE_ORDERS,
  world: SQLITE_EDIT_WORLD,
  steps: [...stageOrder, click('[data-testid="draft-review"]'), wait(300)]
});

/** The world of the orders with `gift_wrap BOOLEAN`. */
const SQLITE_GIFT_WRAP_WORLD = {
  ...SQLITE_EDIT_WORLD,
  'providerMutations.editState': SQLITE_GIFT_WRAP_EDIT
};

/** A SQLite BOOLEAN cell stages 1 or 0. */
export const SqliteEditGridBoolean: StoryObj = scene({
  workspace: SQLITE_GIFT_WRAP,
  world: SQLITE_GIFT_WRAP_WORLD,
  steps: [
    factsLoaded,
    doubleClick(cellOf('gift_wrap', 1)),
    press('[data-testid="anchored-editor"] input[type="radio"]', 't'),
    press('[data-testid="anchored-editor"] input[type="radio"]', 'Enter'),
    doubleClick(cellOf('gift_wrap', 5)),
    wait(200)
  ]
});

/** A BOOLEAN cell that holds `yes`: it opens as text, so the edit keeps the value. */
export const SqliteEditGridBooleanText: StoryObj = scene({
  workspace: SQLITE_GIFT_WRAP,
  world: SQLITE_GIFT_WRAP_WORLD,
  steps: [factsLoaded, doubleClick(cellOf('gift_wrap', 6)), wait(200)]
});

// The parts of a review both engines share.

/** A world whose review is declined just after the first paint. */
function declinedWorld(approval: MCPPendingApproval) {
  let declined = false;
  const push: SubscriptionDriver = (emit) => {
    declined = false;
    const timer = setTimeout(() => {
      declined = true;
      emit({
        type: 'mcp:approval-resolved',
        payload: { approval: { ...approval, status: 'rejected', decidedBy: 'user' } }
      });
    }, 800);
    return () => clearTimeout(timer);
  };
  return {
    'mcp.listPendingApprovals': () => (declined ? [] : [approval]),
    'system.onTaskEvent': push
  };
}

/** MongoDB's approval of the review tab's query, as the sidecar sends it. */
const MONGODB_REVIEW_APPROVAL = {
  ...PENDING_APPROVALS[0]!,
  id: 'apr-mongo-review',
  toolName: 'query_execute',
  presentation: {
    title: 'Run a query on Production / shop',
    consequence:
      'Runs code with database access. Open the tab to read it first — you can edit it, and your version is what runs.',
    verb: 'Approve & Run'
  },
  argsPreview: {
    code: "db.orders.updateMany({ status: 'pending' }, { $set: { status: 'cancelled' } })"
  },
  tabId: 'tab-mcp-review',
  operationId: 'op-mongo-review',
  destructiveHints: [],
  writeProtection: undefined
};

/** A MongoDB query under review: Run is off and the selectors are locked. */
export const QueryUnderReview: StoryObj = scene({
  workspace: MCP_QUERY_REVIEW,
  world: {
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': [MONGODB_REVIEW_APPROVAL]
  }
});

/** The same query once the user declined it: the note says so and offers Copy to new query. */
export const QueryReviewDeclined: StoryObj = scene({
  workspace: MCP_QUERY_REVIEW,
  world: { 'mcp.getSettings': MCP_SETTINGS_ON, ...declinedWorld(MONGODB_REVIEW_APPROVAL) },
  steps: [wait(1500)]
});

/** A SQL draft's declined review: MongoDB's note, with Copy to new query. */
export const PostgresqlDraftReviewDeclined: StoryObj = scene({
  workspace: POSTGRESQL_DRAFT_REVIEW,
  world: {
    ...POSTGRESQL_DRAFT_WORLD,
    'mcp.getSettings': MCP_SETTINGS_ON,
    ...declinedWorld({
      ...PENDING_APPROVALS[0]!,
      id: 'apr-pg-review',
      toolName: 'query_execute',
      risk: 'write' as const,
      argsPreview: { code: REVIEW_SQL },
      tabId: 'tab-pg-review',
      operationId: 'op-pg-review',
      connectionId: 'conn-analytics',
      connectionName: 'Analytics',
      dbName: 'warehouse',
      destructiveHints: [],
      writeProtection: undefined
    })
  },
  steps: [wait(1500)]
});

/** The `Sessions` Redis profile beside the connections, for the key browser's scenes. */
const REDIS_TAB_WORLD = {
  ...profileRoutesOf(CONNECTIONS),
  'providerProfiles.list': [
    ...profileRoutesOf(CONNECTIONS)['providerProfiles.list'],
    SESSIONS_REDIS_SUMMARY
  ],
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SESSIONS_REDIS_ID
      ? SESSIONS_REDIS
      : profileRoutesOf(CONNECTIONS)['providerProfiles.get'](input),
  'providerCatalog.redisScan': REDIS_SCAN_PAGE,
  // The facts of the rows in view: types, TTLs, a gone key and a refused one.
  'providerCatalog.redisKeyFacts': redisKeyFactsFrom,
  // The inspector's read of a key's facts and its value.
  'redisInspector.read': redisInspectorReadFrom
};

/** A restored Redis key browser: no scan until asked. */
export const RedisKeyBrowser: StoryObj = scene({ workspace: REDIS_KEYS, world: REDIS_TAB_WORLD });

/** A whole scan that finds no key says no key matched. */
export const RedisKeyBrowserNoMatch: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: {
    ...REDIS_TAB_WORLD,
    'providerCatalog.redisScan': { ...REDIS_SCAN_PAGE, keys: [], cursor: '0', ended: 'complete' }
  },
  steps: [click('[data-testid="redis-scan-button"]'), wait(300)]
});

/** A scan the server refuses: its words on the status line, with Retry. */
export const RedisKeyBrowserScanFailed: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: {
    ...REDIS_TAB_WORLD,
    'providerCatalog.redisScan': mockError(
      "NOPERM User reader has no permissions to run the 'scan' command"
    ) as never
  },
  steps: [click('[data-testid="redis-scan-button"]'), wait(300)]
});

/** One Scan of db0, with a binary key and Scan more. */
export const RedisKeyBrowserScanned: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [click('[data-testid="redis-scan-button"]'), wait(300)]
});

/** The grouped key list beside an open key. */
export const RedisKeyBrowserGrouped: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    click('[data-testid="redis-list-mode-grouped"]'),
    wait(200),
    click(`[data-tree-id="g:${btoa('session:')}"]`),
    wait(200),
    click(`[data-tree-id="k:${btoa('session:42')}"]`),
    wait(400)
  ]
});

/** The inspector of a hash with field TTLs. */
export const RedisKeyBrowserInspector: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    click(`[data-tree-id="k:${btoa('session:42')}"]`),
    wait(300)
  ]
});

/** Click a key in the scanned list, then let the inspector read it. */
const inspectKey = (key: string) => [
  click('[data-testid="redis-scan-button"]'),
  wait(300),
  click(`[data-tree-id="k:${btoa(key)}"]`),
  wait(400)
];

/** A TTL in days. */
export const RedisKeyBrowserInspectorExpires: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('cart:7')
});

/** A key that expired after the scan listed it. */
export const RedisKeyBrowserInspectorGone: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('session:44')
});

/** A TTL that ran out on screen: "May have expired". */
export const RedisKeyBrowserInspectorMaybeExpired: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'otp:9'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(2500)
  ]
});

/** Load more of a hash, with denied field TTLs on the second page. */
export const RedisKeyBrowserInspectorHashMore: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [...inspectKey('session:42'), click('[data-testid="redis-value-more"]'), wait(400)]
});

/** A hash on a server with no field TTLs: no `ttl` column, and a note says why. */
export const RedisKeyBrowserInspectorHashNoTtls: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('user:2')
});

/** A list in the grid by index. */
export const RedisKeyBrowserInspectorList: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('queue:emails')
});

/** A sorted set by rank, each score as the server's text, a 17-digit one too. */
export const RedisKeyBrowserInspectorZset: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('leaderboard:weekly')
});

/** A set's members in the grid. */
export const RedisKeyBrowserInspectorSet: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('feature-flags')
});

/** Go to key, then let the inspector read the key. */
const goToKey = (key: string) => [
  click('[data-testid="redis-goto-button"]'),
  fill('[data-testid="redis-goto-input"]', key),
  press('[data-testid="redis-goto-input"]', 'Enter'),
  wait(400)
];

/** A string that holds JSON, on its JSON tab: the tree with a 20-digit number whole. */
export const RedisKeyBrowserInspectorStringJson: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [...goToKey('str:json'), click('[data-testid="redis-value-tab-json"]'), wait(300)]
});

/** A JSON key in the tree, read losslessly. */
export const RedisKeyBrowserInspectorJson: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey('config:app')
});

/** The same JSON key on Raw: the exact text, re-indented token by token. */
export const RedisKeyBrowserInspectorJsonRaw: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [...inspectKey('config:app'), click('[data-testid="redis-value-tab-raw"]'), wait(300)]
});

/** A JSON document over 1 MiB: its top-level keys and the path field. */
export const RedisKeyBrowserInspectorJsonLarge: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: goToKey('json:big')
});

/** A path read of the large document, with Back. */
export const RedisKeyBrowserInspectorJsonPath: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    ...goToKey('json:big'),
    fill('[data-testid="redis-json-path"]', '$.orders[0]'),
    // A dispatched Enter does not submit a form, so the scene clicks Read.
    click('[data-testid="redis-json-read"]'),
    wait(400)
  ]
});

/** A stream's entries in the grid, a missing field as "(none)". */
export const RedisKeyBrowserInspectorStream: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: inspectKey(String.fromCharCode(0x63, 0x61, 0x63, 0x68, 0x65, 0x3a, 0xff, 0xfe))
});

/** A stream's consumer groups and their consumers. */
export const RedisKeyBrowserInspectorStreamGroups: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    ...inspectKey(String.fromCharCode(0x63, 0x61, 0x63, 0x68, 0x65, 0x3a, 0xff, 0xfe)),
    click('[data-testid="redis-value-tab-groups"]'),
    wait(300)
  ]
});

/** A stream's `XINFO STREAM` on its own Info tab, in the tree. */
export const RedisKeyBrowserInspectorStreamInfo: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    ...inspectKey(String.fromCharCode(0x63, 0x61, 0x63, 0x68, 0x65, 0x3a, 0xff, 0xfe)),
    click('[data-testid="redis-value-tab-info"]'),
    wait(300)
  ]
});

/** A type with no view: the sentence and its info command with the key quoted. */
export const RedisKeyBrowserInspectorOther: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: goToKey('bloom:seen')
});

/** Go to key of a key the user may not read: the words, and the server's in the title. */
export const RedisKeyBrowserInspectorDenied: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'rate:login:10.0.0.7'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300)
  ]
});

/** A key that changed type between pages. */
export const RedisKeyBrowserInspectorChanged: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    click(`[data-tree-id="k:${btoa('session:43')}"]`),
    wait(300),
    click('[data-testid="redis-value-more"]'),
    wait(300)
  ]
});

/** A read the server refuses with another error: its words, and Refresh to try again. */
export const RedisKeyBrowserInspectorError: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'broken:key'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300)
  ]
});

/** Go to key of a string: its Text tab with real line breaks, a tab and accented text. */
export const RedisKeyBrowserInspectorString: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'greeting'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300)
  ]
});

/** The same string with its Copy menu open: Copy Value, as Base64 and Escaped. */
export const RedisKeyBrowserInspectorStringCopy: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'greeting'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300),
    click('[data-testid="redis-copy-menu"]'),
    wait(200)
  ]
});

/** A binary string on the Hex tab. */
export const RedisKeyBrowserInspectorStringBinary: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'blob:bin'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300)
  ]
});

/** The same value on the Text tab: each escape in the binary colour. */
export const RedisKeyBrowserInspectorStringEscapes: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'blob:bin'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300),
    click('[data-testid="redis-value-tab-text"]'),
    wait(200)
  ]
});

/** A long string read a page at a time: "Loaded 4,096 of 4,211 bytes." with Load more. */
export const RedisKeyBrowserInspectorStringLong: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'str:long'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300)
  ]
});

/** A value too large to read; the key actions stay on. */
export const RedisKeyBrowserInspectorTooLarge: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: { ...REDIS_TAB_WORLD, 'redisInspector.write': 'allowed' as const },
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'blob:huge'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300),
    click('[data-testid="redis-inspector-menu"]'),
    wait(200)
  ]
});

/** A module type shows as Other with `MBbloom--`. */
export const RedisKeyBrowserOtherType: StoryObj = scene({
  workspace: REDIS_KEYS_OTHER_TYPE,
  world: REDIS_TAB_WORLD
});

/** Go to key on an expired key, and the filter. */
export const RedisKeyBrowserGoTo: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: REDIS_TAB_WORLD,
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    fill('[data-testid="redis-filter-input"]', 'session'),
    wait(300),
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'session:44'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300)
  ]
});

/** The key browser's world with writes allowed, and Apply answering `applied`. */
const redisEditWorld = (applied: RedisApplyAnswer) => ({
  ...REDIS_TAB_WORLD,
  'redisInspector.read': (input: Parameters<typeof redisInspectorReadFrom>[0]) => {
    const answer = redisInspectorReadFrom(input);
    return answer.state === 'ok' ? { ...answer, write: 'allowed' as const } : answer;
  },
  'redisTabs.applyPlan': () => applied
});

const REDIS_EDIT_FORM = '[data-testid="redis-edit-form"]';

/** Add Field on a hash, its form filled and staged: the strip with one pending change. */
const stageField = [
  ...inspectKey('session:42'),
  click('[data-testid="redis-edit-add"]'),
  wait(200),
  fill(`${REDIS_EDIT_FORM} input`, 'plan'),
  fill(`${REDIS_EDIT_FORM} textarea`, 'pro'),
  click(`${REDIS_EDIT_FORM} button[type="submit"]`),
  wait(200)
];

/** A JSON key's Edit Value: the edit bar and its form with the whole document. */
export const RedisKeyBrowserEditJson: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [...inspectKey('config:app'), click('[data-testid="redis-edit-edit"]'), wait(200)]
});

/** Add Entry of a stream with a second field. */
export const RedisKeyBrowserEditStreamEntry: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey(String.fromCharCode(0x63, 0x61, 0x63, 0x68, 0x65, 0x3a, 0xff, 0xfe)),
    click('[data-testid="redis-edit-add"]'),
    wait(200),
    fill(`${REDIS_EDIT_FORM} [name="field"]`, 'temp'),
    fill(`${REDIS_EDIT_FORM} [name="value"]`, '21.5'),
    click('[data-testid="redis-edit-add-pair"]'),
    wait(200),
    fill(`${REDIS_EDIT_FORM} [name="field.2"]`, 'unit'),
    fill(`${REDIS_EDIT_FORM} [name="value.2"]`, 'C'),
    wait(200)
  ]
});

/** Remove Member from the menu of row `n` of the set `feature-flags`. */
const removeMember = (n: number) => [
  rightClick(`[data-testid="redis-table-value"] [data-testid="cell member, row ${n}"]`),
  wait(200),
  click('[data-testid="menu-item-redis.edit.remove"] button'),
  wait(200)
];

/** Removing a set's last member deletes the key. */
export const RedisKeyBrowserEditLastMember: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey('feature-flags'),
    ...removeMember(1),
    ...removeMember(2),
    ...removeMember(3)
  ]
});

/** The `user` row of the hash `session:42`, in the inspector's grid. */
const REDIS_HASH_ROW = '[data-testid="redis-table-value"] [data-testid="cell value, row 2"]';

/** A hash row's menu. */
export const RedisKeyBrowserRowMenu: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [...inspectKey('session:42'), rightClick(REDIS_HASH_ROW), wait(200)]
});

/** The field of the anchored editor over a cell under edit. */
const CELL_EDIT_FIELD = '[data-testid="anchored-editor"] [data-testid="edit-value"]';

/** The compact row form, for short values, adds and rows off the page. */
export const RedisKeyBrowserEditRow: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    click('[data-testid="redis-goto-button"]'),
    fill('[data-testid="redis-goto-input"]', 'otp:9'),
    press('[data-testid="redis-goto-input"]', 'Enter'),
    wait(300),
    click('[data-testid="redis-edit-edit"]'),
    wait(200),
    fill(`${REDIS_EDIT_FORM} textarea`, '771204'),
    wait(200)
  ]
});

/** A hash value edited in its cell. */
export const RedisKeyBrowserCellEdit: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey('session:42'),
    doubleClick(REDIS_HASH_ROW),
    wait(200),
    fill(CELL_EDIT_FIELD, '8'),
    wait(200)
  ]
});

/** The key browser with Stage edits off: an edit is written when it is saved. */
const redisDirectWorld = (applied: RedisApplyAnswer) => ({
  ...redisEditWorld(applied),
  'providerProfiles.get': (input: { connectionId: string }) =>
    input.connectionId === SESSIONS_REDIS_ID
      ? { ...SESSIONS_REDIS, config: { ...SESSIONS_REDIS.config, stageEdits: false } }
      : REDIS_TAB_WORLD['providerProfiles.get'](input)
});

/** A hash value open in its cell with Stage edits off: Save in place of Stage. */
export const RedisKeyBrowserDirectEditing: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisDirectWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey('session:42'),
    doubleClick(REDIS_HASH_ROW),
    wait(200),
    fill(CELL_EDIT_FIELD, '8'),
    wait(200)
  ]
});

/** A direct save with Undo. */
export const RedisKeyBrowserDirectSaved: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisDirectWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey('session:42'),
    doubleClick(REDIS_HASH_ROW),
    wait(200),
    fill(CELL_EDIT_FIELD, '8'),
    press(CELL_EDIT_FIELD, 'Enter'),
    wait(600)
  ]
});

/** A multi-line hash value grows a text box. */
export const RedisKeyBrowserCellEditTextBox: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey('session:42'),
    doubleClick('[data-testid="redis-table-value"] [data-testid="cell value, row 4"]'),
    wait(300)
  ]
});

/** A hash with a staged field: the strip, the staged list and Apply. */
export const RedisKeyBrowserEditPending: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: stageField
});

/** Apply of the staged field, committed: the success line, no draft. */
export const RedisKeyBrowserEditCommitted: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [...stageField, click('[data-testid="redis-draft-apply"]'), wait(400)]
});

/** An apply with no known outcome offers Check keys. */
export const RedisKeyBrowserEditUnknown: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({
    state: 'unknown',
    message: "Monghoul did not get the server's reply, so the command may have run."
  }),
  steps: [...stageField, click('[data-testid="redis-draft-apply"]'), wait(400)]
});

/** The key-action world, writable or read-only. */
const redisKeyWorld = (applied: RedisApplyAnswer, write: 'allowed' | 'read-only' = 'allowed') => ({
  ...redisEditWorld(applied),
  'providerProfiles.get': (input: { connectionId: string }) =>
    write === 'read-only' && input.connectionId === SESSIONS_REDIS.id
      ? {
          ...SESSIONS_REDIS,
          config: { ...SESSIONS_REDIS.config, accessMode: 'read-only' as const }
        }
      : REDIS_TAB_WORLD['providerProfiles.get'](input),
  'redisInspector.read': (input: Parameters<typeof redisInspectorReadFrom>[0]) => {
    const answer = redisInspectorReadFrom(input);
    return answer.state === 'ok' ? { ...answer, write } : answer;
  },
  'redisInspector.write': write
});

/** A key action's review, as the sidecar answers it for the hash `session:42`. */
const keyReview = (
  text: string,
  reasons: { code: 'delete-key' | 'rename-existing'; label: string }[]
) => ({
  token: 'review-token',
  expiresAt: 0,
  text,
  command: text.split(' ')[0] ?? '',
  commands: 1,
  commandNames: [text.split(' ')[0] ?? ''],
  keyCount: 1,
  reasons: reasons.map((one) => one.code),
  reasonLabels: reasons.map((one) => one.label),
  writeProtected: false,
  checked: 'key' as const,
  connectionName: 'Sessions',
  database: '0'
});

const NEW_KEY = '[data-testid="redis-new-key"]';

/** The TTL form. */
export const RedisKeyBrowserKeyActions: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The TTL was set.' }),
  steps: [...inspectKey('session:42'), click('[data-testid="redis-fact-ttl"]'), wait(200)]
});

/** The TTL form with a TTL that is no whole number: the words stay in the form. */
export const RedisKeyBrowserKeyTtlForm: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The TTL was set.' }),
  steps: [
    ...inspectKey('session:42'),
    click('[data-testid="redis-fact-ttl"]'),
    wait(200),
    fill('[data-testid="redis-ttl-form"] input[inputmode="numeric"]', '1.5'),
    click('[data-testid="redis-ttl-form"] button[type="submit"]'),
    wait(200)
  ]
});

/** Rename from the `...` menu: the name turns into a field that starts from it. */
export const RedisKeyBrowserKeyRenameInPlace: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was renamed.' }),
  steps: [
    ...inspectKey('session:42'),
    click('[data-testid="redis-inspector-menu"]'),
    wait(200),
    click('[data-testid="menu-item-rename"] button'),
    wait(200)
  ]
});

/** The inspector's `...` menu. */
export const RedisKeyBrowserInspectorMenu: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was deleted.' }),
  steps: [...inspectKey('session:42'), click('[data-testid="redis-inspector-menu"]'), wait(200)]
});

/** A read-only connection: key actions off with the reason. */
export const RedisKeyBrowserKeyActionsReadOnly: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'refused', message: 'This connection is read-only.' }, 'read-only'),
  steps: [...inspectKey('session:42'), click('[data-testid="redis-inspector-menu"]'), wait(200)]
});

/** Rename onto an existing key. */
export const RedisKeyBrowserKeyRenameExists: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was renamed.' }),
  steps: [
    ...inspectKey('session:42'),
    confirm({
      ...redisWriteConfirm(
        keyReview('RENAME session:42 session:43', [
          { code: 'rename-existing', label: 'RENAME onto a key that exists' }
        ])
      ),
      message:
        'A key named "session:43" exists. Rename replaces it, and its value is lost. Execute it anyway?',
      confirmLabel: 'Replace session:43'
    })
  ]
});

/** Delete asks on any connection, with its reason and UNLINK. */
export const RedisKeyBrowserKeyDeleteConfirm: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was deleted.' }),
  steps: [
    ...inspectKey('session:42'),
    // The key browser's words, as `redisBrowser.keyWrites.ts` sets them.
    confirm({
      ...redisWriteConfirm(
        keyReview('UNLINK session:42', [
          { code: 'delete-key', label: 'UNLINK, which deletes the whole key' }
        ])
      ),
      details: undefined,
      message: 'Delete session:42?',
      confirmLabel: 'Delete Key'
    })
  ]
});

/** New Key's band: a string, its value and a TTL. */
export const RedisKeyBrowserNewKey: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was created.' }),
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    click('[data-testid="redis-new-key-button"]'),
    wait(200),
    fill(`${NEW_KEY} input`, 'session:99'),
    fill(`${NEW_KEY} textarea`, 'token-abc'),
    fill(`${NEW_KEY} input[inputmode="numeric"]`, '30'),
    wait(200)
  ]
});

/** New Key of a name that exists: the band stays with its words. */
export const RedisKeyBrowserNewKeyExists: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({
    state: 'exists',
    message: 'A key with this name exists. Nothing was written.'
  }),
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    click('[data-testid="redis-new-key-button"]'),
    wait(200),
    fill(`${NEW_KEY} input`, 'session:42'),
    fill(`${NEW_KEY} textarea`, 'token-abc'),
    click(`${NEW_KEY} button[type="submit"]`),
    wait(400)
  ]
});

/** New Key with invalid JSON. */
export const RedisKeyBrowserNewKeyJsonError: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was created.' }),
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    click('[data-testid="redis-new-key-button"]'),
    wait(200),
    // The Type list opens, ArrowUp wraps from String to JSON, and Enter closes the list.
    click(`${NEW_KEY} [role="combobox"]`),
    press(`${NEW_KEY} [role="combobox"]`, 'ArrowUp'),
    press(`${NEW_KEY} [role="combobox"]`, 'Enter'),
    wait(200),
    fill(`${NEW_KEY} input`, 'config:new'),
    fill(`${NEW_KEY} textarea`, '{"a":'),
    click(`${NEW_KEY} button[type="submit"]`),
    wait(300)
  ]
});

/** A key's menu in the list. */
export const RedisKeyBrowserKeyMenu: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisKeyWorld({ state: 'committed', message: 'The key was deleted.' }),
  steps: [
    click('[data-testid="redis-scan-button"]'),
    wait(300),
    rightClick(`[data-tree-id="k:${btoa('session:42')}"]`),
    wait(200)
  ]
});

/** Refresh with a JSON edit staged. */
export const RedisKeyBrowserEditRefreshed: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [
    ...inspectKey('config:app'),
    click('[data-testid="redis-edit-edit"]'),
    wait(200),
    fill(`${REDIS_EDIT_FORM} textarea`, '{"theme":"dark","beta":true}'),
    click(`${REDIS_EDIT_FORM} button[type="submit"]`),
    wait(200),
    click('[data-testid="redis-inspector-refresh"]'),
    wait(400)
  ]
});

/** Refresh with a new field on a paged hash: "Some edited values were not checked." */
export const RedisKeyBrowserEditUnchecked: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({ state: 'committed', message: 'The changes were written.' }),
  steps: [...stageField, click('[data-testid="redis-inspector-refresh"]'), wait(400)]
});

/** An edit that another client's change made stale. */
export const RedisKeyBrowserEditConflict: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: redisEditWorld({
    state: 'conflict',
    message: 'Another client changed the value you edited. Nothing was written.'
  }),
  steps: [
    ...inspectKey('config:app'),
    click('[data-testid="redis-edit-edit"]'),
    wait(200),
    fill(`${REDIS_EDIT_FORM} textarea`, '{"theme":"dark","beta":true}'),
    click(`${REDIS_EDIT_FORM} button[type="submit"]`),
    wait(200),
    click('[data-testid="redis-draft-apply"]'),
    wait(400)
  ]
});

/** The key list's tree, where the selection keys land. */
const KEY_TREE = '[data-testid="redis-key-list"] [role="tree"]';

/** Three keys selected: a click on `session:42`, then Shift+Down twice. */
const selectThree = [
  ...inspectKey('session:42'),
  press(KEY_TREE, 'ArrowDown', { shiftKey: true }),
  press(KEY_TREE, 'ArrowDown', { shiftKey: true }),
  wait(200)
];

/** The review of a bulk action, as the sidecar answers it. */
const bulkReview = (over: Partial<RedisBulkReview> = {}): RedisBulkReview => ({
  token: 'review-token',
  expiresAt: 0,
  kind: 'delete',
  keys: 3,
  counted: 'all',
  sample: ['session:42', 'session:43', 'session:44'].map((key) => btoa(key)),
  reasons: ['bulk-delete'],
  reasonLabels: ['UNLINK of each selected key'],
  writeProtected: false,
  connectionName: 'Sessions',
  database: '0',
  ...over
});

/** A world whose bulk review and run answer as given; a run of null never ends. */
const bulkWorld = (
  run: RedisBulkSummary | null,
  review: RedisBulkReview = bulkReview(),
  write: 'allowed' | 'read-only' = 'allowed'
): MockWorld => ({
  ...redisKeyWorld({ state: 'committed', message: 'The key was deleted.' }, write),
  'redisBulk.prepare': () => review,
  'redisBulk.run': run ?? NEVER_RESOLVE
});

/** Three keys selected: the bar over the list with the count, Set TTL, Delete and Clear. */
export const RedisKeyBrowserSelection: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld(null),
  steps: selectThree
});

/** A read-only connection: the bar's write actions are off, each with its reason. */
export const RedisKeyBrowserSelectionReadOnly: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld(null, bulkReview(), 'read-only'),
  steps: selectThree
});

/** Set TTL on the selected keys: the bar's TTL form, a number and a unit. */
export const RedisKeyBrowserSelectionTtl: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld(null),
  steps: [
    ...selectThree,
    click('[data-testid="redis-bulk-ttl"]'),
    wait(200),
    fill('[data-testid="redis-bulk-ttl-form"] input', '12'),
    wait(200)
  ]
});

/** Delete of three selected keys: the confirm names the count and each key's UNLINK. */
export const RedisKeyBrowserBulkDeleteConfirm: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld(null),
  steps: [
    ...selectThree,
    confirm(
      redisBulkConfirm(bulkReview(), {
        kind: 'delete',
        keys: ['session:42', 'session:43', 'session:44'].map((key) => btoa(key))
      })
    )
  ]
});

/** Delete Keys Matching Pattern: the count the review read, the SCAN, and the note. */
export const RedisKeyBrowserPatternDeleteConfirm: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld(null),
  steps: [
    ...inspectKey('session:42'),
    confirm(
      redisBulkConfirm(
        bulkReview({
          kind: 'pattern',
          keys: 1_204,
          reasons: ['pattern-delete'],
          reasonLabels: ['UNLINK of each key that matches the pattern']
        }),
        { kind: 'pattern', pattern: 'session:*', type: 'hash' }
      )
    )
  ]
});

/** A bulk delete that runs: the bar says what it does, with Stop. */
export const RedisKeyBrowserBulkRunning: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld(null),
  steps: [
    ...selectThree,
    click('[data-testid="redis-bulk-delete"]'),
    wait(300),
    click('[data-testid="confirm-ok-btn"]'),
    wait(300)
  ]
});

/** A bulk delete's outcome: deleted, gone and refused keys. */
export const RedisKeyBrowserBulkOutcome: StoryObj = scene({
  workspace: REDIS_KEYS,
  world: bulkWorld({
    kind: 'delete',
    done: 1,
    gone: 1,
    failed: 1,
    reached: 3,
    ended: 'complete',
    failedKeys: [{ at: 1, prefix: 'NOPERM' }]
  }),
  steps: [
    ...selectThree,
    click('[data-testid="redis-bulk-delete"]'),
    wait(300),
    click('[data-testid="confirm-ok-btn"]'),
    wait(400)
  ]
});
