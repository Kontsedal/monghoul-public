/**
 * The Logs modal's connection rows for the scenes: five engines, queries with their connection
 * attempts, failed tests and opens with a stage, reconnects, an unsaved test, catalog work and a
 * storm of 2,000 failed reconnects under one run. `CONNECTION_LOGS_WORLD` answers the activity
 * routes as functions of their input, so views, chevrons and filters change the list as the real
 * route would. Split from `activity.ts` for the file-size cap.
 */
import type {
  ActivityDetail,
  ActivityFacetCounts,
  ActivityFilter,
  ActivityStep,
  ActivityRow as LogRow
} from '@shared/activity';
import { PRODUCTION } from './connections';
import { ANALYTICS_ID, ANALYTICS_SUMMARY } from './postgresqlCatalog';
import { SESSIONS_REDIS_ID, SESSIONS_REDIS_SUMMARY } from './redisCatalog';

const NOW = Date.parse('2026-10-31T09:59:30.000Z');
const ago = (seconds: number) => NOW - seconds * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

interface RowSpec extends Partial<LogRow> {
  logId: string;
  category: string;
  action: string;
  state: LogRow['state'];
  /** Seconds before now. */
  at: number;
  ms?: number | null;
  profile?: { id: string; name: string; providerId: string };
}

const MONGO = { id: PRODUCTION.id, name: PRODUCTION.name, providerId: 'mongodb' };
const PG = { id: ANALYTICS_ID, name: ANALYTICS_SUMMARY.name, providerId: 'postgresql' };
const REDIS = { id: SESSIONS_REDIS_ID, name: SESSIONS_REDIS_SUMMARY.name, providerId: 'redis' };
const CH = { id: 'conn-events-ch', name: 'Events', providerId: 'clickhouse' };
const SQLITE = { id: 'conn-local-file', name: 'local.db', providerId: 'sqlite' };

function row(spec: RowSpec): LogRow {
  const { at, ms = 40, profile = MONGO, ...rest } = spec;
  const started = ago(at);
  const running = rest.state === 'running' || rest.state === 'queued';
  return {
    version: 1,
    operationId: rest.logId,
    parentOperationId: null,
    providerId: profile.providerId,
    origin: 'user',
    source: rest.category === 'connection' ? 'sidebar' : 'editor',
    connectionId: profile.id,
    targetSnapshot: { kind: 'saved', version: 1, profileId: profile.id, label: profile.name },
    startedAt: iso(started),
    finishedAt: running ? null : iso(started + (ms ?? 0)),
    durationMs: running ? null : ms,
    summary: `${rest.category}.${rest.action}`,
    capture: { request: 'unavailable', response: 'unavailable' },
    ...rest
  };
}

const failure = (phase: string, message: string, code = 'CONNECT_FAILED') => ({
  error: { code, phase, message }
});

/** A PostgreSQL read with three attempts under it: a failed open, a failed and a good reconnect. */
const ORDERS_QUERY = row({
  logId: 'lq-orders',
  category: 'query',
  action: 'execute',
  state: 'success',
  at: 60,
  ms: 2140,
  profile: PG,
  requestPreview: 'SELECT id, status, total FROM sales.orders ORDER BY created_at DESC LIMIT 50',
  capture: { request: 'stored', response: 'unavailable' },
  children: { total: 3, failed: 2, running: 0 }
});

const ORDERS_ATTEMPTS: LogRow[] = [
  row({
    logId: 'lc-pg-open',
    category: 'connection',
    action: 'open',
    state: 'error',
    at: 60,
    ms: 310,
    profile: PG,
    parentOperationId: 'lq-orders',
    ...failure('auth', 'password authentication failed for user "[hidden]"', 'AUTH_FAILED')
  }),
  row({
    logId: 'lc-pg-re2',
    category: 'connection',
    action: 'reconnect',
    state: 'error',
    at: 59,
    ms: 1200,
    profile: PG,
    origin: 'system',
    source: 'background',
    reason: 'connection-lost',
    attempt: 2,
    parentOperationId: 'lq-orders',
    ...failure('tcp', 'connect ECONNREFUSED [hidden]')
  }),
  row({
    logId: 'lc-pg-re3',
    category: 'connection',
    action: 'reconnect',
    state: 'success',
    at: 58,
    ms: 420,
    profile: PG,
    origin: 'system',
    source: 'background',
    reason: 'connection-lost',
    attempt: 3,
    parentOperationId: 'lq-orders'
  })
];

