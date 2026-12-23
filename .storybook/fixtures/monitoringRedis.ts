/**
 * The Redis Cluster Monitor's world: a master with one replica, memory at 82% of
 * maxmemory so the Memory chip warns, six queue consumers blocked in BLPOP, and a slow log with a
 * CONFIG SET whose password shows as `<hidden>`.
 */
import type {
  RedisClient,
  RedisOperations,
  RedisSlowEntry,
  RedisSlowLog,
  RedisSnapshot
} from '@shared/providers/monitor/monitorWireRedis';
import { uneven } from './monitoringSignal';
import { SESSIONS_REDIS_ID } from './redisCatalog';
import { clusterMonitorTab, panel, workspace } from './workspace';

const COLLECTED_AT = '2026-10-31T09:59:00.000Z';
const GIB = 1024 ** 3;

const RD_SNAPSHOT: RedisSnapshot = {
  provider: 'redis',
  collectedAt: COLLECTED_AT,
  durationMs: 2,
  unavailable: [],
  server: {
    endpoint: 'sessions.cache.internal:6379',
    serverName: 'redis',
    version: '8.0.3',
    mode: 'standalone',
    role: 'master',
    uptimeSeconds: 1_642_118,
    runId: '4f1c0d8e9a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d',
    loading: false
  },
  info: {
    used_memory: Math.round(1.64 * GIB),
    used_memory_rss: Math.round(1.79 * GIB),
    used_memory_peak: Math.round(1.71 * GIB),
    maxmemory: 2 * GIB,
    mem_fragmentation_ratio: 1.09,
    connected_clients: 412,
    blocked_clients: 6,
    instantaneous_ops_per_sec: 18_204,
    connected_slaves: 1,
    rdb_changes_since_last_save: 41_220,
    rdb_last_save_time: Math.floor(Date.parse(COLLECTED_AT) / 1000) - 412,
    aof_enabled: 0,
    rdb_saves: 118,
    total_commands_processed: 9_204_118_330,
    keyspace_hits: 4_118_330_221,
    keyspace_misses: 171_220_118,
    evicted_keys: 1_204_118,
    expired_keys: 22_118_330,
    total_net_input_bytes: 912 * GIB,
    total_net_output_bytes: 3_412 * GIB,
    total_connections_received: 1_204_118,
    rejected_connections: 0,
    master_repl_offset: 9_118_330_221
  },
  text: {
    maxmemory_policy: 'allkeys-lru',
    rdb_last_bgsave_status: 'ok',
    aof_last_write_status: 'ok'
  },
  maxClients: 10_000,
  keyspace: [
    { db: 0, keys: 4_118_220, expires: 3_904_118, avgTtlMs: 1_204_118 },
    { db: 1, keys: 204_118, expires: 0, avgTtlMs: null },
    { db: 4, keys: 1_118, expires: 1_118, avgTtlMs: 86_400_000 }
  ],
  replication: {
    role: 'master',
    replicas: [
      { address: '10.0.4.12:6379', state: 'online', offset: 9_118_100_221, lagSeconds: 2 }
    ],
    masterOffset: 9_118_330_221,
    master: null
  }
};

