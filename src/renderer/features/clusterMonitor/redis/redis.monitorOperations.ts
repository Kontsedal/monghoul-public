/**
 * The Redis Operations view: the clients of `CLIENT LIST` in the shared
 * operations table, Kill by id and address, and the slow log as the third mode.
 *
 * A Redis command runs in microseconds, so a client has no running time to show. Its "duration" is
 * the time it has waited in a blocking command (BLPOP, XREAD BLOCK, ...), and 0 for every other
 * client. So the default order puts the blocked first, History records the waits of a second or
 * more and nothing else, and the idle time is a field of its own.
 */
import type { MonitorOperations } from '@shared/providers/monitor/monitorWire';
import type { RedisClient } from '@shared/providers/monitor/monitorWireRedis';
import { formatBytes } from '../clusterMonitor.helpers';
import type { MonitorOperationsSpec } from '../monitorModel';
import { DURATION_FILTERS, type Operation } from '../slowQueries/slowQueries.helpers';
import { formatSessionDuration } from '../slowQueries/slowQueriesFormat';

export const RD_TRUNCATED_NOTICE = 'Showing 500 clients: the blocked first, then the longest idle.';

const isBlocked = (client: RedisClient) => client.flags?.includes('b') === true;

/** What a client is, from its flags: blocked, pub/sub, in MULTI, a replica, or a client. */
function kindOf(client: RedisClient): string {
  const flags = client.flags ?? '';
  if (flags.includes('b')) return 'blocked';
  if (flags.includes('P')) return 'pub/sub';
  if (flags.includes('x')) return 'multi';
  if (flags.includes('S')) return 'replica';
  return 'client';
}

export function toRdOperation(client: RedisClient): Operation {
  return {
    opid: client.id,
    type: kindOf(client),
    namespace: client.db === null ? '' : `db${client.db}`,
    durationSecs: isBlocked(client) ? Math.max(0, client.idleSeconds ?? 0) : 0,
    // A client that does not wait has no waiting time: a dash, not `0ms` and an empty bar.
    ...(isBlocked(client) ? {} : { durationUnknown: true as const }),
    durationMicros: 0,
    planSummary: '',
    // The last command's name only: CLIENT LIST holds no arguments, so no secret.
    commandShape: client.cmd ?? '',
    rawCommand: null,
    client: client.addr ?? '',
    appName: client.name ?? '',
    description: isBlocked(client)
      ? 'Waits in a blocking command; a queue consumer does this by design.'
      : '',
    waitingForLock: false,
    numYields: 0,
    fields: {
      addr: client.addr,
      name: client.name,
      user: client.user,
      cmd: client.cmd,
      idle: client.idleSeconds === null ? null : formatSessionDuration(client.idleSeconds),
      idleSeconds: client.idleSeconds,
      age: client.ageSeconds === null ? null : formatSessionDuration(client.ageSeconds),
      memory: client.memoryBytes === null ? null : formatBytes(client.memoryBytes),
      lib: client.lib,
      flags: client.flags
    }
  };
}

export function toRdList(answer: MonitorOperations): {
  operations: Operation[];
  notice: string | null;
} {
  if (answer.provider !== 'redis') return { operations: [], notice: null };
  return {
    operations: answer.clients.map(toRdOperation),
    notice: answer.unavailable?.hint ?? (answer.truncated ? RD_TRUNCATED_NOTICE : null)
  };
}

export const redisOperations: MonitorOperationsSpec = {
  modes: { live: 'Live', history: 'History', log: 'Slow log' },
  countNoun: { one: 'client', many: 'clients' },
  modesHelp:
    'Live: the connected clients, the blocked first.\nHistory: records the clients that waited in a blocking command for 1 second or more.\nSlow log: the commands slower than slowlog-log-slower-than, from SLOWLOG GET.',
  columns: [
    {
      key: 'target',
      label: 'Database',
      sortKey: 'namespace',
      tip: 'The database the client selected. Click it to filter.'
    },
    {
      key: 'duration',
      label: 'Waiting',
      sortKey: 'duration',
      tip: 'How long a blocked client has waited in BLPOP, XREAD BLOCK or a similar command. Other clients show none.',
      width: '160px'
    },
    {
      key: 'field:name',
      label: 'Name',
      sortKey: 'field:name',
      tip: 'The name the client gave itself with CLIENT SETNAME.',
      width: '20%'
    },
    {
      key: 'field:idle',
      label: 'Idle',
      sortKey: 'field:idleSeconds',
      tip: 'The time since the client sent its last command.',
      width: '88px'
    }
  ],
  liveDurations: DURATION_FILTERS,
  logDurations: [],
  kill: {
    verb: 'Kill',
    confirm: 'Confirm?',
    title: 'Click to disconnect the client (requires second click to confirm)',
    confirmTitle: 'Click again to disconnect the client',
    label: (id) => `Kill client ${id}`,
    confirmLabel: (id) => `Confirm the kill of client ${id}`
  },
  detail: {
    idLabel: 'Client ID',
    typeLabel: 'Kind',
    targetLabel: 'Database',
    language: 'sql',
    // The address and the name are the row's `client` and `appName` chips.
    clientLabel: 'Address',
    appLabel: 'Name',
    fields: [
      { field: 'user', label: 'User' },
      { field: 'idle', label: 'Idle' },
      { field: 'age', label: 'Connected for' },
      { field: 'memory', label: 'Memory' },
      { field: 'lib', label: 'Library' },
      { field: 'flags', label: 'Flags' }
    ]
  },
  sessions: {
    toList: toRdList,
    killAction: 'kill',
    noun: 'Client',
    // The id AND the address the list showed: a reused id with another address is not killed.
    signal: (row, action) =>
      action === 'kill' && typeof row.opid === 'string' && typeof row.fields?.['addr'] === 'string'
        ? { clientId: row.opid, addr: row.fields['addr'], action: 'kill' }
        : null
  },
  formatDuration: formatSessionDuration,
  preview: true,
  summary: {
    live: 'Clients',
    history: 'Recorded',
    title: 'The clients connected now'
  },
  queryLog: {
    help: 'Slow log: the commands slower than slowlog-log-slower-than, the newest 128 that SLOWLOG GET keeps. Monghoul never resets it. The list reads again every 10 seconds at most.',
    columns: [
      {
        key: 'duration',
        label: 'Duration',
        tip: 'How long the command ran. The slowest are first.'
      }
    ],
    detail: {
      hostLabel: 'Client',
      idLabel: 'Entry',
      userLabel: 'Client name',
      timeLabel: 'Ran',
      numbers: false,
      language: 'plaintext'
    },
    words: { title: 'Slow log', text: 'Command', one: 'command', many: 'commands' }
  }
};
