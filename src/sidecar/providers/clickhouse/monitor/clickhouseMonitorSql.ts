/**
 * The ClickHouse Cluster Monitor's SQL: SELECTs of `system` tables only. With a cluster, each table
 * is read through `clusterAllReplicas('<cluster>', system.<table>)` (never `ON CLUSTER`), with
 * `hostName()` naming the replica; the cluster name comes from `system.clusters` as a quoted
 * string. A tick is one `UNION ALL` request (`sampleSql`); on failure `samplePartSql` reads each
 * part alone, so one unreadable table never fails the sample.
 */

/** The `query_id` prefix of every monitor request: the Live list and the query log leave it out. */
export const MONITOR_QUERY_ID_PREFIX = 'monghoul-monitor-';

/** The most processes the Live list reads. One more row says the list was cut. */
export const PROCESSES_LIMIT = 500;

/** The most entries the query log mode reads. */
export const QUERY_LOG_LIMIT = 200;

/** The longest query text a row carries. */
const QUERY_TEXT_CHARS = 4000;

/** The longest error text a query log row carries. */
const EXCEPTION_TEXT_CHARS = 1000;

/** The gauges of `system.metrics` the monitor reads. */
const METRIC_NAMES = [
  'Query',
  'TCPConnection',
  'HTTPConnection',
  'InterserverConnection',
  'MySQLConnection',
  'PostgreSQLConnection',
  'Merge',
  'PartMutation',
  'BackgroundMergesAndMutationsPoolTask',
  'MemoryTracking',
  'DelayedInserts'
] as const;

/** The counters of `system.events` the monitor reads. A counter that is zero is not listed. */
const EVENT_NAMES = [
  'Query',
  'SelectQuery',
  'InsertQuery',
  'FailedQuery',
  'FailedSelectQuery',
  'FailedInsertQuery',
  'SelectedRows',
  'SelectedBytes',
  'InsertedRows',
  'InsertedBytes',
  'NetworkReceiveBytes',
  'NetworkSendBytes',
  'DelayedInserts',
  'RejectedInserts',
  'MergedRows'
] as const;

/** The values of `system.asynchronous_metrics` the monitor reads. */
const ASYNC_METRIC_NAMES = [
  'MemoryResident',
  'OSMemoryTotal',
  'MaxPartCountForPartition',
  'ReplicasMaxAbsoluteDelay',
  'ReplicasMaxQueueSize',
  'NumberOfTables'
] as const;

