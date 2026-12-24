/**
 * The window of a ClickHouse read: which reads the server's `offset` setting pages, and the
 * refusal of a window past the client skip's bound.
 */
import { STATEMENT_NOT_SUPPORTED } from '@shared/providers/providerErrors';
import { SQL_PAGE_SKIP_MAX_ROWS } from '@shared/providers/sql/sqlLimits';
import type { ProviderError } from '@shared/providers/sql/sqlResult';

/**
 * A window the client skip reads, past its bound: a `readonly = 1` user, a statement the
 * `offset` setting does not page, or a settings constraint that refuses it.
 */
export const CLIENT_SKIP_TEXT = `Monghoul reads past these rows itself, because the server's offset setting does not apply here, and it does so for at most ${SQL_PAGE_SKIP_MAX_ROWS.toLocaleString('en-US')} rows. Add a WHERE to read rows past that.`;

/**
 * Whether the server's `offset` setting pages a read: a SELECT
 * (a WITH is one) or a SHOW. DESCRIBE and EXPLAIN ignore it, and a text with its own `SETTINGS`
 * that names `offset` sets it over the request's, so those use the client skip, whose rows are
 * right for any statement. A comment or a string that names it only costs the faster path.
 */
export function offsetBySetting(command: string, text: string): boolean {
  return (
    (command === 'SELECT' || command === 'SHOW') && !/\bSETTINGS\b[\s\S]*\boffset\b/i.test(text)
  );
}

/** The refusal of a window past the client skip's bound. */
export const skipBoundError = (): ProviderError => ({
  code: STATEMENT_NOT_SUPPORTED,
  message: CLIENT_SKIP_TEXT,
  retryable: false
});
