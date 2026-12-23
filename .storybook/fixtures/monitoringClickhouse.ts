/**
 * The ClickHouse Cluster Monitor's mock world: a cluster of three replicas, one of
 * them 14 seconds behind and one table close to "too many parts", its running queries on every
 * replica, and its query log.
 */
import type {
  ClickhouseLoggedQuery,
  ClickhouseNode,
  ClickhouseOperations,
  ClickhouseProcess,
  ClickhouseQueryLog,
  ClickhouseSnapshot,
  MonitorStatementsSort
} from '@shared/providers/monitor/monitorWire';
import { EVENTS_CH_ID } from './clickhouseCatalog';
import { uneven } from './monitoringSignal';
import { clusterMonitorTab, panel, workspace } from './workspace';

const COLLECTED_AT = '2026-10-29T09:14:00.000Z';
const GIB = 1024 ** 3;

function chNode(host: string, scale: number, patch: Partial<ClickhouseNode> = {}): ClickhouseNode {
  return {
    host,
    version: '26.8.34.13',
    uptimeSeconds: 1_123_200 - scale * 3600,
    metrics: {
      Query: Math.round(4 * scale),
      TCPConnection: Math.round(38 * scale),
      HTTPConnection: Math.round(21 * scale),
      InterserverConnection: 4,
      Merge: Math.round(3 * scale),
      PartMutation: scale > 1 ? 1 : 0,
      BackgroundMergesAndMutationsPoolTask: Math.round(4 * scale),
      MemoryTracking: Math.round(9.6 * GIB * scale)
    },
    events: {
      Query: Math.round(48_220_114 * scale),
      SelectQuery: Math.round(41_002_331 * scale),
      InsertQuery: Math.round(7_117_402 * scale),
      FailedQuery: Math.round(12_044 * scale),
      SelectedRows: Math.round(9_204_118_330_221 * scale),
      SelectedBytes: Math.round(712_440_118_330_221 * scale),
      InsertedRows: Math.round(331_220_118_002 * scale),
      InsertedBytes: Math.round(24_118_330_221_003 * scale),
      NetworkReceiveBytes: Math.round(30_118_330_221_003 * scale),
      NetworkSendBytes: Math.round(91_118_330_221_003 * scale),
      MergedRows: Math.round(1_204_118_330_221 * scale)
    },
    asyncMetrics: {
      MemoryResident: Math.round(14.2 * GIB * scale),
      OSMemoryTotal: 64 * GIB,
      MaxPartCountForPartition: Math.round(180 * scale),
      ReplicasMaxAbsoluteDelay: 0,
      ReplicasMaxQueueSize: 2,
      NumberOfTables: 214
    },
    ...patch
  };
}

