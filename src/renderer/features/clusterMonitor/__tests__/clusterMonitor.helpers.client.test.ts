/**
 * The 32 pure-function cases from `clusterMonitor.controller.client.test.ts`, moved with
 * their functions (the corollary — a derivation that leaves the controller
 * takes its coverage with it). Assertions are unchanged; only the import path and
 * the fixture builder moved.
 *
 * `computeRate` gains cases it never had: it was module-private in the hook, so it
 * was only ever exercised through the controller's `rates` memo.
 */

import {
  computeRate,
  computeRates,
  formatBytes,
  formatNumber,
  formatRate,
  formatUptime,
  getRateSparkData,
  getRateSparkTimestamps,
  getSparkData,
  getSparkTimestamps,
  type HistoryEntry,
  MAX_HISTORY,
  POLL_OPTIONS,
  type ServerStatus
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { MonitorModel, Sample } from '@renderer/features/clusterMonitor/monitorModel';
import { describe, expect, it } from 'vitest';

function makeServerStatus(overrides: Partial<ServerStatus> = {}): ServerStatus {
  return {
    host: 'localhost:27017',
    version: '7.0.0',
    uptime: 86400,
    localTime: new Date(0).toISOString(),
    process: 'mongod',
    storageEngine: 'wiredTiger',
    connections: { current: 10, available: 990, totalCreated: 100 },
    memory: { resident: 512, virtual: 2048 },
    opcounters: {
      insert: 1000,
      query: 5000,
      update: 2000,
      delete: 500,
      getmore: 300,
      command: 10000
    },
    network: { bytesIn: 1048576, bytesOut: 2097152, numRequests: 50000 },
    globalLock: {
      currentQueue: { total: 0, readers: 0, writers: 0 },
      activeClients: { total: 5, readers: 3, writers: 2 }
    },
    wiredTiger: {
      cacheSize: 1073741824,
      cacheUsed: 536870912,
      dirtyBytes: 1048576,
      pagesRead: 10000,
      pagesWritten: 5000,
      evictedUnmodified: 100,
      evictedModified: 50,
      readTicketsAvailable: 120,
      readTicketsTotal: 128,
      writeTicketsAvailable: 120,
      writeTicketsTotal: 128
    },
    cursors: { open: 5, noTimeout: 0, timedOut: 2 },
    documentMetrics: { returned: 100000, inserted: 1000, updated: 2000, deleted: 500 },
    queryExecutor: { scanned: 50000, scannedObjects: 30000 },
    replication: null,
    collectedAt: new Date(0).toISOString(),
    ...overrides
  };
}

const queriesAt = (query: number) =>
  makeServerStatus({
    opcounters: { insert: 0, query, update: 0, delete: 0, getmore: 0, command: 0 }
  });

describe('constants', () => {
  it('offers the six poll cadences the toolbar renders', () => {
    // User-visible strings and the values written to the tab row.
    expect(POLL_OPTIONS).toEqual([
      { label: '1s', value: 1000 },
      { label: '2s', value: 2000 },
      { label: '5s', value: 5000 },
      { label: '10s', value: 10000 },
      { label: '30s', value: 30000 },
      { label: '60s', value: 60000 }
    ]);
  });

  it('keeps 30 samples of history', () => {
    expect(MAX_HISTORY).toBe(30);
  });
});

describe('formatUptime', () => {
  it('formats seconds only', () => {
    expect(formatUptime(45)).toBe('45s');
  });

  it('formats minutes and seconds', () => {
    expect(formatUptime(125)).toBe('2m 5s');
  });

  it('formats hours and minutes', () => {
    expect(formatUptime(3661)).toBe('1h 1m');
  });

  it('formats days, hours and minutes', () => {
    expect(formatUptime(90061)).toBe('1d 1h 1m');
  });

  it('formats 0 seconds', () => {
    expect(formatUptime(0)).toBe('0s');
  });
});

describe('formatNumber', () => {
  it('formats small numbers with locale', () => {
    expect(formatNumber(999)).toBe('999');
  });

  it('formats thousands with K suffix', () => {
    expect(formatNumber(1500)).toBe('1.5K');
  });

  it('formats millions with M suffix', () => {
    expect(formatNumber(2500000)).toBe('2.5M');
  });

  it('formats billions with B suffix', () => {
    expect(formatNumber(3000000000)).toBe('3.0B');
  });
});

describe('formatBytes', () => {
  it('formats bytes', () => {
    expect(formatBytes(500)).toBe('500 B');
  });

  it('formats kilobytes', () => {
    expect(formatBytes(2048)).toBe('2.0 KB');
  });

  it('formats megabytes', () => {
    expect(formatBytes(5242880)).toBe('5.0 MB');
  });

  it('formats gigabytes', () => {
    expect(formatBytes(2147483648)).toBe('2.0 GB');
  });

  it('rounds large KB values', () => {
    expect(formatBytes(102400)).toBe('100 KB');
  });

  it('rounds large MB values', () => {
    expect(formatBytes(104857600)).toBe('100 MB');
  });

  it('rounds large GB values', () => {
    expect(formatBytes(107374182400)).toBe('100 GB');
  });
});

describe('formatRate', () => {
  it('formats zero', () => {
    expect(formatRate(0)).toBe('0');
  });

  it('formats small values with one decimal', () => {
    expect(formatRate(5.25)).toBe('5.3');
  });

  it('formats medium values with one decimal', () => {
    expect(formatRate(15.7)).toBe('15.7');
  });

  it('rounds large values', () => {
    expect(formatRate(150)).toBe('150');
  });

  it('formats thousands', () => {
    expect(formatRate(5000)).toBe('5.0K');
  });

  it('formats millions', () => {
    expect(formatRate(2000000)).toBe('2.0M');
  });
});

describe('computeRate', () => {
  // Net-new: private to the hook's module, so only ever reached through `rates`.
  it('is 0 with fewer than two samples', () => {
    expect(computeRate([], (d) => d.opcounters.query)).toBe(0);
    expect(
      computeRate([{ timestamp: 1000, data: queriesAt(100) }], (d) => d.opcounters.query)
    ).toBe(0);
  });

  it('divides the delta by the elapsed seconds', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: queriesAt(100) },
      { timestamp: 3000, data: queriesAt(200) }
    ];
    expect(computeRate(history, (d) => d.opcounters.query)).toBe(50);
  });

  it('uses only the last two samples', () => {
    const history: HistoryEntry[] = [
      { timestamp: 0, data: queriesAt(0) },
      { timestamp: 1000, data: queriesAt(100) },
      { timestamp: 2000, data: queriesAt(200) }
    ];
    expect(computeRate(history, (d) => d.opcounters.query)).toBe(100);
  });

  it('is 0 for a non-positive time delta', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: queriesAt(100) },
      { timestamp: 1000, data: queriesAt(200) }
    ];
    expect(computeRate(history, (d) => d.opcounters.query)).toBe(0);
  });

  it('clamps a counter reset to 0 rather than reporting a negative rate', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: queriesAt(200) },
      { timestamp: 3000, data: queriesAt(100) }
    ];
    expect(computeRate(history, (d) => d.opcounters.query)).toBe(0);
  });
});

