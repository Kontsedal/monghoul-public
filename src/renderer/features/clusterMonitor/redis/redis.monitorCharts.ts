/**
 * Redis's overview charts: commands, memory against `maxmemory`, hits and misses,
 * and the network. A rate across a restart or a `CONFIG RESETSTAT` is left out by the adapter's
 * own rate policy, so the line breaks there.
 */

import { formatBytes, formatRate, readOptional } from '../clusterMonitor.helpers';
import type { MonitorChartsSpec, MonitorRates } from '../monitorModel';
import type { RedisMonitorModel, RedisMonitorSections } from './redis.monitorModel';

const perSecond = (value: number) => `${formatBytes(value)}/s`;

function read(model: RedisMonitorModel, rates: MonitorRates | null) {
  const rate = (key: string) => rates?.[key] ?? null;
  const max = readOptional(model, 'maxMemory');
  return {
    values: {
      'commands.all': rate('commands'),
      'memory.used': readOptional(model, 'usedMemory'),
      'lookups.hits': rate('hits'),
      'lookups.misses': rate('misses'),
      'network.in': rate('netIn'),
      'network.out': rate('netOut')
    },
    ...(max !== null
      ? { limits: { memory: { value: max, label: `maxmemory ${formatBytes(max)}` } } }
      : {})
  };
}

export const redisCharts: MonitorChartsSpec<RedisMonitorSections> = {
  specs: [
    {
      key: 'commands',
      title: 'Commands',
      unit: 'per sec',
      format: formatRate,
      series: [{ key: 'commands.all', label: 'Commands' }]
    },
    {
      key: 'memory',
      title: 'Memory',
      unit: 'used',
      format: formatBytes,
      bytes: true,
      series: [{ key: 'memory.used', label: 'Used' }]
    },
    {
      key: 'lookups',
      title: 'Hits and Misses',
      unit: 'per sec',
      format: formatRate,
      series: [
        { key: 'lookups.hits', label: 'Hits' },
        { key: 'lookups.misses', label: 'Misses' }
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
