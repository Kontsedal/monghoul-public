import { describe, expect, it } from 'bun:test';
import { RD_SCAN_ACTION } from '@shared/providers/redis/redisLimits';
import type { RedisRead } from '@sidecar/providers/redis/catalog/redisCatalog';
import {
  RedisScanInUseError,
  RedisScans,
  runRedisScan,
  SCAN_HELD_BYTES
} from '@sidecar/providers/redis/catalog/redisScan';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { rejection } from '@tests/helpers/rejection';

/**
 * The key scan's engine: the bounds of one action, the cursor as text, one entry a key's bytes,
 * Stop between two calls, and the registry of running actions. A fake read answers scripted `SCAN`
 * batches.
 */

const enc = new TextEncoder();
const b64 = (text: string) => Buffer.from(text).toString('base64');

/** A `SCAN` reply: the next cursor and the keys. */
function scanReply(cursor: string, keys: (string | Uint8Array)[]): RedisReply {
  return {
    kind: 'array',
    items: [
      { kind: 'bulk', bytes: enc.encode(cursor) },
      {
        kind: 'array',
        items: keys.map((key) => ({
          kind: 'bulk' as const,
          bytes: typeof key === 'string' ? enc.encode(key) : key
        }))
      }
    ]
  };
}

/** A read that answers the batches in order and records each command. */
function batches(replies: RedisReply[], onCall?: (call: number) => void) {
  const commands: string[][] = [];
  const read: RedisRead = async (_database, sent) => {
    const words = (sent[0] ?? []).map(String);
    commands.push(words);
    onCall?.(commands.length);
    const reply = replies[commands.length - 1];
    if (!reply) throw new Error('the fake has no more batches');
    return [reply];
  };
  return { read, commands };
}

const base = { database: 0, pattern: '', cursor: '0', count: 500 };
const live = () => new AbortController().signal;

