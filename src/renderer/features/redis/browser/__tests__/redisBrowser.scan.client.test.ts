import {
  addPage,
  base64Bytes,
  IDLE_SCAN,
  isCapped,
  patternProblem,
  type RedisScanState,
  scanLine,
  withKey,
  withoutKey
} from '@renderer/features/redis/browser/redisBrowser.scan';
import { describe, expect, it } from 'vitest';

/**
 * The key browser's scan state: each key once by its bytes, the status line's words, the caps and
 * the pattern's bound.
 */

const b64 = (text: string) => btoa(text);
const page = (keys: string[], cursor = '17', ended: 'keys' | 'complete' | 'stopped' = 'keys') => ({
  keys,
  cursor,
  ended
});
const started: RedisScanState = { ...IDLE_SCAN, started: true };

describe('addPage', () => {
  it('appends each key once, by its bytes, in the order the scan found it', () => {
    const seen = new Set<string>();
    const first = addPage(started, seen, page([b64('a'), b64('b')]));
    const second = addPage(first, seen, page([b64('b'), b64('c'), b64('a')], '0', 'complete'));
    expect(second.keys).toEqual([b64('a'), b64('b'), b64('c')]);
    expect(second).toMatchObject({ cursor: '0', ended: 'complete', lastBatch: 1, phase: 'idle' });
    expect(second.bytes).toBe(3);
    // Two keys whose bytes differ are two keys, whatever text they show.
    const binary = addPage(second, seen, page(['/w==', '/g==']));
    expect(binary.keys.length).toBe(5);
  });

  it('a key of no bytes and a binary key count their bytes', () => {
    expect(base64Bytes('')).toBe(0);
    expect(base64Bytes(b64('ab'))).toBe(2);
    expect(base64Bytes(b64('abc'))).toBe(3);
    expect(base64Bytes('/w==')).toBe(1);
  });
});

describe('scanLine', () => {
  it('says each state in its words, and never a total', () => {
    // The line's link scans, as the toolbar's Scan does.
    expect(scanLine(IDLE_SCAN)).toEqual({
      kind: 'note',
      text: 'Scan to list the keys.',
      link: 'scan'
    });
    // A whole scan with no key says no key matched.
    expect(scanLine({ ...started, cursor: '0', ended: 'complete', lastBatch: 0 }).text).toBe(
      'Scan complete. No key matches the pattern and the type.'
    );
    expect(scanLine({ ...started, phase: 'scanning', keys: ['a'] })).toEqual({
      kind: 'note',
      text: 'Scanning. 1 key loaded.',
      link: 'stop'
    });
    expect(scanLine({ ...started, phase: 'stopping' }).link).toBeNull();
    const keys = Array.from({ length: 1234 }, (_, i) => String(i));
    expect(scanLine({ ...started, keys, cursor: '9', ended: 'keys', lastBatch: 10 })).toEqual({
      kind: 'note',
      text: '1,234 keys loaded.',
      link: 'more'
    });
    // An action that found no new key is not the end.
    expect(scanLine({ ...started, keys, cursor: '9', ended: 'calls', lastBatch: 0 }).text).toBe(
      'No keys in this batch. 1,234 keys loaded.'
    );
    expect(
      scanLine({ ...started, keys, cursor: '9', ended: 'stopped', lastBatch: 4 })
    ).toMatchObject({
      text: 'Stopped. 1,234 keys loaded.',
      link: 'more'
    });
    expect(scanLine({ ...started, keys, cursor: '0', ended: 'complete' })).toEqual({
      kind: 'note',
      text: 'Scan complete. 1,234 keys loaded.',
      link: null
    });
    expect(scanLine({ ...started, error: 'NOPERM' })).toEqual({
      kind: 'error',
      text: 'NOPERM',
      link: 'retry'
    });
    expect(scanLine({ ...IDLE_SCAN, changed: true })).toMatchObject({
      text: 'The connection changed. Scan again.',
      link: 'scan'
    });
    expect(scanLine({ ...started, keys, cursor: '9', lastBatch: 2 }, 12).text).toBe(
      '12 of 1,234 loaded keys match.'
    );
  });

  it('stops Scan more at 50,000 keys or 32 MiB, and keeps the action that passed the cap', () => {
    const keys = Array.from({ length: 50_000 }, (_, i) => String(i));
    const full = { ...started, keys, cursor: '9', lastBatch: 1000 };
    expect(isCapped(full)).toBe(true);
    expect(scanLine(full)).toEqual({
      kind: 'note',
      text: '50,000 keys loaded. Narrow the pattern to see others.',
      link: null
    });
    expect(isCapped({ ...started, bytes: 32 * 1024 * 1024 })).toBe(true);
    expect(isCapped({ ...started, keys: ['a'], bytes: 10 })).toBe(false);
    // The action that passes the cap is added whole.
    const seen = new Set(keys);
    const over = addPage(full, seen, page(['x', 'y']));
    expect(over.keys.length).toBe(50_002);
  });
});

describe('patternProblem', () => {
  it('refuses a pattern over 4 KiB of UTF-8, and takes one at the bound', () => {
    expect(patternProblem('a'.repeat(4096))).toBeNull();
    expect(patternProblem('a'.repeat(4097))).toBe(
      'The pattern is longer than 4 KiB. Use the console.'
    );
    // Two bytes a character: 2,049 of them is 4,098 bytes.
    expect(patternProblem('é'.repeat(2049))).not.toBeNull();
  });
});

describe('one key in or out', () => {
  it('withKey adds once and counts its bytes; withoutKey takes it out, and an absent key changes nothing', () => {
    const seen = new Set<string>([btoa('a')]);
    const state = { ...IDLE_SCAN, keys: [btoa('a')], bytes: 1 };
    const more = withKey(state, seen, btoa('bc'));
    expect(more).toMatchObject({ keys: [btoa('a'), btoa('bc')], bytes: 3 });
    expect(withKey(more, seen, btoa('bc'))).toBe(more);
    const less = withoutKey(more, seen, btoa('a'));
    expect(less).toMatchObject({ keys: [btoa('bc')], bytes: 2 });
    expect(seen.has(btoa('a'))).toBe(false);
    expect(withoutKey(less, seen, btoa('zz'))).toBe(less);
  });
});