describe('getSparkData', () => {
  it('returns empty array for empty history', () => {
    expect(getSparkData([], (d) => d.connections.current)).toEqual([]);
  });

  it('extracts values using getter', () => {
    const history: HistoryEntry[] = [
      {
        timestamp: 1000,
        data: makeServerStatus({ connections: { current: 5, available: 95, totalCreated: 10 } })
      },
      {
        timestamp: 2000,
        data: makeServerStatus({ connections: { current: 8, available: 92, totalCreated: 15 } })
      }
    ];
    expect(getSparkData(history, (d) => d.connections.current)).toEqual([5, 8]);
  });
});

describe('getSparkTimestamps', () => {
  it('returns empty array for empty history', () => {
    expect(getSparkTimestamps([])).toEqual([]);
  });

  it('extracts timestamps', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: makeServerStatus() },
      { timestamp: 2000, data: makeServerStatus() }
    ];
    expect(getSparkTimestamps(history)).toEqual([1000, 2000]);
  });
});

describe('getRateSparkData', () => {
  it('returns empty array for < 2 entries', () => {
    const history: HistoryEntry[] = [{ timestamp: 1000, data: makeServerStatus() }];
    expect(getRateSparkData(history, (d) => d.opcounters.query)).toEqual([]);
  });

  it('computes rates between consecutive entries', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: queriesAt(100) },
      { timestamp: 3000, data: queriesAt(200) } // 2 seconds later
    ];
    expect(getRateSparkData(history, (d) => d.opcounters.query)).toEqual([50]); // 100 / 2s
  });

  it('returns 0 for zero time delta', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: makeServerStatus() },
      { timestamp: 1000, data: makeServerStatus() }
    ];
    expect(getRateSparkData(history, (d) => d.opcounters.query)).toEqual([0]);
  });

  it('clamps negative deltas to 0', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: queriesAt(200) },
      { timestamp: 3000, data: queriesAt(100) }
    ];
    expect(getRateSparkData(history, (d) => d.opcounters.query)).toEqual([0]);
  });
});

