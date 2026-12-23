/**
 * Tests for the `currentOperations()` composable — the Footer's panel, which reads the
 * merged feed (`data/operationsFeed.ts`) and owns the reconciliation poll.
 *
 * ## Driving it
 *
 * Two channels, and both are real here:
 *
 * 1. **The poll.** The subscription has no `enabled` gate, so the first fetch is issued
 *    synchronously during *construction* — a fake list has to be in place before
 *    `setup()`, not after it, and `settle()` is what lets that first fetch resolve. Rows
 *    discovered this way go through the same 500ms gate the stream does, which is why
 *    `deps.now()` is a second past the fixtures' `createdAt`.
 * 2. **The SSE feed.** `applyOperationEvent` is called directly, exactly as
 *    `serverPush.controller` does, which is the only way to exercise the 500ms gate from
 *    here — a row the stream reports is invisible until it has run that long.
 *
 * ## Why the cadence is asserted here
 *
 * It is adaptive — 30000ms idle, 5000ms while anything is in flight — and this is the
 * only place it is observable, so `the poll` block below pins all three states plus the
 * way back. The case that matters most is the third: a **locally-awaited run the server
 * has not reported yet**. A cadence chosen from the polled list alone passes every other
 * test in this file and fails that one.
 */
import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  applyOperationEvent,
  type OperationLifecycleEvent,
  resetOperationsFeed
} from '@renderer/data/operationsFeed';
import { currentOperations } from '@renderer/features/footer/components/currentOperations/currentOperations.controller';
import { longTask } from '@renderer/workspace/longTask';
import { activeLongTaskRuns } from '@renderer/workspace/longTaskRuns';
import type { OperationInfo } from '@shared/operations';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

const hostController = defineController((ctx) => currentOperations(ctx));

/** The instant every fixture is stamped at. */
const T0 = Date.parse('2026-08-15T12:00:00.000Z');
/**
 * What `deps.now()` reports: a second after the fixtures were created, so a row the POLL reports
 * has already run past the 500ms gate. The gate applies to both channels.
 */
const NOW = T0 + 1000;

const anOperation = (over: Partial<OperationInfo> = {}): OperationInfo => ({
  id: '1',
  kind: 'export',
  status: 'running',
  progress: 50,
  title: 'Export orders',
  progressDescription: 'Writing rows…',
  createdAt: new Date(T0).toISOString(),
  connectionId: 'c1',
  cancellable: true,
  ...over
});

const started = (operation: OperationInfo): OperationLifecycleEvent => ({
  type: 'operation:started',
  payload: { operation }
});

interface SetupOptions {
  operations?: OperationInfo[];
  connections?: { id: string; name: string }[];
  /** Replaces the default resolve-immediately cancel, for ordering tests. */
  cancel?: (input: { operationId: string }) => Promise<unknown>;
  /** The open tabs of the shell; none when absent. */
  openTabs?: string[];
}

function setup(opts: SetupOptions = {}) {
  let operations = opts.operations ?? [];
  let fetches = 0;
  const cancelled: Array<{ operationId: string }> = [];
  const activated: string[] = [];

  const deps = {
    trpc: {
      operations: {
        listOperations: {
          query: async () => {
            fetches += 1;
            return operations;
          }
        },
        cancelTask: {
          mutate: async (input: { operationId: string }) => {
            cancelled.push(input);
            if (opts.cancel) return await opts.cancel(input);
            return { stopped: true };
          }
        }
      },
      providerProfiles: fakeProfileRoutes(() => opts.connections ?? []),
      workspace: {
        getShell: {
          query: async () => ({
            panels: {},
            activePanelId: 'p1',
            tabMeta: Object.fromEntries(
              (opts.openTabs ?? []).map((id) => [id, { type: 'database-map' }])
            )
          })
        }
      },
      tab: { activate: { mutate: async (input: { id: string }) => activated.push(input.id) } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW
  } as unknown as Record<string, unknown>;

  const c = createTestController(hostController, { deps: deps as never, props: undefined });

  return {
    c,
    cancelled,
    activated,
    toast: deps['toast'] as { success: Mock; error: Mock; info: Mock; warning: Mock },
    fetchCount: () => fetches,
    setOperations: (next: OperationInfo[]) => {
      operations = next;
    }
  };
}

/** The two gaps the thunk in `data/queries/operations.ts` chooses between. */
const IDLE_MS = 30000;
const ACTIVE_MS = 5000;

/** Let the in-flight fetch resolve without advancing to the next poll. */
const settle = () => vi.advanceTimersByTimeAsync(0);
/**
 * Advance far enough to cross at least one tick on *either* cadence, so the list has
 * caught up. The tests below this helper care that the data arrived, not how many ticks
 * it took; the cadence itself is pinned by fetch count in `the poll`.
 */
const catchUp = () => vi.advanceTimersByTimeAsync(IDLE_MS);

/**
 * A real `longTask()` run in its own controller — what the `data-transfer/` modals and
 * `SchemaModal` do. Its root (and therefore its cache) is separate; the only thing it
 * shares with the controller under test is the module-level `activeLongTaskRuns`, which
 * is the point.
 */
function startLocalRun() {
  const deps = {
    trpc: {
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: { mutate: async () => ({ stopped: true }) }
      }
    },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW
  } as unknown as Record<string, unknown>;

  const run = createTestController(
    defineController((ctx) => longTask(ctx)),
    { deps: deps as never, props: undefined }
  );
  run.api.start();
  return run;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  // The feed is module state with module-owned gate timers; without this a row (or a
  // pending 500ms gate) leaks into the next case.
  resetOperationsFeed();
  // Every run started here must have been released; a leak would silently pin the shared
  // poll at its active cadence for the rest of the file.
  expect(activeLongTaskRuns.value).toBe(0);
});

