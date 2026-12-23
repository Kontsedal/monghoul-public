/**
 * Everything the footer, the Logs modal and the AI drawer read: in-flight operations, the
 * operation-log history, and the MCP settings, approval queue and activity trail. One operation has
 * no percentage (`progress: null`, the footer's sweeping bar), and the log holds a failed import
 * and a cancelled export, so the error styles reach the screen.
 */

import type { ActivityDetail, ActivityRow as LogRow } from '@shared/activity';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import type { OperationInfo } from '@shared/operations';

const NOW = Date.parse('2026-10-31T09:59:30.000Z');

// ── In-flight operations (the footer) ───────────────────────────────────

/** Nothing running — the footer's resting state, and what most stories want. */
export const NO_OPERATIONS: OperationInfo[] = [];

export const RUNNING_OPERATIONS: OperationInfo[] = [
  {
    id: 'op-export-orders',
    kind: 'export',
    status: 'running',
    progress: 67,
    title: 'Export shop.orders',
    progressDescription: '1,235,487 of 1,847,291 documents · 42 MB written',
    createdAt: '2026-10-31T09:57:02.000Z',
    connectionId: 'conn-prod',
    cancellable: true
  },
  {
    // Indeterminate: no percentage, so the row sweeps rather than fills.
    id: 'op-sync-analytics',
    kind: 'sync',
    status: 'running',
    progress: null,
    title: 'Sync collections · analytics',
    progressDescription: 'Reading collection statistics…',
    createdAt: '2026-10-31T09:59:18.000Z',
    connectionId: 'conn-prod',
    cancellable: false
  },
  {
    id: 'op-generate-events',
    kind: 'generate',
    status: 'running',
    progress: 12,
    title: 'Generate test data · analytics.events',
    progressDescription: '6,000 of 50,000 documents',
    createdAt: '2026-10-31T09:59:11.000Z',
    connectionId: 'conn-prod',
    cancellable: true
  }
];

/**
 * Three runs that ended in the last seconds: a write with no answer, a stopped backup and a failed
 * import, so the footer's three verdicts sit side by side.
 */
export const SETTLED_OPERATIONS: OperationInfo[] = [
  {
    id: 'op-update-orders',
    kind: 'query',
    status: 'unknown',
    progress: null,
    title: 'Query on shop.orders',
    progressDescription:
      'The write was sent and the connection closed before it answered. Check the database before you run it again.',
    createdAt: '2026-10-31T09:59:20.000Z',
    connectionId: 'conn-prod',
    cancellable: false
  },
  {
    id: 'op-backup-shop',
    kind: 'export',
    status: 'cancelled',
    progress: 41,
    title: 'Export shop.orders',
    progressDescription: 'Cancelled by user',
    createdAt: '2026-10-31T09:58:40.000Z',
    connectionId: 'conn-prod',
    cancellable: false
  },
  {
    id: 'op-import-users',
    kind: 'import',
    status: 'failed',
    progress: 12,
    title: 'Import users.json into shop.users',
    progressDescription: 'Failed: E11000 duplicate key error',
    createdAt: '2026-10-31T09:58:55.000Z',
    connectionId: 'conn-prod',
    cancellable: false
  }
];

/**
 * The pushes that put {@link SETTLED_OPERATIONS} on the footer. The footer shows a settled run only
 * when it watched the run while it ran, as the app does: a run that started and ended between two
 * polls is dropped. So each run is pushed as started, then as settled.
 */
export function settledOperationPushes(emit: (event: unknown) => void): () => void {
  const timer = setTimeout(() => {
    for (const operation of SETTLED_OPERATIONS) {
      emit({
        type: 'operation:started',
        payload: { operation: { ...operation, status: 'running' } }
      });
    }
    for (const operation of SETTLED_OPERATIONS) {
      emit({ type: 'operation:settled', payload: { operation } });
    }
  }, 100);
  return () => clearTimeout(timer);
}

/**
 * The activity list's rows: canonical records with the start of a
 * stored request. A running query, an MCP query, a failed import, a cancelled export, a rename,
 * an index create, a drop and a copy, so every row style and state shape is on screen.
 */
