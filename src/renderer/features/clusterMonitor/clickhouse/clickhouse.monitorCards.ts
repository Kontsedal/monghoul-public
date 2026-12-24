/**
 * The ClickHouse Cluster Monitor's cards.
 *
 * Lead cards: Connections, Queries, Rows and bytes, Memory. Band cards: Network, Merges and
 * mutations, Parts, Disks, and the replicated tables when the server has any. The members card
 * lists each replica of the cluster; a server with one node has none. No card stands in for a
 * MongoDB card that ClickHouse does not have.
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
  MetricNoticeSpec,
  MetricRowSpec,
  MonitorCardInput,
  MonitorCards,
  MonitorIcon,
  MonitorTotal
} from '../monitorModel';
import {
  type ClickhouseMonitorModel,
  type ClickhouseMonitorSections,
  chRateSpark,
  chUnavailable,
  diskUsedPercent,
  isSingleServer
} from './clickhouse.monitorModel';

type Input = MonitorCardInput<ClickhouseMonitorSections>;

/** What a value the server did not report prints. */
const NOT_REPORTED = '—';

/** How many rows a list in a card shows; the card says how many it left out. */
const LIST_ROWS = 8;

/** The words of a "Not available" notice when the server gave no hint. */
export function chHintOf(u: MonitorUnavailable): string {
  if (u.hint) return u.hint;
  if (u.reason === 'privilege') return 'The connected user cannot read this.';
  if (u.reason === 'version') return 'This ClickHouse version does not report this.';
  return 'The server did not answer this read. The next sample tries again.';
}

function noticeFor(
  model: ClickhouseMonitorModel,
  key: string,
  sections: readonly string[]
): MetricNoticeSpec | null {
  const u = model.unavailable.find((entry) => sections.includes(entry.section));
  return u
    ? { kind: 'notice', key: `${key}-unavailable`, title: 'Not available', hint: chHintOf(u) }
    : null;
}

function card(
  key: string,
  tier: 'lead' | 'band',
  title: string,
  icon: MonitorIcon,
  tooltip: string,
  sections: readonly string[],
  model: ClickhouseMonitorModel,
  items: () => MetricItemSpec[]
): MetricCardSpec {
  const notice = noticeFor(model, key, sections);
  return { key, tier, title, icon, tooltip, items: notice ? [notice] : items() };
}

function readers({ model, samples, sparkTs, rates }: Input) {
  const has = (name: string) => readOptional(model, name) !== null;
  return {
    rate(key: string, label: string, name: string, tooltip: string, bytes = false): MetricRowSpec {
      const value = rates?.[name];
      if (!(name in model.counters) || value === undefined) {
        return { kind: 'row', key, label, value: NOT_REPORTED, tooltip };
      }
      const spark = chRateSpark(samples, name);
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
      if (!has(name)) return { kind: 'row', key, label, value: NOT_REPORTED, tooltip };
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
    plain(
      key: string,
      label: string,
      name: string,
      tooltip: string,
      format = formatNumber
    ): MetricRowSpec {
      const value = readOptional(model, name);
      return {
        kind: 'row',
        key,
        label,
        value: value === null ? NOT_REPORTED : format(value),
        tooltip
      };
    }
  };
}

const emphasis = (row: MetricRowSpec): MetricRowSpec => ({ ...row, emphasis: true });

function connectionsCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  const single = isSingleServer(model);
  return card(
    'connections',
    'lead',
    'Connections',
    'hub',
    single
      ? 'Client connections on the server: TCP, HTTP, MySQL and PostgreSQL protocols. The bar is the server against max_connections.'
      : 'Client connections on every replica: TCP, HTTP, MySQL and PostgreSQL protocols. The bar is the busiest replica against max_connections.',
    ['metrics'],
    model,
    () => {
      const busiest = readOptional(model, 'busiestReplicaConnections');
      const limit = readOptional(model, 'maxConnections');
      return [
        emphasis(
          r.gauge(
            'clients',
            'Clients',
            'clientConnections',
            single
              ? 'Client connections open now.'
              : 'Client connections open now, on every replica.'
          )
        ),
        ...(busiest !== null && limit !== null && limit > 0
          ? [
              {
                kind: 'bar' as const,
                key: 'usage',
                label: single ? 'This server' : 'Busiest replica',
                percent: Math.min(100, (busiest / limit) * 100),
                display: `${formatNumber(busiest)} of ${formatNumber(limit)}`,
                thresholds: { warn: 60, critical: 80 }
              }
            ]
          : []),
        r.gauge('tcp', 'TCP', 'tcpConnections', 'Connections of the native protocol.'),
        r.gauge(
          'http',
          'HTTP',
          'httpConnections',
          'Connections of the HTTP interface, as Monghoul uses.'
        ),
        r.gauge(
          'interserver',
          'Between replicas',
          'interserverConnections',
          'Connections the replicas open to each other.'
        )
      ];
    }
  );
}

