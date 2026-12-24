/**
 * The PostgreSQL Operations view: the words, columns and
 * switches of its Live and History modes, and its sessions as the rows the operations table reads.
 *
 * A row is a client session from `pg_stat_activity` that is not idle. Its duration is the time in
 * its state: the statement it runs, or the time it has been idle in a transaction. The query text
 * is shown as the server holds it, cut to 4000 characters, as MongoDB shows its command. The row
 * has a Cancel and the row menu a Terminate. The third mode
 * is Statements: pg_stat_statements, the first 200 statements by the sorted column.
 */

import type {
  MonitorOperations,
  PostgresqlOperations,
  PostgresqlSession
} from '@shared/providers/monitor/monitorWire';
import { formatSeconds } from '../clusterMonitor.helpers';
import type { MonitorOperationsSpec } from '../monitorModel';
import { DURATION_FILTERS, type Operation } from '../slowQueries/slowQueries.helpers';
import { formatSessionDuration } from '../slowQueries/slowQueriesFormat';

/** The notice above the Live list of a role that sees its own sessions only. */
export const OWN_SESSIONS_NOTICE =
  'Showing your own sessions only. Grant the connected role pg_monitor to see every session.';

/** The list had more than 500 sessions; the longest 500 are shown. */
export const TRUNCATED_NOTICE = 'Showing the 500 longest sessions.';

/** `Lock: relation`, the wait type alone, or `null` for a session that waits for nothing. */
function waitOf(session: PostgresqlSession): string | null {
  if (!session.waitEventType) return null;
  return session.waitEvent
    ? `${session.waitEventType}: ${session.waitEvent}`
    : session.waitEventType;
}

/**
 * The phase of a session's statement: it runs, or its transaction waits idle after it. A new
 * phase is a new History row.
 */
function phaseOf(session: PostgresqlSession): 'run' | 'idle' {
  return session.state?.startsWith('idle in transaction') ? 'idle' : 'run';
}

/**
 * One session as an operations row. `opid` is the pid, which the row shows; `key` adds the start
 * of its statement and its phase, so a pid that runs a new statement, or goes idle in its
 * transaction, is a new row in History.
 */
export function toOperation(session: PostgresqlSession): Operation {
  return {
    opid: session.pid,
    key: `${session.pid}@${session.queryStart ?? session.transactionStart ?? ''}:${phaseOf(session)}`,
    type: session.state ?? 'unknown',
    namespace: session.database ?? '',
    durationSecs: Math.max(0, session.durationSeconds ?? 0),
    ...(session.durationSeconds === null ? { durationUnknown: true as const } : {}),
    durationMicros: 0,
    planSummary: '',
    commandShape: session.query ?? '',
    rawCommand: null,
    client: session.client ?? '',
    appName: session.application ?? '',
    description: '',
    waitingForLock: session.waitEventType === 'Lock',
    numYields: 0,
    blockedBy: session.blockedBy,
    fields: {
      user: session.user,
      wait: waitOf(session),
      transaction:
        session.transactionSeconds === null ? null : formatSeconds(session.transactionSeconds),
      blockedBy: session.blockedBy.length > 0 ? session.blockedBy.join(', ') : null,
      // The pair that names the session for Cancel and Terminate.
      backendStart: session.backendStart
    }
  };
}

/** One `monitoring.operations` answer as the table's rows and the notice above them. */
export function toList(answer: MonitorOperations): {
  operations: Operation[];
  notice: string | null;
} {
  // Another engine's answer has no sessions: the tab's engine is fixed, so this is a guard.
  if (answer.provider !== 'postgresql') return { operations: [], notice: null };
  const wire: PostgresqlOperations = answer;
  const notices = [
    ...(wire.seesAllSessions ? [] : [OWN_SESSIONS_NOTICE]),
    ...(wire.truncated ? [TRUNCATED_NOTICE] : [])
  ];
  return {
    operations: wire.sessions.map(toOperation),
    notice: notices.length > 0 ? notices.join(' ') : null
  };
}

