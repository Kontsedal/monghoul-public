import { describe, expect, it } from 'bun:test';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import type { RedisArgument, RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  needsRedisWriteReview,
  REVIEW_TEXT_CHARS,
  REVIEW_TYPE_READS,
  redisCommandNames,
  redisDynamicReasons,
  redisReviewStatic,
  redisReviewText
} from '@sidecar/providers/redis/run/redisReview';

/**
 * The review of a Redis console write: the reasons the arguments give, the keys only the server can
 * check, the key count, the text the confirm shows, and when a review is asked.
 */

const reasons = (text: string) => redisReviewStatic(text).reasons;
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
const simple = (word: string): RedisReply => ({
  kind: 'simple',
  bytes: new TextEncoder().encode(word)
});

describe('redisReviewStatic: the reasons of the arguments', () => {
  it('DEL and UNLINK of more than one key; one key is not destructive', () => {
    expect(reasons('DEL a')).toEqual([]);
    expect(reasons('DEL a b')).toEqual(['del-many']);
    expect(reasons('unlink a b c')).toEqual(['del-many']);
    expect(reasons('UNLINK a')).toEqual([]);
  });

  it('XTRIM, LTRIM, the ZREMRANGEBY family, XGROUP DESTROY and XSETID always', () => {
    expect(reasons('XTRIM s MAXLEN 10')).toEqual(['xtrim']);
    expect(reasons('LTRIM l 0 9')).toEqual(['ltrim']);
    for (const name of [
      'ZREMRANGEBYRANK z 0 1',
      'ZREMRANGEBYSCORE z 0 1',
      'ZREMRANGEBYLEX z - +'
    ]) {
      expect(reasons(name)).toEqual(['zremrange']);
    }
    expect(reasons('XGROUP DESTROY s g')).toEqual(['xgroup-destroy']);
    expect(reasons('XSETID s 5-0')).toEqual(['xsetid']);
    expect(reasons('XGROUP CREATE s g $')).toEqual([]);
    // A consumer's pending entries and a group's place in the stream.
    expect(reasons('XGROUP DELCONSUMER s g c')).toEqual(['xgroup-delconsumer']);
    expect(reasons('XGROUP SETID s g 0')).toEqual(['xgroup-setid']);
  });

  it('RESTORE with REPLACE among its options, never a key or a value named REPLACE', () => {
    expect(reasons('RESTORE k 0 "\\x00" REPLACE')).toEqual(['restore-replace']);
    expect(reasons('RESTORE k 0 v replace')).toEqual(['restore-replace']);
    expect(reasons('RESTORE k 0 v ABSTTL IDLETIME 5 FREQ 3 REPLACE')).toEqual(['restore-replace']);
    expect(reasons('RESTORE k 0 v')).toEqual([]);
    expect(reasons('RESTORE REPLACE 0 REPLACE')).toEqual([]);
    // An option the walk does not know ends it.
    expect(reasons('RESTORE k 0 v OTHER REPLACE')).toEqual([]);
  });

  it('JSON.DEL, JSON.FORGET and JSON.CLEAR of the whole document only', () => {
    for (const command of ['JSON.DEL j', 'JSON.DEL j $', 'JSON.FORGET j .', 'JSON.CLEAR j $']) {
      expect([command, reasons(command)]).toEqual([command, ['json-root']]);
    }
    for (const command of ['JSON.DEL j $.a', 'JSON.CLEAR j .a', 'JSON.DEL j $$']) {
      expect([command, reasons(command)]).toEqual([command, []]);
    }
  });

  it('a block gives the reasons of every command, each once', () => {
    expect(reasons('MULTI\nDEL a b\nLTRIM l 0 1\nDEL c d\nEXEC')).toEqual(['del-many', 'ltrim']);
    expect(reasons('MULTI\nSET a 1\nINCR a\nEXEC')).toEqual([]);
  });
});

