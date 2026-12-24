/**
 * The marks a stored Redis command holds where it hid a part:
 * `<hidden>` for a credential, `<N bytes>` for an argument, and `<+N bytes>` for the cut end of a
 * long key, as `redactRedisText` writes them. A console opened from the log or the trail holds
 * those marks, so it says to replace them before a run.
 */

const MARK = /<hidden>|<\d+ bytes?>|<\+\d+ bytes>/;

/** Whether a stored command text holds a part that was hidden when it was logged. */
export function hasHiddenRedisParts(text: string): boolean {
  return MARK.test(text);
}

/** The note of a console opened from a stored command with hidden parts. */
export const REDACTED_COMMAND_TEXT =
  'Values in this command were hidden when it was logged. Each shows as <N bytes> or <hidden>. Replace them before you run it.';