describe('getRateSparkTimestamps', () => {
  it('returns empty array for < 2 entries', () => {
    expect(getRateSparkTimestamps([{ timestamp: 1000, data: makeServerStatus() }])).toEqual([]);
  });

  it('returns timestamps starting from second entry', () => {
    const history: HistoryEntry[] = [
      { timestamp: 1000, data: makeServerStatus() },
      { timestamp: 2000, data: makeServerStatus() },
      { timestamp: 3000, data: makeServerStatus() }
    ];
    expect(getRateSparkTimestamps(history)).toEqual([2000, 3000]);
  });
});

/** A model sample with one counter and one gauge, for the by-key reads. */
function modelAt(timestamp: number, queries: number, connections = 1): Sample<MonitorModel> {
  return {
    timestamp,
    data: {
      server: {
        host: 'h',
        version: '1',
        engine: 'e',
        process: 'p',
        uptimeSeconds: 0,
        group: null
      },
      gauges: { connections },
      counters: { query: queries },
      members: [],
      unavailable: [],
      collectedAt: new Date(timestamp).toISOString(),
      durationMs: null
    }
  };
}

describe('computeRate by key', () => {
  it('is 0 with fewer than two samples', () => {
    expect(computeRate([], 'query')).toBe(0);
    expect(computeRate([modelAt(1000, 100)], 'query')).toBe(0);
  });

  it('divides the delta of the keyed counter by the elapsed seconds', () => {
    expect(computeRate([modelAt(1000, 100), modelAt(3000, 200)], 'query')).toBe(50);
  });

  it('is 0 for a non-positive time delta', () => {
    expect(computeRate([modelAt(1000, 100), modelAt(1000, 200)], 'query')).toBe(0);
  });

  it('clamps a counter reset to 0', () => {
    expect(computeRate([modelAt(1000, 200), modelAt(3000, 100)], 'query')).toBe(0);
  });

  it('reads a gauge by key, and a key no sample reports as 0', () => {
    expect(computeRate([modelAt(1000, 0, 4), modelAt(2000, 0, 6)], 'connections')).toBe(2);
    expect(computeRate([modelAt(1000, 1), modelAt(2000, 9)], 'absent')).toBe(0);
  });
});

describe('computeRates', () => {
  it('rates each key, and rates 0 a counter the current sample does not report', () => {
    const samples = [modelAt(1000, 100), modelAt(3000, 200)];
    expect(computeRates(['query', 'absent'], samples[1]!.data, samples)).toEqual({
      query: 50,
      absent: 0
    });
  });
});
