import { describe, expect, it } from 'bun:test';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { isReplyCut, replyJsonOf } from '@sidecar/providers/redis/run/redisReplyJson';
import { redisResultSchema } from '@sidecar/providers/redis/run/redisResultSchema';

/**
 * The reply converter: every kind with its exact bytes as base64 and its real size, numbers as
 * their text, and a container or a value over its bound cut with the counts.
 */

const enc = new TextEncoder();
const bulk = (text: string): RedisReply => ({ kind: 'bulk', bytes: enc.encode(text) });
const WIDE = { maxItems: 100, maxValueBytes: 1024 };

describe('isReplyCut', () => {
  it('finds a cut byte string or container at any depth, and nothing in a whole reply', () => {
    const nested = (inner: RedisReply): RedisReply => ({
      kind: 'map',
      entries: [[bulk('k'), { kind: 'array', items: [inner] }]]
    });
    const bounds = { maxItems: 2, maxValueBytes: 3 };
    expect(isReplyCut(replyJsonOf(nested(bulk('abc')), bounds))).toBe(false);
    expect(isReplyCut(replyJsonOf(nested(bulk('abcd')), bounds))).toBe(true);
    expect(
      isReplyCut(
        replyJsonOf(nested({ kind: 'array', items: [bulk('a'), bulk('b'), bulk('c')] }), bounds)
      )
    ).toBe(true);
    expect(isReplyCut(replyJsonOf({ kind: 'integer', text: '1' }, bounds))).toBe(false);
  });
});

describe('replyJsonOf', () => {
  it('converts each kind with exact bytes and numbers as text', () => {
    const reply: RedisReply = {
      kind: 'map',
      entries: [
        [bulk('bin'), { kind: 'bulk', bytes: Uint8Array.from([0xff, 0x00]) }],
        [
          { kind: 'simple', bytes: enc.encode('OK') },
          { kind: 'integer', text: '9007199254740993' }
        ],
        [bulk('d'), { kind: 'double', text: '-inf' }],
        [bulk('n'), { kind: 'bignum', text: '123456789012345678901234567890' }],
        [bulk('t'), { kind: 'boolean', value: true }],
        [bulk('z'), { kind: 'null' }],
        [bulk('v'), { kind: 'verbatim', format: 'txt', bytes: enc.encode('hi') }],
        [bulk('e'), { kind: 'error', bytes: enc.encode('ERR x') }],
        [bulk('s'), { kind: 'set', items: [bulk('a')] }]
      ],
      attributes: [[bulk('ttl'), { kind: 'integer', text: '3' }]]
    };
    const json = replyJsonOf(reply, WIDE);
    expect(json).toEqual({
      kind: 'map',
      entries: [
        [
          { kind: 'bulk', bytes: { base64: 'Ymlu', size: 3 } },
          { kind: 'bulk', bytes: { base64: '/wA=', size: 2 } }
        ],
        [
          { kind: 'simple', bytes: { base64: 'T0s=', size: 2 } },
          { kind: 'integer', text: '9007199254740993' }
        ],
        [
          { kind: 'bulk', bytes: { base64: 'ZA==', size: 1 } },
          { kind: 'double', text: '-inf' }
        ],
        [
          { kind: 'bulk', bytes: { base64: 'bg==', size: 1 } },
          { kind: 'bignum', text: '123456789012345678901234567890' }
        ],
        [
          { kind: 'bulk', bytes: { base64: 'dA==', size: 1 } },
          { kind: 'boolean', value: true }
        ],
        [{ kind: 'bulk', bytes: { base64: 'eg==', size: 1 } }, { kind: 'null' }],
        [
          { kind: 'bulk', bytes: { base64: 'dg==', size: 1 } },
          { kind: 'verbatim', format: 'txt', bytes: { base64: 'aGk=', size: 2 } }
        ],
        [
          { kind: 'bulk', bytes: { base64: 'ZQ==', size: 1 } },
          { kind: 'error', bytes: { base64: 'RVJSIHg=', size: 5 } }
        ],
        [
          { kind: 'bulk', bytes: { base64: 'cw==', size: 1 } },
          { kind: 'set', items: [{ kind: 'bulk', bytes: { base64: 'YQ==', size: 1 } }] }
        ]
      ],
      attributes: [
        [
          { kind: 'bulk', bytes: { base64: 'dHRs', size: 3 } },
          { kind: 'integer', text: '3' }
        ]
      ]
    });
  });

  it('cuts a container over maxItems and says how many it kept of how many', () => {
    const items = Array.from({ length: 5 }, (_, i) => bulk(String(i)));
    const json = replyJsonOf({ kind: 'array', items }, { maxItems: 3, maxValueBytes: 10 });
    expect(json).toMatchObject({ kind: 'array', cut: { kept: 3, total: 5 } });
    expect(json.kind === 'array' && json.items.length).toBe(3);
    const map = replyJsonOf(
      { kind: 'map', entries: items.map((item) => [item, item]) },
      { maxItems: 2, maxValueBytes: 10 }
    );
    expect(map).toMatchObject({ cut: { kept: 2, total: 5 } });
    expect(map.kind === 'map' && map.entries.length).toBe(2);
    expect(replyJsonOf({ kind: 'array', items }, WIDE)).not.toHaveProperty('cut');
  });

  it('cuts a value over maxValueBytes to its start and keeps the real size', () => {
    const json = replyJsonOf(bulk('abcdefgh'), { maxItems: 10, maxValueBytes: 3 });
    expect(json).toEqual({ kind: 'bulk', bytes: { base64: 'YWJj', size: 8 } });
  });

  it('passes the stored reply schema', () => {
    const json = replyJsonOf(
      { kind: 'array', items: [bulk('abcdefgh'), { kind: 'double', text: '1.5' }, bulk('x')] },
      { maxItems: 2, maxValueBytes: 3 }
    );
    const stored = redisResultSchema.safeParse({
      version: 1,
      providerId: 'redis',
      operationId: 'op1',
      requestDigest: 'd1',
      status: 'success',
      executedAt: '2026-11-01T10:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      database: '0',
      commandClass: 'read',
      reply: json,
      completeness: { complete: false, reason: 'item-limit' }
    });
    expect(stored.error?.issues ?? []).toEqual([]);
  });
});

