/**
 * The Redis Cluster Monitor adapter: the sample as the neutral model, the header
 * and the health panel's chips.
 *
 * The chips: Memory against `maxmemory` (absent with no limit),
 * Hit ratio (absent with too few lookups to judge), Clients against `maxclients`, Blocked clients
 * (a count only: a queue consumer waits by design), Replica lag (absent with no replica), and
 * Persistence (critical when the last RDB save or AOF write failed, because Redis then refuses
 * writes with MISCONF). A refused INFO makes every chip "Not available".
 */
import type { RedisSnapshot } from '@shared/providers/monitor/monitorWireRedis';
import {
  formatBytes,
  formatNumber,
  formatSeconds,
  formatUptime,
  POLL_OPTIONS,
  readOptional
} from '../clusterMonitor.helpers';
import type { HealthAlert, MonitorAdapter, MonitorHeader, MonitorRates } from '../monitorModel';
import { redisCards } from './redis.monitorCards';
import { redisCharts } from './redis.monitorCharts';
import {
  hitRatio,
  RD_CLIENTS_CRITICAL,
  RD_CLIENTS_WARN,
  RD_HIT_CRITICAL,
  RD_HIT_WARN,
  RD_LAG_CRITICAL,
  RD_LAG_WARN,
  RD_MASTER_IO_CRITICAL,
  RD_MASTER_IO_WARN,
  RD_MEMORY_CRITICAL,
  RD_MEMORY_WARN,
  RD_RATE_KEYS,
  type RedisMonitorModel,
  type RedisMonitorSections,
  type RedisRateKey,
  redisModelOf,
  redisRates,
  replicationHealth
} from './redis.monitorModel';
import { redisOperations } from './redis.monitorOperations';

const above = (value: number, warn: number, critical: number): HealthAlert['severity'] =>
  value > critical ? 'critical' : value > warn ? 'warn' : 'ok';

function health(model: RedisMonitorModel, rates: MonitorRates | null): HealthAlert[] {
  const refused = model.unavailable.find((entry) => entry.section === 'info');
  if (refused) {
    const detail = refused.hint ?? 'The connected user cannot run INFO.';
    return ['Memory', 'Clients', 'Persistence'].map((label) => ({
      label,
      value: 'Not available',
      severity: 'unknown' as const,
      detail
    }));
  }
  const alerts: HealthAlert[] = [];
  const g = (key: string) => readOptional(model, key);

  const used = g('usedMemory');
  const max = g('maxMemory');
  if (used !== null && max !== null) {
    const percent = (used / max) * 100;
    const policy = model.sections?.text['maxmemory_policy'];
    alerts.push({
      label: 'Memory',
      value: `${Math.round(percent)}%`,
      severity: above(percent, RD_MEMORY_WARN, RD_MEMORY_CRITICAL),
      detail: `Redis uses ${formatBytes(used)} of its ${formatBytes(max)} maxmemory (${Math.round(percent)}%).${
        policy === 'noeviction' ? ' The policy is noeviction, so at the limit writes fail.' : ''
      }`,
      card: { key: 'memory', title: 'Memory' }
    });
  }

  const ratio = hitRatio(model, rates);
  if (ratio) {
    const severity: HealthAlert['severity'] =
      ratio.percent < RD_HIT_CRITICAL ? 'critical' : ratio.percent < RD_HIT_WARN ? 'warn' : 'ok';
    alerts.push({
      label: 'Hit Ratio',
      value: `${ratio.percent.toFixed(1)}%`,
      severity,
      detail: `${ratio.percent.toFixed(1)}% of key lookups found their key${
        ratio.recent ? '' : ' since the server started'
      }${
        severity === 'ok'
          ? '.'
          : `, under the ${severity === 'critical' ? RD_HIT_CRITICAL : RD_HIT_WARN}% level.`
      }`,
      card: { key: 'cache', title: 'Hits and Misses' }
    });
  }

  const clients = g('clients');
  const maxClients = g('maxClients');
  if (clients !== null) {
    const percent = maxClients !== null && maxClients > 0 ? (clients / maxClients) * 100 : null;
    alerts.push({
      label: 'Clients',
      value:
        maxClients !== null
          ? `${formatNumber(clients)}/${formatNumber(maxClients)}`
          : formatNumber(clients),
      severity: percent === null ? 'ok' : above(percent, RD_CLIENTS_WARN, RD_CLIENTS_CRITICAL),
      // No maxclients (CONFIG refused, before Redis 7.0): the count only, and the chip says so.
      ...(percent === null ? { partial: true } : {}),
      detail:
        percent === null
          ? `${formatNumber(clients)} clients are connected.`
          : `${formatNumber(clients)} of ${formatNumber(maxClients ?? 0)} client slots are in use (${percent.toFixed(1)}%).`,
      card: { key: 'clients', title: 'Clients' }
    });
  }

  // A count, never a warning: a queue consumer waits in BLPOP by design.
  const blocked = g('blockedClients');
  if (blocked !== null && blocked > 0) {
    alerts.push({
      label: 'Blocked',
      value: formatNumber(blocked),
      severity: 'ok',
      card: { key: 'clients', title: 'Clients' }
    });
  }

  const replication = replicationHealth(model);
  if (replication) {
    const lag = replication.lagSeconds;
    const [warn, critical] = replication.fromMaster
      ? [RD_MASTER_IO_WARN, RD_MASTER_IO_CRITICAL]
      : [RD_LAG_WARN, RD_LAG_CRITICAL];
    alerts.push({
      label: 'Replica Lag',
      value: replication.broken ? 'Broken' : lag === null ? 'Unknown' : formatSeconds(lag),
      severity: replication.broken ? 'critical' : lag === null ? 'ok' : above(lag, warn, critical),
      ...(replication.broken
        ? { detail: replication.broken }
        : lag === null
          ? {}
          : {
              detail: replication.fromMaster
                ? `The master last sent data ${formatSeconds(lag)} ago.`
                : `A replica is ${formatSeconds(lag)} behind its master.`
            }),
      card: { key: 'members', title: 'Replication' }
    });
  }

  const persistence = persistenceAlert(model);
  if (persistence) alerts.push(persistence);
  return alerts;
}

