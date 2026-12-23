/**
 * The Redis Cluster Monitor's cards, in the order of the column flow: Commands,
 * Memory, Hits and Misses and Clients lead; Keyspace, Network and Persistence follow; the members
 * card is the replication. A value the server did not send is a dash, never 0.
 */

import type { MonitorUnavailable } from '@shared/providers/monitor/monitorWire';
import {
  formatBytes,
  formatNumber,
  formatRate,
  formatSeconds,
  formatUptime,
  getSparkData,
  readKey,
  readOptional
} from '../clusterMonitor.helpers';
import type {
  MemberRowSpec,
  MembersCardSpec,
  MetricCardSpec,
  MetricItemSpec,
  MetricRowSpec,
  MonitorCardInput,
  MonitorCards,
  MonitorIcon,
  MonitorTotal
} from '../monitorModel';
import {
  hitRatio,
  RD_CLIENTS_CRITICAL,
  RD_CLIENTS_WARN,
  RD_MEMORY_CRITICAL,
  RD_MEMORY_WARN,
  type RedisMonitorModel,
  type RedisMonitorSections,
  rdRateSpark
} from './redis.monitorModel';

type Input = MonitorCardInput<RedisMonitorSections>;

/** INFO's `ok` and `err` as the card shows them; `null` when the server sent none. */
const statusText = (status: string | undefined): string | null =>
  status === undefined ? null : status === 'ok' ? 'OK' : status === 'err' ? 'Failed' : status;

const NOT_REPORTED = '—';
const KEYSPACE_ROWS = 8;

function hintOf(u: MonitorUnavailable): string {
  if (u.hint) return u.hint;
  if (u.reason === 'privilege') return 'The connected user cannot read this.';
  return 'The server did not answer this read. The next sample tries again.';
}

/** A card, or its "Not available" notice when INFO was refused. */
function card(
  key: string,
  tier: 'lead' | 'band',
  title: string,
  icon: MonitorIcon,
  tooltip: string,
  model: RedisMonitorModel,
  items: () => MetricItemSpec[]
): MetricCardSpec {
  const u = model.unavailable.find((entry) => entry.section === 'info');
  return {
    key,
    tier,
    title,
    icon,
    tooltip,
    items: u
      ? [{ kind: 'notice', key: `${key}-unavailable`, title: 'Not available', hint: hintOf(u) }]
      : items()
  };
}

function readers({ model, samples, sparkTs, rates }: Input) {
  return {
    rate(key: string, label: string, name: string, tooltip: string, bytes = false): MetricRowSpec {
      const value = rates?.[name];
      if (!(name in model.counters) || value === undefined) {
        return { kind: 'row', key, label, value: NOT_REPORTED, tooltip };
      }
      const spark = rdRateSpark(samples, name);
      return {
        kind: 'row',
        key,
        label,
        value: bytes ? `${formatBytes(value)}/s` : formatRate(value),
        tooltip,
        ...(spark.data.length > 0
          ? { sparkData: spark.data, sparkTimestamps: spark.timestamps }
          : {})
      };
    },
    gauge(
      key: string,
      label: string,
      name: string,
      tooltip: string,
      format: (n: number) => string = formatNumber
    ): MetricRowSpec {
      if (readOptional(model, name) === null) {
        return { kind: 'row', key, label, value: NOT_REPORTED, tooltip };
      }
      return {
        kind: 'row',
        key,
        label,
        value: format(readKey(model, name)),
        tooltip,
        sparkData: getSparkData(samples, (m) => readKey(m, name)),
        sparkTimestamps: sparkTs
      };
    },
    text(
      key: string,
      label: string,
      value: string | null | undefined,
      tooltip: string
    ): MetricRowSpec {
      return { kind: 'row', key, label, value: value ? value : NOT_REPORTED, tooltip };
    }
  };
}

const emphasis = (row: MetricRowSpec): MetricRowSpec => ({ ...row, emphasis: true });

function commandsCard(input: Input): MetricCardSpec {
  const r = readers(input);
  return card(
    'commands',
    'lead',
    'Commands',
    'speed',
    'The commands the server ran, per second, from total_commands_processed.',
    input.model,
    () => [
      emphasis(r.rate('commands', 'Commands/s', 'commands', 'Commands run per second.')),
      r.gauge(
        'ops-now',
        'Now/s',
        'opsNow',
        "The server's own count of the last moment: instantaneous_ops_per_sec."
      ),
      r.rate(
        'received',
        'Connections/s',
        'connectionsReceived',
        'New client connections per second.'
      ),
      r.rate(
        'rejected',
        'Rejected/s',
        'rejected',
        'Connections refused because maxclients was reached.'
      )
    ]
  );
}

function memoryCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return card(
    'memory',
    'lead',
    'Memory',
    'memory',
    'The memory Redis allocated for its data, against maxmemory when one is set.',
    model,
    () => {
      const used = readOptional(model, 'usedMemory');
      const max = readOptional(model, 'maxMemory');
      const usedRow = emphasis(
        r.gauge(
          'used',
          'Used',
          'usedMemory',
          'used_memory: the bytes Redis allocated.',
          formatBytes
        )
      );
      return [
        max !== null ? { ...usedRow, subValue: `of ${formatBytes(max)}` } : usedRow,
        ...(used !== null && max !== null
          ? [
              {
                kind: 'bar' as const,
                key: 'used-bar',
                label: 'Of maxmemory',
                percent: (used / max) * 100,
                display: `${Math.round((used / max) * 100)}%`,
                thresholds: { warn: RD_MEMORY_WARN, critical: RD_MEMORY_CRITICAL }
              }
            ]
          : []),
        ...(max === null && readOptional(model, 'noMemoryLimit') === 1
          ? [
              r.text(
                'limit',
                'Limit',
                'No limit',
                'maxmemory is 0: Redis grows until the operating system stops it.'
              )
            ]
          : []),
        r.text(
          'policy',
          'Eviction policy',
          model.sections?.text['maxmemory_policy'],
          'maxmemory_policy: what Redis does at the limit. noeviction refuses writes.'
        ),
        r.gauge(
          'rss',
          'Resident',
          'usedMemoryRss',
          'used_memory_rss: what the operating system gave the process.',
          formatBytes
        ),
        r.gauge(
          'fragmentation',
          'Fragmentation',
          'fragmentation',
          'mem_fragmentation_ratio: resident memory over used memory.',
          (n) => n.toFixed(2)
        )
      ];
    }
  );
}

function cacheCard(input: Input): MetricCardSpec {
  const { model, rates } = input;
  const r = readers(input);
  return card(
    'cache',
    'lead',
    'Hits and Misses',
    'filter',
    'Key lookups that found their key, and the ones that did not.',
    model,
    () => {
      const ratio = hitRatio(model, rates);
      return [
        {
          kind: 'row',
          key: 'ratio',
          label: 'Hit ratio',
          value: ratio ? `${ratio.percent.toFixed(1)}%` : NOT_REPORTED,
          ...(ratio && !ratio.recent ? { subValue: 'since start' } : {}),
          tooltip:
            'keyspace_hits over all lookups, over the last interval, or since start with few lookups.',
          emphasis: true
        },
        r.rate('hits', 'Hits/s', 'hits', 'Lookups that found their key.'),
        r.rate('misses', 'Misses/s', 'misses', 'Lookups that found no key.'),
        r.rate('evicted', 'Evicted/s', 'evicted', 'Keys removed to stay under maxmemory.'),
        r.rate('expired', 'Expired/s', 'expired', 'Keys removed when their TTL ran out.')
      ];
    }
  );
}

function clientsCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return card(
    'clients',
    'lead',
    'Clients',
    'hub',
    'Client connections, against maxclients. The Operations view lists them.',
    model,
    () => {
      const clients = readOptional(model, 'clients');
      const max = readOptional(model, 'maxClients');
      return [
        emphasis(r.gauge('connected', 'Connected', 'clients', 'connected_clients.')),
        ...(clients !== null && max !== null && max > 0
          ? [
              {
                kind: 'bar' as const,
                key: 'clients-bar',
                label: `Of ${formatNumber(max)} maxclients`,
                percent: (clients / max) * 100,
                display: `${((clients / max) * 100).toFixed(1)}%`,
                thresholds: { warn: RD_CLIENTS_WARN, critical: RD_CLIENTS_CRITICAL }
              }
            ]
          : []),
        r.gauge(
          'blocked',
          'Blocked',
          'blockedClients',
          'Clients waiting in BLPOP, XREAD BLOCK or a similar command. Normal for a queue consumer.'
        )
      ];
    }
  );
}

function keyspaceCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return card(
    'keyspace',
    'band',
    'Keyspace',
    'database',
    'The keys of each database, and how many have a TTL.',
    model,
    () => {
      const dbs = model.sections?.keyspace ?? [];
      return [
        r.gauge('keys', 'Keys', 'keys', 'Keys in every database.'),
        r.gauge('expires', 'With a TTL', 'expires', 'Keys with an expiry.'),
        {
          kind: 'list',
          key: 'dbs',
          columns: [
            { key: 'db', label: 'Database' },
            { key: 'keys', label: 'Keys', align: 'end' },
            { key: 'expires', label: 'With a TTL', align: 'end' }
          ],
          rows: dbs.slice(0, KEYSPACE_ROWS).map((db) => ({
            key: String(db.db),
            cells: {
              db: `db${db.db}`,
              keys: formatNumber(db.keys),
              expires: formatNumber(db.expires)
            }
          })),
          empty: 'No database holds a key.',
          ...(dbs.length > KEYSPACE_ROWS ? { more: `${dbs.length - KEYSPACE_ROWS} more` } : {})
        }
      ];
    }
  );
}

