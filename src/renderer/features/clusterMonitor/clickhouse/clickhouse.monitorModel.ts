/**
 * The ClickHouse Cluster Monitor's model. A cluster sample has one node per replica; counters,
 * client connections, running queries and memory are summed, and the largest part count, replica
 * delay and queue are the worst replica's. Nodes, server facts and slow sections stay in `sections`
 * for per-replica cards. A rate between two samples needs the same replicas with no restart in
 * between (uptime went down), because `system.events` counts since the replica started.
 */
import type {
  ClickhouseMonitorServer,
  ClickhouseMonitorSettings,
  ClickhouseNode,
  ClickhouseSnapshot
} from '@shared/providers/monitor/monitorWire';
import type { MonitorModel, MonitorRates, Sample } from '../monitorModel';

export interface ClickhouseMonitorSections {
  server: ClickhouseMonitorServer | null;
  settings: ClickhouseMonitorSettings | null;
  nodes: readonly ClickhouseNode[];
  disks: ClickhouseSnapshot['disks'] | null;
  parts: ClickhouseSnapshot['parts'] | null;
  replicas: ClickhouseSnapshot['replicas'] | null;
  merges: ClickhouseSnapshot['merges'] | null;
  /** Each replica's uptime, by host: a rate is valid only when none went down. */
  uptimes: Readonly<Record<string, number>>;
}

export type ClickhouseMonitorModel = MonitorModel<ClickhouseMonitorSections>;

/** The counters of `system.events` the cards rate, by their model key. */
export const CH_COUNTERS = {
  queries: 'Query',
  selects: 'SelectQuery',
  inserts: 'InsertQuery',
  failed: 'FailedQuery',
  selectedRows: 'SelectedRows',
  selectedBytes: 'SelectedBytes',
  insertedRows: 'InsertedRows',
  insertedBytes: 'InsertedBytes',
  received: 'NetworkReceiveBytes',
  sent: 'NetworkSendBytes',
  delayedInserts: 'DelayedInserts',
  rejectedInserts: 'RejectedInserts',
  mergedRows: 'MergedRows'
} as const;

export type ClickhouseRateKey = keyof typeof CH_COUNTERS;

export const CH_RATE_KEYS = Object.keys(CH_COUNTERS) as ClickhouseRateKey[];

/** The client protocols whose connections count against `max_connections`. */
const CLIENT_CONNECTIONS = [
  'TCPConnection',
  'HTTPConnection',
  'MySQLConnection',
  'PostgreSQLConnection'
];

/** A server that belongs to no cluster has one node, so "replica" would name nothing. */
export const isSingleServer = (model: MonitorModel<object>): boolean => model.server.group === null;

/** Whether the server could not give one of `sections`. */
export function chUnavailable(model: MonitorModel<object>, ...sections: string[]): boolean {
  return model.unavailable.some((entry) => sections.includes(entry.section));
}

function put(map: Record<string, number>, key: string, value: number | null | undefined): void {
  if (typeof value === 'number' && Number.isFinite(value)) map[key] = value;
}

const sum = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0);
const max = (values: number[]): number | null => (values.length === 0 ? null : Math.max(...values));

/** The values of `name` on each node that reports it. */
function each(
  nodes: readonly ClickhouseNode[],
  map: 'metrics' | 'asyncMetrics',
  name: string
): number[] {
  return nodes.flatMap((node) => (name in node[map] ? [node[map][name] as number] : []));
}

