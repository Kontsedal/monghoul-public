import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  INVALID_WORKER_MESSAGE_TEXT,
  type WorkerData
} from '@sidecar/dataTransfer/workers/workerProtocol';
import {
  createWorker,
  WorkerCancelledError,
  workerUtils
} from '@sidecar/dataTransfer/workers/workerUtils';
import { rejection } from '@tests/helpers/rejection';

/**
 * Export, import, generate and copy all run in a worker thread and all four talk to the main
 * thread through this one wrapper, so its message protocol is the single point where a background
 * task's outcome is decided: which messages settle the promise, which side effects fire, and what
 * a cancel does to a worker that is still mid-flight.
 *
 * These drive a real worker (`workerModes.fixture.ts`), not a stubbed EventEmitter, so the
 * 'error' and 'exit' paths are the ones Node actually produces.
 */

const FIXTURE = resolve(process.cwd(), 'tests/helpers/fixtures/workerModes.fixture.ts');

/** The fixture reads its own payload, not the protocol's: `createWorker` does not check it. */
const fixtureData = (taskId: string, mode: string) => ({ taskId, mode }) as unknown as WorkerData;

type Recorded = {
  progress: Array<{ progress: number; description: string }>;
  success: unknown[];
  errors: Array<{ error: string; details?: string }>;
};

function run(mode: string, overrides: Partial<Parameters<typeof createWorker>[0]> = {}) {
  const recorded: Recorded = { progress: [], success: [], errors: [] };
  let cancel: (() => void) | undefined;

  const promise = createWorker({
    workerPath: FIXTURE,
    workerData: fixtureData(`task-${mode}`, mode),
    onProgress: (progress, description) => recorded.progress.push({ progress, description }),
    onSuccess: (result) => recorded.success.push(result),
    onError: (error, details) => recorded.errors.push({ error, details }),
    onSpawn: (c) => {
      cancel = c;
    },
    ...overrides
  });

  return { promise, recorded, cancel: () => cancel?.() };
}

describe('createWorker — success', () => {
  it('resolves with the worker result and reports it to onSuccess', async () => {
    const { promise, recorded } = run('success');
    const result = await promise;

    expect(result).toEqual({ taskId: 'task-success', inserted: 3 });
    expect(recorded.success).toEqual([{ taskId: 'task-success', inserted: 3 }]);
    expect(recorded.errors).toEqual([]);
  });

  it('forwards every progress message in order', async () => {
    const { promise, recorded } = run('success');
    await promise;

    expect(recorded.progress).toEqual([
      { progress: 25, description: 'quarter way' },
      { progress: 75, description: 'nearly there' }
    ]);
  });

  it('works without any callbacks wired up', async () => {
    const result = await createWorker({
      workerPath: FIXTURE,
      workerData: fixtureData('bare', 'success')
    });

    expect(result).toEqual({ taskId: 'bare', inserted: 3 });
  });

  it('hands the caller a cancel function as soon as the worker is spawned', async () => {
    let seen: unknown;
    const promise = createWorker({
      workerPath: FIXTURE,
      workerData: fixtureData('spawned', 'success'),
      onSpawn: (cancel) => {
        seen = cancel;
      }
    });

    // Registered synchronously — the operations registry gets a real stop function from beat one.
    expect(typeof seen).toBe('function');
    await promise;
  });
});

describe('createWorker — failure', () => {
  it('rejects with the message the worker reported', async () => {
    const { promise, recorded } = run('error');

    const error = await rejection(promise);
    expect(error.message).toContain('collection is missing');
    expect(recorded.errors).toEqual([{ error: 'collection is missing', details: 'ns not found' }]);
  });

  it('passes undefined details through when the worker sent none', async () => {
    const { promise, recorded } = run('errorWithoutDetails');

    const error = await rejection(promise);
    expect(error.message).toContain('plain failure');
    expect(recorded.errors).toEqual([{ error: 'plain failure', details: undefined }]);
  });

  it('rejects when the worker throws before it can report anything', async () => {
    const { promise, recorded } = run('throw');

    const error = await rejection(promise);
    expect(error.message).toContain('boom inside the worker');
    expect(recorded.errors[0]?.error).toBe('boom inside the worker');
  });

  it('rejects with the exit code when the worker dies without a message', async () => {
    const { promise, recorded } = run('exitNonZero');

    const error = await rejection(promise);
    expect(error.message).toContain('Worker stopped with exit code 3');
    expect(recorded.errors).toEqual([
      { error: 'Worker stopped with exit code 3', details: undefined }
    ]);
  });
});