/** A moving sample: the counters grow by a wave, so the rates and charts have a shape. */
export function movingRedisSnapshot(base: RedisSnapshot = RD_SNAPSHOT): () => RedisSnapshot {
  let tick = 0;
  const total: Record<string, number> = {};
  return () => {
    tick += 1;
    const wave = (phase: number) => 1 + 0.3 * uneven(tick, phase);
    const grow = (name: string, per: number, phase: number) => {
      total[name] = (total[name] ?? base.info[name] ?? 0) + Math.round(per * 5 * wave(phase));
      return total[name] ?? 0;
    };
    return {
      ...base,
      collectedAt: new Date(Date.parse(base.collectedAt) + tick * 5_000).toISOString(),
      durationMs: base.durationMs + (tick % 3),
      server: base.server && {
        ...base.server,
        uptimeSeconds: (base.server.uptimeSeconds ?? 0) + tick * 5
      },
      info: {
        ...base.info,
        used_memory: Math.round((base.info['used_memory'] ?? 0) * (1 + 0.01 * Math.sin(tick))),
        total_commands_processed: grow('total_commands_processed', 18_000, 0),
        keyspace_hits: grow('keyspace_hits', 9_600, 0.5),
        keyspace_misses: grow('keyspace_misses', 420, 1),
        evicted_keys: grow('evicted_keys', 12, 1.5),
        expired_keys: grow('expired_keys', 210, 2),
        total_net_input_bytes: grow('total_net_input_bytes', 6_200_000, 2.5),
        total_net_output_bytes: grow('total_net_output_bytes', 21_000_000, 3),
        total_connections_received: grow('total_connections_received', 4, 3.5)
      }
    };
  };
}

function rdClient(id: string, patch: Partial<RedisClient>): RedisClient {
  return {
    id,
    addr: `10.0.6.${Number(id) % 250}:${40_000 + Number(id)}`,
    name: null,
    user: 'app',
    db: 0,
    ageSeconds: 86_400,
    idleSeconds: 0,
    flags: 'N',
    cmd: 'get',
    memoryBytes: 22_000,
    lib: 'ioredis 5.4',
    ...patch
  };
}

/** The clients: six queue consumers blocked in BLPOP, then the busy app clients. */
export const RD_OPERATIONS: RedisOperations = {
  provider: 'redis',
  collectedAt: COLLECTED_AT,
  durationMs: 3,
  clients: [
    ...[41, 42, 43, 44, 45, 46].map((n, i) =>
      rdClient(String(9100 + n), {
        name: `jobs-worker-${i + 1}`,
        flags: 'b',
        cmd: 'blpop',
        idleSeconds: 42 - i * 6,
        lib: 'redis-py 5.2'
      })
    ),
    rdClient('9201', { name: 'checkout-api', idleSeconds: 0, cmd: 'hgetall' }),
    rdClient('9202', { name: 'checkout-api', idleSeconds: 0, cmd: 'set' }),
    rdClient('9203', { name: 'session-store', idleSeconds: 1, cmd: 'expire', db: 1 }),
    rdClient('9204', { name: 'events-pubsub', idleSeconds: 640, flags: 'P', cmd: 'subscribe' }),
    rdClient('9205', { idleSeconds: 3_600, cmd: 'ping', user: 'default', lib: null })
  ],
  truncated: false,
  unavailable: null
};

const slow = (id: number, secondsAgo: number, micros: number, command: string): RedisSlowEntry => ({
  id,
  time: new Date(Date.parse(COLLECTED_AT) - secondsAgo * 1000).toISOString(),
  durationMicros: micros,
  command,
  client: '10.0.6.41:40041',
  clientName: 'checkout-api'
});

/** The slow log: a KEYS scan, a large SMEMBERS, and a CONFIG SET whose password is hidden. */
export const RD_SLOW_LOG: RedisSlowLog = {
  provider: 'redis',
  collectedAt: COLLECTED_AT,
  durationMs: 2,
  entries: [
    slow(1204, 40, 412_118, 'KEYS session:*'),
    slow(1203, 320, 88_204, 'SMEMBERS cart:active'),
    slow(1202, 900, 31_220, 'CONFIG SET requirepass <hidden>'),
    slow(1201, 1_800, 12_480, 'HGETALL user:118:profile'),
    slow(1200, 3_400, 10_604, 'ZRANGEBYSCORE leaderboard:week -inf +inf')
  ],
  truncated: false,
  unavailable: null
};

/** A Cluster Monitor tab on the Redis profile `Sessions`. */
export const REDIS_CLUSTER_MONITOR = workspace([
  panel('panel-main', [
    clusterMonitorTab({
      connectionId: SESSIONS_REDIS_ID,
      title: 'Monitor: Sessions',
      providerId: 'redis'
    })
  ])
]);
