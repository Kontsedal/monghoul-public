import { describe, expect, it } from 'bun:test';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import {
  decodeRedisResult,
  fitsStoredDepth,
  REDIS_COLUMN_FORMAT,
  REDIS_STORED_DEPTH
} from '@sidecar/providers/redis/run/redisResultSchema';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';

/**
 * The stored Redis result: a strict schema of the reply tree and the table, read as unavailable
 * when a row does not validate.
 */

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: b64(text), size: Buffer.byteLength(text) }
});

function result(overrides: Partial<RedisResult> = {}): RedisResult {
  return {
    version: 1,
    providerId: 'redis',
    operationId: 'op-1',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-31T09:00:00.000Z',
    executionTimeMs: 2,
    connectionTimeMs: 1,
    database: '0',
    requestRevision: 3,
    command: 'HGETALL',
    commandClass: 'read',
    reply: {
      kind: 'map',
      entries: [
        [bulk('name'), bulk('Ada')],
        [bulk('visits'), { kind: 'integer', text: '9007199254740993' }]
      ]
    },
    completeness: { complete: true, reason: 'complete' },
    ...overrides
  };
}

const column = (ordinal: number, format = REDIS_COLUMN_FORMAT) => ({
  id: `c${ordinal}`,
  ordinal,
  name: ordinal === 0 ? 'field' : 'value',
  typeName: 'string',
  format,
  category: 'text' as const
});

const table = (format = REDIS_COLUMN_FORMAT) => ({
  kind: 'tabular' as const,
  columns: [column(0, format), column(1, format)],
  rows: [['name', { kind: 'bytes' as const, hex: 'ff00', originalBytes: 2 }]],
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete' as const,
    continuation: null,
    rerunRequired: false
  }
});

const invalid = { unavailable: 'invalid' } as const;