export const postgresqlOperations: MonitorOperationsSpec = {
  modes: { live: 'Live', history: 'History', log: 'Statements' },
  modesHelp:
    'Live: the sessions that run a statement now or are idle in a transaction. A session leaves the list when it goes idle.\nHistory: records the sessions that took longer than 1 second, kept after they end.',
  columns: [
    {
      key: 'target',
      label: 'Database',
      sortKey: 'namespace',
      tip: 'The database the session is connected to. Click it to filter.'
    },
    {
      key: 'duration',
      label: 'Duration',
      sortKey: 'duration',
      tip: 'How long the session has been in its state: running its statement, or idle in its transaction. Yellow = over 10s, Red = over 60s.',
      width: '26%'
    },
    {
      key: 'field:wait',
      label: 'Wait',
      sortKey: 'field:wait',
      tip: 'What the session waits for, as the wait event type and the wait event. Lock means another session holds what it needs.',
      width: '20%'
    },
    {
      key: 'blockedBy',
      label: 'Blocked by',
      sortKey: 'field:blockedBy',
      tip: 'The sessions that hold the lock this one waits for. Click one to open it.',
      width: '96px'
    }
  ],
  liveDurations: DURATION_FILTERS,
  logDurations: [],
  internal: {
    label: 'Idle in tx',
    titleWhenOn:
      'Showing the sessions idle in a transaction too: they hold their locks and keep vacuum from removing rows',
    titleWhenOff: 'Showing the sessions that run a statement only',
    ariaWhenOn: 'Toggle to hide the sessions idle in a transaction',
    ariaWhenOff: 'Toggle to show the sessions idle in a transaction'
  },
  blockedOnly: {
    label: 'Blocked',
    titleWhenOn: "Showing only the sessions that wait for another session's lock",
    titleWhenOff: 'Showing every session',
    ariaWhenOn: 'Toggle to show every session',
    ariaWhenOff: 'Toggle to show only the blocked sessions'
  },
  // Cancel is the row's two-click kill, on a running statement only.
  kill: {
    verb: 'Cancel',
    confirm: 'Confirm?',
    title: 'Click to cancel the running query (requires second click to confirm)',
    confirmTitle: 'Click again to cancel the query',
    label: (id) => `Cancel the query of session ${id}`,
    confirmLabel: (id) => `Confirm the cancel of session ${id}`,
    when: (op) => op.type === 'active'
  },
  // Terminate is in the row menu, with the destructive confirm.
  terminate: {
    label: 'Terminate session',
    menuLabel: (id) => `More actions for session ${id}`
  },
  actionWidth: '112px',
  detail: {
    idLabel: 'PID',
    typeLabel: 'State',
    targetLabel: 'Database',
    language: 'sql',
    fields: [
      { field: 'user', label: 'User' },
      { field: 'wait', label: 'Wait' },
      { field: 'transaction', label: 'Transaction' },
      { field: 'blockedBy', label: 'Blocked by' }
    ]
  },
  sessions: {
    toList,
    killAction: 'cancel',
    noun: 'Session',
    // The pair that names a session; a row that lost its start cannot be signalled.
    signal: (row, action) => {
      const backendStart = row.fields?.['backendStart'];
      if (typeof row.opid !== 'number' || typeof backendStart !== 'string' || action === 'kill') {
        return null;
      }
      return { pid: row.opid, backendStart, action };
    }
  },
  statements: {
    help: 'Statements: the statistics of pg_stat_statements since its last reset, for every database of the server. The server sends the first 200 statements by the sorted column. The list reads again every 10 seconds at most.',
    text: {
      label: 'Statement',
      tip: 'The statement with its constants as parameters. Click a row to read all of it.'
    },
    columns: [
      {
        key: 'calls',
        label: 'Calls',
        tip: 'How many times the statement ran.'
      },
      {
        key: 'totalTime',
        label: 'Total',
        tip: 'The time of all its runs together. The slowest statements are first.'
      },
      {
        key: 'meanTime',
        label: 'Mean',
        tip: 'The time of one run on average.'
      },
      {
        key: 'rows',
        label: 'Rows',
        tip: 'The rows all its runs returned or changed.'
      },
      {
        key: 'blocksRead',
        label: 'Read',
        tip: 'The shared blocks its runs read from outside the buffer cache. A high number means the data was not in memory.'
      }
    ]
  },
  formatDuration: formatSessionDuration,
  preview: true,
  summary: {
    live: 'Sessions',
    history: 'Recorded',
    title: 'Sessions that run a statement or are idle in a transaction'
  },
  lockWaitLabel: 'Blocked'
};