/** A cluster of three replicas, read by a user with every grant the monitor needs. */
const CH_SNAPSHOT: ClickhouseSnapshot = {
  provider: 'clickhouse',
  collectedAt: COLLECTED_AT,
  durationMs: 18,
  unavailable: [],
  server: {
    endpoint: 'events.ch.internal:8443',
    hostName: 'ch-events-1',
    version: '26.8.34.13',
    timezone: 'UTC',
    uptimeSeconds: 1_119_600,
    cluster: 'events',
    readonly: 2
  },
  settings: {
    maxConnections: 4096,
    maxServerMemoryUsage: 50 * GIB,
    partsToDelayInsert: 1000,
    partsToThrowInsert: 3000
  },
  nodes: [
    chNode('ch-events-1', 1),
    chNode('ch-events-2', 1.1),
    chNode('ch-events-3', 0.8, {
      asyncMetrics: {
        MemoryResident: Math.round(11.8 * GIB),
        OSMemoryTotal: 64 * GIB,
        MaxPartCountForPartition: 612,
        ReplicasMaxAbsoluteDelay: 14,
        ReplicasMaxQueueSize: 46,
        NumberOfTables: 214
      }
    })
  ],
  disks: [
    {
      host: 'ch-events-1',
      name: 'default',
      path: '/var/lib/clickhouse/',
      freeBytes: 412 * GIB,
      totalBytes: 1024 * GIB
    },
    {
      host: 'ch-events-2',
      name: 'default',
      path: '/var/lib/clickhouse/',
      freeBytes: 398 * GIB,
      totalBytes: 1024 * GIB
    },
    {
      host: 'ch-events-3',
      name: 'default',
      path: '/var/lib/clickhouse/',
      freeBytes: 131 * GIB,
      totalBytes: 1024 * GIB
    }
  ],
  parts: [
    {
      host: 'ch-events-3',
      database: 'events',
      table: 'clicks_raw',
      parts: 1_804,
      maxPartsInPartition: 612,
      rows: 8_204_118_330,
      bytes: 412 * GIB
    },
    {
      host: 'ch-events-1',
      database: 'events',
      table: 'clicks_raw',
      parts: 702,
      maxPartsInPartition: 188,
      rows: 8_204_118_330,
      bytes: 409 * GIB
    },
    {
      host: 'ch-events-2',
      database: 'events',
      table: 'sessions',
      parts: 233,
      maxPartsInPartition: 61,
      rows: 402_118_330,
      bytes: 38 * GIB
    },
    {
      host: 'ch-events-1',
      database: 'system',
      table: 'query_log',
      parts: 96,
      maxPartsInPartition: 31,
      rows: 48_220_114,
      bytes: 9 * GIB
    }
  ],
  replicas: [
    {
      host: 'ch-events-3',
      database: 'events',
      table: 'clicks_raw',
      isReadonly: false,
      absoluteDelaySeconds: 14,
      queueSize: 46,
      insertsInQueue: 31
    },
    {
      host: 'ch-events-2',
      database: 'events',
      table: 'sessions',
      isReadonly: false,
      absoluteDelaySeconds: 0,
      queueSize: 2,
      insertsInQueue: 0
    }
  ],
  merges: {
    merges: [
      {
        host: 'ch-events-3',
        database: 'events',
        table: 'clicks_raw',
        elapsedSeconds: 42.8,
        progress: 0.61,
        isMutation: false
      }
    ],
    mutations: [
      {
        host: 'ch-events-1',
        database: 'events',
        table: 'sessions',
        mutationId: 'mutation_1288.txt',
        partsToDo: 12,
        latestFailReason: null,
        createTime: '2026-10-29T09:02:11.000Z'
      }
    ]
  }
};

/** The same server read by a user with no grant on system.asynchronous_metrics and no REMOTE. */
export const CH_SNAPSHOT_SINGLE: ClickhouseSnapshot = {
  ...CH_SNAPSHOT,
  server: CH_SNAPSHOT.server && { ...CH_SNAPSHOT.server, cluster: null, readonly: 1 },
  unavailable: [
    {
      section: 'cluster',
      reason: 'privilege',
      hint: 'The monitor cannot read the other replicas of the cluster events, so it reads the connected replica only. A user needs the grant READ ON REMOTE to read them.'
    },
    {
      section: 'asyncMetrics',
      reason: 'privilege',
      hint: 'The connected user may not read system.asynchronous_metrics. Grant it SELECT on system.asynchronous_metrics.'
    }
  ],
  nodes: [{ ...chNode('ch-events-1', 1), asyncMetrics: {} }],
  disks: CH_SNAPSHOT.disks?.filter((disk) => disk.host === 'ch-events-1') ?? null,
  replicas: [],
  parts: CH_SNAPSHOT.parts?.filter((part) => part.host === 'ch-events-1') ?? null
};

