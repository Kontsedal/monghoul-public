import { describe, expect, it } from 'bun:test';
import {
  abortOutcome,
  QueryCancelledError,
  QueryTimeoutError
} from '@sidecar/providers/run/abortReasons';

/**
 * A timeout and a Stop abort the same signal, and `signal.aborted` alone cannot tell them apart.
 * The abort reason decides the outcome, so a timeout can say that raising the connection's timeout
 * would help, and a Stop is logged as `cancelled`.
 */
describe('abortOutcome', () => {
  const abortedWith = (reason: unknown): AbortSignal => {
    const controller = new AbortController();
    controller.abort(reason);
    return controller.signal;
  };

  it('tells a timeout from a cancel on the same signal', () => {
    const timedOut = abortOutcome(abortedWith(new QueryTimeoutError(30000)), undefined);
    const cancelled = abortOutcome(abortedWith(new QueryCancelledError()), undefined);

    expect(timedOut.cancelled).toBe(false);
    expect(cancelled.cancelled).toBe(true);
    expect(timedOut.message).not.toBe(cancelled.message);
  });

  it('names the timeout in seconds and says what to raise', () => {
    const { message } = abortOutcome(abortedWith(new QueryTimeoutError(45000)), undefined);

    expect(message).toContain('45s');
    expect(message).toContain('Timeout Duration');
  });

  it('reports a run that was not aborted with its own error', () => {
    const controller = new AbortController();

    expect(abortOutcome(controller.signal, new Error('boom'))).toEqual({
      message: 'boom',
      cancelled: false
    });
    expect(abortOutcome(controller.signal, undefined)).toEqual({
      message: 'Unknown error',
      cancelled: false
    });
  });

  it('treats an abort with no recognised reason as a cancel', () => {
    // What `controller.abort()` with no argument produces: a `DOMException`, not our error.
    const controller = new AbortController();
    controller.abort();

    expect(abortOutcome(controller.signal, undefined)).toEqual({
      message: 'Operation cancelled',
      cancelled: true
    });
  });
});