/** A text as a ClickHouse string literal. */
export function quoteString(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** `system.<table>`, of every replica of `cluster` when there is one. */
function systemTable(table: string, cluster: string | null): string {
  return cluster === null
    ? `system.${table}`
    : `clusterAllReplicas(${quoteString(cluster)}, system.${table})`;
}

const names = (list: readonly string[]) => list.map(quoteString).join(', ');

/** The parts of the tick, each a SELECT of (host, kind, name, value, text). */
export type SamplePart = 'metrics' | 'events' | 'asyncMetrics' | 'facts';

export const SAMPLE_PARTS: readonly SamplePart[] = ['metrics', 'events', 'asyncMetrics', 'facts'];

/** One part of the tick. */
export function samplePartSql(part: SamplePart, cluster: string | null): string {
  switch (part) {
    case 'metrics':
      return `SELECT hostName() AS host, 'metric' AS kind, metric AS name, toFloat64(value) AS value, '' AS text
FROM ${systemTable('metrics', cluster)} WHERE metric IN (${names(METRIC_NAMES)})`;
    case 'events':
      return `SELECT hostName() AS host, 'event' AS kind, event AS name, toFloat64(value) AS value, '' AS text
FROM ${systemTable('events', cluster)} WHERE event IN (${names(EVENT_NAMES)})`;
    case 'asyncMetrics':
      return `SELECT hostName() AS host, 'async' AS kind, metric AS name, toFloat64(value) AS value, '' AS text
FROM ${systemTable('asynchronous_metrics', cluster)} WHERE metric IN (${names(ASYNC_METRIC_NAMES)})`;
    case 'facts':
      // Each replica's version and uptime. Every user may read `system.one`.
      return `SELECT hostName() AS host, 'fact' AS kind, 'version' AS name, toFloat64(uptime()) AS value, version() AS text
FROM ${systemTable('one', cluster)}`;
  }
}

/** The tick: the four parts as one request. */
export function sampleSql(
  cluster: string | null,
  parts: readonly SamplePart[] = SAMPLE_PARTS
): string {
  return parts.map((part) => samplePartSql(part, cluster)).join('\nUNION ALL\n');
}

/**
 * The cluster the monitor reads: one that holds the connected replica and more than
 * one replica, the largest first, then by name. A server's default config has a cluster of the
 * one local host, which is no cluster for the monitor.
 */
export const CLUSTER_SQL = `SELECT cluster, count() AS replicas, groupArray(host_name) AS hosts
FROM system.clusters
GROUP BY cluster HAVING countIf(is_local = 1) > 0 AND count() > 1
ORDER BY replicas DESC, cluster LIMIT 1`;

/**
 * Whether the user may read the cluster's replicas: `clusterAllReplicas` needs the grant
 * `READ ON REMOTE`, and the probe reads the connected replica only without it.
 */
export function clusterCheckSql(cluster: string): string {
  return `SELECT count() AS replicas FROM ${systemTable('one', cluster)}`;
}

/** The limits the cards compare against. */
export const SETTINGS_SQL = `SELECT 'server' AS kind, name, value FROM system.server_settings
WHERE name IN ('max_connections', 'max_server_memory_usage')
UNION ALL SELECT 'mergeTree', name, value FROM system.merge_tree_settings
WHERE name IN ('parts_to_delay_insert', 'parts_to_throw_insert')`;

/** Slow (60 s): each replica's disks. */
export function disksSql(cluster: string | null): string {
  return `SELECT hostName() AS host, name, path, free_space, total_space
FROM ${systemTable('disks', cluster)} ORDER BY host, name LIMIT 100`;
}

/** Slow (60 s): the 20 tables with the most active parts in one partition. */
export function partsSql(cluster: string | null): string {
  return `SELECT host, database, table, sum(c) AS parts, max(c) AS max_in_partition,
  sum(r) AS rows, sum(b) AS bytes
FROM (
  SELECT hostName() AS host, database, table, partition, count() AS c, sum(rows) AS r,
    sum(bytes_on_disk) AS b
  FROM ${systemTable('parts', cluster)} WHERE active
  GROUP BY host, database, table, partition
)
GROUP BY host, database, table ORDER BY max_in_partition DESC, parts DESC LIMIT 20`;
}

/** Slow (30 s): the 10 worst replicated tables. */
export function replicasSql(cluster: string | null): string {
  return `SELECT hostName() AS host, database, table, is_readonly, absolute_delay, queue_size,
  inserts_in_queue
FROM ${systemTable('replicas', cluster)}
ORDER BY is_readonly DESC, absolute_delay DESC, queue_size DESC LIMIT 10`;
}

/** Slow (30 s): the merges that run now, the longest first. */
export function mergesSql(cluster: string | null): string {
  return `SELECT hostName() AS host, database, table, elapsed, progress, is_mutation
FROM ${systemTable('merges', cluster)} ORDER BY elapsed DESC LIMIT 20`;
}

/** Slow (30 s): the mutations that are not done, the oldest first. */
export function mutationsSql(cluster: string | null): string {
  return `SELECT hostName() AS host, database, table, mutation_id, parts_to_do,
  nullIf(latest_fail_reason, '') AS latest_fail_reason, toString(create_time) AS created_at
FROM ${systemTable('mutations', cluster)} WHERE is_done = 0 ORDER BY create_time LIMIT 20`;
}

/**
 * The Live list: the queries that run now, the longest first. It leaves out the
 * monitor's own requests and their parts on other replicas, and every secondary query of a
 * distributed one: a row is a query a client sent. `{min:Float64}` is the minimum duration.
 */
export function processesSql(cluster: string | null): string {
  return `SELECT hostName() AS host, query_id, user, current_database, query_kind, elapsed,
  read_rows, read_bytes, memory_usage, toString(address) AS address, is_cancelled,
  left(query, ${QUERY_TEXT_CHARS}) AS query_text
FROM ${systemTable('processes', cluster)}
WHERE is_initial_query AND NOT startsWith(initial_query_id, ${quoteString(MONITOR_QUERY_ID_PREFIX)})
  AND elapsed >= {min:Float64}
ORDER BY elapsed DESC LIMIT ${PROCESSES_LIMIT + 1}`;
}

/** The orders the query log mode reads by. */
export type QueryLogSort = 'duration' | 'readRows' | 'memory';

const QUERY_LOG_ORDER: Record<QueryLogSort, string> = {
  duration: 'query_duration_ms',
  readRows: 'read_rows',
  memory: 'memory_usage'
};

/** The query log's window: the last hour, so a read stays small. */
const QUERY_LOG_WINDOW = `event_date >= toDate(now() - INTERVAL 1 HOUR)
  AND event_time >= now() - INTERVAL 1 HOUR
  AND type != 'QueryStart' AND is_initial_query
  AND NOT startsWith(initial_query_id, ${quoteString(MONITOR_QUERY_ID_PREFIX)})`;

/**
 * The query log mode: the finished and failed queries of the last hour, the first 200
 * by `sort`, with no monitor request and no secondary query of a distributed one. It reads no
 * text: `queryLogTextSql` reads the text of these 200 only.
 */
export function queryLogSql(cluster: string | null, sort: QueryLogSort): string {
  // The aliases differ from the columns: an alias stands for its column in WHERE too.
  return `SELECT hostName() AS host, query_id, toString(type) AS log_type,
  toString(event_time) AS logged_at, toString(event_time_microseconds) AS logged_at_us,
  query_duration_ms, user, current_database, read_rows,
  read_bytes, result_rows, memory_usage, nullIf(exception_code, 0) AS exception_code
FROM ${systemTable('query_log', cluster)}
WHERE ${QUERY_LOG_WINDOW}
ORDER BY ${QUERY_LOG_ORDER[sort]} DESC LIMIT ${QUERY_LOG_LIMIT + 1}`;
}

/**
 * The text and the error of the query log's rows whose IDs are `{ids:Array(String)}`. Each row
 * has its time in microseconds, so two runs of one query ID in one second keep their own texts.
 */
export function queryLogTextSql(cluster: string | null): string {
  return `SELECT hostName() AS host, query_id, toString(type) AS log_type,
  toString(event_time_microseconds) AS logged_at_us,
  nullIf(left(exception, ${EXCEPTION_TEXT_CHARS}), '') AS exception,
  left(query, ${QUERY_TEXT_CHARS}) AS query_text
FROM ${systemTable('query_log', cluster)}
WHERE ${QUERY_LOG_WINDOW} AND query_id IN {ids:Array(String)}`;
}

/**
 * Who runs a query, on which database, and the replica this request reached, before its Kill:
 * the write protection's target, and the replica a load balancer chose. It has
 * one row also when the query is not there.
 */
export const PROCESS_TARGET_SQL = `SELECT hostName() AS host,
  (SELECT count() FROM system.processes WHERE query_id = {id:String}) AS found,
  (SELECT any(current_database) FROM system.processes WHERE query_id = {id:String}) AS current_database,
  (SELECT any(initial_query_id) FROM system.processes WHERE query_id = {id:String}) AS initial_query_id`;

/** The Kill: its answer names the query it stopped, or has no row. */
export const KILL_SQL = 'KILL QUERY WHERE query_id = {id:String} ASYNC';

/** Every SELECT the monitor can send, for the read-only guard test. */
export function everyMonitorSelect(): string[] {
  const clusters = [null, "mon'08"] as const;
  return [
    CLUSTER_SQL,
    clusterCheckSql("mon'08"),
    SETTINGS_SQL,
    PROCESS_TARGET_SQL,
    ...clusters.flatMap((cluster) => [
      sampleSql(cluster),
      ...SAMPLE_PARTS.map((part) => samplePartSql(part, cluster)),
      disksSql(cluster),
      partsSql(cluster),
      replicasSql(cluster),
      mergesSql(cluster),
      mutationsSql(cluster),
      processesSql(cluster),
      queryLogSql(cluster, 'duration'),
      queryLogTextSql(cluster)
    ])
  ];
}
