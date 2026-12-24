import { describe, expect, it } from 'bun:test';
import {
  docCountBucket,
  durationBucket,
  errorCategory,
  sampleSizeBucket
} from '@sidecar/telemetry/events';

/**
 * The bucketing helpers. They exist so telemetry never carries an exact value
 * (`.wiki/guides/telemetry-tracking.md`), which makes their boundaries the whole contract: a
 * bucket that shifts by one changes what every historical chart means. `errorCategory` also has an
 * ordering trap: "not authorized" contains the substring "auth", so the order of those two
 * branches matters.
 */

describe('durationBucket', () => {
  it('labels each band', () => {
    expect(durationBucket(0)).toBe('<100ms');
    expect(durationBucket(99)).toBe('<100ms');
    expect(durationBucket(100)).toBe('100ms-1s');
    expect(durationBucket(999)).toBe('100ms-1s');
    expect(durationBucket(1000)).toBe('1s-5s');
    expect(durationBucket(4999)).toBe('1s-5s');
    expect(durationBucket(5000)).toBe('5s-30s');
    expect(durationBucket(29_999)).toBe('5s-30s');
    expect(durationBucket(30_000)).toBe('>30s');
    expect(durationBucket(600_000)).toBe('>30s');
  });
});

describe('docCountBucket', () => {
  it('labels each band', () => {
    expect(docCountBucket(0)).toBe('<100');
    expect(docCountBucket(99)).toBe('<100');
    expect(docCountBucket(100)).toBe('100-1k');
    expect(docCountBucket(999)).toBe('100-1k');
    expect(docCountBucket(1000)).toBe('1k-10k');
    expect(docCountBucket(9999)).toBe('1k-10k');
    expect(docCountBucket(10_000)).toBe('10k-100k');
    expect(docCountBucket(99_999)).toBe('10k-100k');
    expect(docCountBucket(100_000)).toBe('>100k');
    expect(docCountBucket(5_000_000)).toBe('>100k');
  });
});

describe('sampleSizeBucket', () => {
  it('labels each band', () => {
    expect(sampleSizeBucket(0)).toBe('<100');
    expect(sampleSizeBucket(99)).toBe('<100');
    expect(sampleSizeBucket(100)).toBe('100-500');
    expect(sampleSizeBucket(499)).toBe('100-500');
    expect(sampleSizeBucket(500)).toBe('500-1k');
    expect(sampleSizeBucket(999)).toBe('500-1k');
    expect(sampleSizeBucket(1000)).toBe('1k-5k');
    expect(sampleSizeBucket(4999)).toBe('1k-5k');
    expect(sampleSizeBucket(5000)).toBe('>5k');
  });
});

describe('errorCategory', () => {
  it('classifies a permission refusal as permission, not auth', () => {
    // The trap the branch order exists for: "not authorized" contains "auth".
    expect(errorCategory('not authorized on admin to execute command')).toBe('permission');
    expect(errorCategory('Permission denied')).toBe('permission');
  });

  it('classifies genuine authentication failures as auth', () => {
    expect(errorCategory('Authentication failed')).toBe('auth');
    expect(errorCategory('Unauthorized')).toBe('auth');
    expect(errorCategory('bad auth : authentication failed')).toBe('auth');
  });

  it('classifies timeouts, network, syntax and cancellation', () => {
    expect(errorCategory('Server selection timed out after 30000 ms')).toBe('timeout');
    expect(errorCategory('operation exceeded time limit: timeout')).toBe('timeout');
    expect(errorCategory('connect ECONNREFUSED 127.0.0.1:27017')).toBe('network');
    expect(errorCategory('getaddrinfo ENOTFOUND cluster0.mongodb.net')).toBe('network');
    expect(errorCategory('Network error')).toBe('network');
    expect(errorCategory('SyntaxError: missing )')).toBe('syntax');
    expect(errorCategory('Unexpected token }')).toBe('syntax');
    expect(errorCategory('Failed to parse pipeline')).toBe('syntax');
    expect(errorCategory('Query cancelled')).toBe('cancelled');
    // Both spellings, because the driver and the app do not agree on one.
    expect(errorCategory('The operation was canceled')).toBe('cancelled');
  });

  it('is case-insensitive', () => {
    expect(errorCategory('TIMED OUT')).toBe('timeout');
    expect(errorCategory('NOT AUTHORIZED')).toBe('permission');
  });

  it('falls back to other, and never leaks the message', () => {
    expect(errorCategory('E11000 duplicate key error collection: shop.users')).toBe('other');
    expect(errorCategory('')).toBe('other');
  });
});
