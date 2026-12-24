/**
 * The Redis Cluster Monitor adapter: the model from INFO's names, the rates and a restart, the
 * chips (Persistence, Blocked as a count only), a refused INFO, the header, and the Operations
 * view's rows and Kill signal.
 */
import { redisMonitorAdapter } from '@renderer/features/clusterMonitor/redis/redis.monitorAdapter';
import {
  hitRatio,
  redisRates,
  replicationHealth
} from '@renderer/features/clusterMonitor/redis/redis.monitorModel';
import {
  RD_TRUNCATED_NOTICE,
  redisOperations,
  toRdList,
  toRdOperation
} from '@renderer/features/clusterMonitor/redis/redis.monitorOperations';
import type { RedisClient, RedisSnapshot } from '@shared/providers/monitor/monitorWireRedis';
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
      rdb_saves: 3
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

const model = (w: RedisSnapshot) => redisMonitorAdapter.toModel(w);
const chips = (w: RedisSnapshot) => redisMonitorAdapter.health(model(w), null);
const chip = (w: RedisSnapshot, label: string) => chips(w).find((alert) => alert.label === label);
const withInfo = (info: Record<string, number>) =>
  snapshot({ info: { ...snapshot().info, ...info } });

describe('the model', () => {
  it('reads INFO by its names; a field the server did not send stays absent', () => {
    const m = model(snapshot());
    expect(m.gauges['usedMemory']).toBe(50 * MIB);
    expect(m.gauges['maxClients']).toBe(100);
    expect(m.gauges['keys']).toBe(15);
    expect(m.gauges['expires']).toBe(4);
    expect('usedMemoryRss' in m.gauges).toBe(false);
    expect(m.counters['commands']).toBe(1_000);
  });

  it('maxmemory 0 is no limit: no gauge and no Memory chip', () => {
    const w = withInfo({ maxmemory: 0 });
    expect('maxMemory' in model(w).gauges).toBe(false);
    expect(chip(w, 'Memory')).toBeUndefined();
  });

  it('rates: per second within one run; a new run_id or a reset counter gives none', () => {
    const first = { timestamp: 0, data: model(snapshot()) };
    const later = withInfo({ total_commands_processed: 3_000 });
    expect(redisRates([first, { timestamp: 10_000, data: model(later) }]).commands).toBe(200);
    const restarted = snapshot({
      server: { ...snapshot().server!, runId: 'run-b' },
      info: { ...later.info }
    });
    expect('commands' in redisRates([first, { timestamp: 10_000, data: model(restarted) }])).toBe(
      false
    );
    const reset = withInfo({ total_commands_processed: 10 });
    expect('commands' in redisRates([first, { timestamp: 10_000, data: model(reset) }])).toBe(
      false
    );
  });

  it('no rate while the server loads, without a run_id, or when uptime fell', () => {
    const first = { timestamp: 0, data: model(snapshot()) };
    const later = (server: Partial<NonNullable<RedisSnapshot['server']>>) => ({
      timestamp: 10_000,
      data: model(
        snapshot({
          server: { ...snapshot().server!, ...server },
          info: { ...snapshot().info, total_commands_processed: 3_000 }
        })
      )
    });
    expect(redisRates([first, later({ uptimeSeconds: 3610 })]).commands).toBe(200);
    expect('commands' in redisRates([first, later({ loading: true })])).toBe(false);
    expect('commands' in redisRates([first, later({ uptimeSeconds: 5 })])).toBe(false);
    const noRun = {
      timestamp: 0,
      data: model(snapshot({ server: { ...snapshot().server!, runId: null } }))
    };
    expect('commands' in redisRates([noRun, later({ runId: null })])).toBe(false);
  });

  it('only a sent maxmemory 0 is no limit', () => {
    expect(model(withInfo({ maxmemory: 0 })).gauges['noMemoryLimit']).toBe(1);
    const { maxmemory: _, ...rest } = snapshot().info;
    expect('noMemoryLimit' in model(snapshot({ info: rest })).gauges).toBe(false);
  });

  it('the hit ratio: recent with enough lookups, else since start, else none', () => {
    const m = model(snapshot());
    expect(hitRatio(m, { hits: 30, misses: 10 } as never)).toEqual({ percent: 75, recent: true });
    // Under 20 lookups a second, one miss would swing the ratio, so the ratio since the start
    // judges.
    expect(hitRatio(m, { hits: 3, misses: 1 } as never)).toEqual({ percent: 90, recent: false });
    expect(hitRatio(m, { hits: 0, misses: 0 } as never)).toEqual({ percent: 90, recent: false });
    const quiet = model(withInfo({ keyspace_hits: 5, keyspace_misses: 5 }));
    expect(hitRatio(quiet, null)).toBeNull();
  });
});

