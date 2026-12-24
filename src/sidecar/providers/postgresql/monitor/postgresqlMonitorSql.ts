/**
 * The PostgreSQL Cluster Monitor's statements: reads only, which `postgresqlMonitorSql.unit.test.ts`
 * checks, and no session query text on the tick. Six per tick in one read-only transaction;
 * `monitorSqlProfile` picks version-specific ones, a newer major taking the 18 profile.
 */

import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';

/** The longest one monitor statement runs. */
export const MONITOR_STATEMENT_LIMIT_MS = 3000;

/**
 * Timeouts and `application_name` for the sample's transaction; `$1` marks the monitor's own
 * sessions.
 */
export const MONITOR_SESSION_LIMITS_SQL = `SELECT pg_catalog.set_config('lock_timeout', '1000', true),
  pg_catalog.set_config('idle_in_transaction_session_timeout', '10000', true),
  pg_catalog.set_config('application_name', $1::text, true)`;

/**
 * `Monghoul Monitor` plus a per-instance token, so a user session with the same name still shows.
 */
export function monitorApplicationName(token: string): string {
  return `Monghoul Monitor ${token}`;
}

/**
 * The comment in every statement the monitor sends. The Statements list leaves out the statements
 * of pg_stat_statements that hold it, so the monitor's own polls do not fill the list.
 */
export const MONITOR_STATEMENT_MARK = '/* Monghoul Monitor */';

/**
 * `sql` with `MONITOR_STATEMENT_MARK` after its first word. A comment before the first word is not
 * in the text pg_stat_statements keeps on PostgreSQL 18, but a comment inside the statement is.
 */
export function markStatement(sql: string): string {
  return sql.replace(/^(\s*\S+)/, `$1 ${MONITOR_STATEMENT_MARK}`);
}

/** The most sessions the Live list reads. One more row says the list was cut. */
export const SESSIONS_LIMIT = 500;

/** The longest query text a session row carries. */
const SESSION_QUERY_CHARS = 4000;

/**
 * The Live list: non-idle client sessions, longest first; `$1` minimum seconds, `$2` whether idle
 * in transaction counts, `$3` the marker. It cuts first and only then calls `pg_blocking_pids`,
 * which takes the lock manager's shared state. `hidden` counts other roles' unreadable sessions.
 */
export const SESSIONS_SQL = `WITH s AS MATERIALIZED (
  SELECT x.* FROM (
    SELECT a.pid, a.datname AS database, a.usename AS user_name,
      a.application_name AS application,
      CASE WHEN a.client_addr IS NOT NULL THEN pg_catalog.host(a.client_addr)
        WHEN a.client_port = -1 THEN 'local' END AS client,
      a.backend_start, a.xact_start, a.query_start, a.state, a.wait_event_type, a.wait_event,
      extract(epoch FROM pg_catalog.clock_timestamp()
        - CASE WHEN a.state = 'active' THEN a.query_start ELSE a.state_change END)::float8
        AS duration_seconds,
      extract(epoch FROM pg_catalog.clock_timestamp() - a.xact_start)::float8 AS transaction_seconds,
      pg_catalog.left(a.query, ${SESSION_QUERY_CHARS}) AS query_text
    FROM pg_catalog.pg_stat_activity a
    WHERE a.backend_type = 'client backend'
      AND a.pid <> pg_catalog.pg_backend_pid()
      AND a.application_name IS DISTINCT FROM $3::text
      AND a.state IS DISTINCT FROM 'idle'
      AND ($2::boolean OR a.state NOT LIKE 'idle in transaction%')
  ) x
  WHERE coalesce(x.duration_seconds, 0) >= $1::float8
  ORDER BY x.duration_seconds DESC NULLS LAST, x.pid LIMIT ${SESSIONS_LIMIT + 1}
)
SELECT (SELECT coalesce(pg_catalog.json_agg(p ORDER BY p.duration_seconds DESC NULLS LAST, p.pid),
    '[]') FROM (
      SELECT s.*,
        CASE WHEN s.wait_event_type = 'Lock' THEN pg_catalog.pg_blocking_pids(s.pid) END AS blocked_by
      FROM s
    ) p) AS sessions,
  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_stat_activity h
    WHERE h.backend_type IS NULL AND h.usename IS NOT NULL) AS hidden`;

