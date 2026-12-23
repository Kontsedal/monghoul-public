/**
 * The poll-cadence composable. Every semantic in `pollLoop.ts` is pinned here rather than in the
 * controller that uses it: several features share the composable, and a cadence is only testable
 * at exact timer boundaries.
 *
 * Two mechanics carry through the file:
 *
 * 1. **Nothing happens until timers advance.** Unlike an olas subscription, whose first fetch is
 *    issued synchronously inside the enable-flip, this loop deliberately does *not* fetch on
 *    construction, so every assertion is `advanceTimersByTimeAsync` away.
 * 2. **Boundaries are asserted on both sides.** `advance(999)` then `advance(1)` proves the gap
 *    is 1000 and not "somewhere under 1000".
 */
import { type Ctx, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { type PollLoopOptions, pollLoop } from '@renderer/workspace/pollLoop';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A controller that exists only to host the composable. */
const hostController = (options: PollLoopOptions) =>
  defineController((ctx: Ctx) => {
    pollLoop(ctx, options);
    return {};
  });

function build(options: PollLoopOptions) {
  return createTestController(hostController(options), {
    deps: {} as never,
    props: undefined as never
  });
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

describe('pollLoop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
    setVisibility('visible');
  });

  it('never fetches immediately — the first tick lands at exactly intervalMs', async () => {
    // The subscription's own enable-flip fetch is the immediate one. A loop that also
    // fetched on construction would double every feature's first request.
    const refetch = vi.fn(async () => {});
    const c = build({ active: () => true, intervalMs: () => 1000, refetch });

    expect(refetch).not.toHaveBeenCalled();
    await advance(999);
    expect(refetch).not.toHaveBeenCalled();
    await advance(1);
    expect(refetch).toHaveBeenCalledTimes(1);

    c.dispose();
  });

  it('keeps a steady cadence', async () => {
    const refetch = vi.fn(async () => {});
    const c = build({ active: () => true, intervalMs: () => 1000, refetch });

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(2);
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(3);

    c.dispose();
  });

  it('waits for the fetch before scheduling the next tick — no overlap', async () => {
    // A fetch slower than the interval delays the next one rather than piling up.
    // 700ms of work on a 1000ms interval puts tick #2 at 1700 + 1000, not at 2000.
    const refetch = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    const c = build({ active: () => true, intervalMs: () => 1000, refetch });

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1000); // t=2000 — would be tick #2 if the loop did not await
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(699); // t=2699
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1); // t=2700 = 1700 (fetch settled) + 1000
    expect(refetch).toHaveBeenCalledTimes(2);

    c.dispose();
  });

  it('runs no chain while inactive, and starts one the moment it turns active', async () => {
    const active = signal(false);
    const refetch = vi.fn(async () => {});
    const c = build({ active: () => active.value, intervalMs: () => 1000, refetch });

    await advance(5000);
    expect(refetch).not.toHaveBeenCalled();

    active.set(true);
    // Still no immediate fetch: becoming active is not a tick.
    expect(refetch).not.toHaveBeenCalled();
    await advance(999);
    expect(refetch).not.toHaveBeenCalled();
    await advance(1);
    expect(refetch).toHaveBeenCalledTimes(1);

    // Going inactive clears the pending timer, not just the next one after it.
    active.set(false);
    await advance(5000);
    expect(refetch).toHaveBeenCalledTimes(1);

    // And re-activating starts a fresh full gap.
    active.set(true);
    await advance(999);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refetch).toHaveBeenCalledTimes(2);

    c.dispose();
  });

  it('stops when the caller folds an error into active(), and resumes when it clears', async () => {
    // The caller folds an error into `active()` to stop polling. Both directions matter: a manual
    // retry that succeeds has to restart the chain.
    const error = signal<Error | undefined>(undefined);
    let failNext = false;
    const refetch = vi.fn(async () => {
      if (failNext) error.set(new Error('boom'));
    });
    const c = build({
      active: () => error.value === undefined,
      intervalMs: () => 1000,
      refetch
    });

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);

    failNext = true;
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(2);
    expect(error.value).toBeDefined();

    // The error landed inside the tick, so the reschedule it did must be undone by the effect
    // re-run, not merely "not repeated".
    await advance(10_000);
    expect(refetch).toHaveBeenCalledTimes(2);

    // Manual retry succeeds → error clears → chain restarts, one full gap later.
    failNext = false;
    error.set(undefined);
    await advance(999);
    expect(refetch).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(refetch).toHaveBeenCalledTimes(3);

    c.dispose();
  });

  it('skips the fetch while the window is hidden, and keeps the rhythm', async () => {
    // `document.visibilityState` is the app window's: an inactive tab inside Monghoul is still a
    // visible document and still polls.
    const refetch = vi.fn(async () => {});
    const c = build({ active: () => true, intervalMs: () => 1000, refetch });

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);

    // The chain is still ticking, so nothing has to restart it.
    setVisibility('visible');
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(2);

    c.dispose();
  });

  it('survives a rejecting refetch', async () => {
    // An escaping rejection would end polling for the controller's
    // life, silently. olas's `refetch()` rejects for real.
    const refetch = vi.fn(async () => {
      throw new Error('nope');
    });
    const c = build({ active: () => true, intervalMs: () => 1000, refetch });

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(2);
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(3);

    c.dispose();
  });

  it('re-arms from now when the interval changes mid-gap', async () => {
    const interval = signal(1000);
    const refetch = vi.fn(async () => {});
    const c = build({ active: () => true, intervalMs: () => interval.value, refetch });

    await advance(600);
    interval.set(2000);

    // The pending 1000ms timer is gone, not merely stretched.
    await advance(400); // t=1000
    expect(refetch).not.toHaveBeenCalled();
    await advance(1599); // t=2599
    expect(refetch).not.toHaveBeenCalled();
    await advance(1); // t=2600 = 600 + 2000
    expect(refetch).toHaveBeenCalledTimes(1);

    c.dispose();
  });

  it('does not reschedule when disposed mid-fetch', async () => {
    // The half `clearTimeout` cannot cover: the handle points at a timer that has
    // already fired, and the work it started is still in flight. Without the
    // `cancelled` flag this resolves into a second chain nothing owns.
    const refetch = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    const c = build({ active: () => true, intervalMs: () => 1000, refetch });

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);

    c.dispose(); // in flight — the fetch resolves at t=1700
    await advance(10_000);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('leaves exactly one chain after a StrictMode-shaped construct → dispose → construct', async () => {
    // `useSession` runs that cycle on every dev mount. A leaked chain in a persistent controller
    // doubles background traffic for the life of the window, and the only symptom is the request
    // rate.
    const refetch = vi.fn(async () => {});
    const options: PollLoopOptions = {
      active: () => true,
      intervalMs: () => 1000,
      refetch
    };

    const first = build(options);
    first.dispose();
    const second = build(options);

    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(refetch).toHaveBeenCalledTimes(2);

    second.dispose();
  });
});
