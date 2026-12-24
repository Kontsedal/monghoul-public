/**
 * The MongoDB adapter against the code it replaced.
 *
 * The rates and the health strip were inline computeds in `clusterMonitor.controller.ts`. The
 * oracles below are those computeds, copied as they stood before the lift, and every case feeds
 * the same samples to both. The card rows are pinned by key and order; their markup is pinned by
 * `clusterMonitor.pin.client.test.tsx`.
 */
import {
  computeRate,
  computeRates,
  formatNumber,
  type HistoryEntry,
  type ServerStatus,
  toModelSamples
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import { mongodbMonitorAdapter as adapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import type {
  HealthAlert,
  MetricCardSpec,
  MetricItemSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import {
  type Operation,
  operationMatches,
  toNeutralOperation
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_OPS,
  IDLE_SERVER_STATUS,
  idleServerStatus,
  movingServerStatus,
  SERVER_STATUS
} from '../../../../../../.storybook/fixtures/monitoring';

// The oracles: the controller's computeds before the monitor adapter existed.

function oldRates(current: ServerStatus, h: HistoryEntry[]) {
  return {
    insert: computeRate(h, (d) => d.opcounters.insert),
    query: computeRate(h, (d) => d.opcounters.query),
    update: computeRate(h, (d) => d.opcounters.update),
    delete: computeRate(h, (d) => d.opcounters.delete),
    getmore: computeRate(h, (d) => d.opcounters.getmore),
    command: computeRate(h, (d) => d.opcounters.command),
    netIn: computeRate(h, (d) => d.network.bytesIn),
    netOut: computeRate(h, (d) => d.network.bytesOut),
    requests: computeRate(h, (d) => d.network.numRequests),
    docsReturned: computeRate(h, (d) => d.documentMetrics.returned),
    docsInserted: computeRate(h, (d) => d.documentMetrics.inserted),
    docsUpdated: computeRate(h, (d) => d.documentMetrics.updated),
    docsDeleted: computeRate(h, (d) => d.documentMetrics.deleted),
    wtPagesRead: current.wiredTiger ? computeRate(h, (d) => d.wiredTiger?.pagesRead ?? 0) : 0,
    wtPagesWritten: current.wiredTiger ? computeRate(h, (d) => d.wiredTiger?.pagesWritten ?? 0) : 0,
    keysScanned: computeRate(h, (d) => d.queryExecutor.scanned),
    docsScanned: computeRate(h, (d) => d.queryExecutor.scannedObjects)
  };
}

/** The three fields the old computed had; `detail` and `card` sit beside them. */
function plainAlerts(alerts: HealthAlert[]): HealthAlert[] {
  return alerts.map(({ label, value, severity }) => ({ label, value, severity }));
}

function oldHealth(current: ServerStatus): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  const cacheUsed = current.wiredTiger?.cacheUsed ?? 0;
  const cacheMax = current.wiredTiger?.cacheSize ?? 1;
  const cachePct = cacheMax > 0 ? Math.round((cacheUsed / cacheMax) * 100) : 0;
  alerts.push({
    label: 'Cache',
    value: `${cachePct}%`,
    severity: cachePct > 90 ? 'critical' : cachePct > 75 ? 'warn' : 'ok'
  });
  const connCurrent = current.connections?.current ?? 0;
  const connAvailable = current.connections?.available ?? 1;
  const connTotal = connCurrent + connAvailable;
  const connPct = connTotal > 0 ? Math.round((connCurrent / connTotal) * 100) : 0;
  alerts.push({
    label: 'Connections',
    value: `${formatNumber(connCurrent)}/${formatNumber(connTotal)}`,
    severity: connPct > 80 ? 'critical' : connPct > 60 ? 'warn' : 'ok'
  });
  if (current.replication?.members) {
    const maxLag = Math.max(0, ...current.replication.members.map((m) => m.lagSeconds ?? 0));
    if (maxLag > 0 || current.replication.members.length > 1) {
      alerts.push({
        label: 'Max Lag',
        value: maxLag > 0 ? `${maxLag}s` : 'None',
        severity: maxLag > 30 ? 'critical' : maxLag > 10 ? 'warn' : 'ok'
      });
    }
  }
  const lockQueue =
    (current.globalLock?.currentQueue?.readers ?? 0) +
    (current.globalLock?.currentQueue?.writers ?? 0);
  alerts.push({
    label: 'Lock Queue',
    value: String(lockQueue),
    severity: lockQueue > 5 ? 'critical' : lockQueue > 0 ? 'warn' : 'ok'
  });
  const activeOps = current.globalLock?.activeClients?.total ?? 0;
  alerts.push({
    label: 'Active Ops',
    value: String(activeOps),
    severity: activeOps > 500 ? 'critical' : activeOps > 100 ? 'warn' : 'ok'
  });
  return alerts;
}

const replicaSet = SERVER_STATUS as ServerStatus;
const idle = IDLE_SERVER_STATUS as ServerStatus;

/** A ring buffer as the controller builds it: one entry per sample, stamped by `collectedAt`. */
function historyOf(samples: ServerStatus[]): HistoryEntry[] {
  return samples.map((data) => ({ timestamp: new Date(data.collectedAt).getTime(), data }));
}

function newRates(h: HistoryEntry[]) {
  const current = h[h.length - 1]!.data;
  return computeRates(
    adapter.rateKeys,
    adapter.toModel(current),
    toModelSamples(h, adapter.toModel)
  );
}

function moving(count: number): ServerStatus[] {
  const next = movingServerStatus();
  return [replicaSet, ...Array.from({ length: count - 1 }, () => next() as ServerStatus)];
}

function idling(count: number): ServerStatus[] {
  const next = idleServerStatus();
  return [idle, ...Array.from({ length: count - 1 }, () => next() as ServerStatus)];
}

/** A status with whole sections dropped, as the client integration suite crafts it. */
function withoutSections(status: ServerStatus, ...sections: string[]): ServerStatus {
  const kept = Object.entries(status).filter(([name]) => !sections.includes(name));
  return Object.fromEntries(kept) as unknown as ServerStatus;
}

const withStatus = (overrides: Partial<ServerStatus>): ServerStatus => ({
  ...replicaSet,
  ...overrides
});

describe('mongodbMonitorAdapter: the 17 rates', () => {
  it('names the 17 counters the controller rated', () => {
    expect([...adapter.rateKeys]).toEqual(Object.keys(oldRates(replicaSet, [])));
  });

  it('equals the old computeds over the replica-set fixture fed twice', () => {
    const h = historyOf(moving(2));
    const rates = newRates(h);
    expect(rates).toEqual(oldRates(h[1]!.data, h));
    // Not a vacuous pass: the moving fixture moves every counter.
    expect(Object.values(rates).filter((value) => value > 0).length).toBeGreaterThanOrEqual(15);
  });

  it('equals the old computeds over a longer walk, using only the last two samples', () => {
    const h = historyOf(moving(6));
    expect(newRates(h)).toEqual(oldRates(h[5]!.data, h));
  });

  it('equals the old computeds on an idle server', () => {
    const h = historyOf(idling(3));
    expect(newRates(h)).toEqual(oldRates(h[2]!.data, h));
  });

  it('is all zero with one sample', () => {
    const h = historyOf([replicaSet]);
    expect(newRates(h)).toEqual(oldRates(replicaSet, h));
    expect(Object.values(newRates(h)).every((value) => value === 0)).toBe(true);
  });

  it('rates the WiredTiger counters 0 when the current sample has no WiredTiger section', () => {
    const [first, second] = moving(2);
    const h = historyOf([first!, { ...second!, wiredTiger: null }]);
    const rates = newRates(h);
    expect(rates).toEqual(oldRates(h[1]!.data, h));
    expect(rates.wtPagesRead).toBe(0);
    expect(rates.wtPagesWritten).toBe(0);
  });

  it('reads an earlier sample without the section as 0, as the old getter did', () => {
    const [first, second] = moving(2);
    const h = historyOf([{ ...first!, wiredTiger: null }, second!]);
    expect(newRates(h)).toEqual(oldRates(h[1]!.data, h));
  });
});

describe('mongodbMonitorAdapter: the five health alerts', () => {
  const health = (status: ServerStatus) => adapter.health(adapter.toModel(status), null);

  it.each([
    ['the replica-set fixture', replicaSet],
    ['the idle fixture', idle],
    [
      'a standalone with no WiredTiger section',
      withStatus({ wiredTiger: null, replication: null })
    ],
    [
      'a sample with no connections and no lock section',
      withoutSections(withStatus({ wiredTiger: null }), 'connections', 'globalLock')
    ]
  ])('equals the old computed for %s', (_name, status) => {
    expect(plainAlerts(health(status))).toEqual(oldHealth(status));
  });

  const cacheAt = (percent: number) =>
    withStatus({ wiredTiger: { ...replicaSet.wiredTiger!, cacheSize: 100, cacheUsed: percent } });
  const connectionsAt = (percent: number) =>
    withStatus({ connections: { current: percent, available: 100 - percent, totalCreated: 1 } });
  const lagAt = (seconds: number) =>
    withStatus({
      replication: {
        ...replicaSet.replication!,
        members: replicaSet.replication!.members.map((m, i) => ({
          ...m,
          lagSeconds: i === 2 ? seconds : 0
        }))
      }
    });
  const queueAt = (depth: number) =>
    withStatus({
      globalLock: {
        ...replicaSet.globalLock,
        currentQueue: { total: depth, readers: depth, writers: 0 }
      }
    });
  const activeAt = (count: number) =>
    withStatus({
      globalLock: {
        ...replicaSet.globalLock,
        activeClients: { total: count, readers: count, writers: 0 }
      }
    });

  const severityOf = (status: ServerStatus, label: string) =>
    health(status).find((alert) => alert.label === label);

  it.each([
    ['Cache', cacheAt, 75, '75%', 'ok'],
    ['Cache', cacheAt, 76, '76%', 'warn'],
    ['Cache', cacheAt, 90, '90%', 'warn'],
    ['Cache', cacheAt, 91, '91%', 'critical'],
    ['Connections', connectionsAt, 60, '60/100', 'ok'],
    ['Connections', connectionsAt, 61, '61/100', 'warn'],
    ['Connections', connectionsAt, 80, '80/100', 'warn'],
    ['Connections', connectionsAt, 81, '81/100', 'critical'],
    ['Max Lag', lagAt, 0, 'None', 'ok'],
    ['Max Lag', lagAt, 10, '10s', 'ok'],
    ['Max Lag', lagAt, 11, '11s', 'warn'],
    ['Max Lag', lagAt, 30, '30s', 'warn'],
    ['Max Lag', lagAt, 31, '31s', 'critical'],
    ['Lock Queue', queueAt, 0, '0', 'ok'],
    ['Lock Queue', queueAt, 1, '1', 'warn'],
    ['Lock Queue', queueAt, 5, '5', 'warn'],
    ['Lock Queue', queueAt, 6, '6', 'critical'],
    ['Active Ops', activeAt, 100, '100', 'ok'],
    ['Active Ops', activeAt, 101, '101', 'warn'],
    ['Active Ops', activeAt, 500, '500', 'warn'],
    ['Active Ops', activeAt, 501, '501', 'critical']
  ] as const)('%s at %s reads %s (%s)', (label, build, input, value, severity) => {
    const status = build(input);
    expect(severityOf(status, label)).toMatchObject({ label, value, severity });
    expect(plainAlerts(health(status))).toEqual(oldHealth(status));
  });

  it('explains a warning in one sentence and links to its card', () => {
    expect(severityOf(cacheAt(76), 'Cache')).toMatchObject({
      severity: 'warn',
      detail:
        'The WiredTiger cache is 76% full, above the 75% warning level. WiredTiger evicts in the background from 80% and slows operations from 95%.',
      card: { key: 'cache', title: 'WiredTiger Cache' }
    });
    expect(severityOf(queueAt(1), 'Lock Queue')?.detail).toBe(
      '1 operation waits for the global lock.'
    );
    expect(severityOf(lagAt(11), 'Max Lag')?.card?.key).toBe('members');
  });

  it('lists the five in the old order, and drops the lag chip for a standalone', () => {
    expect(health(replicaSet).map((a) => a.label)).toEqual([
      'Cache',
      'Connections',
      'Max Lag',
      'Lock Queue',
      'Active Ops'
    ]);
    expect(health(withStatus({ replication: null })).map((a) => a.label)).toEqual([
      'Cache',
      'Connections',
      'Lock Queue',
      'Active Ops'
    ]);
  });
});

describe('mongodbMonitorAdapter: the header', () => {
  it('says the host, the replica set and the four facts in the old order', () => {
    expect(adapter.header(adapter.toModel(replicaSet))).toEqual({
      host: 'shop-prod-shard-00-00.f8k2n.mongodb.net:27017',
      badge: 'atlas-shop-prod-shard-0',
      facts: ['MongoDB 7.0.14', 'wiredTiger', 'PID: mongod', 'Uptime: 15d 3h 5m']
    });
  });

  it('has no badge for a standalone', () => {
    expect(adapter.header(adapter.toModel(idle)).badge).toBeNull();
  });
});

const keysOf = (items: readonly MetricItemSpec[]): unknown[] =>
  items.map((item) => (item.kind === 'group' ? [item.key, keysOf(item.items)] : item.key));

function cardsFor(samples: ServerStatus[]) {
  const h = historyOf(samples);
  const current = h[h.length - 1]!.data;
  return adapter.cards({
    model: adapter.toModel(current),
    samples: toModelSamples(h, adapter.toModel),
    sparkTs: h.map((e) => e.timestamp),
    rateSparkTs: h.slice(1).map((e) => e.timestamp),
    rates: newRates(h)
  });
}

const tier = (cards: MetricCardSpec[], name: 'lead' | 'band') =>
  cards.filter((card) => card.tier === name).map((card) => [card.key, keysOf(card.items)]);

describe('mongodbMonitorAdapter: the card rows', () => {
  it('lays out the lead and band rows by key, in order', () => {
    const { flow } = cardsFor(moving(3));
    expect(tier(flow, 'lead')).toEqual([
      ['connections', ['current', 'available', 'usage']],
      ['operations', ['query', 'insert', 'update', 'delete', 'command', 'getmore']],
      ['scan', ['scanToReturn', 'keysScanned', 'docsScanned']],
      [
        'cache',
        [
          'used',
          'cacheFill',
          'dirty',
          'pagesRead',
          'pagesWritten',
          ['tickets', ['readTickets', 'writeTickets']]
        ]
      ]
    ]);
    expect(tier(flow, 'band')).toEqual([
      ['memory', ['physical', 'virtual']],
      ['network', ['in', 'out', 'requests']],
      ['documents', ['returned', 'inserted', 'updated', 'deleted']],
      ['cursors', ['open', 'noTimeout', 'timedOut']],
      [
        'lock',
        [
          ['active', ['activeReaders', 'activeWriters']],
          ['queue', ['queueReaders', 'queueWriters']]
        ]
      ]
    ]);
    // The lead cards come first in the flow, and each has exactly one headline row.
    expect(flow.map((card) => card.tier)).toEqual([
      ...Array(4).fill('lead'),
      ...Array(5).fill('band')
    ]);
    const headlines = flow.map(
      (card) => card.items.filter((item) => item.kind === 'row' && item.emphasis).length
    );
    expect(headlines).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0]);
  });

  it('drops the cache card when the server has no WiredTiger section', () => {
    const bare = moving(2).map((s) => ({ ...s, wiredTiger: null }));
    expect(cardsFor(bare).flow.map((card) => card.key)).toEqual([
      'connections',
      'operations',
      'scan',
      'memory',
      'network',
      'documents',
      'cursors',
      'lock'
    ]);
  });

  it('drops the members card for a standalone, and names the set otherwise', () => {
    expect(cardsFor(moving(2).map((s) => ({ ...s, replication: null }))).members).toBeNull();
    const { members } = cardsFor(moving(2));
    expect(members?.title).toBe('Replica Set: atlas-shop-prod-shard-0');
    expect(members?.members.map((m) => [m.name, m.state, m.lagSeconds])).toEqual([
      ['shop-prod-shard-00-00.f8k2n.mongodb.net:27017', 'PRIMARY', 0],
      ['shop-prod-shard-00-01.f8k2n.mongodb.net:27017', 'SECONDARY', 0],
      ['shop-prod-shard-00-02.f8k2n.mongodb.net:27017', 'SECONDARY', 1]
    ]);
  });

  it('hides the ticket group and the usage bar when there is nothing to divide by', () => {
    const { flow } = cardsFor(idling(2));
    const cache = flow.find((card) => card.key === 'cache')!;
    expect(keysOf(cache.items)).toEqual([
      'used',
      'cacheFill',
      'dirty',
      'pagesRead',
      'pagesWritten'
    ]);
    const full = cardsFor([
      withStatus({ connections: { current: 10, available: 0, totalCreated: 10 } })
    ]).flow.find((card) => card.key === 'connections')!;
    expect(keysOf(full.items)).toEqual(['current', 'available']);
  });

  it('keeps the scan-to-return headline on an idle server, in words', () => {
    const scan = cardsFor(idling(2)).flow.find((card) => card.key === 'scan')!;
    expect(scan.items[0]).toMatchObject({ value: '—', subValue: 'no reads yet', emphasis: true });
  });

  it('folds the five lifetime totals', () => {
    expect(cardsFor([replicaSet]).totals).toEqual([
      expect.objectContaining({ label: 'Connections created', value: '3.3M' }),
      expect.objectContaining({ label: 'Network in', value: '26.5 GB' }),
      expect.objectContaining({ label: 'Network out', value: '133 GB' }),
      expect.objectContaining({ label: 'Documents returned', value: '39.4M' }),
      expect.objectContaining({ label: 'Documents inserted', value: '8.4M' })
    ]);
  });
});

