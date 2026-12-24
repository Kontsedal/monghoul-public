import { describe, expect, it } from 'bun:test';
import {
  redisBytesText,
  redisCopyText,
  redisTextBytes
} from '@shared/providers/redis/redisBytesText';

/**
 * A key typed back from its display text and the text Copy Name writes: every text `redisBytesText`
 * writes reads back to its bytes, and a bad escape says how to write a byte.
 */

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('redisTextBytes', () => {
  it('reads back every text redisBytesText writes, a binary key and a control character too', () => {
    const keys = [
      Buffer.from('session:42'),
      bytes(0x63, 0x3a, 0xff, 0xfe),
      bytes(0x61, 0x5c, 0x62),
      bytes(0x6c, 0x0a, 0x0d, 0x09, 0x00, 0x7f),
      Buffer.from('​café\u{1F600}'),
      bytes()
    ];
    for (const key of keys) {
      const text = redisBytesText(Uint8Array.from(key));
      expect({ text, back: redisTextBytes(text) }).toEqual({ text, back: Uint8Array.from(key) });
    }
  });

  it('refuses a bad escape and a code point past U+10FFFF with the words to fix it', () => {
    expect(redisTextBytes('a\\q')).toEqual({
      error: 'Write a byte as \\xNN, a backslash as \\\\.'
    });
    expect(redisTextBytes('\\x4')).toEqual({
      error: 'Write a byte as \\xNN, a backslash as \\\\.'
    });
    expect(redisTextBytes('trailing\\')).toEqual({
      error: 'Write a byte as \\xNN, a backslash as \\\\.'
    });
    expect(redisTextBytes('\\u{110000}')).toEqual({
      error: 'The character after \\u is past U+10FFFF.'
    });
    // A surrogate is no character of UTF-8.
    expect(redisTextBytes('\\u{d800}')).toEqual({
      error: 'The character after \\u is a surrogate, which UTF-8 cannot hold.'
    });
  });
});

describe('redisCopyText', () => {
  it('copies UTF-8 as it is, other bytes as base64, and an empty key as nothing', () => {
    expect(redisCopyText(btoa('a\\b\nc'))).toEqual({ text: 'a\\b\nc', base64: false });
    expect(redisCopyText('/wBh')).toEqual({ text: '/wBh', base64: true });
    expect(redisCopyText('')).toBeNull();
  });
});
