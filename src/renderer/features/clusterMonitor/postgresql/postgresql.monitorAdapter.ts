/**
 * The PostgreSQL Cluster Monitor adapter: the sample
 * `monitoring.snapshot` answers, as the neutral model, with the header and the health strip.
 *
 * A number the server did not report stays out of the model's maps, so a card prints it as not
 * reported and never as `0`. The lists and the records (the blocked sessions, the replication, the
 * table statistics) go to the model's typed `sections`. The cards are in
 * `postgresql.monitorCards.ts`.
 */

import type { PostgresqlSnapshot } from '@shared/providers/monitor/monitorWire';
import {
  formatNumber,
  formatSeconds,
  formatUptime,
  POLL_OPTIONS,
  readOptional
} from '../clusterMonitor.helpers';
import type { HealthAlert, MonitorAdapter, MonitorRates } from '../monitorModel';
import { hintOf } from './postgresql.monitorCardParts';
import { postgresqlCards } from './postgresql.monitorCards';
import { postgresqlCharts } from './postgresql.monitorCharts';
import {
  CACHE_HIT_CRITICAL,
  CACHE_HIT_WARN,
  CONNECTIONS_CRITICAL,
  CONNECTIONS_WARN,
  cacheHitPercent,
  formatHitPercent,
  maxLagSeconds,
  ordinaryConnectionLimit,
  type PostgresqlMonitorModel,
  type PostgresqlMonitorSections,
  postgresqlRates
} from './postgresql.monitorModel';
import { postgresqlOperations } from './postgresql.monitorOperations';

/** The counters the controller rates. */
const RATE_KEYS = [
  'xactCommit',
  'xactRollback',
  'tupReturned',
  'tupFetched',
  'tupInserted',
  'tupUpdated',
  'tupDeleted',
  'tempFiles',
  'tempBytes',
  'blocksHit',
  'blocksRead',
  'walBytes',
  'walRecords',
  'walFpi',
  'checkpointBuffers'
] as const;

export type PostgresqlRateKey = (typeof RATE_KEYS)[number];

/** Sets a key only for a number: `null` is a value the server did not report. */
function put(map: Record<string, number>, key: string, value: number | null | undefined): void {
  if (typeof value === 'number' && Number.isFinite(value)) map[key] = value;
}

function convert(w: PostgresqlSnapshot): PostgresqlMonitorModel {
  const gauges: Record<string, number> = {};
  const counters: Record<string, number> = {};

  const c = w.connections;
  if (c) {
    put(gauges, 'sessions', c.sessions);
    put(gauges, 'hiddenSessions', c.hidden);
    put(gauges, 'active', c.active);
    put(gauges, 'idle', c.idle);
    put(gauges, 'idleInTransaction', c.idleInTransaction);
    put(gauges, 'longestTransactionSeconds', c.longestTransactionSeconds);
    put(gauges, 'longestQuerySeconds', c.longestQuerySeconds);
    put(gauges, 'longestIdleInTransactionSeconds', c.longestIdleInTransactionSeconds);
  }
  const s = w.settings;
  if (s) {
    put(gauges, 'maxConnections', s.maxConnections);
    put(gauges, 'reservedConnections', s.reservedConnections);
    put(gauges, 'roleReservedConnections', s.roleReservedConnections);
    put(gauges, 'sharedBuffersBytes', s.sharedBuffersBytes);
    put(gauges, 'workMemBytes', s.workMemBytes);
    put(gauges, 'maintenanceWorkMemBytes', s.maintenanceWorkMemBytes);
    put(gauges, 'effectiveCacheSizeBytes', s.effectiveCacheSizeBytes);
    put(gauges, 'maxWalSizeBytes', s.maxWalSizeBytes);
    put(gauges, 'autovacuumFreezeMaxAge', s.autovacuumFreezeMaxAge);
  }
  if (w.locks) {
    put(gauges, 'lockWaiting', w.locks.waiting);
    put(gauges, 'longestWaitSeconds', w.locks.longestWaitSeconds);
  }
  const d = w.database;
  if (d) {
    put(gauges, 'backends', d.backends);
    put(gauges, 'oldestXidAge', d.oldestXidAge);
    put(counters, 'xactCommit', d.xactCommit);
    put(counters, 'xactRollback', d.xactRollback);
    put(counters, 'tupReturned', d.tupReturned);
    put(counters, 'tupFetched', d.tupFetched);
    put(counters, 'tupInserted', d.tupInserted);
    put(counters, 'tupUpdated', d.tupUpdated);
    put(counters, 'tupDeleted', d.tupDeleted);
    put(counters, 'tempFiles', d.tempFiles);
    put(counters, 'tempBytes', d.tempBytes);
    put(counters, 'deadlocks', d.deadlocks);
    put(counters, 'conflicts', d.conflicts);
  }
  if (w.cache) {
    put(counters, 'blocksHit', w.cache.blocksHit);
    put(counters, 'blocksRead', w.cache.blocksRead);
  }
  const k = w.checkpoint;
  if (k) {
    put(counters, 'checkpointsTimed', k.timed);
    put(counters, 'checkpointsRequested', k.requested);
    put(counters, 'checkpointsDone', k.done);
    put(counters, 'checkpointWriteMs', k.writeTimeMs);
    put(counters, 'checkpointSyncMs', k.syncTimeMs);
    put(counters, 'checkpointBuffers', k.buffersWritten);
    put(counters, 'buffersBackend', k.buffersBackend);
  }
  if (w.wal) {
    put(counters, 'walRecords', w.wal.records);
    put(counters, 'walFpi', w.wal.fpi);
    put(counters, 'walBytes', w.wal.bytes);
    put(counters, 'walBuffersFull', w.wal.buffersFull);
  }
  if (w.replication) put(gauges, 'replayDelaySeconds', w.replication.replayDelaySeconds);
  if (w.tables) {
    put(gauges, 'tableCount', w.tables.tables);
    put(gauges, 'liveRows', w.tables.liveRows);
    put(gauges, 'deadRows', w.tables.deadRows);
  }

  const server = w.server;
  return {
    server: {
      host: server?.host ?? '',
      version: server?.version ?? '',
      engine: server ? (server.inRecovery ? 'standby' : 'primary') : '',
      process: server ? String(server.backendPid) : '',
      uptimeSeconds: server?.uptimeSeconds ?? 0,
      group: null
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
      connections: c,
      locks: w.locks,
      replication: w.replication,
      tables: w.tables ?? null,
      databases: w.databases ?? null,
      statements: w.statements ?? null,
      statsReset: d?.statsReset ?? null,
      generations: {
        database: `${server?.startedAt ?? ''}|${d?.statsReset ?? ''}`,
        wal: `${server?.startedAt ?? ''}|${w.wal?.statsReset ?? ''}`,
        checkpoint: `${server?.startedAt ?? ''}|${k?.statsReset ?? ''}`
      }
    }
  };
}

