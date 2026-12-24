import { clickhouseMonitorAdapter } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorAdapter';
import {
  adapterFor,
  defaultMonitorAdapter,
  loadAdapter
} from '@renderer/features/clusterMonitor/clusterMonitor.adapter';
import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import { postgresqlMonitorAdapter } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter';
import { describe, expect, it } from 'vitest';

describe('adapterFor and loadAdapter', () => {
  it('serves MongoDB its adapter at once: it is the default', () => {
    expect(adapterFor('mongodb')).toBe(mongodbMonitorAdapter);
    expect(defaultMonitorAdapter).toBe(mongodbMonitorAdapter);
  });

  it('loads PostgreSQL and ClickHouse with their first tab, once', async () => {
    const first = loadAdapter('postgresql');
    // Two tabs that open together share one load.
    expect(loadAdapter('postgresql')).toBe(first);
    expect(await first).toBe(postgresqlMonitorAdapter);
    expect(adapterFor('postgresql')).toBe(postgresqlMonitorAdapter);
    expect(await loadAdapter('clickhouse')).toBe(clickhouseMonitorAdapter);
    expect(adapterFor('clickhouse')?.providerId).toBe('clickhouse');
    expect(await loadAdapter('mongodb')).toBe(mongodbMonitorAdapter);
  });

  it('refuses a provider with no Cluster Monitor, by name', async () => {
    expect(() => adapterFor('sqlite')).toThrow(
      'The Cluster Monitor has no adapter for the provider "sqlite"'
    );
    // An inherited property name is not a provider.
    expect(() => adapterFor('toString')).toThrow(/no adapter for the provider "toString"/);
    await expect(loadAdapter('constructor')).rejects.toThrow(/no adapter for the provider/);
  });
});
