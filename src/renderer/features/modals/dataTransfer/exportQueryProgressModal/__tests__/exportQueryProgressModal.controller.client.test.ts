/**
 * The composable's own behavior (the feed, terminal statuses, the close delay) is covered in
 * `longTask.client.test.ts`; this file covers what is specific to the modal: the enqueue call, and
 * the failure path that closes the dialog rather than leaving a stuck progress bar.
 *
 * See the note in `longTask.client.test.ts` on driving it: the rows below arrive through the
 * reconciliation poll (5000ms, and the first fetch is issued synchronously inside `start()`),
 * which is the degraded path the SSE feed sits on top of. The operation id is read back off the
 * recorded enqueue call, because the controller api does not expose it.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { reconcileOperations, resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type ExportQueryProgressControllerProps,
  exportQueryProgressController
} from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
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

const props: ExportQueryProgressControllerProps = {
  tabId: 't1',
  format: 'csv',
  filePath: '/tmp/out.csv',
  grant: 'g-out',
  modalId: 'm1'
};

const make = (deps: Record<string, unknown>, extra?: Partial<ExportQueryProgressControllerProps>) =>
  createTestController(exportQueryProgressController, {
    deps: deps as never,
    props: { ...props, ...extra }
  });

/** Let the in-flight fetch resolve without advancing to the next poll. */
const settle = () => vi.advanceTimersByTimeAsync(0);
/** One poll tick: fires the 5000ms interval and lets its fetch resolve. */
const poll = () => vi.advanceTimersByTimeAsync(5000);

const operationIdOf = (calls: Call[]): string =>
  String(calls.find((c) => c.procedure === 'exportQuery')?.input['operationId'] ?? '');

