/**
 * The pure parts of a run's profile from `system.query_log`: the statements,
 * the row as a `ClickhouseQueryLogProfile`, and an error as a state. The reads themselves are
 * `clickhouseRunInsights.ts`.
 *
 * The SELECT names only the columns the server's log has, from `DESCRIBE TABLE`: 26.3 and 26.8
 * have no `used_data_skipping_indices`, `used_join_algorithms` or `used_projections`, and keep the
 * used projections in `projections`. Each statement is a read, and the reads send `readonly = 2`.
 */
import {
  CLICKHOUSE_PROFILE_EVENTS,
  type ClickhouseProfileEvent,
  type ClickhouseQueryLogProfile,
  type ClickhouseQueryLogProfileState
} from '@shared/providers/clickhouse/clickhouseQueryLog';
import { arrayParameter } from '../catalog/clickhouseCatalogSql';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';

/** The columns of the server's log, by name, with their types. */
export const QUERY_LOG_DESCRIBE_SQL = 'DESCRIBE TABLE system.query_log';

/** The longest part of a run's error the profile keeps. */
const PROFILE_EXCEPTION_CHARS = 2000;

export const QUERY_LOG_NO_ACCESS_TEXT =
  'The connected user may not read system.query_log. Grant it SELECT on system.query_log to see the profile of a run.';
export const QUERY_LOG_UNAVAILABLE_TEXT =
  'The server keeps no query log, or has not written it yet. Turn on the query_log section of the server configuration and log_queries for its users.';
export const QUERY_LOG_COLUMNS_TEXT =
  'The query log of this server has no column the profile needs.';
export const QUERY_LOG_PENDING_TEXT =
  'The server has not written this run to system.query_log yet. It writes the log every 7.5 seconds by default. On a cluster, the row is on the server that ran the query, and this connection can reach another one.';
export const DISTRIBUTED_NOTE =
  'The run read other servers through a Distributed table or a remote table function. Its events count the work of this server only.';
export const SECONDARY_NOTE =
  'This row is a part of a distributed query that another server started.';

/** The counts each profile has, by column. */
const COUNTS = {
  query_duration_ms: 'queryDurationMs',
  read_rows: 'readRows',
  read_bytes: 'readBytes',
  result_rows: 'resultRows',
  result_bytes: 'resultBytes',
  written_rows: 'writtenRows',
  written_bytes: 'writtenBytes',
  memory_usage: 'memoryUsage'
} as const;

/** The columns the read needs; a log without one of them is `unavailable`. */
const NEEDED = ['type', 'query_id', 'event_date', 'event_time', 'exception_code', 'exception'];

/** The columns the read takes when the log has them. */
const OPTIONAL = [
  'is_initial_query',
  'hostname',
  'peak_threads_usage',
  'used_data_skipping_indices',
  'used_join_algorithms',
  'used_projections',
  'projections',
  'used_storages',
  'used_table_functions'
];

/** The table functions that read other servers. */
const REMOTE_FUNCTIONS = new Set(['remote', 'remoteSecure', 'cluster', 'clusterAllReplicas']);

/** The columns of a `DESCRIBE TABLE` answer's rows: name, then type. */
export function queryLogColumnsOf(rows: readonly unknown[][]): Map<string, string> {
  const columns = new Map<string, string>();
  for (const row of rows) {
    if (typeof row[0] === 'string') columns.set(row[0], typeof row[1] === 'string' ? row[1] : '');
  }
  return columns;
}

/**
 * The SELECT of a run's row in the log, with the columns the log has, or null when it lacks one
 * the read needs. Its parameters are `{id:String}` and `{since:Date}`. The newest row wins.
 */
export function queryLogProfileSql(columns: ReadonlyMap<string, string>): string | null {
  const needed = [...NEEDED, ...Object.keys(COUNTS)];
  if (!needed.every((name) => columns.has(name))) return null;
  const events = columns.get('ProfileEvents')?.startsWith('Map(')
    ? [
        `mapFilter((name, value) -> has(${arrayParameter(CLICKHOUSE_PROFILE_EVENTS)}, name), ProfileEvents) AS profile_events`
      ]
    : [];
  const select = [
    'toString(type) AS log_type',
    'query_id',
    ...Object.keys(COUNTS),
    'exception_code',
    `left(exception, ${PROFILE_EXCEPTION_CHARS}) AS exception_text`,
    ...OPTIONAL.filter((name) => columns.has(name)),
    ...events
  ];
  return `SELECT ${select.join(', ')}
FROM system.query_log
WHERE event_date >= {since:Date} AND query_id = {id:String}
  AND type IN ('QueryFinish', 'ExceptionWhileProcessing')
ORDER BY event_time DESC
LIMIT 1`;
}

