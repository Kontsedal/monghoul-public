import { logger } from '../platform/logger';

/**
 * Report how long the event loop was blocked, and by which query. Query code shares the event loop
 * with the sidecar's HTTP server, so CPU work after an async boundary blocks the abort timer, Stop
 * and every request; before this probe the app froze with nothing in the log. Nothing inside the
 * isolate can interrupt it, so this only reports, and only a stall that ended (it measures a
 * timer's lateness).
 */

const PROBE_INTERVAL_MS = 1_000;

/**
 * Lateness worth a log line.
 *
 * A timer is always a little late, and a garbage collection pause or a heavy serialization can
 * cost a few hundred milliseconds without anything being wrong. One second of lateness on top of
 * the interval is past anything ordinary.
 */
const STALL_THRESHOLD_MS = 1_000;

/** What the loop was running when the probe was scheduled. */
interface RunningQuery {
  operationId: string;
  connectionId: string;
  dbName: string;
  startedAt: number;
}

/*
 * Keyed by a token this module owns, not by `operationId`. Two `watchQuery` calls can carry the
 * same id, and the first `stop` must not evict the second's entry: a stall during the surviving
 * query would then report `runningQueries: 0`.
 */
const running = new Map<symbol, RunningQuery>();
let timer: ReturnType<typeof setInterval> | null = null;
let expectedAt = 0;

/**
 * Name a query as running, so a stall can be attributed to it.
 *
 * Returns the function that clears it. The caller runs that in a `finally`, because a query that
 * threw is as finished as one that returned.
 */
export function watchQuery(query: RunningQuery): () => void {
  const token = Symbol(query.operationId);
  running.set(token, query);
  return () => {
    running.delete(token);
  };
}

/** Start the probe. Safe to call twice; the second call does nothing. */
export function startEventLoopStallWatch(): void {
  if (timer) return;
  expectedAt = Date.now() + PROBE_INTERVAL_MS;
  timer = setInterval(() => {
    const now = Date.now();
    const lateBy = now - expectedAt;
    expectedAt = now + PROBE_INTERVAL_MS;
    if (lateBy < STALL_THRESHOLD_MS) return;

    // The queries that were running when the probe should have fired. A stall with none of them
    // came from somewhere else in the sidecar, and saying so is the point of reporting the count.
    const blocked = Array.from(running.values()).filter((q) => q.startedAt <= now - lateBy);
    logger.warn(
      {
        lateByMs: lateBy,
        runningQueries: blocked.length,
        queries: blocked.map((q) => ({
          operationId: q.operationId,
          connectionId: q.connectionId,
          dbName: q.dbName,
          ranForMs: now - q.startedAt
        }))
      },
      'The event loop was blocked, so timers and requests could not be served'
    );
  }, PROBE_INTERVAL_MS);
  // The probe must not be the reason the process stays alive.
  timer.unref?.();
}

/** Stop the probe and forget every query. Used by tests and by shutdown. */
export function stopEventLoopStallWatch(): void {
  if (timer) clearInterval(timer);
  timer = null;
  running.clear();
}
