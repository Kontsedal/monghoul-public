/**
 * What a PostgreSQL Cluster Monitor tab reads: `monitoring.snapshot` and
 * `monitoring.listMonitorDatabases`, typed against the wire.
 *
 * As the MongoDB fixture, the numbers are chosen to be interesting: a primary with one standby a
 * few seconds behind, two sessions that wait for a lock, a session idle in a transaction for a
 * minute and a half, and a table with many dead rows. A second sample is a plain role on a
 * standby, which sees its own sessions only, has no pg_stat_statements and lost one read to the
 * time limit.
 */

import type {
  MonitorStatementsSort,
  PostgresqlOperations,
  PostgresqlSession,
  PostgresqlSnapshot,
  PostgresqlStatement,
  PostgresqlStatementList
} from '@shared/providers/monitor/monitorWire';
import { uneven } from './monitoringSignal';
import { ANALYTICS_ID } from './postgresqlCatalog';
import { clusterMonitorTab, panel, workspace } from './workspace';

const COLLECTED_AT = '2026-10-28T09:14:00.000Z';
const UPTIME_SECONDS = 1_123_200; // 13 days

/** The steps the server sends when pg_stat_statements is not enabled. */
export const PG_STATEMENTS_STEPS =
  'pg_stat_statements is not enabled. Add pg_stat_statements to shared_preload_libraries, restart the server, then run CREATE EXTENSION pg_stat_statements; in this database. Monghoul does not run these steps.';

const PG_MONITOR_HINT =
  'The connected role sees only its own sessions. Grant it pg_monitor to see every session.';