/** One model per wire object, as MongoDB's adapter keeps them. */
const models = new WeakMap<PostgresqlSnapshot, PostgresqlMonitorModel>();

function toModel(wire: PostgresqlSnapshot): PostgresqlMonitorModel {
  const known = models.get(wire);
  if (known) return known;
  const model = convert(wire);
  models.set(wire, model);
  return model;
}

/** The idle in transaction chip, in seconds. */
export const IDLE_IN_TRANSACTION_WARN = 60;
export const IDLE_IN_TRANSACTION_CRITICAL = 600;

/**
 * The five chips: cache hit, connections, max lag, blocked sessions and the longest
 * idle in transaction. A chip whose section the server could not give is left out; its card says
 * why.
 */
function health(model: PostgresqlMonitorModel, rates: MonitorRates | null): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  const g = (key: string) => readOptional(model, key);
  /*
   * A check whose section the role cannot read is a chip of its own, not a missing chip:
   * a panel that left it out said "No issues" about a check it never ran.
   */
  const unknown = (label: string, ...sections: string[]): HealthAlert | null => {
    const entry = model.unavailable.find((u) => sections.includes(u.section));
    return entry
      ? { label, value: 'Not available', severity: 'unknown', detail: hintOf(entry) }
      : null;
  };

  const cacheUnknown = unknown('Cache Hit', 'cache');
  if (cacheUnknown) alerts.push(cacheUnknown);
  else {
    const hit = cacheHitPercent(model, rates);
    alerts.push({
      label: 'Cache Hit',
      value: hit ? formatHitPercent(hit.percent) : 'No reads',
      severity: !hit
        ? 'ok'
        : hit.percent < CACHE_HIT_CRITICAL
          ? 'critical'
          : hit.percent < CACHE_HIT_WARN
            ? 'warn'
            : 'ok',
      /*
       * What the ratio says and the level it is under. Not "the disk serves the rest": a
       * shared-buffer miss can still come from the operating system's cache.
       */
      ...(hit && hit.percent < CACHE_HIT_WARN
        ? {
            detail: `${formatHitPercent(hit.percent)} of block reads came from shared buffers, under the ${
              hit.percent < CACHE_HIT_CRITICAL
                ? `${CACHE_HIT_CRITICAL}% critical`
                : `${CACHE_HIT_WARN}% warning`
            } level.`
          }
        : {}),
      card: { key: 'cache', title: 'Cache' }
    });
  }

  const backends = g('backends');
  const limit = ordinaryConnectionLimit(model);
  const connectionsUnknown = unknown('Connections', 'database', 'settings');
  if (connectionsUnknown) alerts.push(connectionsUnknown);
  else if (backends !== null && limit !== null) {
    const percent = limit > 0 ? (backends / limit) * 100 : 0;
    alerts.push({
      label: 'Connections',
      value: `${formatNumber(backends)}/${formatNumber(limit)}`,
      severity:
        percent > CONNECTIONS_CRITICAL ? 'critical' : percent > CONNECTIONS_WARN ? 'warn' : 'ok',
      detail: `${formatNumber(backends)} of ${formatNumber(limit)} ordinary connection slots are in use (${Math.round(percent)}%).`,
      card: { key: 'connections', title: 'Connections' }
    });
  }

  // As MongoDB: a server with no replica to lag shows no chip. A replication read that failed is
  // not "no replica".
  const lag = maxLagSeconds(model);
  const lagUnknown = unknown('Max Lag', 'replication');
  if (lagUnknown) alerts.push(lagUnknown);
  else if (lag !== undefined) {
    alerts.push({
      label: 'Max Lag',
      value: lag === null ? 'Unknown' : lag > 0 ? formatSeconds(lag) : 'None',
      severity: lag === null ? 'ok' : lag > 30 ? 'critical' : lag > 10 ? 'warn' : 'ok',
      ...(lag !== null
        ? { detail: `A standby replays ${formatSeconds(lag)} behind the primary.` }
        : {}),
      card: { key: 'members', title: 'Replication' }
    });
  }

  // A role without pg_monitor sees its own sessions only: the chips say so.
  const own = model.unavailable.some((entry) => entry.section === 'otherSessions');
  const scope = own ? ' (own sessions)' : '';
  const waiting = g('lockWaiting');
  const blockedUnknown = unknown(`Blocked${scope}`, 'locks');
  if (blockedUnknown) alerts.push(blockedUnknown);
  else if (waiting !== null) {
    alerts.push({
      label: `Blocked${scope}`,
      ...(own ? { partial: true } : {}),
      value: String(waiting),
      severity: waiting > 5 ? 'critical' : waiting > 0 ? 'warn' : 'ok',
      detail: `${waiting} ${waiting === 1 ? 'session waits' : 'sessions wait'} for a lock held by another session.`,
      card: { key: 'locks', title: 'Locks and Waits' }
    });
  }

  const idleUnknown = unknown(`Idle in Transaction${scope}`, 'connections');
  if (idleUnknown) alerts.push(idleUnknown);
  else {
    const idle = g('longestIdleInTransactionSeconds');
    alerts.push({
      label: `Idle in Transaction${scope}`,
      ...(own ? { partial: true } : {}),
      value: idle === null ? 'None' : formatSeconds(idle),
      severity:
        idle === null
          ? 'ok'
          : idle > IDLE_IN_TRANSACTION_CRITICAL
            ? 'critical'
            : idle > IDLE_IN_TRANSACTION_WARN
              ? 'warn'
              : 'ok',
      ...(idle !== null
        ? {
            detail: `A session has been idle in a transaction for ${formatSeconds(idle)}. It keeps its locks and holds back vacuum.`
          }
        : {}),
      card: { key: 'connections', title: 'Connections' }
    });
  }
  return alerts;
}