function logRow(
  minutesAgo: number,
  row: Partial<LogRow> &
    Pick<LogRow, 'logId' | 'category' | 'action' | 'state'> & {
      database?: string;
      collection?: string;
      connection?: { id: string; name: string };
    }
): LogRow {
  const { database = 'shop', collection, connection, ...rest } = row;
  const profile = connection ?? { id: 'conn-prod', name: 'Production' };
  const started = new Date(NOW - minutesAgo * 60_000).toISOString();
  return {
    version: 1,
    operationId: rest.logId,
    parentOperationId: null,
    providerId: 'mongodb',
    origin: 'user',
    source: 'editor',
    connectionId: profile.id,
    targetSnapshot: {
      kind: 'saved',
      version: 1,
      profileId: profile.id,
      label: profile.name,
      native: {
        providerId: 'mongodb',
        database,
        ...(collection ? { collection } : {})
      }
    },
    startedAt: started,
    finishedAt: rest.state === 'running' ? null : started,
    durationMs: 42,
    summary: `${rest.category}.${rest.action}`,
    capture: { request: 'unavailable', response: 'unavailable' },
    ...rest
  };
}

/** A row whose request is stored: its preview is the request text. */
const withRequest = (text: string): Partial<LogRow> => ({
  requestPreview: text,
  capture: { request: 'stored', response: 'unavailable' }
});

export const OPERATION_LOGS: LogRow[] = [
  logRow(0, {
    logId: 'log-8',
    category: 'query',
    action: 'execute',
    state: 'running',
    collection: 'orders',
    durationMs: null,
    ...withRequest("db.orders.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])")
  }),
  logRow(1, {
    logId: 'log-1',
    category: 'query',
    action: 'execute',
    state: 'success',
    collection: 'orders',
    durationMs: 14,
    counts: { returned: '5' },
    ...withRequest("db.orders.find({ status: 'processing' }).limit(50)")
  }),
  logRow(4, {
    logId: 'log-2',
    category: 'query',
    action: 'execute',
    state: 'success',
    database: 'analytics',
    collection: 'events',
    // An MCP-origin row: the log marks who caused it, and the badge is only visible when one
    // of the rows actually has this set.
    origin: 'mcp',
    source: 'mcp',
    durationMs: 402,
    counts: { returned: '1' },
    ...withRequest("db.events.aggregate([{ $match: { name: 'purchase' } }, { $count: 'n' }])")
  }),
  logRow(9, {
    logId: 'log-3',
    category: 'transfer',
    action: 'import',
    state: 'error',
    source: 'sidebar',
    collection: 'customers',
    durationMs: 8_412,
    error: {
      code: 'OPERATION_FAILED',
      message: 'E11000 duplicate key error collection: shop.customers index: email_1'
    },
    transfer: { format: 'json', fileName: 'customers.json', failed: '1' }
  }),
  logRow(23, {
    logId: 'log-4',
    category: 'transfer',
    action: 'export',
    state: 'cancelled',
    source: 'sidebar',
    collection: 'orders',
    durationMs: 31_009,
    transfer: { format: 'csv', fileName: 'orders.csv' }
  }),
  logRow(30, {
    logId: 'log-9',
    category: 'administration',
    action: 'rename',
    state: 'success',
    source: 'sidebar',
    collection: 'orders_old',
    durationMs: 96,
    command: 'db.getCollection("orders_old").renameCollection("orders_2025")',
    renamedTo: { collection: 'orders_2025' }
  }),
  logRow(41, {
    logId: 'log-5',
    category: 'administration',
    action: 'index',
    state: 'success',
    source: 'sidebar',
    collection: 'orders',
    durationMs: 1_284,
    command: 'db.getCollection("orders").createIndex({ status: 1 })'
  }),
  logRow(96, {
    logId: 'log-6',
    category: 'administration',
    action: 'drop',
    state: 'interrupted',
    source: 'sidebar',
    collection: 'sessions',
    durationMs: 204,
    command: 'db.getCollection("sessions").drop()'
  }),
  logRow(180, {
    logId: 'log-7',
    category: 'transfer',
    action: 'copy',
    state: 'success',
    source: 'sidebar',
    connection: { id: 'conn-staging', name: 'Staging' },
    collection: 'products',
    durationMs: 4_120,
    transfer: {
      collections: '1',
      destination: { profileId: 'conn-prod', label: 'Production', database: 'shop' }
    }
  })
];

/** One page: every row fits, so there is no next page. */
export const OPERATION_LOG_PAGE = {
  rows: OPERATION_LOGS,
  nextCursor: null,
  boundary: 'story-boundary'
};

/** The facets the list's filters offer: the collections the rows name. */
export const OPERATION_LOG_FACETS = {
  providers: ['mongodb'],
  categories: ['administration', 'query', 'transfer'],
  connections: [
    { id: 'conn-prod', label: 'Production' },
    { id: 'conn-staging', label: 'Staging' }
  ],
  databases: ['analytics', 'shop'],
  collections: ['customers', 'events', 'orders', 'orders_old', 'products', 'sessions']
};

