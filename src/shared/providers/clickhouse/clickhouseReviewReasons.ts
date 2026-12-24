/**
 * Why a ClickHouse write needs the user's review (PostgreSQL's are
 * `DESTRUCTIVE_REASON_LABELS`). The codes PostgreSQL also has keep its words.
 */
export type ClickhouseReviewReason =
  | 'no-where'
  | 'drop'
  | 'truncate'
  | 'drop-column'
  | 'modify-column'
  | 'mutation'
  | 'exchange'
  | 'or-replace'
  | 'deduplicate'
  | 'cleanup';

/** Each reason as the confirm's protection strip lists it. */
export const CLICKHOUSE_REVIEW_REASON_LABELS: Record<ClickhouseReviewReason, string> = {
  'no-where': 'every row (no WHERE)',
  drop: 'DROP',
  truncate: 'TRUNCATE',
  'drop-column': 'DROP COLUMN',
  'modify-column':
    'MODIFY COLUMN of a type, a TTL, an ALIAS, MATERIALIZED or EPHEMERAL, which can lose data',
  mutation: 'a mutation (ALTER UPDATE, DELETE or MATERIALIZE INDEX), which ClickHouse cannot undo',
  exchange: 'EXCHANGE TABLES',
  'or-replace': 'OR REPLACE',
  deduplicate: 'OPTIMIZE DEDUPLICATE',
  cleanup: 'OPTIMIZE CLEANUP, which removes the deleted rows for good'
};

/**
 * Whether the classifier's command is a mutation, which ClickHouse queues and runs on every part:
 * ALTER TABLE UPDATE, DELETE and MATERIALIZE INDEX. The executor waits for it and checks
 * `system.mutations` after the wait.
 */
export function isClickhouseMutationCommand(command: string | null): boolean {
  return (
    command === 'ALTER TABLE UPDATE' ||
    command === 'ALTER TABLE DELETE' ||
    command === 'ALTER TABLE MATERIALIZE INDEX'
  );
}
