/**
 * The PostgreSQL monitor model's sections and the readings both the adapter and its cards make.
 * A module of its own, because the adapter imports the cards and the cards read
 * these: one file for both would close an import cycle.
 */

import type {
  PostgresqlMonitorConnections,
  PostgresqlMonitorDatabases,
  PostgresqlMonitorLocks,
  PostgresqlMonitorReplication,
  PostgresqlMonitorServer,
  PostgresqlMonitorSettings,
  PostgresqlMonitorStatements,
  PostgresqlMonitorTables
} from '@shared/providers/monitor/monitorWire';
import { readOptional } from '../clusterMonitor.helpers';
import type { MonitorModel, MonitorRates, Sample } from '../monitorModel';

/** The records and lists of a PostgreSQL sample that the cards read as they are. */
export interface PostgresqlMonitorSections {
  server: PostgresqlMonitorServer | null;
  settings: PostgresqlMonitorSettings | null;
  connections: PostgresqlMonitorConnections | null;
  locks: PostgresqlMonitorLocks | null;
  replication: PostgresqlMonitorReplication | null;
  tables: PostgresqlMonitorTables | null;
  databases: PostgresqlMonitorDatabases | null;
  statements: PostgresqlMonitorStatements | null;
  /** When the statistics of `pg_stat_database` were last reset. */
  statsReset: string | null;
  /**
   * The identity of each group of counters: the server's start and the group's statistics reset
   * A rate between two samples of different generations is not valid.
   */
  generations: { database: string; wal: string; checkpoint: string };
}

export type PostgresqlMonitorModel = MonitorModel<PostgresqlMonitorSections>;

/**
 * The connection slots an ordinary role can take: `max_connections` less the superuser slots and
 * the 16+ `reserved_connections`. `null` when the settings are not read.
 */
export function ordinaryConnectionLimit(model: MonitorModel<object>): number | null {
  const max = readOptional(model, 'maxConnections');
  if (max === null) return null;
  const reserved =
    (readOptional(model, 'reservedConnections') ?? 0) +
    (readOptional(model, 'roleReservedConnections') ?? 0);
  return Math.max(0, max - reserved);
}

/** The connection usage percents where the chip and the bar turn warning and critical. */
export const CONNECTIONS_WARN = 60;
export const CONNECTIONS_CRITICAL = 80;

/** Whether the server could not give any of `sections`. */
export function isUnavailable(model: MonitorModel<object>, ...sections: string[]): boolean {
  return model.unavailable.some((u) => sections.includes(u.section));
}

/** The cache hit chip turns `warn` below this, and `critical` below `CACHE_HIT_CRITICAL`. */
export const CACHE_HIT_WARN = 99;
export const CACHE_HIT_CRITICAL = 90;

/**
 * The share of block reads the shared buffers answered, in percent. Over the last interval when
 * the rates have reads, else over the lifetime counters; `null` when nothing was read.
 */
export function cacheHitPercent(
  model: MonitorModel<object>,
  rates: MonitorRates | null
): { percent: number; recent: boolean } | null {
  const hitRate = rates?.['blocksHit'] ?? 0;
  const readRate = rates?.['blocksRead'] ?? 0;
  if (hitRate + readRate > 0) {
    return { percent: (hitRate / (hitRate + readRate)) * 100, recent: true };
  }
  const hit = readOptional(model, 'blocksHit');
  const read = readOptional(model, 'blocksRead');
  if (hit === null || read === null || hit + read === 0) return null;
  return { percent: (hit / (hit + read)) * 100, recent: false };
}

/** A percent with one decimal, rounded down, so `100%` means every read was a hit. */
export function formatHitPercent(percent: number): string {
  if (percent >= 100) return '100%';
  return `${Math.min(99.9, Math.floor(percent * 10) / 10).toFixed(1)}%`;
}