/** The version and the role's reach, read once per profile revision and connection. */
export const MONITOR_PROBE_SQL = `SELECT pg_catalog.current_setting('server_version_num') AS version_num,
  pg_catalog.pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS reads_all_stats`;

/** The section that isolates one statement: a failure rolls back to it and the sample goes on. */
export const SECTION_SAVEPOINT_SQL = 'SAVEPOINT monghoul_monitor_section';
export const SECTION_ROLLBACK_SQL = 'ROLLBACK TO SAVEPOINT monghoul_monitor_section';

/** The server header and the settings the cards show. */
export const SERVER_SQL = `SELECT pg_catalog.current_setting('server_version') AS version,
  pg_catalog.pg_postmaster_start_time() AS started_at,
  extract(epoch FROM pg_catalog.now() - pg_catalog.pg_postmaster_start_time()) AS uptime_seconds,
  pg_catalog.pg_is_in_recovery() AS in_recovery,
  pg_catalog.current_database() AS database,
  pg_catalog.pg_backend_pid() AS backend_pid,
  pg_catalog.current_setting('max_connections') AS max_connections,
  pg_catalog.current_setting('superuser_reserved_connections') AS reserved_connections,
  pg_catalog.current_setting('reserved_connections', true) AS role_reserved_connections,
  pg_catalog.pg_size_bytes(pg_catalog.current_setting('shared_buffers')) AS shared_buffers_bytes,
  pg_catalog.pg_size_bytes(pg_catalog.current_setting('work_mem')) AS work_mem_bytes,
  pg_catalog.pg_size_bytes(pg_catalog.current_setting('maintenance_work_mem')) AS maintenance_work_mem_bytes,
  pg_catalog.pg_size_bytes(pg_catalog.current_setting('effective_cache_size')) AS effective_cache_size_bytes,
  pg_catalog.pg_size_bytes(pg_catalog.current_setting('max_wal_size')) AS max_wal_size_bytes,
  pg_catalog.current_setting('autovacuum_freeze_max_age') AS autovacuum_freeze_max_age,
  pg_catalog.current_setting('track_io_timing') AS track_io_timing`;

/**
 * Sessions by state and lock waits. A wait starts at its ungranted lock's `waitstart`, which may be
 * NULL briefly. `pg_locks` is read only when someone waits; `pg_blocking_pids` runs for at most 20.
 */
