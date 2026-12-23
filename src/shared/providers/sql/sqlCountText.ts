/**
 * Count rows of a SQL read: the statement wrapped in a count, which the user asks for with a
 * click, never by default, because it reads the whole statement.
 *
 * The statement goes inside a subquery with its trailing semicolons and blanks dropped. The `)` is
 * on its own line, so a trailing `--` comment of the statement cannot take it. ClickHouse names
 * its count function `count()` and needs no alias for the subquery.
 */

/** The commands a count wraps: a SELECT and its forms, never SHOW, EXPLAIN or a write. */
export const COUNTABLE_COMMANDS: ReadonlySet<string> = new Set(['SELECT', 'VALUES', 'TABLE']);

/** Why Count rows is refused for a statement that is not a plain read. */
export const NOT_COUNTABLE_TEXT = 'Count rows counts a SELECT only.';

export function sqlCountText(providerId: string, text: string): string {
  const statement = text.replace(/[\s;]+$/u, '');
  return providerId === 'clickhouse'
    ? `SELECT count() AS count FROM (\n${statement}\n)`
    : `SELECT count(*) AS count FROM (\n${statement}\n) AS monghoul_count`;
}
