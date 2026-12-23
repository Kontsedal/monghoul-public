/**
 * The ClickHouse Cluster Monitor's rows and settings: each
 * answer row as a wire section, the words of a section the user may not read, and the settings
 * of a monitor request.
 */
import type {
  ClickhouseDisk,
  ClickhouseLoggedQuery,
  ClickhouseMerge,
  ClickhouseMonitorSettings,
  ClickhouseMutation,
  ClickhouseNode,
  ClickhouseProcess,
  ClickhouseReplicaTable,
  ClickhouseTableParts,
  MonitorStatementsSort,
  MonitorUnavailable
} from '@shared/providers/monitor/monitorWire';
import type { ClickhouseLease } from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import type { ClickhouseToken } from '../client/clickhouseRows';
import type { QueryLogSort } from './clickhouseMonitorSql';

const lenient = new TextDecoder('utf-8', { ignoreBOM: true });

/** One answer's rows by column name. */
export type Row = Record<string, string | null>;

/** A value of a monitor row: its text, or null. */
export function tokenText(token: ClickhouseToken): string | null {
  switch (token.t) {
    case 'null':
      return null;
    case 'bool':
      return token.value ? 'true' : 'false';
    case 'bytes':
      return lenient.decode(token.bytes);
    default:
      return token.text;
  }
}

/** The table a section reads, for its hint when the user may not read it. */
const SECTION_TABLES: Record<string, string> = {
  metrics: 'system.metrics',
  events: 'system.events',
  asyncMetrics: 'system.asynchronous_metrics',
  facts: 'system.one',
  cluster: 'system.clusters',
  settings: 'system.server_settings and system.merge_tree_settings',
  disks: 'system.disks',
  parts: 'system.parts',
  replicas: 'system.replicas',
  merges: 'system.merges and system.mutations',
  queryLog: 'system.query_log'
};

const CH_TIMEOUT_HINT = 'The read took longer than its time limit.';

/** Why a section is missing after `error`, in words the user can act on. */
export function chUnavailableOf(section: string, error: unknown): MonitorUnavailable {
  const code = error instanceof ClickhouseServerError ? error.code : null;
  const table = SECTION_TABLES[section] ?? 'this system table';
  if (code === CLICKHOUSE_CODES.ACCESS_DENIED) {
    return {
      section,
      reason: 'privilege',
      hint: `The connected user may not read ${table}. Grant it SELECT on ${table}.`
    };
  }
  if (code === CLICKHOUSE_CODES.UNKNOWN_TABLE || code === 47 || code === 16) {
    return {
      section,
      reason: 'version',
      hint: 'This ClickHouse version has no such table or column.'
    };
  }
  if (code === CLICKHOUSE_CODES.TIMEOUT_EXCEEDED) {
    return { section, reason: 'failed', hint: CH_TIMEOUT_HINT };
  }
  const text = error instanceof Error ? error.message.slice(0, 200) : undefined;
  return text ? { section, reason: 'failed', hint: text } : { section, reason: 'failed' };
}

/** The rows a monitor read may answer; the tick's 33 a replica fit 1500 replicas. */
const MONITOR_RESULT_ROWS = 50_000;

/**
 * The settings of a monitor request: none for `readonly = 1`. Any other user
 * sends a 3-second limit, a row limit, `log_queries = 0`, and the end of the query when the
 * request closes. A read of every replica skips a replica that does not answer, and gives up on
 * its connection after 300 ms and one try, so one replica that is down does not hold the read
 * past its limit.
 */
export function monitorSettings(
  lease: Pick<ClickhouseLease, 'userReadonly' | 'settings'>,
  cluster: boolean
): Record<string, string | number> {
  if (lease.userReadonly === 1) return {};
  return {
    ...lease.settings,
    max_execution_time: 3,
    timeout_overflow_mode: 'throw',
    max_result_rows: MONITOR_RESULT_ROWS,
    result_overflow_mode: 'throw',
    log_queries: 0,
    cancel_http_readonly_queries_on_client_close: 1,
    ...(cluster
      ? {
          skip_unavailable_shards: 1,
          connect_timeout_with_failover_ms: 300,
          connections_with_failover_max_tries: 1
        }
      : {})
  };
}

/**
 * Whether `a` and `b` name one host: `system.clusters` holds the address the cluster names, and
 * `hostName()` the machine's name, so a short name and its full name are one host.
 */
export function sameHost(a: string, b: string): boolean {
  if (a === b) return true;
  return a.split('.')[0]?.toLowerCase() === b.split('.')[0]?.toLowerCase();
}

/** A replica did not answer a read of every replica, so the read went to the connected one. */
export function clusterDownHint(cluster: string): string {
  return `A replica of the cluster ${cluster} did not answer in time, so this read shows the connected replica only. The monitor reads every replica again in 30 seconds.`;
}

/** Kill reached another replica than the one the query runs on. */
export function elsewhereKillText(queryHost: string | null, reached: string | null): string {
  const runs = queryHost
    ? `The query runs on replica ${queryHost}.`
    : 'The query runs on another replica.';
  const at = reached
    ? ` This connection reached ${reached},`
    : ' This connection reached another replica,';
  return `${runs}${at} so Kill cannot reach the query.`;
}

