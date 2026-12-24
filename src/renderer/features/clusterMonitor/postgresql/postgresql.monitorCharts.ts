/**
 * PostgreSQL's overview charts. A rate the adapter's own policy left out (a reset, a
 * restart, a first sample) is `null`, so the line breaks rather than drawing a drop to zero.
 */

import { formatBytes, formatNumber, formatRate, readOptional } from '../clusterMonitor.helpers';
import type { MonitorChartsSpec, MonitorRates } from '../monitorModel';
import {
  CACHE_HIT_WARN,
  cacheHitPercent,
  formatHitPercent,
  ordinaryConnectionLimit,
  type PostgresqlMonitorModel,
  type PostgresqlMonitorSections
} from './postgresql.monitorModel';

function read(model: PostgresqlMonitorModel, rates: MonitorRates | null) {
  const rate = (key: string) => rates?.[key] ?? null;
  const hit = cacheHitPercent(model, rates);
  const limit = ordinaryConnectionLimit(model);
  return {
    values: {
      'xact.commits': rate('xactCommit'),
      'xact.rollbacks': rate('xactRollback'),
      /* Every backend against the limit: the state counts alone cover a plain role's own
         sessions only, and two lines at half height under a 190/197 chip would hide the pressure.
         */
      'sessions.connected': readOptional(model, 'backends'),
      'sessions.active': readOptional(model, 'active'),
      'sessions.idle': readOptional(model, 'idle'),
      'sessions.idleInTransaction': readOptional(model, 'idleInTransaction'),
      // Only the hit ratio over the last interval: the one since the reset barely moves.
      'cache.hit': hit?.recent ? hit.percent : null,
      'wal.bytes': rate('walBytes')
    },
    limits: {
      ...(limit !== null && limit > 0
        ? { sessions: { value: limit, label: `Limit ${formatNumber(limit)}` } }
        : {}),
      cache: { value: CACHE_HIT_WARN, label: `Warning ${CACHE_HIT_WARN}%` }
    }
  };
}

export const postgresqlCharts: MonitorChartsSpec<PostgresqlMonitorSections> = {
  specs: [
    {
      key: 'xact',
      title: 'Transactions',
      unit: 'per sec',
      format: formatRate,
      series: [
        { key: 'xact.commits', label: 'Commits' },
        { key: 'xact.rollbacks', label: 'Rollbacks' }
      ]
    },
    {
      key: 'sessions',
      title: 'Sessions',
      unit: 'open',
      format: formatNumber,
      series: [
        { key: 'sessions.connected', label: 'Connected' },
        { key: 'sessions.active', label: 'Active' },
        { key: 'sessions.idle', label: 'Idle' },
        { key: 'sessions.idleInTransaction', label: 'Idle in transaction' }
      ]
    },
    {
      key: 'cache',
      title: 'Cache Hit',
      unit: '% of block reads',
      format: formatHitPercent,
      range: 'fit',
      ceiling: 100,
      minSpan: 1,
      series: [{ key: 'cache.hit', label: 'Hit ratio' }]
    },
    {
      key: 'wal',
      title: 'WAL',
      unit: 'bytes per sec',
      format: (value) => `${formatBytes(value)}/s`,
      bytes: true,
      series: [{ key: 'wal.bytes', label: 'Written' }]
    }
  ],
  read
};
