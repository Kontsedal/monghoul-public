/**
 * The lines the sidecar writes on stdout for the Tauri host, beside `SERVER_READY`, one JSON object
 * each:
 * - `STORE_MIGRATING`, written synchronously before each slow startup step, so the renderer waits
 *   past its 20-second deadline.
 * - `STARTUP_FAILED`: a stable code, a message with no secret, URI or row value, the backup to
 *   restore and the data folder.
 *
 * The host acts only on these types (`src-tauri/src/sidecar.rs`, `startup.rs`). No app imports, so
 * `index.ts` can use it when the app module fails to load.
 */
import { writeSync } from 'node:fs';
import { StoreStartupError } from './storage/storeErrors';

type StoreMigratingPhase = 'copy' | 'backup' | 'stage' | 'vacuum';

/** One `STORE_MIGRATING` line: the slow step that starts now. */
export interface StoreProgress {
  phase: StoreMigratingPhase;
  /** The stage that runs, for the phase `stage`. */
  stage: string | null;
  /** The backup that returns to the state before this run, relative to the data folder. */
  backupFile: string | null;
}

export type ReportProgress = (progress: StoreProgress) => void;

/** The code of a stop that is not a store stop; its message is fixed. */
export const STARTUP_ERROR = 'STARTUP_ERROR';

/** The only message a stop outside the store carries. The error's own text goes to the log. */
export const STARTUP_ERROR_MESSAGE =
  "Monghoul's background service stopped while starting. The log in the data folder has the details.";

/** How many times a write that answers EAGAIN is tried again, a millisecond apart. */
export const RETRY_LIMIT = 2000;

type Write = (fd: number, buffer: Uint8Array) => number;

/**
 * The handshake line: the port, the tRPC token, which the host gives the renderer, and the host
 * secret, which the host keeps.
 */
export function serverReadyLine(port: number, token: string, hostSecret: string): string {
  return JSON.stringify({ type: 'SERVER_READY', port, token, hostSecret });
}

/**
 * Writes `payload` as one line on `fd`, synchronously. A pipe the host has not drained answers
 * EAGAIN on a non-blocking descriptor, so the write waits a millisecond and tries again; a write
 * that takes part of the line goes on with the rest. `write` is for the tests.
 */
export function writeHostLine(
  payload: Record<string, unknown>,
  fd = 1,
  write: Write = writeSync
): void {
  let rest = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  let retries = 0;
  while (rest.length > 0) {
    let written = 0;
    try {
      written = write(fd, rest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
    }
    if (written > 0) {
      rest = rest.subarray(written);
      continue;
    }
    // EAGAIN, or a write that took nothing: wait and try again, a bounded number of times.
    if (retries >= RETRY_LIMIT) throw new Error('the host line could not be written (EAGAIN)');
    retries += 1;
    Bun.sleepSync(1);
  }
}

/** Writes the `STORE_MIGRATING` line. A failed write is not a reason to stop startup. */
export function reportStoreMigrating(progress: StoreProgress, fd = 1): void {
  try {
    writeHostLine({ type: 'STORE_MIGRATING', ...progress }, fd);
  } catch {
    // The host then sees no progress, and the renderer ends at its 20-second deadline.
  }
}

/** The `STARTUP_FAILED` line for `error`. Only a store stop carries its own message. */
export function startupFailedLine(error: unknown, dataDir: string | null): Record<string, unknown> {
  if (error instanceof StoreStartupError) {
    return {
      type: 'STARTUP_FAILED',
      code: error.code,
      message: error.message,
      backupFile: error.backupFile,
      appVersion: error.appVersion,
      dataDir
    };
  }
  return {
    type: 'STARTUP_FAILED',
    code: STARTUP_ERROR,
    message: STARTUP_ERROR_MESSAGE,
    backupFile: null,
    appVersion: null,
    dataDir
  };
}

/** Writes the `STARTUP_FAILED` line before the process exits. It never throws. */
export function reportStartupFailed(error: unknown, dataDir: string | null, fd = 1): void {
  try {
    writeHostLine(startupFailedLine(error, dataDir), fd);
  } catch {
    // The host still sees the exit, and the renderer shows the failure without a code.
  }
}
