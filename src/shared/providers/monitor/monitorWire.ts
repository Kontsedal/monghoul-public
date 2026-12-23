/**
 * The Cluster Monitor wire for engines other than MongoDB: `monitoring.snapshot` answers one sample
 * tagged by `provider`, and the renderer's adapter turns it into a `MonitorModel`.
 */

import type { MonitorUnavailable } from './monitorUnavailable';
import type {
  RedisKillInput,
  RedisOperations,
  RedisSlowLog,
  RedisSnapshot
} from './monitorWireRedis';

export type { MonitorUnavailable } from './monitorUnavailable';
export type * from './monitorWireRedis';

/** `slow` also asks for costly sections; each is reread only when its cache passes its floor. */
export interface MonitorSnapshotInput {
  /** The database whose table statistics the sample reads. The profile's by default. */
  database?: string;
  sections: 'tick' | 'slow';
}

/** What every engine's sample has. */
interface MonitorSnapshotBase {
  provider: string;
  collectedAt: string;
  /** How long the server took to collect the sample. */
  durationMs: number;
  unavailable: MonitorUnavailable[];
}

/**
 * PostgreSQL: one sample. A section the server could not give is `null`, with the reason in
 * `unavailable`. Counters only grow. No section holds query text. `databases`, `tables` and
 * `statements` come only with `sections: 'slow'`.
 */

export interface PostgresqlMonitorServer {
  /** The profile's host and port. */
  host: string;
  /** `server_version`, for example `18.6 (Debian 18.6-1.pgdg13+2)`. */
  version: string;
  /** `server_version_num`, for example `180006`. */
  versionNum: number;
  startedAt: string | null;
  uptimeSeconds: number;
  /** `true` on a standby. */
  inRecovery: boolean;
  /** The database the sample read. */
  database: string;
  /** The sample's own backend, which the counts leave out of `active`. */
  backendPid: number;
  /** Whether the role reads every session (`pg_read_all_stats`, part of `pg_monitor`). */
  seesAllSessions: boolean;
}

export interface PostgresqlMonitorSettings {
  maxConnections: number;
  /** `superuser_reserved_connections`. */
  reservedConnections: number;
  /** `reserved_connections`, 16 and newer, else `null`. */
  roleReservedConnections: number | null;
  sharedBuffersBytes: number;
  workMemBytes: number;
  maintenanceWorkMemBytes: number;
  effectiveCacheSizeBytes: number;
  maxWalSizeBytes: number;
  autovacuumFreezeMaxAge: number;
  trackIoTiming: boolean;
}

export interface PostgresqlMonitorConnections {
  /** The client sessions the role can read. */
  sessions: number;
  /** The sessions and server processes the role cannot read. */
  hidden: number;
  active: number;
  idle: number;
  idleInTransaction: number;
  longestTransactionSeconds: number | null;
  longestQuerySeconds: number | null;
  /** From `state_change`. Such a session holds locks and blocks vacuum. */
  longestIdleInTransactionSeconds: number | null;
}

export interface PostgresqlBlockedSession {
  pid: number;
  /** The sessions that hold the lock this one waits for. */
  blockedBy: number[];
  waitSeconds: number | null;
  waitEvent: string | null;
  database: string | null;
}

export interface PostgresqlMonitorLocks {
  /** The sessions that wait for a lock. */
  waiting: number;
  longestWaitSeconds: number | null;
  /** At most 20, the longest wait first. */
  blocked: PostgresqlBlockedSession[];
}

/** The counters of `pg_stat_database`, summed over every database. */
export interface PostgresqlMonitorDatabase {
  backends: number;
  xactCommit: number;
  xactRollback: number;
  tupReturned: number;
  tupFetched: number;
  tupInserted: number;
  tupUpdated: number;
  tupDeleted: number;
  tempFiles: number;
  tempBytes: number;
  deadlocks: number;
  conflicts: number;
  statsReset: string | null;
  /** The oldest `age(datfrozenxid)`: the transaction ID wraparound risk. */
  oldestXidAge: number;
}

export interface PostgresqlMonitorCache {
  blocksHit: number;
  blocksRead: number;
}

export interface PostgresqlMonitorCheckpoint {
  timed: number;
  requested: number;
  /** 18 and newer. */
  done: number | null;
  writeTimeMs: number;
  syncTimeMs: number;
  buffersWritten: number;
  buffersClean: number;
  maxwrittenClean: number;
  buffersAlloc: number;
  /** 15 and 16 only. */
  buffersBackend: number | null;
  statsReset: string | null;
}

