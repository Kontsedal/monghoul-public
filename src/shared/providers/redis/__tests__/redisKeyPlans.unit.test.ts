import { describe, expect, it } from 'bun:test';
import { ENTRY_ID_TEXT, SCORE_TEXT } from '@shared/providers/redis/redisChangePlans';
import {
  EMPTY_NAME_TEXT,
  isRedisKeyPlan,
  isRedisTtl,
  NEW_JSON_TEXT,
  NEW_VALUE_BYTES,
  NEW_VALUE_TEXT,
  type RedisKeyPlan,
  type RedisNewKey,
  redisPlanCommands,
  redisPlanRefusal,
  redisPlanText,
  SAME_NAME_TEXT,
  TTL_MAX_SECONDS,
  TTL_TEXT
} from '@shared/providers/redis/redisKeyPlans';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import {
  redisKeyPlanSchema,
  redisPlanSchema
} from '@sidecar/providers/redis/inspector/redisKeyPlanSchema';

/**
 * The key plans: each action's command, New key's block with NX and the TTL, the TTL and name
 * rules, the first part's rules, the text's round trip through the console's tokenizer, and the
 * strict schema.
 */

const b64 = (text: string | number[]) =>
  Buffer.from(typeof text === 'string' ? text : Uint8Array.from(text)).toString('base64');
const words = (plan: RedisKeyPlan) =>
  redisPlanCommands(plan).map((args) => args.map((arg) => Buffer.from(arg).toString('latin1')));
const KEY = { key: b64('k'), expect: 'hash' };
const create = (content: RedisNewKey, seconds?: string, expect = 'hash'): RedisKeyPlan => ({
  key: b64('k'),
  expect,
  type: 'create',
  content,
  ...(seconds === undefined ? {} : { seconds })
});

describe('the command of each key action', () => {
  it('EXPIRE, PERSIST, RENAMENX or RENAME, and UNLINK: one command, no block', () => {
    expect(words({ ...KEY, type: 'expire', seconds: '3600' })).toEqual([['EXPIRE', 'k', '3600']]);
    expect(words({ ...KEY, type: 'persist' })).toEqual([['PERSIST', 'k']]);
    expect(words({ ...KEY, type: 'rename', to: b64('n'), replace: false })).toEqual([
      ['RENAMENX', 'k', 'n']
    ]);
    expect(words({ ...KEY, type: 'rename', to: b64('n'), replace: true })).toEqual([
      ['RENAME', 'k', 'n']
    ]);
    expect(words({ ...KEY, type: 'delete' })).toEqual([['UNLINK', 'k']]);
    expect(redisPlanText({ ...KEY, type: 'delete' })).toBe('UNLINK k');
  });
});

describe("New key's block", () => {
  it('a string takes NX and its TTL in SET; JSON takes NX; the rest add EXPIRE after', () => {
    expect(words(create({ kind: 'string', value: b64('v') }, '60', 'string'))).toEqual([
      ['SET', 'k', 'v', 'NX', 'EX', '60']
    ]);
    expect(words(create({ kind: 'string', value: b64('v') }, undefined, 'string'))).toEqual([
      ['SET', 'k', 'v', 'NX']
    ]);
    expect(words(create({ kind: 'json', value: b64('{}') }, '60', 'ReJSON-RL'))).toEqual([
      ['JSON.SET', 'k', '$', '{}', 'NX'],
      ['EXPIRE', 'k', '60']
    ]);
    expect(words(create({ kind: 'hash', field: b64('f'), value: b64('v') }, '9'))).toEqual([
      ['HSET', 'k', 'f', 'v'],
      ['EXPIRE', 'k', '9']
    ]);
    expect(words(create({ kind: 'list', value: b64('a') }, undefined, 'list'))).toEqual([
      ['RPUSH', 'k', 'a']
    ]);
    expect(words(create({ kind: 'set', member: b64('m') }, undefined, 'set'))).toEqual([
      ['SADD', 'k', 'm']
    ]);
    expect(
      words(create({ kind: 'zset', member: b64('m'), score: '1.5' }, undefined, 'zset'))
    ).toEqual([['ZADD', 'k', '1.5', 'm']]);
    expect(
      words(create({ kind: 'stream', id: '*', field: b64('f'), value: b64('v') }, '5', 'stream'))
    ).toEqual([
      ['XADD', 'k', '*', 'f', 'v'],
      ['EXPIRE', 'k', '5']
    ]);
  });

  it('the text is a MULTI block that the tokenizer reads back to the same bytes', () => {
    const plan = create({ kind: 'hash', field: b64([0x00, 0xff]), value: b64('a "b"') }, '60');
    plan.key = b64([0x75, 0x00]);
    const text = redisPlanText(plan);
    expect(text).toBe('MULTI\nHSET "u\\x00" "\\x00\\xff" "a \\"b\\""\nEXPIRE "u\\x00" 60\nEXEC');
    const args = tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));
    expect(args.slice(1, -1)).toEqual(redisPlanCommands(plan));
  });
});

