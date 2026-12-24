/**
 * The ClickHouse Operations view: the words and
 * columns of its Live, History and Query log modes, and its queries as the rows the operations
 * table reads.
 *
 * A row is a query a client sent that runs now, on any replica of the cluster. Its ID is the
 * `query_id`, and its replica is a column. Kill (`KILL QUERY`) reaches the connected replica only,
 * so the button is on that replica's rows. The query text is shown as the server holds it, cut to
 * 4000 characters, and is never logged or sent.
 */
import type { ClickhouseProcess, MonitorOperations } from '@shared/providers/monitor/monitorWire';
import { formatBytes, formatNumber } from '../clusterMonitor.helpers';
import type { MonitorOperationsSpec } from '../monitorModel';
import { DURATION_FILTERS, type Operation } from '../slowQueries/slowQueries.helpers';
import { formatSessionDuration } from '../slowQueries/slowQueriesFormat';

/** The list had more than 500 queries; the longest 500 are shown. */
export const CH_TRUNCATED_NOTICE = 'Showing the 500 longest queries.';

/** One query as an operations row. */
export function toChOperation(process: ClickhouseProcess, hostName: string | null): Operation {
  return {
    opid: process.queryId,
    type: process.kind ?? 'Query',
    namespace: process.database ?? '',
    durationSecs: Math.max(0, process.elapsedSeconds),
    durationMicros: 0,
    planSummary: '',
    commandShape: process.query ?? '',
    rawCommand: null,
    client: process.address ?? '',
    appName: '',
    description: process.isCancelled ? 'A Kill was sent; the query ends at its next check.' : '',
    waitingForLock: false,
    numYields: 0,
    fields: {
      host: process.host,
      user: process.user,
      readRows: formatNumber(process.readRows),
      readBytes: formatBytes(process.readBytes),
      memory: formatBytes(process.memoryBytes),
      memoryBytes: process.memoryBytes,
      // Kill reaches the connected replica's queries only.
      local: hostName === null || process.host === hostName ? 'yes' : 'no'
    }
  };
}

/** One `monitoring.operations` answer as the table's rows and the notice above them. */
export function toChList(answer: MonitorOperations): {
  operations: Operation[];
  notice: string | null;
} {
  if (answer.provider !== 'clickhouse') return { operations: [], notice: null };
  return {
    operations: answer.processes.map((process) => toChOperation(process, answer.hostName)),
    notice: answer.truncated ? CH_TRUNCATED_NOTICE : null
  };
}

export const clickhouseOperations: MonitorOperationsSpec = {
  modes: { live: 'Live', history: 'History', log: 'Query log' },
  modesHelp:
    'Live: the queries that run now, on every replica of the cluster.\nHistory: records the queries that took longer than 1 second, kept after they end.',
  columns: [
    {
      key: 'target',
      label: 'Database',
      sortKey: 'namespace',
      tip: 'The current database of the query. Click it to filter.'
    },
    {
      key: 'duration',
      label: 'Duration',
      sortKey: 'duration',
      tip: 'How long the query has run. Yellow = over 10s, Red = over 60s.',
      width: '26%'
    },
    {
      key: 'field:host',
      label: 'Replica',
      sortKey: 'field:host',
      tip: 'The replica the query runs on. Kill reaches the connected replica only.',
      width: '22%'
    },
    {
      key: 'field:memory',
      label: 'Memory',
      sortKey: 'field:memoryBytes',
      tip: 'The memory the query uses now.',
      width: '88px'
    }
  ],
  liveDurations: DURATION_FILTERS,
  logDurations: [],
  kill: {
    verb: 'Kill',
    confirm: 'Confirm?',
    title: 'Click to kill the query (requires second click to confirm)',
    confirmTitle: 'Click again to kill the query',
    label: (id) => `Kill query ${id}`,
    confirmLabel: (id) => `Confirm the kill of query ${id}`,
    when: (op) => op.fields?.['local'] === 'yes'
  },
  detail: {
    idLabel: 'Query ID',
    typeLabel: 'Kind',
    targetLabel: 'Database',
    language: 'sql',
    fields: [
      { field: 'host', label: 'Replica' },
      { field: 'user', label: 'User' },
      { field: 'readRows', label: 'Rows read' },
      { field: 'readBytes', label: 'Bytes read' },
      { field: 'memory', label: 'Memory' }
    ]
  },
  sessions: {
    toList: toChList,
    killAction: 'kill',
    noun: 'Query',
    signal: (row, action) =>
      action === 'kill' && typeof row.opid === 'string' && row.opid !== ''
        ? {
            queryId: row.opid,
            action: 'kill',
            // The replica the list showed it on: the server says so when Kill reaches another.
            ...(typeof row.fields?.['host'] === 'string' ? { host: row.fields['host'] } : {})
          }
        : null
  },
  formatDuration: formatSessionDuration,
  preview: true,
  summary: {
    live: 'Queries',
    history: 'Recorded',
    title: 'Queries that run now on every replica'
  },
  queryLog: {
    help: 'Query log: the finished and failed queries of the last hour, from system.query_log of every replica. The server sends the first 200 by the sorted column. The list reads again every 10 seconds at most.',
    columns: [
      { key: 'duration', label: 'Duration', tip: 'How long the query ran. The slowest are first.' },
      { key: 'readRows', label: 'Rows read', tip: 'The rows the query read.' },
      { key: 'memory', label: 'Memory', tip: 'The most memory the query used.' }
    ]
  }
};
