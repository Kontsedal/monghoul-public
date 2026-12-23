import { clickhouseCharts } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorCharts';
import type { ClickhouseMonitorModel } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorModel';
import { mongodbCharts } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorCharts';
import type { MonitorModel } from '@renderer/features/clusterMonitor/monitorModel';
import { postgresqlCharts } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorCharts';
import type { PostgresqlMonitorModel } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorModel';
import { describe, expect, it } from 'vitest';

const model = (gauges: Record<string, number>, counters: Record<string, number> = {}) =>
  ({
    server: { host: 'h', version: '1', engine: '', process: '', uptimeSeconds: 1, group: null },
    gauges,
    counters,
    members: [],
    unavailable: [],
    collectedAt: '2026-11-06T12:00:00Z',
    durationMs: null
  }) as MonitorModel;

describe('each engine reads its charts from the model and the rates', () => {
  it('MongoDB: sums reads and writes, the cache as a share, the eviction line', () => {
    const reading = mongodbCharts.read(
      model({ cacheSize: 1000, cacheUsed: 760, dirtyBytes: 20, connectionsCurrent: 159 }),
      { command: 611, query: 171, getmore: 64.8, insert: 21.2, update: 47.6, delete: 6.6 }
    );
    expect(reading.values['ops.reads']).toBeCloseTo(235.8);
    expect(reading.values['ops.writes']).toBeCloseTo(75.4);
    expect(reading.values['cache.used']).toBe(76);
    expect(reading.values['cache.dirty']).toBe(2);
    expect(reading.limits?.['cache']).toEqual({ value: 80, label: 'Eviction 80%' });
    // Before the first rate: no line, never a zero.
    const first = mongodbCharts.read(model({ connectionsCurrent: 3 }), null);
    expect(first.values['ops.reads']).toBeNull();
    expect(first.values['cache.used']).toBeNull();
    expect(first.limits).toBeUndefined();
  });

  it('PostgreSQL: the hit ratio of the last interval only, and the connection limit', () => {
    const m = model(
      { maxConnections: 200, reservedConnections: 3, active: 14 },
      {
        blocksHit: 990,
        blocksRead: 10
      }
    ) as unknown as PostgresqlMonitorModel;
    expect(postgresqlCharts.read(m, null).values['cache.hit']).toBeNull();
    const reading = postgresqlCharts.read(m, { blocksHit: 991, blocksRead: 9 });
    expect(reading.values['cache.hit']).toBeCloseTo(99.1);
    expect(reading.values['sessions.active']).toBe(14);
    // Every backend against the limit, so the limit line has a line to meet.
    expect(
      postgresqlCharts.read(model({ backends: 88 }) as never, null).values['sessions.connected']
    ).toBe(88);
    expect(reading.limits?.['sessions']).toEqual({ value: 197, label: 'Limit 197' });
  });

  it('ClickHouse: the busiest replica against its memory limit', () => {
    const m = model({
      memoryTrackedMax: 10,
      maxServerMemory: 50
    }) as unknown as ClickhouseMonitorModel;
    const reading = clickhouseCharts.read(m, { selects: 2400, failed: 1.4 });
    expect(reading.values['memory.busiest']).toBe(10);
    expect(reading.values['queries.selects']).toBe(2400);
    expect(reading.values['queries.inserts']).toBeNull();
    expect(reading.limits?.['memory']?.value).toBe(50);
  });

  it('ClickHouse: one node says "this server" for its memory, a cluster keeps the spec unit', () => {
    const single = model({ memoryTrackedMax: 10 }) as unknown as ClickhouseMonitorModel;
    expect(clickhouseCharts.read(single, null).units).toEqual({ memory: 'this server' });
    const clustered = {
      ...single,
      server: { ...single.server, group: 'prod' }
    } as ClickhouseMonitorModel;
    expect(clickhouseCharts.read(clustered, null).units).toBeUndefined();
  });
});
