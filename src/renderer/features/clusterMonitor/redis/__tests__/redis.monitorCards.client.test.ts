/**
 * The Redis Cluster Monitor's cards, from a snapshot through the adapter: a value the server did
 * not send is a dash and never 0, a refused INFO is "Not available" with a hint that says why,
 * Memory and Clients set against their limits, Persistence in words, the keyspace list and the
 * replication card.
 */
import type {
  MetricCardSpec,
  MetricItemSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import { redisMonitorAdapter } from '@renderer/features/clusterMonitor/redis/redis.monitorAdapter';
import { redisRates } from '@renderer/features/clusterMonitor/redis/redis.monitorModel';
import type { RedisSnapshot } from '@shared/providers/monitor/monitorWireRedis';
import { describe, expect, it } from 'vitest';

const MIB = 1024 ** 2;

function snapshot(patch: Partial<RedisSnapshot> = {}): RedisSnapshot {
  return {
    provider: 'redis',
    collectedAt: '2026-11-06T10:00:00.000Z',
    durationMs: 2,
    unavailable: [],
    server: {
      endpoint: 'cache.local:6379',
      serverName: 'redis',
      version: '8.0.3',
      mode: 'standalone',
      role: 'master',
      uptimeSeconds: 3600,
      runId: 'run-a',
      loading: false
    },
    info: {
      used_memory: 50 * MIB,
      maxmemory: 100 * MIB,
      connected_clients: 10,
      blocked_clients: 0,
      total_commands_processed: 1_000,
      keyspace_hits: 900,
      keyspace_misses: 100,
      rdb_saves: 3,
      rdb_last_save_time: Date.parse('2026-11-06T09:58:00.000Z') / 1000
    },
    text: { maxmemory_policy: 'allkeys-lru', rdb_last_bgsave_status: 'ok' },
    maxClients: 100,
    keyspace: [
      { db: 0, keys: 10, expires: 4, avgTtlMs: null },
      { db: 3, keys: 5, expires: 0, avgTtlMs: null }
    ],
    replication: { role: 'master', replicas: [], masterOffset: 0, master: null },
    ...patch
  };
}

/** The cards of a sample, with the rates between it and the one before when given. */
function cardsOf(now: RedisSnapshot, before?: RedisSnapshot) {
  const model = redisMonitorAdapter.toModel(now);
  const samples = [
    ...(before ? [{ timestamp: 0, data: redisMonitorAdapter.toModel(before) }] : []),
    { timestamp: 10_000, data: model }
  ];
  return redisMonitorAdapter.cards({
    model,
    samples,
    sparkTs: samples.map((s) => s.timestamp),
    rateSparkTs: samples.map((s) => s.timestamp),
    rates: before ? redisRates(samples) : null
  });
}

const cardOf = (cards: ReturnType<typeof cardsOf>, key: string): MetricCardSpec => {
  const found = cards.flow.find((card) => card.key === key);
  if (!found) throw new Error(`no card ${key}`);
  return found;
};

/** A card's rows as `label: value (sub value)`, and its other items by kind. */
const lines = (card: MetricCardSpec) =>
  card.items.map((item: MetricItemSpec) => {
    if (item.kind === 'row') {
      return `${item.label}: ${item.value}${item.subValue ? ` (${item.subValue})` : ''}`;
    }
    if (item.kind === 'bar') return `${item.label} bar ${item.display}`;
    if (item.kind === 'notice') return `notice ${item.title}: ${item.hint}`;
    return item.kind;
  });

describe('a value the server did not send', () => {
  it('shows a dash, and a rate needs two samples', () => {
    const cards = cardsOf(snapshot());
    expect(lines(cardOf(cards, 'commands'))).toEqual([
      'Commands/s: —',
      'Now/s: —',
      'Connections/s: —',
      'Rejected/s: —'
    ]);
    expect(lines(cardOf(cards, 'network'))).toEqual(['In/s: —', 'Out/s: —']);
  });

  it('a rate between two samples is per second, and bytes are bytes per second', () => {
    const before = snapshot({
      info: { ...snapshot().info, total_net_input_bytes: 0, total_commands_processed: 1_000 }
    });
    const now = snapshot({
      info: {
        ...snapshot().info,
        total_net_input_bytes: 10 * 1024,
        total_commands_processed: 3_000
      }
    });
    const cards = cardsOf(now, before);
    expect(lines(cardOf(cards, 'commands'))[0]).toBe('Commands/s: 200');
    expect(lines(cardOf(cards, 'network'))[0]).toMatch(/^In\/s: 1(\.0)? KB\/s$/);
    // The totals name the counters the server sent and a dash for the rest.
    expect(cards.totals.map((total) => [total.label, total.value])).toEqual([
      ['Commands', '3.0K'],
      ['Hits', '900'],
      ['Misses', '100'],
      ['Evicted', '—'],
      ['Received', expect.stringMatching(/KB/)],
      ['Sent', '—']
    ]);
  });
});

describe('a refused INFO', () => {
  it.each([
    [
      'the user lacks the right',
      { section: 'info', reason: 'privilege' },
      'The connected user cannot read this.'
    ],
    [
      'the server did not answer',
      { section: 'info', reason: 'error' },
      'The server did not answer this read. The next sample tries again.'
    ],
    [
      'the server named its own hint',
      { section: 'info', reason: 'privilege', hint: 'Grant +info.' },
      'Grant +info.'
    ]
  ])('when %s, every card says Not available and why', (_name, unavailable, hint) => {
    const cards = cardsOf(snapshot({ unavailable: [unavailable as never] }));
    for (const card of cards.flow) {
      expect(lines(card)).toEqual([`notice Not available: ${hint}`]);
    }
  });
});

describe('Memory and Clients against their limits', () => {
  it('Memory is used of maxmemory, with its bar and the eviction policy', () => {
    const memory = lines(cardOf(cardsOf(snapshot()), 'memory'));
    expect(memory.slice(0, 3)).toEqual([
      'Used: 50.0 MB (of 100 MB)',
      'Of maxmemory bar 50%',
      'Eviction policy: allkeys-lru'
    ]);
    expect(memory).toContain('Resident: —');
  });

  it('no limit says so, and a server that sent no maxmemory says nothing of one', () => {
    const noLimit = lines(
      cardOf(cardsOf(snapshot({ info: { ...snapshot().info, maxmemory: 0 } })), 'memory')
    );
    expect(noLimit.slice(0, 2)).toEqual(['Used: 50.0 MB', 'Limit: No limit']);
    const { maxmemory: _dropped, ...info } = snapshot().info;
    const unknown = lines(cardOf(cardsOf(snapshot({ info })), 'memory'));
    expect(unknown.some((line) => line.startsWith('Limit'))).toBe(false);
    expect(unknown.some((line) => line.includes('bar'))).toBe(false);
  });

  it('Clients has its bar only against a maxclients above 0', () => {
    expect(lines(cardOf(cardsOf(snapshot()), 'clients'))).toEqual([
      'Connected: 10',
      'Of 100 maxclients bar 10.0%',
      'Blocked: 0'
    ]);
    expect(lines(cardOf(cardsOf(snapshot({ maxClients: 0 })), 'clients'))).toEqual([
      'Connected: 10',
      'Blocked: 0'
    ]);
  });

  it('the hit ratio is since start until there are enough recent lookups', () => {
    expect(lines(cardOf(cardsOf(snapshot()), 'cache'))[0]).toBe('Hit ratio: 90.0% (since start)');
    const { keyspace_hits: _h, keyspace_misses: _m, ...info } = snapshot().info;
    expect(lines(cardOf(cardsOf(snapshot({ info })), 'cache'))[0]).toBe('Hit ratio: —');
  });
});

describe('Persistence in words', () => {
  it('the last save, how long ago, and the AOF', () => {
    expect(lines(cardOf(cardsOf(snapshot()), 'persistence'))).toEqual([
      'Last save: OK',
      'Saved: 2m 0s ago',
      'Changes since save: —',
      'AOF: Off'
    ]);
  });

  it('a failed save, a server that never saved, and an AOF write that failed', () => {
    const failed = snapshot({
      info: { ...snapshot().info, rdb_saves: 0, aof_enabled: 1 },
      text: { rdb_last_bgsave_status: 'err', aof_last_write_status: 'err' }
    });
    expect(lines(cardOf(cardsOf(failed), 'persistence'))).toEqual([
      'Last save: Failed',
      'Saved: Not since the start',
      'Changes since save: —',
      'AOF: Failed'
    ]);
    const aofOn = snapshot({ info: { ...snapshot().info, aof_enabled: 1 }, text: {} });
    expect(lines(cardOf(cardsOf(aofOn), 'persistence'))).toEqual([
      'Last save: —',
      'Saved: 2m 0s ago',
      'Changes since save: —',
      'AOF: On'
    ]);
  });
});

describe('the keyspace list', () => {
  it('lists the first eight databases and says how many more', () => {
    const keyspace = Array.from({ length: 10 }, (_, db) => ({
      db,
      keys: db + 1,
      expires: 0,
      avgTtlMs: null
    }));
    const card = cardOf(cardsOf(snapshot({ keyspace })), 'keyspace');
    const list = card.items.find((item) => item.kind === 'list');
    expect(list).toMatchObject({ more: '2 more', empty: 'No database holds a key.' });
    expect((list as unknown as { rows: unknown[] }).rows).toHaveLength(8);
    const few = cardOf(cardsOf(snapshot()), 'keyspace').items.find((item) => item.kind === 'list');
    expect(few).not.toHaveProperty('more');
  });
});

describe('the replication card', () => {
  it('a master with no replica has none; one with replicas lists their state, lag and offset', () => {
    expect(cardsOf(snapshot()).members).toBeNull();
    const members = cardsOf(
      snapshot({
        replication: {
          role: 'master',
          masterOffset: 5_000,
          master: null,
          replicas: [
            { address: '10.0.0.2:6379', state: 'online', offset: 5_000, lagSeconds: 0 },
            { address: '10.0.0.3:6379', state: 'wait_bgsave', offset: 1_000, lagSeconds: 30 },
            { address: '10.0.0.4:6379', state: null, offset: null, lagSeconds: null }
          ]
        }
      })
    ).members;
    expect(
      members?.rows?.map((row) => [row.name, row.state, row.tone, row.healthy, row.facts])
    ).toEqual([
      ['cache.local:6379', 'master', 'primary', true, []],
      ['10.0.0.2:6379', 'online', 'ok', true, [{ text: 'lag 0.0s' }]],
      [
        '10.0.0.3:6379',
        'wait_bgsave',
        'warn',
        false,
        [{ text: 'lag 30s', tone: 'warn' }, { text: expect.stringMatching(/behind$/) }]
      ],
      ['10.0.0.4:6379', 'unknown', 'warn', null, []]
    ]);
  });

  it('a replica shows its master and whether the link is up', () => {
    const replica = (linkUp: boolean | null, syncInProgress: boolean) =>
      cardsOf(
        snapshot({
          server: { ...snapshot().server!, role: 'replica' },
          replication: {
            role: 'replica',
            replicas: [],
            masterOffset: null,
            master: { host: '10.0.0.1', linkUp, syncInProgress } as never
          }
        })
      ).members?.rows?.[1];
    expect(replica(false, true)).toMatchObject({
      name: '10.0.0.1',
      tone: 'warn',
      healthy: false,
      facts: [{ text: 'link down', tone: 'critical' }, { text: 'syncing' }]
    });
    expect(replica(true, false)).toMatchObject({ tone: 'ok', facts: [{ text: 'link up' }] });
  });
});