/** A busy primary, as a role with pg_monitor reads it. */
export const PG_SNAPSHOT: PostgresqlSnapshot = {
  provider: 'postgresql',
  collectedAt: COLLECTED_AT,
  durationMs: 38,
  unavailable: [],
  server: {
    host: 'analytics.db.internal:5432',
    version: '18.1 (Debian 18.1-1.pgdg13+2)',
    versionNum: 180001,
    startedAt: '2026-10-15T09:14:00.000Z',
    uptimeSeconds: UPTIME_SECONDS,
    inRecovery: false,
    database: 'warehouse',
    backendPid: 41_872,
    seesAllSessions: true
  },
  settings: {
    maxConnections: 200,
    reservedConnections: 3,
    roleReservedConnections: 0,
    sharedBuffersBytes: 4_294_967_296,
    workMemBytes: 16_777_216,
    maintenanceWorkMemBytes: 536_870_912,
    effectiveCacheSizeBytes: 12_884_901_888,
    maxWalSizeBytes: 2_147_483_648,
    autovacuumFreezeMaxAge: 200_000_000,
    trackIoTiming: true
  },
  connections: {
    sessions: 86,
    hidden: 0,
    active: 14,
    idle: 66,
    idleInTransaction: 6,
    longestTransactionSeconds: 312.4,
    longestQuerySeconds: 41.7,
    longestIdleInTransactionSeconds: 95.2
  },
  locks: {
    waiting: 2,
    longestWaitSeconds: 18.3,
    blocked: [
      {
        pid: 52_114,
        blockedBy: [51_907],
        waitSeconds: 18.3,
        waitEvent: 'transactionid',
        database: 'warehouse'
      },
      {
        pid: 52_230,
        blockedBy: [51_907, 52_114],
        waitSeconds: 6.1,
        waitEvent: 'tuple',
        database: 'warehouse'
      }
    ]
  },
  database: {
    backends: 88,
    xactCommit: 912_448_210,
    xactRollback: 1_204_118,
    tupReturned: 48_210_993_004,
    tupFetched: 9_402_118_225,
    tupInserted: 402_118_993,
    tupUpdated: 121_993_402,
    tupDeleted: 18_402_119,
    tempFiles: 18_224,
    tempBytes: 412_993_220_608,
    deadlocks: 14,
    conflicts: 0,
    statsReset: '2026-09-01T00:00:00.000Z',
    oldestXidAge: 61_402_118
  },
  cache: { blocksHit: 902_118_440_221, blocksRead: 4_993_402_118 },
  checkpoint: {
    timed: 3_744,
    requested: 412,
    done: 4_150,
    writeTimeMs: 81_402_118,
    syncTimeMs: 1_204_993,
    buffersWritten: 92_118_440,
    buffersClean: 18_402_993,
    maxwrittenClean: 1_204,
    buffersAlloc: 402_118_993,
    buffersBackend: null,
    statsReset: '2026-09-01T00:00:00.000Z'
  },
  wal: {
    records: 4_402_118_993,
    fpi: 402_118_224,
    bytes: 2_118_993_402_118,
    buffersFull: 1_204,
    writes: null,
    syncs: null,
    writeTimeMs: null,
    syncTimeMs: null,
    statsReset: '2026-09-01T00:00:00.000Z'
  },
  replication: {
    role: 'primary',
    senders: [
      {
        name: 'analytics-replica-1',
        address: '10.0.4.21',
        state: 'streaming',
        syncState: 'async',
        writeLagSeconds: 0.002,
        flushLagSeconds: 0.004,
        replayLagSeconds: 0.9,
        replayLagBytes: 196_608
      },
      {
        name: 'analytics-replica-2',
        address: '10.0.4.22',
        state: 'catchup',
        syncState: 'async',
        writeLagSeconds: 3.2,
        flushLagSeconds: 3.4,
        replayLagSeconds: 14.2,
        replayLagBytes: 402_118_993
      }
    ],
    hidden: 0,
    receiver: null,
    slots: [
      {
        name: 'replica_1',
        type: 'physical',
        active: true,
        walStatus: 'reserved',
        safeWalBytes: null
      },
      {
        name: 'replica_2',
        type: 'physical',
        active: true,
        walStatus: 'extended',
        safeWalBytes: null
      },
      {
        name: 'debezium',
        type: 'logical',
        active: false,
        walStatus: 'unreserved',
        safeWalBytes: 1_073_741_824
      }
    ],
    replayDelaySeconds: null,
    replayBacklogBytes: null
  },
  databases: {
    collectedAt: COLLECTED_AT,
    databases: [
      { name: 'warehouse', bytes: 412_993_402_118, xidAge: 61_402_118 },
      { name: 'analytics_archive', bytes: 1_204_993_402_118, xidAge: 58_118_402 },
      { name: 'postgres', bytes: 7_806_464, xidAge: 12_402 },
      { name: 'staging', bytes: 18_993_402_118, xidAge: 9_402_118 }
    ]
  },
  tables: {
    database: 'warehouse',
    collectedAt: COLLECTED_AT,
    tables: 184,
    seqScans: 1_204_993,
    indexScans: 902_118_440,
    liveRows: 4_118_993_402,
    deadRows: 41_993_402,
    top: [
      {
        schema: 'sales',
        name: 'order_events',
        seqScan: 12,
        seqTupRead: 402_118_993,
        idxScan: 9_402_118,
        liveRows: 1_204_993_402,
        deadRows: 28_402_118,
        modifiedSinceAnalyze: 4_118_993,
        lastVacuum: '2026-10-28T06:02:11.000Z',
        lastAnalyze: '2026-10-28T08:40:02.000Z'
      },
      {
        schema: 'sales',
        name: 'orders',
        seqScan: 402,
        seqTupRead: 18_402_993,
        idxScan: 41_993_402,
        liveRows: 92_118_440,
        deadRows: 8_118_993,
        modifiedSinceAnalyze: 402_118,
        lastVacuum: '2026-10-28T08:51:40.000Z',
        lastAnalyze: '2026-10-28T08:51:40.000Z'
      },
      {
        schema: 'inventory',
        name: 'stock_movements',
        seqScan: 18,
        seqTupRead: 9_118_440,
        idxScan: 1_204_993,
        liveRows: 402_118_993,
        deadRows: 4_402_118,
        modifiedSinceAnalyze: 92_118,
        lastVacuum: null,
        lastAnalyze: '2026-10-27T22:10:00.000Z'
      },
      {
        schema: 'public',
        name: 'sessions',
        seqScan: 9_402,
        seqTupRead: 902_118_440,
        idxScan: 0,
        liveRows: 118_993,
        deadRows: 912_402,
        modifiedSinceAnalyze: 18_402,
        lastVacuum: '2026-10-28T09:10:00.000Z',
        lastAnalyze: '2026-10-28T09:10:00.000Z'
      }
    ]
  },
  statements: { collectedAt: COLLECTED_AT, version: '1.12', schema: 'public' }
};

/**
 * A sample that advances per read, as `movingServerStatus` does for MongoDB: the rates and the
 * sparklines need successive `collectedAt` values and moving counters.
 */