describe('mongodbMonitorAdapter: toModel', () => {
  it('hands back the same model for the same wire object', () => {
    expect(adapter.toModel(replicaSet)).toBe(adapter.toModel(replicaSet));
  });

  it('marks the cache section missing and leaves its keys absent with no WiredTiger section', () => {
    const model = adapter.toModel(withStatus({ wiredTiger: null }));
    expect(model.unavailable).toEqual([{ section: 'cache', reason: 'missing' }]);
    expect(model.gauges['cacheUsed']).toBeUndefined();
    expect(model.counters['wtPagesRead']).toBeUndefined();
    expect(model.durationMs).toBeNull();
  });

  it('offers the six poll cadences', () => {
    expect(adapter.pollOptions.map((option) => option.label)).toEqual([
      '1s',
      '2s',
      '5s',
      '10s',
      '30s',
      '60s'
    ]);
  });
});

describe('toNeutralOperation', () => {
  const [slow, query, locked] = CURRENT_OPS.operations as Operation[];

  it('maps a $currentOp row: opid to id, namespace to target, command shape to text', () => {
    expect(toNeutralOperation(slow!)).toEqual({
      id: '418294012',
      kind: 'getmore',
      target: 'shop.orders',
      durationMs: 42_118.4,
      state: null,
      wait: null,
      client: '10.4.19.221:52118',
      app: 'reporting-worker',
      user: null,
      text: '{ getMore: …, collection: "orders", batchSize: 1000 }',
      blockedBy: null
    });
  });

  it('keeps a string opid as it is, and a number as its digits', () => {
    expect(toNeutralOperation({ ...query!, opid: 'shard-a:4182' }).id).toBe('shard-a:4182');
    expect(toNeutralOperation({ ...query!, opid: 7 }).id).toBe('7');
  });

  it('says what a blocked row waits on', () => {
    expect(toNeutralOperation(locked!).wait).toBe('lock');
  });

  it('falls back to whole seconds when the server sends no microseconds', () => {
    expect(toNeutralOperation({ ...query!, durationMicros: 0, durationSecs: 3 }).durationMs).toBe(
      3000
    );
  });

  it('matches the search on target, client, app and kind, as the table filtered before', () => {
    const row = toNeutralOperation(slow!);
    for (const query of ['shop.ord', '10.4.19.221', 'reporting', 'getmore']) {
      expect(operationMatches(row, query)).toBe(true);
    }
    expect(operationMatches(row, 'conn184291')).toBe(false);
  });
});

