/**
 * Not a test — the worker half of `workerUtils.unit.test.ts`.
 *
 * `createWorker` is a message-protocol wrapper, and the only honest way to exercise the protocol
 * is with a real `node:worker_threads` worker on the other end. This fixture is that worker: it
 * reads a `mode` out of its `workerData` and plays one of the shapes a real task can end in.
 *
 * Every outbound message goes through `workerUtils`, so the in-worker senders are exercised by
 * the same run rather than being asserted against a hand-rolled `postMessage`.
 */
import { appendFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { workerUtils } from '../../../src/sidecar/dataTransfer/workers/workerUtils';

const { mode, taskId, heartbeat } = workerData as {
  mode: string;
  taskId: string;
  heartbeat?: string;
};

switch (mode) {
  case 'success':
    workerUtils.sendProgress(25, 'quarter way');
    workerUtils.sendProgress(75, 'nearly there');
    workerUtils.sendSuccess({ taskId, inserted: 3 });
    break;

  case 'error':
    workerUtils.sendError('collection is missing', 'ns not found');
    break;

  case 'errorWithoutDetails':
    workerUtils.sendError('plain failure');
    break;

  // Throws before sending anything, so the parent sees the 'error' event, not an error message.
  case 'throw':
    throw new Error('boom inside the worker');

  // `process.exit` returns `never`: these two clauses cannot fall through, and a `break` after
  // one is unreachable code that `allowUnreachableCode: false` rejects. Biome cannot see that,
  // so it is suppressed rather than obeyed.
  // biome-ignore lint/suspicious/noFallthroughSwitchClause: process.exit never returns
  case 'exitNonZero':
    process.exit(3);

  // Exits cleanly having sent nothing — the silent-completion case.
  // biome-ignore lint/suspicious/noFallthroughSwitchClause: process.exit never returns
  case 'exitZeroSilent':
    process.exit(0);

  // Never finishes on its own: the parent is expected to cancel it.
  case 'busy':
    setInterval(() => workerUtils.sendProgress(1, 'still going'), 5);
    break;

  // Stops cooperatively: counts in steps of 10 until the parent's stop, then sends its
  // exact count and `stopped`.
  case 'cooperative': {
    const asked = workerUtils.listenForStop();
    let count = 0;
    const timer = setInterval(() => {
      if (asked()) {
        clearInterval(timer);
        workerUtils.sendWritten(count, false);
        workerUtils.sendStopped();
        return;
      }
      count += 10;
      workerUtils.sendWritten(count, false);
    }, 5);
    break;
  }

  // Never answers a stop: the parent's grace period has to end it.
  case 'deaf':
    setInterval(() => workerUtils.sendWritten(7, false), 5);
    break;

  // The shape v1's entry fallback posted: no `type`, so the parent cannot read it.
  // It then writes a dot to its heartbeat file every 10 ms, so a test can see when it ends.
  case 'invalidMessage':
    parentPort?.postMessage({ success: false, error: 'a message of no known shape' });
    setInterval(() => {
      if (heartbeat) appendFileSync(heartbeat, '.');
    }, 10);
    break;

  default:
    workerUtils.sendError(`unknown fixture mode: ${mode}`);
}