/**
 * `getActivity`: the row with its full stored request. Every story names a row of the list,
 * so an unknown ID answers the first row rather than a value the procedure never returns.
 */
export function operationLogDetail(input: { logId: string } | undefined): ActivityDetail {
  const row = OPERATION_LOGS.find((log) => log.logId === input?.logId) ?? OPERATION_LOGS[0]!;
  const { requestPreview, ...activity } = row;
  return {
    activity,
    ...(requestPreview
      ? {
          request: {
            version: 1,
            providerId: 'mongodb',
            kind: 'javascript',
            database: activityDatabase(row),
            text: requestPreview
          }
        }
      : {})
  };
}

function activityDatabase(row: LogRow): string {
  const target = row.targetSnapshot;
  return target.kind === 'saved' && target.native?.providerId === 'mongodb'
    ? (target.native.database ?? '')
    : '';
}

/** A PostgreSQL read of the log: its SQL, on a schema of the demo's `shop`. */
const SQL_LOG_TEXT =
  "SELECT c.country, count(*) AS orders\nFROM sales.orders AS o\nJOIN sales.customers AS c ON c.id = o.customer_id\nWHERE o.status <> 'cancelled'\nGROUP BY c.country\nORDER BY orders DESC";

const POSTGRESQL_LOG_ROW: LogRow = {
  ...logRow(1, {
    logId: 'log-pg',
    category: 'query',
    action: 'execute',
    state: 'success',
    durationMs: 9,
    counts: { returned: '8' },
    connection: { id: 'conn-analytics', name: 'Analytics' },
    ...withRequest(SQL_LOG_TEXT)
  }),
  providerId: 'postgresql',
  targetSnapshot: {
    kind: 'saved',
    version: 1,
    profileId: 'conn-analytics',
    label: 'Analytics',
    native: {
      providerId: 'postgresql',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'schema',
        database: 'shop',
        schema: 'sales'
      }
    }
  }
};

/** The log with the PostgreSQL read first, and both database types in the facet. */
export const OPERATION_LOG_PAGE_WITH_SQL = {
  ...OPERATION_LOG_PAGE,
  rows: [POSTGRESQL_LOG_ROW, ...OPERATION_LOGS]
};
export const OPERATION_LOG_FACETS_WITH_SQL = {
  ...OPERATION_LOG_FACETS,
  providers: ['mongodb', 'postgresql']
};

/** `getActivity` over that page: the PostgreSQL row answers its SQL request. */
export function operationLogDetailWithSql(input: { logId: string } | undefined): ActivityDetail {
  if (input?.logId !== POSTGRESQL_LOG_ROW.logId) return operationLogDetail(input);
  const { requestPreview: _preview, ...activity } = POSTGRESQL_LOG_ROW;
  return {
    activity,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'sales',
      text: SQL_LOG_TEXT
    }
  };
}

/** `stripped` is the repository's own default when the row says nothing. */
export const RESPONSE_STORAGE_CONFIG = { mode: 'stripped' as const, maxSizeKb: 256 };

/** The server's state as `mcp.getSettings` reports it (`mcpHttpHost.ts`). */
type MCPServerStateFixture =
  | { state: 'off' }
  | { state: 'starting' }
  | { state: 'running'; port: number }
  | { state: 'failed'; reason: string };

export const MCP_SETTINGS_OFF = {
  enabled: false,
  token: 'kQ3n8xVb2Lp9RtYw4ZcE7mHs1JdF6gAu',
  reviewModeEnabled: true,
  port: null,
  scope: defaultMCPScope(),
  toolPolicy: defaultMCPToolPolicy(),
  activityArgsMode: 'summary' as const,
  blockedCategories: [],
  blockedTools: [],
  toolsToReview: [],
  skipQueryTabs: false,
  activePort: null,
  /*
   * EMPTY, because that is what the sidecar answers. `app.ts`:
   *
   *   getMCPUrl: () => (mcpServerPort ? `http://${MCP_HOSTNAME}:${mcpServerPort}/mcp` : '')
   *
   * `mcpServerPort` is set when the server binds, so with `activePort: null` the real answer is
   * `''`. A fixture that disagrees with the server is worse than no fixture at all: anything that
   * reads `url` in a disabled state gets the answer the sidecar would give.
   */
  url: '',
  server: { state: 'off' } as MCPServerStateFixture,
  activeSessions: 0,
  activeClients: []
};

