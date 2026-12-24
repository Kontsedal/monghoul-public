/**
 * Why a run's `AbortController` was aborted.
 *
 * `signal.aborted` alone cannot tell a timeout from the user pressing Stop. A query the
 * connection's timeout killed must say so, because raising the timeout would help, and it must
 * not be written to the operation log as `cancelled`.
 *
 * The reason is passed to `abort()` and read back off `signal.reason`, which is why these are
 * classes rather than message strings: the message has to carry the number, and matching on a
 * message that carries a number is how the next edit breaks the check.
 */

/** The connection's Timeout Duration elapsed. Not the user's doing, and not a cancel. */
export class QueryTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(
      `Query timed out after ${Math.round(timeoutMs / 1000)}s. Raise Timeout Duration in the connection's Advanced settings to allow longer queries.`
    );
    this.name = 'QueryTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** Why a run was cancelled. MongoDB reads only the class. */
export type CancelReason = 'user' | 'superseded' | 'profile-change' | 'shutdown';

/**
 * The user pressed Stop, or closed the tab the run belonged to; or a newer run of the tab, an
 * edit of the profile or the shutdown stopped it, as `stopReason` says.
 */
export class QueryCancelledError extends Error {
  readonly stopReason: CancelReason;

  constructor(stopReason: CancelReason = 'user') {
    super('Operation cancelled');
    this.name = 'QueryCancelledError';
    this.stopReason = stopReason;
  }
}

/** Added to the stop or timeout text of a run that sent a write before it stopped. */
export const STOPPED_AFTER_WRITE_TEXT =
  'It sent a write first, so some changes may be saved. Check the database before you run it again.';

/** Added to the driver's text when the connection closed before a write's reply came. */
export const REPLY_LOST_TEXT =
  'The connection closed before the server answered, so the write may be saved. Check the database before you run it again.';

/**
 * The outcome of a run that did not succeed. A run that sent a write and then stopped, by Stop, a
 * newer run or the deadline, is `unknown`, and so is one whose reply was lost. A cancel, a timeout
 * or a failure would read as nothing saved and invite a second run.
 */
export function endedOutcome(
  signal: AbortSignal,
  error: unknown,
  run: { mayHaveWritten: boolean; replyLost: boolean }
): { status: 'error' | 'cancelled' | 'unknown'; message: string } {
  const { message, cancelled } = abortOutcome(signal, error);
  const said = message.replace(/\.$/, '');
  if (signal.aborted && run.mayHaveWritten) {
    return { status: 'unknown', message: `${said}. ${STOPPED_AFTER_WRITE_TEXT}` };
  }
  if (run.mayHaveWritten && run.replyLost) {
    return { status: 'unknown', message: `${said}. ${REPLY_LOST_TEXT}` };
  }
  return { status: cancelled ? 'cancelled' : 'error', message };
}

/** What a settled run should say and record, given its signal. */
export function abortOutcome(
  signal: AbortSignal,
  error: unknown
): { message: string; cancelled: boolean } {
  const reason = signal.aborted ? signal.reason : undefined;
  if (reason instanceof QueryTimeoutError) return { message: reason.message, cancelled: false };
  if (signal.aborted) return { message: new QueryCancelledError().message, cancelled: true };
  return { message: (error as Error)?.message || 'Unknown error', cancelled: false };
}