describe('the health panel', () => {
  it('Memory against maxmemory, and noeviction says writes fail', () => {
    expect(chip(withInfo({ used_memory: 85 * MIB }), 'Memory')).toMatchObject({
      value: '85%',
      severity: 'warn'
    });
    const full = snapshot({
      info: { ...snapshot().info, used_memory: 97 * MIB },
      text: { ...snapshot().text, maxmemory_policy: 'noeviction' }
    });
    expect(chip(full, 'Memory')?.severity).toBe('critical');
    expect(chip(full, 'Memory')?.detail).toContain('writes fail');
  });

  it('Hit Ratio warns under 80% and is critical under 50%', () => {
    expect(
      chip(withInfo({ keyspace_hits: 700, keyspace_misses: 300 }), 'Hit Ratio')?.severity
    ).toBe('warn');
    expect(
      chip(withInfo({ keyspace_hits: 400, keyspace_misses: 600 }), 'Hit Ratio')?.severity
    ).toBe('critical');
  });

  it('Clients against maxclients; with no maxclients a count marked partial', () => {
    expect(chip(withInfo({ connected_clients: 90 }), 'Clients')).toMatchObject({
      value: '90/100',
      severity: 'warn'
    });
    expect(chip(snapshot({ maxClients: null }), 'Clients')).toMatchObject({
      value: '10',
      severity: 'ok',
      partial: true
    });
  });

  it('Blocked is a count and never warns', () => {
    expect(chip(snapshot(), 'Blocked')).toBeUndefined();
    expect(chip(withInfo({ blocked_clients: 400 }), 'Blocked')).toMatchObject({
      value: '400',
      severity: 'ok'
    });
  });

  it('Replica Lag by the worst replica; a replica not online is critical', () => {
    const replicas = (lagSeconds: number, state = 'online') =>
      snapshot({
        replication: {
          role: 'master',
          masterOffset: 10,
          master: null,
          replicas: [
            { address: '10.0.0.2:6379', state: 'online', offset: 10, lagSeconds: 0 },
            { address: '10.0.0.3:6379', state, offset: 9, lagSeconds }
          ]
        }
      });
    expect(chip(snapshot(), 'Replica Lag')).toBeUndefined();
    expect(chip(replicas(15), 'Replica Lag')).toMatchObject({ severity: 'warn' });
    expect(chip(replicas(1, 'wait_bgsave'), 'Replica Lag')).toMatchObject({
      value: 'Broken',
      severity: 'critical'
    });
    const replica = snapshot({
      replication: {
        role: 'replica',
        replicas: [],
        masterOffset: null,
        master: {
          host: 'm',
          linkUp: false,
          lastIoSecondsAgo: null,
          syncInProgress: false,
          offset: 1
        }
      }
    });
    expect(replicationHealth(model(replica))?.broken).toContain('link to the master is down');
  });

  it('on a replica, the time since the master sent data warns only past 30 seconds', () => {
    const replica = (lastIoSecondsAgo: number) =>
      snapshot({
        replication: {
          role: 'replica',
          replicas: [],
          masterOffset: null,
          master: { host: 'm', linkUp: true, lastIoSecondsAgo, syncInProgress: false, offset: 1 }
        }
      });
    // A quiet master pings every 10 seconds: 11 is normal.
    expect(chip(replica(11), 'Replica Lag')?.severity).toBe('ok');
    expect(chip(replica(45), 'Replica Lag')).toMatchObject({
      severity: 'warn',
      detail: 'The master last sent data 45s ago.'
    });
    expect(chip(replica(90), 'Replica Lag')?.severity).toBe('critical');
  });

  it('Persistence: absent when nothing persists, critical when the last save failed', () => {
    expect(chip(withInfo({ rdb_saves: 0 }), 'Persistence')).toBeUndefined();
    expect(chip(snapshot(), 'Persistence')).toMatchObject({ value: 'OK', severity: 'ok' });
    const failed = snapshot({ text: { ...snapshot().text, rdb_last_bgsave_status: 'err' } });
    expect(chip(failed, 'Persistence')).toMatchObject({ value: 'Failed', severity: 'critical' });
    expect(chip(failed, 'Persistence')?.detail).toContain('stop-writes-on-bgsave-error');
  });

  it('a server that never saved has no chip, though it reports a save time', () => {
    const off = withInfo({ rdb_saves: 0, rdb_last_save_time: 1_793_000_000, aof_enabled: 0 });
    expect(chip(off, 'Persistence')).toBeUndefined();
    const cards = redisMonitorAdapter.cards({
      model: model(off),
      samples: [],
      sparkTs: [],
      rateSparkTs: [],
      rates: null
    });
    const persistence = cards.flow.find((c) => c.key === 'persistence');
    expect(JSON.stringify(persistence)).toContain('Not since the start');
  });

  it('an AOF write failure is critical; a failed rewrite only warns', () => {
    const aof = (status: Record<string, string>) =>
      snapshot({
        info: { ...snapshot().info, aof_enabled: 1 },
        text: { ...snapshot().text, ...status }
      });
    expect(chip(aof({ aof_last_write_status: 'err' }), 'Persistence')).toMatchObject({
      severity: 'critical',
      detail: expect.stringContaining('AOF')
    });
    expect(chip(aof({ aof_last_bgrewrite_status: 'err' }), 'Persistence')).toMatchObject({
      value: 'Rewrite failed',
      severity: 'warn'
    });
    // AOF off: a stale rewrite status says nothing.
    const stale = snapshot({
      text: { ...snapshot().text, aof_last_bgrewrite_status: 'err', aof_last_write_status: 'err' }
    });
    expect(chip(stale, 'Persistence')).toMatchObject({ value: 'OK', severity: 'ok' });
  });

  it('a healthy hit ratio names no level', () => {
    expect(chip(snapshot(), 'Hit Ratio')?.detail).toBe(
      '90.0% of key lookups found their key since the server started.'
    );
  });

  it('a refused INFO makes the chips Not available with the grant, never an error', () => {
    const refused = snapshot({
      server: null,
      info: {},
      text: {},
      maxClients: null,
      keyspace: [],
      replication: null,
      unavailable: [{ section: 'info', reason: 'privilege', hint: 'Grant the user +info.' }]
    });
    expect(chips(refused).map((alert) => [alert.label, alert.value, alert.severity])).toEqual([
      ['Memory', 'Not available', 'unknown'],
      ['Clients', 'Not available', 'unknown'],
      ['Persistence', 'Not available', 'unknown']
    ]);
    expect(redisMonitorAdapter.header(model(refused)).facts).toEqual([
      'The server details are not available'
    ]);
  });
});

