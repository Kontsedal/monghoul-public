import { describe, expect, it } from 'bun:test';
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import { tokenizeRedisLine } from '@shared/providers/redis/redisTokens';

/**
 * One console command classed: the refused commands with their reasons and words that name no
 * argument, the classes and marks of the card's lists, and the argument rules that walk the
 * options as the server does.
 */

const argsOf = (line: string) => {
  const read = tokenizeRedisLine(line);
  if ('error' in read) throw new Error(read.error.message);
  return read.args;
};
const classify = (line: string) => classifyRedisCommand(argsOf(line));

describe('the refused commands', () => {
  const cases: [string, string][] = [
    ['SELECT 1', 'database'],
    ['KEYS *', 'keys-blocks'],
    ['FLUSHDB', 'flush'],
    ['FLUSHALL', 'database'],
    ['CONFIG SET maxmemory 1', 'admin'],
    ['DEBUG SLEEP 1', 'admin'],
    ['SHUTDOWN', 'admin'],
    ['EVAL "return 1" 0', 'script'],
    ['SUBSCRIBE secret-channel', 'pubsub'],
    ['PUBLISH secret-channel m', 'pubsub'],
    ['MONITOR', 'pubsub'],
    ['WATCH secret-key', 'watch'],
    ['CLIENT KILL ID 1', 'client'],
    ['MEMORY USAGE secret-key SAMPLES 0', 'memory-samples'],
    ['Tr0ub4dor&3 secret-arg', 'unknown'],
    ['MOVE secret-key 1', 'database'],
    ['SWAPDB 0 1', 'database'],
    ['COPY secret-key other DB 1', 'database'],
    ['MIGRATE h 6379 secret-key 0 5000', 'database'],
    ['AUTH hunter2', 'session']
  ];
  it('refuses each with its reason, and the words name no argument', () => {
    for (const [line, code] of cases) {
      const result = classify(line);
      expect(result, line).toMatchObject({ ok: false, code });
      if (result.ok) continue;
      for (const word of ['secret', 'Tr0ub4dor', 'hunter2', 'maxmemory', 'return 1']) {
        expect(result.text, line).not.toContain(word);
      }
    }
  });

  it('refuses an empty first argument as no command', () => {
    expect(classifyRedisCommand([])).toMatchObject({ ok: false, code: 'no-command' });
    expect(classify('""')).toMatchObject({ ok: false, code: 'no-command' });
  });
});

describe('the classes and marks of the card', () => {
  it('reads, slow reads, writes and blocking writes, with their keys', () => {
    expect(classify('get k')).toMatchObject({
      ok: true,
      name: 'GET',
      commandClass: 'read',
      keys: [1]
    });
    expect(classify('HGETALL k')).toMatchObject({ commandClass: 'read', slow: true });
    expect(classify('LRANGE k 0 -1')).toMatchObject({ commandClass: 'read', slow: true });
    expect(classify('LRANGE k 0 10')).toMatchObject({ slow: false });
    expect(classify('ZRANGE k 0 -1 BYSCORE')).toMatchObject({ slow: false });
    expect(classify('SET k v')).toMatchObject({ commandClass: 'write', keys: [1] });
    expect(classify('BLPOP a b 5')).toMatchObject({
      commandClass: 'write',
      blocking: true,
      adjust: [{ kind: 'block-time', at: 3 }],
      keys: [1, 2]
    });
    expect(classify('config get maxmemory')).toMatchObject({
      name: 'CONFIG GET',
      commandClass: 'read'
    });
  });

  it('SORT is a write only with STORE, found by the option walk', () => {
    expect(classify('SORT k')).toMatchObject({ commandClass: 'read' });
    expect(classify('SORT k BY store')).toMatchObject({ commandClass: 'read' });
    expect(classify('SORT k LIMIT 0 5 STORE d')).toMatchObject({
      commandClass: 'write',
      keys: [1, 6]
    });
  });
});