/** A MongoDB query that ended, with a reconnect under it that still runs. */
const BUSY_QUERY = row({
  logId: 'lq-busy',
  category: 'query',
  action: 'execute',
  state: 'success',
  at: 30,
  ms: 90,
  requestPreview: "db.orders.find({ status: 'open' })",
  capture: { request: 'stored', response: 'unavailable' },
  children: { total: 1, failed: 0, running: 1 }
});

const BUSY_ATTEMPT = row({
  logId: 'lc-mongo-re',
  category: 'connection',
  action: 'reconnect',
  state: 'running',
  at: 29,
  origin: 'system',
  source: 'background',
  reason: 'connection-lost',
  attempt: 1,
  parentOperationId: 'lq-busy'
});

/** A ClickHouse query whose server went away: 2,000 failed reconnects under one run. */
const STORM_QUERY = row({
  logId: 'lq-storm',
  category: 'query',
  action: 'execute',
  state: 'error',
  at: 600,
  ms: 64_000,
  profile: CH,
  requestPreview: 'SELECT count() FROM events.page_views',
  capture: { request: 'stored', response: 'unavailable' },
  children: { total: 2000, failed: 2000, running: 0 },
  ...failure('connect', 'Timeout connecting to the server', 'OPERATION_FAILED')
});

const STORM_ATTEMPTS: LogRow[] = Array.from({ length: 50 }, (_, i) =>
  row({
    logId: `lc-storm-${i + 1}`,
    category: 'connection',
    action: 'reconnect',
    state: 'error',
    at: 599 - i,
    ms: 1000,
    profile: CH,
    origin: 'system',
    source: 'background',
    reason: 'connection-lost',
    attempt: i + 1,
    parentOperationId: 'lq-storm',
    ...failure('tcp', 'connect ECONNREFUSED [hidden]')
  })
);

export const FAILED_OPEN_ID = 'lc-mongo-open';
export const UNSAVED_TEST_ID = 'lc-unsaved-test';

const ROOTS: LogRow[] = [
  BUSY_QUERY,
  ORDERS_QUERY,
  row({
    logId: 'lc-redis-test',
    category: 'connection',
    action: 'test',
    state: 'error',
    at: 120,
    ms: 85,
    profile: REDIS,
    source: 'connection-form',
    ...failure(
      'auth',
      'WRONGPASS invalid username-password pair or user is disabled.',
      'AUTH_FAILED'
    )
  }),
  row({
    logId: FAILED_OPEN_ID,
    category: 'connection',
    action: 'open',
    state: 'error',
    at: 180,
    ms: 5012,
    ...failure('auth', 'Authentication failed.', 'AUTH_FAILED')
  }),
  row({
    logId: UNSAVED_TEST_ID,
    category: 'connection',
    action: 'test',
    state: 'error',
    at: 240,
    ms: 30_000,
    connectionId: null,
    providerId: 'clickhouse',
    source: 'connection-form',
    targetSnapshot: {
      kind: 'unsaved-test',
      version: 1,
      providerId: 'clickhouse',
      label: 'New connection'
    },
    ...failure('tls', 'unable to verify the first certificate')
  }),
  row({
    logId: 'lk-pg-list',
    category: 'catalog',
    action: 'list',
    state: 'success',
    at: 300,
    ms: 64,
    profile: PG,
    source: 'sidebar'
  }),
  row({
    logId: 'lc-sqlite-open',
    category: 'connection',
    action: 'open',
    state: 'success',
    at: 360,
    ms: 12,
    profile: SQLITE
  }),
  row({
    logId: 'lq-redis',
    category: 'query',
    action: 'execute',
    state: 'success',
    at: 420,
    ms: 3,
    profile: REDIS,
    requestPreview: 'HGETALL session:4f2a',
    capture: { request: 'stored', response: 'unavailable' }
  }),
  row({
    logId: 'lc-redis-off',
    category: 'connection',
    action: 'disconnect',
    state: 'success',
    at: 480,
    ms: 4,
    profile: REDIS
  }),
  STORM_QUERY
];

