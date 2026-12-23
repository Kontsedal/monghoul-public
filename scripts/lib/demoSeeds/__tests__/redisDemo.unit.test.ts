import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  checkRedisDemo,
  checkRedisDemoWith,
  globalScore,
  orderId,
  REDIS_DEMO_ENDPOINT,
  REDIS_DEMO_KEYS,
  REDIS_DEMO_PORT,
  REDIS_DEMO_SEED_VERSION,
  type RedisDemoSend,
  redisDemoCommands
} from '../redisDemo';

/**
 * The Redis demo server's seed and check, with no server: the seed's keys and their counts, the
 * TTLs, the leaderboard and the stream's groups, the marker; each branch of the check against
 * scripted replies; and guards that keep the compose service off the test fixture's ports and on
 * its image. The live seed is in `tests/integration/providers/redis/redisDemo.integration.test.ts`.
 */

const ROOT = REPO_ROOT;
const text = (arg: unknown) =>
  typeof arg === 'string' ? arg : Buffer.from(arg as Uint8Array).toString('latin1');

/** The commands that make a key: their second argument is the key. */
const MAKERS = new Set([
  'SET',
  'HSET',
  'RPUSH',
  'SADD',
  'ZADD',
  'XADD',
  'PFADD',
  'GEOADD',
  'SETBIT',
  'JSON.SET',
  'VADD'
]);

function keysOf(database: 0 | 1): Set<string> {
  return new Set(
    redisDemoCommands()
      .filter((command) => command.database === database && MAKERS.has(text(command.args[0])))
      .map((command) => text(command.args[1]))
  );
}

const commandsNamed = (name: string) =>
  redisDemoCommands()
    .map((command) => command.args.map(text))
    .filter((args) => args[0] === name);

describe('the seed', () => {
  it('makes 327 keys in db0 and 1,200 in db1, and the marker says so', () => {
    expect(keysOf(0).size).toBe(REDIS_DEMO_KEYS[0]);
    expect(keysOf(1).size).toBe(REDIS_DEMO_KEYS[1]);
    const marker = commandsNamed('HSET').find((args) => args[1] === 'demo:info');
    expect(marker).toEqual([
      'HSET',
      'demo:info',
      'seed_version',
      REDIS_DEMO_SEED_VERSION,
      'keys_db0',
      '327',
      'keys_db1',
      '1200'
    ]);
    // The marker is the last command of db0: it says the whole seed ran.
    const db0 = redisDemoCommands().filter((command) => command.database === 0);
    expect(text(db0.at(-1)?.args[1])).toBe('demo:info');
  });

  it('gives every session and every cache page a TTL of 2 hours or more, and no user or product one', () => {
    const expires = commandsNamed('EXPIRE');
    expect(expires).toHaveLength(40);
    for (const [, key, seconds] of expires) {
      expect(key).toStartWith('session:');
      expect(Number(seconds)).toBeGreaterThanOrEqual(7_200);
    }
    const cache = commandsNamed('SET').filter((args) => args[1]?.startsWith('cache:'));
    expect(cache).toHaveLength(1_200);
    for (const args of cache) expect(args.slice(3)).toEqual(['EX', '7776000']);
    expect([...keysOf(0)].filter((key) => key.startsWith('session:'))).toHaveLength(40);
  });

  it('has no tie on the leaderboard, and a stream of 40 IDs in order with two groups', () => {
    const scores = Array.from({ length: 100 }, (_, at) => globalScore(at + 1));
    expect(new Set(scores).size).toBe(100);
    const ids = commandsNamed('XADD').map((args) => args[2] as string);
    expect(ids).toEqual(Array.from({ length: 40 }, (_, at) => orderId(at + 1)));
    expect([...ids].sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]))).toEqual(ids);
    expect(commandsNamed('XGROUP').map((args) => args[3])).toEqual(['billing', 'shipping']);
    const reads = commandsNamed('XREADGROUP').map((args) => [args[2], args[3], args[5]]);
    expect(reads).toEqual([
      ['billing', 'worker-1', '10'],
      ['billing', 'worker-2', '5'],
      ['shipping', 'courier-1', '100']
    ]);
    // billing: 15 read, 3 acked: 12 pending. shipping: all 40 acked.
    const acks = commandsNamed('XACK').map((args) => [args[2], args.length - 3]);
    expect(acks).toEqual([
      ['billing', 3],
      ['shipping', 40]
    ]);
  });

  it('keeps a value that is not UTF-8, and no FLUSHALL or other database', () => {
    const logo = redisDemoCommands().find((command) => text(command.args[1]) === 'blob:logo');
    expect(logo?.args[2]).toBeInstanceOf(Uint8Array);
    expect(() =>
      new TextDecoder('utf-8', { fatal: true }).decode(logo?.args[2] as Uint8Array)
    ).toThrow();
    const names = new Set(redisDemoCommands().map((command) => text(command.args[0])));
    for (const forbidden of ['FLUSHALL', 'FLUSHDB', 'SELECT', 'KEYS'])
      expect(names.has(forbidden)).toBe(false);
    expect(new Set(redisDemoCommands().map((command) => command.database))).toEqual(
      new Set([0, 1])
    );
  });
});

