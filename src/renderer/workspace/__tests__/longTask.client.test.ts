/**
 * Tests for the long-task composable, the gate all seven `data-transfer/` modals sit behind, so
 * its edge cases are pinned once here rather than seven times in modal tests.
 *
 * The two that matter: an operation missing from the feed means "not registered yet" the first
 * time and "finished and swept" after it has been seen, and only the second ends the run.
 *
 * ## Driving it
 *
 * The handle reads `data/operationsFeed.ts`, so a test drives it the way the sidecar does:
 * `applyOperationEvent(...)`, exactly the call `serverPush.controller` makes on an SSE push. Two
 * consequences worth knowing:
 *
 * 1. **`push()` is synchronous.** The feed is a signal, so the handle's computed and its
 *    terminal-status effect see the change without a timer.
 * 2. **The fixtures are deliberately OLD** (`createdAt` at the epoch, `deps.now()` at
 *    `NOW`), so every row is past the feed's 500ms display gate on arrival. A row that
 *    settles before it was ever displayed is dropped silently, which is correct for the footer
 *    and not what any of these cases is about.
 *
 * The gated poll subscription is real, and `poll()` exercises it: the handle pipes each snapshot
 * into the feed, which is the degraded path when the stream is down and the only path in a
 * detached window. 5000ms is right there, and not by coincidence: the cadence is adaptive
 * (`queries/operations.ts`), and `start()` increments `activeLongTaskRuns` *before* binding the
 * subscription, so the run's very first gap is already the active one.
 */
import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  applyOperationEvent,
  type OperationLifecycleEvent,
  resetOperationsFeed
} from '@renderer/data/operationsFeed';
import { type LongTaskOptions, longTask } from '@renderer/workspace/longTask';
import { activeLongTaskRuns } from '@renderer/workspace/longTaskRuns';
import type { OperationInfo } from '@shared/operations';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The clock every `now` in this file reports; fixtures are stamped at the epoch. */
const NOW = 10_000;

const anOperation = (id: string, over: Partial<OperationInfo> = {}): OperationInfo => ({
  id,
  kind: 'export',
  status: 'running',
  progress: 0,
  title: 'Export orders',
  progressDescription: 'working',
  createdAt: new Date(0).toISOString(),
  connectionId: 'c1',
  cancellable: true,
  ...over
});

/** What `serverPush.controller` does with an `operation:*` push. */
const push = (
  type: 'operation:started' | 'operation:updated' | 'operation:settled',
  operation: OperationInfo
) => applyOperationEvent({ type, payload: { operation } } as OperationLifecycleEvent, NOW);

/** The registry's linger window fired. */
const drop = (operationId: string) =>
  applyOperationEvent({ type: 'operation:removed', payload: { operationId } }, NOW);

/** A controller that exists only to host the composable. */
const hostController = (options: LongTaskOptions) =>
  defineController((ctx) => longTask(ctx, options));

