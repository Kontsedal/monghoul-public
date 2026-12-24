import {
  ariaSortValue,
  durationColor,
  formatDuration,
  formatJSON,
  formatMillis,
  millisColor,
  opKey
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { describe, expect, it } from 'vitest';

describe('formatDuration', () => {
  it('formats hours, minutes, seconds, millis, and sub-ms', () => {
    expect(formatDuration(3661, 0)).toBe('1h 1m');
    expect(formatDuration(90, 0)).toBe('1m 30s');
    expect(formatDuration(5, 0)).toBe('5.0s');
    expect(formatDuration(0, 2500)).toBe('2.5ms');
    expect(formatDuration(0, 0)).toBe('< 1ms');
  });
});

describe('formatMillis', () => {
  it('formats across magnitudes', () => {
    expect(formatMillis(3_660_000)).toBe('1h 1m');
    expect(formatMillis(90_000)).toBe('1m 30s');
    expect(formatMillis(1500)).toBe('1.5s');
    expect(formatMillis(250)).toBe('250ms');
  });
});

describe('durationColor / millisColor', () => {
  it('escalates by threshold', () => {
    expect(durationColor(120)).toContain('error');
    expect(durationColor(30)).toContain('warning');
    expect(durationColor(1)).toContain('foreground');
    expect(millisColor(120_000)).toContain('error');
    expect(millisColor(30_000)).toContain('warning');
    expect(millisColor(500)).toContain('foreground');
  });
});

describe('opKey', () => {
  it('stringifies the opid', () => {
    expect(opKey({ opid: 42 })).toBe('42');
    expect(opKey({ opid: 'abc' })).toBe('abc');
  });
});

describe('formatJSON', () => {
  it('pretty-prints and survives cyclic input', () => {
    expect(formatJSON({ a: 1 })).toBe('{\n  "a": 1\n}');
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(() => formatJSON(cyclic)).not.toThrow();
  });
});

describe('ariaSortValue', () => {
  it('maps sort state to the aria value', () => {
    expect(ariaSortValue({ key: 'x', dir: 'asc' }, 'x')).toBe('ascending');
    expect(ariaSortValue({ key: 'x', dir: 'desc' }, 'x')).toBe('descending');
    expect(ariaSortValue({ key: 'x', dir: 'asc' }, 'y')).toBe('none');
  });
});