/**
 * Absent when nothing is saved to disk. `rdb_last_save_time` is the start time on a server
 * that never saved, so only AOF on, an RDB save since the start (`rdb_saves`, Redis 7.0) or a failed
 * one counts. A failed RDB save or AOF write is critical: Redis refuses writes after
 * it, an RDB one only with `stop-writes-on-bgsave-error` on, the default. A failed AOF
 * rewrite warns: the AOF still takes writes.
 */
function persistenceAlert(model: RedisMonitorModel): HealthAlert | null {
  const text = model.sections?.text ?? {};
  const aof = readOptional(model, 'aofEnabled') === 1;
  const rdbFailed = text['rdb_last_bgsave_status'] === 'err';
  const aofFailed = aof && text['aof_last_write_status'] === 'err';
  const rewriteFailed = aof && text['aof_last_bgrewrite_status'] === 'err';
  if (!aof && !rdbFailed && !((readOptional(model, 'rdbSaves') ?? 0) > 0)) return null;
  const card = { key: 'persistence', title: 'Persistence' };
  if (aofFailed || rdbFailed) {
    return {
      label: 'Persistence',
      value: 'Failed',
      severity: 'critical',
      detail: aofFailed
        ? 'The last write to the AOF failed. Redis refuses writes until a write works.'
        : 'The last RDB save failed. With stop-writes-on-bgsave-error on, the default, Redis refuses writes until a save works.',
      card
    };
  }
  if (rewriteFailed) {
    return {
      label: 'Persistence',
      value: 'Rewrite failed',
      severity: 'warn',
      detail:
        'The last AOF rewrite failed. The AOF still takes writes, and it grows until a rewrite works.',
      card
    };
  }
  return { label: 'Persistence', value: 'OK', severity: 'ok', card };
}

function header(model: RedisMonitorModel): MonitorHeader {
  const server = model.sections?.server ?? null;
  const sampleMs = model.durationMs !== null ? { sampleMs: model.durationMs } : {};
  if (!server) {
    return {
      host: 'Redis',
      badge: null,
      facts: ['The server details are not available'],
      ...sampleMs
    };
  }
  const name = server.serverName === 'valkey' ? 'Valkey' : 'Redis';
  return {
    host: server.endpoint,
    // A cluster node and a Sentinel show this node only.
    badge:
      server.mode === 'cluster' ? 'Cluster node' : server.mode === 'sentinel' ? 'Sentinel' : null,
    facts: [
      `${name} ${server.version ?? ''}`.trim(),
      ...(server.role ? [server.role === 'master' ? 'Master' : 'Replica'] : []),
      ...(server.mode === 'cluster' || server.mode === 'sentinel' ? ['Shows this node only'] : []),
      ...(server.uptimeSeconds !== null
        ? [`Uptime: ${formatUptime(Math.floor(server.uptimeSeconds))}`]
        : []),
      ...(server.loading ? ['Loading its data from disk'] : [])
    ],
    ...sampleMs
  };
}

export const redisMonitorAdapter: MonitorAdapter<
  RedisSnapshot,
  RedisRateKey,
  RedisMonitorSections
> = {
  providerId: 'redis',
  toModel: redisModelOf,
  rateKeys: RD_RATE_KEYS,
  computeRates: (_current, samples) => redisRates(samples),
  health,
  header,
  cards: redisCards,
  pollOptions: POLL_OPTIONS,
  charts: redisCharts,
  // Every INFO field, in a window of its own.
  serverDetails: { label: 'All INFO fields', modal: 'redis-server-info' },
  operations: redisOperations
};
