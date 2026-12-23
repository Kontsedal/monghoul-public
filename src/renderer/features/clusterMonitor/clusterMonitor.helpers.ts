/**
 * The pure half of ClusterMonitor: formatters, rate maths over the history ring buffer, and the
 * MongoDB wire shape. Outside the controller because the view imports `formatBytes` and
 * `POLL_OPTIONS` directly, and a moved derivation takes its tests with it. The rate maths reads a
 * sample through a getter (`computeRate` also reads a `MonitorModel` by key), defaulting to the
 * MongoDB wire.
 */

import type { MonitorChartPoint, MonitorModel, MonitorRates, Sample } from './monitorModel';

/** Selectable poll cadences, in the order the toolbar renders them. */
export const POLL_OPTIONS = [
  { label: '1s', value: 1000 },
  { label: '2s', value: 2000 },
  { label: '5s', value: 5000 },
  { label: '10s', value: 10000 },
  { label: '30s', value: 30000 },
  { label: '60s', value: 60000 }
];

/** How many samples the sparklines keep. */
export const MAX_HISTORY = 30;

/**
 * The overview charts' windows. The chart history is apart from the 30-sample model
 * history: a point is a handful of numbers, while a sample is the whole wire object, so fifteen
 * minutes of points costs little where fifteen minutes of samples would not.
 */
export const CHART_WINDOWS = [
  { label: '1m', value: 60_000 },
  { label: '5m', value: 300_000 },
  { label: '15m', value: 900_000 }
] as const;
export const DEFAULT_CHART_WINDOW = 300_000;
/** The chart history keeps the widest window, and at most one point a second of it. */
const CHART_HISTORY_MS = 900_000;
const MAX_CHART_POINTS = 900;

/**
 * The rates a chart may draw for an engine on the shared `computeRates` (MongoDB), or `null`.
 * That function reads 0 with one sample and clamps a counter that went down to 0, which is right
 * for a card's figure and wrong for a line: the chart drew a rise from 0 at its first point and a
 * dip to 0 after a restart. With fewer than two samples, or a rate key whose
 * counter went down between the last two, there is no valid interval, so no point.
 */
export function chartableRates(
  rateKeys: readonly string[],
  samples: ReadonlyArray<Sample<MonitorModel<object>>>,
  rates: MonitorRates | null
): MonitorRates | null {
  if (!rates || samples.length < 2) return null;
  const before = samples[samples.length - 2]!.data.counters;
  const after = samples[samples.length - 1]!.data.counters;
  const reset = rateKeys.some((key) => {
    const a = before[key];
    const b = after[key];
    return a !== undefined && b !== undefined && b < a;
  });
  return reset ? null : rates;
}

/** The chart history with `point` added and points older than the widest window dropped. */
export function appendChartPoint(
  prev: readonly MonitorChartPoint[],
  point: MonitorChartPoint
): MonitorChartPoint[] {
  const from = point.t - CHART_HISTORY_MS;
  return [...prev.filter((p) => p.t >= from), point].slice(-MAX_CHART_POINTS);
}

export interface ServerStatus {
  host: string;
  version: string;
  uptime: number;
  localTime: string;
  process: string;
  storageEngine: string;
  connections: { current: number; available: number; totalCreated: number };
  memory: { resident: number; virtual: number };
  opcounters: {
    insert: number;
    query: number;
    update: number;
    delete: number;
    getmore: number;
    command: number;
  };
  network: { bytesIn: number; bytesOut: number; numRequests: number };
  globalLock: {
    currentQueue: { total: number; readers: number; writers: number };
    activeClients: { total: number; readers: number; writers: number };
  };
  wiredTiger: {
    cacheSize: number;
    cacheUsed: number;
    dirtyBytes: number;
    pagesRead: number;
    pagesWritten: number;
    evictedUnmodified: number;
    evictedModified: number;
    readTicketsAvailable: number;
    readTicketsTotal: number;
    writeTicketsAvailable: number;
    writeTicketsTotal: number;
  } | null;
  cursors: { open: number; noTimeout: number; timedOut: number };
  documentMetrics: { returned: number; inserted: number; updated: number; deleted: number };
  queryExecutor: { scanned: number; scannedObjects: number };
  replication: {
    setName: string;
    myState: number;
    members: Array<{
      name: string;
      stateStr: string;
      health: number;
      self: boolean;
      uptime: number;
      pingMs: number;
      lagSeconds: number;
      optimeDate: string | null;
      lastHeartbeat: string | null;
    }>;
  } | null;
  collectedAt: string;
}