/**
 * The Permissions rows, as `mcp.listPermissionTiers` computes them from the real tool maps.
 *
 * Unlisted, this procedure answers `null` and the section renders its always-allowed row with no
 * dropdowns under it — a permissions panel that appears to have no permissions, which is the one
 * shape the view has an error state for. The counts are illustrative, and the story asserts
 * nothing about them.
 */
export const MCP_PERMISSION_TIERS = [
  { tier: 'workspace' as const, toolCount: 40 },
  { tier: 'appDelete' as const, toolCount: 4 },
  { tier: 'database' as const, toolCount: 7 }
];

export const MCP_SETTINGS_ON = {
  ...MCP_SETTINGS_OFF,
  enabled: true,
  port: 7778,
  activePort: 7778,
  url: 'http://127.0.0.1:7778/mcp',
  server: { state: 'running', port: 7778 } as MCPServerStateFixture,
  activeSessions: 2,
  activeClients: [
    {
      sessionId: 'sess-4b81',
      clientName: 'Claude Code',
      clientVersion: '2.4.1',
      connectedAt: NOW - 1_820_000,
      lastActivity: NOW - 12_000
    },
    {
      sessionId: 'sess-2f19',
      clientName: 'Cursor',
      clientVersion: '1.8.0',
      connectedAt: NOW - 900_000,
      lastActivity: NOW - 880_000
    }
  ]
};

/**
 * The running server after a 1.x upgrade marked two tools: each
 * merges 1.x tools whose switches disagreed, so each stayed off and waits for the user. One is an
 * essentials tool, whose row has no switch, so only the notice can decide it.
 */
export const MCP_SETTINGS_REVIEW = {
  ...MCP_SETTINGS_ON,
  blockedTools: ['pin_set', 'resource_list'],
  toolsToReview: ['pin_set', 'resource_list']
};

/**
 * The tool groups `mcp.listToolCategories` answers, cut to two groups with v2 names. Unlisted, the
 * procedure answers nothing and the Tools section renders nothing at all.
 */
export const MCP_TOOL_CATEGORIES = [
  {
    category: 'essentials' as const,
    toolCount: 4,
    tools: [
      {
        name: 'query_execute',
        risk: 'destructive' as const,
        summary: 'Run a query',
        blocked: false,
        tier: 'database' as const
      },
      {
        name: 'profile_list',
        risk: 'read' as const,
        summary: 'List your saved connections',
        blocked: false,
        tier: null
      },
      {
        name: 'resource_list',
        risk: 'read' as const,
        summary: 'Refresh the list of databases or collections on a connection',
        blocked: true,
        tier: null
      },
      {
        name: 'result_get',
        risk: 'read' as const,
        summary: 'Read the result of a query run',
        blocked: false,
        tier: null
      }
    ],
    blocked: false,
    blockable: false
  },
  {
    category: 'pinned' as const,
    toolCount: 2,
    tools: [
      {
        name: 'pin_set',
        risk: 'write' as const,
        summary: 'Pin a collection to your sidebar',
        blocked: true,
        tier: 'workspace' as const
      },
      {
        name: 'pin_list',
        risk: 'read' as const,
        summary: 'List the collections pinned to your sidebar',
        blocked: false,
        tier: null
      }
    ],
    blocked: false,
    blockable: true
  }
];

/**
 * One approval waiting on a human: a destructive query against a write-protected collection, which
 * turns on every part of the card at once. Its timestamps are relative to now, unlike the rest of
 * this file: the drawer hides anything past `expiresAt`, so a fixed date would hide the card on
 * every later day.
 */
const APPROVAL_NOW = Date.now();
export const PENDING_APPROVALS = [
  {
    id: 'apr-8k2n4x',
    kind: 'query' as const,
    toolName: 'execute_query',
    risk: 'destructive' as const,
    sessionId: 'sess-4b81',
    summary: "Run a query on Production / shop that deletes documents from 'orders'",
    presentation: {
      title: "Run a destructive query on 'orders'",
      consequence:
        'Documents matching the filter are removed. This cannot be undone from Monghoul.',
      verb: 'Run query'
    },
    argsPreview: {
      code: "db.orders.deleteMany({ status: 'cancelled', placedAt: { $lt: ISODate('2026-01-01') } })"
    },
    tabId: undefined,
    connectionId: 'conn-prod',
    connectionName: 'Production',
    dbName: 'shop',
    destructiveHints: ['deleteMany'],
    writeProtection: {
      connectionName: 'Production',
      target: 'shop.orders',
      scope: 'collection' as const
    },
    requestedAt: APPROVAL_NOW - 18_000,
    holdUntil: APPROVAL_NOW + 2_000,
    expiresAt: APPROVAL_NOW + 102_000,
    status: 'pending' as const
  }
];