/** `18.6 (Debian 18.6-1.pgdg13+2)` is `18.6`: the build string does not fit the line. */
function shortVersion(version: string): string {
  return version.split(' ')[0] ?? version;
}

function header(model: PostgresqlMonitorModel) {
  const server = model.sections?.server ?? null;
  if (!server) {
    return {
      host: 'PostgreSQL',
      badge: null,
      facts: ['The server details are not available'],
      ...(model.durationMs !== null ? { sampleMs: model.durationMs } : {})
    };
  }
  return {
    host: server.host,
    badge: server.inRecovery ? 'Standby' : 'Primary',
    facts: [
      `PostgreSQL ${shortVersion(server.version)}`,
      `Database: ${server.database}`,
      `Uptime: ${formatUptime(Math.floor(server.uptimeSeconds))}`
    ],
    ...(model.durationMs !== null ? { sampleMs: model.durationMs } : {})
  };
}

export const postgresqlMonitorAdapter: MonitorAdapter<
  PostgresqlSnapshot,
  PostgresqlRateKey,
  PostgresqlMonitorSections
> = {
  providerId: 'postgresql',
  toModel,
  rateKeys: RATE_KEYS,
  computeRates: (_current, samples) => postgresqlRates(RATE_KEYS, samples),
  health,
  header,
  cards: postgresqlCards,
  // The same cadences as MongoDB. The slow sections keep their own floor on the server.
  pollOptions: POLL_OPTIONS,
  charts: postgresqlCharts,
  operations: postgresqlOperations
};