describe('createWorker — a message of no known shape', () => {
  it('fails the job at once with the invalid-message text', async () => {
    const heartbeat = join(mkdtempSync(join(tmpdir(), 'worker-heartbeat-')), 'beat');
    const { promise, recorded } = run('invalidMessage', {
      workerData: { taskId: 'invalid', mode: 'invalidMessage', heartbeat } as unknown as WorkerData
    });
    const error = await rejection(promise);
    expect((error as Error).message).toBe(INVALID_WORKER_MESSAGE_TEXT);
    expect(recorded.errors).toEqual([{ error: INVALID_WORKER_MESSAGE_TEXT, details: undefined }]);
    // The thread is stopped: its heartbeat file stops growing.
    await Bun.sleep(60);
    const size = () => (existsSync(heartbeat) ? statSync(heartbeat).size : 0);
    const before = size();
    await Bun.sleep(120);
    expect(size()).toBe(before);
  });
});

describe('createWorker — a cooperative stop', () => {
  /**
   * The counts the worker reports, and the first of them. A case stops the worker after its first
   * count, not after a fixed wait: under load the worker had not started in 40 ms, so it reported
   * nothing and the case failed for the machine's reason.
   */
  const written = () => {
    const seen: Array<[number, boolean]> = [];
    let first: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      first = resolve;
    });
    return {
      seen,
      started,
      onWritten: (count: number, inFlight: boolean) => {
        seen.push([count, inFlight]);
        first();
      }
    };
  };

  it('asks the worker to stop and settles cancelled after its exact count', async () => {
    const counts = written();
    const { promise, cancel } = run('cooperative', {
      stopGraceMs: 5_000,
      onWritten: counts.onWritten
    });
    await counts.started;
    cancel();
    expect(await rejection(promise)).toBeInstanceOf(WorkerCancelledError);
    expect(counts.seen.length).toBeGreaterThan(0);
    expect(counts.seen.every(([, inFlight]) => !inFlight)).toBe(true);
  });

  it('terminates a worker that does not answer in time, and its last count is in flight', async () => {
    const counts = written();
    const { promise, cancel } = run('deaf', { stopGraceMs: 100, onWritten: counts.onWritten });
    await counts.started;
    cancel();
    expect(await rejection(promise)).toBeInstanceOf(WorkerCancelledError);
    expect(counts.seen.at(-1)).toEqual([7, true]);
  });
});

describe('createWorker — cancellation', () => {
  it('settles as WorkerCancelledError, not as a failure', async () => {
    const { promise, cancel } = run('busy');
    // Let the worker get going so the cancel lands mid-flight.
    await new Promise((r) => setTimeout(r, 30));
    cancel();

    const error = await promise.catch((e) => e);
    expect(error).toBeInstanceOf(WorkerCancelledError);
    expect((error as Error).message).toBe('Operation cancelled by user');
  });

  it('does not fire onError for a cancel — the caller skips its mark-as-failed path', async () => {
    const { promise, recorded, cancel } = run('busy');
    await new Promise((r) => setTimeout(r, 30));
    cancel();
    await promise.catch(() => {});
    // The terminate that follows produces an exit, which must stay quiet.
    await new Promise((r) => setTimeout(r, 50));

    expect(recorded.errors).toEqual([]);
    expect(recorded.success).toEqual([]);
  });

  it('ignores a second cancel', async () => {
    const { promise, cancel } = run('busy');
    await new Promise((r) => setTimeout(r, 30));
    cancel();
    cancel();

    const error = await rejection(promise);
    expect(error).toBeInstanceOf(WorkerCancelledError);
  });

  it('is a no-op once the worker has already succeeded', async () => {
    const { promise, recorded, cancel } = run('success');
    const result = await promise;
    cancel();

    expect(result).toEqual({ taskId: 'task-success', inserted: 3 });
    expect(recorded.errors).toEqual([]);
  });
});

/**
 * A worker that ends without saying how it went. Any early return in a worker body reaches here:
 * an unawaited promise, a stray `process.exit(0)`, a future `return` above the `sendSuccess`.
 * The promise must not stay pending forever, which would leave the operation row at "running"
 * with the Cancel button as the only way out.
 */
describe('createWorker — a worker that exits without reporting', () => {
  it('rejects instead of hanging when the worker exits 0 having sent nothing', async () => {
    const { promise, recorded } = run('exitZeroSilent');

    const outcome = await Promise.race([
      promise.then(() => 'resolved').catch((error: Error) => error.message),
      new Promise((r) => setTimeout(() => r('still pending'), 2000))
    ]);

    expect(outcome).toBe('Worker exited without reporting a result');
    // The caller hears about it the same way it hears about any other failure.
    expect(recorded.errors).toEqual([
      { error: 'Worker exited without reporting a result', details: undefined }
    ]);
  });
});

describe('workerUtils senders on the main thread', () => {
  it('are inert when there is no parent port, so a mis-imported call cannot throw', () => {
    expect(() => workerUtils.sendProgress(10, 'nope')).not.toThrow();
    expect(() => workerUtils.sendSuccess({ a: 1 })).not.toThrow();
    expect(() => workerUtils.sendError('nope', 'details')).not.toThrow();
  });
});