describe('currentOperations — initial state', () => {
  it('is empty before the first poll returns', () => {
    const { c } = setup({ operations: [anOperation()] });

    // The fetch is in flight, so the feed is still empty — and the indicator is hidden
    // rather than showing a zero-length list.
    expect(c.api.operations.value).toEqual([]);
    expect(c.api.runningCount.value).toBe(0);
    expect(c.api.overallProgress.value).toBe(null);
    expect(c.api.isExpanded.value).toBe(false);

    c.dispose();
  });

  it('reports what the poll returned, oldest first', async () => {
    const { c } = setup({
      operations: [
        anOperation({ id: 'b', createdAt: new Date(T0 + 500).toISOString() }),
        anOperation({ id: 'a' })
      ]
    });
    await settle();

    expect(c.api.operations.value.map((op) => op.id)).toEqual(['a', 'b']);
    expect(c.api.runningCount.value).toBe(2);

    c.dispose();
  });

  it('counts only the RUNNING rows', async () => {
    // A settled operation lingers so the UI can show its verdict, and the row list still
    // carries it — it is the count that has to say what it means.
    const { c } = setup({ operations: [anOperation({ id: 'a' })] });
    await settle();

    // Settled rows only reach the list through a row that was displayed first, which is
    // what the feed's no-flicker rule means in practice.
    const settled = anOperation({ id: 'a', status: 'completed' });
    applyOperationEvent({ type: 'operation:settled', payload: { operation: settled } }, NOW);

    expect(c.api.operations.value).toHaveLength(1);
    expect(c.api.runningCount.value).toBe(0);

    c.dispose();
  });

  it('hides an operation the stream reports until it has run 500ms', async () => {
    const { c } = setup();
    await settle();

    // `createdAt` is the clock the gate reads, so this row is stamped NOW — brand new,
    // unlike the fixtures the poll serves.
    applyOperationEvent(
      started(anOperation({ id: 'fast', createdAt: new Date(NOW).toISOString() })),
      NOW
    );
    expect(c.api.operations.value).toEqual([]);

    await vi.advanceTimersByTimeAsync(500);
    expect(c.api.operations.value.map((op) => op.id)).toEqual(['fast']);

    c.dispose();
  });
});

describe('currentOperations — the row shape', () => {
  it('resolves the connection name, falling back to the raw id', async () => {
    const { c } = setup({
      operations: [
        anOperation({ id: 'a', connectionId: 'c1' }),
        anOperation({ id: 'b', connectionId: 'gone' }),
        // `testConnection` rows carry no connection at all — the micro-label has to cope.
        anOperation({ id: 'c', kind: 'testConnection', connectionId: undefined })
      ],
      connections: [{ id: 'c1', name: 'localhost-dev' }]
    });
    await settle();
    await catchUp();

    const byId = new Map(c.api.operations.value.map((op) => [op.id, op]));
    expect(byId.get('a')?.connectionName).toBe('localhost-dev');
    expect(byId.get('b')?.connectionName).toBe('gone');
    expect(byId.get('c')?.connectionName).toBeUndefined();

    c.dispose();
  });

  it('passes the kind, cancellability and indeterminate progress through untouched', async () => {
    const { c } = setup({
      operations: [anOperation({ kind: 'query', progress: null, cancellable: false })]
    });
    await settle();

    const row = c.api.operations.value[0];
    expect(row?.kind).toBe('query');
    expect(row?.progress).toBe(null);
    expect(row?.cancellable).toBe(false);

    c.dispose();
  });
});