function queriesCard(input: Input): MetricCardSpec {
  const r = readers(input);
  return card(
    'queries',
    'lead',
    'Queries',
    'speed',
    'Queries per second on every replica, from system.events. A failed query counts in its kind and in Failed.',
    ['events', 'metrics'],
    input.model,
    () => [
      emphasis(r.rate('queries', 'Queries/s', 'queries', 'Every query a client sent, per second.')),
      r.rate('selects', 'Selects/s', 'selects', 'SELECT queries per second.'),
      r.rate('inserts', 'Inserts/s', 'inserts', 'INSERT queries per second.'),
      r.rate('failed', 'Failed/s', 'failed', 'Queries that ended with an error, per second.'),
      r.gauge(
        'running',
        'Running now',
        'runningQueries',
        "Queries that run now, the monitor's own read included."
      )
    ]
  );
}

function rowsCard(input: Input): MetricCardSpec {
  const r = readers(input);
  return card(
    'rows',
    'lead',
    'Rows and Bytes',
    'document',
    'Rows and bytes the queries read and the inserts wrote, per second, on every replica.',
    ['events'],
    input.model,
    () => [
      emphasis(
        r.rate('selectedRows', 'Rows read/s', 'selectedRows', 'Rows the queries read from tables.')
      ),
      r.rate(
        'selectedBytes',
        'Bytes read/s',
        'selectedBytes',
        'Bytes the queries read from tables.',
        true
      ),
      r.rate('insertedRows', 'Rows inserted/s', 'insertedRows', 'Rows the inserts wrote.'),
      r.rate('insertedBytes', 'Bytes inserted/s', 'insertedBytes', 'Bytes the inserts wrote.', true)
    ]
  );
}

function memoryCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  const single = isSingleServer(model);
  return card(
    'memory',
    'lead',
    'Memory',
    'memory',
    single
      ? 'Memory the server tracks for its queries and caches. The bar is the server against max_server_memory_usage.'
      : 'Memory the server tracks for its queries and caches, on every replica. The bar is the busiest replica against max_server_memory_usage.',
    ['metrics'],
    model,
    () => {
      const busiest = readOptional(model, 'memoryTrackedMax');
      const limit = readOptional(model, 'maxServerMemory');
      return [
        emphasis(
          r.gauge(
            'tracked',
            'Tracked',
            'memoryTracked',
            'Memory the server tracks now.',
            formatBytes
          )
        ),
        ...(busiest !== null && limit !== null && limit > 0
          ? [
              {
                kind: 'bar' as const,
                key: 'limit',
                label: single ? 'This server' : 'Busiest replica',
                percent: Math.min(100, (busiest / limit) * 100),
                display: `${formatBytes(busiest)} of ${formatBytes(limit)}`,
                thresholds: { warn: 75, critical: 90 }
              }
            ]
          : []),
        r.gauge(
          'resident',
          'Resident',
          'memoryResident',
          'Memory the server processes hold.',
          formatBytes
        ),
        r.plain('os', 'System memory', 'osMemoryTotal', 'The memory of the machines.', formatBytes)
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
    'Bytes the replicas received and sent, per second.',
    ['events'],
    input.model,
    () => [
      r.rate(
        'received',
        'Received/s',
        'received',
        'Bytes received from clients and replicas.',
        true
      ),
      r.rate('sent', 'Sent/s', 'sent', 'Bytes sent to clients and replicas.', true)
    ]
  );
}

function mergesCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return card(
    'merges',
    'band',
    'Merges and Mutations',
    'checkpoint',
    'Background merges join small parts into large ones; a mutation rewrites parts for an ALTER UPDATE or DELETE.',
    ['metrics'],
    model,
    () => {
      const items: MetricItemSpec[] = [
        r.gauge('merges', 'Merges', 'merges', 'Merges that run now.'),
        r.gauge('mutations', 'Mutations', 'mutations', 'Part mutations that run now.'),
        r.gauge('tasks', 'Pool tasks', 'backgroundTasks', 'Tasks of the merge and mutation pool.'),
        r.rate('mergedRows', 'Merged rows/s', 'mergedRows', 'Rows the merges read.')
      ];
      const notice = noticeFor(model, 'merges-list', ['merges']);
      const merges = model.sections?.merges ?? null;
      if (notice) items.push(notice);
      else if (merges && merges.mutations.length > 0) {
        items.push({
          kind: 'list',
          key: 'mutations-list',
          heading: 'Mutations not done',
          columns: [
            { key: 'table', label: 'Table' },
            { key: 'parts', label: 'Parts to do', align: 'end' }
          ],
          rows: merges.mutations.slice(0, LIST_ROWS).map((m) => ({
            key: `${m.host}:${m.database}.${m.table}:${m.mutationId}`,
            cells: {
              table: `${tableOf(input.model, m)}${m.latestFailReason ? ' (failing)' : ''}`,
              parts: formatNumber(m.partsToDo)
            }
          })),
          empty: 'None',
          ...(merges.mutations.length > LIST_ROWS
            ? { more: `${merges.mutations.length - LIST_ROWS} more` }
            : {})
        });
      }
      return items;
    }
  );
}

function partsCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return card(
    'parts',
    'band',
    'Parts',
    'table',
    'Active parts in one partition. An insert into a partition past parts_to_delay_insert waits, and one past parts_to_throw_insert fails with "too many parts".',
    ['asyncMetrics'],
    model,
    () => {
      const maxParts = readOptional(model, 'maxPartsInPartition');
      const throwAt = readOptional(model, 'partsToThrowInsert');
      const delay = readOptional(model, 'partsToDelayInsert');
      const items: MetricItemSpec[] = [
        ...(maxParts !== null && throwAt !== null && throwAt > 0
          ? [
              {
                kind: 'bar' as const,
                key: 'max',
                label: 'Most in a partition',
                percent: Math.min(100, (maxParts / throwAt) * 100),
                display: `${formatNumber(maxParts)} of ${formatNumber(throwAt)}`,
                thresholds: {
                  warn: delay !== null ? Math.min(99, (delay / 2 / throwAt) * 100) : 60,
                  critical: delay !== null ? Math.min(100, (delay / throwAt) * 100) : 80
                }
              }
            ]
          : [
              r.gauge(
                'max',
                'Most in a partition',
                'maxPartsInPartition',
                'Active parts in the largest partition.'
              )
            ]),
        r.plain('delay', 'Inserts wait at', 'partsToDelayInsert', 'parts_to_delay_insert.'),
        r.rate(
          'delayed',
          'Delayed inserts/s',
          'delayedInserts',
          'Inserts that waited because a partition had too many parts.'
        ),
        r.rate(
          'rejected',
          'Rejected inserts/s',
          'rejectedInserts',
          'Inserts that failed with too many parts.'
        )
      ];
      const notice = noticeFor(model, 'parts-list', ['parts']);
      const parts = model.sections?.parts ?? null;
      if (notice) items.push(notice);
      else if (parts && parts.length > 0) {
        items.push({
          kind: 'list',
          key: 'tables',
          heading: 'Tables with the most parts',
          columns: [
            { key: 'table', label: 'Table' },
            { key: 'max', label: 'In a partition', align: 'end' },
            { key: 'parts', label: 'Parts', align: 'end' }
          ],
          rows: parts.slice(0, LIST_ROWS).map((p) => ({
            key: `${p.host}:${p.database}.${p.table}`,
            cells: {
              table: tableOf(input.model, p),
              max: formatNumber(p.maxPartsInPartition),
              parts: formatNumber(p.parts)
            }
          })),
          empty: 'No tables',
          ...(parts.length > LIST_ROWS ? { more: `${parts.length - LIST_ROWS} more` } : {})
        });
      }
      return items;
    }
  );
}