/** A number of the log: JSON's, or the text a user with `readonly = 1` gets for a UInt64. */
function countOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return undefined;
}

const textsOf = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined;

/**
 * The profile of one log row, by column name: the values as the JSON of the answer gives them.
 * Null for a row that is not a run's end or lacks a count.
 */
export function queryLogProfileOf(
  row: Readonly<Record<string, unknown>>
): ClickhouseQueryLogProfile | null {
  const type = row['log_type'];
  if (type !== 'QueryFinish' && type !== 'ExceptionWhileProcessing') return null;
  const counts: Partial<Record<(typeof COUNTS)[keyof typeof COUNTS], number>> = {};
  for (const [column, key] of Object.entries(COUNTS)) {
    const value = countOf(row[column]);
    if (value === undefined) return null;
    counts[key as (typeof COUNTS)[keyof typeof COUNTS]] = value;
  }
  const events: ClickhouseQueryLogProfile['events'] = {};
  const rawEvents = row['profile_events'];
  if (rawEvents && typeof rawEvents === 'object' && !Array.isArray(rawEvents)) {
    for (const name of CLICKHOUSE_PROFILE_EVENTS) {
      const value = countOf((rawEvents as Record<string, unknown>)[name]);
      if (value !== undefined) events[name as ClickhouseProfileEvent] = value;
    }
  }
  const storages = textsOf(row['used_storages']) ?? [];
  const functions = textsOf(row['used_table_functions']) ?? [];
  const distributed =
    storages.includes('Distributed') || functions.some((name) => REMOTE_FUNCTIONS.has(name));
  const notes: string[] = [];
  if (distributed) notes.push(DISTRIBUTED_NOTE);
  if (countOf(row['is_initial_query']) === 0 || row['is_initial_query'] === false) {
    notes.push(SECONDARY_NOTE);
  }
  const profile: ClickhouseQueryLogProfile = {
    queryId: typeof row['query_id'] === 'string' ? row['query_id'] : '',
    outcome: type === 'QueryFinish' ? 'finished' : 'exception',
    ...(counts as Required<typeof counts>),
    events,
    distributed,
    notes
  };
  if (type === 'ExceptionWhileProcessing') {
    profile.exception = {
      code: countOf(row['exception_code']) ?? 0,
      message: typeof row['exception_text'] === 'string' ? row['exception_text'] : ''
    };
  }
  const threads = countOf(row['peak_threads_usage']);
  if (threads !== undefined) profile.peakThreadsUsage = threads;
  const lists = {
    usedDataSkippingIndices: textsOf(row['used_data_skipping_indices']),
    usedJoinAlgorithms: textsOf(row['used_join_algorithms']),
    usedProjections: textsOf(row['used_projections']) ?? textsOf(row['projections'])
  };
  for (const [key, value] of Object.entries(lists)) {
    if (value !== undefined) profile[key as keyof typeof lists] = value;
  }
  if (typeof row['hostname'] === 'string') profile.host = row['hostname'];
  return profile;
}

/** The state of a read that failed: no access, no log, or another failure. Never throws. */
export function queryLogStateOfError(
  error: unknown
): Exclude<ClickhouseQueryLogProfileState, { state: 'found' | 'pending' }> {
  const code = error instanceof ClickhouseServerError ? error.code : null;
  if (code === CLICKHOUSE_CODES.ACCESS_DENIED) {
    return { state: 'no-access', text: QUERY_LOG_NO_ACCESS_TEXT };
  }
  if (code === CLICKHOUSE_CODES.UNKNOWN_TABLE) {
    return { state: 'unavailable', text: QUERY_LOG_UNAVAILABLE_TEXT };
  }
  const message = error instanceof Error && error.message !== '' ? error.message : String(error);
  return { state: 'failed', text: message.slice(0, 500) };
}

/**
 * The first day the read looks at: the day before the run, so a server in another time zone
 * still finds it. A run with no readable time starts from the day before `now`.
 */
export function sinceDateOf(executedAt: string | undefined, now: number): string {
  const at = executedAt === undefined ? Number.NaN : Date.parse(executedAt);
  return new Date((Number.isFinite(at) ? at : now) - 86_400_000).toISOString().slice(0, 10);
}