export const ACTIVITY_SQL = `WITH waiting AS MATERIALIZED (
  SELECT w.pid, w.wait_event, w.datname FROM pg_catalog.pg_stat_activity w
  WHERE w.wait_event_type = 'Lock'
), waits AS MATERIALIZED (
  SELECT w.pid, w.wait_event, w.datname, s.waitstart FROM waiting w
  LEFT JOIN (
    SELECT l.pid, pg_catalog.min(l.waitstart) AS waitstart FROM pg_catalog.pg_locks l
    WHERE NOT l.granted AND EXISTS (SELECT 1 FROM waiting)
    GROUP BY l.pid
  ) s ON s.pid = w.pid
)
SELECT
  pg_catalog.count(*) FILTER (WHERE a.backend_type = 'client backend') AS sessions,
  pg_catalog.count(*) FILTER (WHERE a.backend_type IS NULL) AS hidden,
  pg_catalog.count(*) FILTER (WHERE a.backend_type = 'client backend' AND a.state = 'active'
    AND a.pid <> pg_catalog.pg_backend_pid()) AS active,
  pg_catalog.count(*) FILTER (WHERE a.backend_type = 'client backend' AND a.state = 'idle') AS idle,
  pg_catalog.count(*) FILTER (WHERE a.backend_type = 'client backend'
    AND a.state IN ('idle in transaction', 'idle in transaction (aborted)')) AS idle_in_transaction,
  pg_catalog.max(extract(epoch FROM pg_catalog.now() - a.xact_start)) FILTER (
    WHERE a.backend_type = 'client backend' AND a.pid <> pg_catalog.pg_backend_pid()
  ) AS longest_transaction_seconds,
  pg_catalog.max(extract(epoch FROM pg_catalog.now() - a.query_start)) FILTER (
    WHERE a.backend_type = 'client backend' AND a.state = 'active'
      AND a.pid <> pg_catalog.pg_backend_pid()
  ) AS longest_query_seconds,
  pg_catalog.max(extract(epoch FROM pg_catalog.now() - a.state_change)) FILTER (
    WHERE a.backend_type = 'client backend'
      AND a.state IN ('idle in transaction', 'idle in transaction (aborted)')
  ) AS longest_idle_in_transaction_seconds,
  pg_catalog.count(*) FILTER (WHERE a.wait_event_type = 'Lock') AS waiting,
  (SELECT pg_catalog.max(extract(epoch FROM pg_catalog.clock_timestamp() - x.waitstart))
    FROM waits x) AS longest_wait_seconds,
  (SELECT coalesce(pg_catalog.json_agg(b), '[]') FROM (
    SELECT x.pid, pg_catalog.pg_blocking_pids(x.pid) AS blocked_by,
      extract(epoch FROM pg_catalog.clock_timestamp() - x.waitstart)::float8 AS wait_seconds,
      x.wait_event, x.datname AS database
    FROM waits x ORDER BY x.waitstart NULLS LAST, x.pid LIMIT 20
  ) b) AS blocked
FROM pg_catalog.pg_stat_activity a`;

/** The counters of every database, summed, and the oldest transaction ID age (wraparound). */
export const DATABASE_SQL = `SELECT pg_catalog.sum(d.numbackends) AS backends,
  pg_catalog.sum(d.xact_commit) AS xact_commit, pg_catalog.sum(d.xact_rollback) AS xact_rollback,
  pg_catalog.sum(d.blks_read) AS blks_read, pg_catalog.sum(d.blks_hit) AS blks_hit,
  pg_catalog.sum(d.tup_returned) AS tup_returned, pg_catalog.sum(d.tup_fetched) AS tup_fetched,
  pg_catalog.sum(d.tup_inserted) AS tup_inserted, pg_catalog.sum(d.tup_updated) AS tup_updated,
  pg_catalog.sum(d.tup_deleted) AS tup_deleted, pg_catalog.sum(d.temp_files) AS temp_files,
  pg_catalog.sum(d.temp_bytes) AS temp_bytes, pg_catalog.sum(d.deadlocks) AS deadlocks,
  pg_catalog.sum(d.conflicts) AS conflicts, pg_catalog.min(d.stats_reset) AS stats_reset,
  (SELECT pg_catalog.max(pg_catalog.age(x.datfrozenxid)) FROM pg_catalog.pg_database x) AS oldest_xid_age
FROM pg_catalog.pg_stat_database d`;

/** 15 and 16 keep the checkpoint counters in `pg_stat_bgwriter`. */
const CHECKPOINT_BGWRITER_SQL = `SELECT b.checkpoints_timed AS timed, b.checkpoints_req AS requested,
  NULL::bigint AS done, b.checkpoint_write_time AS write_time_ms,
  b.checkpoint_sync_time AS sync_time_ms, b.buffers_checkpoint AS buffers_written,
  b.buffers_clean, b.maxwritten_clean, b.buffers_alloc, b.buffers_backend, b.stats_reset
FROM pg_catalog.pg_stat_bgwriter b`;

/** 17 moves them to `pg_stat_checkpointer`; 18 adds `num_done`. */
function checkpointerSql(done: boolean): string {
  return `SELECT c.num_timed AS timed, c.num_requested AS requested,
  ${done ? 'c.num_done' : 'NULL::bigint'} AS done, c.write_time AS write_time_ms,
  c.sync_time AS sync_time_ms, c.buffers_written,
  b.buffers_clean, b.maxwritten_clean, b.buffers_alloc, NULL::bigint AS buffers_backend, c.stats_reset
FROM pg_catalog.pg_stat_checkpointer c CROSS JOIN pg_catalog.pg_stat_bgwriter b`;
}

