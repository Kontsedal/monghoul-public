/** What a batch with a status per change says: its notices, and the changes that ended in part. */
import type {
  PgPreparedMutation,
  PgPreviewChange
} from '@shared/providers/postgresql/postgresqlEdit';
import {
  type SqlChangeStatus,
  type SqlResult,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import { changesOf } from './providerQuery.reviewView';

/** One change of a batch that ended in part, as the outcome lists it. */
export interface ChangeOutcomeLine {
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  status: SqlChangeStatus;
  /** The server's text of the status; it quotes no value. */
  detail: string | null;
  /** The row: its key values as the read showed them, or `New row`. */
  target: string;
}

/** A ClickHouse batch that ended in part: the server's text and each change's status. */
export interface PartialOutcome {
  message: string;
  changes: ChangeOutcomeLine[];
  /** The server's notices, such as the race the check cannot close (`ROW_RACE_TEXT`). */
  notes: string[];
}

/** A ClickHouse batch's notices, such as the race; none for a batch with no statuses. */
export const notesOf = (result: SqlResult): string[] =>
  result.changes ? (result.notices ?? []).map((notice) => notice.message) : [];

/** A batch that ended in part, from the result's statuses; null when it has none. */
export function partialOf(
  result: SqlResult,
  prepared: PgPreparedMutation,
  /** A change's row by name. */
  targetOf: (target: PgPreviewChange['target']) => string
): PartialOutcome | null {
  if (!result.changes) return null;
  const targets = new Map(changesOf(prepared).map((c) => [c.changeIndex, c.target]));
  const message = result.error?.message ?? WRITE_OUTCOME_UNKNOWN_TEXT;
  return {
    message,
    changes: result.changes.map((change) => {
      const target = targets.get(change.changeIndex);
      return {
        ...change,
        target: target === undefined ? `Change ${change.changeIndex + 1}` : targetOf(target)
      };
    }),
    // A notice the message already says (a queued mutation) is not said twice.
    notes: notesOf(result).filter((note) => !message.includes(note))
  };
}
