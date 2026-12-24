import { afterEach, describe, expect, it } from 'bun:test';
import {
  IDLE_AT_MOST,
  IDLE_AT_REST,
  liveScriptWorkers,
  shrinkScriptPool,
  stopWarmScriptWorker,
  takeWorker,
  waitingFor,
  waitingScriptWorkers,
  warmScriptWorkers
} from '@sidecar/providers/mongodb/script/worker/scriptPool';

/**
 * The pool of waiting script workers: two at rest, more in a burst, back to two after it. Each
 * worker here is a real thread from the bundle's entry, ended at the end of each case.
 */

afterEach(async () => {
  await stopWarmScriptWorker();
});

describe('how many workers wait', () => {
  it('two at rest, one more for each run of the last second, six at most, never fewer on a run', () => {
    expect(waitingFor(1, IDLE_AT_REST)).toBe(2);
    expect(waitingFor(3, IDLE_AT_REST)).toBe(4);
    expect(waitingFor(20, IDLE_AT_REST)).toBe(IDLE_AT_MOST);
    expect(waitingFor(1, 5)).toBe(5);
  });
});

describe('the pool', () => {
  it('starts two waiting workers before any run asks', () => {
    warmScriptWorkers();
    expect(waitingScriptWorkers()).toBe(IDLE_AT_REST);
    warmScriptWorkers();
    expect(waitingScriptWorkers()).toBe(IDLE_AT_REST);
  }, 15_000);

  it('grows in a burst, shrinks back to two, and ends every waiting worker on stop', async () => {
    const taken = [];
    for (let i = 0; i < 8; i++) taken.push(await takeWorker());
    expect(waitingScriptWorkers()).toBe(IDLE_AT_MOST);
    await Promise.all(taken.map((worker) => worker.terminate()));

    shrinkScriptPool();
    expect(waitingScriptWorkers()).toBe(IDLE_AT_REST);

    await stopWarmScriptWorker();
    expect(waitingScriptWorkers()).toBe(0);
    for (let waited = 0; liveScriptWorkers() > 0 && waited < 5000; waited += 50) {
      await Bun.sleep(50);
    }
    expect(liveScriptWorkers()).toBe(0);
  }, 30_000);
});