export interface PostgresqlMonitorWal {
  records: number;
  fpi: number;
  bytes: number;
  buffersFull: number;
  /** 15 to 17; 18 moves the four to `pg_stat_io`. */
  writes: number | null;
  syncs: number | null;
  writeTimeMs: number | null;
  syncTimeMs: number | null;
  statsReset: string | null;
}

export interface PostgresqlReplicationSender {
  name: string;
  address: string | null;
  /** `null` for a row the role cannot read. */
  state: string | null;
  syncState: string | null;
  writeLagSeconds: number | null;
  flushLagSeconds: number | null;
  replayLagSeconds: number | null;
  replayLagBytes: number | null;
}

export interface PostgresqlReplicationSlot {
  name: string;
  type: string;
  active: boolean;
  walStatus: string | null;
  safeWalBytes: number | null;
}

export interface PostgresqlMonitorReplication {
  role: 'primary' | 'standby';
  /** On a primary, each walsender. */
  senders: PostgresqlReplicationSender[];
  /** The walsender rows and the WAL receiver row the role cannot read. */
  hidden: number;
  /** A standby's WAL receiver, or `null`. One the role cannot read has `null` fields. */
  receiver: {
    status: string | null;
    senderHost: string | null;
    senderPort: number | null;
    lastMessageSeconds: number | null;
  } | null;
  slots: PostgresqlReplicationSlot[];
  /** Time since the last replayed transaction; grows on a quiet primary, so it is not lag. */
  replayDelaySeconds: number | null;
  /** Received but unreplayed WAL bytes on a standby; `null` otherwise. */
  replayBacklogBytes: number | null;
}

export interface PostgresqlDatabaseSize {
  name: string;
  /** `null` where the role may not connect. */
  bytes: number | null;
  xidAge: number;
}

export interface PostgresqlTableStats {
  schema: string;
  name: string;
  seqScan: number;
  seqTupRead: number;
  idxScan: number | null;
  liveRows: number;
  deadRows: number;
  modifiedSinceAnalyze: number;
  lastVacuum: string | null;
  lastAnalyze: string | null;
}

export interface PostgresqlMonitorTables {
  /** The picked database. */
  database: string;
  collectedAt: string;
  tables: number;
  seqScans: number;
  indexScans: number;
  liveRows: number;
  deadRows: number;
  /** The 20 tables with the most dead rows. */
  top: PostgresqlTableStats[];
}

export interface PostgresqlMonitorDatabases {
  collectedAt: string;
  databases: PostgresqlDatabaseSize[];
}

/** Whether `pg_stat_statements` is ready in the profile's database. */
export interface PostgresqlMonitorStatements {
  collectedAt: string;
  version: string;
  schema: string;
}

export interface PostgresqlSnapshot extends MonitorSnapshotBase {
  provider: 'postgresql';
  server: PostgresqlMonitorServer | null;
  settings: PostgresqlMonitorSettings | null;
  connections: PostgresqlMonitorConnections | null;
  locks: PostgresqlMonitorLocks | null;
  database: PostgresqlMonitorDatabase | null;
  cache: PostgresqlMonitorCache | null;
  checkpoint: PostgresqlMonitorCheckpoint | null;
  wal: PostgresqlMonitorWal | null;
  replication: PostgresqlMonitorReplication | null;
  databases?: PostgresqlMonitorDatabases | null;
  tables?: PostgresqlMonitorTables | null;
  statements?: PostgresqlMonitorStatements | null;
}

/** One sample of an engine other than MongoDB, by `provider`. */
export type MonitorSnapshot = PostgresqlSnapshot | ClickhouseSnapshot | RedisSnapshot;

/** What the Live list asks of the server. */
export interface MonitorOperationsInput {
  /** Only the sessions in their state for at least this many seconds. */
  minDurationSecs: number;
  /** Whether a session idle in a transaction counts. */
  includeIdleInTransaction: boolean;
}

/** One client session, as `pg_stat_activity` shows it to the role. */
export interface PostgresqlSession {
  pid: number;
  database: string | null;
  user: string | null;
  application: string | null;
  /** The client's address, `local` for a Unix socket. */
  client: string | null;
  /** The pair that names the session for a later cancel. */
  backendStart: string | null;
  transactionStart: string | null;
  queryStart: string | null;
  /** `active`, `idle in transaction`, `idle in transaction (aborted)`, ... */
  state: string | null;
  waitEventType: string | null;
  waitEvent: string | null;
  /** The time in its state: from `query_start` when active, else from `state_change`. */
  durationSeconds: number | null;
  transactionSeconds: number | null;
  /** The sessions that hold the lock this one waits for; empty when it waits for none. */
  blockedBy: number[];
  /** The statement, cut to 4000 characters. Shown, never logged or sent. */
  query: string | null;
}

