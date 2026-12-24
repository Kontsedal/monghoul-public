/**
 * The merged operation store: the module every "current operations" decision is made in, and the
 * only place the 500ms display gate exists.
 *
 * No controller or root is needed: the feed is two pure-ish functions over module state, driven
 * with an injected `now`. It does need `vi.useFakeTimers` (the gate is a real `setTimeout`) and
 * `resetOperationsFeed()` in `afterEach`: the map and its pending timers are module state, so a
 * leaked gate fires inside the next case.
 */
import {
  applyOperationEvent,
  type OperationLifecycleEvent,
  operationsMap,
  reconcileOperations,
  resetOperationsFeed,
  unwatchOperation,
  watchOperation
} from '@renderer/data/operationsFeed';
import type { OperationInfo } from '@shared/operations';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** An arbitrary fixed instant; every `now` below is expressed relative to it. */
const T0 = Date.parse('2026-08-15T12:00:00.000Z');

const anOperation = (over: Partial<OperationInfo> = {}): OperationInfo => ({
  id: 'op-1',
  kind: 'export',
  status: 'running',
  progress: 10,
  title: 'Export orders',
  progressDescription: 'Writing rows…',
  createdAt: new Date(T0).toISOString(),
  connectionId: 'c1',
  cancellable: true,
  ...over
});

const event = (
  type: OperationLifecycleEvent['type'],
  operation: OperationInfo
): OperationLifecycleEvent =>
  ({ type, payload: { operation } }) as unknown as OperationLifecycleEvent;

const removed = (operationId: string): OperationLifecycleEvent => ({
  type: 'operation:removed',
  payload: { operationId }
});

const row = (id: string) => operationsMap.value.get(id);
const displayedIds = () =>
  [...operationsMap.value.values()].filter((r) => r.displayed).map((r) => r.info.id);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  // Module state: without this a pending 500ms gate fires inside the next case, and the
  // map carries rows nobody in that case created.
  resetOperationsFeed();
});

describe('operationsFeed — the 500ms display gate', () => {
  it('tracks a fresh operation without displaying it, then displays it on time', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);

    // Tracked immediately (`longTask()` reads the record, not the display flag) but not on screen,
    // which is what keeps a sub-second operation from flashing.
    expect(row('op-1')?.displayed).toBe(false);
    expect(row('op-1')?.firstSeenAt).toBe(T0);
    expect(row('op-1')?.seenInPoll).toBe(false);

    vi.advanceTimersByTime(499);
    expect(row('op-1')?.displayed).toBe(false);

    vi.advanceTimersByTime(1);
    expect(row('op-1')?.displayed).toBe(true);
  });

  it('arms the gate for the REMAINDER, not for a fresh 500ms', () => {
    // The event is late (a slow stream, a busy renderer). The gate is measured from the
    // server's `createdAt`, so 300ms of it has already elapsed.
    applyOperationEvent(event('operation:started', anOperation()), T0 + 300);

    vi.advanceTimersByTime(199);
    expect(row('op-1')?.displayed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(row('op-1')?.displayed).toBe(true);
  });

  it('displays an operation that was already old when we first heard about it', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0 + 500);

    expect(row('op-1')?.displayed).toBe(true);
  });

  it('drops an operation that settles before it was ever displayed, silently', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    applyOperationEvent(
      event('operation:settled', anOperation({ status: 'completed', progress: 100 })),
      T0 + 200
    );

    expect(operationsMap.value.size).toBe(0);
    // And the pending gate went with it: a fire that resurrected the row would be a verdict
    // flashing up 300ms after the operation was already over.
    vi.advanceTimersByTime(1000);
    expect(operationsMap.value.size).toBe(0);
  });

  it('keeps a displayed operation once it settles, with its verdict', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);

    applyOperationEvent(
      event('operation:settled', anOperation({ status: 'failed', progressDescription: 'boom' })),
      T0 + 900
    );

    expect(row('op-1')?.displayed).toBe(true);
    expect(row('op-1')?.info.status).toBe('failed');
    expect(row('op-1')?.info.progressDescription).toBe('boom');
  });
});

