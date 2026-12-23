import { describe, expect, it } from 'bun:test';
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import { tokenizeRedisLine } from '@shared/providers/redis/redisTokens';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  checkAgainstServer,
  parseServerCommands,
  RedisServerCommandsCache,
  redisServerKeys
} from '@sidecar/providers/redis/run/redisServerCommands';
import { rejection } from '@tests/helpers/rejection';

/**
 * The server's own list of commands: the parse of a RESP3 and a RESP2 `COMMAND` reply, the check of
 * a classed command against it, the fall back to a container on a server with no subcommands, the
 * cache of one read a profile revision, and `COMMAND GETKEYS`.
 */

const text = (value: string): RedisReply => ({
  kind: 'bulk',
  bytes: new TextEncoder().encode(value)
});
const simple = (value: string): RedisReply => ({
  kind: 'simple',
  bytes: new TextEncoder().encode(value)
});
const int = (value: number): RedisReply => ({ kind: 'integer', text: String(value) });

/** One `COMMAND` row: name, arity, flags, first, last, step, categories, tips, specs, subs. */
function row(
  name: string,
  flags: string[],
  categories: string[] = [],
  subs: RedisReply[] = [],
  flagsKind: 'set' | 'array' = 'set'
): RedisReply {
  return {
    kind: 'array',
    items: [
      text(name),
      int(-2),
      { kind: flagsKind, items: flags.map(simple) },
      int(1),
      int(1),
      int(1),
      { kind: flagsKind, items: categories.map(simple) },
      { kind: 'array', items: [] },
      { kind: 'array', items: [] },
      { kind: 'array', items: subs }
    ]
  };
}

const classed = (line: string) => {
  const read = tokenizeRedisLine(line);
  if ('error' in read) throw new Error(read.error.message);
  const result = classifyRedisCommand(read.args);
  if (!result.ok) throw new Error(result.text);
  return result;
};

describe('parseServerCommands', () => {
  it('reads a RESP3 reply with subcommands and a RESP2 one with arrays; it skips a bad row', () => {
    const resp3 = parseServerCommands({
      kind: 'array',
      items: [
        row('get', ['readonly', 'fast'], ['@read']),
        row('config', [], [], [row('config|get', ['admin'], ['@admin', '@dangerous'])]),
        { kind: 'array', items: [text('broken')] },
        int(7)
      ]
    });
    expect([...(resp3?.keys() ?? [])]).toEqual(['get', 'config', 'config|get']);
    expect(resp3?.get('config|get')?.categories.has('@dangerous')).toBe(true);
    const resp2 = parseServerCommands({
      kind: 'array',
      items: [row('SET', ['write', 'denyoom'], ['@write'], [], 'array')]
    });
    expect(resp2?.get('set')?.flags.has('write')).toBe(true);
    expect(parseServerCommands({ kind: 'error', bytes: new TextEncoder().encode('NOPERM') })).toBe(
      null
    );
  });
});

describe('checkAgainstServer', () => {
  const server = parseServerCommands({
    kind: 'array',
    items: [
      row('get', ['readonly']),
      row('hgetall', ['write']),
      row('dbsize', ['readonly', 'admin']),
      row('sort', ['write', 'movablekeys'], ['@dangerous']),
      row('config', [], [], [row('config|get', ['admin'], ['@dangerous'])]),
      // A 6.2 server lists a container with no subcommands.
      row('object', ['readonly']),
      row('blpop', ['write', 'blocking'])
    ]
  });

  it('refuses what the server lacks, a read it flags write, and an admin command not allowed by name', () => {
    expect(checkAgainstServer(classed('GET k'), server, { inMulti: false })).toBeNull();
    expect(checkAgainstServer(classed('STRLEN k'), server, { inMulti: false })?.code).toBe(
      'server-unknown'
    );
    expect(checkAgainstServer(classed('HGETALL k'), server, { inMulti: false })?.code).toBe(
      'server-write'
    );
    expect(checkAgainstServer(classed('DBSIZE'), server, { inMulti: false })?.code).toBe(
      'server-admin'
    );
    // CONFIG GET and SORT are allowed by name; SORT's class is its arguments'.
    expect(
      checkAgainstServer(classed('CONFIG GET maxmemory'), server, { inMulti: false })
    ).toBeNull();
    expect(checkAgainstServer(classed('SORT k'), server, { inMulti: false })).toBeNull();
  });

  it('on a 6.2 server an admin container refuses a write but not its read subcommands', () => {
    const old = parseServerCommands({
      kind: 'array',
      items: [row('client', ['admin'], ['@dangerous']), row('xread', ['readonly', 'blocking'])]
    });
    expect(checkAgainstServer(classed('CLIENT INFO'), old, { inMulti: false })).toBeNull();
    // XREAD waits only with BLOCK, whatever the server's flag.
    expect(checkAgainstServer(classed('XREAD STREAMS s 0'), old, { inMulti: true })).toBeNull();
    expect(
      checkAgainstServer(classed('XREAD BLOCK 0 STREAMS s 0'), old, { inMulti: true })?.code
    ).toBe('blocking-in-multi');
  });

  it('falls back to the container on a server with no subcommands, and checks a block', () => {
    expect(checkAgainstServer(classed('OBJECT ENCODING k'), server, { inMulti: false })).toBeNull();
    expect(checkAgainstServer(classed('BLPOP a 0'), server, { inMulti: true })?.code).toBe(
      'blocking-in-multi'
    );
    expect(checkAgainstServer(classed('BLPOP a 0'), server, { inMulti: false })).toBeNull();
    expect(checkAgainstServer(classed('HGETALL k'), null, { inMulti: false })).toBeNull();
  });
});

