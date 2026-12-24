import { describe, expect, it } from 'bun:test';
import {
  ENTRY_ID_TEXT,
  isRedisScore,
  PLAN_CHANGES,
  planRefusal,
  type RedisChangePlan,
  redisChangePlanCommands,
  redisChangePlanText,
  SCORE_TEXT
} from '@shared/providers/redis/redisChangePlans';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { redisChangePlanSchema } from '@sidecar/providers/redis/inspector/redisChangePlanSchema';

/**
 * The inspector's change plans: each type's commands, KEEPTTL and XX, the score and entry ID rules,
 * the limits, the exact text of a binary value and its round trip through the console's tokenizer,
 * and the strict schema.
 */

const b64 = (text: string | number[]) =>
  Buffer.from(typeof text === 'string' ? text : Uint8Array.from(text)).toString('base64');
const words = (plan: RedisChangePlan) =>
  redisChangePlanCommands(plan).map((args) =>
    args.map((arg) => Buffer.from(arg).toString('latin1'))
  );
const KEY = { key: b64('k'), expect: 'hash' };

describe('the commands of each type', () => {
  it('hash: HSET of the fields set, then HDEL of the fields deleted', () => {
    const plan: RedisChangePlan = {
      ...KEY,
      type: 'hash',
      fields: [
        { field: b64('a'), before: b64('1'), after: b64('2') },
        { field: b64('b'), before: b64('x'), after: null },
        { field: b64('c'), before: null, after: b64('') }
      ]
    };
    expect(words(plan)).toEqual([
      ['HSET', 'k', 'a', '2', 'c', ''],
      ['HDEL', 'k', 'b']
    ]);
  });

  it('list: LSET of an item by its index', () => {
    expect(
      words({
        ...KEY,
        expect: 'list',
        type: 'list',
        length: '5',
        items: [{ index: '-1', before: b64('a'), after: b64('b') }]
      })
    ).toEqual([['LSET', 'k', '-1', 'b']]);
  });

  it('set: SADD and SREM; zset: ZADD with the score as typed and ZREM', () => {
    expect(
      words({
        ...KEY,
        expect: 'set',
        type: 'set',
        members: [
          { member: b64('m1'), present: false, make: 'add' },
          { member: b64('m2'), present: true, make: 'remove' }
        ]
      })
    ).toEqual([
      ['SADD', 'k', 'm1'],
      ['SREM', 'k', 'm2']
    ]);
    expect(
      words({
        ...KEY,
        expect: 'zset',
        type: 'zset',
        members: [
          { member: b64('a'), before: '1', after: '0.10' },
          { member: b64('b'), before: null, after: '-inf' },
          { member: b64('c'), before: '3', after: null }
        ]
      })
    ).toEqual([
      ['ZADD', 'k', '0.10', 'a', '-inf', 'b'],
      ['ZREM', 'k', 'c']
    ]);
  });

  it('stream: XADD of an entry with its fields, XDEL of the deleted entries', () => {
    expect(
      words({
        ...KEY,
        expect: 'stream',
        type: 'stream',
        add: [{ id: '*', fields: [[b64('f'), b64('v')]] }],
        del: [
          { id: '1-0', before: [[b64('f'), b64('v')]] },
          { id: '2-0', before: [] }
        ]
      })
    ).toEqual([
      ['XADD', 'k', '*', 'f', 'v'],
      ['XDEL', 'k', '1-0', '2-0']
    ]);
  });

  it('string keeps the TTL (KEEPTTL); JSON sets the whole document only if it exists (XX)', () => {
    expect(
      words({ ...KEY, expect: 'string', type: 'string', before: b64('a'), after: b64('b') })
    ).toEqual([['SET', 'k', 'b', 'KEEPTTL']]);
    expect(
      words({ ...KEY, expect: 'ReJSON-RL', type: 'json', before: b64('{}'), after: b64('{"a":1}') })
    ).toEqual([['JSON.SET', 'k', '$', '{"a":1}', 'XX']]);
  });
});

