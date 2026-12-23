/**
 * A refused typed password on a client error. Its own module with no import, so a run module can
 * read it without the deps cycle.
 */

/**
 * The server's words when it refused the password the user typed: the sidecar puts
 * them on a `PASSWORD_REQUIRED` error's data. Undefined for a first-time prompt.
 */
export function refusedPasswordText(error: unknown): string | undefined {
  const refused = (error as { data?: { passwordRefused?: unknown } } | null)?.data?.passwordRefused;
  return typeof refused === 'string' && refused !== '' ? refused : undefined;
}
