import { describe, expect, it } from 'bun:test';
import {
  globMatches,
  globParts,
  matchIsLinear,
  scanMatchOf
} from '@sidecar/providers/redis/catalog/redisMatch';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';

/**
 * The `MATCH` of a key scan: Monghoul's glob takes `SCAN MATCH`'s rules, and a pattern of several
 * `*` goes to the server only when its glob does not backtrack (CVE-2022-36021).
 */

const enc = new TextEncoder();
const matches = (pattern: string, key: string) => globMatches(globParts(pattern), enc.encode(key));

/** A HELLO reply in RESP3: the pairs as a map. */
const hello = (pairs: Record<string, string>): RedisReply => ({
  kind: 'map',
  entries: Object.entries(pairs).map(([key, value]) => [
    { kind: 'bulk', bytes: enc.encode(key) },
    { kind: 'bulk', bytes: enc.encode(value) }
  ])
});

describe('globMatches, the rules of SCAN MATCH', () => {
  it('takes *, ? and plain bytes, case-sensitive', () => {
    expect(matches('user:*', 'user:1')).toBe(true);
    expect(matches('user:*', 'User:1')).toBe(false);
    expect(matches('*:cart:*', 'app:cart:9')).toBe(true);
    expect(matches('*:cart:*', 'app:carts')).toBe(false);
    expect(matches('h?llo', 'hello')).toBe(true);
    expect(matches('h?llo', 'hllo')).toBe(false);
    expect(matches('**a**', 'xa')).toBe(true);
    expect(matches('', '')).toBe(true);
    expect(matches('*', '')).toBe(true);
  });

  it('takes a class with ^, a range either way round, and an escape inside it', () => {
    expect(matches('h[ae]llo', 'hallo')).toBe(true);
    expect(matches('h[ae]llo', 'hillo')).toBe(false);
    expect(matches('h[^e]llo', 'hallo')).toBe(true);
    expect(matches('h[^e]llo', 'hello')).toBe(false);
    expect(matches('k[a-c]', 'kb')).toBe(true);
    expect(matches('k[c-a]', 'kb')).toBe(true);
    expect(matches('k[\\]]', 'k]')).toBe(true);
    // An empty class takes nothing; a class with no end takes what it read.
    expect(matches('k[]', 'k')).toBe(false);
    expect(matches('k[ab', 'ka')).toBe(true);
  });

  it('reads a class range as signed bytes, as the server does', () => {
    // [A-Ã] is -61 to 65 signed: ! and every byte over 0x7f are inside, Z and a are not.
    for (const key of ['x!', 'xé', 'xÿ']) expect(matches('*[A-é]*', key)).toBe(true);
    for (const key of ['xZ', 'xa', 'x~']) expect(matches('*[A-é]*', key)).toBe(false);
  });

  it('takes an escaped star as a star, and a backslash at the end as a backslash', () => {
    expect(matches('a\\*', 'a*')).toBe(true);
    expect(matches('a\\*', 'ab')).toBe(false);
    expect(matches('a\\', 'a\\')).toBe(true);
  });

  it('matches the hard case in linear time (CVE-2022-36021)', () => {
    const started = performance.now();
    expect(matches(`${'*a'.repeat(15)}*b`, 'a'.repeat(80))).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('matchIsLinear', () => {
  it('Valkey, and Redis 6.0.18, 6.2.11, 7.0.9 or later', () => {
    expect(matchIsLinear({ server: 'valkey', version: '7.2.5' })).toBe(true);
    expect(matchIsLinear({ server: 'redis', version: '7.4.1' })).toBe(true);
    expect(matchIsLinear({ server: 'redis', version: '7.0.9' })).toBe(true);
    expect(matchIsLinear({ server: 'redis', version: '7.0.8' })).toBe(false);
    expect(matchIsLinear({ server: 'redis', version: '6.2.11' })).toBe(true);
    expect(matchIsLinear({ server: 'redis', version: '6.2.10' })).toBe(false);
    expect(matchIsLinear({ server: 'redis', version: '6.0.18' })).toBe(true);
    expect(matchIsLinear({ server: 'redis', version: '6.0.17' })).toBe(false);
    expect(matchIsLinear({ server: 'redis', version: '5.0.14' })).toBe(false);
    expect(matchIsLinear({ server: 'redis', version: '8.0.0' })).toBe(true);
    // No Redis 6.1 or 6.3 shipped: a fork that says so is not trusted.
    expect(matchIsLinear({ server: 'redis', version: '6.3.4' })).toBe(false);
    // A proxy or a server with no name is not known.
    expect(matchIsLinear({})).toBe(false);
  });
});

describe('scanMatchOf', () => {
  const never = async (): Promise<RedisReply> => {
    throw new Error('HELLO must not be sent');
  };

  it('sends no MATCH for an empty pattern or *, and MATCH with no HELLO for one *', async () => {
    expect((await scanMatchOf('', never)).args).toEqual([]);
    expect((await scanMatchOf('*', never)).args).toEqual([]);
    expect((await scanMatchOf('user:*', never)).args).toEqual(['MATCH', 'user:*']);
    // An escaped star is no star.
    expect((await scanMatchOf('a\\*b*', never)).args).toEqual(['MATCH', 'a\\*b*']);
  });

  it('asks HELLO for several *, and sends MATCH to a server with the fix', async () => {
    const fixed = await scanMatchOf('*a*b', async () =>
      hello({ server: 'redis', version: '7.4.0' })
    );
    expect(fixed.args).toEqual(['MATCH', '*a*b']);
    expect(fixed.keeps(enc.encode('zzz'))).toBe(true);
  });

  it('asks INFO server when HELLO fails, as on Redis 6.0', async () => {
    const sent: string[][] = [];
    const info =
      (text: string) =>
      async (command: string[]): Promise<RedisReply> => {
        sent.push(command);
        return command[0] === 'HELLO'
          ? { kind: 'error', bytes: enc.encode('ERR wrong number of arguments') }
          : { kind: 'bulk', bytes: enc.encode(text) };
      };
    const fixed = await scanMatchOf('*a*b', info('# Server\r\nredis_version:6.0.20\r\n'));
    expect(fixed.args).toEqual(['MATCH', '*a*b']);
    expect(sent).toEqual([['HELLO'], ['INFO', 'server']]);
    expect((await scanMatchOf('*a*b', info('redis_version:6.0.9\r\n'))).args).toEqual([]);
    const valkey = await scanMatchOf(
      '*a*b',
      info('redis_version:7.2.4\r\nserver_name:valkey\r\nvalkey_version:8.0.1\r\n')
    );
    expect(valkey.args).toEqual(['MATCH', '*a*b']);
  });

  it('matches here for an old server, an error reply or a thrown HELLO', async () => {
    for (const answer of [
      async () => hello({ server: 'redis', version: '6.2.6' }),
      async (): Promise<RedisReply> => ({
        kind: 'error',
        bytes: enc.encode('ERR unknown command')
      }),
      async (): Promise<RedisReply> => {
        throw new Error('closed');
      }
    ]) {
      const local = await scanMatchOf('*a*b', answer);
      expect(local.args).toEqual([]);
      expect(local.keeps(enc.encode('xaxb'))).toBe(true);
      expect(local.keeps(enc.encode('xbxa'))).toBe(false);
    }
  });
});