/** The Live list of a PostgreSQL server. */
export interface PostgresqlOperations {
  provider: 'postgresql';
  collectedAt: string;
  durationMs: number;
  /** At most 500, the longest first. */
  sessions: PostgresqlSession[];
  /** The list had more than 500 sessions. */
  truncated: boolean;
  /** The client sessions of other roles the role cannot read. */
  hidden: number;
  /** Whether the role reads every session (`pg_read_all_stats`). */
  seesAllSessions: boolean;
}

/** The Live list of an engine other than MongoDB, by `provider`. */
export type MonitorOperations = PostgresqlOperations | ClickhouseOperations | RedisOperations;

/** What the renderer asks: a session of the Live list, by its pid and start, and the action. */
export interface PostgresqlSignalInput {
  pid: number;
  /** The session's `backend_start`, as the Live list sent it. */
  backendStart: string;
  action: 'cancel' | 'terminate';
  /** The user confirmed the action on a write-protected profile. */
  bypassWriteProtection?: true;
}

/** ClickHouse's Kill of a query of the Live list, by its `query_id`. */
export interface ClickhouseKillInput {
  queryId: string;
  /** The replica the Live list showed the query on. */
  host?: string;
  action: 'kill';
  /** The user confirmed the Kill on a write-protected profile. */
  bypassWriteProtection?: true;
}

/** What the renderer asks of the neutral `cancelOperation`, by engine. */
export type MonitorSignalInput = PostgresqlSignalInput | ClickhouseKillInput | RedisKillInput;

/**
 * `requested`: the signal was sent, and the next sample shows the effect. `ended`: already gone.
 */
export interface MonitorSignalResult {
  outcome: 'requested' | 'ended';
}

/** The order the server picks the first 200 by. */
export type MonitorStatementsSort =
  'totalTime' | 'meanTime' | 'calls' | 'rows' | 'blocksRead' | 'duration' | 'readRows' | 'memory';

/** What the Statements mode asks of the server. */
export interface MonitorStatementsInput {
  sort: MonitorStatementsSort;
}

/** One statement of `pg_stat_statements`, as the role sees it. */
export interface PostgresqlStatement {
  /** `null` for a statement of another role the role may not read. */
  queryId: string | null;
  /** With `queryId`, these name an entry: database and role OIDs and the top-level flag. */
  databaseId: string;
  userId: string;
  toplevel: boolean;
  database: string | null;
  user: string | null;
  calls: number;
  totalTimeMs: number;
  meanTimeMs: number;
  minTimeMs: number;
  maxTimeMs: number;
  rows: number;
  sharedBlocksHit: number;
  sharedBlocksRead: number;
  tempBlocksWritten: number;
  /** The time to read and write blocks; zero unless `track_io_timing` is on. */
  blockReadTimeMs: number;
  blockWriteTimeMs: number;
  /** The normalized statement, up to 2000 characters, or `null` if hidden. Shown, never logged. */
  query: string | null;
}

export interface PostgresqlStatementList {
  provider: 'postgresql';
  collectedAt: string;
  durationMs: number;
  /** The extension's version and schema, or `null` when it is not ready. */
  extension: PostgresqlMonitorStatements | null;
  /** At most 200, the first by the asked order. */
  statements: PostgresqlStatement[];
  /** The server has more than 200 statements. */
  truncated: boolean;
  /** The statements of the list whose text the role may not read (`pg_read_all_stats`). */
  hidden: number;
  /** Why there is no list: the steps to enable the extension, or the missing right. */
  unavailable: MonitorUnavailable | null;
  /** The text read failed, so the role's own rows have no text. */
  textUnavailable?: MonitorUnavailable | null;
}

/** The Statements list of an engine other than MongoDB, by `provider`. */
export type MonitorStatementList = PostgresqlStatementList | ClickhouseQueryLog | RedisSlowLog;

//
// Read through `clusterAllReplicas(...)`, so each row names its `host`. `system.events` counters
// count since the replica started.

/** One replica's numbers, by the names ClickHouse gives them. */
export interface ClickhouseNode {
  /** The replica's `hostName()`. */
  host: string;
  version: string | null;
  uptimeSeconds: number | null;
  /** `system.metrics`: what runs now. */
  metrics: Record<string, number>;
  /** `system.events`: counters since the replica started. A counter that is zero is absent. */
  events: Record<string, number>;
  /** `system.asynchronous_metrics`: values the server computes in the background. */
  asyncMetrics: Record<string, number>;
}

