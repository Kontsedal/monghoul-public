/**
 * The MongoDB Cluster Monitor adapter: the `serverStatus` digest the sidecar
 * sends, as the neutral model, and every MongoDB word and threshold the metrics view shows.
 *
 * The cards are in `mongodb.monitorCards.ts`. `mongodb.monitorAdapter.client.test.ts` pins the output,
 * and `clusterMonitor.pin.client.test.tsx` pins the markup.
 */

import {
  formatNumber,
  formatUptime,
  POLL_OPTIONS,
  type ServerStatus
} from '../clusterMonitor.helpers';
import type {
  HealthAlert,
  MonitorAdapter,
  MonitorKillSpec,
  MonitorModel,
  MonitorOperationsSpec
} from '../monitorModel';
import { DURATION_FILTERS, PROFILER_DURATION_FILTERS } from '../slowQueries/slowQueries.helpers';
import { mongodbCards } from './mongodb.monitorCards';
import { mongodbCharts } from './mongodb.monitorCharts';

/** The 17 counters the controller rates. */
const RATE_KEYS = [
  'insert',
  'query',
  'update',
  'delete',
  'getmore',
  'command',
  'netIn',
  'netOut',
  'requests',
  'docsReturned',
  'docsInserted',
  'docsUpdated',
  'docsDeleted',
  'wtPagesRead',
  'wtPagesWritten',
  'keysScanned',
  'docsScanned'
] as const;

/** A MongoDB rate key: the controller reads `rates.query` as a property. */
export type MongodbRateKey = (typeof RATE_KEYS)[number];

/**
 * Sets a key only for a number. A section the server left out (a crafted sample in the client
 * integration suite drops `connections` and `globalLock`) leaves its keys absent, and each reader
 * keeps its `?? 0` or `?? 1`.
 */
function put(map: Record<string, number>, key: string, value: unknown): void {
  if (typeof value === 'number') map[key] = value;
}

function convert(d: ServerStatus): MonitorModel {
  const gauges: Record<string, number> = {};
  const counters: Record<string, number> = {};

  put(counters, 'insert', d.opcounters?.insert);
  put(counters, 'query', d.opcounters?.query);
  put(counters, 'update', d.opcounters?.update);
  put(counters, 'delete', d.opcounters?.delete);
  put(counters, 'getmore', d.opcounters?.getmore);
  put(counters, 'command', d.opcounters?.command);
  put(counters, 'netIn', d.network?.bytesIn);
  put(counters, 'netOut', d.network?.bytesOut);
  put(counters, 'requests', d.network?.numRequests);
  put(counters, 'docsReturned', d.documentMetrics?.returned);
  put(counters, 'docsInserted', d.documentMetrics?.inserted);
  put(counters, 'docsUpdated', d.documentMetrics?.updated);
  put(counters, 'docsDeleted', d.documentMetrics?.deleted);
  put(counters, 'keysScanned', d.queryExecutor?.scanned);
  put(counters, 'docsScanned', d.queryExecutor?.scannedObjects);
  put(counters, 'connectionsCreated', d.connections?.totalCreated);
  put(counters, 'cursorsTimedOut', d.cursors?.timedOut);

  put(gauges, 'connectionsCurrent', d.connections?.current);
  put(gauges, 'connectionsAvailable', d.connections?.available);
  put(gauges, 'memoryResident', d.memory?.resident);
  put(gauges, 'memoryVirtual', d.memory?.virtual);
  put(gauges, 'cursorsOpen', d.cursors?.open);
  put(gauges, 'cursorsNoTimeout', d.cursors?.noTimeout);
  put(gauges, 'activeClients', d.globalLock?.activeClients?.total);
  put(gauges, 'activeReaders', d.globalLock?.activeClients?.readers);
  put(gauges, 'activeWriters', d.globalLock?.activeClients?.writers);
  put(gauges, 'queueReaders', d.globalLock?.currentQueue?.readers);
  put(gauges, 'queueWriters', d.globalLock?.currentQueue?.writers);

  /*
   * The WiredTiger keys exist only when the section does, so a counter the current sample does
   * not report rates 0.
   */
  const wt = d.wiredTiger;
  if (wt) {
    put(counters, 'wtPagesRead', wt.pagesRead);
    put(counters, 'wtPagesWritten', wt.pagesWritten);
    put(gauges, 'cacheSize', wt.cacheSize);
    put(gauges, 'cacheUsed', wt.cacheUsed);
    put(gauges, 'dirtyBytes', wt.dirtyBytes);
    put(gauges, 'readTicketsAvailable', wt.readTicketsAvailable);
    put(gauges, 'readTicketsTotal', wt.readTicketsTotal);
    put(gauges, 'writeTicketsAvailable', wt.writeTicketsAvailable);
    put(gauges, 'writeTicketsTotal', wt.writeTicketsTotal);
  }

  return {
    server: {
      host: d.host,
      version: d.version,
      engine: d.storageEngine,
      process: d.process,
      uptimeSeconds: d.uptime,
      group: d.replication ? d.replication.setName : null
    },
    gauges,
    counters,
    members: (d.replication?.members ?? []).map((m) => ({
      name: m.name,
      state: m.stateStr,
      health: m.health,
      self: m.self,
      pingMs: m.pingMs,
      lagSeconds: m.lagSeconds
    })),
    unavailable: wt ? [] : [{ section: 'cache', reason: 'missing' }],
    collectedAt: d.collectedAt,
    durationMs: null
  };
}