describe('mongodbMonitorAdapter: the operations words', () => {
  const { operations } = adapter;

  it('keeps the three modes, the columns and their sort keys', () => {
    expect(operations.modes).toEqual({ live: 'Live', history: 'History', log: 'Profiler' });
    expect(operations.columns.map((c) => [c.key, c.label, c.sortKey, c.width])).toEqual([
      ['target', 'Collection', 'namespace', undefined],
      ['duration', 'Duration', 'duration', '200px'],
      ['plan', 'Plan', 'plan', '112px']
    ]);
  });

  it('breaks the modes help and the Plan tip into lines, with no literal backslash', () => {
    expect(operations.modesHelp).toContain('finished.\nHistory');
    expect(operations.modesHelp).not.toContain('\\');
    expect(operations.columns[2]?.tip).toBe(
      'How MongoDB executes the query.\nIXSCAN = uses an index (fast).\nCOLLSCAN = scans every document (slow, usually needs an index).'
    );
  });

  it('keeps both duration filters and the kill words', () => {
    expect(operations.liveDurations.map((d) => d.label)).toEqual([
      'All',
      '> 100ms',
      '> 1s',
      '> 5s',
      '> 30s',
      '> 60s'
    ]);
    expect(operations.logDurations.map((d) => d.value)).toEqual([0, 100, 500, 1000, 5000, 30000]);
    expect(operations.kill.verb).toBe('Kill');
    expect(operations.kill.confirm).toBe('Confirm?');
    expect(operations.kill.label(7)).toBe('Kill operation 7');
    expect(operations.kill.confirmLabel('op-1')).toBe('Confirm kill operation op-1');
  });
});