describe('operationsFeed — upserts are order-insensitive', () => {
  it('materializes a row from an `updated` that arrives before its `started`', () => {
    // What an SSE reconnect mid-operation looks like: the `started` was broadcast while we
    // were disconnected, so the first thing we ever see is a progress update.
    applyOperationEvent(event('operation:updated', anOperation({ progress: 60 })), T0 + 200);

    expect(row('op-1')?.info.progress).toBe(60);
    expect(row('op-1')?.displayed).toBe(false);

    // And it is a real row, gate included, not a placeholder waiting for a `started`.
    vi.advanceTimersByTime(300);
    expect(row('op-1')?.displayed).toBe(true);
  });

  it('does not restart the gate when a late `started` follows an `updated`', () => {
    applyOperationEvent(event('operation:updated', anOperation({ progress: 60 })), T0 + 200);
    applyOperationEvent(event('operation:started', anOperation()), T0 + 400);

    // 100ms of the ORIGINAL gate is left, because both events carry the same `createdAt`.
    vi.advanceTimersByTime(100);
    expect(row('op-1')?.displayed).toBe(true);
  });

  it('replaces the info wholesale on every update', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);
    applyOperationEvent(
      event('operation:updated', anOperation({ progress: 75, progressDescription: '7,500 docs' })),
      T0 + 600
    );

    expect(row('op-1')?.info.progress).toBe(75);
    expect(row('op-1')?.info.progressDescription).toBe('7,500 docs');
    // The client-side bookkeeping survives the replacement.
    expect(row('op-1')?.firstSeenAt).toBe(T0);
  });
});

describe('operationsFeed — removal', () => {
  it('drops a displayed row when the registry evicts it', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);

    applyOperationEvent(removed('op-1'), T0 + 6000);

    expect(operationsMap.value.size).toBe(0);
  });

  it('drops a row still inside its gate, and cancels that gate', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    applyOperationEvent(removed('op-1'), T0 + 100);

    expect(operationsMap.value.size).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(operationsMap.value.size).toBe(0);
  });

  it('ignores an id it never tracked', () => {
    applyOperationEvent(removed('never-seen'), T0);

    expect(operationsMap.value.size).toBe(0);
  });
});

describe('operationsFeed — poll reconciliation', () => {
  it('displays a newly discovered row that has already run past the gate', () => {
    // 4s old by the server's own stamp. (This is also the stream-is-down path: with no SSE,
    // every row arrives here.)
    reconcileOperations([anOperation()], T0 + 4000);

    expect(row('op-1')?.displayed).toBe(true);
    expect(row('op-1')?.seenInPoll).toBe(true);
  });

  it('gates a newly discovered row that has only just started', () => {
    // The poll must not display whatever it discovers on the grounds that its answer is older than
    // the request that produced it: that round trip is milliseconds. With the stream down, a query
    // registered just before the snapshot would flash in and straight back out, which is what the
    // gate exists to prevent.
    reconcileOperations([anOperation()], T0 + 100);

    expect(row('op-1')?.displayed).toBe(false);
    vi.advanceTimersByTime(399);
    expect(row('op-1')?.displayed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(row('op-1')?.displayed).toBe(true);
  });

  it('ignores a snapshot that still calls a settled row running', () => {
    // The 5s poll's request was issued just before the operation settled, so its response lands
    // after the `settled` push. Applying it would resurrect the row, and the popover would re-offer
    // a Cancel that the registry refuses.
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);
    applyOperationEvent(event('operation:settled', anOperation({ status: 'completed' })), T0 + 600);

    reconcileOperations([anOperation({ status: 'running' })], T0 + 700);

    expect(row('op-1')?.info.status).toBe('completed');
  });

  it('accepts a genuinely new run under a reused id', () => {
    // `connect:<connectionId>` is deterministic, so a second attempt reuses the id. Its
    // newer `createdAt` is what separates it from the stale snapshot above.
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);
    applyOperationEvent(event('operation:settled', anOperation({ status: 'failed' })), T0 + 600);

    const retry = anOperation({ status: 'running', createdAt: new Date(T0 + 900).toISOString() });
    reconcileOperations([retry], T0 + 1000);

    expect(row('op-1')?.info.status).toBe('running');
  });

  it('skips a settled row it has never displayed', () => {
    // A whole operation that lived and died between two polls. Showing its verdict alone
    // is precisely the flicker the gate exists to prevent.
    reconcileOperations([anOperation({ status: 'completed', progress: 100 })], T0 + 4000);

    expect(operationsMap.value.size).toBe(0);
  });

  it('keeps the gate of a row the stream reported first', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    reconcileOperations([anOperation()], T0 + 100);

    // The poll confirms the row exists; it says nothing about how long it has RUN, which
    // is what the gate measures.
    expect(row('op-1')?.displayed).toBe(false);
    expect(row('op-1')?.seenInPoll).toBe(true);
    vi.advanceTimersByTime(500);
    expect(row('op-1')?.displayed).toBe(true);
  });

  it('drops a still-gated row that settled between polls', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    reconcileOperations([anOperation({ status: 'cancelled' })], T0 + 200);

    expect(operationsMap.value.size).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(operationsMap.value.size).toBe(0);
  });

  it('carries the poll verdict onto a displayed row', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);

    reconcileOperations([anOperation({ status: 'completed', progress: 100 })], T0 + 5000);

    expect(row('op-1')?.info.status).toBe('completed');
    expect(row('op-1')?.displayed).toBe(true);
  });
});

