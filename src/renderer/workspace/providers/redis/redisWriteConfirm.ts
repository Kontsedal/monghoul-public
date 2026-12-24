/**
 * MongoDB's write confirm for a Redis console write: the same dialog as SQL's through its strip,
 * never a lookalike. A write on a write-protected
 * connection asks with MongoDB's words; a write that can delete or replace data asks with its own
 * heading. The strip names the connection, the database, the reasons and the exact commands.
 */

import type { ConfirmOptions } from '@renderer/platform/services';
import type {
  RedisPlanCheckKind,
  RedisWriteReview
} from '@shared/providers/redis/redisWriteReview';
import { PROTECTED_WRITE_CONFIRM } from '../sql/sqlWriteConfirm';

/** Redis runs each command when it gets it: no transaction to roll back. */
export const REDIS_NO_UNDO_NOTE = 'Redis cannot undo a write.';

/** What an inspector plan's confirm adds. */
export const PLAN_CHECK_TEXT =
  'Monghoul checks the values it read against the key before it writes, and writes nothing if another client changed them. A value changed and set back is not seen.';

/** What each kind of inspector plan's confirm adds. */
export const PLAN_CHECK_WORDS: Readonly<Record<RedisPlanCheckKind, string>> = {
  values: PLAN_CHECK_TEXT,
  key: 'Monghoul checks that the key still has its type before it writes.',
  absent: 'Monghoul checks that no key has this name before it writes.'
};

/** What the second confirm of one Run says first: it is not the same click. */
export const REVIEW_AGAIN_TEXT = 'The keys changed after you confirmed. Read the reasons again.';

/** "1 command", "3 commands". */
const commandsText = (count: number) => `${count} ${count === 1 ? 'command' : 'commands'}`;

/**
 * The confirm a Redis write's review shows; `again` for the review after a reviewed send was
 * refused for new reasons.
 */
export function redisWriteConfirm(review: RedisWriteReview, again = false): ConfirmOptions {
  // A block's count leaves out MULTI and EXEC, the words around the commands.
  const block = review.command === 'MULTI' ? commandsText(review.commands - 2) : null;
  // One after another: Redis runs the rest when one fails.
  const opening = block ? `This block runs ${block}, one after another, and` : 'This command';
  const question = review.writeProtected
    ? `${opening} writes to a write-protected database. Execute it anyway?`
    : `${opening} ${block ? 'at least one ' : ''}can delete or overwrite data. Execute it anyway?`;
  const message = again ? `${REVIEW_AGAIN_TEXT} ${question}` : question;
  return {
    ...PROTECTED_WRITE_CONFIRM,
    ...(review.writeProtected ? {} : { title: 'Destructive Write' }),
    message,
    ...(review.checked ? { details: PLAN_CHECK_WORDS[review.checked] } : {}),
    note: REDIS_NO_UNDO_NOTE,
    protection: {
      kind: review.writeProtected ? 'protected' : 'destructive',
      connectionName: review.connectionName,
      dbName: `db${review.database}`,
      // A block names its commands, never MULTI, which writes nothing.
      operations:
        review.reasonLabels.length > 0
          ? review.reasonLabels
          : [block ? review.commandNames.join(', ') : review.command],
      statement: review.text
    }
  };
}