const num = (value: string | null | undefined): number => {
  const parsed = value === null || value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const numOrNull = (value: string | null | undefined): number | null => {
  const parsed = value === null || value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
export const text = (value: string | null | undefined): string => value ?? '';
const flag = (value: string | null | undefined): boolean => value === '1' || value === 'true';

/** ClickHouse's `DateTime` text as an ISO time, read in UTC; a text it does not read stays. */
function isoOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

/** The query log is off on the server: the step to turn it on. Monghoul never turns it on. */
export const QUERY_LOG_OFF_HINT =
  'The server keeps no query log. Turn on the query_log section of the server configuration and log_queries for its users. Monghoul does not change these settings.';

/** The query log mode's order, from the shared sort. */
export function queryLogSortOf(sort: MonitorStatementsSort): QueryLogSort {
  if (sort === 'readRows' || sort === 'rows') return 'readRows';
  if (sort === 'memory') return 'memory';
  return 'duration';
}

/** The tick's rows as one node per replica. */
export function nodesOf(rows: readonly Row[]): ClickhouseNode[] {
  const nodes = new Map<string, ClickhouseNode>();
  for (const row of rows) {
    const host = text(row['host']);
    let node = nodes.get(host);
    if (!node) {
      node = {
        host,
        version: null,
        uptimeSeconds: null,
        metrics: {},
        events: {},
        asyncMetrics: {}
      };
      nodes.set(host, node);
    }
    const name = text(row['name']);
    const value = num(row['value']);
    switch (row['kind']) {
      case 'metric':
        node.metrics[name] = value;
        break;
      case 'event':
        node.events[name] = value;
        break;
      case 'async':
        node.asyncMetrics[name] = value;
        break;
      case 'fact':
        node.version = row['text'] ?? null;
        node.uptimeSeconds = value;
        break;
    }
  }
  return [...nodes.values()].sort((a, b) => a.host.localeCompare(b.host));
}

export function settingsOf(rows: readonly Row[]): ClickhouseMonitorSettings {
  const value = (name: string) => numOrNull(rows.find((row) => row['name'] === name)?.['value']);
  return {
    maxConnections: value('max_connections'),
    maxServerMemoryUsage: value('max_server_memory_usage'),
    partsToDelayInsert: value('parts_to_delay_insert'),
    partsToThrowInsert: value('parts_to_throw_insert')
  };
}

export const diskOf = (row: Row): ClickhouseDisk => ({
  host: text(row['host']),
  name: text(row['name']),
  path: text(row['path']),
  freeBytes: num(row['free_space']),
  totalBytes: num(row['total_space'])
});

export const partsOf = (row: Row): ClickhouseTableParts => ({
  host: text(row['host']),
  database: text(row['database']),
  table: text(row['table']),
  parts: num(row['parts']),
  maxPartsInPartition: num(row['max_in_partition']),
  rows: num(row['rows']),
  bytes: num(row['bytes'])
});

export const replicaOf = (row: Row): ClickhouseReplicaTable => ({
  host: text(row['host']),
  database: text(row['database']),
  table: text(row['table']),
  isReadonly: flag(row['is_readonly']),
  absoluteDelaySeconds: num(row['absolute_delay']),
  queueSize: num(row['queue_size']),
  insertsInQueue: num(row['inserts_in_queue'])
});

export const mergeOf = (row: Row): ClickhouseMerge => ({
  host: text(row['host']),
  database: text(row['database']),
  table: text(row['table']),
  elapsedSeconds: num(row['elapsed']),
  progress: num(row['progress']),
  isMutation: flag(row['is_mutation'])
});

export const mutationOf = (row: Row): ClickhouseMutation => ({
  host: text(row['host']),
  database: text(row['database']),
  table: text(row['table']),
  mutationId: text(row['mutation_id']),
  partsToDo: num(row['parts_to_do']),
  latestFailReason: row['latest_fail_reason'] ?? null,
  createTime: isoOf(row['created_at'])
});

export function processOf(row: Row): ClickhouseProcess {
  return {
    host: text(row['host']),
    queryId: text(row['query_id']),
    user: row['user'] ?? null,
    database: row['current_database'] ?? null,
    kind: row['query_kind'] || null,
    elapsedSeconds: num(row['elapsed']),
    readRows: num(row['read_rows']),
    readBytes: num(row['read_bytes']),
    memoryBytes: num(row['memory_usage']),
    address: row['address'] ?? null,
    isCancelled: flag(row['is_cancelled']),
    query: row['query_text'] ?? null
  };
}

export function loggedQueryOf(row: Row): ClickhouseLoggedQuery {
  return {
    host: text(row['host']),
    queryId: text(row['query_id']),
    type: text(row['log_type']),
    eventTime: isoOf(row['logged_at']),
    durationMs: num(row['query_duration_ms']),
    user: row['user'] ?? null,
    database: row['current_database'] ?? null,
    readRows: num(row['read_rows']),
    readBytes: num(row['read_bytes']),
    resultRows: num(row['result_rows']),
    memoryBytes: num(row['memory_usage']),
    exceptionCode: numOrNull(row['exception_code']),
    exception: row['exception'] ?? null,
    query: row['query_text'] ?? null
  };
}

/**
 * A query log row's key for its text: one run of one query on one replica. The time is in
 * microseconds: a query ID that runs twice in one second has two keys.
 */
export function loggedKeyOf(row: Row): string {
  return `${text(row['host'])}|${text(row['query_id'])}|${text(row['log_type'])}|${text(row['logged_at_us'])}`;
}