describe('operationsFeed — watched operations', () => {
  // The no-flicker rule is right for the footer and fatal for a progress modal: a `longTask`
  // handle waiting on a small export that finishes inside the gate would see its row vanish
  // rather than settle, end the run with no status, and never call `onClose`.

  it('keeps a watched row that settles inside the gate, without displaying it', () => {
    watchOperation('op-1');
    applyOperationEvent(event('operation:started', anOperation()), T0);
    applyOperationEvent(
      event('operation:settled', anOperation({ status: 'completed', progress: 100 })),
      T0 + 200
    );

    expect(row('op-1')?.info.status).toBe('completed');
    // Kept for its waiter, never for the footer: a verdict for a row the user never saw running is
    // the flash the gate exists to prevent.
    expect(displayedIds()).toEqual([]);
    // And the gate timer went with the settle, so nothing displays it later either.
    vi.advanceTimersByTime(1000);
    expect(displayedIds()).toEqual([]);
  });

  it('keeps a watched settled row the poll is the first to report', () => {
    // Same case with the stream down: the whole operation happened between two polls.
    watchOperation('op-1');
    reconcileOperations([anOperation({ status: 'failed', progressDescription: 'boom' })], T0 + 200);

    expect(row('op-1')?.info.status).toBe('failed');
    expect(displayedIds()).toEqual([]);
  });

  it('drops the row again once nobody is waiting on it', () => {
    watchOperation('op-1');
    unwatchOperation('op-1');
    applyOperationEvent(event('operation:started', anOperation()), T0);
    applyOperationEvent(event('operation:settled', anOperation({ status: 'completed' })), T0 + 200);

    expect(operationsMap.value.size).toBe(0);
  });
});

describe('operationsFeed — the sweep', () => {
  it('removes a settled row the poll no longer lists', () => {
    applyOperationEvent(event('operation:started', anOperation()), T0);
    vi.advanceTimersByTime(500);
    applyOperationEvent(event('operation:settled', anOperation({ status: 'completed' })), T0 + 600);
    expect(displayedIds()).toEqual(['op-1']);

    reconcileOperations([], T0 + 7000);

    expect(operationsMap.value.size).toBe(0);
  });

  it('removes a running row that a poll has seen and no longer lists', () => {
    reconcileOperations([anOperation()], T0 + 1000);
    expect(displayedIds()).toEqual(['op-1']);

    // Seen once, gone now: that is the registry dropping it, not a race.
    reconcileOperations([], T0 + 6000);

    expect(operationsMap.value.size).toBe(0);
  });

  it('grants a never-polled running row 5s of grace before sweeping it', () => {
    // The enqueue race: `longTask.start()` mints the id and the sidecar registers it a
    // moment later, so a poll that lands in between legitimately omits the row.
    applyOperationEvent(event('operation:started', anOperation()), T0);

    reconcileOperations([], T0 + 5000);
    expect(operationsMap.value.has('op-1')).toBe(true);

    reconcileOperations([], T0 + 5001);
    expect(operationsMap.value.has('op-1')).toBe(false);
  });

  it('leaves rows the poll still lists alone', () => {
    reconcileOperations([anOperation({ id: 'a' }), anOperation({ id: 'b' })], T0 + 1000);
    reconcileOperations([anOperation({ id: 'a' })], T0 + 6000);

    expect(displayedIds()).toEqual(['a']);
  });
});

describe('operationsFeed — resetOperationsFeed', () => {
  it('empties the map and disarms every pending gate', () => {
    applyOperationEvent(event('operation:started', anOperation({ id: 'a' })), T0);
    applyOperationEvent(event('operation:started', anOperation({ id: 'b' })), T0);

    resetOperationsFeed();
    expect(operationsMap.value.size).toBe(0);

    // The gates were armed and are now inert. This assertion makes the `afterEach` above a real
    // isolation guarantee rather than a hopeful one.
    vi.advanceTimersByTime(1000);
    expect(operationsMap.value.size).toBe(0);
  });
});