function networkCard(input: Input): MetricCardSpec {
  const r = readers(input);
  return card(
    'network',
    'band',
    'Network',
    'swap',
    'Bytes the server received and sent.',
    input.model,
    () => [
      r.rate('in', 'In/s', 'netIn', 'total_net_input_bytes per second.', true),
      r.rate('out', 'Out/s', 'netOut', 'total_net_output_bytes per second.', true)
    ]
  );
}

function persistenceCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  const text = model.sections?.text ?? {};
  return card(
    'persistence',
    'band',
    'Persistence',
    'checkpoint',
    'The last RDB save and the AOF. A failed save or AOF write makes Redis refuse writes.',
    model,
    () => {
      const lastSave = readOptional(model, 'lastSaveTime');
      // A server that never saved reports its start time as the last save.
      const neverSaved = readOptional(model, 'rdbSaves') === 0;
      const ago =
        lastSave !== null ? Math.max(0, Date.parse(model.collectedAt) / 1000 - lastSave) : null;
      return [
        r.text(
          'rdb-status',
          'Last save',
          statusText(text['rdb_last_bgsave_status']),
          'rdb_last_bgsave_status: ok or err.'
        ),
        r.text(
          'rdb-when',
          'Saved',
          neverSaved
            ? 'Not since the start'
            : ago === null
              ? null
              : `${formatUptime(Math.floor(ago))} ago`,
          'rdb_last_save_time, and rdb_saves on Redis 7.0 and newer.'
        ),
        r.gauge(
          'changes',
          'Changes since save',
          'changesSinceSave',
          'rdb_changes_since_last_save.'
        ),
        r.text(
          'aof',
          'AOF',
          readOptional(model, 'aofEnabled') === 1
            ? (statusText(text['aof_last_write_status']) ?? 'On')
            : 'Off',
          'aof_enabled and aof_last_write_status.'
        )
      ];
    }
  );
}

function membersCard(model: RedisMonitorModel): MembersCardSpec | null {
  const r = model.sections?.replication;
  const server = model.sections?.server;
  if (!r || !server) return null;
  const rows: MemberRowSpec[] = [
    {
      key: 'self',
      name: server.endpoint,
      state: r.role === 'master' ? 'master' : 'replica',
      tone: 'primary',
      healthy: true,
      self: true,
      facts: []
    }
  ];
  if (r.role === 'master') {
    if (r.replicas.length === 0) return null;
    for (const replica of r.replicas) {
      const behind =
        r.masterOffset !== null && replica.offset !== null ? r.masterOffset - replica.offset : null;
      rows.push({
        key: replica.address,
        name: replica.address,
        state: replica.state ?? 'unknown',
        tone: replica.state === 'online' ? 'ok' : 'warn',
        healthy: replica.state === null ? null : replica.state === 'online',
        self: false,
        facts: [
          ...(replica.lagSeconds !== null
            ? [
                {
                  text: `lag ${formatSeconds(replica.lagSeconds)}`,
                  ...(replica.lagSeconds > 10 ? { tone: 'warn' as const } : {})
                }
              ]
            : []),
          ...(behind !== null && behind > 0 ? [{ text: `${formatBytes(behind)} behind` }] : [])
        ]
      });
    }
  } else if (r.master) {
    rows.push({
      key: 'master',
      name: r.master.host ?? 'master',
      state: 'master',
      tone: r.master.linkUp === false ? 'warn' : 'ok',
      healthy: r.master.linkUp,
      self: false,
      facts: [
        {
          text: r.master.linkUp === false ? 'link down' : 'link up',
          ...(r.master.linkUp === false ? { tone: 'critical' as const } : {})
        },
        ...(r.master.syncInProgress ? [{ text: 'syncing' }] : [])
      ]
    });
  }
  return {
    title: 'Replication',
    tooltip:
      'This server and its replicas, or its master. Cluster mode and Sentinel show this node only.',
    members: [],
    rows,
    items: []
  };
}

function totals(model: RedisMonitorModel): MonitorTotal[] {
  const value = (key: string, bytes = false) =>
    key in model.counters
      ? bytes
        ? formatBytes(model.counters[key] ?? 0)
        : formatNumber(model.counters[key] ?? 0)
      : NOT_REPORTED;
  return [
    { label: 'Commands', value: value('commands'), tooltip: 'Commands since the server started.' },
    { label: 'Hits', value: value('hits'), tooltip: 'Lookups that found their key.' },
    { label: 'Misses', value: value('misses'), tooltip: 'Lookups that found no key.' },
    { label: 'Evicted', value: value('evicted'), tooltip: 'Keys removed at maxmemory.' },
    { label: 'Received', value: value('netIn', true), tooltip: 'Bytes received.' },
    { label: 'Sent', value: value('netOut', true), tooltip: 'Bytes sent.' }
  ];
}

export function redisCards(input: Input): MonitorCards {
  return {
    flow: [
      commandsCard(input),
      memoryCard(input),
      cacheCard(input),
      clientsCard(input),
      keyspaceCard(input),
      networkCard(input),
      persistenceCard(input)
    ],
    members: membersCard(input.model),
    totals: totals(input.model)
  };
}
