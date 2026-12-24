/**
 * A bridge test for `exportQueryProgressModal`: the layer between the controller's signals and
 * the plain-value controller the view renders.
 *
 * `startExport` is deliberately not on the view contract. `index.tsx` calls it once, behind a ref
 * guard, because StrictMode's construct, dispose, construct would otherwise enqueue the export
 * twice. So these tests drive it off `api`.
 *
 * Progress rows arrive through the reconciliation poll rather than SSE, which is why the timers
 * are fake here. `longTask.client.test.ts` covers the composable itself.
 *
 * `isRunning` has no subscription test: it never moves without `progress` moving in the same
 * tick (`start()` sets both, and a terminal status carries a final row), so the subscription
 * that stays is enough to re-render.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { useExportQueryProgressBridge } from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.bridge';
import {
  type ExportQueryProgressControllerProps,
  exportQueryProgressController
} from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Task = {
  id: string;
  kind: string;
  title: string;
  progress: number;
  progressDescription: string;
  status: string;
  createdAt: string;
  cancellable: boolean;
};

/** An `OperationInfo` as the sidecar reports it, with only the id and verdict varying. */
const anOperation = (over: Partial<Task> & { id: string }): Task => ({
  kind: 'export',
  title: 'Export query results',
  progress: 0,
  progressDescription: 'working',
  createdAt: new Date(0).toISOString(),
  cancellable: true,
  status: 'running',
  ...over
});

type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(opts?: { tasks?: () => Task[]; enqueue?: (input: unknown) => Promise<unknown> }) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const record = (procedure: string, impl?: (input: unknown) => Promise<unknown>) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      return impl ? await impl(input) : { ok: true };
    }
  });
  const deps = {
    trpc: {
      operations: {
        listOperations: { query: async () => opts?.tasks?.() ?? [] },
        cancelTask: record('cancelTask')
      },
      export: { exportQuery: record('exportQuery', opts?.enqueue) }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    diagnostics: {} as never,
    clipboard: {} as never,
    log,
    now: () => 0
  } as unknown as Record<string, unknown>;
  return { deps, calls, toast, modals, log };
}

const baseProps: ExportQueryProgressControllerProps = {
  tabId: 't1',
  format: 'csv',
  filePath: '/tmp/out.csv',
  grant: 'g-out',
  modalId: 'm1'
};

const mountBridge = (
  opts?: Parameters<typeof makeDeps>[0],
  extra?: Partial<ExportQueryProgressControllerProps>
) => {
  const { deps, calls, toast, modals, log } = makeDeps(opts);
  const ctrl = createTestController(exportQueryProgressController, {
    deps: deps as never,
    props: { ...baseProps, ...extra }
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useExportQueryProgressBridge(ctrl.api));
  return { ...view, ctrl, calls, toast, modals, log };
};

/** Let the in-flight fetch resolve without advancing to the next poll. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
/** One poll tick: fires the reconciliation interval and lets its fetch resolve. */
const poll = () => act(async () => void (await vi.advanceTimersByTimeAsync(5000)));

const operationIdOf = (calls: Call[]): string =>
  String(calls.find((c) => c.procedure === 'exportQuery')?.input['operationId'] ?? '');

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useExportQueryProgressBridge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the target format and path straight through', () => {
    const { result } = mountBridge();

    expect(result.current.format).toBe('csv');
    expect(result.current.filePath).toBe('/tmp/out.csv');
    expect(result.current.modalId).toBe('m1');
  });

  it('starts idle, before the export is enqueued', () => {
    const { result } = mountBridge();

    expect(result.current.isRunning).toBe(false);
    expect(result.current.progress).toBeNull();
  });

  it('shows the export as running as soon as it is enqueued', async () => {
    const { result, ctrl } = mountBridge();

    await act(async () => {
      await ctrl.api.startExport();
    });

    expect(result.current.isRunning).toBe(true);
    expect(result.current.progress).toEqual({ progress: 0, description: 'Starting export…' });
  });

  it("follows the server's progress", async () => {
    let tasks: Task[] = [];
    const { result, ctrl, calls } = mountBridge({ tasks: () => tasks });

    await act(async () => {
      await ctrl.api.startExport();
    });
    await settle();
    const id = operationIdOf(calls);

    tasks = [anOperation({ id, progress: 60, progressDescription: '6,000 documents' })];
    await poll();

    expect(result.current.progress).toEqual({ progress: 60, description: '6,000 documents' });
    expect(result.current.isRunning).toBe(true);
  });

  it('settles once the export completes', async () => {
    let tasks: Task[] = [];
    const { result, ctrl, calls } = mountBridge({ tasks: () => tasks });

    await act(async () => {
      await ctrl.api.startExport();
    });
    await settle();
    const id = operationIdOf(calls);

    tasks = [anOperation({ id, progress: 100, progressDescription: 'done', status: 'completed' })];
    await poll();

    expect(result.current.isRunning).toBe(false);
  });

  it('hands the view a cancel it can call', async () => {
    const { result, ctrl } = mountBridge();
    await act(async () => {
      await ctrl.api.startExport();
    });

    expect(result.current.cancel()).toBeUndefined();
  });

  it('closes the dialog rather than leaving a stuck bar when the enqueue fails', async () => {
    const { result, ctrl, modals, toast } = mountBridge({
      enqueue: async () => {
        throw new Error('tab has no query');
      }
    });

    await act(async () => {
      await ctrl.api.startExport();
    });

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'tab has no query' });
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(result.current.isRunning).toBe(false);
    expect(result.current.progress).toBeNull();
  });

  it('closes through the id the view hands back', () => {
    const { result, modals } = mountBridge();

    result.current.closeModal('m1');

    expect(modals.close).toHaveBeenCalledWith('m1');
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result, ctrl } = mountBridge();
    const first = result.current;

    await act(async () => {
      await ctrl.api.startExport();
    });

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', () => {
    const { result, rerender } = mountBridge();
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});
