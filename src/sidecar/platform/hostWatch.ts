/**
 * How the sidecar learns that its host is gone. `app.ts` calls `watchHost` with its graceful
 * shutdown.
 */
import { logger } from './logger';

/**
 * How long the Tauri shell waits for the sidecar to exit before it kills it, in milliseconds. The
 * shell sets it from `SHUTDOWN_GRACE` in `src-tauri/src/sidecar.rs`.
 */
export const SHUTDOWN_GRACE_ENV = 'MONGHOUL_SHUTDOWN_GRACE_MS';
/** Kept for the timeout's own log line and the log flush before the shell's kill. */
export const SHUTDOWN_MARGIN_MS = 300;
/** The deadline of a sidecar with no shell to name one: a run from source, a test, the smoke. */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;

/**
 * The graceful shutdown's own deadline: the shell's grace less the margin, so the sidecar times
 * out and logs it before the shell kills it. Half the grace when the grace is shorter than that.
 */
export function shutdownTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env[SHUTDOWN_GRACE_ENV] ?? '';
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) return DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const grace = Number(raw);
  return grace > SHUTDOWN_MARGIN_MS ? grace - SHUTDOWN_MARGIN_MS : Math.floor(grace / 2);
}

/**
 * Starts both watchers: the closed stdin of a real quit, and the orphan check for a parent that
 * died. `onGone` takes the reason it shows in the shutdown log.
 */
export function watchHost(onGone: (reason: string) => void): void {
  /*
   * The signal that actually arrives when the app quits. No SIGTERM or SIGINT handler runs in
   * production: the Tauri host ends this process with `Child::kill()` (SIGKILL on Unix,
   * `TerminateProcess` on Windows), which cannot be caught, so without this watcher
   * `gracefulShutdown` would never run. The host closes stdin and waits briefly first; stdin rather
   * than an HTTP route, because the host has no HTTP client and EOF works on every platform.
   * Skipped on a TTY, so a sidecar run from a terminal is not ended by it.
   */
  if (!process.stdin.isTTY) {
    process.stdin.on('end', () => onGone('stdin-closed'));
    process.stdin.on('close', () => onGone('stdin-closed'));
    process.stdin.resume();
  }

  // Orphan watchdog: if the parent process (Tauri) dies, exit the sidecar.
  // This is a safety net in case the job object (Windows) or signal propagation fails.
  const parentPid = process.ppid;
  if (parentPid && parentPid > 1) {
    const orphanCheck = setInterval(() => {
      try {
        // `process.kill(pid, 0)` throws if the process does not exist.
        process.kill(parentPid, 0);
      } catch {
        logger.warn({ parentPid }, 'Parent process gone — sidecar exiting');
        clearInterval(orphanCheck);
        onGone('orphan');
      }
    }, 5000);
    if (orphanCheck.unref) orphanCheck.unref();
  }
}