describe('the header', () => {
  it('names Valkey, the role, and a cluster node shows this node only', () => {
    const valkey = snapshot({
      server: { ...snapshot().server!, serverName: 'valkey', version: '8.1.1', mode: 'cluster' }
    });
    const h = redisMonitorAdapter.header(model(valkey));
    expect(h.host).toBe('cache.local:6379');
    expect(h.badge).toBe('Cluster node');
    expect(h.facts).toEqual(
      expect.arrayContaining(['Valkey 8.1.1', 'Master', 'Shows this node only'])
    );
  });
});

describe('the Operations view', () => {
  const client = (patch: Partial<RedisClient> = {}): RedisClient => ({
    id: '42',
    addr: '10.0.0.9:4000',
    name: 'worker',
    user: 'app',
    db: 2,
    ageSeconds: 600,
    idleSeconds: 30,
    flags: 'N',
    cmd: 'get',
    memoryBytes: 2048,
    lib: null,
    ...patch
  });

  it('a blocked client waits its idle time; any other client waits 0', () => {
    expect(toRdOperation(client({ flags: 'b', cmd: 'blpop' }))).toMatchObject({
      type: 'blocked',
      durationSecs: 30,
      namespace: 'db2',
      commandShape: 'blpop'
    });
    expect(toRdOperation(client())).toMatchObject({ type: 'client', durationSecs: 0 });
    expect(toRdOperation(client({ flags: 'P' })).type).toBe('pub/sub');
  });

  it('the list says why it is empty or cut', () => {
    const base = {
      provider: 'redis' as const,
      collectedAt: '2026-11-06T10:00:00.000Z',
      durationMs: 1,
      clients: [client()]
    };
    expect(toRdList({ ...base, truncated: true, unavailable: null }).notice).toBe(
      RD_TRUNCATED_NOTICE
    );
    expect(
      toRdList({
        ...base,
        clients: [],
        truncated: false,
        unavailable: { section: 'clients', reason: 'privilege', hint: 'Grant +client|list.' }
      }).notice
    ).toBe('Grant +client|list.');
  });

  it('Kill names the client by its id and its address', () => {
    const row = toRdOperation(client());
    expect(redisOperations.sessions?.signal(row, 'kill')).toEqual({
      clientId: '42',
      addr: '10.0.0.9:4000',
      action: 'kill'
    });
    expect(
      redisOperations.sessions?.signal(toRdOperation(client({ addr: null })), 'kill')
    ).toBeNull();
  });
});
