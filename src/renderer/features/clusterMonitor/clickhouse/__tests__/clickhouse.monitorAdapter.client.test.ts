/**
 * The ClickHouse Cluster Monitor adapter (4.2): the model of a cluster's replicas, the rates and a
 * replica that started again, the five chips (parts against the delay and throw thresholds, the
 * replica delay, memory, connections, running queries), the disk bars, an unavailable section, the
 * replicas card and the header.
 */
import { clickhouseMonitorAdapter } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorAdapter';
import {
  clickhouseRates,
  partsSeverity
} from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorModel';
import {
  CH_TRUNCATED_NOTICE,
  clickhouseOperations,
  toChList
} from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorOperations';
import type {
  ClickhouseNode,
  ClickhouseOperations,
  ClickhouseSnapshot
} from '@shared/providers/monitor/monitorWire';
import { describe, expect, it } from 'vitest';

const node = (host: string, patch: Partial<ClickhouseNode> = {}): ClickhouseNode => ({
  host,
  version: '26.8.34.13',
  uptimeSeconds: 3600,
  metrics: { Query: 2, TCPConnection: 3, HTTPConnection: 5, MemoryTracking: 1_000 },
  events: { Query: 100, SelectQuery: 80, SelectedRows: 10_000 },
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
      cluster: 'events',
      readonly: 0
    },
    settings: {
      maxConnections: 100,
      maxServerMemoryUsage: 2_000,
      partsToDelayInsert: 1000,
      partsToThrowInsert: 3000
    },
    nodes: [
      node('ch-a'),
      node('ch-b', { metrics: { Query: 1, TCPConnection: 70, MemoryTracking: 1_900 } })
    ],
    ...patch
  };
}

const model = (w: ClickhouseSnapshot) => clickhouseMonitorAdapter.toModel(w);
const chip = (w: ClickhouseSnapshot, label: string) =>
  clickhouseMonitorAdapter.health(model(w), null).find((alert) => alert.label === label);

describe('the model of a cluster', () => {
  it('adds the replicas up; a missing event counter on a replica that answered is 0', () => {
    const m = model(snapshot());
    expect(m.gauges['clientConnections']).toBe(78);
    expect(m.gauges['busiestReplicaConnections']).toBe(70);
    expect(m.gauges['runningQueries']).toBe(3);
    expect(m.gauges['memoryTrackedMax']).toBe(1_900);
    expect(m.counters['queries']).toBe(200);
    expect(m.counters['failed']).toBe(0);
    expect(m.server.group).toBe('events');
  });

  it('an unavailable part leaves its numbers out, not 0', () => {
    const m = model(
      snapshot({
        unavailable: [{ section: 'events', reason: 'privilege', hint: 'Grant it SELECT.' }]
      })
    );
    expect('queries' in m.counters).toBe(false);
    const queries = clickhouseMonitorAdapter
      .cards({ model: m, samples: [], sparkTs: [], rateSparkTs: [], rates: null })
      .flow.find((card) => card.key === 'queries');
    expect(queries?.items).toEqual([
      {
        kind: 'notice',
        key: 'queries-unavailable',
        title: 'Not available',
        hint: 'Grant it SELECT.'
      }
    ]);
  });

  it('rates: valid between two samples of the same run; a replica that started again breaks it', () => {
    const first = { timestamp: 0, data: model(snapshot()) };
    const later = snapshot({
      nodes: [
        node('ch-a', { uptimeSeconds: 3610, events: { Query: 150 } }),
        node('ch-b', { uptimeSeconds: 3610, events: { Query: 110 } })
      ]
    });
    expect(clickhouseRates([first, { timestamp: 10_000, data: model(later) }]).queries).toBe(6);
    const restarted = snapshot({
      nodes: [
        node('ch-a', { uptimeSeconds: 3610, events: { Query: 150 } }),
        node('ch-b', { uptimeSeconds: 5, events: { Query: 2 } })
      ]
    });
    expect(
      'queries' in clickhouseRates([first, { timestamp: 10_000, data: model(restarted) }])
    ).toBe(false);
  });
});