describe('redisReviewStatic: the keys only the server can check', () => {
  const candidates = (command: string) =>
    redisReviewStatic(command).candidates.map((one) => [one.code, text(one.key)]);

  it('RENAME and MSET; never RENAMENX or MSETNX, which replace nothing', () => {
    expect(candidates('RENAME a b')).toEqual([['rename-existing', 'b']]);
    expect(candidates('RENAMENX a b')).toEqual([]);
    expect(candidates('MSET a 1 b 2')).toEqual([
      ['mset-existing', 'a'],
      ['mset-existing', 'b']
    ]);
    expect(candidates('MSETNX a 1 b 2')).toEqual([]);
  });

  it('the destination of each store form, and COPY only with REPLACE', () => {
    expect(candidates('SINTERSTORE d a b')).toEqual([['store-existing', 'd']]);
    expect(candidates('ZUNIONSTORE d 2 a b')).toEqual([['store-existing', 'd']]);
    expect(candidates('BITOP AND d a b')).toEqual([['store-existing', 'd']]);
    expect(candidates('SORT l STORE d')).toEqual([['store-existing', 'd']]);
    expect(candidates('GEORADIUS g 0 0 1 km STORE d')).toEqual([['store-existing', 'd']]);
    expect(candidates('COPY a d REPLACE')).toEqual([['store-existing', 'd']]);
    expect(candidates('COPY a d')).toEqual([]);
    // A source key named REPLACE is not the option.
    expect(candidates('COPY REPLACE d')).toEqual([]);
    expect(candidates('PFMERGE d a')).toEqual([]);
  });

  it('an EXPIRE that deletes the key at once: 0 or less, or a time that passed', () => {
    const now = 1_800_000_000_000;
    const at = (text: string) => redisReviewStatic(text, now).reasons;
    expect(at('EXPIRE k 0')).toEqual(['expire-now']);
    expect(at('PEXPIRE k -5')).toEqual(['expire-now']);
    expect(at('EXPIREAT k 1799999999')).toEqual(['expire-now']);
    expect(at('PEXPIREAT k 1800000000000')).toEqual(['expire-now']);
    // A TTL ahead, a time ahead, and an amount the server refuses ask nothing.
    expect(at('EXPIRE k 60')).toEqual([]);
    expect(at('EXPIREAT k 1800000060')).toEqual([]);
    expect(at('PEXPIREAT k 1800000000001')).toEqual([]);
    expect(at('EXPIRE k soon')).toEqual([]);
  });

  it('GETEX and SET with a time that passed, and a hash field expiry that ends now', () => {
    const now = 1_800_000_000_000;
    const at = (text: string) => redisReviewStatic(text, now).reasons;
    expect(at('GETEX k EXAT 1')).toEqual(['expire-now']);
    expect(at('GETEX k PXAT 1800000000000')).toEqual(['expire-now']);
    expect(at('GETEX k EXAT 1800000060')).toEqual([]);
    expect(at('GETEX k PERSIST')).toEqual([]);
    expect(at('SET k v NX EXAT 1')).toEqual(['expire-now']);
    expect(at('SET k v PXAT 1')).toEqual(['expire-now']);
    // A value named EXAT is not the option.
    expect(at('SET k EXAT')).not.toContain('expire-now');
    expect(at('SET k v EX 60')).not.toContain('expire-now');
    expect(at('HEXPIRE h 0 FIELDS 1 f')).toEqual(['field-expire-now']);
    expect(at('HPEXPIREAT h 1 FIELDS 1 f')).toEqual(['field-expire-now']);
    expect(at('HEXPIRE h 60 FIELDS 1 f')).toEqual([]);
    // HGETEX and HSETEX with a time that passed delete the fields at once.
    expect(at('HGETEX h EXAT 1 FIELDS 1 f')).toEqual(['field-expire-now']);
    expect(at('HSETEX h FNX PXAT 1 FIELDS 1 f v')).toEqual(['field-expire-now']);
    expect(at('HGETEX h EX 60 FIELDS 1 f')).toEqual([]);
    expect(at('HSETEX h EXAT 1800000060 FIELDS 1 f v')).toEqual([]);
    // A field named EXAT is not the option.
    expect(at('HGETEX h FIELDS 2 EXAT 1')).toEqual([]);
  });

  it('SET, SETEX and PSETEX of a key, which the server reads for its type', () => {
    expect(candidates('SET k v')).toEqual([['set-other-type', 'k']]);
    expect(candidates('SETEX k 60 v')).toEqual([['set-other-type', 'k']]);
    expect(candidates('PSETEX k 60000 v')).toEqual([['set-other-type', 'k']]);
  });

  it('no SET candidate for NX or GET, or for a key the text deleted before', () => {
    // NX writes nothing over a key that exists; GET fails with WRONGTYPE over another type.
    expect(candidates('SET k v NX')).toEqual([]);
    expect(candidates('SET k v GET')).toEqual([]);
    expect(candidates('SET k v EX 60 NX')).toEqual([]);
    // A value or an EX amount named NX is not the option.
    expect(candidates('SET k NX')).toEqual([['set-other-type', 'k']]);
    expect(candidates('SET k v XX EX 60')).toEqual([['set-other-type', 'k']]);
    // Redis 8.4's IF* options take a value, and a value named NX is not the option.
    expect(candidates('SET k v IFNE NX')).toEqual([['set-other-type', 'k']]);
    expect(candidates('SET k v IFEQ old NX')).toEqual([]);
    // A key deleted earlier in the text holds no type when the SET runs; another key still asks.
    expect(candidates('MULTI\nDEL k\nSET k v\nSET j v\nEXEC')).toEqual([['set-other-type', 'j']]);
    expect(candidates('UNLINK k\nSETEX k 60 v')).toEqual([]);
    // A SET before the DEL still asks.
    expect(candidates('SET k v\nDEL k')).toEqual([['set-other-type', 'k']]);
  });
});