/** The replies of a whole seed, by command, with patches. */
function scripted(
  patch: Record<string, RedisReply> = {},
  keyspace = 'db0:keys=327\r\ndb1:keys=1200\r\n'
) {
  const enc = (value: string) => new TextEncoder().encode(value);
  const bulk = (value: string): RedisReply => ({ kind: 'bulk', bytes: enc(value) });
  const simple = (value: string): RedisReply => ({ kind: 'simple', bytes: enc(value) });
  const types: Record<string, string> = {
    'str:greeting': 'string',
    'user:1': 'hash',
    'queue:emails': 'list',
    'online:users': 'set',
    'leaderboard:global': 'zset',
    'stream:orders': 'stream',
    'json:product:1': 'ReJSON-RL',
    'vset:products': 'vectorset'
  };
  const send: RedisDemoSend = async (database, args) => {
    const [name, a] = args.map(text);
    const id = `${database}:${name}${a ? ` ${a}` : ''}`;
    if (patch[id]) return patch[id];
    if (name === 'HGET') return bulk(REDIS_DEMO_SEED_VERSION);
    if (name === 'TYPE') return simple(types[a as string] ?? 'none');
    if (name === 'ZCARD') return { kind: 'integer', text: '100' };
    if (name === 'XLEN') return { kind: 'integer', text: '40' };
    if (name === 'XINFO')
      return {
        kind: 'array',
        items: [
          { kind: 'array', items: [] },
          { kind: 'array', items: [] }
        ]
      };
    if (name === 'DBSIZE') return { kind: 'integer', text: database === 1 ? '1200' : '327' };
    if (name === 'SCAN')
      return {
        kind: 'array',
        items: [bulk('0'), { kind: 'array', items: [bulk('session:0001')] }]
      };
    if (name === 'TTL') return { kind: 'integer', text: '7000' };
    if (name === 'INFO') return bulk(`# Keyspace\r\n${keyspace}`);
    return { kind: 'null' };
  };
  return send;
}