describe('currentOperations — overallProgress', () => {
  it('averages the determinate rows in flight', async () => {
    const { c } = setup({
      operations: [anOperation({ id: '1', progress: 50 }), anOperation({ id: '2', progress: 100 })]
    });
    await settle();

    expect(c.api.overallProgress.value).toBe(75);

    c.dispose();
  });

  it('is null with no operations, not NaN and not 0', async () => {
    // The guard the view leans on: `null` switches the trigger bar to its indeterminate animation,
    // and it is distinguishable from a genuine 0%.
    const { c } = setup({ operations: [] });
    await settle();

    expect(c.api.overallProgress.value).toBe(null);

    c.dispose();
  });

  it('excludes indeterminate rows, and is null when that is all there is', async () => {
    const { c } = setup({
      operations: [anOperation({ id: 'a', progress: null }), anOperation({ id: 'b', progress: 40 })]
    });
    await settle();
    expect(c.api.overallProgress.value).toBe(40);

    const only = setup({ operations: [anOperation({ id: 'x', progress: null })] });
    await settle();
    expect(only.c.api.overallProgress.value).toBe(null);

    only.c.dispose();
    c.dispose();
  });

  it('follows the poll', async () => {
    const { c, setOperations } = setup({ operations: [anOperation({ progress: 20 })] });
    await settle();
    expect(c.api.overallProgress.value).toBe(20);

    setOperations([anOperation({ progress: 80 })]);
    await catchUp();

    expect(c.api.overallProgress.value).toBe(80);
    c.dispose();
  });
});