export const NO_APPROVALS: typeof PENDING_APPROVALS = [];

type ActivityRow = {
  id: string;
  type: 'session_init' | 'tool_call';
  toolName?: string;
  sessionId?: string;
  clientName?: string;
  clientVersion?: string;
  riskClass?: 'read' | 'write' | 'destructive';
  connectionId?: string;
  connectionName?: string;
  dbName?: string;
  argsSummary?: Record<string, unknown>;
  title?: string;
  outcome: 'success' | 'error' | 'denied_scope' | 'rejected' | 'expired' | 'pending';
  error?: string;
  approvalDecision?: 'approved' | 'rejected' | 'expired';
  approvalLatencyMs?: number;
  durationMs?: number;
  tabId?: string;
  /**
   * The operation a reviewed query ran under, the digests of what was sent and approved, and
   * whether the user edited it.
   */
  operationId?: string;
  submittedDigest?: string;
  executedDigest?: string;
  modifiedByUser?: boolean;
  createdAt: number;
};

/** A trail with all four interesting outcomes in it: allowed, approved, rejected, scope-denied. */
export const MCP_ACTIVITY: ActivityRow[] = [
  {
    id: 'act-0',
    type: 'tool_call',
    toolName: 'query_execute',
    sessionId: 'sess-4b81',
    clientName: 'Claude Code',
    clientVersion: '2.4.1',
    riskClass: 'destructive',
    connectionId: 'conn-staging',
    connectionName: 'Staging',
    dbName: 'shop',
    title: 'Run a query on Staging / shop',
    argsSummary: {
      code: "db.orders.updateMany({ status: 'stale' }, { $set: { archived: true } })"
    },
    outcome: 'success',
    approvalDecision: 'approved',
    approvalLatencyMs: 12_400,
    durationMs: 380,
    operationId: 'k2Vq8aP1zR.orders-archive',
    submittedDigest: 'sha256:4f1c9a2e7b3d8c60',
    executedDigest: 'sha256:9d07e1b45a6c2f38',
    modifiedByUser: true,
    createdAt: NOW - 30_000
  },
  {
    id: 'act-1',
    type: 'tool_call',
    toolName: 'execute_query',
    sessionId: 'sess-4b81',
    clientName: 'Claude Code',
    clientVersion: '2.4.1',
    riskClass: 'read',
    connectionId: 'conn-prod',
    connectionName: 'Production',
    dbName: 'analytics',
    title: 'Run a query on Production / analytics',
    argsSummary: { collection: 'events', limit: 50 },
    outcome: 'success',
    durationMs: 412,
    createdAt: NOW - 62_000
  },
  {
    id: 'act-2',
    type: 'tool_call',
    toolName: 'create_index',
    sessionId: 'sess-4b81',
    clientName: 'Claude Code',
    clientVersion: '2.4.1',
    riskClass: 'write',
    connectionId: 'conn-staging',
    connectionName: 'Staging',
    dbName: 'shop',
    title: "Create index on 'orders'",
    argsSummary: { keys: { status: 1 } },
    outcome: 'success',
    approvalDecision: 'approved',
    approvalLatencyMs: 4_180,
    durationMs: 1_284,
    createdAt: NOW - 184_000
  },
  {
    id: 'act-3',
    type: 'tool_call',
    toolName: 'drop_collection',
    sessionId: 'sess-4b81',
    clientName: 'Claude Code',
    clientVersion: '2.4.1',
    riskClass: 'destructive',
    connectionId: 'conn-prod',
    connectionName: 'Production',
    dbName: 'shop',
    title: "Delete collection 'audit_log'",
    outcome: 'rejected',
    approvalDecision: 'rejected',
    approvalLatencyMs: 9_020,
    createdAt: NOW - 402_000
  },
  {
    id: 'act-4',
    type: 'tool_call',
    toolName: 'list_connections',
    sessionId: 'sess-2f19',
    clientName: 'Cursor',
    clientVersion: '1.8.0',
    riskClass: 'read',
    title: 'List saved connections',
    outcome: 'denied_scope',
    error: 'Connection "Production" is outside this session\'s allowed scope',
    createdAt: NOW - 880_000
  },
  {
    id: 'act-5',
    type: 'session_init',
    sessionId: 'sess-2f19',
    clientName: 'Cursor',
    clientVersion: '1.8.0',
    title: 'Session started',
    outcome: 'success',
    createdAt: NOW - 900_000
  }
];
