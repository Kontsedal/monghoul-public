import { describe, expect, it } from 'bun:test';
import { withAbort } from '@sidecar/platform/abort';
import { rejection } from '@tests/helpers/rejection';

/**
 * `withAbort` is how a cancel reaches a phase that cannot observe one itself: a driver
 * `connect()`, an ssh2 handshake, a pooled connect several callers are waiting on. Two things
 * make it more than `Promise.race`, and both are invisible from the signature:
 *
 *  1. It DETACHES. The abort listener is removed as soon as the promise settles and registered
 *     `once` so aborting removes it too. The connection pool calls this on every acquire against
 *     a long-lived signal, so a leak here is a slow one.
 *  2. It settles the AWAITER ONLY. The underlying work keeps running, so a promise that rejects
 *     after the abort has already won must not surface as an unhandled rejection. That is why
 *     the already-aborted path attaches a no-op catch.
 */
describe('withAbort', () => {
  /** Resolves once the microtask/timer queue has drained enough for stray rejections to surface. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  describe('when the signal never fires', () => {
    it('passes a resolved value through', async () => {
      const controller = new AbortController();

      expect(await withAbort(Promise.resolve('ok'), controller.signal)).toBe('ok');
    });

    it('passes a rejection through unchanged', async () => {
      const controller = new AbortController();
      const boom = new Error('boom');

      const error = await rejection(withAbort(Promise.reject(boom), controller.signal));
      expect(error).toBe(boom);
    });

    it('passes an async value through', async () => {
      const controller = new AbortController();
      const slow = new Promise((resolve) => setTimeout(() => resolve('late'), 5));

      expect(await withAbort(slow, controller.signal)).toBe('late');
    });

    it('preserves a falsy resolved value rather than coercing it', async () => {
      const controller = new AbortController();

      expect(await withAbort(Promise.resolve(undefined), controller.signal)).toBeUndefined();
      expect(await withAbort(Promise.resolve(0), controller.signal)).toBe(0);
      expect(await withAbort(Promise.resolve(false), controller.signal)).toBe(false);
    });
  });

  describe('when the signal is already aborted', () => {
    it('rejects immediately with the abort reason', async () => {
      const controller = new AbortController();
      controller.abort(new Error('already gone'));

      const error = await rejection(withAbort(Promise.resolve('ok'), controller.signal));
      expect(error.message).toContain('already gone');
    });

    it('rejects with the default DOMException when no reason was given', async () => {
      const controller = new AbortController();
      controller.abort();

      const err = await withAbort(Promise.resolve('ok'), controller.signal).catch((e) => e);
      expect((err as { name?: string }).name).toBe('AbortError');
    });

    /**
     * The reason the already-aborted branch bothers to attach `promise.catch(() => {})`: the
     * caller already STARTED the work, so its eventual rejection has no other handler. Without
     * the no-op this is an unhandled rejection that can take the sidecar down.
     */
    it('does not leave the losing promise as an unhandled rejection', async () => {
      const controller = new AbortController();
      controller.abort(new Error('cancelled'));

      const unhandled: unknown[] = [];
      const onUnhandled = (e: unknown) => unhandled.push(e);
      process.on('unhandledRejection', onUnhandled);
      try {
        const doomed = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('late failure')), 5)
        );
        const error = await rejection(withAbort(doomed, controller.signal));
        expect(error.message).toContain('cancelled');
        await settle();
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(unhandled).toEqual([]);
    });
  });

  describe('when the signal fires while waiting', () => {
    it('rejects with the abort reason', async () => {
      const controller = new AbortController();
      const never = new Promise(() => {});
      const raced = withAbort(never, controller.signal);

      controller.abort(new Error('user cancelled'));

      const error = await rejection(raced);
      expect(error.message).toContain('user cancelled');
    });

    /** Settling the awaiter is all it does. The work behind it keeps going. */
    it('leaves the underlying work running', async () => {
      const controller = new AbortController();
      let completed = false;
      const work = new Promise((resolve) =>
        setTimeout(() => {
          completed = true;
          resolve('done');
        }, 20)
      );

      const raced = withAbort(work, controller.signal);
      controller.abort(new Error('cancelled'));
      const error = await rejection(raced);
      expect(error.message).toContain('cancelled');
      expect(completed).toBe(false);

      await work;
      expect(completed).toBe(true);
    });

    it('keeps the abort rejection when the promise resolves afterwards', async () => {
      const controller = new AbortController();
      const work = new Promise((resolve) => setTimeout(() => resolve('too late'), 20));

      const raced = withAbort(work, controller.signal);
      controller.abort(new Error('cancelled'));

      const error = await rejection(raced);
      expect(error.message).toContain('cancelled');
    });

    it('is unaffected by an abort that arrives after the promise already settled', async () => {
      const controller = new AbortController();

      const value = await withAbort(Promise.resolve('ok'), controller.signal);
      controller.abort(new Error('too late to matter'));

      expect(value).toBe('ok');
    });
  });

  describe('listener hygiene', () => {
    /**
     * The pool holds one signal for the life of an operation and calls `withAbort` per acquire, so
     * a listener left behind on each call is an accumulating leak on a long-lived signal. Counted
     * through a spy on the signal's own add/remove, because there is no public listener count.
     */
    function countingSignal() {
      const controller = new AbortController();
      const signal = controller.signal;
      let live = 0;
      const add = signal.addEventListener.bind(signal);
      const remove = signal.removeEventListener.bind(signal);
      signal.addEventListener = ((...args: Parameters<typeof add>) => {
        live++;
        return add(...args);
      }) as typeof signal.addEventListener;
      signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
        live--;
        return remove(...args);
      }) as typeof signal.removeEventListener;
      return { controller, signal, liveListeners: () => live };
    }

    it('removes its listener once the promise resolves', async () => {
      const { signal, liveListeners } = countingSignal();

      await withAbort(Promise.resolve('ok'), signal);

      expect(liveListeners()).toBe(0);
    });

    it('removes its listener once the promise rejects', async () => {
      const { signal, liveListeners } = countingSignal();

      await withAbort(Promise.reject(new Error('boom')), signal).catch(() => {});

      expect(liveListeners()).toBe(0);
    });

    it('accumulates nothing across many sequential calls on one signal', async () => {
      const { signal, liveListeners } = countingSignal();

      for (let i = 0; i < 50; i++) {
        await withAbort(Promise.resolve(i), signal);
      }

      expect(liveListeners()).toBe(0);
    });

    it('adds no listener at all when the signal is already aborted', async () => {
      const { controller, signal, liveListeners } = countingSignal();
      controller.abort(new Error('gone'));

      await withAbort(Promise.resolve('ok'), signal).catch(() => {});

      expect(liveListeners()).toBe(0);
    });
  });

  describe('shared signal across concurrent waiters', () => {
    /** The pooled-connect case: several callers race the same signal and all must be released. */
    it('rejects every waiter on one abort', async () => {
      const controller = new AbortController();
      const never = () => new Promise(() => {});
      const waiters = [
        withAbort(never(), controller.signal),
        withAbort(never(), controller.signal),
        withAbort(never(), controller.signal)
      ];

      controller.abort(new Error('cancelled'));

      const results = await Promise.allSettled(waiters);
      expect(results.every((r) => r.status === 'rejected')).toBe(true);
    });

    it('lets one waiter settle without disturbing the others', async () => {
      const controller = new AbortController();
      const resolved = withAbort(Promise.resolve('first'), controller.signal);
      const pending = withAbort(new Promise(() => {}), controller.signal);

      expect(await resolved).toBe('first');

      controller.abort(new Error('cancelled'));
      const error = await rejection(pending);
      expect(error.message).toContain('cancelled');
    });
  });
});
