import { createPendingWrites, DRAIN_TIMEOUT_MS } from '@renderer/platform/services/pendingWrites';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The registry the window's close path drains.
 *
 * Every case here is about a failure mode on the QUIT path, which is the one path where a bug
 * costs the user something they cannot get back: a flush that throws must not take its siblings'
 * writes with it, and a write that never settles must not hold the window open.
 */
describe('pendingWrites', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs every registered flush', async () => {
    const registry = createPendingWrites();
    const calls: string[] = [];
    registry.register(() => calls.push('a'));
    registry.register(() => calls.push('b'));

    await registry.drain();

    expect(calls).toEqual(['a', 'b']);
  });

  it('waits for the writes a flush returns', async () => {
    const registry = createPendingWrites();
    let landed = false;
    registry.register(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            landed = true;
            resolve();
          }, 10);
        })
    );

    await registry.drain();

    expect(landed).toBe(true);
  });

  it('starts every flush before awaiting any of them', async () => {
    // The writes overlap rather than queue — at quit time the difference is the whole delay.
    const registry = createPendingWrites();
    const started: string[] = [];
    const slow = (id: string, ms: number) => () => {
      started.push(id);
      return new Promise<void>((resolve) => setTimeout(resolve, ms));
    };
    registry.register(slow('a', 30));
    registry.register(slow('b', 5));

    const drained = registry.drain();
    // Both have already been called, before the first one settled.
    expect(started).toEqual(['a', 'b']);
    await drained;
  });

  it('unregisters', async () => {
    const registry = createPendingWrites();
    const flush = vi.fn();
    const unregister = registry.register(flush);

    expect(registry.count()).toBe(1);
    unregister();
    expect(registry.count()).toBe(0);

    await registry.drain();
    expect(flush).not.toHaveBeenCalled();
  });

  it('lets a flush unregister itself while draining', async () => {
    const registry = createPendingWrites();
    let unregister = () => {};
    const other = vi.fn();
    unregister = registry.register(() => unregister());
    registry.register(other);

    await registry.drain();

    // Iterating a live Set while deleting from it is how the second flush would be skipped.
    expect(other).toHaveBeenCalledOnce();
  });

  describe('failure is contained, because this runs while the user is quitting', () => {
    it('keeps going when a flush throws synchronously', async () => {
      const registry = createPendingWrites();
      const after = vi.fn();
      registry.register(() => {
        throw new Error('boom');
      });
      registry.register(after);

      await expect(registry.drain()).resolves.toBeUndefined();
      expect(after).toHaveBeenCalledOnce();
    });

    it('does not reject when a write rejects', async () => {
      const registry = createPendingWrites();
      registry.register(() => Promise.reject(new Error('offline')));

      await expect(registry.drain()).resolves.toBeUndefined();
    });

    it('gives up on a write that never settles rather than holding the window open', async () => {
      vi.useFakeTimers();
      const registry = createPendingWrites();
      registry.register(() => new Promise<void>(() => {}));

      let settled = false;
      const drained = registry.drain().then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS - 1);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(2);
      await drained;
      expect(settled).toBe(true);
    });
  });

  it('resolves immediately when nothing returned a write', async () => {
    // No timer is armed in this case, so a fake-timer test that never advances still finishes.
    vi.useFakeTimers();
    const registry = createPendingWrites();
    registry.register(() => undefined);

    await expect(registry.drain()).resolves.toBeUndefined();
  });
});