describe('the rules a key plan keeps', () => {
  it('a TTL is a whole number of seconds from 1 to ten years', () => {
    for (const ok of ['1', '3600', String(TTL_MAX_SECONDS)]) expect(isRedisTtl(ok)).toBe(true);
    for (const bad of ['0', '-1', '1.5', '1e3', '', ' 1', '01', String(TTL_MAX_SECONDS + 1)]) {
      expect(isRedisTtl(bad)).toBe(false);
    }
    expect(redisPlanRefusal({ ...KEY, type: 'expire', seconds: '0' })).toBe(TTL_TEXT);
    expect(redisPlanRefusal({ ...KEY, type: 'expire', seconds: '60' })).toBeNull();
    expect(redisPlanRefusal(create({ kind: 'list', value: b64('a') }, '0', 'list'))).toBe(TTL_TEXT);
  });

  it('a rename to the same name is refused', () => {
    expect(redisPlanRefusal({ ...KEY, type: 'rename', to: KEY.key, replace: false })).toBe(
      SAME_NAME_TEXT
    );
    expect(redisPlanRefusal({ ...KEY, type: 'rename', to: b64('n'), replace: false })).toBeNull();
  });

  it("a new key's first part: JSON, a score, an entry ID and the size", () => {
    expect(
      redisPlanRefusal(create({ kind: 'json', value: b64('{"a":') }, undefined, 'ReJSON-RL'))
    ).toBe(NEW_JSON_TEXT);
    expect(
      redisPlanRefusal(create({ kind: 'zset', member: b64('m'), score: 'nan' }, undefined, 'zset'))
    ).toBe(SCORE_TEXT);
    expect(
      redisPlanRefusal(
        create({ kind: 'stream', id: 'x', field: b64('f'), value: b64('v') }, undefined, 'stream')
      )
    ).toBe(ENTRY_ID_TEXT);
    const big = Buffer.alloc(NEW_VALUE_BYTES, 97).toString('base64');
    expect(redisPlanRefusal(create({ kind: 'hash', field: b64('f'), value: big }))).toBe(
      NEW_VALUE_TEXT
    );
    // An empty value, field or member is a valid one.
    expect(redisPlanRefusal(create({ kind: 'hash', field: b64(''), value: b64('') }))).toBeNull();
  });

  it('a value plan keeps its own rules', () => {
    const plan = { ...KEY, type: 'hash' as const, fields: [] };
    expect(isRedisKeyPlan(plan)).toBe(false);
    expect(redisPlanRefusal(plan)).toBe('There is no change to apply.');
  });
});

describe('the schema of a key plan', () => {
  it('takes each action, and any plan through the apply schema', () => {
    for (const plan of [
      { ...KEY, type: 'expire', seconds: '60' },
      { ...KEY, type: 'persist' },
      { ...KEY, type: 'rename', to: b64('n'), replace: true },
      { ...KEY, type: 'delete' },
      create({ kind: 'hash', field: b64('f'), value: b64('v') }, '60'),
      // A key action takes any type word the inspector read, a module type too.
      { ...KEY, expect: 'vectorset', type: 'delete' }
    ]) {
      expect(redisKeyPlanSchema.safeParse(plan).success).toBe(true);
      expect(redisPlanSchema.safeParse(plan).success).toBe(true);
    }
    const value = {
      ...KEY,
      type: 'hash',
      fields: [{ field: b64('a'), before: null, after: b64('1') }]
    };
    expect(redisPlanSchema.safeParse(value).success).toBe(true);
  });

  it('refuses an extra field, a bad kind, a bad base64, a replace that is no boolean, a kind of another type word', () => {
    for (const bad of [
      { ...KEY, type: 'delete', extra: 1 },
      { ...KEY, type: 'rename', to: b64('n'), replace: 'yes' },
      { ...KEY, type: 'expire', seconds: '1.5' },
      { ...KEY, type: 'persist', key: 'not base64!' },
      create({ kind: 'hash', field: b64('f'), value: b64('v') }, undefined, 'string'),
      { ...KEY, type: 'create', content: { kind: 'other', value: b64('v') } }
    ]) {
      expect(redisPlanSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('the names a key plan refuses', () => {
  it('an empty name is refused for New key and for a rename; entry 0-0 is refused', () => {
    const plan = create({ kind: 'string', value: b64('v') }, undefined, 'string');
    expect(redisPlanRefusal({ ...plan, key: '' })).toBe(EMPTY_NAME_TEXT);
    expect(redisPlanRefusal({ ...KEY, type: 'rename', to: '', replace: false })).toBe(
      EMPTY_NAME_TEXT
    );
    expect(
      redisPlanRefusal(
        create({ kind: 'stream', id: '0-0', field: b64('f'), value: b64('v') }, undefined, 'stream')
      )
    ).toBe(ENTRY_ID_TEXT);
  });
});