function convert(w: ClickhouseSnapshot): ClickhouseMonitorModel {
  const gauges: Record<string, number> = {};
  const counters: Record<string, number> = {};
  const { nodes } = w;
  const has = (section: string) => !w.unavailable.some((entry) => entry.section === section);

  if (nodes.length > 0 && has('metrics')) {
    const clients = nodes.map((node) =>
      CLIENT_CONNECTIONS.reduce((total, name) => total + (node.metrics[name] ?? 0), 0)
    );
    put(gauges, 'clientConnections', sum(clients));
    put(gauges, 'busiestReplicaConnections', max(clients));
    put(gauges, 'tcpConnections', sum(each(nodes, 'metrics', 'TCPConnection')));
    put(gauges, 'httpConnections', sum(each(nodes, 'metrics', 'HTTPConnection')));
    put(gauges, 'interserverConnections', sum(each(nodes, 'metrics', 'InterserverConnection')));
    put(gauges, 'runningQueries', sum(each(nodes, 'metrics', 'Query')));
    put(gauges, 'merges', sum(each(nodes, 'metrics', 'Merge')));
    put(gauges, 'mutations', sum(each(nodes, 'metrics', 'PartMutation')));
    put(
      gauges,
      'backgroundTasks',
      sum(each(nodes, 'metrics', 'BackgroundMergesAndMutationsPoolTask'))
    );
    put(gauges, 'memoryTracked', sum(each(nodes, 'metrics', 'MemoryTracking')));
    put(gauges, 'memoryTrackedMax', max(each(nodes, 'metrics', 'MemoryTracking')));
    put(gauges, 'delayedInsertsNow', sum(each(nodes, 'metrics', 'DelayedInserts')));
  }
  if (nodes.length > 0 && has('asyncMetrics')) {
    put(gauges, 'memoryResident', sum(each(nodes, 'asyncMetrics', 'MemoryResident')));
    put(gauges, 'osMemoryTotal', sum(each(nodes, 'asyncMetrics', 'OSMemoryTotal')));
    put(
      gauges,
      'maxPartsInPartition',
      max(each(nodes, 'asyncMetrics', 'MaxPartCountForPartition'))
    );
    put(
      gauges,
      'replicaDelaySeconds',
      max(each(nodes, 'asyncMetrics', 'ReplicasMaxAbsoluteDelay'))
    );
    put(gauges, 'replicaQueue', max(each(nodes, 'asyncMetrics', 'ReplicasMaxQueueSize')));
    put(gauges, 'tables', max(each(nodes, 'asyncMetrics', 'NumberOfTables')));
  }
  // A counter of `system.events` that is zero is not listed: on a node that answered, it is 0.
  if (nodes.length > 0 && has('events')) {
    for (const [key, name] of Object.entries(CH_COUNTERS)) {
      counters[key] = nodes.reduce((total, node) => total + (node.events[name] ?? 0), 0);
    }
  }
  const s = w.settings;
  if (s) {
    put(gauges, 'maxConnections', s.maxConnections);
    put(gauges, 'maxServerMemory', s.maxServerMemoryUsage);
    put(gauges, 'partsToDelayInsert', s.partsToDelayInsert);
    put(gauges, 'partsToThrowInsert', s.partsToThrowInsert);
  }
  const uptimes: Record<string, number> = {};
  for (const node of nodes) put(uptimes, node.host, node.uptimeSeconds);

  const server = w.server;
  return {
    server: {
      host: server?.endpoint ?? '',
      version: server?.version ?? '',
      engine: server?.cluster ? 'cluster' : 'single',
      process: server?.hostName ?? '',
      uptimeSeconds: server?.uptimeSeconds ?? 0,
      group: server?.cluster ?? null
    },
    gauges,
    counters,
    members: [],
    unavailable: w.unavailable,
    collectedAt: w.collectedAt,
    durationMs: w.durationMs,
    sections: {
      server,
      settings: s,
      nodes,
      disks: w.disks ?? null,
      parts: w.parts ?? null,
      replicas: w.replicas ?? null,
      merges: w.merges ?? null,
      uptimes
    }
  };
}

/** One model per wire object, as the other adapters keep them. */
const models = new WeakMap<ClickhouseSnapshot, ClickhouseMonitorModel>();

