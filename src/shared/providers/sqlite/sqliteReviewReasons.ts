/**
 * Why a SQLite write needs the user's review. The codes PostgreSQL and ClickHouse also have keep their words.
 */
export type SqliteReviewReason = 'no-where' | 'drop' | 'drop-column' | 'vacuum';

/** Each reason as the confirm's protection strip lists it. */
export const SQLITE_REVIEW_REASON_LABELS: Record<SqliteReviewReason, string> = {
  'no-where': 'every row (no WHERE)',
  drop: 'DROP',
  'drop-column': 'DROP COLUMN, which rebuilds the table',
  vacuum: 'VACUUM, which rebuilds the whole file'
};