describe('the check', () => {
  let printed: string[];
  let spy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    printed = [];
    spy = spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
  });
  afterEach(() => spy.mockRestore());

  it('passes on the whole seed with the success line', async () => {
    expect(await checkRedisDemoWith(scripted())).toBe(true);
    expect(printed).toEqual(['✅ The Redis demo server holds the seed (db0, db1).']);
  });

  it('fails with no marker or another version', async () => {
    expect(await checkRedisDemoWith(scripted({ '0:HGET demo:info': { kind: 'null' } }))).toBe(
      false
    );
    expect(printed[0]).toBe(
      `❌ The Redis demo server holds seed version none, not ${REDIS_DEMO_SEED_VERSION}.`
    );
    printed = [];
    const enc = new TextEncoder();
    expect(
      await checkRedisDemoWith(
        scripted({ '0:HGET demo:info': { kind: 'bulk', bytes: enc.encode('9') } })
      )
    ).toBe(false);
    expect(printed[0]).toContain('seed version 9');
  });

  it('names each lack: a wrong type, a short leaderboard, one group, a short db1, no live session', async () => {
    const send = scripted({
      '0:TYPE vset:products': { kind: 'simple', bytes: new TextEncoder().encode('none') },
      '0:ZCARD leaderboard:global': { kind: 'integer', text: '99' },
      '0:XINFO GROUPS': { kind: 'array', items: [{ kind: 'array', items: [] }] },
      '1:DBSIZE': { kind: 'integer', text: '10' },
      '0:TTL session:0001': { kind: 'integer', text: '-2' }
    });
    expect(await checkRedisDemoWith(send)).toBe(false);
    expect(printed[0]).toBe(
      `❌ The Redis demo server on 127.0.0.1:${REDIS_DEMO_PORT} lacks: vset:products (vectorset), leaderboard:global (100 members), stream:orders (2 groups), db1 (1200 keys), session:* (a key with a time to live).`
    );
  });

  it('reports a database the seed did not fill, and fails', async () => {
    expect(
      await checkRedisDemoWith(scripted({}, 'db0:keys=327\r\ndb1:keys=1200\r\ndb3:keys=1\r\n'))
    ).toBe(false);
    expect(printed).toContain('    db3');
    expect(printed[0]).toBe('⚠️  1 Redis database(s) were not filled by the seed:');
  });

  it('a server that does not answer is a false answer with its address, not a throw', async () => {
    const answer = await checkRedisDemo({ ...REDIS_DEMO_ENDPOINT, port: 1 });
    expect(answer).toBe(false);
    expect(printed[0]).toStartWith(
      '❌ The Redis demo server on 127.0.0.1:1 does not answer as the seed made it:'
    );
    expect(printed.join('\n')).not.toContain('monghoul-demo');
  });
});

describe('the compose service and the logins', () => {
  const demo = readFileSync(join(ROOT, 'docker/docker-compose.demo.yml'), 'utf8');
  const fixture = readFileSync(join(ROOT, 'docker/docker-compose.redis-test.yml'), 'utf8');
  const block = demo.slice(demo.indexOf('  redis-demo:'), demo.indexOf('\nnetworks:'));

  it("runs the fixture's Redis 8 image on loopback 56399, saving nothing, with the image's own modules", () => {
    const image = /image: (redis:8\.10\.3@sha256:[0-9a-f]{64})/.exec(block)?.[1];
    expect(image).toBeDefined();
    expect(fixture).toContain(`image: ${image}`);
    expect(block).toContain('container_name: monghoul-redis-demo');
    expect(block).toContain('"127.0.0.1:56399:6379"');
    for (const arg of ['--aclfile', '--save', '--appendonly']) expect(block).toContain(arg);
    // The image loads JSON for a redis-server command; a second --loadmodule stops the server.
    expect(block).not.toContain('--loadmodule');
    expect(fixture).not.toContain('56399');
  });

  it('turns the default user off and has the admin and the reader', () => {
    const acl = readFileSync(join(ROOT, 'docker/redis-demo/users.acl'), 'utf8');
    expect(acl).toContain('user default off');
    expect(acl).toContain('user monghoul_demo on >monghoul-demo');
    expect(acl).toContain('user demo_reader on >monghoul-demo-reader');
    expect(REDIS_DEMO_ENDPOINT).toMatchObject({
      port: 56399,
      username: 'monghoul_demo',
      tls: null
    });
  });
});
