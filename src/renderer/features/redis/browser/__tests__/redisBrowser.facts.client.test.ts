import { createFactsLoader } from '@renderer/features/redis/browser/redisBrowser.facts';
import {
  listItems,
  redisKeyText,
  sidebarRowOf
} from '@renderer/features/redis/browser/redisBrowser.rows';
import { bytesText, rowFacts, ttlText, typeToken } from '@renderer/features/redis/redisKeyLook';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The key facts of the rows in view: one read after the range stops, 200 keys at most, one in
 * flight, no key that left the view; the type colour, the TTL text, and each state in words.
 */

const fact = (key: string, patch: Partial<RedisKeyFact> = {}): RedisKeyFact => ({
  key,
  state: 'ok',
  type: 'string',
  pttl: '-1',
  ...patch
});

describe('bytesText', () => {
  it('writes bytes under 1 KiB, then binary units with their binary names', () => {
    expect(bytesText(1n)).toBe('1 byte');
    expect(bytesText(960n)).toBe('960 bytes');
    expect(bytesText(1023n)).toBe('1023 bytes');
    expect(bytesText(1024n)).toBe('1.0 KiB');
    expect(bytesText(123_456n)).toBe('120.6 KiB');
    // A count that rounds to 1024 of a unit is the next unit.
    expect(bytesText(1_048_575n)).toBe('1.0 MiB');
    expect(bytesText(734_003_256n)).toBe('700.0 MiB');
    expect(bytesText(5n * 1024n ** 3n)).toBe('5.0 GiB');
  });
});

describe('redisKeyLook', () => {
  it('maps each core type onto a type token, and a module type onto other', () => {
    expect(
      ['string', 'hash', 'list', 'set', 'zset', 'stream', 'ReJSON-RL', 'MBbloom--'].map(typeToken)
    ).toEqual(['string', 'object', 'array', 'symbol', 'double', 'timestamp', 'uuid', 'other']);
  });

  it('writes the TTL in its two largest units, exactly past 2^53, and none for -1', () => {
    const at = new Date(2026, 9, 31, 14, 2, 11).getTime();
    expect(ttlText('-1', at)).toEqual({ text: null, title: 'No TTL' });
    expect(ttlText('192345', at)).toEqual({
      text: 'TTL 3m 12s',
      title: 'PTTL 192345 ms when read at 14:02:11'
    });
    expect(ttlText(String(41 * 86_400_000 + 2 * 3_600_000 + 5), at).text).toBe('TTL 41d 2h');
    expect(ttlText('999', at).text).toBe('TTL under 1s');
    expect(ttlText('3600000', at).text).toBe('TTL 1h 0m');
    // A value past 2^53 reads exactly, with no float rounding.
    expect(ttlText('9007199254740993000', at).text).toBe('TTL 104249991374d 7h');
  });

  it('words each state', () => {
    const at = 0;
    expect(rowFacts({ fact: fact('a', { type: 'hash', pttl: '5000' }), readAt: at })).toMatchObject(
      {
        type: 'hash',
        token: 'object',
        ttl: 'TTL 5s'
      }
    );
    expect(rowFacts({ fact: fact('a', { state: 'gone' }), readAt: at }).note).toBe(
      'Expired or deleted'
    );
    expect(rowFacts({ fact: fact('a', { state: 'denied' }), readAt: at }).note).toBe(
      'No permission to read this key'
    );
    expect(rowFacts({ fact: fact('a', { state: 'error', error: 'LOADING' }), readAt: at })).toEqual(
      {
        note: 'Details not read',
        title: 'LOADING'
      }
    );
    expect(rowFacts({ error: 'TIMEOUT', readAt: at })).toEqual({
      note: 'Details not read',
      title: 'TIMEOUT'
    });
    // A JSON key reads JSON on its row; its title keeps the server's name.
    expect(
      rowFacts({ fact: fact('a', { type: 'ReJSON-RL', pttl: '-1' }), readAt: at })
    ).toMatchObject({ type: 'JSON', title: 'ReJSON-RL · No TTL' });
  });

  it('a key row shows its facts as the suffix, and a binary key in the binary colour', () => {
    const [plain, binary] = listItems([btoa('a'), '/w=='], { kind: 'note', text: '', actions: [] });
    if (!plain || !binary) throw new Error('two items');
    const factOf = (base64: string) =>
      base64 === btoa('a') ? { fact: fact(btoa('a'), { type: 'zset' }), readAt: 0 } : undefined;
    // The type and its token are the row's icon and its spoken name, not the suffix.
    const typed = sidebarRowOf(plain, redisKeyText, undefined, factOf);
    expect(typed.suffix).toEqual({ keyFacts: { title: 'zset · No TTL' } });
    expect(typed.icon).toEqual({ kind: 'keyType', type: 'zset', token: 'double' });
    expect(typed.label).toMatchObject({ spoken: 'zset key' });
    const row = sidebarRowOf(binary, redisKeyText, undefined, factOf);
    expect(row.suffix).toBeUndefined();
    expect(row.label).toMatchObject({ kind: 'name', text: '\\xff', binary: true });
  });
});

