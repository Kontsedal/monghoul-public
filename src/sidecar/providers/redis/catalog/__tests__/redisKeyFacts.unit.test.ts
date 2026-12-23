import { describe, expect, it } from 'bun:test';
import type { RedisRead } from '@sidecar/providers/redis/catalog/redisCatalog';
import { readRedisKeyFacts } from '@sidecar/providers/redis/catalog/redisKeyFacts';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';

/**
 * The key facts: TYPE, PTTL and OBJECT ENCODING in one read, the size by type and MEMORY USAGE in a
 * second, and the states gone, denied and error. A fake read answers each command from a table of
 * keys.
 */

const enc = new TextEncoder();
const b64 = (text: string) => Buffer.from(text).toString('base64');
const simple = (text: string): RedisReply => ({ kind: 'simple', bytes: enc.encode(text) });
const bulk = (text: string): RedisReply => ({ kind: 'bulk', bytes: enc.encode(text) });
const int = (n: number | string): RedisReply => ({ kind: 'integer', text: String(n) });
const err = (text: string): RedisReply => ({ kind: 'error', bytes: enc.encode(text) });
const NOPERM = err('NOPERM No permissions to access a key');

interface Key {
  type: string;
  pttl: number;
  encoding: string | null;
  size?: number;
  memory?: number | null;
  denied?: boolean;
}

/** A read over `keys`: each command's reply from the key's row, and the calls it saw. */
function server(keys: Record<string, Key>) {
  const calls: string[][][] = [];
  const read: RedisRead = async (_database, commands) => {
    const words = commands.map((args) =>
      args.map((arg) => (typeof arg === 'string' ? arg : Buffer.from(arg).toString()))
    );
    calls.push(words);
    return words.map(([name, a, b]) => {
      const key = keys[name === 'OBJECT' || name === 'MEMORY' ? (b as string) : (a as string)];
      if (key?.denied) return NOPERM;
      if (name === 'TYPE') return simple(key?.type ?? 'none');
      if (name === 'PTTL') return int(key?.pttl ?? -2);
      if (name === 'OBJECT') return key?.encoding ? bulk(key.encoding) : { kind: 'null' };
      if (name === 'MEMORY') return key?.memory == null ? { kind: 'null' } : int(key.memory);
      if (key?.type === 'string' && name !== 'STRLEN') {
        return err('WRONGTYPE Operation against a key holding the wrong kind of value');
      }
      return int(key?.size ?? 0);
    });
  };
  return { read, calls };
}

const SEED: Record<string, Key> = {
  'str:plain': { type: 'string', pttl: -1, encoding: 'embstr', size: 5, memory: 56 },
  'hash:user': { type: 'hash', pttl: -1, encoding: 'listpack', size: 3, memory: 104 },
  'ttl:session': { type: 'string', pttl: 86_000_000, encoding: 'embstr', size: 2, memory: 48 },
  'secret:x': { type: 'string', pttl: -1, encoding: 'embstr', denied: true },
  'mod:json': { type: 'ReJSON-RL', pttl: -1, encoding: 'raw', memory: 80 }
};