describe('the health strip', () => {
  it('Max Parts against the delay and throw thresholds', () => {
    expect(partsSeverity(100, 1000, 3000)).toBe('ok');
    expect(partsSeverity(500, 1000, 3000)).toBe('warn');
    expect(partsSeverity(1000, 1000, 3000)).toBe('critical');
    expect(partsSeverity(3000, null, 3000)).toBe('critical');
    const w = snapshot({
      nodes: [node('ch-a', { asyncMetrics: { MaxPartCountForPartition: 640 } }), node('ch-b')]
    });
    expect(chip(w, 'Max Parts')).toMatchObject({
      label: 'Max Parts',
      value: '640/3.0K',
      severity: 'warn'
    });
  });

  it('Replica Delay on a cluster only, by the worst replica', () => {
    const w = snapshot({
      nodes: [node('ch-a'), node('ch-b', { asyncMetrics: { ReplicasMaxAbsoluteDelay: 45 } })]
    });
    expect(chip(w, 'Replica Delay')?.severity).toBe('critical');
    const single = snapshot({
      server: { ...snapshot().server!, cluster: null },
      nodes: [node('ch-a')]
    });
    expect(chip(single, 'Replica Delay')).toBeUndefined();
  });

  it('Memory and Connections by the busiest replica; Running Queries by the sum', () => {
    expect(chip(snapshot(), 'Memory')).toMatchObject({
      label: 'Memory',
      value: '95%',
      severity: 'critical'
    });
    expect(chip(snapshot(), 'Connections')).toMatchObject({
      label: 'Connections',
      value: '70/100',
      severity: 'warn'
    });
    expect(chip(snapshot(), 'Running Queries')).toMatchObject({
      label: 'Running Queries',
      value: '3',
      severity: 'ok'
    });
  });
});

describe('the cards', () => {
  const cards = (w: ClickhouseSnapshot) =>
    clickhouseMonitorAdapter.cards({
      model: model(w),
      samples: [],
      sparkTs: [],
      rateSparkTs: [],
      rates: null
    });

  it('a disk bar per disk of each replica, its fill against its size', () => {
    const w = snapshot({
      disks: [
        {
          host: 'ch-a',
          name: 'default',
          path: '/var/lib/clickhouse/',
          freeBytes: 100,
          totalBytes: 1000
        },
        {
          host: 'ch-b',
          name: 'default',
          path: '/var/lib/clickhouse/',
          freeBytes: 900,
          totalBytes: 1000
        }
      ]
    });
    const disks = cards(w).flow.find((card) => card.key === 'disks');
    expect(
      disks?.items.map((item) => (item.kind === 'bar' ? [item.label, item.percent] : null))
    ).toEqual([
      ['ch-a: default', 90],
      ['ch-b: default', 10]
    ]);
  });

  it('the replicas card: each replica, the connected one first; none for one node', () => {
    const members = cards(snapshot()).members;
    expect(members?.title).toBe('Replicas of events');
    expect(members?.rows?.map((row) => [row.name, row.state, row.self])).toEqual([
      ['ch-a', 'connected', true],
      ['ch-b', 'replica', false]
    ]);
    const single = snapshot({
      server: { ...snapshot().server!, cluster: null },
      nodes: [node('ch-a')]
    });
    expect(cards(single).members).toBeNull();
  });

  it('a list names the replica of each row on a cluster; no READ ON REMOTE is a Cluster card', () => {
    const w = snapshot({
      parts: [
        {
          host: 'ch-b',
          database: 'events',
          table: 'clicks',
          parts: 9,
          maxPartsInPartition: 4,
          rows: 1,
          bytes: 1
        }
      ]
    });
    const parts = cards(w).flow.find((card) => card.key === 'parts');
    const list = parts?.items.find((item) => item.kind === 'list');
    expect(list?.kind === 'list' ? list.rows[0]?.cells['table'] : null).toBe('ch-b: events.clicks');
    const single = snapshot({
      server: { ...snapshot().server!, cluster: null },
      nodes: [node('ch-a')],
      unavailable: [
        { section: 'cluster', reason: 'privilege', hint: 'A user needs the grant READ ON REMOTE.' }
      ]
    });
    const cluster = cards(single).flow.find((card) => card.key === 'cluster');
    expect(cluster?.items).toEqual([
      {
        kind: 'notice',
        key: 'cluster-unavailable',
        title: 'The connected replica only',
        hint: 'A user needs the grant READ ON REMOTE.'
      }
    ]);
    expect(cards(snapshot()).flow.some((card) => card.key === 'cluster')).toBe(false);
  });

  it('a replica that did not answer is a row that is not healthy, and a chip', () => {
    const w = snapshot({ server: { ...snapshot().server!, downReplicas: ['ch-c'] } });
    const rows = cards(w).members?.rows ?? [];
    expect(rows.map((row) => [row.name, row.healthy, row.state])).toEqual([
      ['ch-a', true, 'connected'],
      ['ch-b', true, 'replica'],
      ['ch-c', false, 'not answering']
    ]);
    expect(chip(w, 'Replicas')).toMatchObject({
      label: 'Replicas',
      value: '2/3',
      severity: 'critical'
    });
    expect(chip(snapshot(), 'Replicas')).toMatchObject({
      label: 'Replicas',
      value: '2/2',
      severity: 'ok'
    });
  });

  it('a server with one node says "This server" and speaks of no replica', () => {
    const single = snapshot({
      server: { ...snapshot().server!, cluster: null },
      nodes: [node('ch-a')]
    });
    const bars = (w: ClickhouseSnapshot) =>
      cards(w)
        .flow.filter((card) => card.key === 'connections' || card.key === 'memory')
        .map((card) => ({
          tooltip: card.tooltip,
          labels: card.items.flatMap((item) => (item.kind === 'bar' ? [item.label] : []))
        }));
    for (const entry of bars(single)) {
      expect(entry.labels).toEqual(['This server']);
      expect(entry.tooltip).not.toMatch(/replica/i);
    }
    for (const entry of bars(snapshot())) expect(entry.labels).toEqual(['Busiest replica']);
    expect(chip(single, 'Memory')?.detail).toMatch(/^The server uses/);
    expect(chip(single, 'Connections')?.detail).toMatch(/^The server has/);
    expect(chip(snapshot(), 'Connections')?.detail).toMatch(/^The busiest replica has/);
  });

  it('the header names the cluster and the connected replica', () => {
    expect(clickhouseMonitorAdapter.header(model(snapshot()))).toEqual({
      host: 'ch.local:8123',
      badge: 'events',
      facts: ['ClickHouse 26.8.34.13', '2 replicas, connected to ch-a', 'Uptime: 1h 0m'],
      sampleMs: 12
    });
  });
});