export function clickhouseModelOf(wire: ClickhouseSnapshot): ClickhouseMonitorModel {
  const known = models.get(wire);
  if (known) return known;
  const model = convert(wire);
  models.set(wire, model);
  return model;
}

/** Whether two samples read the same replicas, none of them started again in between. */
function sameRun(a: ClickhouseMonitorModel, b: ClickhouseMonitorModel): boolean {
  const before = a.sections?.uptimes ?? {};
  const after = b.sections?.uptimes ?? {};
  const hosts = Object.keys(after);
  if (hosts.length === 0 || hosts.length !== Object.keys(before).length) return false;
  return hosts.every((host) => {
    const was = before[host];
    const is = after[host];
    return was !== undefined && is !== undefined && is >= was;
  });
}

/** The per-second rate of `key` between two samples, or `null` when no valid rate exists. */
export function chRateBetween(
  prev: Sample<ClickhouseMonitorModel>,
  next: Sample<ClickhouseMonitorModel>,
  key: string
): number | null {
  const before = prev.data.counters[key];
  const after = next.data.counters[key];
  if (before === undefined || after === undefined) return null;
  const seconds = (next.timestamp - prev.timestamp) / 1000;
  if (!(seconds > 0) || after < before || !sameRun(prev.data, next.data)) return null;
  return (after - before) / seconds;
}

/** The valid rates of the last interval; a key with none is left out. */
export function clickhouseRates(
  samples: ReadonlyArray<Sample<ClickhouseMonitorModel>>
): MonitorRates<ClickhouseRateKey> {
  const rates: Partial<Record<ClickhouseRateKey, number>> = {};
  const prev = samples[samples.length - 2];
  const next = samples[samples.length - 1];
  if (prev && next) {
    for (const key of CH_RATE_KEYS) {
      const rate = chRateBetween(prev, next, key);
      if (rate !== null) rates[key] = rate;
    }
  }
  return rates as MonitorRates<ClickhouseRateKey>;
}

/** A rate's sparkline: the valid intervals since the last invalid one. */
export function chRateSpark(
  samples: ReadonlyArray<Sample<ClickhouseMonitorModel>>,
  key: string
): { data: number[]; timestamps: number[] } {
  const data: number[] = [];
  const timestamps: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1] as Sample<ClickhouseMonitorModel>;
    const next = samples[i] as Sample<ClickhouseMonitorModel>;
    const rate = chRateBetween(prev, next, key);
    if (rate === null) {
      data.length = 0;
      timestamps.length = 0;
      continue;
    }
    data.push(rate);
    timestamps.push(next.timestamp);
  }
  return { data, timestamps };
}

/** Memory against `max_server_memory_usage`, on the busiest replica. */
export const MEMORY_WARN = 75;
export const MEMORY_CRITICAL = 90;
/** Client connections against `max_connections`, on the busiest replica. */
export const CH_CONNECTIONS_WARN = 60;
export const CH_CONNECTIONS_CRITICAL = 80;
/** Replica delay, in seconds, as MongoDB's lag. */
export const REPLICA_DELAY_WARN = 10;
export const REPLICA_DELAY_CRITICAL = 30;
/** Running queries, as MongoDB's active operations. */
export const RUNNING_WARN = 100;
export const RUNNING_CRITICAL = 500;

/**
 * The severity of the largest part count in one partition: an insert into a partition
 * past `parts_to_delay_insert` waits, and one past `parts_to_throw_insert` fails. Half the delay
 * threshold is the warning.
 */
export function partsSeverity(
  maxParts: number,
  delay: number | null,
  throwAt: number | null
): 'ok' | 'warn' | 'critical' {
  if (throwAt !== null && maxParts >= throwAt) return 'critical';
  if (delay !== null && maxParts >= delay) return 'critical';
  if (delay !== null && maxParts >= delay / 2) return 'warn';
  return 'ok';
}

/** The percent of a disk in use. */
export function diskUsedPercent(free: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, ((total - free) / total) * 100)) : 0;
}
