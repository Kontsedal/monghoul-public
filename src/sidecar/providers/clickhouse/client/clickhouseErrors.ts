/**
 * ClickHouse's error text. The HTTP interface answers an error as
 * `Code: 62. DB::Exception: Syntax error: failed at position 1 (SELEC): ... (SYNTAX_ERROR)
 * (version 26.8.34.13 (official build))`, with the code also in the `X-ClickHouse-Exception-Code`
 * header. A streamed read that fails after its first rows ends its body with an exception block
 * instead (`clickhouseRows.ts`), which holds the same text.
 */

/** The most characters of a server message the app keeps. */
const SERVER_MESSAGE_CHARS = 4000;

/** One server error: the code, its name, the message and a syntax error's 1-based position. */
export interface ClickhouseServerErrorFields {
  readonly code: number;
  /** The code's name, such as `SYNTAX_ERROR`, or null when the text has none. */
  readonly codeName: string | null;
  readonly message: string;
  /** The 1-based position in the statement of a syntax error, or null. */
  readonly position: number | null;
}

export class ClickhouseServerError extends Error implements ClickhouseServerErrorFields {
  readonly code: number;
  readonly codeName: string | null;
  readonly position: number | null;

  constructor(fields: ClickhouseServerErrorFields) {
    super(fields.message);
    this.name = 'ClickhouseServerError';
    this.code = fields.code;
    this.codeName = fields.codeName;
    this.position = fields.position;
  }
}

/**
 * A body that broke while the server sent it: the server closes the connection after a
 * read fails, and the reset can drop the exception block. The read is then an error, never a
 * complete result.
 */
export class ClickhouseStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClickhouseStreamError';
  }
}

/** The text of a body that broke with no exception block. */
export const STREAM_BROKEN_TEXT =
  'The server closed the connection while it sent the result, so the result is not complete.';

/** Codes the app answers by name (from the server's `ErrorCodes`). */
export const CLICKHOUSE_CODES = {
  UNKNOWN_TABLE: 60,
  SYNTAX_ERROR: 62,
  READONLY: 164,
  TOO_MANY_ROWS: 158,
  TIMEOUT_EXCEEDED: 159,
  QUERY_WAS_CANCELLED: 394,
  ACCESS_DENIED: 497,
  AUTHENTICATION_FAILED: 516,
  UNKNOWN_DATABASE: 81,
  SETTING_CONSTRAINT_VIOLATION: 452,
  UNKNOWN_SETTING: 115,
  /** An error of the operating system, such as `errno: 36, strerror: File name too long`. */
  SYSTEM_ERROR: 425
} as const;

const HEAD = /^\s*Code:\s*(\d+)\.\s*(?:DB::Exception:\s*)?/;
const TAIL = /\s*\(([A-Z][A-Z0-9_]*)\)\s*(?:\(version [^)]*(?:\([^)]*\))?\))?\s*$/;
const POSITION = /failed at position (\d+)/;
// The syntax error's list of what the parser expected is long and helps nobody in the app.
const EXPECTED = /\.\s*Expected one of:[\s\S]*$/;

/**
 * Parses the server's error text. `headerCode` is the `X-ClickHouse-Exception-Code` header's
 * value, used when the text has no `Code:` head.
 */
export function parseServerError(
  text: string,
  headerCode: number | null = null
): ClickhouseServerError {
  const trimmed = text.trim();
  const head = HEAD.exec(trimmed);
  const code = head ? Number(head[1]) : (headerCode ?? 0);
  let rest = head ? trimmed.slice(head[0].length) : trimmed;
  const tail = TAIL.exec(rest);
  const codeName = tail ? (tail[1] ?? null) : null;
  if (tail) rest = rest.slice(0, tail.index);
  // Only a syntax error has a position and the parser's list; another error's text may hold the
  // same words (a `throwIf` message), and it stays as the server wrote it.
  const syntax = code === CLICKHOUSE_CODES.SYNTAX_ERROR;
  const position = syntax ? POSITION.exec(rest) : null;
  if (syntax) rest = rest.replace(EXPECTED, '.');
  const message =
    rest.length > SERVER_MESSAGE_CHARS ? `${rest.slice(0, SERVER_MESSAGE_CHARS)}…` : rest;
  return new ClickhouseServerError({
    code,
    codeName,
    message: message || `The server answered with error code ${code}.`,
    position: position ? Number(position[1]) : null
  });
}