describe('redisCommandNames', () => {
  it("names a text's commands once each, in order, with no MULTI or EXEC", () => {
    expect(redisCommandNames('MULTI\nhset h f v\nEXPIRE h 60\nHSET h g w\nEXEC')).toEqual([
      'HSET',
      'EXPIRE'
    ]);
    expect(redisCommandNames('xgroup destroy s g')).toEqual(['XGROUP DESTROY']);
  });
});

describe('redisReviewStatic: the key count', () => {
  it('counts distinct keys by their bytes, over a block', () => {
    expect(redisReviewStatic('DEL a b a').keyCount).toBe(2);
    expect(redisReviewStatic('MULTI\nSET a 1\nSET b 2\nDEL a\nEXEC').keyCount).toBe(2);
    expect(redisReviewStatic('SET "\\xff" 1').keyCount).toBe(1);
    expect(redisReviewStatic('MSET a 1 a 2').keyCount).toBe(1);
  });
});

describe('redisDynamicReasons', () => {
  const asked: string[][] = [];
  const reader =
    (answer: (key: string) => RedisReply) =>
    async (commands: readonly (readonly RedisArgument[])[]) => {
      asked.push(
        commands.map((command) =>
          command.map((arg) => (typeof arg === 'string' ? arg : text(arg))).join(' ')
        )
      );
      return commands.map((command) => answer(text(command[1] as Uint8Array)));
    };
  const candidatesOf = (command: string) => redisReviewStatic(command).candidates;

  it('asks nothing when there is no candidate', async () => {
    asked.length = 0;
    expect(
      await redisDynamicReasons(
        reader(() => simple('none')),
        []
      )
    ).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('a key that exists is a reason; one that does not is none; one TYPE a key', async () => {
    asked.length = 0;
    const types: Record<string, string> = { b: 'hash', a: 'none' };
    const read = reader((key) => simple(types[key] ?? 'none'));
    expect(await redisDynamicReasons(read, candidatesOf('RENAME a b'))).toEqual([
      'rename-existing'
    ]);
    expect(await redisDynamicReasons(read, candidatesOf('RENAME b a'))).toEqual([]);
    expect(await redisDynamicReasons(read, candidatesOf('MSET a 1 b 2 b 3'))).toEqual([
      'mset-existing'
    ]);
    expect(asked).toEqual([['TYPE b'], ['TYPE a'], ['TYPE a', 'TYPE b']]);
  });

  it('SET over a string is not destructive; over another type it is', async () => {
    const read = reader((key) => simple(key === 's' ? 'string' : key === 'h' ? 'hash' : 'none'));
    expect(await redisDynamicReasons(read, candidatesOf('SET s v'))).toEqual([]);
    expect(await redisDynamicReasons(read, candidatesOf('SET n v'))).toEqual([]);
    expect(await redisDynamicReasons(read, candidatesOf('SET h v'))).toEqual(['set-other-type']);
  });

  it('an error reply or a missing reply asks the user (fail closed); a read that throws throws', async () => {
    const cands = candidatesOf('RENAME a b');
    const thrown = await redisDynamicReasons(async () => {
      throw new Error('lost');
    }, cands).catch((error: Error) => error.message);
    expect(thrown).toBe('lost');
    const error: RedisReply = { kind: 'error', bytes: new TextEncoder().encode('NOPERM') };
    expect(await redisDynamicReasons(async () => [error], cands)).toEqual(['not-checked-existing']);
    expect(await redisDynamicReasons(async () => [], cands)).toEqual(['not-checked-existing']);
  });

  it('more keys than the bound are not read and ask the user', async () => {
    asked.length = 0;
    const pairs = Array.from({ length: REVIEW_TYPE_READS + 1 }, (_, i) => `k${i} v`).join(' ');
    const read = reader(() => simple('none'));
    expect(await redisDynamicReasons(read, candidatesOf(`MSET ${pairs}`))).toEqual([
      'not-checked-existing'
    ]);
    expect(asked).toEqual([]);
    const fits = Array.from({ length: REVIEW_TYPE_READS }, (_, i) => `k${i} v`).join(' ');
    expect(await redisDynamicReasons(read, candidatesOf(`MSET ${fits}`))).toEqual([]);
    expect(asked[0]).toHaveLength(REVIEW_TYPE_READS);
  });
});

describe('redisReviewText', () => {
  it("shows the table's name and each argument as escaped bytes", () => {
    expect(redisReviewText('set user:1 "caf\\xc3\\xa9\\x00"')).toBe(
      'SET user:1 "caf\\xc3\\xa9\\x00"'
    );
    expect(redisReviewText('xgroup destroy s g')).toBe('XGROUP DESTROY s g');
    expect(redisReviewText('MULTI\ndel a b\nEXEC')).toBe('MULTI\nDEL a b\nEXEC');
  });

  it('cuts a value at 512 bytes and a key at 2 KiB, and says how much is left', () => {
    const value = 'v'.repeat(600);
    expect(redisReviewText(`SET k ${value}`)).toBe(`SET k "${'v'.repeat(512)}" [88 more bytes]`);
    const key = 'k'.repeat(2000);
    expect(redisReviewText(`SET ${key} 1`)).toBe(`SET ${key} 1`);
    const long = 'k'.repeat(2100);
    expect(redisReviewText(`SET ${long} 1`)).toBe(`SET "${'k'.repeat(2048)}" [52 more bytes] 1`);
  });

  it('stops the text near its bound, counting the arguments and the commands left out', () => {
    const many = Array.from({ length: 200 }, (_, i) => `a${i} ${'x'.repeat(500)}`).join(' ');
    const one = redisReviewText(`MSET ${many}`);
    expect(one.length).toBeLessThanOrEqual(REVIEW_TEXT_CHARS + 32);
    expect(one).toMatch(/ \[\d+ more arguments\]$/);
    const block = Array.from({ length: 200 }, (_, i) => `SET a${i} ${'x'.repeat(500)}`).join('\n');
    const lines = redisReviewText(`MULTI\n${block}\nEXEC`).split('\n');
    expect(lines.at(-1)).toMatch(/^\[\d+ more commands\]$/);
    expect(lines.join('\n').length).toBeLessThanOrEqual(REVIEW_TEXT_CHARS + 32);
  });
});

describe('needsRedisWriteReview', () => {
  const profile = (writeProtection: boolean, accessMode = 'read-write') => ({
    writeProtection,
    target: { config: { accessMode } }
  });
  const write = { commandClass: 'write', destructive: false } as const;
  const destructive = { commandClass: 'write', destructive: true } as const;

  it('a destructive write or a protected profile asks; a plain write does not', () => {
    expect(needsRedisWriteReview(write, profile(false))).toBe(false);
    expect(needsRedisWriteReview(destructive, profile(false))).toBe(true);
    expect(needsRedisWriteReview(write, profile(true))).toBe(true);
  });

  it('a read and a read-only profile never ask', () => {
    expect(needsRedisWriteReview({ commandClass: 'read', destructive: true }, profile(true))).toBe(
      false
    );
    expect(needsRedisWriteReview(destructive, profile(true, 'read-only'))).toBe(false);
  });

  it('every reason has a label', () => {
    for (const label of Object.values(REDIS_REVIEW_LABELS)) expect(label.length).toBeGreaterThan(0);
  });
});