describe('one Scan action', () => {
  it('a call asks for no more keys than the action has left', async () => {
    const { read, commands } = batches([scanReply('17', ['a', 'b']), scanReply('9', ['c', 'd'])]);
    const bounds = { ...RD_SCAN_ACTION, newKeys: 3 };
    const page = await runRedisScan({ ...base, bounds, read, stop: live() });
    expect(commands.map((command) => command.at(-1))).toEqual(['3', '1']);
    // COUNT is a hint: the second batch held two keys for the one left.
    expect(page).toMatchObject({ ended: 'keys', cursor: '9' });
    expect(page.keys).toHaveLength(4);
  });

  it('a cursor of 0 ends it complete, with the keys as base64', async () => {
    const { read, commands } = batches([scanReply('17', ['a', 'b']), scanReply('0', ['c'])]);
    const page = await runRedisScan({ ...base, read, stop: live() });
    expect(page).toMatchObject({
      keys: [b64('a'), b64('b'), b64('c')],
      cursor: '0',
      ended: 'complete',
      calls: 2
    });
    expect(commands).toEqual([
      // The first call is small; the next takes the profile's COUNT, as the keys are short.
      ['SCAN', '0', 'COUNT', '100'],
      ['SCAN', '17', 'COUNT', '500']
    ]);
  });

  it('a pattern of several * on an old Redis sends no MATCH and keeps the keys that match', async () => {
    const helloReply: RedisReply = {
      kind: 'map',
      entries: [
        [
          { kind: 'bulk', bytes: enc.encode('server') },
          { kind: 'bulk', bytes: enc.encode('redis') }
        ],
        [
          { kind: 'bulk', bytes: enc.encode('version') },
          { kind: 'bulk', bytes: enc.encode('6.2.6') }
        ]
      ]
    };
    const old = batches([helloReply, scanReply('0', ['app:cart:1', 'app:user:1', 'web:cart:2'])]);
    const page = await runRedisScan({ ...base, pattern: '*:cart:*', read: old.read, stop: live() });
    expect(old.commands).toEqual([['HELLO'], ['SCAN', '0', 'COUNT', '100']]);
    expect(page.keys).toEqual([b64('app:cart:1'), b64('web:cart:2')]);
    // A server with the fix gets MATCH.
    const fixed = batches([
      {
        ...helloReply,
        entries: [
          helloReply.entries[0]!,
          [helloReply.entries[1]![0], { kind: 'bulk', bytes: enc.encode('7.4.1') }]
        ]
      },
      scanReply('0', [])
    ]);
    await runRedisScan({ ...base, pattern: '*:cart:*', read: fixed.read, stop: live() });
    expect(fixed.commands[1]).toEqual(['SCAN', '0', 'MATCH', '*:cart:*', 'COUNT', '100']);
  });

  it('sends MATCH and TYPE when given, and no MATCH for *', async () => {
    const one = batches([scanReply('0', [])]);
    await runRedisScan({ ...base, pattern: 'app:*', type: 'hash', read: one.read, stop: live() });
    expect(one.commands[0]).toEqual([
      'SCAN',
      '0',
      'MATCH',
      'app:*',
      'COUNT',
      '100',
      'TYPE',
      'hash'
    ]);
    const star = batches([scanReply('0', [])]);
    await runRedisScan({ ...base, pattern: '*', read: star.read, stop: live() });
    expect(star.commands[0]).toEqual(['SCAN', '0', 'COUNT', '100']);
  });

  it('ends after the call that reaches 1,000 new keys and never cuts the batch', async () => {
    const keys = (from: number, n: number) => Array.from({ length: n }, (_, i) => `k${from + i}`);
    const { read } = batches([scanReply('5', keys(0, 600)), scanReply('9', keys(600, 407))]);
    const page = await runRedisScan({ ...base, read, stop: live() });
    expect(page).toMatchObject({ ended: 'keys', cursor: '9', calls: 2 });
    expect(page.keys.length).toBe(1007);
  });

  it('empty batches with a live cursor keep the cursor and end at 200 calls', async () => {
    const replies = Array.from({ length: 200 }, (_, i) => scanReply(String(i + 1), []));
    const { read } = batches(replies);
    const page = await runRedisScan({ ...base, type: 'hash', read, stop: live() });
    expect(page).toMatchObject({ keys: [], ended: 'calls', calls: 200, cursor: '200' });
  });

  it('ends at its time bound and at 4 MiB of key bytes', async () => {
    let clock = 0;
    const slow = batches(
      Array.from({ length: 5 }, (_, i) => scanReply(String(i + 1), [`t${i}`])),
      () => {
        clock += 900;
      }
    );
    const timed = await runRedisScan({ ...base, read: slow.read, stop: live(), now: () => clock });
    expect(timed).toMatchObject({ ended: 'time', calls: 3 });
    const big = new Uint8Array(3 * 1024 * 1024).fill(0x61);
    const bytes = batches([
      scanReply('4', [big]),
      scanReply('8', [new Uint8Array(2 * 1024 * 1024).fill(0x62)])
    ]);
    expect(await runRedisScan({ ...base, read: bytes.read, stop: live() })).toMatchObject({
      ended: 'bytes',
      calls: 2
    });
  });

  it('each COUNT follows the key bytes left, so long keys stay near the bound', async () => {
    const counts: number[] = [];
    let next = 0;
    const read: RedisRead = async (_db, sent) => {
      const count = Number((sent[0] ?? [])[3]);
      counts.push(count);
      // Each call answers COUNT keys of 10 KiB.
      const keys = Array.from({ length: count }, () => {
        const key = new Uint8Array(10 * 1024).fill(0x61);
        new DataView(key.buffer).setUint32(0, next++);
        return key;
      });
      return [scanReply(String(counts.length), keys)];
    };
    const page = await runRedisScan({ ...base, read, stop: live() });
    expect(page.ended).toBe('bytes');
    expect(counts).toEqual([100, 309, 10]);
    expect(page.keys.length * 10 * 1024).toBeLessThanOrEqual(4 * 1024 * 1024 + 10 * 10 * 1024);
  });

  it('a keyCost counts a long key as its cost, and each reply stays near the bound', async () => {
    const counts: number[] = [];
    let next = 0;
    const read: RedisRead = async (_db, sent) => {
      const count = Number((sent[0] ?? [])[3]);
      counts.push(count);
      // Each call answers COUNT keys of 4 KiB, over the 2 KiB an MCP answer lists whole.
      const keys = Array.from({ length: count }, () => {
        const key = new Uint8Array(4 * 1024).fill(0x61);
        new DataView(key.buffer).setUint32(0, next++);
        return key;
      });
      return [scanReply(String(counts.length), keys)];
    };
    const bounds = { newKeys: 1_000, keyBytes: 256 * 1024, calls: 200, ms: 60_000 };
    const whole = await runRedisScan({ ...base, count: 100, read, stop: live(), bounds });
    // Counted whole, the first call's 100 keys of 4 KiB pass the bound: the action ends there.
    expect(whole).toMatchObject({ ended: 'bytes', calls: 1 });
    counts.length = 0;
    const listed = await runRedisScan({
      ...base,
      count: 100,
      read,
      stop: live(),
      bounds,
      keyCost: (size) => (size > 2048 ? 256 : size)
    });
    // Counted as 256 bytes each, the action reaches 1,000 keys; no reply holds over 64 keys.
    expect(listed.ended).toBe('keys');
    expect(listed.keys.length).toBeGreaterThanOrEqual(1_000);
    expect(Math.max(...counts.slice(1))).toBeLessThanOrEqual(64);
  });

  it('a keyCost holds at most the 4 MiB of real names of the key browser over several batches', async () => {
    const counts: number[] = [];
    let next = 0;
    // Each call answers COUNT names of 20 KiB, which an MCP scan counts as 256 bytes each.
    const size = 20 * 1024;
    const read: RedisRead = async (_db, sent) => {
      const count = Number((sent[0] ?? [])[3]);
      counts.push(count);
      const keys = Array.from({ length: count }, () => {
        const key = new Uint8Array(size).fill(0x61);
        new DataView(key.buffer).setUint32(0, next++);
        return key;
      });
      return [scanReply(String(counts.length), keys)];
    };
    const bounds = { newKeys: 1_000, keyBytes: 256 * 1024, calls: 200, ms: 60_000 };
    const page = await runRedisScan({
      ...base,
      count: 100,
      read,
      stop: live(),
      bounds,
      keyCost: (bytes) => (bytes > 2048 ? 256 : bytes)
    });
    // The cost bound alone would take 1,000 names, about 20 MiB: the real bytes end it first.
    expect(page.ended).toBe('bytes');
    expect(counts.length).toBeGreaterThan(1);
    const held = page.keys.reduce((sum, key) => sum + Buffer.from(key, 'base64').length, 0);
    expect(held).toBeGreaterThanOrEqual(SCAN_HELD_BYTES);
    // At most one later call past the bound.
    expect(held).toBeLessThanOrEqual(SCAN_HELD_BYTES + Math.max(...counts.slice(1)) * size);
  });

  it('a reply over the reader limit is tried once more with COUNT 10', async () => {
    const counts: number[] = [];
    const read: RedisRead = async (_db, sent) => {
      const count = Number((sent[0] ?? [])[3]);
      counts.push(count);
      if (count > 50)
        throw new RedisConnectionError('limit', 'The reply is larger than the app reads.');
      return [scanReply('0', ['small'])];
    };
    const page = await runRedisScan({ ...base, read, stop: live() });
    expect(counts).toEqual([100, 10]);
    expect(page).toMatchObject({ ended: 'complete', calls: 1, keys: [b64('small')] });
    // A second failure at COUNT 10 fails the action.
    const always: RedisRead = async () => {
      throw new RedisConnectionError('limit', 'The reply is larger than the app reads.');
    };
    expect(await rejection(runRedisScan({ ...base, read: always, stop: live() }))).toBeInstanceOf(
      RedisConnectionError
    );
  });

  it('a key twice shows once; two keys of equal display text keep two entries', async () => {
    // A lone 0xff and a lone 0xfe both show as the replacement character in UTF-8.
    const one = new Uint8Array([0x62, 0x61, 0x64, 0xff]);
    const two = new Uint8Array([0x62, 0x61, 0x64, 0xfe]);
    expect(new TextDecoder().decode(one)).toBe(new TextDecoder().decode(two));
    const { read } = batches([scanReply('3', ['a', one, 'b']), scanReply('0', ['a', two, one])]);
    const page = await runRedisScan({ ...base, read, stop: live() });
    expect(page.keys).toEqual([
      b64('a'),
      Buffer.from(one).toString('base64'),
      b64('b'),
      Buffer.from(two).toString('base64')
    ]);
  });

  it('keeps a cursor above 2^53 as text', async () => {
    const { read, commands } = batches([
      scanReply('18446744073709551615', ['x']),
      scanReply('0', [])
    ]);
    const page = await runRedisScan({ ...base, read, stop: live() });
    expect(commands[1]?.[1]).toBe('18446744073709551615');
    expect(page.cursor).toBe('0');
  });

  it('Stop between calls ends it stopped: the call in flight keeps its keys and no SCAN follows', async () => {
    const stop = new AbortController();
    const { read, commands } = batches(
      [scanReply('11', ['a']), scanReply('22', ['b']), scanReply('33', ['c'])],
      (call) => {
        if (call === 2) stop.abort(new Error('the user stopped it'));
      }
    );
    const page = await runRedisScan({ ...base, read, stop: stop.signal });
    expect(page).toMatchObject({
      keys: [b64('a'), b64('b')],
      cursor: '22',
      ended: 'stopped',
      calls: 2
    });
    expect(commands.length).toBe(2);
  });

  it('a stop before the first call sends nothing', async () => {
    const stop = new AbortController();
    stop.abort();
    const { read, commands } = batches([scanReply('0', ['a'])]);
    expect(await runRedisScan({ ...base, read, stop: stop.signal })).toMatchObject({
      ended: 'stopped',
      calls: 0,
      cursor: '0'
    });
    expect(commands).toEqual([]);
  });

  it("throws the server's refusal and a reply of another shape", async () => {
    const refused = batches([{ kind: 'error', bytes: enc.encode('NOPERM no scan') }]);
    expect(
      await rejection(runRedisScan({ ...base, read: refused.read, stop: live() }))
    ).toBeInstanceOf(RedisServerError);
    const odd = batches([{ kind: 'integer', text: '1' }]);
    expect(
      (await rejection(runRedisScan({ ...base, read: odd.read, stop: live() }))).message
    ).toContain('unknown shape');
  });

  /** `KEYS` blocks the server for the whole keyspace; a scan sends only `SCAN`, after `HELLO`. */
  it('sends only HELLO and SCAN, for each shape of scan', async () => {
    const hello = (version: string): RedisReply => ({
      kind: 'map',
      entries: [
        [
          { kind: 'bulk', bytes: enc.encode('version') },
          { kind: 'bulk', bytes: enc.encode(version) }
        ]
      ]
    });
    const many = Array.from({ length: 600 }, (_, i) => `k${i}`);
    const shapes: Array<[string, RedisReply[], Partial<typeof base> & { type?: string }]> = [
      ['every key, in two batches', [scanReply('5', many), scanReply('0', many)], {}],
      [
        'a pattern on a new server',
        [hello('7.4.1'), scanReply('0', ['a:1'])],
        { pattern: 'a:*:b*' }
      ],
      [
        'a pattern on an old server',
        [hello('6.2.6'), scanReply('0', ['a:1'])],
        { pattern: 'a:*:b*' }
      ],
      ['one type', [scanReply('0', [])], { type: 'hash' }]
    ];
    for (const [shape, replies, options] of shapes) {
      const { read, commands } = batches(replies);
      await runRedisScan({ ...base, ...options, read, stop: live() } as never);
      expect({ shape, sent: [...new Set(commands.map((command) => command[0]))] }).toEqual({
        shape,
        sent: shape.includes('pattern') ? ['HELLO', 'SCAN'] : ['SCAN']
      });
    }
  });

  it('has the bounds of the card', () => {
    expect(RD_SCAN_ACTION).toEqual({
      newKeys: 1000,
      keyBytes: 4 * 1024 * 1024,
      calls: 200,
      ms: 2000
    });
  });
});

describe('the running scans', () => {
  it('stops a running action by its ID, refuses a second with the same ID, and frees the entry', async () => {
    const scans = new RedisScans();
    let release: () => void = () => undefined;
    const running = scans.run(
      's1',
      (stop) =>
        new Promise<boolean>((done) => {
          release = () => done(stop.aborted);
        })
    );
    expect(scans.size).toBe(1);
    expect(await rejection(scans.run('s1', async () => true))).toBeInstanceOf(RedisScanInUseError);
    expect(scans.stop('s1')).toBe(true);
    release();
    expect(await running).toBe(true);
    expect(scans.size).toBe(0);
    expect(scans.stop('s1')).toBe(false);
  });

  it('frees the entry when the action throws', async () => {
    const scans = new RedisScans();
    await rejection(
      scans.run('s2', async () => {
        throw new Error('the read failed');
      })
    );
    expect(scans.size).toBe(0);
  });
});
