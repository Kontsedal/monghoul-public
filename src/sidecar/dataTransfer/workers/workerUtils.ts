import { Worker } from 'node:worker_threads';
import {
  INVALID_WORKER_MESSAGE_TEXT,
  isWorkerStopMessage,
  parseWorkerMessage,
  WORKER_STOP_MESSAGE,
  type WorkerData,
  type WorkerMessage
} from './workerProtocol';
/**
 * How a user's cancel settles a worker's promise — distinct from a failure, so callers can
 * skip their mark-as-failed / error-log paths without string-matching a message.
 */
export class WorkerCancelledError extends Error {
  constructor(message = 'Operation cancelled by user') {
    super(message);
    this.name = 'WorkerCancelledError';
  }
}

export interface WorkerOptions {
  workerPath: string;
  /** Typed by the protocol: a wrong payload fails the typecheck. */
  workerData: WorkerData;
  onProgress?: (progress: number, description: string) => void;
  /** The documents the server acknowledged so far, and whether a batch has no answer yet. */
  onWritten?: (count: number, inFlight: boolean) => void;
  onSuccess?: (result: unknown) => void;
  onError?: (error: string, details?: string) => void;
  /**
   * Called synchronously with the worker's REAL kill switch, so the caller can hand it to the
   * operations registry (`operationsModel.setStopFn`), so a cancel stops the worker
   * and not only the progress row.
   */
  onSpawn?: (cancel: () => void) => void;
  /**
   * A cooperative stop: the cancel asks the worker to stop and waits this long for its
   * `stopped` answer, so its last `written` count is exact. When the time ends first, the worker
   * is terminated and `onWritten` hears its last count with a batch in flight, because a batch
   * may have gone out after its last message. Without it, the cancel terminates at once.
   */
  stopGraceMs?: number;
}

/**
 * Create and manage a worker thread with standardized message handling
 *
 * @returns Promise that resolves with the worker result or rejects with error
 */
export function createWorker<TResult = unknown>(options: WorkerOptions): Promise<TResult> {
  const { workerPath, workerData, onProgress, onWritten, onSuccess, onError, onSpawn } = options;

  return new Promise((resolve, reject) => {
    let completed = false;
    let stopping = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    /** The last `written` count, for a stop whose grace period ends. */
    let lastWritten = 0;

    const worker = new Worker(workerPath, {
      workerData
    });

    // The promise settles as CANCELLED (not errored) and `completed` flips first, so the
    // 'error'/'exit' handlers below stay quiet about the termination they are about to see.
    const settleCancelled = () => {
      if (completed) return;
      completed = true;
      clearTimeout(graceTimer);
      reject(new WorkerCancelledError());
      void worker.terminate();
    };

    onSpawn?.(() => {
      if (completed || stopping) return;
      if (options.stopGraceMs === undefined) return settleCancelled();
      stopping = true;
      worker.postMessage(WORKER_STOP_MESSAGE);
      graceTimer = setTimeout(() => {
        if (completed) return;
        onWritten?.(lastWritten, true);
        settleCancelled();
      }, options.stopGraceMs);
    });

    worker.on('message', (raw: unknown) => {
      // A message already in the queue when the cancel landed must not re-settle the
      // promise or fire success side effects for a task the user just stopped.
      if (completed) return;
      const message = parseWorkerMessage(raw);
      // A message of no known shape fails the job at once.
      if (!message) {
        completed = true;
        onError?.(INVALID_WORKER_MESSAGE_TEXT);
        reject(new Error(INVALID_WORKER_MESSAGE_TEXT));
        void worker.terminate();
        return;
      }
      switch (message.type) {
        case 'progress':
          onProgress?.(message.progress, message.description);
          break;

        case 'written':
          lastWritten = message.count;
          onWritten?.(message.count, message.inFlight);
          break;

        case 'stopped':
          settleCancelled();
          break;

        case 'success':
          completed = true;
          clearTimeout(graceTimer);
          onSuccess?.(message.result);
          resolve(message.result as TResult);
          worker.terminate();
          break;

        case 'error':
          completed = true;
          clearTimeout(graceTimer);
          onError?.(message.error, message.details);
          reject(new Error(message.error));
          worker.terminate();
          break;
      }
    });

    worker.on('error', (error: Error) => {
      if (!completed) {
        completed = true;
        const errorMessage = error.message || 'Worker thread error';
        onError?.(errorMessage);
        reject(error);
      }
    });

    worker.on('exit', (code) => {
      if (completed) return;
      // A worker that ends during its stop has stopped.
      if (stopping) return settleCancelled();
      completed = true;
      // A CLEAN exit with no `success` or `error` message would otherwise leave this promise
      // pending forever: the operation row sits at `running` with no verdict,
      // `runBackgroundOperation` never reaches its onSuccess/onError, and Cancel is the only way
      // out. Any early return in a worker body — an unawaited promise, a stray `process.exit(0)` —
      // lands here.
      const errorMessage =
        code === 0
          ? 'Worker exited without reporting a result'
          : `Worker stopped with exit code ${code}`;
      onError?.(errorMessage);
      reject(new Error(errorMessage));
    });
  });
}

/**
 * Utility functions for workers to send messages back to main thread
 */
export const workerUtils = {
  sendProgress(progress: number, description: string): void {
    if (!parentPort) return;
    parentPort.postMessage({ type: 'progress', progress, description } satisfies WorkerMessage);
  },

  /**
   * Send the documents the server acknowledged so far, and whether a batch is sent with no
   * answer yet.
   */
  sendWritten(count: number, inFlight: boolean): void {
    if (!parentPort) return;
    parentPort.postMessage({ type: 'written', count, inFlight } satisfies WorkerMessage);
  },

  sendSuccess(result: unknown): void {
    if (!parentPort) return;
    parentPort.postMessage({ type: 'success', result } satisfies WorkerMessage);
  },

  /**
   * Starts listening for the parent's stop, and answers a function that says whether it came.
   * A worker that stops cooperatively calls it before its first batch.
   */
  listenForStop(): () => boolean {
    let asked = false;
    parentPort?.on('message', (message: unknown) => {
      if (isWorkerStopMessage(message)) asked = true;
    });
    return () => asked;
  },

  /** Tell the parent the worker ended at its stop, after its last `written`. */
  sendStopped(): void {
    if (!parentPort) return;
    parentPort.postMessage({ type: 'stopped' } satisfies WorkerMessage);
  },

  sendError(error: string, details?: string): void {
    if (!parentPort) return;
    parentPort.postMessage({
      type: 'error',
      error,
      ...(details === undefined ? {} : { details })
    } satisfies WorkerMessage);
  }
};

import { parentPort } from 'node:worker_threads';