describe("the reader's counts", () => {
  it('takes the total and the size the reader kept, and still cuts by its own bounds', () => {
    const cut: RedisReply = {
      kind: 'array',
      items: [bulk('a'), { kind: 'bulk', bytes: enc.encode('abc'), size: 10 }],
      cut: { kept: 2, total: 5 }
    };
    expect(replyJsonOf(cut, WIDE)).toEqual({
      kind: 'array',
      items: [
        { kind: 'bulk', bytes: { base64: 'YQ==', size: 1 } },
        { kind: 'bulk', bytes: { base64: 'YWJj', size: 10 } }
      ],
      cut: { kept: 2, total: 5 }
    });
    expect(replyJsonOf(cut, { maxItems: 1, maxValueBytes: 1024 })).toMatchObject({
      cut: { kept: 1, total: 5 }
    });
    const map: RedisReply = {
      kind: 'map',
      entries: [[bulk('f'), bulk('v')]],
      cut: { kept: 1, total: 3 }
    };
    expect(replyJsonOf(map, WIDE)).toMatchObject({ cut: { kept: 1, total: 3 } });
    expect(isReplyCut(replyJsonOf(cut, WIDE))).toBe(true);
    expect(
      isReplyCut(replyJsonOf({ kind: 'error', bytes: enc.encode('ERR'), size: 9 }, WIDE))
    ).toBe(true);
    // The stored schema takes the reader's cut.
    const stored = redisResultSchema.safeParse({
      version: 1,
      providerId: 'redis',
      operationId: 'op1',
      requestDigest: 'd1',
      status: 'success',
      executedAt: '2026-11-01T10:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      database: '0',
      commandClass: 'read',
      reply: replyJsonOf(cut, WIDE),
      completeness: { complete: false, reason: 'item-limit' }
    });
    expect(stored.error?.issues ?? []).toEqual([]);
  });
});
