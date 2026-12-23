/**
 * The PostgreSQL Cluster Monitor's rows as wire sections.
 *
 * A metadata client keeps every value as the server text (`identityTypes`), so each reader here
 * turns text into a number, a flag or an ISO time. A JSON column holds numbers already.
 */
import type {
  MonitorUnavailable,
  PostgresqlBlockedSession,
  PostgresqlDatabaseSize,
  PostgresqlMonitorCache,
  PostgresqlMonitorCheckpoint,
  PostgresqlMonitorConnections,
  PostgresqlMonitorDatabase,
  PostgresqlMonitorLocks,
  PostgresqlMonitorReplication,
  PostgresqlMonitorServer,
  PostgresqlMonitorSettings,
  PostgresqlMonitorWal,
  PostgresqlReplicationSender,
  PostgresqlReplicationSlot,
  PostgresqlSession,
  PostgresqlTableStats
} from '@shared/providers/monitor/monitorWire';

/** One result row, as `pg` gives it with `identityTypes`. */
export type MonitorRow = Record<string, unknown>;

const numberOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);
const number = (value: unknown): number => numberOrNull(value) ?? 0;
export const flag = (value: unknown): boolean =>
  value === true || value === 't' || value === 'true';
export const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const json = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
};

const SERVER_TIME = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)([+-]\d\d)(?::?(\d\d))?$/;

/** A `timestamptz` as an ISO time. A text this does not read stays as the server wrote it. */
function isoTime(value: unknown): string | null {
  const text = textOrNull(value);
  if (text === null) return null;
  const parts = SERVER_TIME.exec(text);
  if (!parts) return text;
  const date = new Date(`${parts[1]}T${parts[2]}${parts[3]}:${parts[4] ?? '00'}`);
  return Number.isNaN(date.getTime()) ? text : date.toISOString();
}

/** What the version and permission probe found. */
export interface MonitorProbe {
  versionNum: number;
  readsAllStats: boolean;
}

export function probeOf(row: MonitorRow): MonitorProbe {
  return { versionNum: number(row['version_num']), readsAllStats: flag(row['reads_all_stats']) };
}

export function serverOf(
  row: MonitorRow,
  probe: MonitorProbe,
  host: string
): PostgresqlMonitorServer {
  return {
    host,
    version: String(row['version'] ?? ''),
    versionNum: probe.versionNum,
    startedAt: isoTime(row['started_at']),
    uptimeSeconds: number(row['uptime_seconds']),
    inRecovery: flag(row['in_recovery']),
    database: String(row['database'] ?? ''),
    backendPid: number(row['backend_pid']),
    seesAllSessions: probe.readsAllStats
  };
}

export function settingsOf(row: MonitorRow): PostgresqlMonitorSettings {
  return {
    maxConnections: number(row['max_connections']),
    reservedConnections: number(row['reserved_connections']),
    roleReservedConnections: numberOrNull(row['role_reserved_connections']),
    sharedBuffersBytes: number(row['shared_buffers_bytes']),
    workMemBytes: number(row['work_mem_bytes']),
    maintenanceWorkMemBytes: number(row['maintenance_work_mem_bytes']),
    effectiveCacheSizeBytes: number(row['effective_cache_size_bytes']),
    maxWalSizeBytes: number(row['max_wal_size_bytes']),
    autovacuumFreezeMaxAge: number(row['autovacuum_freeze_max_age']),
    trackIoTiming: row['track_io_timing'] === 'on'
  };
}

export function connectionsOf(row: MonitorRow): PostgresqlMonitorConnections {
  return {
    sessions: number(row['sessions']),
    hidden: number(row['hidden']),
    active: number(row['active']),
    idle: number(row['idle']),
    idleInTransaction: number(row['idle_in_transaction']),
    longestTransactionSeconds: numberOrNull(row['longest_transaction_seconds']),
    longestQuerySeconds: numberOrNull(row['longest_query_seconds']),
    longestIdleInTransactionSeconds: numberOrNull(row['longest_idle_in_transaction_seconds'])
  };
}

export function locksOf(row: MonitorRow): PostgresqlMonitorLocks {
  const blocked = json<MonitorRow[]>(row['blocked'], []);
  return {
    waiting: number(row['waiting']),
    longestWaitSeconds: numberOrNull(row['longest_wait_seconds']),
    blocked: blocked.map(
      (session): PostgresqlBlockedSession => ({
        pid: number(session['pid']),
        blockedBy: json<unknown[]>(session['blocked_by'], []).map(number),
        waitSeconds: numberOrNull(session['wait_seconds']),
        waitEvent: textOrNull(session['wait_event']),
        database: textOrNull(session['database'])
      })
    )
  };
}

