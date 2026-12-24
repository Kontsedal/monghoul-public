/**
 * The Redis Cluster Monitor's model: the sample `monitoring.snapshot` answers,
 * as the neutral `MonitorModel`, with Redis's own rate policy and health thresholds.
 *
 * INFO's numbers arrive by their INFO names. The model gives them the keys the cards read, and a
 * field the server did not send stays absent, so a card prints a dash. `maxmemory` 0 means "no
 * limit" and is left out, so no bar or chip compares against it.
 */

import type {
  RedisKeyspace,
  RedisMonitorReplication,
  RedisMonitorServer,
  RedisSnapshot
} from '@shared/providers/monitor/monitorWireRedis';
import type { MonitorModel, MonitorRates, Sample } from '../monitorModel';

export interface RedisMonitorSections {
  server: RedisMonitorServer | null;
  keyspace: readonly RedisKeyspace[];
  replication: RedisMonitorReplication | null;
  /** INFO's text fields: `maxmemory_policy`, `rdb_last_bgsave_status`, ... */
  text: Readonly<Record<string, string>>;
}

export type RedisMonitorModel = MonitorModel<RedisMonitorSections>;

/** The counters the cards rate, by their model key, and their INFO names. */
export const RD_COUNTERS = {
  commands: 'total_commands_processed',
  hits: 'keyspace_hits',
  misses: 'keyspace_misses',
  evicted: 'evicted_keys',
  expired: 'expired_keys',
  netIn: 'total_net_input_bytes',
  netOut: 'total_net_output_bytes',
  connectionsReceived: 'total_connections_received',
  rejected: 'rejected_connections'
} as const;

export type RedisRateKey = keyof typeof RD_COUNTERS;
export const RD_RATE_KEYS = Object.keys(RD_COUNTERS) as RedisRateKey[];

/** The gauges, by their model key, and their INFO names. */
const RD_GAUGES = {
  usedMemory: 'used_memory',
  usedMemoryRss: 'used_memory_rss',
  usedMemoryPeak: 'used_memory_peak',
  fragmentation: 'mem_fragmentation_ratio',
  clients: 'connected_clients',
  blockedClients: 'blocked_clients',
  opsNow: 'instantaneous_ops_per_sec',
  replicas: 'connected_slaves',
  changesSinceSave: 'rdb_changes_since_last_save',
  lastSaveTime: 'rdb_last_save_time',
  aofEnabled: 'aof_enabled',
  rdbSaves: 'rdb_saves'
} as const;

function put(map: Record<string, number>, key: string, value: number | null | undefined): void {
  if (typeof value === 'number' && Number.isFinite(value)) map[key] = value;
}

const models = new WeakMap<RedisSnapshot, RedisMonitorModel>();

/** The sample as the neutral model. The same sample gives the same model object. */
export function redisModelOf(w: RedisSnapshot): RedisMonitorModel {
  const kept = models.get(w);
  if (kept) return kept;
  const gauges: Record<string, number> = {};
  const counters: Record<string, number> = {};
  for (const [key, name] of Object.entries(RD_GAUGES)) put(gauges, key, w.info[name]);
  for (const [key, name] of Object.entries(RD_COUNTERS)) put(counters, key, w.info[name]);
  // `maxmemory` 0 is "no limit": no bar and no Memory chip compare against it.
  const maxMemory = w.info['maxmemory'];
  if (maxMemory !== undefined && maxMemory > 0) gauges['maxMemory'] = maxMemory;
  // Only a sent 0 is "no limit"; an absent field is unknown.
  if (maxMemory === 0) gauges['noMemoryLimit'] = 1;
  put(gauges, 'maxClients', w.maxClients);
  if (w.server !== null) {
    put(
      gauges,
      'keys',
      w.keyspace.reduce((total, db) => total + db.keys, 0)
    );
    put(
      gauges,
      'expires',
      w.keyspace.reduce((total, db) => total + db.expires, 0)
    );
  }
  const s = w.server;
  const model: RedisMonitorModel = {
    server: {
      host: s?.endpoint ?? 'Redis',
      version: s?.version ?? '',
      engine: s?.serverName === 'valkey' ? 'Valkey' : 'Redis',
      process: s?.role ?? '',
      uptimeSeconds: s?.uptimeSeconds ?? 0,
      group: null
    },
    gauges,
    counters,
    members: [],
    unavailable: w.unavailable,
    collectedAt: w.collectedAt,
    durationMs: w.durationMs,
    sections: { server: s, keyspace: w.keyspace, replication: w.replication, text: w.text }
  };
  models.set(w, model);
  return model;
}

/**
 * Two samples of one server run that rate: the same known `run_id`, an uptime that did not go
 * down, and neither sample taken while the server loads its data. A restart starts
 * every counter again, and a loading server's counters are not the traffic.
 */
function sameRun(a: RedisMonitorModel, b: RedisMonitorModel): boolean {
  const before = a.sections?.server;
  const after = b.sections?.server;
  if (!before?.runId || before.runId !== after?.runId) return false;
  if (before.loading || after.loading) return false;
  return (
    before.uptimeSeconds === null ||
    after.uptimeSeconds === null ||
    after.uptimeSeconds >= before.uptimeSeconds
  );
}

