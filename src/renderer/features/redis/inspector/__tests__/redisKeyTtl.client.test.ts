import { nextTtlChange, ttlState } from '@renderer/features/redis/inspector/redisKeyTtl';
import { durationText } from '@renderer/features/redis/redisKeyLook';
import { describe, expect, it } from 'vitest';

/**
 * A key's TTL as it counts down: the four states, the words at a time after the read, and the wait
 * to the next change of the words.
 */

const READ = 1_000_000;

describe('ttlState', () => {
  it('gives the four states', () => {
    expect(ttlState('-1', READ, READ)).toEqual({ kind: 'none' });
    expect(ttlState('-5', READ, READ)).toEqual({ kind: 'none' });
    expect(ttlState(undefined, READ, READ)).toEqual({ kind: 'unknown' });
    expect(ttlState('soon', READ, READ)).toEqual({ kind: 'unknown' });
    expect(ttlState('', READ, READ)).toEqual({ kind: 'unknown' });
    expect(ttlState('252000', READ, READ + 12_000)).toEqual({
      kind: 'expires',
      text: 'Expires in 4m 0s',
      remainingMs: 240_000n
    });
    // At zero and past it, the words never say the key expired.
    expect(ttlState('5000', READ, READ + 5_000)).toEqual({ kind: 'maybe-expired' });
    expect(ttlState('5000', READ, READ + 60_000)).toEqual({ kind: 'maybe-expired' });
    expect(ttlState('0', READ, READ)).toEqual({ kind: 'maybe-expired' });
  });

  it('never grows when the clock goes back, and keeps every digit past 2^53', () => {
    expect(ttlState('60000', READ, READ - 30_000)).toMatchObject({ text: 'Expires in 1m 0s' });
    expect(ttlState('9007199254740993', READ, READ + 1)).toMatchObject({
      remainingMs: 9_007_199_254_740_992n
    });
    expect(ttlState('999', READ, READ + 500)).toMatchObject({ text: 'Expires in under 1s' });
  });
});

describe('nextTtlChange', () => {
  const wait = (ms: bigint) =>
    nextTtlChange({ kind: 'expires', text: durationText(ms), remainingMs: ms });

  it('waits for the next change of the shown seconds, minutes or hours', () => {
    // 5m 12.300s shows seconds: they change in 301 ms.
    expect(wait(312_300n)).toBe(301);
    // 1m 1s exactly turns to 1m 0s after 1 ms.
    expect(wait(61_000n)).toBe(1);
    // 2h 30m 15s shows minutes: the next change is when 15 s and 1 ms pass.
    expect(wait(9_015_000n)).toBe(15_001);
    // 1d 0h is one millisecond from 23h 59m.
    expect(wait(86_400_000n)).toBe(1);
    // under 1s changes when the TTL reaches zero.
    expect(wait(400n)).toBe(400);
    // 1s turns to under 1s after 1 ms.
    expect(wait(1_000n)).toBe(1);
  });

  it('waits one hour at most, as the smaller unit is an hour at most; none for the other states', () => {
    // 3d 0h 59m 59.999s: the next hour edge is 1 h away.
    expect(wait(3n * 86_400_000n + 3_599_999n)).toBe(3_600_000);
    expect(wait(9_007_199_254_740_992n)).toBeLessThanOrEqual(3_600_000);
    expect(nextTtlChange({ kind: 'none' })).toBeNull();
    expect(nextTtlChange({ kind: 'unknown' })).toBeNull();
    expect(nextTtlChange({ kind: 'maybe-expired' })).toBeNull();
  });
});