export interface ClickhouseMonitorServer {
  /** The saved `host:port`. */
  endpoint: string;
  /** The connected replica's `hostName()`. */
  hostName: string | null;
  version: string | null;
  timezone: string | null;
  uptimeSeconds: number | null;
  /** The cluster whose replicas the monitor reads; `null` for one node. */
  cluster: string | null;
  /** The user's own `readonly` level: with 1 the monitor sends no setting. */
  readonly: 0 | 1 | 2;
  /** Replicas that did not answer this sample. */
  downReplicas?: string[];
}

/** The limits the cards compare against, from the server's settings. */
export interface ClickhouseMonitorSettings {
  maxConnections: number | null;
  maxServerMemoryUsage: number | null;
  /** A partition with more active parts delays an insert. */
  partsToDelayInsert: number | null;
  /** A partition with more active parts refuses an insert. */
  partsToThrowInsert: number | null;
}

export interface ClickhouseDisk {
  host: string;
  name: string;
  path: string;
  freeBytes: number;
  totalBytes: number;
}

/** A table's active parts, the most in one partition first ("too many parts"). */
export interface ClickhouseTableParts {
  host: string;
  database: string;
  table: string;
  parts: number;
  maxPartsInPartition: number;
  rows: number;
  bytes: number;
}

/** A replicated table, the worst first. */
export interface ClickhouseReplicaTable {
  host: string;
  database: string;
  table: string;
  isReadonly: boolean;
  absoluteDelaySeconds: number;
  queueSize: number;
  insertsInQueue: number;
}

export interface ClickhouseMerge {
  host: string;
  database: string;
  table: string;
  elapsedSeconds: number;
  /** From 0 to 1. */
  progress: number;
  isMutation: boolean;
}

/** A mutation that is not done. */
export interface ClickhouseMutation {
  host: string;
  database: string;
  table: string;
  mutationId: string;
  partsToDo: number;
  latestFailReason: string | null;
  createTime: string | null;
}

/** ClickHouse: one sample. */
export interface ClickhouseSnapshot {
  provider: 'clickhouse';
  collectedAt: string;
  /** How long the server took to collect the sample. */
  durationMs: number;
  unavailable: MonitorUnavailable[];
  server: ClickhouseMonitorServer | null;
  settings: ClickhouseMonitorSettings | null;
  /** Each replica of the cluster, or the one node. Empty when the sample could not read them. */
  nodes: ClickhouseNode[];
  /** The slow sections: present only in a slow sample, each on its own floor. */
  disks?: ClickhouseDisk[] | null;
  parts?: ClickhouseTableParts[] | null;
  replicas?: ClickhouseReplicaTable[] | null;
  merges?: { merges: ClickhouseMerge[]; mutations: ClickhouseMutation[] } | null;
}

/** One query that runs now, as `system.processes` shows it to the user. */
export interface ClickhouseProcess {
  host: string;
  queryId: string;
  user: string | null;
  database: string | null;
  /** `Select`, `Insert`, ... */
  kind: string | null;
  elapsedSeconds: number;
  readRows: number;
  readBytes: number;
  memoryBytes: number;
  /** The client's address. */
  address: string | null;
  isCancelled: boolean;
  /** The query, cut to 4000 characters. Shown, never logged or sent. */
  query: string | null;
}

/** The Live list of a ClickHouse server. */
export interface ClickhouseOperations {
  provider: 'clickhouse';
  collectedAt: string;
  durationMs: number;
  /** At most 500, the longest first. */
  processes: ClickhouseProcess[];
  truncated: boolean;
  /** The connected replica: a Kill reaches its queries only, never another replica's. */
  hostName: string | null;
  cluster: string | null;
}

/** One finished or failed query of today, from `system.query_log`. */
export interface ClickhouseLoggedQuery {
  host: string;
  queryId: string;
  /** `QueryFinish`, `ExceptionBeforeStart` or `ExceptionWhileProcessing`. */
  type: string;
  eventTime: string | null;
  durationMs: number;
  user: string | null;
  database: string | null;
  readRows: number;
  readBytes: number;
  resultRows: number;
  memoryBytes: number;
  exceptionCode: number | null;
  /** The error, cut to 1000 characters. Shown, never logged or sent. */
  exception: string | null;
  /** The query, cut to 4000 characters. Shown, never logged or sent. */
  query: string | null;
}

/** The query log mode of a ClickHouse server. */
export interface ClickhouseQueryLog {
  provider: 'clickhouse';
  collectedAt: string;
  durationMs: number;
  /** At most 200, the first by the asked order. */
  entries: ClickhouseLoggedQuery[];
  truncated: boolean;
  /** Why there is no list: the log is off or the user may not read it. */
  unavailable: MonitorUnavailable | null;
  /** Why the rows have no text: the read of their text failed. */
  textUnavailable?: MonitorUnavailable | null;
}