describe('exportQueryProgressController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exposes the target format and path for the view', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.format).toBe('csv');
    expect(c.api.filePath).toBe('/tmp/out.csv');
    expect(c.api.isRunning.value).toBe(false);
    expect(c.api.progress.value).toBe(null);
    expect(c.api.formatLabel).toBe('CSV');
    c.dispose();
    // A CSV with tabs is a TSV file, and the window says so.
    const tsv = make(deps, { options: { csvDelimiter: '\t' } });
    expect(tsv.api.formatLabel).toBe('TSV');
    tsv.dispose();
  });

  it('enqueues the export with a generated operation id and starts tracking', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.startExport();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('exportQuery');
    expect(calls[0]?.input).toMatchObject({
      tabId: 't1',
      format: 'csv',
      grant: 'g-out'
    });
    // The route takes the grant, not the path.
    expect(calls[0]?.input).not.toHaveProperty('filePath');
    expect(operationIdOf(calls)).not.toBe('');
    expect(c.api.isRunning.value).toBe(true);
    expect(c.api.progress.value).toEqual({ progress: 0, description: 'Starting export…' });
    c.dispose();
  });

  it('spreads the caller-supplied format options into the enqueue call', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps, {
      options: { csvDelimiter: ';', csvFlattenArrays: true, compress: true }
    });

    await c.api.startExport();

    expect(calls[0]?.input).toMatchObject({
      csvDelimiter: ';',
      csvFlattenArrays: true,
      compress: true
    });
    c.dispose();
  });

  it('on enqueue failure: logs, toasts the server message, and closes the dialog', async () => {
    const { deps, toast, modals, log } = makeDeps({
      enqueue: async () => {
        throw new Error('tab has no query');
      }
    });
    const c = make(deps);

    await c.api.startExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'tab has no query' });
    expect(log.error).toHaveBeenCalled();
    // A progress dialog for a job that never started would just hang.
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(c.api.isRunning.value).toBe(false);
    expect(c.api.progress.value).toBe(null);
    c.dispose();
  });

  it('falls back to a generic message when the rejection carries none', async () => {
    const { deps, toast } = makeDeps({
      enqueue: async () => {
        throw new Error('');
      }
    });
    const c = make(deps);

    await c.api.startExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Unknown error' });
    c.dispose();
  });

  it('follows server progress, then closes on completion', async () => {
    let tasks: Task[] = [];
    const { deps, calls, modals } = makeDeps({ tasks: () => tasks });
    const c = make(deps);

    await c.api.startExport();
    await settle();
    const id = operationIdOf(calls);

    tasks = [anOperation({ id, progress: 60, progressDescription: '6,000 documents' })];
    await poll();
    expect(c.api.progress.value).toEqual({ progress: 60, description: '6,000 documents' });
    expect(c.api.isRunning.value).toBe(true);

    tasks = [anOperation({ id, progress: 100, progressDescription: 'done', status: 'completed' })];
    await poll();
    expect(c.api.isRunning.value).toBe(false);

    await vi.advanceTimersByTimeAsync(500);
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('closes on a failed task too, not only on completion', async () => {
    let tasks: Task[] = [];
    const { deps, calls, modals } = makeDeps({ tasks: () => tasks });
    const c = make(deps);

    await c.api.startExport();
    tasks = [
      anOperation({
        id: operationIdOf(calls),
        progress: 20,
        progressDescription: 'disk full',
        status: 'failed'
      })
    ];
    await poll();
    await vi.advanceTimersByTimeAsync(500);

    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('cancel() asks the server to stop the running operation', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.startExport();
    c.api.cancel();

    expect(calls).toContainEqual({
      procedure: 'cancelTask',
      input: { operationId: operationIdOf(calls) }
    });
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.closeModal('m1');
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });
});

/**
 * A cover and an uncover of the progress modal dispose its controller and build a new one for the
 * same stack entry, and the mount point calls `startExport()` on each mount. The export must be
 * sent once.
 */
describe('exportQueryProgressController — a cover and an uncover', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    publishTopModal(null);
    vi.useRealTimers();
  });

  it('sends the export once, and the modal built again follows the same export', async () => {
    // The sidecar lists the export as running, as it does while the modal is covered.
    let running: string | null = null;
    const { deps, calls } = makeDeps({
      tasks: () => (running === null ? [] : [anOperation({ id: running })])
    });
    // The stack entry: one props object, published again on the uncover, as ModalProvider does.
    const entry = {
      id: 'm1',
      props: { tabId: 't1', format: 'csv', filePath: '/tmp/out.csv', grant: 'g-out' }
    };
    publishTopModal(entry);
    const first = make(deps);
    await first.api.startExport();
    await settle();
    const sent = operationIdOf(calls);
    running = sent;

    // Another modal covers it: its controller is disposed.
    publishTopModal({ id: 'confirm-something', props: {} });
    first.dispose();
    // The cover closes: the same entry is on top again, and the mount point starts it again.
    // The feed never saw the run (the stream was down); the sidecar's list still runs it.
    resetOperationsFeed();
    publishTopModal(entry);
    const second = make(deps);
    await second.api.startExport();
    await settle();

    expect(calls.filter((c) => c.procedure === 'exportQuery')).toHaveLength(1);
    expect(second.api.isRunning.value).toBe(true);
    expect(sent).not.toBe('');
    second.dispose();
  });

  it('a run that ended and was removed during the cover closes the modal built again', async () => {
    resetOperationsFeed();
    // The sidecar no longer lists it, and the feed dropped it: the cover outlasted the linger.
    const { deps, calls, modals } = makeDeps({ tasks: () => [] });
    const entry = { id: 'm1', props: { tabId: 't1' } };
    publishTopModal(entry);
    const first = make(deps);
    await first.api.startExport();
    await settle();
    publishTopModal({ id: 'confirm-something', props: {} });
    first.dispose();

    publishTopModal(entry);
    const second = make(deps);
    await second.api.startExport();
    await settle();
    expect(second.api.isRunning.value).toBe(false);
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(calls.filter((c) => c.procedure === 'exportQuery')).toHaveLength(1);
    second.dispose();
    resetOperationsFeed();
  });

  it('a modal built again and covered before its list check answers closes nothing', async () => {
    resetOperationsFeed();
    const { deps, modals } = makeDeps({ tasks: () => [] });
    const entry = { id: 'm1', props: { tabId: 't1' } };
    publishTopModal(entry);
    const first = make(deps);
    await first.api.startExport();
    await settle();
    publishTopModal({ id: 'confirm-something', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make(deps);
    void second.api.startExport();
    // Covered again before the list answered.
    second.dispose();
    await settle();
    expect(modals.close).not.toHaveBeenCalled();
    resetOperationsFeed();
  });

  it('a run that ended before the cover closes the modal built again at once', async () => {
    resetOperationsFeed();
    const { deps, calls, modals } = makeDeps({ tasks: () => [] });
    const entry = { id: 'm1', props: { tabId: 't1' } };
    publishTopModal(entry);
    const first = make(deps);
    await first.api.startExport();
    await settle();
    // The stream says it completed: the run ends, and its close waits 500ms.
    reconcileOperations(
      [anOperation({ id: operationIdOf(calls), status: 'completed', progress: 100 }) as never],
      0
    );
    expect(first.api.isRunning.value).toBe(false);
    // A cover inside that delay disposes the controller before its close fires.
    publishTopModal({ id: 'confirm-something', props: {} });
    first.dispose();
    modals.close.mockClear();

    publishTopModal(entry);
    const second = make(deps);
    await second.api.startExport();
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(second.api.isRunning.value).toBe(false);
    expect(second.api.progress.value).toBeNull();
    second.dispose();
    resetOperationsFeed();
  });

  it('a cover during the enqueue says nothing and closes nothing', async () => {
    let fail: (error: Error) => void = () => {};
    const { deps, toast, modals } = makeDeps({
      enqueue: () => new Promise((_resolve, reject) => (fail = reject))
    });
    publishTopModal({ id: 'm1', props: { tabId: 't1' } });
    const first = make(deps);
    const starting = first.api.startExport();
    await settle();
    first.dispose();
    fail(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    await starting;
    expect(toast.error).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
  });

  it('a second start on the same controller sends nothing (StrictMode runs the effect twice)', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    await c.api.startExport();
    await c.api.startExport();
    await settle();
    expect(calls.filter((call) => call.procedure === 'exportQuery')).toHaveLength(1);
    c.dispose();
  });

  it('an export that finished while the modal was covered closes the modal built again', async () => {
    resetOperationsFeed();
    // The sidecar no longer lists it: a finished operation lingers there for 5 seconds only.
    const { deps, calls, modals } = makeDeps({ tasks: () => [] });
    const entry = { id: 'm1', props: { tabId: 't1', format: 'csv' } };
    publishTopModal(entry);
    const first = make(deps);
    await first.api.startExport();
    await settle();
    const sent = operationIdOf(calls);
    publishTopModal({ id: 'confirm-something', props: {} });
    first.dispose();

    // The stream delivered its end while the modal was covered; the feed keeps that verdict
    // because the covered modal kept the run watched.
    reconcileOperations(
      [anOperation({ id: sent, status: 'completed', progress: 100 }) as never],
      0
    );

    publishTopModal(entry);
    const second = make(deps);
    await second.api.startExport();
    await poll();
    expect(second.api.isRunning.value).toBe(false);
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(calls.filter((c) => c.procedure === 'exportQuery')).toHaveLength(1);
    second.dispose();
    resetOperationsFeed();
  });
});