/** The per-second rate of `key` between two samples, or `null` when no valid rate exists. */
export function rdRateBetween(
  prev: Sample<RedisMonitorModel>,
  next: Sample<RedisMonitorModel>,
  key: string
): number | null {
  const before = prev.data.counters[key];
  const after = next.data.counters[key];
  if (before === undefined || after === undefined) return null;
  const seconds = (next.timestamp - prev.timestamp) / 1000;
  // `CONFIG RESETSTAT` takes a counter down within a run: no rate across it.
  if (!(seconds > 0) || after < before || !sameRun(prev.data, next.data)) return null;
  return (after - before) / seconds;
}

/** The valid rates of the last interval; a key with none is left out, so a card prints a dash. */
export function redisRates(
  samples: ReadonlyArray<Sample<RedisMonitorModel>>
): MonitorRates<RedisRateKey> {
  const rates: Partial<Record<RedisRateKey, number>> = {};
  const prev = samples[samples.length - 2];
  const next = samples[samples.length - 1];
  if (prev && next) {
    for (const key of RD_RATE_KEYS) {
      const rate = rdRateBetween(prev, next, key);
      if (rate !== null) rates[key] = rate;
    }
  }
  return rates as MonitorRates<RedisRateKey>;
}

/** A rate's sparkline: the valid intervals since the last invalid one. */
export function rdRateSpark(
  samples: ReadonlyArray<Sample<RedisMonitorModel>>,
  key: string
): { data: number[]; timestamps: number[] } {
  const data: number[] = [];
  const timestamps: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const rate = rdRateBetween(
      samples[i - 1] as Sample<RedisMonitorModel>,
      samples[i] as Sample<RedisMonitorModel>,
      key
    );
    if (rate === null) {
      data.length = 0;
      timestamps.length = 0;
      continue;
    }
    data.push(rate);
    timestamps.push((samples[i] as Sample<RedisMonitorModel>).timestamp);
  }
  return { data, timestamps };
}

/**
 * The hit ratio over the last interval, when it had at least `HIT_MIN_LOOKUPS` lookups, else since
 * the server started; `null` with too few lookups to mean anything (a queue, a plain store).
 */
export function hitRatio(
  model: RedisMonitorModel,
  rates: MonitorRates | null
): { percent: number; recent: boolean } | null {
  const hits = rates?.['hits'];
  const misses = rates?.['misses'];
  if (hits !== undefined && misses !== undefined) {
    const total = hits + misses;
    // Lookups per second over the interval: under HIT_MIN_RATE, one miss would swing the ratio,
    // so the ratio since the start judges instead.
    if (total >= HIT_MIN_RATE) return { percent: (hits / total) * 100, recent: true };
  }
  const allHits = model.counters['hits'];
  const allMisses = model.counters['misses'];
  if (allHits === undefined || allMisses === undefined) return null;
  const all = allHits + allMisses;
  return all >= HIT_MIN_LOOKUPS ? { percent: (allHits / all) * 100, recent: false } : null;
}

/** The fewest lookups since start for a hit ratio to mean anything. */
export const HIT_MIN_LOOKUPS = 100;
/** The fewest lookups a second for the last interval's ratio: 100 over the default 5 seconds. */
export const HIT_MIN_RATE = 20;
/** Memory against `maxmemory`. */
export const RD_MEMORY_WARN = 80;
export const RD_MEMORY_CRITICAL = 95;
/** Hit ratio, a percent: below these. */
export const RD_HIT_WARN = 80;
export const RD_HIT_CRITICAL = 50;
/** Clients against `maxclients`. */
export const RD_CLIENTS_WARN = 80;
export const RD_CLIENTS_CRITICAL = 95;
/** Replica lag, seconds, as PostgreSQL's Max Lag. */
export const RD_LAG_WARN = 10;
export const RD_LAG_CRITICAL = 30;
/**
 * On a replica, the seconds since the master last sent data. A master pings its replicas every
 * 10 seconds (`repl-ping-replica-period`), so up to 10 is normal on a quiet master; the replica
 * drops the link after 60 (`repl-timeout`).
 */
export const RD_MASTER_IO_WARN = 30;
export const RD_MASTER_IO_CRITICAL = 60;

/**
 * The replication's worst state: the largest replica lag, and whether a replica is not `online`
 * or a replica's link to its master is down. On a replica, `lagSeconds` is the time since the
 * master last sent data and `fromMaster` is true. `null` with no replication to judge (a master
 * with no replica).
 */
export function replicationHealth(
  model: RedisMonitorModel
): { lagSeconds: number | null; broken: string | null; fromMaster: boolean } | null {
  const r = model.sections?.replication;
  if (!r) return null;
  if (r.role === 'replica') {
    if (r.master?.linkUp === false) {
      return { lagSeconds: null, broken: 'The link to the master is down.', fromMaster: true };
    }
    return { lagSeconds: r.master?.lastIoSecondsAgo ?? null, broken: null, fromMaster: true };
  }
  if (r.replicas.length === 0) return null;
  const down = r.replicas.find((replica) => replica.state !== null && replica.state !== 'online');
  const lags = r.replicas.flatMap((replica) =>
    replica.lagSeconds === null ? [] : [replica.lagSeconds]
  );
  return {
    lagSeconds: lags.length > 0 ? Math.max(...lags) : null,
    broken: down ? `Replica ${down.address} is ${down.state}.` : null,
    fromMaster: false
  };
}