export function databaseOf(row: MonitorRow): PostgresqlMonitorDatabase {
  return {
    backends: number(row['backends']),
    xactCommit: number(row['xact_commit']),
    xactRollback: number(row['xact_rollback']),
    tupReturned: number(row['tup_returned']),
    tupFetched: number(row['tup_fetched']),
    tupInserted: number(row['tup_inserted']),
    tupUpdated: number(row['tup_updated']),
    tupDeleted: number(row['tup_deleted']),
    tempFiles: number(row['temp_files']),
    tempBytes: number(row['temp_bytes']),
    deadlocks: number(row['deadlocks']),
    conflicts: number(row['conflicts']),
    statsReset: isoTime(row['stats_reset']),
    oldestXidAge: number(row['oldest_xid_age'])
  };
}

export function cacheOf(row: MonitorRow): PostgresqlMonitorCache {
  return { blocksHit: number(row['blks_hit']), blocksRead: number(row['blks_read']) };
}

export function checkpointOf(row: MonitorRow): PostgresqlMonitorCheckpoint {
  return {
    timed: number(row['timed']),
    requested: number(row['requested']),
    done: numberOrNull(row['done']),
    writeTimeMs: number(row['write_time_ms']),
    syncTimeMs: number(row['sync_time_ms']),
    buffersWritten: number(row['buffers_written']),
    buffersClean: number(row['buffers_clean']),
    maxwrittenClean: number(row['maxwritten_clean']),
    buffersAlloc: number(row['buffers_alloc']),
    buffersBackend: numberOrNull(row['buffers_backend']),
    statsReset: isoTime(row['stats_reset'])
  };
}

export function walOf(row: MonitorRow): PostgresqlMonitorWal {
  return {
    records: number(row['records']),
    fpi: number(row['fpi']),
    bytes: number(row['bytes']),
    buffersFull: number(row['buffers_full']),
    writes: numberOrNull(row['writes']),
    syncs: numberOrNull(row['syncs']),
    writeTimeMs: numberOrNull(row['write_time_ms']),
    syncTimeMs: numberOrNull(row['sync_time_ms']),
    statsReset: isoTime(row['stats_reset'])
  };
}

export function replicationOf(row: MonitorRow): PostgresqlMonitorReplication {
  const senders = json<MonitorRow[]>(row['senders'], []).map(
    (sender): PostgresqlReplicationSender => ({
      name: String(sender['name'] ?? ''),
      address: textOrNull(sender['address']),
      state: textOrNull(sender['state']),
      syncState: textOrNull(sender['sync_state']),
      writeLagSeconds: numberOrNull(sender['write_lag_seconds']),
      flushLagSeconds: numberOrNull(sender['flush_lag_seconds']),
      replayLagSeconds: numberOrNull(sender['replay_lag_seconds']),
      replayLagBytes: numberOrNull(sender['replay_lag_bytes'])
    })
  );
  // A standby's WAL receiver row: absent (NULL) with no receiver, and with a NULL status when
  // the role cannot read it.
  const receiver = json<MonitorRow | null>(row['receiver'], null);
  const receiverHidden = receiver !== null && textOrNull(receiver['status']) === null;
  const slots = json<MonitorRow[]>(row['slots'], []).map(
    (slot): PostgresqlReplicationSlot => ({
      name: String(slot['name'] ?? ''),
      type: String(slot['type'] ?? ''),
      active: flag(slot['active']),
      walStatus: textOrNull(slot['wal_status']),
      safeWalBytes: numberOrNull(slot['safe_wal_bytes'])
    })
  );
  return {
    role: flag(row['in_recovery']) ? 'standby' : 'primary',
    senders,
    hidden: senders.filter((sender) => sender.state === null).length + (receiverHidden ? 1 : 0),
    receiver: receiver
      ? {
          status: textOrNull(receiver['status']),
          senderHost: textOrNull(receiver['sender_host']),
          senderPort: numberOrNull(receiver['sender_port']),
          lastMessageSeconds: numberOrNull(receiver['last_message_seconds'])
        }
      : null,
    slots,
    replayDelaySeconds: numberOrNull(row['replay_delay_seconds']),
    replayBacklogBytes: numberOrNull(row['replay_backlog_bytes'])
  };
}

export function databaseSizesOf(rows: MonitorRow[]): PostgresqlDatabaseSize[] {
  return rows.map((row) => ({
    name: String(row['name'] ?? ''),
    bytes: numberOrNull(row['bytes']),
    xidAge: number(row['xid_age'])
  }));
}