describe('createFactsLoader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const loader = () => {
    const reads: string[][] = [];
    const answers: ((facts: RedisKeyFact[]) => void)[] = [];
    const fail: ((error: Error) => void)[] = [];
    const facts = createFactsLoader({
      read: (keys) =>
        new Promise((resolve, reject) => {
          reads.push(keys);
          answers.push(resolve);
          fail.push(reject);
        }),
      now: () => 7
    });
    return { facts, reads, answers, fail };
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it('reads 150 ms after the range stops moving, only the keys still in view', async () => {
    const t = loader();
    t.facts.want(['a', 'b']);
    vi.advanceTimersByTime(100);
    t.facts.want(['c', 'd']);
    vi.advanceTimersByTime(149);
    expect(t.reads).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.reads).toEqual([['c', 'd']]);
    t.answers[0]?.([fact('c'), fact('d', { type: 'hash' })]);
    await flush();
    expect([...t.facts.facts.peek().keys()]).toEqual(['c', 'd']);
    expect(t.facts.facts.peek().get('d')).toEqual({ fact: fact('d', { type: 'hash' }), readAt: 7 });
  });

  it('keeps one read in flight and takes 200 keys a read; a known key is not read again', async () => {
    const t = loader();
    const keys = Array.from({ length: 450 }, (_, i) => `k${i}`);
    t.facts.want(keys);
    vi.advanceTimersByTime(150);
    expect(t.reads.map((read) => read.length)).toEqual([200]);
    // The view moves while the read is out: no second read starts.
    t.facts.want(keys.slice(0, 300));
    vi.advanceTimersByTime(500);
    expect(t.reads.length).toBe(1);
    t.answers[0]?.(keys.slice(0, 200).map((key) => fact(key)));
    await flush();
    vi.advanceTimersByTime(150);
    expect(t.reads[1]).toEqual(keys.slice(200, 300));
  });

  it('a failed read marks its keys Details not read and does not retry; F5 reads them again', async () => {
    const t = loader();
    t.facts.want(['a']);
    vi.advanceTimersByTime(150);
    t.fail[0]?.(new Error('TIMEOUT'));
    await flush();
    vi.advanceTimersByTime(1000);
    expect(t.reads.length).toBe(1);
    expect(t.facts.facts.peek().get('a')).toEqual({ error: 'TIMEOUT', readAt: 7 });
    t.facts.refresh(['a']);
    vi.advanceTimersByTime(150);
    expect(t.reads).toEqual([['a'], ['a']]);
  });

  it('a clear drops the answer of the read it did not wait for, and still keeps one read out', async () => {
    const t = loader();
    t.facts.want(['a']);
    vi.advanceTimersByTime(150);
    t.facts.clear();
    t.facts.want(['b']);
    vi.advanceTimersByTime(150);
    expect(t.reads).toEqual([['a']]);
    t.answers[0]?.([fact('a')]);
    await flush();
    expect(t.facts.facts.peek().size).toBe(0);
    vi.advanceTimersByTime(150);
    expect(t.reads).toEqual([['a'], ['b']]);
    t.facts.put(fact('z'));
    expect(t.facts.facts.peek().has('z')).toBe(true);
  });

  it('a disposed loader sends no read after the one in flight', async () => {
    const t = loader();
    t.facts.want(['a', 'b']);
    vi.advanceTimersByTime(150);
    t.facts.dispose();
    t.answers[0]?.([]);
    await flush();
    vi.advanceTimersByTime(1000);
    expect(t.reads.length).toBe(1);
  });

  it('F5 during a read drops its answer for the keys F5 asked, and reads them again', async () => {
    const t = loader();
    t.facts.want(['a', 'b']);
    vi.advanceTimersByTime(150);
    t.facts.refresh(['a']);
    t.answers[0]?.([fact('a', { type: 'hash' }), fact('b')]);
    await flush();
    expect(t.facts.facts.peek().has('a')).toBe(false);
    expect(t.facts.facts.peek().has('b')).toBe(true);
    vi.advanceTimersByTime(150);
    expect(t.reads).toEqual([['a', 'b'], ['a']]);
    // A failure keeps the same rule: F5's keys are not marked by the old read.
    t.facts.refresh(['a']);
    t.fail[1]?.(new Error('TIMEOUT'));
    await flush();
    expect(t.facts.facts.peek().has('a')).toBe(false);
    vi.advanceTimersByTime(150);
    expect(t.reads).toEqual([['a', 'b'], ['a'], ['a']]);
  });

  it('a fact put during a read is newer than the read: its answer for that key is dropped', async () => {
    const t = loader();
    t.facts.want(['a', 'b']);
    vi.advanceTimersByTime(150);
    // The inspector reads `a` after an edit, while the batch that read it before is out.
    t.facts.put(fact('a', { pttl: '5000' }));
    t.answers[0]?.([fact('a', { pttl: '-1' }), fact('b')]);
    await flush();
    expect(t.facts.facts.peek().get('a')).toEqual({ fact: fact('a', { pttl: '5000' }), readAt: 7 });
    expect(t.facts.facts.peek().has('b')).toBe(true);
    // A failed batch does not mark the put key either.
    t.facts.refresh(['a', 'b']);
    vi.advanceTimersByTime(150);
    expect(t.reads[1]).toEqual(['a', 'b']);
    t.facts.put(fact('a', { pttl: '9000' }));
    t.fail[1]?.(new Error('TIMEOUT'));
    await flush();
    expect(t.facts.facts.peek().get('a')).toEqual({ fact: fact('a', { pttl: '9000' }), readAt: 7 });
    expect(t.facts.facts.peek().get('b')).toEqual({ error: 'TIMEOUT', readAt: 7 });
  });
});