/** 18 moves the write and sync counters of `pg_stat_wal` to `pg_stat_io`. */
function walSql(writeColumns: boolean): string {
  const writes = writeColumns
    ? 'w.wal_write AS writes, w.wal_sync AS syncs, w.wal_write_time AS write_time_ms, w.wal_sync_time AS sync_time_ms'
    : 'NULL::bigint AS writes, NULL::bigint AS syncs, NULL::float8 AS write_time_ms, NULL::float8 AS sync_time_ms';
  return `SELECT w.wal_records AS records, w.wal_fpi AS fpi, w.wal_bytes AS bytes,
  w.wal_buffers_full AS buffers_full, ${writes}, w.stats_reset
FROM pg_catalog.pg_stat_wal w`;
}

/**
 * The replication of this server: on a primary each walsender, on a standby its WAL receiver, and
 * the replication slots. A walsender row the role cannot read has no `state`.
 */
export const REPLICATION_SQL = `SELECT pg_catalog.pg_is_in_recovery() AS in_recovery,
  (SELECT coalesce(pg_catalog.json_agg(r ORDER BY r.name), '[]') FROM (
    SELECT coalesce(s.application_name, '') AS name, s.client_addr::text AS address,
      s.state, s.sync_state,
      extract(epoch FROM s.write_lag)::float8 AS write_lag_seconds,
      extract(epoch FROM s.flush_lag)::float8 AS flush_lag_seconds,
      extract(epoch FROM s.replay_lag)::float8 AS replay_lag_seconds,
      CASE WHEN pg_catalog.pg_is_in_recovery() THEN NULL
        ELSE pg_catalog.pg_wal_lsn_diff(pg_catalog.pg_current_wal_lsn(), s.replay_lsn)::float8
      END AS replay_lag_bytes
    FROM pg_catalog.pg_stat_replication s
  ) r) AS senders,
  (SELECT pg_catalog.row_to_json(v) FROM (
    SELECT w.status, w.sender_host, w.sender_port,
      extract(epoch FROM pg_catalog.now() - w.last_msg_receipt_time)::float8 AS last_message_seconds
    FROM pg_catalog.pg_stat_wal_receiver w
  ) v) AS receiver,
  (SELECT coalesce(pg_catalog.json_agg(l ORDER BY l.name), '[]') FROM (
    SELECT p.slot_name AS name, p.slot_type AS type, p.active, p.wal_status,
      p.safe_wal_size::float8 AS safe_wal_bytes
    FROM pg_catalog.pg_replication_slots p
  ) l) AS slots,
  extract(epoch FROM pg_catalog.now() - pg_catalog.pg_last_xact_replay_timestamp()) AS replay_delay_seconds,
  CASE WHEN pg_catalog.pg_is_in_recovery() THEN pg_catalog.pg_wal_lsn_diff(
    pg_catalog.pg_last_wal_receive_lsn(), pg_catalog.pg_last_wal_replay_lsn())::float8
  END AS replay_backlog_bytes`;

/** Slow (60 s): each database's size where the role may connect, and its transaction ID age. */
export const DATABASE_SIZES_SQL = `SELECT d.datname AS name,
  CASE WHEN pg_catalog.has_database_privilege(d.oid, 'CONNECT')
    THEN pg_catalog.pg_database_size(d.oid) END AS bytes,
  pg_catalog.age(d.datfrozenxid) AS xid_age
FROM pg_catalog.pg_database d WHERE d.datallowconn ORDER BY d.datname LIMIT 200`;

/**
 * Slow (60 s): whether `pg_stat_statements` is ready in the profile's database. The preload list
 * is visible only to a role with `pg_read_all_settings`; for another role it reads NULL.
 */
export const STATEMENTS_PROBE_SQL = `SELECT e.extversion AS version, n.nspname AS schema,
  (SELECT s.setting FROM pg_catalog.pg_settings s WHERE s.name = 'shared_preload_libraries') AS preload
FROM (SELECT 1) one
LEFT JOIN pg_catalog.pg_extension e ON e.extname = 'pg_stat_statements'
LEFT JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace`;