/** `monitoring.snapshot` answering per read, so the rates and the sparklines move. */
export function movingClickhouseSnapshot(
  base: ClickhouseSnapshot = CH_SNAPSHOT
): () => ClickhouseSnapshot {
  let tick = 0;
  return () => {
    tick += 1;
    const wave = (n: number, phase: number) => 1 + 0.35 * uneven(n, phase);
    return {
      ...base,
      collectedAt: new Date(Date.parse(base.collectedAt) + tick * 5_000).toISOString(),
      durationMs: base.durationMs + Math.round(6 * wave(tick, 1)),
      nodes: base.nodes.map((node, i) => {
        const grow = (start: number | undefined, per: number) => {
          let total = start ?? 0;
          for (let n = 1; n <= tick; n++) total += Math.round(per * wave(n, i));
          return total;
        };
        return {
          ...node,
          uptimeSeconds: node.uptimeSeconds === null ? null : node.uptimeSeconds + tick * 5,
          metrics: {
            ...node.metrics,
            Query: Math.round((node.metrics['Query'] ?? 0) * wave(tick, i))
          },
          events: {
            ...node.events,
            Query: grow(node.events['Query'], 6_100),
            SelectQuery: grow(node.events['SelectQuery'], 5_200),
            InsertQuery: grow(node.events['InsertQuery'], 900),
            FailedQuery: grow(node.events['FailedQuery'], 3),
            SelectedRows: grow(node.events['SelectedRows'], 1_200_000_000),
            SelectedBytes: grow(node.events['SelectedBytes'], 88_000_000_000),
            InsertedRows: grow(node.events['InsertedRows'], 42_000_000),
            InsertedBytes: grow(node.events['InsertedBytes'], 3_100_000_000),
            NetworkReceiveBytes: grow(node.events['NetworkReceiveBytes'], 4_200_000_000),
            NetworkSendBytes: grow(node.events['NetworkSendBytes'], 9_800_000_000),
            MergedRows: grow(node.events['MergedRows'], 160_000_000)
          }
        };
      })
    };
  };
}

function chProcess(queryId: string, patch: Partial<ClickhouseProcess>): ClickhouseProcess {
  return {
    host: 'ch-events-1',
    queryId,
    user: 'analyst',
    database: 'events',
    kind: 'Select',
    elapsedSeconds: 1.2,
    readRows: 1_204_118,
    readBytes: 96 * 1024 ** 2,
    memoryBytes: 412 * 1024 ** 2,
    address: '::ffff:10.0.6.3',
    isCancelled: false,
    query: null,
    ...patch
  };
}

/** The queries that run now on the three replicas. */
const CH_OPERATIONS: ClickhouseOperations = {
  provider: 'clickhouse',
  collectedAt: COLLECTED_AT,
  durationMs: 7,
  truncated: false,
  hostName: 'ch-events-1',
  cluster: 'events',
  processes: [
    chProcess('3f1c9a7e-5b2d-4f0e-9c3a-1d2e4f6a8b0c', {
      elapsedSeconds: 74.2,
      readRows: 8_204_118_330,
      readBytes: 412 * GIB,
      memoryBytes: 6.1 * GIB,
      query:
        'SELECT toStartOfHour(event_time) AS hour, country, uniqExact(user_id) AS users\nFROM events.clicks_raw\nWHERE event_date >= today() - 30\nGROUP BY hour, country ORDER BY hour'
    }),
    chProcess('8a2b6c1d-0e4f-4a3b-8c7d-2e1f0a9b8c7d', {
      host: 'ch-events-3',
      user: 'etl',
      kind: 'Insert',
      elapsedSeconds: 21.7,
      readRows: 0,
      readBytes: 0,
      memoryBytes: 812 * 1024 ** 2,
      address: '::ffff:10.0.4.31',
      query: 'INSERT INTO events.clicks_raw FORMAT RowBinary'
    }),
    chProcess('c0ffee00-1111-4222-8333-444455556666', {
      host: 'ch-events-2',
      elapsedSeconds: 6.4,
      readRows: 402_118_330,
      readBytes: 18 * GIB,
      memoryBytes: 1.4 * GIB,
      query:
        'SELECT session_id, count() FROM events.sessions WHERE user_id = 4120 GROUP BY session_id'
    }),
    chProcess('d1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6', {
      user: 'dashboards',
      elapsedSeconds: 0.4,
      readRows: 1_204,
      memoryBytes: 12 * 1024 ** 2,
      query: 'SELECT count() FROM events.clicks_raw WHERE event_date = today()'
    })
  ]
};

/** `monitoring.operations` answering per read, so the Live list moves. */
export function movingClickhouseOperations(
  base: ClickhouseOperations = CH_OPERATIONS
): () => ClickhouseOperations {
  let tick = 0;
  return () => {
    tick += 1;
    return {
      ...base,
      collectedAt: new Date(Date.parse(base.collectedAt) + tick * 5_000).toISOString(),
      processes: base.processes.map((p) => ({ ...p, elapsedSeconds: p.elapsedSeconds + tick * 5 }))
    };
  };
}