function disksCard(input: Input): MetricCardSpec {
  const { model } = input;
  const disks = model.sections?.disks ?? null;
  const several = (model.sections?.nodes.length ?? 0) > 1;
  return card(
    'disks',
    'band',
    'Disks',
    'storage',
    'Each disk of each replica: the space in use against its size. The list reads again every minute.',
    ['disks'],
    model,
    () =>
      disks === null
        ? [{ kind: 'notice', key: 'disks-pending', title: 'Not read yet' }]
        : disks.slice(0, LIST_ROWS).map((disk) => ({
            kind: 'bar' as const,
            key: `${disk.host}:${disk.name}`,
            label: several ? `${disk.host}: ${disk.name}` : disk.name,
            percent: diskUsedPercent(disk.freeBytes, disk.totalBytes),
            display: `${formatBytes(disk.totalBytes - disk.freeBytes)} of ${formatBytes(disk.totalBytes)}`,
            thresholds: { warn: 80, critical: 90 }
          }))
  );
}

/** A table of a list: `db.table`, with its replica when the sample has several. */
function tableOf(
  model: ClickhouseMonitorModel,
  row: { host: string; database: string; table: string }
): string {
  const name = `${row.database}.${row.table}`;
  return (model.sections?.nodes.length ?? 0) > 1 ? `${row.host}: ${name}` : name;
}

/**
 * The cluster the monitor could not read: the user has no READ ON REMOTE or no grant on
 * system.clusters, so the cards show the connected replica only, and this card says so.
 */
function clusterNoticeCard(model: ClickhouseMonitorModel): MetricCardSpec | null {
  const notice = noticeFor(model, 'cluster', ['cluster', 'replicasDown']);
  if (!notice) return null;
  return {
    key: 'cluster',
    tier: 'band',
    title: 'Cluster',
    icon: 'hub',
    tooltip: 'The replicas of the cluster this server belongs to.',
    items: [{ ...notice, title: 'The connected replica only' }]
  };
}

function replicatedCard(input: Input): MetricCardSpec | null {
  const { model } = input;
  const replicas = model.sections?.replicas ?? null;
  if (!chUnavailable(model, 'replicas') && (!replicas || replicas.length === 0)) return null;
  return card(
    'replicated',
    'band',
    'Replicated Tables',
    'database',
    'The replicated tables that lag most, read only every 30 seconds: reading them asks ZooKeeper or Keeper.',
    ['replicas'],
    model,
    () => [
      {
        kind: 'list',
        key: 'worst',
        columns: [
          { key: 'table', label: 'Table' },
          { key: 'delay', label: 'Delay', align: 'end' },
          { key: 'queue', label: 'Queue', align: 'end' }
        ],
        rows: (replicas ?? []).map((t) => ({
          key: `${t.host}:${t.database}.${t.table}`,
          cells: {
            table: `${tableOf(model, t)}${t.isReadonly ? ' (read-only)' : ''}`,
            delay: formatSeconds(t.absoluteDelaySeconds),
            queue: formatNumber(t.queueSize)
          }
        })),
        empty: 'No replicated tables'
      }
    ]
  );
}

