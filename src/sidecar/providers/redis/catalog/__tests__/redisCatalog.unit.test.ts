import { describe, expect, it } from 'bun:test';
import {
  configDatabases,
  keyspaceOf,
  type RedisRead,
  readRedisDatabases
} from '@sidecar/providers/redis/catalog/redisCatalog';
import {
  redisLocatorKey,
  redisLocatorSchema,
  redisParentKey
} from '@sidecar/providers/redis/catalog/redisLocator';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';

/**
 * The Redis databases read and the locator: the count from `CONFIG GET databases` or 16 with the
 * notice, the key counts from `INFO keyspace` or from `SELECT` and `DBSIZE` pairs, and the strict
 * locator whose identity is the key's bytes.
 */

const bytes = (text: string) => new TextEncoder().encode(text);
const bulk = (text: string): RedisReply => ({ kind: 'bulk', bytes: bytes(text) });
const err = (text: string): RedisReply => ({ kind: 'error', bytes: bytes(text) });
const int = (n: number): RedisReply => ({ kind: 'integer', text: String(n) });
const ok: RedisReply = { kind: 'simple', bytes: bytes('OK') };
const NOPERM = err("NOPERM User monghoul_writer has no permissions to run the 'info' command");
const CONFIG_NOPERM = err("NOPERM User x has no permissions to run the 'config|get' command");

const INFO_74 =
  '# Keyspace\r\ndb0:keys=24,expires=1,avg_ttl=3599000,subexpiry=0\r\ndb1:keys=200000,expires=0,avg_ttl=0,subexpiry=0\r\ndb15:keys=1,expires=0,avg_ttl=0,subexpiry=0\r\n';

/** A read that records each call and answers from `answer`. */
function fakeRead(answer: (database: number, commands: string[][]) => RedisReply[]) {
  const calls: { database: number; commands: string[][] }[] = [];
  const read: RedisRead = async (database, commands) => {
    const words = commands.map((args) => args.map(String));
    calls.push({ database, commands: words });
    return answer(database, words);
  };
  return { read, calls };
}

describe('configDatabases', () => {
  it('reads a RESP3 map and a RESP2 array; an error or no number is null', () => {
    expect(configDatabases({ kind: 'map', entries: [[bulk('databases'), bulk('16')]] })).toBe(16);
    expect(configDatabases({ kind: 'array', items: [bulk('databases'), bulk('64')] })).toBe(64);
    expect(configDatabases(CONFIG_NOPERM)).toBeNull();
    expect(configDatabases({ kind: 'array', items: [] })).toBeNull();
    expect(configDatabases(undefined)).toBeNull();
  });
});

describe('keyspaceOf', () => {
  it("reads Redis 7.4's and Valkey's lines by field name, in index order", () => {
    expect(keyspaceOf(INFO_74)).toEqual([
      { index: 0, keys: 24, expires: 1 },
      { index: 1, keys: 200000, expires: 0 },
      { index: 15, keys: 1, expires: 0 }
    ]);
    expect(keyspaceOf('# Keyspace\ndb3:keys=5,expires=2,avg_ttl=0\n')).toEqual([
      { index: 3, keys: 5, expires: 2 }
    ]);
    expect(keyspaceOf('# Keyspace\r\n')).toEqual([]);
  });
});

