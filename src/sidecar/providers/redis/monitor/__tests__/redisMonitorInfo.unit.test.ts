/**
 * The Redis Cluster Monitor's parsers on real INFO texts of the three fixture servers (Redis
 * 6.2.24, Redis 7.4, Redis 8, Valkey 8), captured as the admin user with plain `INFO`.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  clientOf,
  isBlocked,
  LIVE_CLIENTS_MAX,
  liveClients,
  parseInfo,
  parseSlowLog
} from '@sidecar/providers/redis/monitor/redisMonitorInfo';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

const fixture = (name: string) =>
  readFileSync(join(REPO_ROOT, 'tests/fixtures/redis', `info-${name}.txt`), 'utf8');

describe('parseInfo on the fixture servers', () => {
  it.each(['redis62', 'redis74', 'redis8', 'valkey8'])(
    '%s: the header, the numbers and the keyspace',
    (name) => {
      const parsed = parseInfo(fixture(name));
      expect(parsed.server.role).toBe('master');
      expect(parsed.server.mode).toBe('standalone');
      expect(parsed.server.uptimeSeconds).toBeGreaterThan(0);
      expect(parsed.server.runId).toMatch(/^[0-9a-f]{40}$/);
      expect(parsed.server.loading).toBe(false);
      // Numbers by their INFO names, and the text fields the cards read.
      expect(parsed.info['used_memory']).toBeGreaterThan(0);
      expect(parsed.info['total_commands_processed']).toBeGreaterThan(0);
      expect(parsed.info['maxclients']).toBe(10000);
      expect(parsed.text['maxmemory_policy']).toBe('noeviction');
      expect(parsed.text['rdb_last_bgsave_status']).toBe('ok');
      // A text field is not a number, and a number is not a text field.
      expect(parsed.info['maxmemory_policy']).toBeUndefined();
      expect(parsed.text['used_memory']).toBeUndefined();
      expect(parsed.keyspace.find((db) => db.db === 0)?.keys).toBeGreaterThan(0);
      expect(parsed.replication).toEqual({
        role: 'master',
        replicas: [],
        masterOffset: expect.any(Number),
        master: null
      });
    }
  );

  it('names Valkey by its own name and version, not its redis_version', () => {
    const { server } = parseInfo(fixture('valkey8'));
    expect(server.serverName).toBe('valkey');
    expect(server.version).toMatch(/^8\./);
    expect(parseInfo(fixture('redis8')).server.serverName).toBe('redis');
  });

  it('reads the server name, the version and the keyspace of a Redis 6.2 reply', () => {
    const parsed = parseInfo(fixture('redis62'));
    // 6.2 sends no server_name, so the name is redis and the version is redis_version.
    expect(parsed.text['server_name']).toBeUndefined();
    expect(parsed.server.serverName).toBe('redis');
    expect(parsed.server.version).toBe('6.2.24');
    expect(parsed.keyspace).toEqual([{ db: 0, keys: 3, expires: 1, avgTtlMs: 3598877 }]);
  });

  it('reads a master`s replicas and a replica`s link', () => {
    const master = parseInfo(
      [
        'role:master',
        'connected_slaves:2',
        'slave0:ip=10.0.0.2,port=6379,state=online,offset=1200,lag=0',
        'slave1:ip=10.0.0.3,port=6380,state=wait_bgsave,offset=0,lag=14',
        'master_repl_offset:1250'
      ].join('\r\n')
    ).replication;
    expect(master?.replicas).toEqual([
      { address: '10.0.0.2:6379', state: 'online', offset: 1200, lagSeconds: 0 },
      { address: '10.0.0.3:6380', state: 'wait_bgsave', offset: 0, lagSeconds: 14 }
    ]);
    expect(master?.masterOffset).toBe(1250);

    const replica = parseInfo(
      [
        'role:slave',
        'master_host:10.0.0.1',
        'master_link_status:down',
        'master_last_io_seconds_ago:-1',
        'master_sync_in_progress:0',
        'slave_repl_offset:900'
      ].join('\n')
    );
    expect(replica.server.role).toBe('replica');
    expect(replica.replication?.master).toEqual({
      host: '10.0.0.1',
      linkUp: false,
      lastIoSecondsAgo: -1,
      syncInProgress: false,
      offset: 900
    });
  });

  it('leaves a field the server did not send absent, never 0', () => {
    const parsed = parseInfo('# Server\nredis_version:6.2.14\n');
    expect(parsed.info['maxclients']).toBeUndefined();
    expect(parsed.server.uptimeSeconds).toBeNull();
    expect(parsed.replication).toBeNull();
  });
});

describe('CLIENT LIST', () => {
  const line = (over: Record<string, string>) =>
    Object.entries({
      id: '7',
      addr: '127.0.0.1:5000',
      name: '',
      age: '10',
      idle: '3',
      flags: 'N',
      db: '0',
      'tot-mem': '20000',
      cmd: 'get',
      user: 'default',
      'lib-name': '',
      'lib-ver': '',
      ...over
    })
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');

  it('reads one client, an empty name as null and the library as one text', () => {
    expect(clientOf(line({ 'lib-name': 'ioredis', 'lib-ver': '5.4' }))).toEqual({
      id: '7',
      addr: '127.0.0.1:5000',
      name: null,
      user: 'default',
      db: 0,
      ageSeconds: 10,
      idleSeconds: 3,
      flags: 'N',
      cmd: 'get',
      memoryBytes: 20000,
      lib: 'ioredis 5.4'
    });
  });

  it('leaves out the monitor and Monghoul`s clients, the blocked first, then the longest idle', () => {
    const body = [
      line({ id: '1', idle: '5' }),
      line({ id: '2', name: 'monghoul-browse' }),
      line({ id: '3', idle: '50' }),
      line({ id: '4', flags: 'b', idle: '1', cmd: 'blpop' }),
      line({ id: '99', name: 'worker' }),
      ''
    ].join('\n');
    const { clients, truncated } = liveClients(body, '99');
    expect(clients.map((c) => c.id)).toEqual(['4', '3', '1']);
    expect(isBlocked(clients[0]!)).toBe(true);
    expect(truncated).toBe(false);
  });

  it(`sends at most ${LIVE_CLIENTS_MAX} clients and says so`, () => {
    const body = Array.from({ length: LIVE_CLIENTS_MAX + 3 }, (_, i) =>
      line({ id: String(i + 1) })
    );
    const { clients, truncated } = liveClients(body.join('\n'), null);
    expect(clients).toHaveLength(LIVE_CLIENTS_MAX);
    expect(truncated).toBe(true);
  });
});

describe('SLOWLOG GET', () => {
  const bulk = (text: string): RedisReply => ({
    kind: 'bulk',
    bytes: new TextEncoder().encode(text)
  });
  const int = (n: number): RedisReply => ({ kind: 'integer', text: String(n) });
  const entry = (id: number, args: string[]): RedisReply => ({
    kind: 'array',
    items: [
      int(id),
      int(1_793_962_207),
      int(25_000),
      { kind: 'array', items: args.map(bulk) },
      bulk('127.0.0.1:5000'),
      bulk('')
    ]
  });

  it('reads each entry, its time and its arguments as redis-cli quotes them', () => {
    const [first] = parseSlowLog({ kind: 'array', items: [entry(12, ['SET', 'a b', 'x'])] });
    expect(first).toEqual({
      id: 12,
      time: new Date(1_793_962_207_000).toISOString(),
      durationMicros: 25_000,
      command: 'SET "a b" x',
      client: '127.0.0.1:5000',
      clientName: null
    });
  });

  it('hides a credential in the arguments', () => {
    const [config, acl] = parseSlowLog({
      kind: 'array',
      items: [
        entry(1, ['CONFIG', 'SET', 'requirepass', 's3cret']),
        entry(2, ['ACL', 'SETUSER', 'bob', 'on', '>pw'])
      ]
    });
    expect(config?.command).not.toContain('s3cret');
    expect(config?.command).toContain('<hidden>');
    expect(acl?.command).not.toContain('>pw');
  });

  it('hides AUTH, HELLO AUTH, masterauth and MIGRATE AUTH and AUTH2', () => {
    const rows = parseSlowLog({
      kind: 'array',
      items: [
        entry(1, ['AUTH', 'bob', 'pw-one']),
        entry(2, ['HELLO', '3', 'AUTH', 'bob', 'pw-two']),
        entry(3, ['CONFIG', 'SET', 'masterauth', 'pw-three']),
        entry(4, ['MIGRATE', 'h', '6379', '', '0', '5000', 'AUTH', 'pw-four', 'KEYS', 'k']),
        entry(5, ['MIGRATE', 'h', '6379', '', '0', '5000', 'AUTH2', 'bob', 'pw-five', 'KEYS', 'k'])
      ]
    });
    const secrets = ['pw-one', 'pw-two', 'pw-three', 'pw-four', 'pw-five'];
    expect(rows).toHaveLength(5);
    for (const [i, row] of rows.entries()) {
      expect(row.command).not.toContain(secrets[i]);
      expect(row.command).toContain('<hidden>');
    }
  });
});
