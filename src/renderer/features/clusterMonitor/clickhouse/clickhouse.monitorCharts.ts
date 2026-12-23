/**
 * ClickHouse's overview charts. The rates are sums over the replicas that answered, as the
 * cards' are; the memory line is the busiest replica, because the limit is per replica. A server
 * that belongs to no cluster has one node, so its memory chart says "this server" instead.
 */

import { formatBytes, formatRate, readOptional } from '../clusterMonitor.helpers';
import type { MonitorChartReading, MonitorChartsSpec, MonitorRates } from '../monitorModel';
import {
  type ClickhouseMonitorModel,
  type ClickhouseMonitorSections,
  isSingleServer
} from './clickhouse.monitorModel';

const perSecond = (value: number) => `${formatBytes(value)}/s`;

function read(model: ClickhouseMonitorModel, rates: MonitorRates | null): MonitorChartReading {
  const rate = (key: string) => rates?.[key] ?? null;
  const limit = readOptional(model, 'maxServerMemory');
  return {
    values: {
      'queries.selects': rate('selects'),
      'queries.inserts': rate('inserts'),
      'queries.failed': rate('failed'),
      'memory.busiest': readOptional(model, 'memoryTrackedMax'),
      'rows.read': rate('selectedRows'),
      'rows.inserted': rate('insertedRows'),
      'network.received': rate('received'),
      'network.sent': rate('sent')
    },
    ...(limit !== null && limit > 0
      ? { limits: { memory: { value: limit, label: `Limit ${formatBytes(limit)}` } } }
      : {}),
    ...(isSingleServer(model) ? { units: { memory: 'this server' } } : {})
  };
}

export const clickhouseCharts: MonitorChartsSpec<ClickhouseMonitorSections> = {
  specs: [
    {
      key: 'queries',
      title: 'Queries',
      unit: 'per sec',
      format: formatRate,
      series: [
        { key: 'queries.selects', label: 'Selects' },
        { key: 'queries.inserts', label: 'Inserts' },
        { key: 'queries.failed', label: 'Failed' }
      ]
    },
    {
      key: 'memory',
      title: 'Memory',
      unit: 'busiest replica',
      format: formatBytes,
      bytes: true,
      series: [{ key: 'memory.busiest', label: 'Tracked' }]
    },
    {
      key: 'rows',
      title: 'Rows',
      unit: 'per sec',
      format: formatRate,
      series: [
        { key: 'rows.read', label: 'Read' },
        { key: 'rows.inserted', label: 'Inserted' }
      ]
    },
    {
      key: 'network',
      title: 'Network',
      unit: 'bytes per sec',
      format: perSecond,
      bytes: true,
      series: [
        { key: 'network.received', label: 'Received' },
        { key: 'network.sent', label: 'Sent' }
      ]
    }
  ],
  read
};