/** One poll of the MongoDB wire in the controller's history ring buffer. */
export type HistoryEntry = Sample<ServerStatus>;

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatNumber(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1073741824) {
    const gb = bytes / 1073741824;
    return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} GB`;
  }
  if (bytes >= 1048576) {
    const mb = bytes / 1048576;
    return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function formatRate(n: number): string {
  if (n === 0) return '0';
  if (n >= 1_000) return formatNumber(n);
  if (n >= 100) return Math.round(n).toString();
  return n.toFixed(1);
}

/** A counter or a gauge of a model sample, by key. A key the sample does not report reads 0. */
export function readKey(model: MonitorModel<object>, key: string): number {
  return model.counters[key] ?? model.gauges[key] ?? 0;
}

/**
 * A counter or a gauge of a model sample, by key, or `null` when the sample does not report it.
 * A card prints `null` as "not reported" and `0` as a value.
 */
export function readOptional(model: MonitorModel<object>, key: string): number | null {
  return model.counters[key] ?? model.gauges[key] ?? null;
}

/**
 * A length of time in seconds, short: `0.4s`, `14s`, then `formatUptime` from a minute, so it
 * reads as MongoDB's `lag 1s`. The PostgreSQL sample reports fractions of a second.
 */
export function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  return formatUptime(Math.round(seconds));
}

/**
 * Per-second rate between the last two samples. Exported rather than module-private: the
 * controller's `rates` computed is its only caller and does not live in this file.
 *
 * A model sample is read by key (`readKey`); any other sample through a getter.
 */
export function computeRate(
  history: ReadonlyArray<Sample<MonitorModel<object>>>,
  key: string
): number;
export function computeRate<T = ServerStatus>(
  history: ReadonlyArray<Sample<T>>,
  getter: (d: T) => number
): number;
export function computeRate<T>(
  history: ReadonlyArray<Sample<T>>,
  read: string | ((d: T) => number)
): number {
  const getter =
    typeof read === 'string' ? (d: T) => readKey(d as unknown as MonitorModel, read) : read;
  if (history.length < 2) return 0;
  const latest = history[history.length - 1]!;
  const prev = history[history.length - 2]!;
  const timeDelta = (latest.timestamp - prev.timestamp) / 1000;
  if (timeDelta <= 0) return 0;
  const valueDelta = getter(latest.data) - getter(prev.data);
  return Math.max(0, valueDelta / timeDelta);
}

/**
 * Every rate an adapter names, for the current model. A counter the current sample does not
 * report rates 0: MongoDB's WiredTiger counters, when the server has no WiredTiger section.
 */
export function computeRates<K extends string>(
  keys: readonly K[],
  current: MonitorModel<object>,
  samples: ReadonlyArray<Sample<MonitorModel<object>>>
): MonitorRates<K> {
  const rates = {} as MonitorRates<K>;
  for (const key of keys) {
    rates[key] = current.counters[key] === undefined ? 0 : computeRate(samples, key);
  }
  return rates;
}

/** The history ring buffer as models, oldest first. `toModel` must be cheap to call again. */
export function toModelSamples<W, M extends MonitorModel<object> = MonitorModel>(
  history: ReadonlyArray<Sample<W>>,
  toModel: (wire: W) => M
): Array<Sample<M>> {
  return history.map((entry) => ({ timestamp: entry.timestamp, data: toModel(entry.data) }));
}

export function getSparkData<T = ServerStatus>(
  history: ReadonlyArray<Sample<T>>,
  getter: (d: T) => number
): number[] {
  return history.map((h) => getter(h.data));
}

export function getSparkTimestamps(history: ReadonlyArray<Sample<unknown>>): number[] {
  return history.map((h) => h.timestamp);
}

export function getRateSparkData<T = ServerStatus>(
  history: ReadonlyArray<Sample<T>>,
  getter: (d: T) => number
): number[] {
  if (history.length < 2) return [];
  const rates: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const timeDelta = (history[i]!.timestamp - history[i - 1]!.timestamp) / 1000;
    if (timeDelta <= 0) {
      rates.push(0);
      continue;
    }
    const valueDelta = getter(history[i]!.data) - getter(history[i - 1]!.data);
    rates.push(Math.max(0, valueDelta / timeDelta));
  }
  return rates;
}

export function getRateSparkTimestamps(history: ReadonlyArray<Sample<unknown>>): number[] {
  if (history.length < 2) return [];
  return history.slice(1).map((h) => h.timestamp);
}