describe('readRedisKeyFacts', () => {
  it('reads TYPE, PTTL and OBJECT ENCODING of a page in one read, PTTL as text', async () => {
    const { read, calls } = server(SEED);
    const facts = await readRedisKeyFacts(read, 0, [b64('str:plain'), b64('ttl:session')], false);
    expect(facts).toEqual([
      { key: b64('str:plain'), state: 'ok', type: 'string', pttl: '-1', encoding: 'embstr' },
      { key: b64('ttl:session'), state: 'ok', type: 'string', pttl: '86000000', encoding: 'embstr' }
    ]);
    expect(calls.length).toBe(1);
    expect(calls[0]?.map((words) => words[0])).toEqual([
      'TYPE',
      'PTTL',
      'OBJECT',
      'TYPE',
      'PTTL',
      'OBJECT'
    ]);
  });

  it('a missing key is gone, a NOPERM key is denied', async () => {
    const { read } = server(SEED);
    const facts = await readRedisKeyFacts(read, 0, [b64('no:such'), b64('secret:x')], false);
    expect(facts).toEqual([
      { key: b64('no:such'), state: 'gone' },
      { key: b64('secret:x'), state: 'denied' }
    ]);
  });

  it('a PTTL of -2 is gone even when TYPE named a type: the key expired between the two', async () => {
    const { read } = server({ 'race:x': { type: 'string', pttl: -2, encoding: null } });
    expect(await readRedisKeyFacts(read, 0, [b64('race:x')], false)).toEqual([
      { key: b64('race:x'), state: 'gone' }
    ]);
  });

  it('another error reply is error with the server words', async () => {
    const read: RedisRead = async (_db, commands) => commands.map(() => err('ERR something odd'));
    expect(await readRedisKeyFacts(read, 0, [b64('k')], false)).toEqual([
      { key: b64('k'), state: 'error', error: 'ERR something odd' }
    ]);
  });

  it('with sizes, a second read sends the size command of the type and MEMORY USAGE with SAMPLES 5', async () => {
    const { read, calls } = server(SEED);
    const facts = await readRedisKeyFacts(read, 0, [b64('hash:user'), b64('mod:json')], true);
    expect(facts[0]).toMatchObject({ size: { command: 'HLEN', count: '3' }, memory: '104' });
    // A module type has no size command: only its memory.
    expect(facts[1]).toMatchObject({ state: 'ok', type: 'ReJSON-RL', memory: '80' });
    expect(facts[1]?.size).toBeUndefined();
    expect(calls[1]).toEqual([
      ['HLEN', 'hash:user'],
      ['MEMORY', 'USAGE', 'hash:user', 'SAMPLES', '5'],
      ['TYPE', 'mod:json'],
      ['MEMORY', 'USAGE', 'mod:json', 'SAMPLES', '5']
    ]);
  });

  it('with sizes, a key whose type changed is error, and one that went away is gone', async () => {
    const changed = server({ k: { type: 'hash', pttl: -1, encoding: 'listpack' } });
    // The second read finds a string: HLEN answers WRONGTYPE.
    const read: RedisRead = async (database, commands) => {
      const replies = await changed.read(database, commands);
      return changed.calls.length === 2
        ? [err('WRONGTYPE Operation against a key holding the wrong kind of value'), int(1)]
        : replies;
    };
    expect((await readRedisKeyFacts(read, 0, [b64('k')], true))[0]).toMatchObject({
      state: 'error',
      error: expect.stringContaining('WRONGTYPE')
    });
    const vanished = server({
      v: { type: 'string', pttl: -1, encoding: 'embstr', size: 0, memory: null }
    });
    expect(await readRedisKeyFacts(vanished.read, 0, [b64('v')], true)).toEqual([
      { key: b64('v'), state: 'gone' }
    ]);
  });

  it('a refused or unknown OBJECT leaves the encoding unknown, not the key', async () => {
    const read: RedisRead = async (_db, commands) =>
      commands.map(([name]) =>
        name === 'TYPE'
          ? simple('string')
          : name === 'PTTL'
            ? int(-1)
            : err("NOPERM User x has no permissions to run the 'object|encoding' command")
      );
    expect(await readRedisKeyFacts(read, 0, [b64('k')], false)).toEqual([
      { key: b64('k'), state: 'ok', type: 'string', pttl: '-1', encoding: null }
    ]);
  });

  it('a refused size command leaves the size unknown and keeps the memory', async () => {
    const { read: base } = server(SEED);
    const read: RedisRead = async (database, commands) => {
      const replies = await base(database, commands);
      return commands.map((args, i) =>
        args[0] === 'STRLEN'
          ? err("NOPERM User x has no permissions to run the 'strlen' command")
          : (replies[i] as RedisReply)
      );
    };
    const [fact] = await readRedisKeyFacts(read, 0, [b64('str:plain')], true);
    expect(fact).toMatchObject({ state: 'ok', type: 'string', memory: '56' });
    expect(fact?.size).toBeUndefined();
  });

  it('a page of long keys goes out in reads of at most 1 MiB of key bytes', async () => {
    const reads: number[] = [];
    const read: RedisRead = async (_db, commands) => {
      reads.push(commands.length / 3);
      return commands.map(([name]) => (name === 'TYPE' ? simple('none') : int(-2)));
    };
    const long = Array.from({ length: 5 }, (_, i) =>
      Buffer.alloc(400 * 1024, i).toString('base64')
    );
    const facts = await readRedisKeyFacts(read, 0, long, false);
    expect(reads).toEqual([2, 2, 1]);
    expect(facts.map((fact) => fact.key)).toEqual(long);
  });

  it('with sizes and no key to size, sends no second read', async () => {
    const { read, calls } = server(SEED);
    await readRedisKeyFacts(read, 0, [b64('secret:x')], true);
    expect(calls.length).toBe(1);
  });

  it("keeps a key's bytes: a key that is not UTF-8 goes out as its bytes", async () => {
    const seen: Uint8Array[] = [];
    const read: RedisRead = async (_db, commands) => {
      for (const args of commands) if (args[1] instanceof Uint8Array) seen.push(args[1]);
      return commands.map(() => simple('none'));
    };
    const key = Buffer.from([0x62, 0x69, 0x6e, 0x3a, 0x00, 0xff]).toString('base64');
    await readRedisKeyFacts(read, 0, [key], false);
    expect(Buffer.from(seen[0] as Uint8Array).toString('base64')).toBe(key);
  });
});
