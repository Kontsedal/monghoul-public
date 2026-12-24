/**
 * The stop of a PostgreSQL read. A stop does not end the client at once. The run waits for the step in
 * flight; when its statement went out, it asks the server to cancel it through the context's
 * control client; then it cleans the transaction up. All of it ends within the 2 s grace. A run
 * that got through is `server-confirmed` and gives its client back; one that did not ends its
 * client and is `client-disconnected`. A run whose statement never went out is `not-dispatched`.
 *
 * The lease stays held until the cancel and the cleanup settle, so a late cancel signal cannot
 * reach a later run on the same backend, and `cancelRun` matches the backend's start and the
 * transaction's start.
 */
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import type pg from 'pg';
import type { PostgresqlLease } from '../client/postgresqlLeases';
import { cancelRun, type RunIdentity } from './postgresqlRunIdentity';

/** The rejection of a step that a stop ended; the step's own query goes on until it settles. */
export const RUN_STOPPED: unique symbol = Symbol('the PostgreSQL run stopped');

/** The step in flight and the open portal of one run. */
export class StepTracker {
  /** The query of the last step, until it settles. */
  inFlight: Promise<unknown> | null = null;
  /** A cursor that is open: a stop between batches closes it before the cleanup. */
  portal: { close(): Promise<void> } | null = null;

  /** `promise`, or `RUN_STOPPED` when `signal` aborts first; the promise goes on either way. */
  step<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    promise.catch(() => {});
    this.inFlight = promise;
    const settled = () => {
      if (this.inFlight === promise) this.inFlight = null;
    };
    promise.then(settled, settled);
    if (signal.aborted) return Promise.reject(RUN_STOPPED);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(RUN_STOPPED);
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  }
}

/** `promise`, or a rejection after `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The PostgreSQL stop passed its grace.')), ms);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * The cancel, on the control client, in a transaction whose own `statement_timeout` is the grace:
 * a control client that the deadline destroys leaves no query running on the server, and a
 * session setting would reach other clients through a pooler.
 */
async function cancelOnServer(
  control: pg.Client,
  identity: RunIdentity,
  graceMs: number,
  stillActive: () => boolean = () => true
): Promise<'signal-sent' | 'no-match'> {
  await control.query('BEGIN');
  try {
    await control.query("SELECT pg_catalog.set_config('statement_timeout', $1, true)", [
      String(graceMs)
    ]);
    // The last check before the signal: a step that ended meanwhile needs none.
    const sent = stillActive() ? await cancelRun(control, identity) : 'no-match';
    await control.query('COMMIT');
    return sent;
  } catch (error) {
    await control.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export type StopConfirmation = 'not-dispatched' | 'server-confirmed' | 'client-disconnected';

export interface StopState {
  lease: PostgresqlLease;
  tracker: StepTracker;
  /** The run's identity, once `beginRunSession` answered. */
  identity: RunIdentity | null;
  /** The user's statement went out. */
  dispatched: boolean;
  /** BEGIN went out, so a transaction may be open. */
  begun: boolean;
  /** The cleanup of a failed run; true when it worked. */
  cleanup(): Promise<boolean>;
  graceMs?: number;
}

/**
 * Settles a stopped run within the grace: the server cancel when the statement went
 * out, the end of the step in flight, the portal's close and the cleanup. The client goes back
 * only when all of them worked; else it ends.
 */
export async function settleStop(state: StopState): Promise<StopConfirmation> {
  const graceMs = state.graceMs ?? PG_CANCEL_GRACE_MS;
  const end = Date.now() + graceMs;
  const left = () => Math.max(0, end - Date.now());
  const inFlight = state.tracker.inFlight;
  // The settle is over: a control command still in the queue sends nothing.
  let over = false;
  let ok = true;
  // Recheck: a step that settled already needs no cancel.
  if (state.dispatched && inFlight && state.identity) {
    const identity = state.identity;
    // The command waits behind other control commands; when its turn comes it checks again that
    // the settle still runs and the step is still in flight, before any SQL.
    const stillActive = () => !over && state.tracker.inFlight === inFlight;
    try {
      await within(
        state.lease.control(async (control) =>
          stillActive()
            ? cancelOnServer(control, identity, Math.max(1, left()), stillActive)
            : 'no-match'
        ),
        left()
      );
    } catch {
      // A failed cancel keeps the stop: the step still gets the rest of the grace to end, and
      // the client ends at the grace when it does not.
    }
  }
  if (inFlight) {
    ok = await within(
      inFlight.then(
        () => true,
        () => true
      ),
      left()
    ).catch(() => false);
  }
  const portal = state.tracker.portal;
  if (ok && portal) {
    ok = await within(
      portal.close().then(
        () => true,
        () => true
      ),
      left()
    ).catch(() => false);
  }
  if (ok && state.begun) ok = await within(state.cleanup(), left()).catch(() => false);
  over = true;
  state.lease.release(ok);
  if (!state.dispatched) return 'not-dispatched';
  return ok ? 'server-confirmed' : 'client-disconnected';
}