/**
 * One model per wire object. The controller converts each sample once for the rates, and the
 * view asks again for the cards and the header on every render, so the second ask is a lookup.
 */
const models = new WeakMap<ServerStatus, MonitorModel>();

function toModel(wire: ServerStatus): MonitorModel {
  const known = models.get(wire);
  if (known) return known;
  const model = convert(wire);
  models.set(wire, model);
  return model;
}

function health(model: MonitorModel): HealthAlert[] {
  const { gauges } = model;
  const alerts: HealthAlert[] = [];

  // Cache usage
  const cacheUsed = gauges['cacheUsed'] ?? 0;
  const cacheMax = gauges['cacheSize'] ?? 1;
  const cachePct = cacheMax > 0 ? Math.round((cacheUsed / cacheMax) * 100) : 0;
  alerts.push({
    label: 'Cache',
    value: `${cachePct}%`,
    severity: cachePct > 90 ? 'critical' : cachePct > 75 ? 'warn' : 'ok',
    /* The monitor's own levels first (above 75% and above 90%), then what WiredTiger does at its
       eviction target and trigger. */
    detail: `The WiredTiger cache is ${cachePct}% full, above the ${cachePct > 90 ? '90% critical' : '75% warning'} level. WiredTiger evicts in the background from 80% and slows operations from 95%.`,
    card: { key: 'cache', title: 'WiredTiger Cache' }
  });

  const connCurrent = gauges['connectionsCurrent'] ?? 0;
  const connAvailable = gauges['connectionsAvailable'] ?? 1;
  const connTotal = connCurrent + connAvailable;
  const connPct = connTotal > 0 ? Math.round((connCurrent / connTotal) * 100) : 0;
  /*
   * `formatNumber`, the same one the cards use. The strip printed raw integers, so the
   * chip read `148/51200` while the Connections card seventy pixels below it read
   * `51.1K` for the identical figure — one number, two formats, in one glance.
   */
  alerts.push({
    label: 'Connections',
    value: `${formatNumber(connCurrent)}/${formatNumber(connTotal)}`,
    severity: connPct > 80 ? 'critical' : connPct > 60 ? 'warn' : 'ok',
    detail: `${formatNumber(connCurrent)} of ${formatNumber(connTotal)} connections are in use (${connPct}%).`,
    card: { key: 'connections', title: 'Connections' }
  });

  // Replica lag. A standalone has no members, so the chip stays away.
  const maxLag = Math.max(0, ...model.members.map((m) => m.lagSeconds ?? 0));
  if (maxLag > 0 || model.members.length > 1) {
    alerts.push({
      label: 'Max Lag',
      value: maxLag > 0 ? `${maxLag}s` : 'None',
      severity: maxLag > 30 ? 'critical' : maxLag > 10 ? 'warn' : 'ok',
      detail: `A secondary is ${maxLag}s behind the primary.`,
      card: { key: 'members', title: 'Replica Set' }
    });
  }

  // Lock queue. Reported at zero as well, with the `ok` tier the other alerts have: omitting
  // the row below 1 would make the panel say nothing about the lock queue rather than that it
  // was clear.
  const lockQueue = (gauges['queueReaders'] ?? 0) + (gauges['queueWriters'] ?? 0);
  alerts.push({
    label: 'Lock Queue',
    value: String(lockQueue),
    severity: lockQueue > 5 ? 'critical' : lockQueue > 0 ? 'warn' : 'ok',
    detail: `${lockQueue} ${lockQueue === 1 ? 'operation waits' : 'operations wait'} for the global lock.`,
    card: { key: 'lock', title: 'Global Lock' }
  });

  // Active operations. 500 concurrent clients on one node is well past "busy".
  const activeOps = gauges['activeClients'] ?? 0;
  alerts.push({
    label: 'Active Ops',
    value: String(activeOps),
    severity: activeOps > 500 ? 'critical' : activeOps > 100 ? 'warn' : 'ok',
    detail: `${activeOps} operations run at once. The Operations view lists them.`,
    card: { key: 'lock', title: 'Global Lock' }
  });

  return alerts;
}