function makeDeps(operations: () => OperationInfo[]) {
  const cancelled: unknown[] = [];
  const deps = {
    trpc: {
      operations: {
        listOperations: { query: async () => operations() },
        cancelTask: {
          mutate: async (input: unknown) => {
            cancelled.push(input);
            return { stopped: true };
          }
        }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    diagnostics: {} as never,
    clipboard: {} as never,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW
  } as unknown as Record<string, unknown>;
  return { deps, cancelled };
}

/** Let the in-flight fetch resolve without advancing to the next poll. */
const settle = () => vi.advanceTimersByTimeAsync(0);
/** One poll tick: fires the 5000ms reconciliation interval and lets its fetch resolve. */
const poll = () => vi.advanceTimersByTimeAsync(5000);

describe('longTask', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    // The feed is module state with module-owned gate timers — a row (or a pending gate)
    // left behind would be visible to the next case's handle.
    resetOperationsFeed();
    // Applies to every case above and below: however a run ended — terminal status,
    // swept from the feed, `reset()`, `dispose()` mid-run — the shared counter must be
    // back to zero. A leak pins the app-wide poll at its active cadence; a double-decrement
    // makes it negative and would then *hide* a real run. Both are caught here.
    expect(activeLongTaskRuns.value).toBe(0);
  });

  it('is idle until started', () => {
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({}), { deps: deps as never, props: undefined });
    expect(c.api.isRunning.value).toBe(false);
    expect(c.api.progress.value).toBe(null);
    expect(c.api.operationId.value).toBe(null);
    c.dispose();
  });

  it('start() seeds progress and hands back an operation id', () => {
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({}), { deps: deps as never, props: undefined });

    const id = c.api.start('Starting export…');

    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(0);
    expect(c.api.operationId.value).toBe(id);
    expect(c.api.isRunning.value).toBe(true);
    expect(c.api.progress.value).toEqual({ progress: 0, description: 'Starting export…' });
    c.dispose();
  });

  it('server progress supersedes the seed as soon as the push lands', async () => {
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({}), { deps: deps as never, props: undefined });

    // The seed is what the user sees until the sidecar says otherwise.
    const id = c.api.start('Starting…');
    await settle();
    expect(c.api.progress.value).toEqual({ progress: 0, description: 'Starting…' });

    // No timer advance: the push is the channel, not the poll.
    push('operation:updated', anOperation(id, { progress: 42, progressDescription: '4,200 docs' }));

    expect(c.api.progress.value).toEqual({ progress: 42, description: '4,200 docs' });
    expect(c.api.isRunning.value).toBe(true);
    c.dispose();
  });

  it('reads an indeterminate operation as 0%, keeping its own progress a number', async () => {
    // `LongTaskProgress.progress` stays a `number` for the seven modals reading it, so the
    // `?? 0` guard is what keeps `progress: null` off the wire from widening their type.
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({}), { deps: deps as never, props: undefined });

    const id = c.api.start();
    await settle();
    const running = anOperation(id, { progress: null, progressDescription: 'Running…' });
    push('operation:updated', running);

    expect(c.api.progress.value).toEqual({ progress: 0, description: 'Running…' });
    c.dispose();
  });

  it('an operation missing from the feed is treated as not-yet-registered', async () => {
    // The client mints the id before the sidecar registers it, and that must not look like
    // completion.
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose }), {
      deps: deps as never,
      props: undefined
    });

    c.api.start('Starting…');
    await settle();
    await poll();

    expect(c.api.isRunning.value).toBe(true);
    expect(c.api.progress.value).toEqual({ progress: 0, description: 'Starting…' });
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });

  it('an operation that vanishes after being seen ends the run WITHOUT closing', async () => {
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(
      hostController({ onClose, closeOn: ['completed', 'failed', 'cancelled'] }),
      { deps: deps as never, props: undefined }
    );

    const id = c.api.start();
    push('operation:started', anOperation(id, { progress: 10 }));
    expect(c.api.isRunning.value).toBe(true);
    expect(c.api.progress.value).toEqual({ progress: 10, description: 'working' });

    // The registry evicted it without ever reporting a verdict — a stream that dropped the
    // `settled` push, or a sidecar restart.
    drop(id);

    expect(c.api.isRunning.value).toBe(false);
    expect(c.api.progress.value).toBe(null);
    expect(c.api.operationId.value).toBe(null);
    // Swept from the feed is not a terminal status, so nothing closes.
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });

  it('closes a run whose operation settles inside the feed display gate', async () => {
    // The small-export case, and the reason `longTask()` watches its id: registered and finished
    // inside 500ms, so the row never becomes `displayed` and the footer never shows it. Dropping it
    // on the spot would reach `finish()` through the "vanished" branch with no status, and the
    // modal would sit open forever.
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose, closeOn: ['completed'] }), {
      deps: deps as never,
      props: undefined
    });

    const id = c.api.start();
    // Fresh, unlike the fixtures above: stamped now, so it is inside the gate.
    const fresh = { createdAt: new Date(NOW).toISOString() };
    push('operation:started', anOperation(id, fresh));
    push('operation:settled', anOperation(id, { ...fresh, status: 'completed', progress: 100 }));

    expect(c.api.isRunning.value).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(onClose).toHaveBeenCalledOnce();
    c.dispose();
  });

  /**
   * THE DEFAULT IS EVERY TERMINAL STATUS, `unknown` included.
   *
   * A default of `['completed']`, or a `['completed', 'failed']` that leaves `cancelled` out, would
   * not leave the modal open, it would cause a SILENT REVERT: `finish()` clears `seed` and
   * `operationId`, so `progress` goes null, the progress block unmounts and the footer flips back
   * to its start label with nothing said. Pressing Cancel would look like the form had reset
   * itself.
   */
  it.each(['completed', 'failed', 'cancelled', 'unknown'] as const)(
    'closes on %s with no closeOn passed at all',
    async (status) => {
      const onClose = vi.fn();
      const { deps } = makeDeps(() => []);
      const c = createTestController(hostController({ onClose }), {
        deps: deps as never,
        props: undefined
      });

      const id = c.api.start();
      const fresh = { createdAt: new Date(NOW).toISOString() };
      push('operation:started', anOperation(id, fresh));
      push('operation:settled', anOperation(id, { ...fresh, status, progress: 100 }));

      expect(c.api.isRunning.value).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(onClose).toHaveBeenCalledOnce();
      c.dispose();
    }
  );

  it('closes 500ms after a terminal status in closeOn', async () => {
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose, closeOn: ['completed'] }), {
      deps: deps as never,
      props: undefined
    });

    const id = c.api.start();
    push('operation:started', anOperation(id));
    push('operation:settled', anOperation(id, { progress: 100, status: 'completed' }));

    expect(c.api.isRunning.value).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(499);
    expect(onClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('does not close on a terminal status outside closeOn', async () => {
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose, closeOn: ['completed'] }), {
      deps: deps as never,
      props: undefined
    });

    const id = c.api.start();
    push('operation:started', anOperation(id));
    push('operation:settled', anOperation(id, { progress: 30, status: 'failed' }));

    // The run still ends — only the closing is conditional.
    expect(c.api.isRunning.value).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });

  /**
   * A NARROWED `closeOn` still narrows. The default closes on every terminal status, because
   * `finish()` clears the progress state on any of them, and a modal left open would show a form it
   * had already acted on, with the cancel unacknowledged.
   *
   * What is pinned here is that an explicit list is still honoured, for a modal that one day has
   * something left to show after the task ends. None do today.
   */
  it('honours a narrowed closeOn, so cancelling leaves the modal open', async () => {
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose, closeOn: ['completed'] }), {
      deps: deps as never,
      props: undefined
    });

    const id = c.api.start();
    push('operation:started', anOperation(id));
    push('operation:settled', anOperation(id, { progress: 50, status: 'cancelled' }));

    expect(c.api.isRunning.value).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });

  it('ignores operations belonging to somebody else', async () => {
    // The feed is app-wide (every query, connect and stats read passes through it), so a handle
    // that keyed off "the feed changed" rather than off its own id would end its run on a
    // stranger's completion.
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(
      hostController({ onClose, closeOn: ['completed', 'failed', 'cancelled'] }),
      { deps: deps as never, props: undefined }
    );

    c.api.start('mine');
    push('operation:started', anOperation('someone-else'));
    push('operation:settled', anOperation('someone-else', { progress: 100, status: 'completed' }));

    expect(c.api.isRunning.value).toBe(true);
    expect(c.api.progress.value).toEqual({ progress: 0, description: 'mine' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });

  it('cancel() sends the running operation id, and is a no-op when idle', () => {
    const { deps, cancelled } = makeDeps(() => []);
    const c = createTestController(hostController({}), { deps: deps as never, props: undefined });

    c.api.cancel();
    expect(cancelled).toEqual([]);

    const id = c.api.start();
    c.api.cancel();
    expect(cancelled).toEqual([{ operationId: id }]);
    c.dispose();
  });

  /**
   * Closing the modal does NOT stop the task, and that is the point of the feature.
   *
   * An export or an import is minutes of work that survives the dialog it was started from: the
   * sidecar owns the run, the footer's operations panel shows it and can cancel it, and the modal
   * is only a way to watch. Cancelling on dispose would make closing the window — or a StrictMode
   * remount — silently destroy work the user never asked to stop, so `ctx.onDispose` releases the
   * poll subscription and the feed watch and nothing else.
   *
   * Pinned here rather than in seven modal tests because dispose is the shared path: every
   * `data-transfer/` modal, plus the schema-analysis modal, closes through it.
   */
  it('disposing mid-run leaves the task running', () => {
    const { deps, cancelled } = makeDeps(() => []);
    const c = createTestController(hostController({}), { deps: deps as never, props: undefined });

    c.api.start();
    c.dispose();

    expect(cancelled).toEqual([]);
  });

  it('reset() abandons tracking without closing', async () => {
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose }), {
      deps: deps as never,
      props: undefined
    });

    c.api.start();
    c.api.reset();

    expect(c.api.isRunning.value).toBe(false);
    expect(c.api.operationId.value).toBe(null);
    expect(c.api.progress.value).toBe(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).not.toHaveBeenCalled();
    c.dispose();
  });

  it('disposal cancels a pending close so onClose never fires afterwards', async () => {
    const onClose = vi.fn();
    const { deps } = makeDeps(() => []);
    const c = createTestController(hostController({ onClose, closeOn: ['completed'] }), {
      deps: deps as never,
      props: undefined
    });

    const id = c.api.start();
    push('operation:started', anOperation(id));
    push('operation:settled', anOperation(id, { progress: 100, status: 'completed' }));

    c.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onClose).not.toHaveBeenCalled();
  });

  /**
   * The poll is not how progress arrives, but it is still the handle's own subscription, and the
   * handle is what pipes it into the feed. That path is what keeps a modal working with the SSE
   * stream down, and it is the feed's ONLY poll subscriber in a detached window (which has no
   * Footer).
   */
  describe('the poll fallback', () => {
    it('completes a run from the poll alone, with no push at all', async () => {
      const onClose = vi.fn();
      let operations: OperationInfo[] = [];
      const { deps } = makeDeps(() => operations);
      const c = createTestController(hostController({ onClose, closeOn: ['completed'] }), {
        deps: deps as never,
        props: undefined
      });

      const id = c.api.start();
      operations = [anOperation(id, { progress: 40 })];
      await poll();

      expect(c.api.progress.value).toEqual({ progress: 40, description: 'working' });

      // The verdict lands on a row the poll has already shown, so it is kept rather than
      // dropped as a never-displayed settle.
      operations = [anOperation(id, { progress: 100, status: 'completed' })];
      await poll();

      expect(c.api.isRunning.value).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(onClose).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('closes on a verdict the feed never showed', async () => {
      // A fast failure — an import that dies on its first batch. Its first observation is
      // already terminal, so the feed skips it entirely (showing a verdict for something
      // the user never saw start IS the flicker the gate exists to prevent). The modal is
      // waiting on exactly that verdict, which is why the handle reads the raw snapshot
      // underneath the feed: without the fallback the dialog sits on a stuck bar.
      const onClose = vi.fn();
      let operations: OperationInfo[] = [];
      const { deps } = makeDeps(() => operations);
      const c = createTestController(hostController({ onClose, closeOn: ['failed'] }), {
        deps: deps as never,
        props: undefined
      });

      const id = c.api.start();
      operations = [anOperation(id, { status: 'failed', progressDescription: 'disk full' })];
      await poll();

      expect(c.api.isRunning.value).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(onClose).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('ends the run when the poll sweeps an operation it had reported', async () => {
      let operations: OperationInfo[] = [];
      const { deps } = makeDeps(() => operations);
      const c = createTestController(hostController({}), {
        deps: deps as never,
        props: undefined
      });

      const id = c.api.start();
      operations = [anOperation(id, { progress: 10 })];
      await poll();
      expect(c.api.isRunning.value).toBe(true);

      operations = [];
      await poll();

      expect(c.api.isRunning.value).toBe(false);
      c.dispose();
    });
  });

  /**
   * The counter the shared poll's cadence reads (`queries/operations.ts`). What it
   * reports is "somebody is locally awaiting an operation", which is deliberately *not*
   * the same as "the server has one": the gap between the two is the window this whole
   * mechanism exists for. So the count has to be exactly as long-lived as the run, on
   * every path a run can end.
   */
  describe('activeLongTaskRuns', () => {
    function build(options: LongTaskOptions = {}, operations: () => OperationInfo[] = () => []) {
      const { deps } = makeDeps(operations);
      return createTestController(hostController(options), {
        deps: deps as never,
        props: undefined
      });
    }

    it('counts a live handle from start() and drops it on a terminal status', () => {
      const c = build();
      expect(activeLongTaskRuns.value).toBe(0);

      const id = c.api.start();
      expect(activeLongTaskRuns.value).toBe(1);

      push('operation:started', anOperation(id));
      push('operation:settled', anOperation(id, { progress: 100, status: 'completed' }));

      expect(activeLongTaskRuns.value).toBe(0);
      c.dispose();
    });

    it('drops the count when the operation is swept from the feed after being seen', async () => {
      let operations: OperationInfo[] = [];
      const c = build({}, () => operations);

      const id = c.api.start();
      operations = [anOperation(id, { progress: 10 })];
      await poll();
      expect(activeLongTaskRuns.value).toBe(1);

      operations = [];
      await poll();

      expect(activeLongTaskRuns.value).toBe(0);
      c.dispose();
    });

    it('drops the count on reset()', () => {
      const c = build();

      c.api.start();
      c.api.reset();

      expect(activeLongTaskRuns.value).toBe(0);
      c.dispose();
    });

    it('drops the count when the controller is disposed mid-run', () => {
      // The modal-closed path, and the one a controller cannot see coming: nothing in
      // the run itself ends it, so `ctx.onDispose` is the only place it can be released.
      const c = build();

      c.api.start();
      expect(activeLongTaskRuns.value).toBe(1);

      c.dispose();

      expect(activeLongTaskRuns.value).toBe(0);
    });

    it('counts a handle once even if start() is called again mid-run', () => {
      // A second `start()` replaces the operation id rather than adding a run, so it
      // must not add a slot either — otherwise the count never reaches zero again.
      const c = build();

      c.api.start();
      c.api.start();

      expect(activeLongTaskRuns.value).toBe(1);
      c.dispose();
      expect(activeLongTaskRuns.value).toBe(0);
    });

    it('does not go negative when a finished run is then reset and disposed', () => {
      // `finish()` → `reset()` → `dispose()` all release, and only the first of them may
      // count. A negative total would read as "nothing running" for the *next* run too.
      const c = build();

      const id = c.api.start();
      push('operation:started', anOperation(id));
      push('operation:settled', anOperation(id, { progress: 100, status: 'completed' }));
      c.api.reset();
      c.dispose();

      expect(activeLongTaskRuns.value).toBe(0);
    });

    it('counts each live handle separately', () => {
      // Two modals can await two operations at once; the poll should stay fast until the
      // last one is done, so the count is a count and not a boolean.
      const a = build();
      const b = build();

      a.api.start();
      b.api.start();
      expect(activeLongTaskRuns.value).toBe(2);

      a.api.reset();
      expect(activeLongTaskRuns.value).toBe(1);

      b.dispose();
      expect(activeLongTaskRuns.value).toBe(0);
      a.dispose();
    });
  });
});