const CHILDREN = [...ORDERS_ATTEMPTS, BUSY_ATTEMPT, ...STORM_ATTEMPTS];
const ALL_ROWS = [...ROOTS, ...CHILDREN];

/** The steps of each operation, in ms. A step with no end on an ended row draws a cut mark. */
const STEPS: Record<string, ActivityStep[]> = {
  'lq-orders': [
    {
      sequence: 1,
      phase: 'queued',
      startedAt: ago(60),
      finishedAt: ago(60) + 180,
      outcome: 'success'
    },
    { sequence: 2, phase: 'cleanup', startedAt: ago(60) + 1900, finishedAt: null, outcome: null }
  ],
  'lc-pg-open': [
    {
      sequence: 1,
      phase: 'tunnel',
      startedAt: ago(60),
      finishedAt: ago(60) + 120,
      outcome: 'success'
    },
    {
      sequence: 2,
      phase: 'connect',
      startedAt: ago(60) + 120,
      finishedAt: ago(60) + 310,
      outcome: 'error'
    }
  ],
  [FAILED_OPEN_ID]: [
    {
      sequence: 1,
      phase: 'connect',
      startedAt: ago(180),
      finishedAt: ago(180) + 5012,
      outcome: 'error'
    }
  ],
  // Redis signs in inside its handshake, so the failed step is Connecting.
  'lc-redis-test': [
    {
      sequence: 1,
      phase: 'connect',
      startedAt: ago(120),
      finishedAt: ago(120) + 85,
      outcome: 'error'
    }
  ],
  'lc-mongo-re': [
    { sequence: 1, phase: 'connect', startedAt: ago(29), finishedAt: null, outcome: null }
  ]
};

function matches(
  row: LogRow,
  f: ActivityFilter,
  skip?: 'states' | 'categories' | 'origins'
): boolean {
  if (f.parentOperationId !== undefined) {
    if (row.parentOperationId !== f.parentOperationId) return false;
  } else if ((f.mode ?? 'roots') === 'roots' && row.parentOperationId !== null) {
    return false;
  }
  if (skip !== 'categories' && f.categories && !f.categories.includes(row.category)) return false;
  if (skip !== 'categories' && f.actions && !f.actions.includes(row.action)) return false;
  if (skip !== 'states' && f.states && !f.states.includes(row.state)) return false;
  if (skip !== 'origins' && f.origins && !f.origins.includes(row.origin)) return false;
  if (f.providers && !f.providers.includes(row.providerId ?? '')) return false;
  if (f.connectionId && row.connectionId !== f.connectionId) return false;
  return true;
}

const listOf = (f: ActivityFilter | undefined) => ALL_ROWS.filter((r) => matches(r, f ?? {}));

function tally(rows: LogRow[], key: (row: LogRow) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[key(r)] = (out[key(r)] ?? 0) + 1;
  return out;
}

/** The storm's count is its own, since the world holds 50 of its 2,000 rows. */
/** The storm rows the world does not hold: 2,000 in the history, 50 of them in the world. */
const UNHELD_STORM = 2000 - STORM_ATTEMPTS.length;

/**
 * The storm's count is its own, since the world holds 50 of its 2,000 rows. A flat count of
 * failed connection work holds the other 1,950 too, so the Failed connections number agrees with
 * the "2000 failed" on the storm's row.
 */
function countOf(f: ActivityFilter | undefined): number {
  if (f?.parentOperationId === 'lq-storm') return 2000;
  const listed = listOf(f).length;
  const holdsStorm = listOf(f).some((r) => r.parentOperationId === 'lq-storm');
  return holdsStorm ? listed + UNHELD_STORM : listed;
}

function countsOf(input: { filter?: ActivityFilter } | undefined): ActivityFacetCounts {
  const f = input?.filter ?? {};
  return {
    total: listOf(f).length,
    states: tally(
      ALL_ROWS.filter((r) => matches(r, f, 'states')),
      (r) => r.state
    ),
    categories: tally(
      ALL_ROWS.filter((r) => matches(r, f, 'categories')),
      (r) => r.category
    ),
    origins: tally(
      ALL_ROWS.filter((r) => matches(r, f, 'origins')),
      (r) => r.origin
    )
  };
}