export function movingPostgresqlSnapshot(
  base: PostgresqlSnapshot = PG_SNAPSHOT
): () => PostgresqlSnapshot {
  let tick = 0;
  return () => {
    tick += 1;
    const t = new Date(Date.parse(base.collectedAt) + tick * 5_000).toISOString();
    const wave = (start: number, per: number, phase: number): number => {
      let total = start;
      for (let n = 1; n <= tick; n++) total += Math.round(per * (1 + 0.5 * uneven(n, phase)));
      return total;
    };
    const swing = (start: number, amplitude: number, phase: number): number =>
      Math.max(0, Math.round(start + amplitude * uneven(tick, phase)));
    const d = base.database;
    const c = base.connections;
    return {
      ...base,
      collectedAt: t,
      durationMs: base.durationMs + swing(4, 4, 1),
      server: base.server && {
        ...base.server,
        uptimeSeconds: base.server.uptimeSeconds + tick * 5
      },
      connections: c && {
        ...c,
        active: swing(c.active, 5, 0),
        idle: swing(c.idle, 4, 1.5)
      },
      locks: base.locks && { ...base.locks, waiting: swing(base.locks.waiting, 1, 2) },
      database: d && {
        ...d,
        backends: swing(d.backends, 6, 0),
        xactCommit: wave(d.xactCommit, 2_100, 0),
        xactRollback: wave(d.xactRollback, 6, 1),
        tupReturned: wave(d.tupReturned, 410_000, 2),
        tupFetched: wave(d.tupFetched, 64_000, 3),
        tupInserted: wave(d.tupInserted, 2_800, 4),
        tupUpdated: wave(d.tupUpdated, 900, 5),
        tupDeleted: wave(d.tupDeleted, 120, 6),
        tempFiles: wave(d.tempFiles, 1, 0.5),
        tempBytes: wave(d.tempBytes, 9_000_000, 1.5)
      },
      cache: base.cache && {
        blocksHit: wave(base.cache.blocksHit, 1_400_000, 0.3),
        blocksRead: wave(base.cache.blocksRead, 6_200, 2.3)
      },
      checkpoint: base.checkpoint && {
        ...base.checkpoint,
        buffersWritten: wave(base.checkpoint.buffersWritten, 640, 0.7)
      },
      wal: base.wal && {
        ...base.wal,
        records: wave(base.wal.records, 11_000, 1.1),
        fpi: wave(base.wal.fpi, 900, 2.1),
        bytes: wave(base.wal.bytes, 4_400_000, 3.1)
      }
    };
  };
}

/**
 * A standby read by a role with no pg_monitor: its own sessions only, a WAL receiver it cannot
 * read, no pg_stat_statements, and a checkpoint read that hit the 3-second limit. The sample took
 * 2.9 seconds, more than half of a 5-second interval.
 */
export const PG_SNAPSHOT_PLAIN_STANDBY: PostgresqlSnapshot = {
  ...PG_SNAPSHOT,
  durationMs: 2_900,
  unavailable: [
    { section: 'checkpoint', reason: 'failed', hint: 'The read took longer than 3 seconds.' },
    { section: 'otherSessions', reason: 'privilege', hint: PG_MONITOR_HINT },
    { section: 'replicationDetails', reason: 'privilege', hint: PG_MONITOR_HINT },
    { section: 'statements', reason: 'missing', hint: PG_STATEMENTS_STEPS }
  ],
  server: PG_SNAPSHOT.server && {
    ...PG_SNAPSHOT.server,
    host: 'analytics-replica-2.db.internal:5432',
    inRecovery: true,
    seesAllSessions: false
  },
  connections: {
    sessions: 3,
    hidden: 61,
    active: 1,
    idle: 2,
    idleInTransaction: 0,
    longestTransactionSeconds: 0.4,
    longestQuerySeconds: null,
    longestIdleInTransactionSeconds: null
  },
  locks: { waiting: 0, longestWaitSeconds: null, blocked: [] },
  checkpoint: null,
  replication: {
    role: 'standby',
    senders: [],
    hidden: 1,
    receiver: { status: null, senderHost: null, senderPort: null, lastMessageSeconds: null },
    slots: [],
    replayDelaySeconds: 42.5,
    replayBacklogBytes: 18_874_368
  },
  statements: null
};

/** The databases the picker offers. */
export const PG_MONITOR_DATABASES = {
  databases: ['analytics_archive', 'postgres', 'staging', 'warehouse']
};

/** A Cluster Monitor tab on the PostgreSQL profile `Analytics`. */
export const POSTGRESQL_CLUSTER_MONITOR = workspace([
  panel('panel-main', [
    clusterMonitorTab({
      connectionId: ANALYTICS_ID,
      title: 'Monitor: Analytics',
      providerId: 'postgresql'
    })
  ])
]);

// The Operations view.

