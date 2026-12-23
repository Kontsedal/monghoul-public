import { describe, expect, it } from 'bun:test';
import { redisBytesText } from '@shared/providers/redis/redisBytesText';
import { redisPinName } from '@sidecar/providers/redis/catalog/redisPinsRepository';

/**
 * A key's bytes as text: valid UTF-8 as text, other bytes and control characters as escapes, so
 * two keys of different bytes never show the same text; and a pin's name.
 */

const text = (bytes: number[]) => redisBytesText(new Uint8Array(bytes));
const utf8 = (s: string) => redisBytesText(new TextEncoder().encode(s));

describe('redisBytesText', () => {
  it('keeps valid UTF-8, an emoji and an empty key as text', () => {
    expect(utf8('user:1')).toBe('user:1');
    expect(utf8('emoji:\u{1F600}')).toBe('emoji:\u{1F600}');
    expect(utf8('Ünïcødé')).toBe('Ünïcødé');
    expect(utf8('')).toBe('');
  });

  it('shows a byte that starts no character, and a cut sequence, as \\xNN', () => {
    expect(text([0x62, 0x69, 0x6e, 0x3a, 0x00, 0xff])).toBe('bin:\\x00\\xff');
    // `bad:\xc3\x28`: 0xc3 starts a two-byte sequence that 0x28 does not continue.
    expect(text([0x62, 0x61, 0x64, 0x3a, 0xc3, 0x28])).toBe('bad:\\xc3(');
    expect(text([0x61, 0xe2, 0x82])).toBe('a\\xe2\\x82');
    // An overlong form of '/' and a surrogate are not characters.
    expect(text([0xc0, 0xaf])).toBe('\\xc0\\xaf');
    expect(text([0xed, 0xa0, 0x80])).toBe('\\xed\\xa0\\x80');
  });

  it('escapes control characters and the backslash, so no two byte strings share a text', () => {
    expect(utf8('a\nb\tc\rd')).toBe('a\\nb\\tc\\rd');
    expect(text([0x07, 0x7f])).toBe('\\x07\\x7f');
    expect(utf8('a\\xff')).toBe('a\\\\xff');
    expect(utf8('a\\xff')).not.toBe(text([0x61, 0xff]));
    expect(text([0x61, 0xff])).not.toBe(text([0x61, 0xfe]));
  });

  it('U+FEFF and the format characters show as escapes, never as another key', () => {
    expect(text([0x61, 0xef, 0xbb, 0xbf, 0x62])).toBe('a\\u{feff}b');
    expect(text([0x61, 0xef, 0xbb, 0xbf, 0x62])).not.toBe(text([0x61, 0x00, 0x62]));
    expect(utf8('abc\u202Edef')).toBe('abc\\u{202e}def');
    expect(utf8('a\u200Bb')).toBe('a\\u{200b}b');
  });
});

describe('redisPinName', () => {
  const key = (bytes: Buffer, database = 0) => ({
    version: 1 as const,
    providerId: 'redis' as const,
    kind: 'key' as const,
    database,
    key: { base64: bytes.toString('base64') }
  });

  it('names the database and the key, and cuts a long name at 200 characters', () => {
    expect(redisPinName(key(Buffer.from('session:42'), 3))).toBe('db3 session:42');
    const long = redisPinName(key(Buffer.from('x'.repeat(500))));
    expect(long.length).toBe(200);
    expect(long.endsWith('…')).toBe(true);
    // The cut never splits a character or an escape.
    const emoji = redisPinName(key(Buffer.from(`${'x'.repeat(193)}\u{1F600}\u{1F600}`)));
    // The first emoji fits in 199 units; the second does not, and the name ends with the mark.
    expect(emoji).toBe(`db0 ${'x'.repeat(193)}\u{1F600}…`);
    const escapes = redisPinName(
      key(Buffer.concat([Buffer.from('y'.repeat(192)), Buffer.from([0xff, 0xfe])]))
    );
    // The escape \\xff would end at unit 200: it is left out whole.
    expect(escapes).toBe(`db0 ${'y'.repeat(192)}…`);
    expect(redisPinName({ version: 1, providerId: 'redis', kind: 'database', database: 7 })).toBe(
      'db7'
    );
  });
});
