import { clickhouseMonitorAdapter } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorAdapter';
import { chHintOf } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorCards';
import { clickhouseRates } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorModel';
import type {
  MetricCardSpec,
  MetricItemSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import type {
  ClickhouseMutation,
  ClickhouseNode,
  ClickhouseSnapshot,
  ClickhouseTableParts
} from '@shared/providers/monitor/monitorWire';
import { describe, expect, it } from 'vitest';

/**
 * The ClickHouse Cluster Monitor's cards where a read is missing or a number is zero: a value the
 * server did not send is a dash, never 0; a refused read is "Not available" with its hint; a
 * list says how many rows it left out; a limit of 0 draws no bar.
 */

const node = (host: string, patch: Partial<ClickhouseNode> = {}): ClickhouseNode => ({
  host,
  version: '26.8.34.13',
  uptimeSeconds: 3600,
  metrics: { Query: 2, TCPConnection: 3, HTTPConnection: 5, MemoryTracking: 1_000 },
  events: {
    Query: 100,
    SelectQuery: 80,
    SelectedRows: 10_000,
    SelectedBytes: 4_096,
    NetworkReceiveBytes: 2_048
  },
  asyncMetrics: { MaxPartCountForPartition: 10, ReplicasMaxAbsoluteDelay: 0, OSMemoryTotal: 8_000 },
  ...patch
});

function snapshot(patch: Partial<ClickhouseSnapshot> = {}): ClickhouseSnapshot {
  return {
    provider: 'clickhouse',
    collectedAt: '2026-10-29T10:00:00.000Z',
    durationMs: 12,
    unavailable: [],
    server: {
      endpoint: 'ch.local:8123',
      hostName: 'ch-a',
      version: '26.8.34.13',
      timezone: 'UTC',
      uptimeSeconds: 3600,
      cluster: null,
      readonly: 0
    },
    settings: {
      maxConnections: 100,
      maxServerMemoryUsage: 2_000,
      partsToDelayInsert: 1000,
      partsToThrowInsert: 3000
    },
    nodes: [node('ch-a')],
    ...patch
  };
}

const model = (w: ClickhouseSnapshot) => clickhouseMonitorAdapter.toModel(w);

/** The cards of a sample, with the rates since `before` when given, ten seconds apart. */
function cardsOf(now: ClickhouseSnapshot, before?: ClickhouseSnapshot) {
  const samples = [
    ...(before ? [{ timestamp: 0, data: model(before) }] : []),
    { timestamp: 10_000, data: model(now) }
  ];
  return clickhouseMonitorAdapter.cards({
    model: model(now),
    samples,
    sparkTs: samples.map((s) => s.timestamp),
    rateSparkTs: samples.map((s) => s.timestamp),
    rates: before ? clickhouseRates(samples) : null
  });
}

const cardOf = (cards: ReturnType<typeof cardsOf>, key: string): MetricCardSpec => {
  const found = cards.flow.find((card) => card.key === key);
  if (!found) throw new Error(`no card ${key}`);
  return found;
};
const rowOf = (card: MetricCardSpec, key: string) => {
  const found = card.items.find((item: MetricItemSpec) => item.key === key);
  if (!found) throw new Error(`no row ${key}`);
  return found;
};
const listOf = (card: MetricCardSpec) => {
  const found = card.items.find((item: MetricItemSpec) => item.kind === 'list');
  if (found?.kind !== 'list') throw new Error(`no list in ${card.key}`);
  return found;
};

const mutation = (i: number, failing = false): ClickhouseMutation => ({
  host: 'ch-a',
  database: 'events',
  table: `t${i}`,
  mutationId: `m${i}`,
  partsToDo: i,
  latestFailReason: failing ? 'Code: 241. Memory limit exceeded' : null,
  createTime: null
});
const parts = (i: number): ClickhouseTableParts => ({
  host: 'ch-a',
  database: 'events',
  table: `t${i}`,
  parts: 100 - i,
  maxPartsInPartition: 50 - i,
  rows: 1,
  bytes: 1
});

describe('the words of a read that is not available', () => {
  it("uses the server's hint, else says why by the reason", () => {
    expect(chHintOf({ section: 'events', reason: 'privilege', hint: 'Grant it.' })).toBe(
      'Grant it.'
    );
    expect(chHintOf({ section: 'events', reason: 'privilege' })).toBe(
      'The connected user cannot read this.'
    );
    expect(chHintOf({ section: 'events', reason: 'version' })).toBe(
      'This ClickHouse version does not report this.'
    );
    expect(chHintOf({ section: 'events', reason: 'error' } as never)).toBe(
      'The server did not answer this read. The next sample tries again.'
    );
  });
});

describe('the rates', () => {
  it('a rate between two samples has its value per second and a sparkline; bytes say bytes', () => {
    const before = snapshot();
    const now = snapshot({
      nodes: [
        node('ch-a', {
          uptimeSeconds: 3610,
          events: {
            Query: 150,
            SelectQuery: 80,
            SelectedRows: 10_000,
            SelectedBytes: 4_096 + 10 * 2048,
            NetworkReceiveBytes: 2_048
          }
        })
      ]
    });
    const queries = rowOf(cardOf(cardsOf(now, before), 'queries'), 'queries');
    expect(queries).toMatchObject({ value: '5.0', sparkData: [5] });
    const bytes = rowOf(cardOf(cardsOf(now, before), 'rows'), 'selectedBytes');
    expect(bytes.kind === 'row' ? bytes.value : null).toMatch(/KB\/s$/);
  });

  it('with one sample, or across a restart of the server, a rate is a dash', () => {
    const first = cardsOf(snapshot());
    expect(rowOf(cardOf(first, 'queries'), 'queries')).toMatchObject({ value: '—' });
    expect(rowOf(cardOf(first, 'queries'), 'queries')).not.toHaveProperty('sparkData');
    // The counters started again from 0, so no rate between the two samples holds.
    const restarted = cardsOf(
      snapshot({ nodes: [node('ch-a', { uptimeSeconds: 5, events: { Query: 3 } })] }),
      snapshot()
    );
    expect(rowOf(cardOf(restarted, 'queries'), 'queries')).toMatchObject({ value: '—' });
  });

  it('the totals print bytes as bytes; with the events not read, each is a dash', () => {
    const totals = cardsOf(snapshot()).totals;
    expect(totals.find((t) => t.label === 'Queries')?.value).toBe('100');
    expect(totals.find((t) => t.label === 'Received')?.value).toMatch(/KB$/);
    // A counter a replica that answered did not list is 0 in ClickHouse.
    expect(totals.find((t) => t.label === 'Sent')?.value).toBe('0 B');
    const unread = cardsOf(
      snapshot({ unavailable: [{ section: 'events', reason: 'privilege' }] })
    ).totals;
    expect(unread.map((t) => t.value)).toEqual(['—', '—', '—', '—', '—', '—']);
  });
});

describe('Merges and Mutations', () => {
  it('lists the mutations not done, says a failing one, and how many it left out', () => {
    const w = snapshot({
      merges: {
        merges: [],
        mutations: [mutation(1, true), ...Array.from({ length: 9 }, (_, i) => mutation(i + 2))]
      }
    });
    const list = listOf(cardOf(cardsOf(w), 'merges'));
    expect(list.rows).toHaveLength(8);
    expect(list.rows[0]?.cells).toEqual({ table: 'events.t1 (failing)', parts: '1' });
    expect(list.rows[1]?.cells['table']).toBe('events.t2');
    expect(list.more).toBe('2 more');
  });

  it('eight mutations or fewer say no "more"; none draws no list', () => {
    const eight = snapshot({
      merges: { merges: [], mutations: Array.from({ length: 8 }, (_, i) => mutation(i)) }
    });
    expect(listOf(cardOf(cardsOf(eight), 'merges'))).not.toHaveProperty('more');
    const none = snapshot({ merges: { merges: [], mutations: [] } });
    expect(cardOf(cardsOf(none), 'merges').items.some((item) => item.kind === 'list')).toBe(false);
  });

  it('a mutations read that was refused is a notice in place of the list', () => {
    const w = snapshot({
      merges: { merges: [], mutations: [mutation(1)] },
      unavailable: [{ section: 'merges', reason: 'privilege' }]
    });
    const card = cardOf(cardsOf(w), 'merges');
    expect(card.items.at(-1)).toEqual({
      kind: 'notice',
      key: 'merges-list-unavailable',
      title: 'Not available',
      hint: 'The connected user cannot read this.'
    });
    expect(card.items.some((item) => item.kind === 'list')).toBe(false);
  });
});

describe('Parts', () => {
  it('a bar against parts_to_throw_insert, warned from half the delay threshold', () => {
    const bar = rowOf(cardOf(cardsOf(snapshot()), 'parts'), 'max');
    expect(bar).toMatchObject({
      kind: 'bar',
      display: '10 of 3.0K',
      thresholds: { warn: (1000 / 2 / 3000) * 100, critical: (1000 / 3000) * 100 }
    });
  });

  it('with no delay threshold read, the bar warns at 60% and is critical at 80%', () => {
    const w = snapshot({
      settings: { ...snapshot().settings!, partsToDelayInsert: null as never }
    });
    expect(rowOf(cardOf(cardsOf(w), 'parts'), 'max')).toMatchObject({
      kind: 'bar',
      thresholds: { warn: 60, critical: 80 }
    });
    expect(rowOf(cardOf(cardsOf(w), 'parts'), 'delay')).toMatchObject({ value: '—' });
  });

  it('with no throw threshold read, the most parts in a partition is a plain row', () => {
    const w = snapshot({
      settings: { ...snapshot().settings!, partsToThrowInsert: 0 }
    });
    expect(rowOf(cardOf(cardsOf(w), 'parts'), 'max')).toMatchObject({ kind: 'row', value: '10' });
  });

  it('lists the tables with the most parts and how many it left out; a refused read is a notice', () => {
    const many = snapshot({ parts: Array.from({ length: 10 }, (_, i) => parts(i)) });
    const list = listOf(cardOf(cardsOf(many), 'parts'));
    expect(list.rows).toHaveLength(8);
    expect(list.more).toBe('2 more');
    expect(list.rows[0]?.cells).toEqual({ table: 'events.t0', max: '50', parts: '100' });
    const refused = snapshot({
      parts: [parts(1)],
      unavailable: [{ section: 'parts', reason: 'version' }]
    });
    expect(cardOf(cardsOf(refused), 'parts').items.at(-1)).toMatchObject({
      kind: 'notice',
      key: 'parts-list-unavailable',
      hint: 'This ClickHouse version does not report this.'
    });
  });
});

describe('Disks, Memory and the replicated tables', () => {
  it('a disk list not read yet says so, not an empty card', () => {
    expect(cardOf(cardsOf(snapshot()), 'disks').items).toEqual([
      { kind: 'notice', key: 'disks-pending', title: 'Not read yet' }
    ]);
  });

  it('a memory limit of 0 draws no bar; the system memory not read is a dash', () => {
    const w = snapshot({
      settings: { ...snapshot().settings!, maxServerMemoryUsage: 0 },
      nodes: [node('ch-a', { asyncMetrics: {} })]
    });
    const memory = cardOf(cardsOf(w), 'memory');
    expect(memory.items.some((item) => item.kind === 'bar')).toBe(false);
    expect(rowOf(memory, 'os')).toMatchObject({ value: '—' });
  });

  it('the replicated tables card shows each table, a read-only one says so; none, no card', () => {
    const w = snapshot({
      replicas: [
        {
          host: 'ch-a',
          database: 'events',
          table: 'clicks',
          isReadonly: true,
          absoluteDelaySeconds: 12,
          queueSize: 3,
          insertsInQueue: 0
        }
      ]
    });
    expect(listOf(cardOf(cardsOf(w), 'replicated')).rows[0]?.cells).toMatchObject({
      table: 'events.clicks (read-only)',
      queue: '3'
    });
    expect(cardsOf(snapshot({ replicas: [] })).flow.some((c) => c.key === 'replicated')).toBe(
      false
    );
  });

  it('a replicated tables read that was refused is a card with the notice', () => {
    const w = snapshot({ unavailable: [{ section: 'replicas', reason: 'privilege' }] });
    expect(cardOf(cardsOf(w), 'replicated').items).toEqual([
      {
        kind: 'notice',
        key: 'replicated-unavailable',
        title: 'Not available',
        hint: 'The connected user cannot read this.'
      }
    ]);
  });
});

describe('the replicas card', () => {
  it("a replica's delay is a warning up to 30 seconds and critical past them; no delay, no fact", () => {
    const w = snapshot({
      server: { ...snapshot().server!, cluster: 'events' },
      nodes: [
        node('ch-b', { asyncMetrics: { ReplicasMaxAbsoluteDelay: 45 } }),
        node('ch-a', { asyncMetrics: { ReplicasMaxAbsoluteDelay: 5 } }),
        node('ch-c', {
          version: '',
          uptimeSeconds: null as never,
          metrics: {},
          asyncMetrics: {}
        })
      ]
    });
    const rows = cardsOf(w).members?.rows ?? [];
    // The connected replica first, whatever order the server sent.
    expect(rows.map((row) => row.name)).toEqual(['ch-a', 'ch-b', 'ch-c']);
    const delay = (name: string) =>
      rows.find((row) => row.name === name)?.facts.find((fact) => fact.text.startsWith('delay'));
    expect(delay('ch-a')?.tone).toBe('warn');
    expect(delay('ch-b')?.tone).toBe('critical');
    expect(delay('ch-c')).toBeUndefined();
    // A replica that sent no version, uptime or memory shows only what it sent.
    expect(rows.find((row) => row.name === 'ch-c')?.facts).toEqual([{ text: '0 running' }]);
  });
});