/**
 * Slow (60 s): fails without the preload (55000) or the grant (42501). `showtext` false reads no
 * text.
 */
export function statementsReadySql(schema: string): string {
  return `SELECT 1 AS ready FROM ${quoteIdentifier(schema)}.pg_stat_statements(false::boolean) LIMIT 1`;
}

/**
 * Slow (30 s), on the picked database: the totals of its user tables and the 20 tables with the
 * most dead rows.
 */
export const TABLES_SQL = `SELECT pg_catalog.count(*) AS tables,
  pg_catalog.sum(u.seq_scan) AS seq_scans, pg_catalog.sum(u.idx_scan) AS index_scans,
  pg_catalog.sum(u.n_live_tup) AS live_rows, pg_catalog.sum(u.n_dead_tup) AS dead_rows,
  (SELECT coalesce(pg_catalog.json_agg(t), '[]') FROM (
    SELECT x.schemaname AS schema, x.relname AS name, x.seq_scan, x.seq_tup_read, x.idx_scan,
      x.n_live_tup AS live_rows, x.n_dead_tup AS dead_rows,
      x.n_mod_since_analyze AS modified_since_analyze,
      greatest(x.last_vacuum, x.last_autovacuum) AS last_vacuum,
      greatest(x.last_analyze, x.last_autoanalyze) AS last_analyze
    FROM pg_catalog.pg_stat_user_tables x
    ORDER BY x.n_dead_tup DESC, x.seq_tup_read DESC, x.schemaname, x.relname LIMIT 20
  ) t) AS top
FROM pg_catalog.pg_stat_user_tables u`;

/** The databases the table statistics can read, for the picker. */
export const MONITOR_DATABASES_SQL = `SELECT d.datname AS name FROM pg_catalog.pg_database d
WHERE d.datallowconn AND NOT d.datistemplate
  AND pg_catalog.has_database_privilege(d.oid, 'CONNECT')
ORDER BY d.datname LIMIT 500`;

/** The statements of one major version. */
export interface MonitorSqlProfile {
  /** The major the statements were written for: 15, 16, 17 or 18. */
  major: number;
  checkpoint: string;
  wal: string;
}

const PROFILES: readonly MonitorSqlProfile[] = [
  { major: 15, checkpoint: CHECKPOINT_BGWRITER_SQL, wal: walSql(true) },
  { major: 16, checkpoint: CHECKPOINT_BGWRITER_SQL, wal: walSql(true) },
  { major: 17, checkpoint: checkpointerSql(false), wal: walSql(true) },
  { major: 18, checkpoint: checkpointerSql(true), wal: walSql(false) }
];

/**
 * The statements for `server_version_num`. A major older than 15 takes the 15 profile, and one
 * newer than 18 the 18 profile.
 */
export function monitorSqlProfile(versionNum: number): MonitorSqlProfile {
  const major = Math.floor(versionNum / 10_000);
  const newest = PROFILES[PROFILES.length - 1] as MonitorSqlProfile;
  if (major > newest.major) return newest;
  return PROFILES.find((profile) => profile.major === major) ?? (PROFILES[0] as MonitorSqlProfile);
}

/** Every statement the monitor can send, for the read-only guard test. */
export function everyMonitorSql(): string[] {
  return [
    MONITOR_SESSION_LIMITS_SQL,
    MONITOR_PROBE_SQL,
    SECTION_SAVEPOINT_SQL,
    SECTION_ROLLBACK_SQL,
    SERVER_SQL,
    ACTIVITY_SQL,
    DATABASE_SQL,
    REPLICATION_SQL,
    DATABASE_SIZES_SQL,
    STATEMENTS_PROBE_SQL,
    statementsReadySql('public'),
    TABLES_SQL,
    MONITOR_DATABASES_SQL,
    SESSIONS_SQL,
    ...PROFILES.flatMap((profile) => [profile.checkpoint, profile.wal])
  ];
}
