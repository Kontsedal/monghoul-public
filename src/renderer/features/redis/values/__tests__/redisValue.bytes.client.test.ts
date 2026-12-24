import {
  base64Of,
  copyValueOf,
  isBinaryValue,
  joinChunks,
  shownBytes,
  TEXT_SEGMENT_TOKENS,
  valueLines
} from '@renderer/features/redis/values/redisValue.bytes';
import {
  redisBytesText,
  redisTextBytes,
  redisValueTokens
} from '@shared/providers/redis/redisBytesText';
import { describe, expect, it } from 'vitest';

/**
 * A string value's bytes in the inspector: the display tokens with real line breaks and colored
 * escapes, the held-back tail at a page edge, the binary class, and Copy Value's exact text or
 * base64.
 */

const enc = new TextEncoder();
const text = (rows: { text: string }[][]) => rows.map((row) => row.map((t) => t.text).join(''));

describe('redisValueTokens and valueLines', () => {
  it('keeps line breaks, tabs and a backslash; escapes other controls, format characters and bad bytes', () => {
    const bytes = Uint8Array.from([
      ...enc.encode('a\tb\\c\r\nd'),
      0x00,
      0x1b,
      0x0d,
      ...enc.encode('‮'),
      0xff,
      ...enc.encode('é')
    ]);
    const rows = valueLines(bytes);
    expect(text(rows)).toEqual(['a\tb\\c', 'd\\x00\\x1b\\r\\u{202e}\\xffé']);
    expect(rows[1]?.filter((token) => token.escape).map((token) => token.text)).toEqual([
      '\\x00',
      '\\x1b',
      '\\r',
      '\\u{202e}',
      '\\xff'
    ]);
    expect(isBinaryValue(rows)).toBe(true);
    expect(isBinaryValue(valueLines(enc.encode('plain\ntext\twith\\slash')))).toBe(false);
    expect(redisValueTokens(new Uint8Array())).toEqual([]);
  });

  it('cuts a long line into segments of 2,000 tokens', () => {
    const rows = valueLines(enc.encode('x'.repeat(TEXT_SEGMENT_TOKENS * 2 + 5)));
    expect(rows.map((row) => row.length)).toEqual([TEXT_SEGMENT_TOKENS, TEXT_SEGMENT_TOKENS, 5]);
  });

  it('\\xff\\xfe\\x00bytes shows its first three bytes as escapes', () => {
    const rows = valueLines(Uint8Array.from([0xff, 0xfe, 0x00, ...enc.encode('bytes')]));
    expect(text(rows)).toEqual(['\\xff\\xfe\\x00bytes']);
    expect(rows[0]?.slice(0, 3).every((token) => token.escape)).toBe(true);
  });
});

describe('shownBytes', () => {
  it('holds back an incomplete character at the end while a next page is there', () => {
    const euro = enc.encode('€'); // e2 82 ac
    const cut = Uint8Array.from([0x61, euro[0] as number, euro[1] as number]);
    expect([...shownBytes(cut, true)]).toEqual([0x61]);
    // The last page shows it as it is: it is an escape there.
    expect([...shownBytes(cut, false)]).toEqual([...cut]);
    const whole = enc.encode('a€');
    expect([...shownBytes(whole, true)]).toEqual([...whole]);
    const four = enc.encode('😀'); // f0 9f 98 80
    expect([...shownBytes(four.subarray(0, 3), true)]).toEqual([]);
    expect([...shownBytes(Uint8Array.from([0x61, 0xff]), true)]).toEqual([0x61, 0xff]);
  });

  it('joins two pages so the split character is one again', () => {
    const euro = enc.encode('a€');
    const joined = joinChunks([euro.subarray(0, 2), euro.subarray(2)]);
    expect(isBinaryValue(valueLines(joined))).toBe(false);
    expect(text(valueLines(joined))).toEqual(['a€']);
  });
});

describe('copyValueOf', () => {
  it('copies text with tabs and line breaks as it is, and anything else as base64', () => {
    expect(copyValueOf(enc.encode('a\tb\r\nc'))).toEqual({ text: 'a\tb\r\nc', base64: false });
    expect(copyValueOf(Uint8Array.from([0x61, 0x00]))).toEqual({ text: 'YQA=', base64: true });
    expect(copyValueOf(Uint8Array.from([0xff]))).toEqual({ text: '/w==', base64: true });
    expect(copyValueOf(enc.encode('‮'))).toEqual({ text: '‮', base64: false });
  });

  it('1,000 random byte strings copy back to their exact bytes', () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let n = 0; n < 1_000; n++) {
      const bytes = Uint8Array.from({ length: random() % 30 }, () =>
        n % 2 === 0 ? 0x20 + (random() % 95) : random() % 256
      );
      const copied = copyValueOf(bytes);
      const back = copied.base64
        ? Uint8Array.from(atob(copied.text), (char) => char.charCodeAt(0))
        : enc.encode(copied.text);
      expect([...back]).toEqual([...bytes]);
    }
  });

  it('base64Of writes a value past one call of fromCharCode, and the escaped form reads back', () => {
    const big = new Uint8Array(70_000).map((_, i) => i % 256);
    expect(atob(base64Of(big)).length).toBe(70_000);
    // Copy Value Escaped writes the key's escaped form, which Go to key reads back.
    const bytes = Uint8Array.from([0x5c, 0xff, 0x0a, 0x41]);
    expect(redisTextBytes(redisBytesText(bytes))).toEqual(bytes);
  });
});
