/**
 * `operationLogs:changed`: the first event refreshes the log reads at once, the events of the next
 * second refresh them once more with their IDs merged, and every event goes out on
 * `events.operationLogsChanged` at once.
 */
import { createEmitter, defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  activityChildrenQuery,
  activityCountQuery,
  activityCountsQuery,
  activityDetailQuery,
  activityFacetsQuery,
  activityPageQuery,
  activityStepsQuery
} from '@renderer/data/queries/operationLogs';
import {
  createLogChanges,
  LOG_CHANGES_THROTTLE_MS,
  type LogChanges
} from '@renderer/data/serverPush/serverPush.operationLogs';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

// The spies sit on the query objects, so bind through the query itself.
vi.mock('@renderer/data/queries/rootQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/data/queries/rootQueries')>()),
  bindFor: (_trpc: unknown, query: unknown) => query
}));

const host = defineController((ctx) => ({ changes: createLogChanges(ctx) }));

let spies: {
  page: MockInstance;
  count: MockInstance;
  facets: MockInstance;
  counts: MockInstance;
  detail: MockInstance;
  children: MockInstance;
  allSteps: MockInstance;
};
let steps: MockInstance;

function mount() {
  const operationLogsChanged = createEmitter<{ operationIds: string[] }>();
  const seen: string[][] = [];
  operationLogsChanged.on((event) => seen.push(event.operationIds));
  const c = createTestController(host, {
    deps: { trpc: {}, events: { operationLogsChanged } } as never,
    props: undefined
  });
  return { c, changes: c.api.changes as LogChanges, seen };
}

beforeEach(() => {
  vi.useFakeTimers();
  spies = {
    page: vi.spyOn(activityPageQuery, 'invalidateAll').mockResolvedValue(undefined),
    count: vi.spyOn(activityCountQuery, 'invalidateAll').mockResolvedValue(undefined),
    facets: vi.spyOn(activityFacetsQuery, 'invalidateAll').mockResolvedValue(undefined),
    counts: vi.spyOn(activityCountsQuery, 'invalidateAll').mockResolvedValue(undefined),
    detail: vi.spyOn(activityDetailQuery, 'invalidateAll').mockResolvedValue(undefined),
    children: vi.spyOn(activityChildrenQuery, 'invalidateAll').mockResolvedValue(undefined),
    allSteps: vi.spyOn(activityStepsQuery, 'invalidateAll').mockResolvedValue(undefined)
  };
  steps = vi.spyOn(activityStepsQuery, 'invalidate').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('serverPush.operationLogs — operationLogs:changed', () => {
  it('refreshes every log read on the first event, and the named steps only', () => {
    const { c, changes } = mount();
    changes.changed({ operationIds: ['op-1', 'op-2'] });

    for (const spy of Object.values(spies).filter((s) => s !== spies.allSteps)) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(spies.allSteps).not.toHaveBeenCalled();
    expect(steps.mock.calls).toEqual([['op-1'], ['op-2']]);
    c.dispose();
  });

  it('refreshes once more for the events inside the second, with their IDs merged', async () => {
    const { c, changes } = mount();
    changes.changed({ operationIds: ['op-1'] });
    changes.changed({ operationIds: ['op-2'] });
    changes.changed({ operationIds: ['op-3', 'op-2'] });
    expect(spies.page).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(LOG_CHANGES_THROTTLE_MS);
    expect(spies.page).toHaveBeenCalledTimes(2);
    expect(steps.mock.calls.map(([id]) => id)).toEqual(['op-1', 'op-2', 'op-3']);

    // A quiet second refreshes nothing, and the next event runs at once again.
    await vi.advanceTimersByTimeAsync(LOG_CHANGES_THROTTLE_MS * 3);
    expect(spies.page).toHaveBeenCalledTimes(2);
    changes.changed({ operationIds: ['op-4'] });
    expect(spies.page).toHaveBeenCalledTimes(3);
    c.dispose();
  });

  it('sends every event on to the Logs window at once, not throttled', () => {
    const { c, changes, seen } = mount();
    changes.changed({ operationIds: ['op-1'] });
    changes.changed({ operationIds: ['op-2'] });
    changes.changed({ nonsense: true });
    expect(seen).toEqual([['op-1'], ['op-2'], []]);
    c.dispose();
  });

  it('refreshes every steps read after a reconnect, and tells the Logs window', () => {
    const { c, changes, seen } = mount();
    changes.reconnected();
    // No event is replayed, so a held window marks the change.
    expect(seen).toEqual([[]]);
    expect(spies.page).toHaveBeenCalledTimes(1);
    expect(spies.allSteps).toHaveBeenCalledTimes(1);
    expect(steps).not.toHaveBeenCalled();
    c.dispose();
  });

  it('stops its timer on dispose', async () => {
    const { c, changes } = mount();
    changes.changed({ operationIds: ['op-1'] });
    changes.changed({ operationIds: ['op-2'] });
    c.dispose();
    await vi.advanceTimersByTimeAsync(LOG_CHANGES_THROTTLE_MS * 2);
    expect(spies.page).toHaveBeenCalledTimes(1);
  });
});
