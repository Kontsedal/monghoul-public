/**
 * The ClickHouse Cluster Monitor adapter: the sample
 * `monitoring.snapshot` answers, as the neutral model, with the header and the health strip.
 *
 * The health strip has five chips: Memory, Connections, Max parts, Replica delay
 * and Running queries. A chip whose section the server could not give is left out; its card says
 * why. The cards are in `clickhouse.monitorCards.ts`, the model in `clickhouse.monitorModel.ts`.
 */
import type { ClickhouseSnapshot } from '@shared/providers/monitor/monitorWire';
import {
  formatBytes,
  formatNumber,
  formatSeconds,
  formatUptime,
  POLL_OPTIONS,
  readOptional
} from '../clusterMonitor.helpers';
import type { HealthAlert, MonitorAdapter, MonitorHeader } from '../monitorModel';
import { clickhouseCards } from './clickhouse.monitorCards';
import { clickhouseCharts } from './clickhouse.monitorCharts';
import {
  CH_CONNECTIONS_CRITICAL,
  CH_CONNECTIONS_WARN,
  CH_RATE_KEYS,
  type ClickhouseMonitorModel,
  type ClickhouseMonitorSections,
  type ClickhouseRateKey,
  clickhouseModelOf,
  clickhouseRates,
  MEMORY_CRITICAL,
  MEMORY_WARN,
  partsSeverity,
  REPLICA_DELAY_CRITICAL,
  REPLICA_DELAY_WARN,
  RUNNING_CRITICAL,
  RUNNING_WARN
} from './clickhouse.monitorModel';
import { clickhouseOperations } from './clickhouse.monitorOperations';

const level = (value: number, warn: number, critical: number): HealthAlert['severity'] =>
  value > critical ? 'critical' : value > warn ? 'warn' : 'ok';

function health(model: ClickhouseMonitorModel): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  const g = (key: string) => readOptional(model, key);
  const single = model.server.group === null;

  const memory = g('memoryTrackedMax');
  const memoryLimit = g('maxServerMemory');
  if (memory !== null && memoryLimit !== null && memoryLimit > 0) {
    const percent = (memory / memoryLimit) * 100;
    alerts.push({
      label: 'Memory',
      value: `${Math.round(percent)}%`,
      severity: level(percent, MEMORY_WARN, MEMORY_CRITICAL),
      detail: `${single ? 'The server uses' : 'The busiest replica uses'} ${formatBytes(memory)} of its ${formatBytes(memoryLimit)} memory limit (${Math.round(percent)}%).`,
      card: { key: 'memory', title: 'Memory' }
    });
  } else if (memory !== null) {
    alerts.push({
      label: 'Memory',
      value: formatBytes(memory),
      severity: 'ok',
      card: { key: 'memory', title: 'Memory' }
    });
  }

  const busiest = g('busiestReplicaConnections');
  const limit = g('maxConnections');
  if (busiest !== null && limit !== null && limit > 0) {
    alerts.push({
      label: 'Connections',
      value: `${formatNumber(busiest)}/${formatNumber(limit)}`,
      severity: level((busiest / limit) * 100, CH_CONNECTIONS_WARN, CH_CONNECTIONS_CRITICAL),
      detail: `${single ? 'The server has' : 'The busiest replica has'} ${formatNumber(busiest)} of ${formatNumber(limit)} connections open.`,
      card: { key: 'connections', title: 'Connections' }
    });
  }

  const parts = g('maxPartsInPartition');
  if (parts !== null) {
    const delay = g('partsToDelayInsert');
    const throwAt = g('partsToThrowInsert');
    // The limit the Parts card names too: inserts fail there.
    alerts.push({
      label: 'Max Parts',
      value:
        throwAt !== null ? `${formatNumber(parts)}/${formatNumber(throwAt)}` : formatNumber(parts),
      severity: partsSeverity(parts, delay, throwAt),
      detail:
        delay !== null && throwAt !== null
          ? `A partition has ${formatNumber(parts)} parts. The warning starts at half of ${formatNumber(delay)}, where inserts start to wait; they fail at ${formatNumber(throwAt)}.`
          : `A partition has ${formatNumber(parts)} parts.`,
      card: { key: 'parts', title: 'Parts' }
    });
  }

  // The replicas that answered, on a cluster.
  const down = model.sections?.server?.downReplicas ?? [];
  if (model.server.group !== null) {
    const total = (model.sections?.nodes.length ?? 0) + down.length;
    alerts.push({
      label: 'Replicas',
      value: `${total - down.length}/${total}`,
      severity: down.length > 0 ? 'critical' : 'ok',
      ...(down.length > 0 ? { detail: `${down.join(', ')} did not answer the last sample.` } : {}),
      card: { key: 'members', title: 'Replicas' }
    });
  }

  // As MongoDB: a server with no replicas to lag shows no chip.
  const delay = g('replicaDelaySeconds');
  if (model.server.group !== null && delay !== null) {
    alerts.push({
      label: 'Replica Delay',
      value: delay > 0 ? formatSeconds(delay) : 'None',
      severity: level(delay, REPLICA_DELAY_WARN, REPLICA_DELAY_CRITICAL),
      detail: `A replicated table is ${formatSeconds(delay)} behind its other replicas.`,
      card: { key: 'replicated', title: 'Replicated Tables' }
    });
  }

  const running = g('runningQueries');
  if (running !== null) {
    alerts.push({
      label: 'Running Queries',
      value: formatNumber(running),
      severity: level(running, RUNNING_WARN, RUNNING_CRITICAL),
      detail: `${formatNumber(running)} queries run at once. The Operations view lists them.`,
      card: { key: 'queries', title: 'Queries' }
    });
  }
  return alerts;
}

function header(model: ClickhouseMonitorModel): MonitorHeader {
  const server = model.sections?.server ?? null;
  const sampleMs = model.durationMs !== null ? { sampleMs: model.durationMs } : {};
  if (!server) {
    return {
      host: 'ClickHouse',
      badge: null,
      facts: ['The server details are not available'],
      ...sampleMs
    };
  }
  const replicas = model.sections?.nodes.length ?? 0;
  return {
    host: server.endpoint,
    badge: server.cluster,
    facts: [
      `ClickHouse ${server.version ?? ''}`.trim(),
      server.cluster
        ? `${replicas} replicas, connected to ${server.hostName ?? ''}`
        : `Host: ${server.hostName ?? ''}`,
      ...(server.uptimeSeconds !== null
        ? [`Uptime: ${formatUptime(Math.floor(server.uptimeSeconds))}`]
        : [])
    ],
    ...sampleMs
  };
}

export const clickhouseMonitorAdapter: MonitorAdapter<
  ClickhouseSnapshot,
  ClickhouseRateKey,
  ClickhouseMonitorSections
> = {
  providerId: 'clickhouse',
  toModel: clickhouseModelOf,
  rateKeys: CH_RATE_KEYS,
  computeRates: (_current, samples) => clickhouseRates(samples),
  health,
  header,
  cards: clickhouseCards,
  // The same cadences as MongoDB. The slow sections keep their own floor on the server.
  pollOptions: POLL_OPTIONS,
  charts: clickhouseCharts,
  operations: clickhouseOperations
};
