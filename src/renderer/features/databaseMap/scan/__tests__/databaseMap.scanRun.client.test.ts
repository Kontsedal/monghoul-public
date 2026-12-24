import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createMapScanRun } from '@renderer/features/databaseMap/scan/databaseMap.scanRun';
import { type DatabaseMap, DEFAULT_SCAN_OPTIONS } from '@shared/databaseMap/databaseMap';
import { describe, expect, it, vi } from 'vitest';

/**
 * The map tab's scan: the options seed once from the last scan, a change before the seed wins,
 * and Scan waits for the seed unless the map read failed.
 */

const LAST = { sampleSize: 20, deadlineSeconds: 30, verify: false };
const scanned = { scan: { options: LAST } } as unknown as DatabaseMap;

function setup(opts: { startFails?: boolean } = {}) {
  const map = signal<DatabaseMap | undefined>(undefined);
  const readFailed = signal(false);
  const startScan = vi.fn(async (_input: unknown) => {
    if (opts.startFails) throw new Error('busy');
    return {};
  });
  const deps = {
    trpc: { databaseMap: { startScan: { mutate: startScan }, stopScan: { mutate: vi.fn() } } },
    toast: { error: vi.fn(), success: vi.fn() }
  };
  const def = defineController((ctx) =>
    createMapScanRun(ctx, {
      map,
      readFailed,
      target: () => ({ connectionId: 'c', dbName: 'shop' }),
      tabId: 'tab-1'
    })
  );
  const c = createTestController(def, { deps: deps as never, props: undefined as never });
  return { c, run: c.api, map, readFailed, startScan, deps };
}

describe('createMapScanRun', () => {
  it('seeds the options from the last scan once, and is ready then', () => {
    const { c, run, map } = setup();
    expect(run.scanOptionsReady.value).toBe(false);
    map.set(scanned);
    expect(run.scanOptions.value).toEqual(LAST);
    expect(run.scanOptionsReady.value).toBe(true);
    map.set({ scan: { options: DEFAULT_SCAN_OPTIONS } } as unknown as DatabaseMap);
    expect(run.scanOptions.value).toEqual(LAST);
    c.dispose();
  });

  it('keeps an option the user changed before the map arrived', () => {
    const { c, run, map } = setup();
    const mine = { ...DEFAULT_SCAN_OPTIONS, sampleSize: 7 };
    run.setScanOptions(mine);
    map.set(scanned);
    expect(run.scanOptions.value).toEqual(mine);
    c.dispose();
  });

  it('is ready with the defaults when the map read failed', () => {
    const { c, run, readFailed } = setup();
    readFailed.set(true);
    expect(run.scanOptionsReady.value).toBe(true);
    c.dispose();
  });

  it('sends the options, a sample size of its own and the tab, and toasts a failed start', async () => {
    const { c, run, map, startScan } = setup();
    map.set(scanned);
    await run.runScan({ only: ['orders'], sampleSize: 5 });
    expect(startScan).toHaveBeenCalledWith({
      connectionId: 'c',
      dbName: 'shop',
      sampleSize: 5,
      deadlineSeconds: 30,
      verify: false,
      tabId: 'tab-1',
      only: ['orders']
    });
    c.dispose();

    const failing = setup({ startFails: true });
    await failing.run.runScan({ resume: true });
    expect(failing.deps.toast.error).toHaveBeenCalledWith('The scan did not start', {
      detail: 'busy'
    });
    failing.c.dispose();
  });
});
