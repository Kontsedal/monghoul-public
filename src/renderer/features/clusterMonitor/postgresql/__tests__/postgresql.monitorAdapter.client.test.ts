/**
 * The PostgreSQL adapter: the sample as the neutral model, the rates by key, the five health chips
 * with their thresholds, the header with the sample's cost, and the card spec, including the "Not
 * available" cards, the pg_stat_statements steps and the picker.
 */
import {
  computeRates,
  readOptional,
  toModelSamples
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type {
  MetricCardSpec,
  MetricItemSpec,
  MonitorRates
} from '@renderer/features/clusterMonitor/monitorModel';
import { postgresqlMonitorAdapter as adapter } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter';
import { NOT_REPORTED } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorCardParts';
import type { PostgresqlSnapshot } from '@shared/providers/monitor/monitorWire';
import { describe, expect, it } from 'vitest';
import {
  movingPostgresqlSnapshot,
  PG_SNAPSHOT,
  PG_SNAPSHOT_PLAIN_STANDBY,
  PG_STATEMENTS_STEPS
} from '../../../../../../.storybook/fixtures/monitoringPostgresql';

/** A sample with `patch` over the fixture, at `seconds` after it. */
function sample(patch: Partial<PostgresqlSnapshot> = {}, seconds = 0): PostgresqlSnapshot {
  return {
    ...PG_SNAPSHOT,
    collectedAt: new Date(Date.parse(PG_SNAPSHOT.collectedAt) + seconds * 1000).toISOString(),
    ...patch
  };
}

const chip = (wire: PostgresqlSnapshot, label: string, rates: MonitorRates | null = null) =>
  adapter.health(adapter.toModel(wire), rates).find((alert) => alert.label === label);

function cardsOf(wire: PostgresqlSnapshot, history: PostgresqlSnapshot[] = [wire]) {
  const samples = toModelSamples(
    history.map((data) => ({ timestamp: Date.parse(data.collectedAt), data })),
    adapter.toModel
  );
  const model = adapter.toModel(wire);
  const rates = computeRates(adapter.rateKeys, model, samples);
  return adapter.cards({
    model,
    samples,
    sparkTs: [],
    rateSparkTs: [],
    rates,
    context: { database: null, databases: ['postgres', 'warehouse'] }
  });
}

const card = (cards: MetricCardSpec[], key: string) => cards.find((c) => c.key === key)!;
const item = (c: MetricCardSpec, key: string) => c.items.find((i: MetricItemSpec) => i.key === key);

describe('toModel', () => {
  it('maps every section and keeps a value the server did not report out of the maps', () => {
    const model = adapter.toModel(PG_SNAPSHOT);
    expect(model.counters['xactCommit']).toBe(912_448_210);
    expect(model.counters['blocksHit']).toBe(902_118_440_221);
    expect(model.gauges['backends']).toBe(88);
    expect(model.gauges['longestIdleInTransactionSeconds']).toBe(95.2);
    // 18 has no buffers_backend: absent, not 0.
    expect(readOptional(model, 'buffersBackend')).toBeNull();
    expect(model.server).toMatchObject({ host: 'analytics.db.internal:5432', engine: 'primary' });
    expect(model.durationMs).toBe(38);
    expect(model.sections?.locks?.blocked).toHaveLength(2);
    // One model per wire object.
    expect(adapter.toModel(PG_SNAPSHOT)).toBe(model);
  });

  it('a section the server could not give has no keys, and its reason travels', () => {
    const model = adapter.toModel(PG_SNAPSHOT_PLAIN_STANDBY);
    expect(readOptional(model, 'checkpointsTimed')).toBeNull();
    expect(model.unavailable.map((u) => u.section)).toEqual([
      'checkpoint',
      'otherSessions',
      'replicationDetails',
      'statements'
    ]);
    expect(readOptional(model, 'longestQuerySeconds')).toBeNull();
    expect(readOptional(model, 'idleInTransaction')).toBe(0);
  });
});

describe('rates', () => {
  it('per second over the last two samples, by key; a counter not reported rates 0', () => {
    const a = sample({}, 0);
    const b = sample(
      {
        database: { ...PG_SNAPSHOT.database!, xactCommit: PG_SNAPSHOT.database!.xactCommit + 500 },
        wal: { ...PG_SNAPSHOT.wal!, bytes: PG_SNAPSHOT.wal!.bytes + 10_000 }
      },
      5
    );
    const samples = toModelSamples(
      [a, b].map((data) => ({ timestamp: Date.parse(data.collectedAt), data })),
      adapter.toModel
    );
    const rates = computeRates(adapter.rateKeys, adapter.toModel(b), samples);
    expect(rates.xactCommit).toBe(100);
    expect(rates.walBytes).toBe(2000);
    expect(rates.tupInserted).toBe(0);
    const noWal = adapter.toModel(sample({ wal: null }, 10));
    expect(computeRates(adapter.rateKeys, noWal, samples).walBytes).toBe(0);
  });
});

describe('health', () => {
  it('has the five chips, in order', () => {
    expect(adapter.health(adapter.toModel(PG_SNAPSHOT), null).map((a) => a.label)).toEqual([
      'Cache Hit',
      'Connections',
      'Max Lag',
      'Blocked',
      'Idle in Transaction'
    ]);
  });

  it('cache hit: the thresholds are inverted, over the interval, else since the reset', () => {
    const rates = (hit: number, read: number) => ({ blocksHit: hit, blocksRead: read });
    expect(chip(PG_SNAPSHOT, 'Cache Hit', rates(995, 5))).toMatchObject({
      value: '99.5%',
      severity: 'ok'
    });
    expect(chip(PG_SNAPSHOT, 'Cache Hit', rates(95, 5))?.severity).toBe('warn');
    expect(chip(PG_SNAPSHOT, 'Cache Hit', rates(89, 11))?.severity).toBe('critical');
    expect(chip(PG_SNAPSHOT, 'Cache Hit', rates(100, 0))?.value).toBe('100%');
    // No reads in the interval: the lifetime ratio, 99.4% for the fixture.
    expect(chip(PG_SNAPSHOT, 'Cache Hit', rates(0, 0))).toMatchObject({
      value: '99.4%',
      severity: 'ok'
    });
    expect(chip(sample({ cache: { blocksHit: 0, blocksRead: 0 } }), 'Cache Hit')?.value).toBe(
      'No reads'
    );
  });

  it('connections against max_connections less the reserved slots, 60 and 80 percent', () => {
    const at = (backends: number) =>
      chip(sample({ database: { ...PG_SNAPSHOT.database!, backends } }), 'Connections');
    expect(at(88)).toMatchObject({ value: '88/197', severity: 'ok' });
    expect(at(119)?.severity).toBe('warn');
    expect(at(158)?.severity).toBe('critical');
  });

  it('max lag: the longest walsender lag, the standby replay delay, none without replicas', () => {
    expect(chip(PG_SNAPSHOT, 'Max Lag')).toMatchObject({ value: '14s', severity: 'warn' });
    expect(chip(PG_SNAPSHOT_PLAIN_STANDBY, 'Max Lag')).toMatchObject({
      value: '43s',
      severity: 'critical'
    });
    const alone = sample({
      replication: { ...PG_SNAPSHOT.replication!, senders: [], slots: [] }
    });
    expect(chip(alone, 'Max Lag')).toBeUndefined();
    const hidden = sample({
      replication: {
        ...PG_SNAPSHOT.replication!,
        senders: PG_SNAPSHOT.replication!.senders.map((s) => ({ ...s, replayLagSeconds: null }))
      }
    });
    expect(chip(hidden, 'Max Lag')).toMatchObject({ value: 'Unknown', severity: 'ok' });
  });

  it('blocked sessions: over 0 warns, over 5 is critical', () => {
    const at = (waiting: number) =>
      chip(sample({ locks: { ...PG_SNAPSHOT.locks!, waiting } }), 'Blocked');
    expect(at(0)?.severity).toBe('ok');
    expect(at(2)?.severity).toBe('warn');
    expect(at(6)?.severity).toBe('critical');
  });

  it('idle in transaction age: over a minute warns, over ten minutes is critical', () => {
    const at = (seconds: number | null) =>
      chip(
        sample({
          connections: { ...PG_SNAPSHOT.connections!, longestIdleInTransactionSeconds: seconds }
        }),
        'Idle in Transaction'
      );
    expect(at(null)).toMatchObject({ value: 'None', severity: 'ok' });
    expect(at(30)).toMatchObject({ value: '30s', severity: 'ok' });
    expect(at(95)?.severity).toBe('warn');
    expect(at(900)?.severity).toBe('critical');
  });

  it('a role that sees its own sessions says so on the session chips', () => {
    const labels = adapter
      .health(
        adapter.toModel(
          sample({ unavailable: [{ section: 'otherSessions', reason: 'privilege' }] } as never)
        ),
        null
      )
      .map((a) => a.label);
    expect(labels).toContain('Blocked (own sessions)');
    expect(labels).toContain('Idle in Transaction (own sessions)');
    expect(labels).toContain('Cache Hit');
  });

  it('marks lag, connections and blocked as not available when their reads failed', () => {
    const alerts = adapter.health(
      adapter.toModel(
        sample({
          replication: null,
          locks: null,
          settings: null,
          unavailable: [
            { section: 'replication', reason: 'failed' },
            { section: 'locks', reason: 'privilege' },
            { section: 'settings', reason: 'failed' }
          ]
        })
      ),
      null
    );
    expect(alerts.filter((a) => a.severity === 'unknown').map((a) => a.label)).toEqual([
      'Connections',
      'Max Lag',
      'Blocked'
    ]);
  });

  it('marks the chips of a section the server could not give as not available', () => {
    const alerts = adapter.health(
      adapter.toModel(
        sample({
          connections: null,
          cache: null,
          unavailable: [
            { section: 'connections', reason: 'failed' },
            { section: 'cache', reason: 'failed' }
          ]
        })
      ),
      null
    );
    const unknown = alerts.filter((a) => a.severity === 'unknown');
    expect(unknown.map((a) => [a.label, a.value])).toEqual([
      ['Cache Hit', 'Not available'],
      ['Idle in Transaction', 'Not available']
    ]);
    // The reason is the card notice's words, never a guess.
    expect(unknown[0]?.detail).toBe(
      'The server did not answer this read. The next sample tries again.'
    );
  });
});

describe('header', () => {
  it('the host, the role, the version, the database, the uptime and the sample cost', () => {
    expect(adapter.header(adapter.toModel(PG_SNAPSHOT))).toEqual({
      host: 'analytics.db.internal:5432',
      badge: 'Primary',
      facts: ['PostgreSQL 18.1', 'Database: warehouse', 'Uptime: 13d 0h 0m'],
      sampleMs: 38
    });
    expect(adapter.header(adapter.toModel(PG_SNAPSHOT_PLAIN_STANDBY)).badge).toBe('Standby');
  });
});

describe('cards', () => {
  it('names the sessions that wait for a lock Blocked in the chip, the card and the summary', () => {
    const locks = cardsOf(PG_SNAPSHOT).flow.find((c) => c.key === 'locks');
    const row = locks?.items.find((item) => item.kind === 'row' && item.key === 'waiting');
    expect(row?.kind === 'row' ? row.label : null).toBe('Blocked');
    expect(adapter.operations?.lockWaitLabel).toBe('Blocked');
  });

  it('lead and band cards in order, and the Live and History modes', () => {
    const { flow } = cardsOf(PG_SNAPSHOT);
    expect(flow.filter((c) => c.tier === 'lead').map((c) => c.key)).toEqual([
      'connections',
      'transactions',
      'cache',
      'locks'
    ]);
    expect(flow.filter((c) => c.tier === 'band').map((c) => c.key)).toEqual([
      'tuples',
      'temp',
      'wal',
      'checkpoints',
      'autovacuum',
      'tables',
      'databases',
      'settings',
      'statements'
    ]);
    expect(adapter.operations?.modes).toEqual({
      live: 'Live',
      history: 'History',
      log: 'Statements'
    });
    expect(adapter.operations?.kill?.verb).toBe('Cancel');
  });

  it('a rate needs two samples; a number not reported prints a dash, not 0', () => {
    const one = cardsOf(PG_SNAPSHOT);
    expect(item(card(one.flow, 'transactions'), 'commits')).toMatchObject({ value: '0' });
    const tick = movingPostgresqlSnapshot();
    const a = tick();
    const b = tick();
    const two = cardsOf(b, [a, b]);
    const commits = item(card(two.flow, 'transactions'), 'commits');
    expect(commits).toMatchObject({ emphasis: true });
    expect(Number((commits as { value: string }).value)).toBeGreaterThan(0);
    const noQuery = cardsOf(PG_SNAPSHOT_PLAIN_STANDBY);
    expect(item(card(noQuery.flow, 'transactions'), 'longestQuery')).toMatchObject({
      value: 'None'
    });
    const noFpi = cardsOf(sample({ wal: null }));
    expect(item(card(noFpi.flow, 'wal'), 'wal-unavailable')).toBeUndefined();
    expect(item(card(noFpi.flow, 'wal'), 'fpi')).toMatchObject({ value: NOT_REPORTED });
  });

  it('an unavailable section is a "Not available" card with the server hint', () => {
    const { flow } = cardsOf(PG_SNAPSHOT_PLAIN_STANDBY);
    expect(card(flow, 'checkpoints').items).toEqual([
      {
        kind: 'notice',
        key: 'checkpoints-unavailable',
        title: 'Not available',
        hint: 'The read took longer than 3 seconds.'
      }
    ]);
    // The other cards still draw.
    expect(item(card(flow, 'wal'), 'bytes')).toBeDefined();
    expect(item(card(flow, 'connections'), 'connections-own-unavailable')).toMatchObject({
      title: 'Your own sessions only'
    });
  });

  it('pg_stat_statements: the steps when it is missing, Ready when it answers', () => {
    expect(card(cardsOf(PG_SNAPSHOT_PLAIN_STANDBY).flow, 'statements').items).toEqual([
      { kind: 'notice', key: 'statements-off', title: 'Not enabled', hint: PG_STATEMENTS_STEPS }
    ]);
    expect(item(card(cardsOf(PG_SNAPSHOT).flow, 'statements'), 'status')).toMatchObject({
      value: 'Ready'
    });
  });

  it('the Tables card: the picker of the databases, and the tables with most dead rows', () => {
    const tables = card(cardsOf(PG_SNAPSHOT).flow, 'tables');
    expect(item(tables, 'database')).toEqual({
      kind: 'picker',
      key: 'database',
      label: 'Database',
      value: 'warehouse',
      options: ['postgres', 'warehouse']
    });
    // Before the list loads, the picker offers the sample's own database.
    const early = adapter.cards({
      model: adapter.toModel(PG_SNAPSHOT),
      samples: [],
      sparkTs: [],
      rateSparkTs: [],
      rates: null,
      context: { database: null, databases: [] }
    });
    expect(item(card(early.flow, 'tables'), 'database')).toMatchObject({ options: ['warehouse'] });
    const top = item(tables, 'top') as Extract<MetricItemSpec, { kind: 'list' }>;
    expect(top.rows[0]?.cells).toMatchObject({ table: 'sales.order_events', dead: '28.4M' });
    expect(top.rows[2]?.cells['vacuum']).toBe('never');
    const denied = card(
      cardsOf(
        sample({
          tables: null,
          unavailable: [{ section: 'tables', reason: 'privilege', hint: 'No CONNECT.' }]
        })
      ).flow,
      'tables'
    );
    // The picker stays, so another database can be picked.
    expect(denied.items.map((i) => i.kind)).toEqual(['picker', 'notice']);
  });

  it('members: this server and its walsenders, the slots; none for a server with no peer', () => {
    const members = cardsOf(PG_SNAPSHOT).members!;
    expect(members.title).toBe('Replication: primary');
    expect(members.rows?.map((r) => [r.name, r.state, r.tone])).toEqual([
      ['analytics.db.internal:5432', 'PRIMARY', 'primary'],
      ['analytics-replica-1', 'STREAMING', 'ok'],
      ['analytics-replica-2', 'CATCHUP', 'warn']
    ]);
    expect(members.rows?.[2]?.facts).toContainEqual({ text: 'lag 14s', tone: 'warn' });
    expect(members.items?.[0]).toMatchObject({ kind: 'list', key: 'slots' });
    const standby = cardsOf(PG_SNAPSHOT_PLAIN_STANDBY).members!;
    expect(standby.rows?.map((r) => r.state)).toEqual(['STANDBY', 'HIDDEN']);
    expect(standby.items?.at(-1)).toMatchObject({ title: 'Details hidden' });
    const alone = sample({
      replication: { ...PG_SNAPSHOT.replication!, senders: [], slots: [] }
    });
    expect(cardsOf(alone).members).toBeNull();
  });
});
