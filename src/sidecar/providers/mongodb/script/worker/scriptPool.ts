/**
 * The script workers: each runs one script and ends with it. Workers that loaded their libraries
 * and ran nothing wait here, so a run starts at once. Two wait at rest. Runs that come faster than
 * a worker starts, a burst or several tabs at once, grow the pool to one waiting worker for each
 * run of the last second, up to six. After 30 s with no run it shrinks back to two. A waiting
 * worker holds about 25 MB.
 */

import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { getBundlePath } from '../../../../platform/workerPaths';
import { SCRIPT_WORKER_KIND } from './scriptProtocol';

/** Waiting workers at rest. */
export const IDLE_AT_REST = 2;
/** Waiting workers at most, in a burst. */
export const IDLE_AT_MOST = 6;
/** Runs in this window count toward a burst. */
const BURST_WINDOW_MS = 1000;
/** With no run for this long, the pool shrinks back to `IDLE_AT_REST`. */
const SHRINK_AFTER_MS = 30_000;

/** Script workers started and not yet ended, waiting ones included. */
const liveWorkers = new Set<Worker>();

/** How many script workers are alive now; a leak test counts them. */
export function liveScriptWorkers(): number {
  return liveWorkers.size;
}

/**
 * Ends every script worker, a running one included. A test calls it after a case whose script may
 * still spin, so a failed fix cannot leave a thread behind.
 */
export async function endScriptWorkers(): Promise<void> {
  await stopWarmScriptWorker();
  await Promise.all([...liveWorkers].map((worker) => worker.terminate()));
}

/** The bundle's entry, which routes a thread with this `workerData` to `scriptWorkerMain.ts`. */
function workerPath(): string {
  try {
    return getBundlePath();
  } catch {
    return join(import.meta.dir, '../../../../index.ts');
  }
}

/** The worker's environment: the time zone only, so no token or path of the sidecar's crosses. */
function workerEnv(): Record<string, string> {
  return process.env['TZ'] ? { TZ: process.env['TZ'] } : {};
}

function spawnWorker(): Worker {
  const worker = new Worker(workerPath(), {
    workerData: { kind: SCRIPT_WORKER_KIND },
    env: workerEnv()
  });
  worker.unref();
  liveWorkers.add(worker);
  worker.once('exit', () => {
    liveWorkers.delete(worker);
  });
  return worker;
}

interface Waiting {
  worker: Worker;
  ready: Promise<void>;
}

const waiting: Waiting[] = [];
/** How many workers the pool keeps waiting now. */
let target = IDLE_AT_REST;
/** When each run of the last `BURST_WINDOW_MS` took its worker. */
const takenAt: number[] = [];
let shrinkTimer: ReturnType<typeof setTimeout> | undefined;

function startWaiting(): Waiting {
  const worker = spawnWorker();
  const ready = new Promise<void>((resolve, reject) => {
    worker.once('message', () => resolve());
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('The query worker stopped before it was ready.')));
  });
  ready.catch(() => {});
  return { worker, ready };
}

function topUp(): void {
  while (waiting.length < target) waiting.push(startWaiting());
}

/** Back to `IDLE_AT_REST` waiting workers; the timer calls it once runs stop coming. */
export function shrinkScriptPool(): void {
  target = IDLE_AT_REST;
  for (const extra of waiting.splice(IDLE_AT_REST)) void extra.worker.terminate();
}

function scheduleShrink(): void {
  clearTimeout(shrinkTimer);
  shrinkTimer = setTimeout(shrinkScriptPool, SHRINK_AFTER_MS);
  shrinkTimer.unref?.();
}

/** The number of workers to keep waiting, given the runs of the last second. */
export function waitingFor(runsInWindow: number, current: number): number {
  return Math.max(current, Math.min(IDLE_AT_MOST, IDLE_AT_REST + runsInWindow - 1));
}

/** Takes a waiting worker, or starts one, and starts its replacements at once. */
export async function takeWorker(): Promise<Worker> {
  const now = performance.now();
  takenAt.push(now);
  while (takenAt.length > 0 && (takenAt[0] ?? now) < now - BURST_WINDOW_MS) takenAt.shift();
  target = waitingFor(takenAt.length, target);
  const taken = waiting.shift() ?? startWaiting();
  topUp();
  scheduleShrink();
  await taken.ready;
  return taken.worker;
}

/**
 * Starts the waiting workers before the first run asks, so it does not pay a worker's start. The
 * sidecar calls it once it printed its handshake.
 */
export function warmScriptWorkers(): void {
  topUp();
}

/** How many workers wait now; a test reads it. */
export function waitingScriptWorkers(): number {
  return waiting.length;
}

/** Ends the waiting workers, at shutdown or after a test, and forgets any burst. */
export async function stopWarmScriptWorker(): Promise<void> {
  clearTimeout(shrinkTimer);
  target = IDLE_AT_REST;
  takenAt.length = 0;
  const idle = waiting.splice(0);
  await Promise.all(idle.map(({ worker }) => worker.terminate()));
}