/**
 * MongoDB's operations words, with the profiler and the kill that every MongoDB tab has.
 *
 * `modesHelp` and the Plan tip break their lines with a real line break: as JSX attribute strings
 * they printed a backslash and an `n`.
 */
type MongodbOperationsSpec = MonitorOperationsSpec & {
  modes: { live: string; history: string; log: string };
  kill: MonitorKillSpec;
};

const operations: MongodbOperationsSpec = {
  modes: { live: 'Live', history: 'History', log: 'Profiler' },
  modesHelp:
    "Live — shows database operations happening right now. They disappear when finished.\nHistory — automatically records operations taking longer than 1 second, kept even after they complete.\nProfiler — reads MongoDB's built-in slow query log. Requires enabling the profiler on a database.",
  columns: [
    {
      key: 'target',
      label: 'Collection',
      sortKey: 'namespace',
      tip: 'The database and collection being accessed (database.collection).'
    },
    {
      key: 'duration',
      label: 'Duration',
      sortKey: 'duration',
      tip: 'How long this operation has been running. Yellow = over 10s, Red = over 60s.',
      // The 7ch number and the bar. At the 540 px table floor the collection keeps 140 px for
      // its type, its lock badge and the namespace.
      width: '200px'
    },
    {
      key: 'plan',
      label: 'Plan',
      sortKey: 'plan',
      tip: 'How MongoDB executes the query.\nIXSCAN = uses an index (fast).\nCOLLSCAN = scans every document (slow, usually needs an index).',
      width: '112px'
    }
  ],
  liveDurations: DURATION_FILTERS,
  logDurations: PROFILER_DURATION_FILTERS,
  internal: {
    label: 'User ops',
    titleWhenOn: 'Showing user operations only — internal MongoDB operations are hidden',
    titleWhenOff: 'Showing all operations including internal replication, heartbeats, etc.',
    ariaWhenOn: 'Toggle to show all operations',
    ariaWhenOff: 'Toggle to show user operations only'
  },
  kill: {
    verb: 'Kill',
    confirm: 'Confirm?',
    title: 'Click to kill this operation (requires second click to confirm)',
    confirmTitle: 'Click again to confirm kill',
    label: (id) => `Kill operation ${id}`,
    confirmLabel: (id) => `Confirm kill operation ${id}`
  }
};

/**
 * MongoDB always has its operations view, its profiler and its kill, so none of the three is
 * `null`.
 */
export const mongodbMonitorAdapter: MonitorAdapter<ServerStatus, MongodbRateKey> & {
  operations: MongodbOperationsSpec;
} = {
  providerId: 'mongodb',
  toModel,
  rateKeys: RATE_KEYS,
  health,
  header: (model) => ({
    host: model.server.host,
    badge: model.server.group,
    facts: [
      `MongoDB ${model.server.version}`,
      model.server.engine,
      `PID: ${model.server.process}`,
      `Uptime: ${formatUptime(model.server.uptimeSeconds)}`
    ]
  }),
  cards: mongodbCards,
  pollOptions: POLL_OPTIONS,
  charts: mongodbCharts,
  operations
};
