/**
 * The words of a SQL draft's Format failure: the warning toast's title and its
 * detail line. The detail may quote a token of the user's
 * SQL; it is shown and never logged.
 */
import type { FormatSqlFailure } from '@shared/providers/sql/formatSql';

export const FORMAT_FAILED_TITLE = 'Could not format the SQL';
export const FORMAT_TOO_LONG_TEXT =
  'The text is too long to format. Select one statement and format that.';

export const FORMAT_TOO_DEEP_TEXT =
  'The text is nested too deep to format. Select one statement and format that.';

/** The toast's detail: the package's first line, the guard's refusal, or a size limit. */
export function formatFailureDetail(failure: FormatSqlFailure, detail: string): string {
  if (failure === 'too-long') return FORMAT_TOO_LONG_TEXT;
  return failure === 'too-deep' ? FORMAT_TOO_DEEP_TEXT : detail;
}