export function tableTotalsOf(row: MonitorRow) {
  const top = json<MonitorRow[]>(row['top'], []).map(
    (table): PostgresqlTableStats => ({
      schema: String(table['schema'] ?? ''),
      name: String(table['name'] ?? ''),
      seqScan: number(table['seq_scan']),
      seqTupRead: number(table['seq_tup_read']),
      idxScan: numberOrNull(table['idx_scan']),
      liveRows: number(table['live_rows']),
      deadRows: number(table['dead_rows']),
      modifiedSinceAnalyze: number(table['modified_since_analyze']),
      lastVacuum: isoTime(table['last_vacuum']),
      lastAnalyze: isoTime(table['last_analyze'])
    })
  );
  return {
    tables: number(row['tables']),
    seqScans: number(row['seq_scans']),
    indexScans: number(row['index_scans']),
    liveRows: number(row['live_rows']),
    deadRows: number(row['dead_rows']),
    top
  };
}

export const PG_MONITOR_HINT =
  'The connected role cannot read this. Grant it pg_monitor, or pg_read_all_stats, to see it.';
export const OTHER_SESSIONS_HINT =
  'The connected role sees only its own sessions. Grant it pg_monitor to see every session.';
const VERSION_HINT = 'This PostgreSQL version has no such view or column.';
const TIMEOUT_HINT = 'The read took longer than 3 seconds.';
const LOCK_HINT = 'The read waited longer than 1 second for a lock.';

/** pg_stat_statements is not ready: the steps to enable it. Monghoul never runs them. */
export const STATEMENTS_STEPS_HINT =
  'pg_stat_statements is not enabled. Add pg_stat_statements to shared_preload_libraries, restart the server, then run CREATE EXTENSION pg_stat_statements; in this database. Monghoul does not run these steps.';
export const STATEMENTS_CREATE_HINT =
  'pg_stat_statements is loaded but not created in this database. Run CREATE EXTENSION pg_stat_statements; in it. Monghoul does not run this step.';
export const STATEMENTS_PRELOAD_HINT =
  'pg_stat_statements is created in this database but the server does not load it. Add it to shared_preload_libraries and restart the server. Monghoul does not run these steps.';

export const STATEMENTS_DENIED_HINT =
  "The connected role may not run pg_stat_statements(). Grant it USAGE on the extension's schema and EXECUTE on the function.";
/** A slow read that a cancel stopped, with no older answer to show. */
export const SLOW_STOPPED_HINT =
  'The last read of this section stopped before it ended. The monitor reads it again after its interval.';

/** The Live list's rows (`SESSIONS_SQL`). JSON keeps its numbers. */
export function sessionsOf(row: MonitorRow): PostgresqlSession[] {
  return json<MonitorRow[]>(row['sessions'], []).map((s) => ({
    pid: number(s['pid']),
    database: textOrNull(s['database']),
    user: textOrNull(s['user_name']),
    application: textOrNull(s['application']),
    client: textOrNull(s['client']),
    backendStart: isoTime(s['backend_start']),
    transactionStart: isoTime(s['xact_start']),
    queryStart: isoTime(s['query_start']),
    state: textOrNull(s['state']),
    waitEventType: textOrNull(s['wait_event_type']),
    waitEvent: textOrNull(s['wait_event']),
    durationSeconds: numberOrNull(s['duration_seconds']),
    transactionSeconds: numberOrNull(s['transaction_seconds']),
    blockedBy: json<unknown[]>(s['blocked_by'], []).map(number),
    query: textOrNull(s['query_text'])
  }));
}

/** The SQLSTATE of an error, when it has one. */
export function sqlStateOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Why `sections` are missing after `error`. */
export function unavailableOf(sections: readonly string[], error: unknown): MonitorUnavailable[] {
  const code = sqlStateOf(error);
  let reason: MonitorUnavailable['reason'] = 'failed';
  let hint: string | undefined;
  if (code === '42501') {
    reason = 'privilege';
    hint = PG_MONITOR_HINT;
  } else if (code === '42P01' || code === '42703' || code === '42883') {
    reason = 'version';
    hint = VERSION_HINT;
  } else if (code === '57014') {
    hint = TIMEOUT_HINT;
  } else if (code === '55P03') {
    hint = LOCK_HINT;
  }
  return sections.map((section) => (hint ? { section, reason, hint } : { section, reason }));
}

/** Whether `shared_preload_libraries` names pg_stat_statements. */
export function preloads(setting: string): boolean {
  return setting
    .split(',')
    .map((name) => name.trim().replace(/^"|"$/g, ''))
    .includes('pg_stat_statements');
}