describe('the Operations view', () => {
  const answer: ClickhouseOperations = {
    provider: 'clickhouse',
    collectedAt: '2026-10-29T10:00:00.000Z',
    durationMs: 3,
    hostName: 'ch-a',
    cluster: 'events',
    truncated: true,
    processes: [
      {
        host: 'ch-a',
        queryId: 'q-local',
        user: 'app',
        database: 'shop',
        kind: 'Select',
        elapsedSeconds: 12,
        readRows: 1000,
        readBytes: 2048,
        memoryBytes: 4096,
        address: '::ffff:10.0.0.7',
        isCancelled: false,
        query: 'SELECT sleepEachRow(1) FROM numbers(30)'
      },
      {
        host: 'ch-b',
        queryId: 'q-remote',
        user: 'app',
        database: 'shop',
        kind: 'Insert',
        elapsedSeconds: 3,
        readRows: 0,
        readBytes: 0,
        memoryBytes: 0,
        address: null,
        isCancelled: false,
        query: 'INSERT INTO t VALUES'
      }
    ]
  };

  it("rows by query ID; Kill on the connected replica's queries only", () => {
    const list = toChList(answer);
    expect(list.notice).toBe(CH_TRUNCATED_NOTICE);
    const [local, remote] = list.operations;
    expect([local?.opid, local?.fields?.['host'], remote?.fields?.['host']]).toEqual([
      'q-local',
      'ch-a',
      'ch-b'
    ]);
    const when = clickhouseOperations.kill?.when;
    expect([when?.(local!), when?.(remote!)]).toEqual([true, false]);
    // The replica the list showed goes with the Kill.
    expect(clickhouseOperations.sessions?.signal(local!, 'kill')).toEqual({
      queryId: 'q-local',
      action: 'kill',
      host: 'ch-a'
    });
    expect(clickhouseOperations.sessions?.signal(local!, 'cancel')).toBeNull();
  });
});
