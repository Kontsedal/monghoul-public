/**
 * The pure helpers of the slow queries view: the duration filters, collection-scan detection, the
 * forbidden-error probe and the `PROFILER_LEVELS` table.
 */

import {
  DURATION_FILTERS,
  isCollScan,
  isForbiddenError,
  PROFILER_DURATION_FILTERS,
  PROFILER_LEVELS
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { describe, expect, it } from 'vitest';

describe('isCollScan', () => {
  it('returns true for COLLSCAN', () => {
    expect(isCollScan('COLLSCAN')).toBe(true);
  });

  it('returns true for lowercase collscan', () => {
    expect(isCollScan('collscan')).toBe(true);
  });

  it('returns true when COLLSCAN is part of a larger string', () => {
    expect(isCollScan('COLLSCAN, IXSCAN { _id: 1 }')).toBe(true);
  });

  it('returns false for IXSCAN', () => {
    expect(isCollScan('IXSCAN { _id: 1 }')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isCollScan('')).toBe(false);
  });
});

describe('isForbiddenError', () => {
  it('returns false for null', () => {
    expect(isForbiddenError(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isForbiddenError(undefined)).toBe(false);
  });

  it('returns true for "not authorized" message', () => {
    expect(isForbiddenError({ message: 'not authorized to execute command' })).toBe(true);
  });

  it("matches the sidecar's own mapped message, which capitalizes", () => {
    // `throwIfForbidden` writes `Not authorized to …` — the probe is case-folded so the
    // mapped shape matches too, not only MongoDB's raw lowercase text.
    expect(isForbiddenError({ message: 'Not authorized to read profiler status.' })).toBe(true);
  });

  it('ignores FORBIDDEN inside a message — only the tRPC data code counts', () => {
    // No sidecar path writes the code into a message string, so a message that merely says
    // FORBIDDEN is not a permission error.
    expect(isForbiddenError({ message: 'FORBIDDEN' })).toBe(false);
  });

  it('returns true for FORBIDDEN data code', () => {
    expect(isForbiddenError({ data: { code: 'FORBIDDEN' } })).toBe(true);
  });

  it('returns false for unrelated error', () => {
    expect(isForbiddenError({ message: 'Connection timeout' })).toBe(false);
  });
});

describe('DURATION_FILTERS', () => {
  it('has 6 entries', () => {
    expect(DURATION_FILTERS).toHaveLength(6);
  });

  it('first entry is All with value 0', () => {
    expect(DURATION_FILTERS[0]!).toEqual({ label: 'All', value: 0 });
  });
});

describe('PROFILER_DURATION_FILTERS', () => {
  it('has 6 entries', () => {
    expect(PROFILER_DURATION_FILTERS).toHaveLength(6);
  });

  it('first entry is All with value 0', () => {
    expect(PROFILER_DURATION_FILTERS[0]!).toEqual({ label: 'All', value: 0 });
  });

  it('uses milliseconds (not seconds)', () => {
    expect(PROFILER_DURATION_FILTERS[4]!).toEqual({ label: '> 5s', value: 5000 });
  });
});

describe('PROFILER_LEVELS', () => {
  it('is indexed by level, which is what the buttons and the success toast rely on', () => {
    expect(PROFILER_LEVELS.map((l) => l.value)).toEqual([0, 1, 2]);
    expect(PROFILER_LEVELS[0]!.label).toBe('Off');
    expect(PROFILER_LEVELS[1]!.label).toBe('Slow');
    expect(PROFILER_LEVELS[2]!.label).toBe('All');
  });
});