describe('readRedisDatabases', () => {
  it('the admin: the count from CONFIG and the key counts from INFO, in one read on the own database', async () => {
    const { read, calls } = fakeRead(() => [
      { kind: 'map', entries: [[bulk('databases'), bulk('16')]] },
      bulk(INFO_74)
    ]);
    const facts = await readRedisDatabases(read, 2);
    expect(facts).toEqual({
      databases: 16,
      assumed: false,
      counts: 'info',
      counted: 16,
      listed: keyspaceOf(INFO_74)
    });
    expect(calls).toEqual([
      {
        database: 2,
        commands: [
          ['CONFIG', 'GET', 'databases'],
          ['INFO', 'keyspace']
        ]
      }
    ]);
  });

  it('a user with no CONFIG gets 16 and the notice, or more when a listed or own index is higher', async () => {
    const reader = fakeRead(() => [CONFIG_NOPERM, bulk(INFO_74)]);
    expect(await readRedisDatabases(reader.read, 0)).toMatchObject({
      databases: 16,
      assumed: true,
      counts: 'info'
    });
    const high = fakeRead(() => [CONFIG_NOPERM, bulk('db40:keys=1,expires=0\r\n')]);
    expect((await readRedisDatabases(high.read, 3)).databases).toBe(41);
    const own = fakeRead(() => [CONFIG_NOPERM, bulk('')]);
    expect((await readRedisDatabases(own.read, 20)).databases).toBe(21);
  });

  it('a user with no INFO gets SELECT and DBSIZE pairs in one read; a refused SELECT drops its pair', async () => {
    const sizes = [24, 200000, 0, 7];
    const { read, calls } = fakeRead((_, commands) => {
      if (commands[0]?.[0] === 'CONFIG') return [CONFIG_NOPERM, NOPERM];
      // Database 3 is out of range on this server, so its DBSIZE is database 2's again.
      return commands
        .map(([name, arg]) =>
          name === 'SELECT' ? (arg === '3' ? err('ERR DB index is out of range') : ok) : int(0)
        )
        .map((reply, i) => (i % 2 === 1 ? int(sizes[(i - 1) / 2] ?? 0) : reply));
    });
    const facts = await readRedisDatabases(read, 0);
    expect(facts).toEqual({
      databases: 16,
      assumed: true,
      counts: 'dbsize',
      counted: 16,
      listed: [
        { index: 0, keys: 24, expires: 0 },
        { index: 1, keys: 200000, expires: 0 }
      ]
    });
    expect(calls.length).toBe(2);
    expect(calls[1]?.commands.slice(0, 4)).toEqual([
      ['SELECT', '0'],
      ['DBSIZE'],
      ['SELECT', '1'],
      ['DBSIZE']
    ]);
    expect(calls[1]?.commands.length).toBe(32);
  });

  it('a user with no INFO and no DBSIZE gets no counts, not a failure', async () => {
    const { read } = fakeRead((_, commands) =>
      commands[0]?.[0] === 'CONFIG'
        ? [CONFIG_NOPERM, NOPERM]
        : commands.map(([name]) => (name === 'SELECT' ? ok : err('NOPERM no dbsize')))
    );
    expect(await readRedisDatabases(read, 0)).toEqual({
      databases: 16,
      assumed: true,
      counts: 'none',
      counted: 0,
      listed: []
    });
  });

  it('with INFO refused, the own database past the probe bound is probed too', async () => {
    const { read, calls } = fakeRead((_, commands) => {
      if (commands[0]?.[0] === 'CONFIG') {
        return [{ kind: 'array', items: [bulk('databases'), bulk('1000')] }, NOPERM];
      }
      return commands
        .map(([name]) => (name === 'SELECT' ? ok : int(0)))
        .map((reply, i, all) => (i === all.length - 1 ? int(9) : reply));
    });
    const facts = await readRedisDatabases(read, 300);
    expect(facts.counted).toBe(256);
    expect(facts.listed).toEqual([{ index: 300, keys: 9, expires: 0 }]);
    expect(calls[1]?.commands.length).toBe(2 * 257);
    expect(calls[1]?.commands.slice(-2)).toEqual([['SELECT', '300'], ['DBSIZE']]);
  });
});

describe('the Redis locator', () => {
  const key = (base64: string, database = 0) => ({
    version: 1 as const,
    providerId: 'redis' as const,
    kind: 'key' as const,
    database,
    key: { base64 }
  });

  it('decodes a database and a key strictly', () => {
    const database = { version: 1, providerId: 'redis', kind: 'database', database: 3 };
    expect(redisLocatorSchema.parse(database)).toEqual(database as never);
    expect(redisLocatorSchema.parse(key('YXBwOjE='))).toEqual(key('YXBwOjE='));
    expect(redisLocatorSchema.parse(key(''))).toEqual(key(''));
    expect(redisLocatorSchema.safeParse({ ...database, key: { base64: 'YQ==' } }).success).toBe(
      false
    );
    expect(redisLocatorSchema.safeParse({ ...key('YQ=='), extra: 1 }).success).toBe(false);
    expect(redisLocatorSchema.safeParse({ ...key('YQ=='), key: {} }).success).toBe(false);
    expect(redisLocatorSchema.safeParse(key('abc')).success).toBe(false);
    expect(redisLocatorSchema.safeParse(key('YQ==', 65_536)).success).toBe(false);
    expect(redisLocatorSchema.safeParse(key('YQ==', -1)).success).toBe(false);
  });

  it('keeps two keys whose display text is equal apart, by their bytes', () => {
    // `bad:\xff` and `bad:\xfe` both show the replacement character in UTF-8.
    const one = key(Buffer.from([0x62, 0x61, 0x64, 0x3a, 0xff]).toString('base64'));
    const two = key(Buffer.from([0x62, 0x61, 0x64, 0x3a, 0xfe]).toString('base64'));
    expect(redisLocatorKey(one)).not.toBe(redisLocatorKey(two));
    expect(redisLocatorKey(key('YQ==', 0))).not.toBe(redisLocatorKey(key('YQ==', 1)));
    expect(redisLocatorKey(one)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("names a database's parent root and a key's parent its database", () => {
    expect(redisParentKey({ version: 1, providerId: 'redis', kind: 'database', database: 4 })).toBe(
      'root'
    );
    expect(redisParentKey(key('YQ==', 4))).toBe('db:4');
  });
});