describe('RedisServerCommandsCache', () => {
  it('reads once a profile revision for every caller, again for a new revision, and after a failure', async () => {
    let reads = 0;
    let fail = false;
    const cache = new RedisServerCommandsCache(async () => {
      reads++;
      if (fail) throw new Error('closed');
      return { kind: 'array', items: [row('get', ['readonly'])] };
    });
    const [a, b] = await Promise.all([cache.of('rd1', 1), cache.of('rd1', 1)]);
    expect(a).toBe(b);
    expect(reads).toBe(1);
    await cache.of('rd1', 2);
    expect(reads).toBe(2);
    fail = true;
    expect(await cache.of('rd2', 1)).toBeNull();
    fail = false;
    expect(await cache.of('rd2', 1)).not.toBeNull();
    expect(reads).toBe(4);
  });

  it('keeps 32 profiles, the oldest going first', async () => {
    let reads = 0;
    const cache = new RedisServerCommandsCache(async () => {
      reads++;
      return { kind: 'array', items: [] };
    });
    for (let i = 0; i < 33; i++) await cache.of(`rd${i}`, 1);
    await cache.of('rd32', 1);
    expect(reads).toBe(33);
    await cache.of('rd0', 1);
    expect(reads).toBe(34);
  });
});

describe('the server list cache after a failed connection', () => {
  it('a connection that fails fails the caller, and the next read tries again', async () => {
    let reads = 0;
    const cache = new RedisServerCommandsCache(async () => {
      reads++;
      if (reads === 1) throw new RedisConnectionError('connect', 'Could not connect.');
      return { kind: 'array', items: [row('get', ['readonly'])] };
    });
    expect(await rejection(cache.of('rd1', 1))).toBeInstanceOf(RedisConnectionError);
    expect(await cache.of('rd1', 1)).not.toBeNull();
    expect(reads).toBe(2);
  });
});

describe('redisServerKeys', () => {
  it("gives the server's keys, none for a command with none, and the words of an error", async () => {
    const sent: unknown[] = [];
    const keys = await redisServerKeys(
      async (args) => {
        sent.push(args);
        return { kind: 'array', items: [text('a'), text('b')] };
      },
      [new TextEncoder().encode('MGET'), new TextEncoder().encode('a')]
    );
    expect(sent[0]).toEqual([
      'COMMAND',
      'GETKEYS',
      new TextEncoder().encode('MGET'),
      new TextEncoder().encode('a')
    ]);
    expect('keys' in keys && keys.keys.map((key) => new TextDecoder().decode(key))).toEqual([
      'a',
      'b'
    ]);
    const error = (words: string) => async (): Promise<RedisReply> => ({
      kind: 'error',
      bytes: new TextEncoder().encode(words)
    });
    expect(await redisServerKeys(error('ERR The command has no key arguments'), [])).toEqual({
      none: true
    });
    expect(await redisServerKeys(error('NOPERM no'), [])).toEqual({ error: 'NOPERM no' });
  });
});
