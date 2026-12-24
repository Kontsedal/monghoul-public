/**
 * Server and driver errors of a PostgreSQL run as safe `ProviderError`s. A known SQLSTATE gets its
 * application code; any other is `DATABASE_ERROR` with the server's bounded message, not a guessed
 * class. Each text is at most 4 KiB of UTF-8. The server's position is a 1-based character index
 * into the text the run sent, and the error carries it as a UTF-16 offset into that text.
 */

import {
  CONNECTION_REFUSED,
  PROFILE_CONFLICT,
  PROVIDER_BUSY,
  STATEMENT_NOT_SUPPORTED
} from '@shared/providers/providerErrors';
import type { ProviderError } from '@shared/providers/sql/sqlResult';
import { refusedConnect } from '../../../operations/connectionFailure';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { SQL_MESSAGE_BYTES, utf8Prefix } from '../../sql/run/sqlResultSchema';
import { codePointToUtf16 } from '../statements/postgresqlParser';
import { CONNECT_TIMEOUT_TEXT } from './postgresqlConnect';

/** The fields `pg`'s `DatabaseError` carries that a run reads. */
interface ServerErrorFields {
  code?: string;
  message?: string;
  detail?: string;
  hint?: string;
  constraint?: string;
  position?: string;
}

const bounded = (text: string) => utf8Prefix(text, SQL_MESSAGE_BYTES).text;

/** How the run ended, which a 57014 alone does not say. */
export interface RunErrorContext {
  /** The run's deadline had passed when the error came. */
  deadlinePassed: boolean;
}

/** The application code of a SQLSTATE, or `DATABASE_ERROR`. */
function codeOf(sqlState: string, context: RunErrorContext): string {
  if (sqlState === '42601') return 'QUERY_SYNTAX';
  if (sqlState === '42501') return 'PERMISSION_DENIED';
  if (sqlState === '42P01') return 'RESOURCE_NOT_FOUND';
  if (sqlState === '3D000') return 'DATABASE_NOT_FOUND';
  if (sqlState.startsWith('28')) return 'AUTHENTICATION_FAILED';
  if (sqlState.startsWith('08')) return 'CONNECTION_LOST';
  // An administrator or a server shutdown ended the backend (57P01-57P03).
  if (sqlState.startsWith('57P')) return 'CONNECTION_LOST';
  // The idle-in-transaction timeout ends the session.
  if (sqlState === '25P03') return 'CONNECTION_LOST';
  // The server's statement timeout and a cancel both answer 57014, and the message is in the
  // server's language: the run's own deadline tells them apart.
  if (sqlState === '57014') return context.deadlinePassed ? 'QUERY_TIMEOUT' : 'QUERY_CANCELLED';
  return 'DATABASE_ERROR';
}

/** Whether an explicit new run of a read may help: a lost connection, a timeout, a full queue. */
const RETRYABLE = new Set(['CONNECTION_LOST', 'QUERY_TIMEOUT', PROVIDER_BUSY]);

/** The application errors a lease can answer, which keep their code. */
const APPLICATION_CODES = new Set([PROVIDER_BUSY, PROFILE_CONFLICT, STATEMENT_NOT_SUPPORTED]);

/**
 * A run's error as a `ProviderError`. `executedText` is the text the run sent; a position outside
 * it is dropped. An error with no SQLSTATE is a driver or socket error: a refused connect is
 * `CONNECTION_REFUSED`, a closed or reset connection `CONNECTION_LOST`, anything else
 * `DATABASE_ERROR`.
 */
export function providerErrorOf(
  error: unknown,
  executedText: string,
  context: RunErrorContext = { deadlinePassed: false }
): ProviderError {
  const fields = (error ?? {}) as ServerErrorFields;
  const message = bounded(
    typeof fields.message === 'string' && fields.message.length > 0
      ? fields.message
      : error instanceof Error
        ? error.name
        : 'The database answered an error.'
  );
  // Only a server ErrorResponse has a severity: a socket errno such as EPIPE is no SQLSTATE.
  const sqlState =
    typeof fields.code === 'string' &&
    /^[0-9A-Z]{5}$/.test(fields.code) &&
    typeof (fields as { severity?: unknown }).severity === 'string'
      ? fields.code
      : undefined;
  if (!sqlState) {
    if (typeof fields.code === 'string' && APPLICATION_CODES.has(fields.code)) {
      return { code: fields.code, message, retryable: RETRYABLE.has(fields.code) };
    }
    // A refused connect never opened a connection: nothing was sent, and a new run may help.
    if (refusedConnect('postgresql', error)) {
      return { code: CONNECTION_REFUSED, message, retryable: true };
    }
    // `pg` words a client the server or the network ended in a few ways, "not queryable" for a
    // client that already failed; a timed-out connect is the same for a read.
    const lost =
      /terminated|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EHOSTUNREACH|closed|socket|not queryable/i.test(
        message
      ) ||
      message === CONNECT_TIMEOUT_TEXT ||
      message === CONNECTION_CANCELLED;
    const code = lost ? 'CONNECTION_LOST' : 'DATABASE_ERROR';
    return { code, message, retryable: RETRYABLE.has(code) };
  }
  const code = codeOf(sqlState, context);
  const result: ProviderError = { code, message, retryable: RETRYABLE.has(code), sqlState };
  // A position one past the last character is the end of the input, which an editor still marks.
  const position = Number(fields.position);
  if (Number.isInteger(position) && position >= 1 && position - 1 <= [...executedText].length) {
    result.position = codePointToUtf16(executedText, position - 1);
  }
  if (typeof fields.detail === 'string') result.detail = bounded(fields.detail);
  if (typeof fields.hint === 'string') result.hint = bounded(fields.hint);
  if (typeof fields.constraint === 'string') result.constraint = bounded(fields.constraint);
  return result;
}