/** One client session, as `monitoring.operations` answers it. */
function pgSession(pid: number, patch: Partial<PostgresqlSession>): PostgresqlSession {
  return {
    pid,
    database: 'warehouse',
    user: 'etl',
    application: 'airflow',
    client: '10.0.4.31',
    backendStart: '2026-10-28T06:02:11.000Z',
    transactionStart: '2026-10-28T09:13:20.000Z',
    queryStart: '2026-10-28T09:13:21.000Z',
    state: 'active',
    waitEventType: null,
    waitEvent: null,
    durationSeconds: 1.2,
    transactionSeconds: 1.4,
    blockedBy: [],
    query: null,
    ...patch
  };
}

/**
 * The Live list of the busy primary: a session idle in a transaction for a minute and a half
 * that holds a row lock, two sessions that wait for it, a long report, and short statements.
 */
const PG_OPERATIONS: PostgresqlOperations = {
  provider: 'postgresql',
  collectedAt: COLLECTED_AT,
  durationMs: 6,
  truncated: false,
  hidden: 0,
  seesAllSessions: true,
  sessions: [
    pgSession(51_907, {
      user: 'app',
      application: 'checkout-api',
      client: '10.0.2.14',
      state: 'idle in transaction',
      durationSeconds: 95.2,
      transactionSeconds: 97.8,
      waitEventType: 'Client',
      waitEvent: 'ClientRead',
      query: "UPDATE sales.orders SET status = 'paid', paid_at = now() WHERE id = $1"
    }),
    pgSession(48_220, {
      user: 'analyst',
      application: 'Metabase',
      client: '10.0.6.3',
      durationSeconds: 41.7,
      transactionSeconds: 41.7,
      waitEventType: 'IO',
      waitEvent: 'DataFileRead',
      query:
        "SELECT c.region, date_trunc('month', o.placed_at) AS month, sum(o.total) AS revenue\nFROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id\nWHERE o.placed_at >= now() - interval '2 years'\nGROUP BY 1, 2 ORDER BY 1, 2"
    }),
    pgSession(52_114, {
      user: 'app',
      application: 'checkout-api',
      client: '10.0.2.15',
      durationSeconds: 18.3,
      transactionSeconds: 18.4,
      waitEventType: 'Lock',
      waitEvent: 'transactionid',
      blockedBy: [51_907],
      query: "UPDATE sales.orders SET status = 'cancelled' WHERE id = $1"
    }),
    pgSession(52_230, {
      user: 'app',
      application: 'refund-worker',
      client: '10.0.2.22',
      durationSeconds: 6.1,
      transactionSeconds: 6.3,
      waitEventType: 'Lock',
      waitEvent: 'tuple',
      blockedBy: [51_907, 52_114],
      query: 'SELECT * FROM sales.orders WHERE id = $1 FOR UPDATE'
    }),
    pgSession(53_001, {
      durationSeconds: 1.6,
      query: 'INSERT INTO staging.events_raw SELECT * FROM staging.events_import'
    }),
    pgSession(53_118, {
      user: 'app',
      application: 'checkout-api',
      client: '10.0.2.16',
      durationSeconds: 0.04,
      query:
        'SELECT id, status, total FROM sales.orders WHERE customer_id = $1 ORDER BY placed_at DESC LIMIT 20'
    })
  ]
};

/** The same server read by a role with no pg_monitor: its own two sessions only. */
export const PG_OPERATIONS_OWN: PostgresqlOperations = {
  ...PG_OPERATIONS,
  seesAllSessions: false,
  hidden: 64,
  sessions: PG_OPERATIONS.sessions.filter((s) => s.user === 'analyst' || s.pid === 53_001)
};

/** `monitoring.operations` answering per read, so the Live list moves as it does on a server. */
export function movingPostgresqlOperations(
  base: PostgresqlOperations = PG_OPERATIONS
): () => PostgresqlOperations {
  let tick = 0;
  return () => {
    tick += 1;
    const t = new Date(Date.parse(base.collectedAt) + tick * 5_000).toISOString();
    return {
      ...base,
      collectedAt: t,
      sessions: base.sessions.map((s) => ({
        ...s,
        durationSeconds: s.durationSeconds === null ? null : s.durationSeconds + tick * 5,
        transactionSeconds: s.transactionSeconds === null ? null : s.transactionSeconds + tick * 5
      }))
    };
  };
}

// The Statements mode.

