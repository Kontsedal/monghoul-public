import {
  redisCellDisplay,
  redisCellTitle,
  redisColumnLook,
  redisConsoleColumnLook,
  redisValueLook
} from '@renderer/features/redis/redisColumnLook';
import { ttlTitle } from '@renderer/features/redis/redisKeyLook';
import type { SqlColumn } from '@shared/providers/tabular';
import { describe, expect, it } from 'vitest';

/**
 * How a Redis value's table cells look: plain text as it is, escapes in the binary colour, bytes as
 * the key text, a field TTL in words, and an empty cell dim.
 */

const column = (name: string, category: SqlColumn['category'] = 'text'): SqlColumn => ({
  id: 'c0',
  ordinal: 0,
  name,
  typeName: '',
  format: 'redis-text',
  category
});

describe('redisCellDisplay', () => {
  it('draws plain text as every engine does, and text with controls as escapes on one line', () => {
    expect(redisCellDisplay(column('value'), 'plain text')).toBeNull();
    expect(redisCellDisplay(column('value'), 'a\nb\tc\u0000')).toEqual({
      text: 'a\\nb\\tc\\x00',
      binary: true
    });
    // A line break alone is an escape in a one-line cell.
    expect(redisCellDisplay(column('value'), 'a\nb')).toEqual({ text: 'a\\nb', binary: true });
    // A backslash is text: it stays one backslash.
    expect(redisCellDisplay(column('value'), 'C:\\data')).toBeNull();
    // Beside an escape it doubles, so the four characters `\n` never draw as a line break does.
    expect(redisCellDisplay(column('value'), 'a\\nb\n')).toEqual({
      text: 'a\\\\nb\\n',
      binary: true
    });
  });

  it('draws bytes that are not UTF-8 as the key text does, and a cut value as its start', () => {
    expect(
      redisCellDisplay(column('value'), { kind: 'bytes', hex: '89504e47ff', originalBytes: 5 })
    ).toEqual({ text: '\\x89PNG\\xff', binary: true });
    expect(
      redisCellDisplay(column('value'), { kind: 'truncated', prefix: 'start', originalBytes: 9 })
    ).toEqual({ text: 'start', binary: false });
  });

  it('draws a field TTL in words, an empty TTL as No TTL, and another empty cell dim', () => {
    expect(redisCellDisplay(column('ttl', 'integer'), '1792000')).toEqual({
      text: '29m 52s',
      binary: false
    });
    expect(redisCellDisplay(column('ttl', 'integer'), null)).toEqual({
      text: 'No TTL',
      binary: false,
      dim: true
    });
    expect(redisCellDisplay(column('kind'), null)).toEqual({
      text: '(none)',
      binary: false,
      dim: true
    });
    // A `ttl` field of a stream is text: no words.
    expect(redisCellDisplay(column('ttl'), '5000')).toBeNull();
  });

  it('the look has no type colour and no instant', () => {
    const look = redisColumnLook(column('value'));
    expect(look.token).toBeNull();
    expect(look.instant).toBeNull();
    expect(look.display?.('a\u0000')).toEqual({ text: 'a\\x00', binary: true });
  });

  it("a console reply's null item is a dim (nil), its text as the value look's", () => {
    const look = redisConsoleColumnLook(column('value'));
    expect([look.token, look.instant]).toEqual([null, null]);
    expect(look.display?.(null)).toEqual({ text: '(nil)', binary: false, dim: true });
    expect(look.display?.('a\u0000')).toEqual({ text: 'a\\x00', binary: true });
    expect(look.display?.('plain')).toBeNull();
  });
});

describe('redisCellTitle', () => {
  it('titles an empty cell, a null reply and a bytes cell in Redis words, never SQL', () => {
    expect(redisColumnLook(column('kind')).title?.(null)).toBe(
      'No value: the entry has no such field.'
    );
    expect(redisConsoleColumnLook(column('value')).title?.(null)).toBe('A null reply (nil).');
    const bytes = { kind: 'bytes' as const, hex: '89504e47ff', originalBytes: 5 };
    expect(redisColumnLook(column('value')).title?.(bytes)).toBe(
      'Bytes that are not UTF-8 text, shown as escapes: 5 bytes.\n\\x89PNG\\xff'
    );
    // A cut one says where it was cut.
    expect(
      redisCellTitle(column('value'), { kind: 'bytes', hex: 'ff00', originalBytes: 9 }, '')
    ).toBe(
      'Bytes that are not UTF-8 text, shown as escapes: 9 bytes. Cut at 2 bytes. Open the value to see the whole start.'
    );
    // A text cell keeps the title every engine gives.
    expect(redisColumnLook(column('value')).title?.('plain')).toBeUndefined();
  });

  it("titles a field TTL with the milliseconds and its page's read time, and No TTL in words", () => {
    const ttl = column('ttl', 'integer');
    expect(redisCellTitle(ttl, '1792000', '', { readAt: 1_700_000_000_000 })).toBe(
      ttlTitle('1792000', 1_700_000_000_000)
    );
    expect(redisCellTitle(ttl, '1792000', '')).toBe('PTTL 1792000 ms');
    expect(redisCellTitle(ttl, null, '', { readAt: 1 })).toBe('The field has no expiry.');
  });

  it('a row of a page that read no TTLs draws Not read with the reason, not No TTL', () => {
    const look = redisValueLook([
      { readAt: 1_700_000_000_000 },
      { unread: 'denied' },
      { unread: 'skipped' }
    ])(column('ttl', 'integer'));
    expect(look.display?.('5000', 0)).toEqual({ text: '5s', binary: false });
    expect(look.title?.('5000', 0)).toBe(ttlTitle('5000', 1_700_000_000_000));
    expect(look.display?.(null, 1)).toEqual({ text: 'Not read', binary: false, dim: true });
    expect(look.title?.(null, 1)).toBe(
      'Not read: no permission to read the field TTLs of this page.'
    );
    expect(look.title?.(null, 2)).toBe(
      'Not read: the field names of this page are too long to read their TTLs.'
    );
    // With no reads the value look is the plain Redis look.
    expect(redisValueLook(undefined)).toBe(redisColumnLook);
  });
});
