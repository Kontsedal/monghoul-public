/**
 * What a Redis console's result area shows. Pure: the controller derives it from the tab's
 * stored result, and the cases test it with no controller. A restored result reads nothing from
 * the server.
 */
import {
  CONNECTION_REFUSED,
  QUERY_INTERRUPTED,
  STATEMENT_NOT_SUPPORTED,
  WRITE_DISABLED
} from '@shared/providers/providerErrors';
import type { UnavailableProviderResult } from '@shared/providers/providerTab';
import type { RedisError, RedisResult } from '@shared/providers/redis/redisResult';

/** The outcome the area shows for the console's last run. */
export type RedisOutcome =
  | { kind: 'never' }
  | { kind: 'unavailable'; reason: UnavailableProviderResult['unavailable'] }
  /** A stored result whose reply stayed off disk, read after a restart. */
  | { kind: 'notSaved'; result: RedisResult }
  | { kind: 'success'; result: RedisResult }
  | { kind: 'error'; result: RedisResult; error: RedisError }
  | { kind: 'timeout'; result: RedisResult; error: RedisError }
  | { kind: 'interrupted'; result: RedisResult; error: RedisError }
  | { kind: 'refused'; result: RedisResult; error: RedisError }
  | { kind: 'connectionLost'; result: RedisResult; error: RedisError }
  /** A write that went out with no reply after it: it may have run. */
  | { kind: 'unknown'; result: RedisResult; error: RedisError }
  /** A write that never went out, whatever ended it: nothing changed. */
  | { kind: 'notSent'; result: RedisResult; error: RedisError }
  | { kind: 'cancelled'; result: RedisResult };

const UNKNOWN_ERROR: RedisError = {
  code: 'QUERY_FAILED',
  message: 'The command failed.',
  retryable: false
};

/**
 * The outcome of a stored result, or `never` when the tab has none. A result of another database
 * than the tab's is `never`: the server clears it on a database change, and this holds anyway.
 */
export function redisOutcome(
  result: RedisResult | UnavailableProviderResult | undefined,
  database: string
): RedisOutcome {
  if (!result) return { kind: 'never' };
  if ('unavailable' in result) return { kind: 'unavailable', reason: result.unavailable };
  if (result.database !== database) return { kind: 'never' };
  if (result.status === 'cancelled') return { kind: 'cancelled', result };
  if (result.status === 'unknown') {
    return { kind: 'unknown', result, error: result.error ?? UNKNOWN_ERROR };
  }
  if (result.status === 'error') {
    const error = result.error ?? UNKNOWN_ERROR;
    if (result.writeOutcome === 'not-dispatched') return { kind: 'notSent', result, error };
    if (error.code === 'QUERY_TIMEOUT') return { kind: 'timeout', result, error };
    if (error.code === QUERY_INTERRUPTED) return { kind: 'interrupted', result, error };
    // A read-only or protected profile refuses a write before it is sent.
    if (error.code === STATEMENT_NOT_SUPPORTED || error.code === WRITE_DISABLED) {
      return { kind: 'refused', result, error };
    }
    if (error.code === 'CONNECTION_LOST') return { kind: 'connectionLost', result, error };
    return { kind: 'error', result, error };
  }
  // A committed write kept off disk still says it ran.
  if (result.rowsWithheld && result.writeOutcome !== 'committed') {
    return { kind: 'notSaved', result };
  }
  return { kind: 'success', result };
}

/** A shown result is a `Previous result`: of an older text revision, or an edit still waits. */
export function isPreviousResult(
  result: RedisResult,
  requestRevision: number,
  editPending: boolean
): boolean {
  if (result.requestRevision === undefined) return false;
  return editPending || result.requestRevision < requestRevision;
}

export type RedisErrorAction = 'copy' | 'retry' | 'showInEditor';

/**
 * The error panel of an outcome with an error. Its titles say "command", as the rest of
 * the console does.
 */