/** One statement of pg_stat_statements, as `monitoring.statements` answers it. */
function pgStatement(
  queryId: string | null,
  query: string | null,
  patch: Partial<PostgresqlStatement>
): PostgresqlStatement {
  const calls = patch.calls ?? 1;
  const totalTimeMs = patch.totalTimeMs ?? 1;
  return {
    queryId,
    databaseId: '16384',
    userId: '16390',
    toplevel: true,
    database: 'warehouse',
    user: 'app',
    calls,
    totalTimeMs,
    meanTimeMs: totalTimeMs / calls,
    minTimeMs: (totalTimeMs / calls) * 0.2,
    maxTimeMs: (totalTimeMs / calls) * 6,
    rows: calls,
    sharedBlocksHit: calls * 12,
    sharedBlocksRead: Math.round(calls * 0.3),
    tempBlocksWritten: 0,
    blockReadTimeMs: 0,
    blockWriteTimeMs: 0,
    query,
    ...patch
  };
}

/**
 * The statements of the busy primary: a monthly report that reads from disk, the checkout's
 * order lookups, an import, and one statement of another role whose text the role may not read.
 */
const PG_STATEMENTS: PostgresqlStatementList = {
  provider: 'postgresql',
  collectedAt: COLLECTED_AT,
  durationMs: 9,
  extension: { collectedAt: COLLECTED_AT, version: '1.12', schema: 'public' },
  truncated: false,
  hidden: 1,
  unavailable: null,
  statements: [
    pgStatement(
      '-3874120394817264453',
      'SELECT c.region, date_trunc($1, o.placed_at) AS month, sum(o.total) AS revenue\nFROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id\nWHERE o.placed_at >= now() - $2::interval\nGROUP BY 1, 2 ORDER BY 1, 2',
      {
        user: 'analyst',
        calls: 214,
        totalTimeMs: 2_874_310.5,
        rows: 5_136,
        sharedBlocksRead: 9_412_330,
        sharedBlocksHit: 1_203_118,
        tempBlocksWritten: 48_220,
        blockReadTimeMs: 1_204_877.2
      }
    ),
    pgStatement(
      '7712093846120938471',
      'SELECT id, status, total FROM sales.orders WHERE customer_id = $1 ORDER BY placed_at DESC LIMIT $2',
      { calls: 1_842_331, totalTimeMs: 1_102_440.8, rows: 18_423_310 }
    ),
    pgStatement(
      '1928374650192837465',
      'UPDATE sales.orders SET status = $1, paid_at = now() WHERE id = $2',
      { calls: 401_227, totalTimeMs: 402_118.3 }
    ),
    pgStatement(null, null, {
      database: 'staging',
      user: 'etl',
      calls: 96,
      totalTimeMs: 388_204.1,
      rows: 48_000_000
    }),
    pgStatement('-882736451029384756', 'SELECT * FROM sales.orders WHERE id = $1 FOR UPDATE', {
      calls: 402_118,
      totalTimeMs: 160_847.2
    }),
    pgStatement(
      '5566778899001122334',
      'INSERT INTO staging.events_raw SELECT * FROM staging.events_import',
      { database: 'staging', user: 'etl', calls: 1_440, totalTimeMs: 95_120.4, rows: 7_204_118 }
    ),
    pgStatement('4455667788990011223', 'SELECT pg_catalog.version()', {
      calls: 88_120,
      totalTimeMs: 1_210.6
    })
  ]
};

const STATEMENT_ORDER: Record<
  'totalTime' | 'meanTime' | 'calls' | 'rows' | 'blocksRead',
  (s: PostgresqlStatement) => number
> = {
  totalTime: (s) => s.totalTimeMs,
  meanTime: (s) => s.meanTimeMs,
  calls: (s) => s.calls,
  rows: (s) => s.rows,
  blocksRead: (s) => s.sharedBlocksRead
};

/** `monitoring.statements` in the order it was asked for, as the server sorts it. */
export function pgStatementsBySort(
  base: PostgresqlStatementList = PG_STATEMENTS
): (input: { sort?: MonitorStatementsSort }) => PostgresqlStatementList {
  return (input) => {
    const order =
      STATEMENT_ORDER[(input?.sort ?? 'totalTime') as keyof typeof STATEMENT_ORDER] ??
      STATEMENT_ORDER.totalTime;
    return { ...base, statements: [...base.statements].sort((a, b) => order(b) - order(a)) };
  };
}

/** The extension is not enabled: the steps, and no statements. */
export const PG_STATEMENTS_MISSING: PostgresqlStatementList = {
  ...PG_STATEMENTS,
  extension: null,
  hidden: 0,
  statements: [],
  unavailable: { section: 'statements', reason: 'missing', hint: PG_STATEMENTS_STEPS }
};
