/**
 * The worker side of the typed protocol.
 *
 * `workerEntry.ts` calls `runWorker` with the thread's `workerData`. It checks the payload before
 * any runner starts, and it reports every failure as a typed `error` message. A message with no
 * `type` is ignored by `createWorker`, and the job would fail as "Worker stopped with exit code 1"
 * with the real error lost.
 */
import {
  type CopyWorkerData,
  type ExportWorkerData,
  type GenerateWorkerData,
  type ImportWorkerData,
  parseWorkerData,
  type WorkerMessage
} from './workerProtocol';

/** One runner per worker type, each with its typed payload. */
export interface WorkerRunners {
  exportCollection(data: ExportWorkerData): Promise<void>;
  importCollection(data: ImportWorkerData): Promise<void>;
  generateData(data: GenerateWorkerData): Promise<void>;
  copyCollection(data: CopyWorkerData): Promise<void>;
}

const message = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Unknown error';

/**
 * Checks `input` and runs its runner. Answers the exit code the thread should end with when the
 * runner did not end it: 1 after a refused payload or an escaped throw, which it reports first.
 */
export async function runWorker(
  input: unknown,
  runners: WorkerRunners,
  post: (message: WorkerMessage) => void
): Promise<number> {
  let data: ReturnType<typeof parseWorkerData>;
  try {
    data = parseWorkerData(input);
  } catch (error) {
    post({ type: 'error', error: message(error) });
    return 1;
  }
  try {
    switch (data.workerType) {
      case 'exportCollection':
        await runners.exportCollection(data);
        break;
      case 'importCollection':
        await runners.importCollection(data);
        break;
      case 'generateData':
        await runners.generateData(data);
        break;
      case 'copyCollection':
        await runners.copyCollection(data);
        break;
    }
    return 0;
  } catch (error) {
    post({ type: 'error', error: message(error) });
    return 1;
  }
}