function detailOf(input: { logId: string } | undefined): ActivityDetail {
  const found = ALL_ROWS.find((r) => r.logId === input?.logId) ?? ROOTS[0]!;
  const { requestPreview, children: _children, ...activity } = found;
  const parent = ALL_ROWS.find((r) => r.operationId === found.parentOperationId);
  return {
    activity,
    ...(requestPreview
      ? {
          request: {
            version: 1,
            providerId: found.providerId ?? 'mongodb',
            kind: found.providerId === 'redis' ? 'command' : 'sql',
            text: requestPreview
          }
        }
      : {}),
    ...(parent ? { parent: { logId: parent.logId } } : {})
  };
}

/** The activity routes and the profiles of the mixed history. */
export const CONNECTION_LOGS_WORLD = {
  'providerProfiles.list': [
    {
      id: PRODUCTION.id,
      providerId: 'mongodb',
      name: PRODUCTION.name,
      color: PRODUCTION.color ?? null,
      sortOrder: 0,
      configRevision: 1,
      availability: 'available' as const
    },
    ANALYTICS_SUMMARY,
    SESSIONS_REDIS_SUMMARY
  ],
  'operationLogs.listActivities': (input: { filter?: ActivityFilter } | undefined) => ({
    rows: listOf(input?.filter).slice(0, 50),
    nextCursor: null,
    boundary: 'story-boundary'
  }),
  'operationLogs.countActivities': (input: { filter?: ActivityFilter } | undefined) =>
    countOf(input?.filter),
  'operationLogs.activityCounts': countsOf,
  'operationLogs.activityFacets': {
    providers: ['clickhouse', 'mongodb', 'postgresql', 'redis', 'sqlite'],
    categories: ['catalog', 'connection', 'query'],
    connections: [MONGO, PG, REDIS, CH, SQLITE].map((p) => ({ id: p.id, label: p.name })),
    databases: [],
    collections: []
  },
  'operationLogs.getActivity': detailOf,
  'operationLogs.listActivitySteps': (input: { operationId: string } | undefined) =>
    STEPS[input?.operationId ?? ''] ?? []
};

/** The Failed connections view with nothing in it. */
export const NO_FAILED_CONNECTIONS_WORLD = {
  ...CONNECTION_LOGS_WORLD,
  'operationLogs.listActivities': () => ({
    rows: [],
    nextCursor: null,
    boundary: 'story-boundary'
  }),
  'operationLogs.countActivities': 0,
  'operationLogs.activityCounts': { total: 0, states: {}, categories: {}, origins: {} }
};

/** 50 rows on screen of a history of 100,000, in the virtual list. */
export const LARGE_HISTORY_WORLD = {
  ...CONNECTION_LOGS_WORLD,
  'operationLogs.listActivities': () => ({
    rows: Array.from({ length: 50 }, (_, i) =>
      row({
        logId: `lh-${i}`,
        category: i % 7 === 3 ? 'connection' : 'query',
        action: i % 7 === 3 ? 'open' : 'execute',
        state: i % 11 === 5 ? 'error' : 'success',
        at: 5 + i * 13,
        ms: 10 + ((i * 37) % 900),
        profile: [MONGO, PG, REDIS, CH, SQLITE][i % 5],
        ...(i % 7 === 3 ? {} : { requestPreview: `SELECT * FROM t${i} LIMIT 50` })
      })
    ),
    nextCursor: 'story-next',
    boundary: 'story-boundary'
  }),
  // The total, and the failed connection rows the view button counts.
  'operationLogs.countActivities': (input: { filter?: ActivityFilter } | undefined) =>
    input?.filter?.states?.includes('error') ? 3990 : 100_000,
  'operationLogs.activityCounts': {
    total: 100_000,
    states: { success: 96_010, error: 3990 },
    categories: { query: 70_000, connection: 30_000 },
    origins: { user: 97_990, system: 2010 }
  }
};
