/**
 * A run's wait for an admission slot. PostgreSQL holds four user leases a profile and
 * sixteen in all (`PostgresqlAdmission`); ClickHouse holds four requests a profile
 * (`ClickhouseContexts`). A run past them waits in a queue, and its tab and its operation row say
 * "Waiting for a slot" until it takes one.
 *
 * The coordinator registers the wait of each run under the run's abort signal (`watchAdmission`).
 * The queues already take that signal, so they find the wait with `admissionWaitOf` and need no
 * other argument on the way down. A signal that a caller wrapped, such as `AbortSignal.any`, has
 * no wait: that request waits with no mark. MongoDB has no admission queue, so it never waits.
 */

/** The two ends of one wait. Each never throws. */
export interface AdmissionWait {
  /** The request joined the queue. */
  start(): void;
  /** The request left the queue: it took a slot, or it stopped or failed while it waited. */
  end(): void;
}

const waits = new WeakMap<AbortSignal, AdmissionWait>();

/** From now on a queue that gets `signal` reports its wait to `wait`. */
export function watchAdmission(signal: AbortSignal, wait: AdmissionWait): void {
  waits.set(signal, wait);
}

/** Stops the reports for `signal`: its run ended. */
export function unwatchAdmission(signal: AbortSignal): void {
  waits.delete(signal);
}

/** The wait registered for `signal`, if any. */
export function admissionWaitOf(signal: AbortSignal | undefined): AdmissionWait | undefined {
  return signal === undefined ? undefined : waits.get(signal);
}
