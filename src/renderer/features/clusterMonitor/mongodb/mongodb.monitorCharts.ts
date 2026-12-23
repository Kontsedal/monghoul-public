/**
 * MongoDB's overview charts: the four numbers someone watches over minutes rather than
 * reads once. Each chart's lines share a unit, so they share an axis.
 *
 * Reads and writes are sums of the opcounters, because six lines in one chart need six colours
 * and a legend nobody reads; the Operations card below still has every opcounter.
 */

import { formatBytes, formatNumber, formatRate, readOptional } from '../clusterMonitor.helpers';
import type { MonitorChartsSpec, MonitorModel, MonitorRates } from '../monitorModel';

const percent = (value: number) => `${Math.round(value)}%`;
const perSecond = (value: number) => `${formatBytes(value)}/s`;

/** WiredTiger's background eviction starts at 80% of the cache (`eviction_target`). */
const EVICTION_TARGET = 80;

function read(model: MonitorModel, rates: MonitorRates | null) {
  const rate = (key: string) => rates?.[key] ?? null;
  const sum = (...keys: string[]) => {
    const parts = keys.map(rate);
    return parts.some((part) => part === null)
      ? null
      : parts.reduce<number>((a, b) => a + (b ?? 0), 0);
  };
  const size = readOptional(model, 'cacheSize');
  const used = readOptional(model, 'cacheUsed');
  const dirty = readOptional(model, 'dirtyBytes');
  const share = (value: number | null) =>
    value !== null && size !== null && size > 0 ? (value / size) * 100 : null;
  return {
    values: {
      'ops.commands': rate('command'),
      'ops.reads': sum('query', 'getmore'),
      'ops.writes': sum('insert', 'update', 'delete'),
      'connections.current': readOptional(model, 'connectionsCurrent'),
      'cache.used': share(used),
      'cache.dirty': share(dirty),
      'network.in': rate('netIn'),
      'network.out': rate('netOut')
    },
    ...(size !== null && size > 0
      ? { limits: { cache: { value: EVICTION_TARGET, label: 'Eviction 80%' } } }
      : {})
  };
}

export const mongodbCharts: MonitorChartsSpec = {
  specs: [
    {
      key: 'ops',
      title: 'Operations',
      unit: 'per sec',
      format: formatRate,
      series: [
        { key: 'ops.commands', label: 'Commands' },
        { key: 'ops.reads', label: 'Reads' },
        { key: 'ops.writes', label: 'Writes' }
      ]
    },
    {
      key: 'connections',
      title: 'Connections',
      unit: 'open',
      // A count, so `1`, not the rate format's `1.0`.
      format: formatNumber,
      series: [{ key: 'connections.current', label: 'Current' }]
    },
    {
      key: 'cache',
      title: 'WiredTiger Cache',
      unit: '% of the cache',
      format: percent,
      range: 'percent',
      series: [
        { key: 'cache.used', label: 'Used' },
        { key: 'cache.dirty', label: 'Dirty' }
      ]
    },
    {
      key: 'network',
      title: 'Network',
      unit: 'bytes per sec',
      format: perSecond,
      bytes: true,
      series: [
        { key: 'network.in', label: 'In' },
        { key: 'network.out', label: 'Out' }
      ]
    }
  ],
  read
};