describe('the rules a plan keeps', () => {
  it('a score is a number or an infinity, as typed', () => {
    for (const ok of ['3.5', '-inf', '+inf', 'inf', '1e3', '-2E-5', '0.10', '.5', '7']) {
      expect([ok, isRedisScore(ok)]).toEqual([ok, true]);
    }
    for (const bad of ['nan', '', ' 1', '1 ', 'abc', '1.2.3', '--1']) {
      expect([bad, isRedisScore(bad)]).toEqual([bad, false]);
    }
    const plan: RedisChangePlan = {
      ...KEY,
      expect: 'zset',
      type: 'zset',
      members: [{ member: b64('a'), before: '1', after: 'nan' }]
    };
    expect(planRefusal(plan)).toBe(SCORE_TEXT);
  });

  it('an entry ID is *, ms-seq or ms-*; a deleted entry needs both numbers', () => {
    const stream = (add: string, del: string): RedisChangePlan => ({
      ...KEY,
      expect: 'stream',
      type: 'stream',
      add: [{ id: add, fields: [[b64('f'), b64('v')]] }],
      del: [{ id: del, before: [] }]
    });
    expect(planRefusal(stream('*', '1-0'))).toBeNull();
    expect(planRefusal(stream('17-*', '1-0'))).toBeNull();
    expect(planRefusal(stream('x', '1-0'))).toBe(ENTRY_ID_TEXT);
    expect(planRefusal(stream('*', '1-*'))).toBe(ENTRY_ID_TEXT);
    // An entry with no field is not an entry.
    expect(
      planRefusal({ ...stream('*', '1-0'), add: [{ id: '*', fields: [] }] } as RedisChangePlan)
    ).toBe(ENTRY_ID_TEXT);
  });

  it('a plan holds at least one change and at most 100, and at most 1 MiB of text', () => {
    const set = (n: number, size = 1): RedisChangePlan => ({
      ...KEY,
      expect: 'set',
      type: 'set',
      members: Array.from({ length: n }, (_, i) => ({
        member: b64(`${i}`.padEnd(size, 'x')),
        present: false,
        make: 'add' as const
      }))
    });
    expect(planRefusal(set(0))).toBe('There is no change to apply.');
    expect(planRefusal(set(PLAN_CHANGES))).toBeNull();
    expect(planRefusal(set(PLAN_CHANGES + 1))).toContain('at most 100 changes');
    expect(planRefusal(set(2, 600_000))).toBe('The changes pass 1 MiB. Apply some first.');
    // One change cannot be split.
    expect(planRefusal(set(1, 1_100_000))).toBe(
      'This change passes 1 MiB. Make it in the console.'
    );
  });
});

describe('the text of a plan', () => {
  it('quotes each argument as redis-cli does, and the tokenizer reads the same bytes back', () => {
    const plan: RedisChangePlan = {
      key: b64([0x75, 0x00, 0xff]),
      expect: 'hash',
      type: 'hash',
      fields: [{ field: b64('name'), before: null, after: b64('café "x"\n') }]
    };
    const text = redisChangePlanText(plan);
    expect(text).toBe('MULTI\nHSET "u\\x00\\xff" name "caf\\xc3\\xa9 \\"x\\"\\n"\nEXEC');
    const lines = tokenizeRedisText(text);
    const args = lines.flatMap((line) => (line.ok ? [line.args] : []));
    expect(args.slice(1, -1)).toEqual(redisChangePlanCommands(plan));
  });
});

describe('the schema of a plan the window sends', () => {
  it('takes each type, and refuses an extra field, a bad base64 and a bad index', () => {
    const hash = {
      ...KEY,
      type: 'hash',
      fields: [{ field: b64('a'), before: null, after: b64('1') }]
    };
    expect(redisChangePlanSchema.safeParse(hash).success).toBe(true);
    for (const bad of [
      { ...hash, extra: 1 },
      { ...hash, key: 'not base64!' },
      { ...hash, type: 'other' },
      {
        ...KEY,
        type: 'list',
        length: '1',
        items: [{ index: 'x', before: b64('a'), after: b64('b') }]
      },
      { ...KEY, type: 'string', before: b64('a') },
      // The type word must match the plan's type.
      { ...hash, expect: 'string' }
    ]) {
      expect(redisChangePlanSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('the text of a large value', () => {
  it('the text of a value of 1 MiB is built with no RangeError', () => {
    const plan: RedisChangePlan = {
      ...KEY,
      expect: 'string',
      type: 'string',
      before: b64('a'),
      after: b64('x'.repeat(1024 * 1024))
    };
    expect(redisChangePlanText(plan)).toContain('x'.repeat(1024));
  });
});