describe('decodeRedisResult', () => {
  it('reads a stored result back as it was, numbers as their text', () => {
    const stored = JSON.parse(JSON.stringify(result({ table: table() })));
    expect(decodeRedisResult(stored)).toEqual(result({ table: table() }));
  });

  it('reads no row as no result, and a row with no object or version as invalid', () => {
    expect(decodeRedisResult(null)).toBeUndefined();
    expect(decodeRedisResult(undefined)).toBeUndefined();
    expect(decodeRedisResult('text')).toEqual(invalid);
    expect(decodeRedisResult([])).toEqual(invalid);
    expect(decodeRedisResult({ providerId: 'redis' })).toEqual(invalid);
  });

  it('reads another version as a version this build cannot show', () => {
    expect(decodeRedisResult({ ...result(), version: 2 })).toEqual({ unavailable: 'version' });
  });

  it('refuses a byte string with more bytes than its size, and base64 that is not canonical', () => {
    // "abcde" is 5 bytes; a size of 3 says the value had fewer.
    const over = { kind: 'bulk', bytes: { base64: b64('abcde'), size: 3 } };
    expect(decodeRedisResult({ ...result(), reply: over })).toEqual(invalid);
    // A cut value holds fewer bytes than its size, and reads.
    const cut = { kind: 'bulk', bytes: { base64: b64('abc'), size: 5000 } };
    expect(decodeRedisResult({ ...result(), reply: cut })).toEqual(result({ reply: cut as never }));
    const loose = { kind: 'bulk', bytes: { base64: 'YWJj\n', size: 3 } };
    expect(decodeRedisResult({ ...result(), reply: loose })).toEqual(invalid);
  });

  it('keeps an integer as text and refuses a JSON number', () => {
    const big = { kind: 'integer', text: '-9223372036854775808' };
    expect(decodeRedisResult({ ...result(), reply: big })).toEqual(result({ reply: big as never }));
    expect(decodeRedisResult({ ...result(), reply: { kind: 'integer', text: 12 } })).toEqual(
      invalid
    );
    expect(decodeRedisResult({ ...result(), reply: { kind: 'integer', text: '1.5' } })).toEqual(
      invalid
    );
    const inf = { kind: 'double', text: '-inf' };
    expect(decodeRedisResult({ ...result(), reply: inf })).toEqual(result({ reply: inf as never }));
  });

  it('takes a bytes cell in the table and refuses a column of another format', () => {
    expect(decodeRedisResult({ ...result(), table: table() })).toEqual(result({ table: table() }));
    expect(decodeRedisResult({ ...result(), table: table('postgres-text') })).toEqual(invalid);
  });

  it('refuses an unknown kind, an extra key and a cut that does not match its items', () => {
    expect(decodeRedisResult({ ...result(), reply: { kind: 'stream' } })).toEqual(invalid);
    expect(decodeRedisResult({ ...result(), extra: true })).toEqual(invalid);
    expect(
      decodeRedisResult({ ...result(), reply: { kind: 'null', note: 'newer build' } })
    ).toEqual(invalid);
    const cutArray = { kind: 'array', items: [bulk('a')], cut: { kept: 1, total: 10 } };
    expect(decodeRedisResult({ ...result(), reply: cutArray })).toEqual(
      result({ reply: cutArray as never })
    );
    const wrongCut = { kind: 'array', items: [bulk('a')], cut: { kept: 2, total: 10 } };
    expect(decodeRedisResult({ ...result(), reply: wrongCut })).toEqual(invalid);
  });

  it('refuses completeness that does not match its reason, and a withheld copy with a reply', () => {
    expect(
      decodeRedisResult({ ...result(), completeness: { complete: true, reason: 'item-limit' } })
    ).toEqual(invalid);
    expect(decodeRedisResult({ ...result(), rowsWithheld: true })).toEqual(invalid);
    const { reply: _reply, ...withheld } = result();
    expect(decodeRedisResult({ ...withheld, rowsWithheld: true })).toEqual({
      ...withheld,
      rowsWithheld: true
    });
  });

  it('reads the notices of a console run, and refuses a bad one', () => {
    const notices: { code: 'count-cut' | 'slow-read' | 'block-failed'; text: string }[] = [
      { code: 'count-cut', text: 'COUNT 100000 was cut to 5000.' },
      { code: 'slow-read', text: 'The server reads the whole key.' },
      // A block with a failed command.
      { code: 'block-failed', text: 'At least one command in the block failed; the others ran.' }
    ];
    expect(decodeRedisResult({ ...result(), notices })).toEqual({ ...result(), notices });
    const bad: unknown[][] = [
      [{ code: 'other', text: 'x' }],
      [{ code: 'count-cut', text: '' }],
      [{ code: 'count-cut', text: 'x'.repeat(257) }],
      [{ code: 'count-cut', text: 'x', key: 'k' }],
      Array.from({ length: 9 }, () => ({ code: 'slow-read', text: 'x' }))
    ];
    for (const one of bad) {
      expect(decodeRedisResult({ ...result(), notices: one })).toEqual(invalid);
    }
  });

  it('refuses a database that is not an index and a SQL row', () => {
    expect(decodeRedisResult({ ...result(), database: '01' })).toEqual(invalid);
    expect(decodeRedisResult({ ...result(), database: 'main' })).toEqual(invalid);
    expect(decodeRedisResult({ ...result(), providerId: 'postgresql' })).toEqual(invalid);
  });

  it('reads a deep reply, and refuses one past the depth bound with no stack overflow', () => {
    const nest = (levels: number): RedisReplyJson => {
      let reply: RedisReplyJson = { kind: 'null' };
      for (let level = 0; level < levels; level++) reply = { kind: 'array', items: [reply] };
      return reply;
    };
    // Each array level is two JSON levels: the reply object and its items.
    expect(decodeRedisResult({ ...result(), reply: nest(40) })).toEqual(
      result({ reply: nest(40) })
    );
    expect(decodeRedisResult({ ...result(), reply: nest(REDIS_STORED_DEPTH) })).toEqual(invalid);
    expect(decodeRedisResult({ ...result(), reply: nest(100_000) })).toEqual(invalid);
  });

  it('is never read by the SQL decoder', () => {
    expect(decodeSqlResult(JSON.parse(JSON.stringify(result())))).toEqual(invalid);
  });
});

describe('the depth bound', () => {
  const nestArrays = (levels: number): RedisReplyJson => {
    let reply: RedisReplyJson = { kind: 'null' };
    for (let level = 0; level < levels; level++) reply = { kind: 'array', items: [reply] };
    return reply;
  };

  it('holds 127 nested arrays in a stored result, and fitsStoredDepth says so', () => {
    expect(decodeRedisResult({ ...result(), reply: nestArrays(127) })).toEqual(
      result({ reply: nestArrays(127) })
    );
    expect(decodeRedisResult({ ...result(), reply: nestArrays(128) })).toEqual(invalid);
    expect(fitsStoredDepth({ ...result(), reply: nestArrays(127) })).toBe(true);
    expect(fitsStoredDepth({ ...result(), reply: nestArrays(128) })).toBe(false);
  });

  it('takes a reply the executor cut by depth', () => {
    const cut = result({ completeness: { complete: false, reason: 'depth-limit' } });
    expect(decodeRedisResult(JSON.parse(JSON.stringify(cut)))).toEqual(cut);
  });
});