export interface RedisErrorPanel {
  title: string;
  /** The pill: the server's prefix, or a short code; none when interrupted or of a lost reply. */
  pill: string | null;
  message: string;
  actions: RedisErrorAction[];
  /**
   * The panel's tone: `warning` for a write that may have run, whose end is not known; `error`
   * else.
   */
  tone: 'error' | 'warning';
  /** The message is Monghoul's own sentence, read as prose, not a server's text. */
  prose: boolean;
}

/** What the panel of a write that never went out adds to its words. */
export const NOT_SENT_TEXT = 'Nothing was sent to the server.';

/** A refusal of the tokenizer names its line: "Line 2: This quote is not closed." */
const SYNTAX = /^Line [0-9]+: /;

export function errorPanelOf(
  outcome: Extract<RedisOutcome, { error: RedisError }>
): RedisErrorPanel {
  const { error } = outcome;
  switch (outcome.kind) {
    case 'timeout':
      return {
        title: 'Command timed out',
        pill: error.code,
        message: error.message,
        actions: ['copy', 'retry'],
        tone: 'error',
        prose: false
      };
    case 'interrupted':
      return {
        title: 'Command interrupted',
        pill: null,
        message: error.message,
        actions: ['copy', 'retry'],
        tone: 'error',
        prose: false
      };
    case 'refused':
      return {
        title: 'Not run',
        pill: 'NOT RUN',
        message: error.message,
        actions: SYNTAX.test(error.message) ? ['copy', 'showInEditor'] : ['copy'],
        tone: 'error',
        prose: false
      };
    case 'connectionLost':
      return {
        title: 'Connection lost',
        pill: error.code,
        message: error.message,
        actions: ['copy', 'retry'],
        tone: 'error',
        prose: false
      };
    // Nothing went out, so Retry is safe.
    case 'notSent':
      return {
        title: 'Not sent',
        pill: 'NOT SENT',
        message: `${error.message} ${NOT_SENT_TEXT}`,
        actions: ['copy', 'retry'],
        tone: 'error',
        prose: false
      };
    // No Retry: the write may have run, and it must not run twice. The SQL
    // draft's words and look: no code pill, the advice as prose, in the warning tone.
    case 'unknown':
      return {
        title: 'Write outcome unknown',
        pill: null,
        message: error.message,
        actions: ['copy'],
        tone: 'warning',
        prose: true
      };
    case 'error':
      // The connection never opened, so the command did not run and Retry is safe.
      if (error.code === CONNECTION_REFUSED) {
        return {
          title: 'Could not connect',
          pill: error.code,
          message: error.message,
          actions: ['copy', 'retry'],
          tone: 'error',
          prose: false
        };
      }
      if (error.code === 'CAPABILITY_UNAVAILABLE') {
        return {
          title: 'Not available',
          pill: error.code,
          message: error.message,
          actions: ['copy'],
          tone: 'error',
          prose: false
        };
      }
      return {
        title: 'Command Error',
        pill: error.prefix ?? error.code,
        message: error.message,
        actions: ['copy', 'retry'],
        tone: 'error',
        prose: false
      };
  }
}

/** The words of a stopped run: the headline and its detail. */
export function stopWordsOf(result: RedisResult): { title: string; detail: string } {
  const title = 'Command stopped.';
  const cancellation = result.cancellation;
  if (cancellation?.reason === 'closed') return { title, detail: 'The connection closed.' };
  switch (cancellation?.confirmation) {
    case 'server-confirmed':
      return { title, detail: 'The server confirmed the stop.' };
    case 'not-dispatched':
      return { title, detail: 'The command was not sent.' };
    default:
      // The `may-finish` notice says what the server may still do.
      return {
        title,
        detail: 'The server did not confirm the stop. Monghoul closed the connection.'
      };
  }
}

/** The words of a stored result whose reply stayed off disk. */
export const REDIS_NOT_SAVED_TEXT = 'Results were not saved. Run the command again to load them.';

/** The words of a stored result this build cannot read. */
export const REDIS_UNAVAILABLE_TEXT =
  'This result was saved by a newer version of Monghoul. Run the command again to see it here.';