function logged(queryId: string, patch: Partial<ClickhouseLoggedQuery>): ClickhouseLoggedQuery {
  return {
    host: 'ch-events-1',
    queryId,
    type: 'QueryFinish',
    eventTime: '2026-10-29T09:10:00.000Z',
    durationMs: 120,
    user: 'analyst',
    database: 'events',
    readRows: 1_204_118,
    readBytes: 96 * 1024 ** 2,
    resultRows: 24,
    memoryBytes: 64 * 1024 ** 2,
    exceptionCode: null,
    exception: null,
    query: null,
    ...patch
  };
}

/** The finished and failed queries of the last day, the slowest first. */
const CH_QUERY_LOG: ClickhouseQueryLog = {
  provider: 'clickhouse',
  collectedAt: COLLECTED_AT,
  durationMs: 22,
  truncated: false,
  unavailable: null,
  entries: [
    logged('5e8f1a2b-0c3d-4e5f-8a9b-0c1d2e3f4a5b', {
      durationMs: 184_220,
      readRows: 8_204_118_330,
      readBytes: 412 * GIB,
      memoryBytes: 9.4 * GIB,
      query:
        'SELECT country, uniqExact(user_id) AS users\nFROM events.clicks_raw\nWHERE event_date >= today() - 90\nGROUP BY country ORDER BY users DESC'
    }),
    logged('7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d', {
      host: 'ch-events-3',
      user: 'etl',
      type: 'ExceptionWhileProcessing',
      durationMs: 61_002,
      readRows: 0,
      memoryBytes: 1.2 * GIB,
      exceptionCode: 252,
      exception:
        'Code: 252. DB::Exception: Too many parts (3001 with average size of 1.20 MiB) in table events.clicks_raw. Merges are processing significantly slower than inserts. (TOO_MANY_PARTS)',
      query: 'INSERT INTO events.clicks_raw FORMAT RowBinary'
    }),
    logged('1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e', {
      host: 'ch-events-2',
      durationMs: 9_412,
      readRows: 402_118_330,
      readBytes: 18 * GIB,
      memoryBytes: 2.2 * GIB,
      query:
        'SELECT session_id, count() FROM events.sessions GROUP BY session_id ORDER BY count() DESC LIMIT 100'
    }),
    logged('9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a', {
      user: 'dashboards',
      durationMs: 412,
      readRows: 1_204,
      query: 'SELECT count() FROM events.clicks_raw WHERE event_date = today()'
    }),
    logged('0a1b2c3d-4e5f-4061-8273-8495a6b7c8d9', {
      user: 'analyst',
      type: 'ExceptionBeforeStart',
      durationMs: 2,
      readRows: 0,
      memoryBytes: 0,
      exceptionCode: 60,
      exception:
        "Code: 60. DB::Exception: Unknown table expression identifier 'events.click'. (UNKNOWN_TABLE)",
      query: 'SELECT * FROM events.click LIMIT 10'
    })
  ]
};

const LOG_ORDER: Record<'duration' | 'readRows' | 'memory', (q: ClickhouseLoggedQuery) => number> =
  {
    duration: (q) => q.durationMs,
    readRows: (q) => q.readRows,
    memory: (q) => q.memoryBytes
  };

/** `monitoring.statements` in the order it was asked for, as the server sorts it. */
export function chQueryLogBySort(
  base: ClickhouseQueryLog = CH_QUERY_LOG
): (input: { sort?: MonitorStatementsSort }) => ClickhouseQueryLog {
  return (input) => {
    const order =
      LOG_ORDER[(input?.sort ?? 'duration') as keyof typeof LOG_ORDER] ?? LOG_ORDER.duration;
    return { ...base, entries: [...base.entries].sort((a, b) => order(b) - order(a)) };
  };
}

/** A Cluster Monitor tab on the ClickHouse profile `Events`. */
export const CLICKHOUSE_CLUSTER_MONITOR = workspace([
  panel('panel-main', [
    clusterMonitorTab({
      connectionId: EVENTS_CH_ID,
      title: 'Monitor: Events',
      providerId: 'clickhouse'
    })
  ])
]);
