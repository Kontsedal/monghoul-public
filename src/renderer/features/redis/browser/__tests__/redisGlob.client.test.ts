import { redisGlobMatch } from '@renderer/features/redis/browser/redisGlob';
import { describe, expect, it } from 'vitest';

/**
 * Redis's glob match on bytes: the rules SCAN's MATCH reads, for the key that New key made or a
 * rename named.
 */

const enc = (text: string) => new TextEncoder().encode(text);
const match = (pattern: string, key: string | Uint8Array) =>
  redisGlobMatch(enc(pattern), typeof key === 'string' ? enc(key) : key);

describe('redisGlobMatch', () => {
  it('* matches any bytes, ? one byte, and any other byte itself, with case', () => {
    expect(match('*', '')).toBe(true);
    expect(match('*', 'anything')).toBe(true);
    expect(match('user:*', 'user:1')).toBe(true);
    expect(match('user:*', 'User:1')).toBe(false);
    expect(match('*:1', 'user:1')).toBe(true);
    // The last `*` takes one byte at a time: here it must take exactly one.
    expect(match('*b', 'xb')).toBe(true);
    expect(match('a*bc', 'axbc')).toBe(true);
    expect(match('u**r', 'user')).toBe(true);
    expect(match('a?c', 'abc')).toBe(true);
    expect(match('a?c', 'ac')).toBe(false);
    expect(match('abc', 'abcd')).toBe(false);
    expect(match('', '')).toBe(true);
    expect(match('', 'a')).toBe(false);
  });

  it('a set, a range either way round, a negated set, and an escape', () => {
    expect(match('h[ae]llo', 'hello')).toBe(true);
    expect(match('h[ae]llo', 'hillo')).toBe(false);
    expect(match('k[0-9]', 'k7')).toBe(true);
    expect(match('k[9-0]', 'k7')).toBe(true);
    expect(match('k[^0-9]', 'k7')).toBe(false);
    expect(match('k[^0-9]', 'kx')).toBe(true);
    expect(match('k[\\]]', 'k]')).toBe(true);
    expect(match('a\\*b', 'a*b')).toBe(true);
    expect(match('a\\*b', 'axb')).toBe(false);
    // A set with no `]` runs to the end of the pattern.
    expect(match('k[ab', 'kb')).toBe(true);
  });

  it('matches bytes that are no UTF-8', () => {
    expect(
      match('cache:*', Uint8Array.from([0x63, 0x61, 0x63, 0x68, 0x65, 0x3a, 0xff, 0xfe]))
    ).toBe(true);
    expect(redisGlobMatch(Uint8Array.from([0x3f]), Uint8Array.from([0xff]))).toBe(true);
  });
});

describe('the cost of a match', () => {
  it('many stars against a long key end at once', () => {
    const started = performance.now();
    expect(match(`${'*a'.repeat(20)}*b`, 'a'.repeat(1000))).toBe(false);
    expect(match('*a*a*a*a*a*a*b', `${'a'.repeat(60)}b`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
