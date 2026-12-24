import { describe, expect, it } from 'bun:test';
import {
  KEY_BOTH_TEXT,
  KEY_NONE_TEXT,
  KEY_TOO_LONG_TEXT,
  keyBytesOf,
  keyFormOf,
  listedKeyOf
} from '@sidecar/mcp/tools/redis/redisKeys';

/**
 * A Redis key as the MCP tools pass it: plain text as `key`, else `keyBase64`; both read back to
 * the same bytes; a key over 2 KiB is listed by its size and a prefix cut on a character.
 */

const bytes = (...values: number[]) => Uint8Array.from(values);
const b64 = (value: Uint8Array) => Buffer.from(value).toString('base64');

describe('the key forms', () => {
  it('names plain text as key, and anything a text would hide or break as keyBase64', () => {
    expect(keyFormOf(new TextEncoder().encode('user:1'))).toEqual({ key: 'user:1' });
    expect(keyFormOf(new TextEncoder().encode('emoji:😀'))).toEqual({ key: 'emoji:😀' });
    expect(keyFormOf(new Uint8Array())).toEqual({ key: '' });
    for (const odd of [
      bytes(0x62, 0x69, 0x6e, 0x00, 0xff),
      bytes(0xc3, 0x28),
      new TextEncoder().encode('a\nb'),
      new TextEncoder().encode('rtl‮abc'),
      new TextEncoder().encode('﻿bom'),
      bytes(0x61, 0x7f)
    ]) {
      expect(keyFormOf(odd)).toEqual({ keyBase64: b64(odd) });
    }
  });

  it('reads either form back to the same bytes, for random keys', () => {
    for (let round = 0; round < 500; round++) {
      const key = Uint8Array.from({ length: round % 40 }, () => Math.floor(Math.random() * 256));
      const form = keyFormOf(key);
      const back = keyBytesOf(form);
      expect(back).toEqual(key);
    }
  });

  it('refuses both forms, none, and base64 that is not canonical', () => {
    expect(keyBytesOf({ key: 'a', keyBase64: 'YQ==' })).toEqual({ error: KEY_BOTH_TEXT });
    expect(keyBytesOf({})).toEqual({ error: KEY_NONE_TEXT });
    for (const bad of ['YQ', 'Y Q==', 'YQ===', '!!!!']) {
      expect(keyBytesOf({ keyBase64: bad })).toEqual({
        error: 'keyBase64 is not canonical base64.'
      });
    }
  });

  it('lists a key over 2 KiB by its size and its first 256 bytes, cut on a character', () => {
    // 'é' is two bytes: 128 of them are 256 bytes; one more 'a' first moves the cut inside one.
    const text = `a${'é'.repeat(1200)}`;
    const listed = listedKeyOf(Buffer.from(text).toString('base64'));
    expect(listed).toMatchObject({ tooLong: true, size: Buffer.byteLength(text) });
    // The prefix has its own name, which redis_read_key does not take.
    expect(listed).not.toHaveProperty('key');
    const prefix = (listed as { keyPrefix: string }).keyPrefix;
    expect(Buffer.byteLength(prefix)).toBe(255);
    expect(prefix.endsWith('é')).toBe(true);
    const binary = Uint8Array.from({ length: 3000 }, (_, i) => (i === 0 ? 0xff : 0x61));
    expect(listedKeyOf(b64(binary))).toEqual({
      tooLong: true,
      size: 3000,
      keyPrefixBase64: b64(binary.subarray(0, 256))
    });
    const edge = new Uint8Array(2048).fill(0x61);
    expect(listedKeyOf(b64(edge))).toEqual({ key: 'a'.repeat(2048) });
  });

  it('refuses a key over 2 KiB in either form, and takes one of exactly 2 KiB', () => {
    const over = 'a'.repeat(2049);
    expect(keyBytesOf({ key: over })).toEqual({ error: KEY_TOO_LONG_TEXT });
    expect(keyBytesOf({ keyBase64: b64(new TextEncoder().encode(over)) })).toEqual({
      error: KEY_TOO_LONG_TEXT
    });
    expect(keyBytesOf({ key: 'a'.repeat(2048) })).toHaveLength(2048);
    expect(keyBytesOf({ keyBase64: b64(new Uint8Array(2048)) })).toHaveLength(2048);
  });
});
