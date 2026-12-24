import {
  collectionState,
  describeNow,
  scanTiming
} from '@renderer/features/databaseMap/scan/scanProgress';
import type { DatabaseMapScan } from '@shared/databaseMap/databaseMap';
import { describe, expect, it } from 'vitest';

const scan = (over: Partial<DatabaseMapScan> = {}): DatabaseMapScan => ({
  id: 's',
  status: 'running',
  options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
  startedAt: new Date(Date.now() - 40_000).toISOString(),
  elapsedMs: 40_000,
  progress: {
    collectionsDone: 4,
    collectionsTotal: 16,
    current: { collection: 'orders', step: 'sampling', done: 40, total: 100 }
  },
  budget: { valuesChecked: 0, valuesBudget: 2000, commands: 0 },
  found: { verified: 0, likely: 0 },
  gaps: [],
  remaining: 12,
  ...over
});

describe('scan progress', () => {
  it('estimates the time left from the rate so far', () => {
    const { elapsed, left, percent } = scanTiming(scan());
    expect(elapsed).toBeGreaterThanOrEqual(40);
    expect(left).toBe(Math.round((elapsed / 4) * 12));
    expect(percent).toBe(25);
  });

  it('counts the run time, not the hours a stopped scan waited for Resume', () => {
    const resumed = scan({
      startedAt: new Date(Date.now() - 12 * 3600 * 1000).toISOString(),
      elapsedMs: 150_000
    });
    const { elapsed, left } = scanTiming(resumed);
    expect(elapsed).toBe(150);
    expect(left).toBe(Math.round((150 / 4) * 12));
  });

  it('says what the scan does now', () => {
    expect(describeNow(scan())).toBe('Sampling orders · 40 of 100 documents');
    expect(
      describeNow(
        scan({
          progress: {
            collectionsDone: 4,
            collectionsTotal: 16,
            current: {
              collection: 'orders',
              step: 'checking',
              path: 'customerId',
              target: 'customers',
              total: 32
            }
          }
        })
      )
    ).toBe('Checking orders.customerId against customers · 32 values');
  });

  it('marks the collection being read now, and only while the scan runs', () => {
    expect(collectionState({ name: 'orders', status: 'pending' }, scan())).toBe('now');
    expect(collectionState({ name: 'users', status: 'pending' }, scan())).toBe('pending');
    expect(collectionState({ name: 'orders', status: 'done' }, scan({ status: 'stopped' }))).toBe(
      'done'
    );
  });
});
