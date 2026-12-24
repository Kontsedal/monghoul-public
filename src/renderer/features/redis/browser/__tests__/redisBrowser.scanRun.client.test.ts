import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { IDLE_SCAN, type RedisScanState } from '@renderer/features/redis/browser/redisBrowser.scan';
import { createRedisScanRun } from '@renderer/features/redis/browser/redisBrowser.scanRun';
import type { RedisScanEnd, RedisScanPage } from '@shared/providers/redis/redisCatalog';
import { describe, expect, it, vi } from 'vitest';

/**
 * The scan of a key browser tab as it runs: a new scan, an edit of the profile and the close end
 * the running action and drop its late answer; Retry runs the failed action again.
 */

const keys = (...names: string[]) => names.map((name) => btoa(name));

const pageOf = (names: string[], cursor: string, ended: RedisScanEnd): RedisScanPage => ({
  providerId: 'redis',
  database: 0,
  keys: keys(...names),
  cursor,
  ended,
  calls: 1,
  elapsedMs: 1
});

/** A scan run whose actions wait for the test to answer them. */
function setup() {
  const scan = signal<RedisScanState>(IDLE_SCAN);
  const reads: {
    request: { scanId: string; pattern: string; cursor: string; type?: string };
    signal: AbortSignal;
    resolve: (page: RedisScanPage) => void;
    reject: (error: Error) => void;
  }[] = [];
  /** Every call to the collaborators, in order. */
  const calls: string[] = [];
  const stopAction = vi.fn((scanId: string) => {
    calls.push(`stop ${scanId}`);
  });
  const rescan = vi.fn();
  const def = defineController((ctx) =>
    createRedisScanRun(ctx, {
      scan,
      seen: new Set(),
      scanned: { pattern: 'user:*', type: '' },
      read: (request, abort) => {
        calls.push(`read ${request.cursor}`);
        return new Promise<RedisScanPage>((resolve, reject) => {
          reads.push({ request, signal: abort, resolve, reject });
        });
      },
      stopAction,
      askPassword: async () => false,
      list: { pageKeys: (page) => page, startAction: () => {} },
      onNewScan: () => calls.push('new scan'),
      onMorePage: () => {},
      rescan
    })
  );
  const c = createTestController(def, { deps: {} as never, props: undefined as never });
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { run: c.api, c, scan, reads, calls, stopAction, rescan, settle };
}

describe('the scan run', () => {
  it('a new scan ends the running action, aborts its request and drops its late page', async () => {
    const t = setup();
    t.run.start({ pattern: 'user:*', type: '' });
    const first = t.reads[0];
    t.run.start({ pattern: 'order:*', type: 'hash' });
    expect(first?.signal.aborted).toBe(true);
    // The server hears the stop of the old action before the new scan's first request.
    expect(t.calls).toEqual([
      'new scan',
      'read 0',
      `stop ${first?.request.scanId}`,
      'new scan',
      'read 0'
    ]);
    expect(t.reads[1]?.request).toMatchObject({ pattern: 'order:*', type: 'hash', cursor: '0' });
    first?.resolve(pageOf(['user:1'], '5', 'keys'));
    t.reads[1]?.resolve(pageOf(['order:1'], '0', 'complete'));
    await t.settle();
    expect(t.scan.peek().keys).toEqual(keys('order:1'));
    expect(t.run.scanned()).toEqual({ pattern: 'order:*', type: 'hash' });
    t.c.dispose();
  });

  it('Retry runs a failed Scan more again from its cursor, and a failed new scan scans anew', async () => {
    const t = setup();
    t.run.start({ pattern: 'user:*', type: '' });
    t.reads[0]?.reject(new Error('LOADING'));
    await t.settle();
    t.run.retry();
    expect(t.rescan).toHaveBeenCalledTimes(1);
    expect(t.reads).toHaveLength(1);
    // A failed Scan more keeps its keys and its cursor.
    t.run.start({ pattern: 'user:*', type: '' });
    t.reads[1]?.resolve(pageOf(['user:1'], '42', 'keys'));
    await t.settle();
    t.run.more();
    t.reads[2]?.reject(new Error('LOADING'));
    await t.settle();
    expect(t.scan.peek().error).toBe('LOADING');
    t.run.retry();
    expect(t.rescan).toHaveBeenCalledTimes(1);
    expect(t.reads[3]?.request).toMatchObject({ cursor: '42' });
    expect(t.scan.peek()).toMatchObject({ phase: 'scanning', error: undefined });
    expect(t.scan.peek().keys).toEqual(keys('user:1'));
    t.c.dispose();
  });

  it('an edit of the profile ends the action and drops its late page and the keys', async () => {
    const t = setup();
    t.run.start({ pattern: 'user:*', type: '' });
    t.reads[0]?.resolve(pageOf(['user:1'], '42', 'keys'));
    await t.settle();
    t.run.more();
    const running = t.reads[1];
    t.run.drop();
    expect(t.stopAction).toHaveBeenCalledWith(running?.request.scanId);
    expect(running?.signal.aborted).toBe(true);
    running?.resolve(pageOf(['user:2'], '0', 'complete'));
    await t.settle();
    expect(t.scan.peek()).toEqual({ ...IDLE_SCAN, changed: true });
    // Nothing scans by itself, and Scan more has no cursor to go on from.
    t.run.more();
    expect(t.reads).toHaveLength(2);
    t.c.dispose();
  });

  it("the tab's close ends the action, and its late page changes nothing", async () => {
    const t = setup();
    t.run.start({ pattern: 'user:*', type: '' });
    const running = t.reads[0];
    t.c.dispose();
    expect(t.stopAction).toHaveBeenCalledWith(running?.request.scanId);
    expect(running?.signal.aborted).toBe(true);
    running?.resolve(pageOf(['user:1'], '0', 'complete'));
    await t.settle();
    expect(t.scan.peek()).toMatchObject({ phase: 'scanning', keys: [] });
  });
});