/** Each replica of the cluster, the connected one first. */
function membersCard(model: ClickhouseMonitorModel): MembersCardSpec | null {
  const sections = model.sections;
  const server = sections?.server ?? null;
  if (!sections || !server?.cluster) return null;
  const rows: MemberRowSpec[] = [...sections.nodes]
    .sort((a, b) => Number(b.host === server.hostName) - Number(a.host === server.hostName))
    .map((node) => {
      const delay = node.asyncMetrics['ReplicasMaxAbsoluteDelay'] ?? null;
      const facts: MemberRowSpec['facts'] = [
        ...(node.version ? [{ text: node.version }] : []),
        ...(node.uptimeSeconds !== null
          ? [{ text: `up ${formatUptime(Math.floor(node.uptimeSeconds))}` }]
          : []),
        { text: `${formatNumber(node.metrics['Query'] ?? 0)} running` },
        ...(node.metrics['MemoryTracking'] !== undefined
          ? [{ text: `${formatBytes(node.metrics['MemoryTracking'] ?? 0)} memory` }]
          : []),
        ...(delay !== null && delay > 0
          ? [
              {
                text: `delay ${formatSeconds(delay)}`,
                tone: delay > 30 ? ('critical' as const) : ('warn' as const)
              }
            ]
          : [])
      ];
      return {
        key: node.host,
        name: node.host,
        state: node.host === server.hostName ? 'connected' : 'replica',
        tone: node.host === server.hostName ? ('primary' as const) : ('ok' as const),
        healthy: true,
        self: node.host === server.hostName,
        facts
      };
    });
  // A replica that did not answer this sample.
  for (const host of server.downReplicas ?? []) {
    rows.push({
      key: `down:${host}`,
      name: host,
      state: 'not answering',
      tone: 'warn',
      healthy: false,
      self: false,
      facts: [{ text: 'did not answer this sample', tone: 'critical' }]
    });
  }
  return {
    title: `Replicas of ${server.cluster}`,
    tooltip:
      'Each replica of the cluster, read through clusterAllReplicas. Kill reaches the queries of the connected replica only.',
    members: [],
    rows,
    items: []
  };
}

function totals(model: ClickhouseMonitorModel): MonitorTotal[] {
  const value = (key: string, bytes = false) =>
    key in model.counters
      ? bytes
        ? formatBytes(model.counters[key] ?? 0)
        : formatNumber(model.counters[key] ?? 0)
      : NOT_REPORTED;
  return [
    { label: 'Queries', value: value('queries'), tooltip: 'Queries since each replica started.' },
    { label: 'Failed', value: value('failed'), tooltip: 'Queries that ended with an error.' },
    { label: 'Rows read', value: value('selectedRows'), tooltip: 'Rows the queries read.' },
    { label: 'Rows inserted', value: value('insertedRows'), tooltip: 'Rows the inserts wrote.' },
    { label: 'Received', value: value('received', true), tooltip: 'Bytes received.' },
    { label: 'Sent', value: value('sent', true), tooltip: 'Bytes sent.' }
  ];
}

export function clickhouseCards(input: Input): MonitorCards {
  const replicated = replicatedCard(input);
  const cluster = clusterNoticeCard(input.model);
  return {
    flow: [
      connectionsCard(input),
      queriesCard(input),
      rowsCard(input),
      memoryCard(input),
      networkCard(input),
      mergesCard(input),
      partsCard(input),
      disksCard(input),
      ...(replicated ? [replicated] : []),
      ...(cluster ? [cluster] : [])
    ],
    members: membersCard(input.model),
    totals: totals(input.model)
  };
}