describe('the argument rules walk the options', () => {
  it('MEMORY USAGE takes SAMPLES from 1 to 50 as the server writes a number', () => {
    for (const samples of ['0', '00', '05', '+0', '51', 'x', '-1']) {
      expect(classify(`MEMORY USAGE k SAMPLES ${samples}`), samples).toMatchObject({
        ok: false,
        code: 'memory-samples'
      });
    }
    expect(classify('MEMORY USAGE k SAMPLES 1')).toMatchObject({ ok: true });
    expect(classify('MEMORY USAGE k SAMPLES 50')).toMatchObject({ ok: true });
    expect(classify('MEMORY USAGE k')).toMatchObject({ ok: true, keys: [2] });
    // The key is named SAMPLES.
    expect(classify('MEMORY USAGE SAMPLES SAMPLES 0')).toMatchObject({ code: 'memory-samples' });
    expect(classify('MEMORY USAGE SAMPLES SAMPLES 5')).toMatchObject({ ok: true });
  });

  it('a SCAN COUNT over 5,000 is an adjustment, found after the right word', () => {
    expect(classify('SCAN 0 COUNT 100000')).toMatchObject({
      adjust: [{ kind: 'count-cap', at: 3, to: '5000' }]
    });
    expect(classify('SCAN 0 MATCH COUNT COUNT 100000')).toMatchObject({
      adjust: [{ kind: 'count-cap', at: 5 }]
    });
    expect(classify('HSCAN h 0 NOVALUES COUNT 9000')).toMatchObject({
      adjust: [{ kind: 'count-cap', at: 5 }]
    });
    expect(classify('SCAN 0 COUNT 5000')).toMatchObject({ adjust: [] });
    expect(classify('SSCAN s 0 COUNT 6000')).toMatchObject({ adjust: [{ at: 4 }] });
  });

  it('XREAD blocks only with BLOCK before STREAMS; a key named block does not', () => {
    expect(classify('XREAD STREAMS block 0')).toMatchObject({ blocking: false, keys: [2] });
    expect(classify('XREAD COUNT 2 BLOCK 0 STREAMS s 0')).toMatchObject({
      blocking: true,
      adjust: [{ kind: 'block-time', at: 4 }]
    });
    expect(classify('XREADGROUP GROUP g c BLOCK 100 STREAMS s >')).toMatchObject({
      commandClass: 'write',
      adjust: [{ kind: 'block-time', at: 5 }]
    });
  });

  it('XREADGROUP takes CLAIM before STREAMS', () => {
    expect(classify('XREADGROUP GROUP g c CLAIM 100 BLOCK 0 STREAMS s >')).toMatchObject({
      blocking: true,
      adjust: [{ kind: 'block-time', at: 7 }],
      keys: [9]
    });
  });

  it('a random read stops its negative count at -10,000', () => {
    for (const name of ['SRANDMEMBER', 'HRANDFIELD', 'ZRANDMEMBER']) {
      expect(classify(`${name} k -10001`), name).toMatchObject({ ok: false, code: 'random-count' });
      expect(classify(`${name} k -10000`), name).toMatchObject({ ok: true });
      expect(classify(`${name} k 1000000`), name).toMatchObject({ ok: true });
    }
  });

  it('SORT without STORE and ZREVRANGE of 0 -1 are slow reads', () => {
    expect(classify('SORT k')).toMatchObject({ commandClass: 'read', slow: true });
    expect(classify('SORT k STORE d')).toMatchObject({ commandClass: 'write', slow: false });
    expect(classify('ZREVRANGE k 0 -1')).toMatchObject({ slow: true });
  });

  it('COPY with DB reaches another database; a key named DB does not', () => {
    expect(classify('COPY a DB')).toMatchObject({ ok: true, keys: [1, 2] });
    expect(classify('COPY a b REPLACE')).toMatchObject({ ok: true });
    expect(classify('COPY a b REPLACE DB 0')).toMatchObject({ ok: false, code: 'database' });
    // An unknown option does not hide a DB after it.
    expect(classify('COPY a b NX DB 1')).toMatchObject({ ok: false, code: 'database' });
  });
});