describe('currentOperations — the poll', () => {
  it('idles at 30000ms when nothing is running', async () => {
    const { c, fetchCount } = setup();
    await settle();
    expect(fetchCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(fetchCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchCount()).toBe(2);

    // And it stays there — one tick per idle gap, not a burst.
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(fetchCount()).toBe(3);

    c.dispose();
  });

  it('reconciles at 5000ms while the server reports an operation', async () => {
    const { c, fetchCount } = setup({ operations: [anOperation()] });
    await settle();
    expect(fetchCount()).toBe(1);

    // The first gap is resolved at acquire, when the entry has no data yet, so the
    // acceleration lands at the next tick. That warm-up is the whole latency.
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(fetchCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    expect(fetchCount()).toBe(3);
    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    expect(fetchCount()).toBe(4);

    c.dispose();
  });

  it('reconciles at 5000ms for a locally-awaited run the server has not reported yet', async () => {
    // The reason the cadence is not a function of the list alone: between `longTask.start()` and
    // the operation being registered, the server reports nothing. With the stream down this poll is
    // the modal's only completion signal, so a 30s gap there is a modal that looks wedged.
    const { c, fetchCount } = setup({ operations: [] });
    await settle();
    expect(fetchCount()).toBe(1);

    const run = startLocalRun();

    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(fetchCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    expect(fetchCount()).toBe(3);
    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    expect(fetchCount()).toBe(4);

    run.dispose();
    c.dispose();
  });

  it('returns to the idle cadence once the operation and the run are both gone', async () => {
    const { c, fetchCount, setOperations } = setup({ operations: [anOperation()] });
    await settle();
    const run = startLocalRun();

    // Warm up past the acquire-time gap, then confirm we are on the active cadence.
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    const active = fetchCount();

    // Two ticks to decelerate, and that is not an off-by-one: a tick resolves the *next*
    // gap before its own fetch settles, so the first tick after the list drains is still
    // deciding on the previous list.
    setOperations([]);
    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    run.dispose();
    await vi.advanceTimersByTimeAsync(ACTIVE_MS);
    expect(fetchCount()).toBe(active + 2);

    // Idle again: nothing for the next 29999ms, one tick at 30000.
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(fetchCount()).toBe(active + 2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchCount()).toBe(active + 3);

    c.dispose();
  });

  it('stops polling once disposed', async () => {
    // The Footer is rebuilt when `app.view.tsx` flips layout branches; a leaked interval
    // would poll for the life of the window.
    const { c, fetchCount } = setup();
    await settle();
    const before = fetchCount();

    c.dispose();
    await vi.advanceTimersByTimeAsync(60000);

    expect(fetchCount()).toBe(before);
  });
});

describe('currentOperations — the popover', () => {
  it('toggles', () => {
    const { c } = setup();

    c.api.onToggleExpanded();
    expect(c.api.isExpanded.value).toBe(true);

    c.api.onToggleExpanded();
    expect(c.api.isExpanded.value).toBe(false);

    c.dispose();
  });

  it('collapse() closes and is idempotent', () => {
    // What the bridge's click-outside listener calls.
    const { c } = setup();
    c.api.onToggleExpanded();

    c.api.collapse();
    expect(c.api.isExpanded.value).toBe(false);
    c.api.collapse();
    expect(c.api.isExpanded.value).toBe(false);

    c.dispose();
  });

  it('auto-closes when the last operation finishes while it is open', async () => {
    // Also the case that gates the `prevRows = count` write at the end of the effect:
    // without it the latch never leaves 0 and nothing ever auto-closes.
    const { c, setOperations } = setup({ operations: [anOperation()] });
    await settle();
    c.api.onToggleExpanded();
    expect(c.api.isExpanded.value).toBe(true);

    setOperations([]);
    await catchUp();

    expect(c.api.isExpanded.value).toBe(false);
    c.dispose();
  });

  it('does not open itself when the list drains while it is closed', async () => {
    const { c, setOperations } = setup({ operations: [anOperation()] });
    await settle();

    setOperations([]);
    await catchUp();

    expect(c.api.isExpanded.value).toBe(false);
    c.dispose();
  });

  it('can be opened again after the list drained', async () => {
    // The `prevRows > 0` half of the guard. Drop it and the rule becomes "close whenever
    // the list is empty", which closes the popover the instant the user reopens it — the
    // effect re-runs on the `isExpanded` write itself.
    const { c, setOperations } = setup({ operations: [anOperation()] });
    await settle();
    setOperations([]);
    await catchUp();

    c.api.onToggleExpanded();
    expect(c.api.isExpanded.value).toBe(true);

    await catchUp();

    expect(c.api.isExpanded.value).toBe(true);
    c.dispose();
  });

  it('stays open while operations are still running', async () => {
    const { c, setOperations } = setup({
      operations: [anOperation({ id: 'a' }), anOperation({ id: 'b' })]
    });
    await settle();
    c.api.onToggleExpanded();

    setOperations([anOperation({ id: 'a' })]);
    await catchUp();

    expect(c.api.isExpanded.value).toBe(true);
    c.dispose();
  });
});

describe('currentOperations — cancel', () => {
  it('sends the operation id', async () => {
    const { c, cancelled } = setup({ operations: [anOperation({ id: 'op-123' })] });
    await settle();

    await c.api.onCancel('op-123');

    expect(cancelled).toEqual([{ operationId: 'op-123' }]);
    c.dispose();
  });

  it('refreshes the list only after the cancel resolves', async () => {
    // Refetching first would re-read a server that has not stopped the operation yet.
    let release: (() => void) | undefined;
    const { c, fetchCount } = setup({
      operations: [anOperation({ id: 'op-1' })],
      cancel: () => new Promise<unknown>((resolve) => (release = () => resolve({ stopped: true })))
    });
    await settle();
    const before = fetchCount();

    const pending = c.api.onCancel('op-1');
    await settle();
    expect(fetchCount()).toBe(before);

    release?.();
    await pending;

    expect(fetchCount()).toBe(before + 1);
    c.dispose();
  });

  it('reports a failed cancel with a toast instead of an unhandled rejection', async () => {
    // The view calls this from `onClick` without catching, so a rejection would escape and the user
    // would see nothing at all.
    const { c, fetchCount, toast } = setup({
      operations: [anOperation({ id: 'op-1' })],
      cancel: async () => {
        throw new Error('already gone');
      }
    });
    await settle();
    const before = fetchCount();

    await expect(c.api.onCancel('op-1')).resolves.toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith('Failed to cancel operation', {
      detail: 'already gone'
    });
    // No refetch: the await is a sequencing primitive, so a failure skips it.
    expect(fetchCount()).toBe(before);

    c.dispose();
  });

  it('does not fail the cancel when the follow-up read does', async () => {
    // The `.catch` is what keeps a sidecar hiccup on the post-cancel read from reporting a
    // successful cancel as a failure.
    let fetches = 0;
    const deps = {
      trpc: {
        operations: {
          listOperations: {
            query: async () => {
              fetches += 1;
              if (fetches > 1) throw new Error('sidecar hiccup');
              return [anOperation({ id: 'op-1' })];
            }
          },
          cancelTask: { mutate: async () => ({ stopped: true }) }
        },
        providerProfiles: fakeProfileRoutes(() => [])
      },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      now: () => NOW
    } as unknown as Record<string, unknown>;
    const c = createTestController(hostController, { deps: deps as never, props: undefined });
    await settle();

    await expect(c.api.onCancel('op-1')).resolves.toBeUndefined();

    c.dispose();
  });
});

describe('a row opens its tab', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetOperationsFeed();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the tab only while it is open, and a click activates it and closes the popover', async () => {
    const { c, activated } = setup({
      operations: [
        anOperation({ id: 'scan', kind: 'databaseMap', tabId: 'map-1' }),
        anOperation({ id: 'gone', kind: 'databaseMap', tabId: 'closed-tab' }),
        anOperation({ id: 'plain' })
      ],
      openTabs: ['map-1']
    });
    await settle();
    expect(c.api.operations.peek().map((row) => row.tabId)).toEqual([
      'map-1',
      undefined,
      undefined
    ]);
    c.api.onToggleExpanded();
    c.api.openTab('map-1');
    await settle();
    expect(activated).toEqual(['map-1']);
    expect(c.api.isExpanded.peek()).toBe(false);
    c.dispose();
  });
});
