/**
 * The Cluster Monitor's wire for Redis. One `INFO` a tick gives the sample;
 * `CLIENT LIST` gives the Live list; `SLOWLOG GET` gives the third mode. The monitor reads on its
 * own connection, `monghoul-monitor`, and leaves its own clients out of the Live list.
 *
 * INFO's numbers travel as one map by their INFO names, so a field one version adds or renames
 * costs the wire nothing: the renderer's adapter reads the names it knows, and a name the server
 * did not send is absent, never 0. Cluster mode and Sentinel are not monitored as a whole:
 * the sample is the connected node's.
 */

import type { MonitorUnavailable } from './monitorUnavailable';

export interface RedisMonitorServer {
  /** The saved `host:port`. */
  endpoint: string;
  /** `redis` or `valkey` (Valkey reports `server_name:valkey`). */
  serverName: string;
  version: string | null;
  /** `redis_mode`: a cluster node or a Sentinel shows this node only. */
  mode: 'standalone' | 'cluster' | 'sentinel' | null;
  /** `role`: `master` or `replica` (INFO's `slave`). */
  role: 'master' | 'replica' | null;
  uptimeSeconds: number | null;
  /** `run_id`: a new one is a restart, and a rate is not valid across it. */
  runId: string | null;
  /** `loading:1`: the server is reading its data from disk. */
  loading: boolean;
}

/** One replica of a master, from INFO's `slaveN:` lines. */
export interface RedisReplica {
  address: string;
  /** `online`, `wait_bgsave`, `send_bulk`, ... */
  state: string | null;
  offset: number | null;
  /** Seconds since the replica's last acknowledgement. */
  lagSeconds: number | null;
}

/** The replication section: a master's replicas, or a replica's link to its master. */
export interface RedisMonitorReplication {
  role: 'master' | 'replica';
  /** On a master: its replicas, in INFO's order. */
  replicas: RedisReplica[];
  /** `master_repl_offset`: with a replica's offset, the bytes it is behind. */
  masterOffset: number | null;
  /** On a replica: its master and the link. `null` on a master. */
  master: {
    host: string | null;
    linkUp: boolean | null;
    lastIoSecondsAgo: number | null;
    syncInProgress: boolean | null;
    /** `slave_repl_offset`. */
    offset: number | null;
  } | null;
}

/** One database of the keyspace section. */
export interface RedisKeyspace {
  db: number;
  keys: number;
  expires: number;
  avgTtlMs: number | null;
}

/** Redis: one sample. */
export interface RedisSnapshot {
  provider: 'redis';
  collectedAt: string;
  durationMs: number;
  unavailable: MonitorUnavailable[];
  server: RedisMonitorServer | null;
  /** Every numeric INFO field by its name: `used_memory`, `total_commands_processed`, ... */
  info: Record<string, number>;
  /**
   * The text fields the cards read, by their INFO names: `maxmemory_policy`,
   * `rdb_last_bgsave_status`, `aof_last_write_status`, `aof_enabled` is a number.
   */
  text: Record<string, string>;
  /** `maxclients` from INFO (Redis 7.0 and newer), else `CONFIG GET maxclients`, else null. */
  maxClients: number | null;
  keyspace: RedisKeyspace[];
  replication: RedisMonitorReplication | null;
}

/**
 * One client of `CLIENT LIST`. A Redis command runs in microseconds, so the Live list holds every
 * client, idle ones too: a list of the ones running a command would nearly always be empty. It
 * holds the name of the last command only, never its arguments, so no secret.
 */
export interface RedisClient {
  /** The client's `id`: a 64-bit integer, sent as text. */
  id: string;
  /** `ip:port`, or the socket path. With the id it names the client for a Kill. */
  addr: string | null;
  name: string | null;
  user: string | null;
  db: number | null;
  ageSeconds: number | null;
  idleSeconds: number | null;
  /** The flags, as `CLIENT LIST` prints them: `N`, `b` (blocked), `P` (pub/sub), `x` (MULTI). */
  flags: string | null;
  /** The last command's name, as `get` or `client|list`. */
  cmd: string | null;
  /** `tot-mem`: the client's memory, in bytes. */
  memoryBytes: number | null;
  /** `lib-name` and `lib-ver` when the client sent them (Redis 7.2). */
  lib: string | null;
}

/** The Live list of a Redis server. */
export interface RedisOperations {
  provider: 'redis';
  collectedAt: string;
  durationMs: number;
  /** At most 500: the blocked first, then the longest idle. */
  clients: RedisClient[];
  truncated: boolean;
  /** Why there is no list: the user may not run `CLIENT LIST`. */
  unavailable: MonitorUnavailable | null;
}

/** Kill of a client of the Live list, by its id and its address. */
export interface RedisKillInput {
  clientId: string;
  /** The address the Live list showed: a reused id with another address is not killed. */
  addr: string;
  action: 'kill';
  /** The user confirmed the Kill on a write-protected profile. */
  bypassWriteProtection?: true;
}

/** One entry of `SLOWLOG GET`. */
export interface RedisSlowEntry {
  id: number;
  /** When the command ran. */
  time: string | null;
  durationMicros: number;
  /**
   * The command and its arguments as redis-cli prints them, each argument cut at 256 bytes, with
   * credentials hidden (`redisArgsDisplay`). Shown, never logged or sent.
   */
  command: string;
  client: string | null;
  clientName: string | null;
}

/** The slow log mode of a Redis server. */
export interface RedisSlowLog {
  provider: 'redis';
  collectedAt: string;
  durationMs: number;
  /** At most 128, the newest first. */
  entries: RedisSlowEntry[];
  truncated: boolean;
  /** Why there is no list: the user may not run `SLOWLOG`. */
  unavailable: MonitorUnavailable | null;
}