/**
 * The longest replication lag in seconds: on a primary the longest walsender replay lag. On a
 * standby, 0 when it has replayed all the WAL it received; with a backlog, the time since its last
 * replayed transaction. A quiet primary makes that time grow on a standby that is caught up, so
 * it is no lag without a backlog. `undefined` when the server has no replica to
 * lag, `null` when the lag cannot be read.
 */
export function maxLagSeconds(model: PostgresqlMonitorModel): number | null | undefined {
  const replication = model.sections?.replication;
  if (!replication) return undefined;
  if (replication.role === 'standby') {
    const backlog = replication.replayBacklogBytes;
    if (backlog === null) return null;
    return backlog > 0 ? replication.replayDelaySeconds : 0;
  }
  if (replication.senders.length === 0) return undefined;
  const lags = replication.senders
    .map((sender) => sender.replayLagSeconds)
    .filter((lag): lag is number => lag !== null);
  return lags.length > 0 ? Math.max(...lags) : null;
}

/** The group of counters a rate key belongs to, for its generation. */
const RATE_GROUPS: Readonly<Record<string, keyof PostgresqlMonitorSections['generations']>> = {
  xactCommit: 'database',
  xactRollback: 'database',
  tupReturned: 'database',
  tupFetched: 'database',
  tupInserted: 'database',
  tupUpdated: 'database',
  tupDeleted: 'database',
  tempFiles: 'database',
  tempBytes: 'database',
  blocksHit: 'database',
  blocksRead: 'database',
  walBytes: 'wal',
  walRecords: 'wal',
  walFpi: 'wal',
  checkpointBuffers: 'checkpoint'
};

/**
 * The per-second rate of `key` between two samples, or `null` when no valid rate exists: a sample
 * does not report the counter, the time does not move forward, the counter
 * went down, or the two samples come from different generations (a restart or a statistics
 * reset). A missing value is never read as 0.
 */
export function rateBetween(
  prev: Sample<PostgresqlMonitorModel>,
  next: Sample<PostgresqlMonitorModel>,
  key: string
): number | null {
  const before = prev.data.counters[key];
  const after = next.data.counters[key];
  if (before === undefined || after === undefined) return null;
  const seconds = (next.timestamp - prev.timestamp) / 1000;
  if (!(seconds > 0) || after < before) return null;
  const group = RATE_GROUPS[key];
  if (group) {
    const a = prev.data.sections?.generations[group];
    const b = next.data.sections?.generations[group];
    if (a === undefined || a !== b) return null;
  }
  return (after - before) / seconds;
}

/** The valid rates of the last interval; a key with none is left out. */
export function postgresqlRates<K extends string>(
  keys: readonly K[],
  samples: ReadonlyArray<Sample<PostgresqlMonitorModel>>
): MonitorRates<K> {
  const rates: Partial<Record<K, number>> = {};
  const prev = samples[samples.length - 2];
  const next = samples[samples.length - 1];
  if (prev && next) {
    for (const key of keys) {
      const rate = rateBetween(prev, next, key);
      if (rate !== null) rates[key] = rate;
    }
  }
  return rates as MonitorRates<K>;
}

/**
 * A rate's sparkline: the rates of the valid intervals since the last invalid one, with their
 * timestamps. The line starts again after a gap or a reset rather than draw
 * an invented zero or spike.
 */
export function rateSpark(
  samples: ReadonlyArray<Sample<PostgresqlMonitorModel>>,
  key: string
): { data: number[]; timestamps: number[] } {
  const data: number[] = [];
  const timestamps: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const rate = rateBetween(
      samples[i - 1] as Sample<PostgresqlMonitorModel>,
      samples[i] as Sample<PostgresqlMonitorModel>,
      key
    );
    if (rate === null) {
      data.length = 0;
      timestamps.length = 0;
      continue;
    }
    data.push(rate);
    timestamps.push((samples[i] as Sample<PostgresqlMonitorModel>).timestamp);
  }
  return { data, timestamps };
}
