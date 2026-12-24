/**
 * The confirm of a key browser bulk action: MongoDB's write confirm with its strip, as every Redis
 * confirm (`redisWriteConfirm`). It says what runs,
 * with the count and the first keys: the message names the count, the strip's statement the first
 * keys one command a line, and the button the count again.
 *
 * A write-protected connection takes MongoDB's title "Write-Protected Connection"; another
 * connection's confirm is titled by the action. A pattern's count that stopped at a bound says
 * "at least", and a pattern's note says the run deletes the keys that match when it runs.
 */

import type { ConfirmOptions } from '@renderer/platform/services';
import {
  keysText,
  RD_BULK,
  type RedisBulkAction,
  type RedisBulkReview
} from '@shared/providers/redis/redisBulk';
import { redisBytesText, redisCliQuote } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { PROTECTED_WRITE_CONFIRM } from '../sql/sqlWriteConfirm';
import { REDIS_NO_UNDO_NOTE } from './redisWriteConfirm';

/** The note of a pattern's confirm: the count is not the set the run deletes. */
export const PATTERN_COUNT_NOTE =
  'The delete removes every key that matches when it runs, including keys made after this count.';

/** "1,234 Keys", for a button. */
const keysLabel = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'Key' : 'Keys'}`;

/** A key in the words of the list and Go to key. */
const keyText = (base64: string) => redisBytesText(bytesOfBase64(base64));

/**
 * The question of a pattern's confirm, and for a count that stopped at a bound its words: "at
 * least" the count, and which bound.
 */
function patternWords(
  action: Extract<RedisBulkAction, { kind: 'pattern' }>,
  review: RedisBulkReview
): { message: string; details?: string } {
  const db = `db${review.database}`;
  const typed = action.type ? ` and are of type ${action.type}` : '';
  const all = (action.pattern === '' || action.pattern === '*') && !action.type;
  if (review.counted === 'all') {
    return {
      message: all
        ? `Delete all ${keysText(review.keys)} of ${db}?`
        : `Delete the ${keysText(review.keys)} that match ${action.pattern}${typed} in ${db}?`
    };
  }
  const bound = review.counted === 'time' ? 'its time limit' : 'its key limit';
  return {
    message: all
      ? `Delete every key of ${db}?`
      : `Delete the keys that match ${action.pattern}${typed} in ${db}?`,
    details: `At least ${keysText(review.keys)} match. The count stopped at ${bound}.`
  };
}

/** The strip's statement: the first keys' commands, then how many more. */
function statementOf(action: RedisBulkAction, review: RedisBulkReview): string {
  const quoted = review.sample.map((key) => redisCliQuote(bytesOfBase64(key)));
  if (action.kind === 'pattern') {
    const match = action.pattern === '' || action.pattern === '*' ? '' : ` MATCH ${action.pattern}`;
    const type = action.type ? ` TYPE ${action.type}` : '';
    return [
      `SCAN 0${match} COUNT ${RD_BULK.scanCount}${type}`,
      'UNLINK of each key it finds. The first keys:',
      ...quoted
    ].join('\n');
  }
  const command =
    action.kind === 'expire'
      ? (key: string) => `EXPIRE ${key} ${action.seconds}`
      : (key: string) => `UNLINK ${key}`;
  const more = review.keys - quoted.length;
  return [
    ...quoted.map(command),
    ...(more > 0 ? [`and ${keysText(more)} more, one command a key`] : [])
  ].join('\n');
}

/**
 * The confirm of a review. `ttl` is the TTL in words for Set TTL, such as "1 hour".
 */
export function redisBulkConfirm(
  review: RedisBulkReview,
  action: RedisBulkAction,
  ttl?: string
): ConfirmOptions {
  const db = `db${review.database}`;
  const first = review.sample[0];
  let title: string;
  let message: string;
  let details: string | undefined;
  let confirmLabel: string;
  if (action.kind === 'expire') {
    title = 'Set TTL on Keys';
    message = `Set a TTL of ${ttl ?? `${action.seconds} seconds`} on ${keysText(review.keys)} in ${db}?`;
    confirmLabel = `Set TTL on ${keysLabel(review.keys)}`;
  } else if (action.kind === 'pattern') {
    title = 'Delete Keys';
    ({ message, details } = patternWords(action, review));
    confirmLabel = review.counted === 'all' ? `Delete ${keysLabel(review.keys)}` : 'Delete Keys';
  } else {
    title = 'Delete Keys';
    message =
      review.keys === 1 && first !== undefined
        ? `Delete ${keyText(first)} from ${db}?`
        : `Delete ${keysText(review.keys)} from ${db}?`;
    confirmLabel = `Delete ${keysLabel(review.keys)}`;
  }
  return {
    ...PROTECTED_WRITE_CONFIRM,
    title: review.writeProtected ? PROTECTED_WRITE_CONFIRM.title : title,
    message,
    ...(details ? { details } : {}),
    confirmLabel,
    note:
      action.kind === 'pattern'
        ? `${PATTERN_COUNT_NOTE} ${REDIS_NO_UNDO_NOTE}`
        : REDIS_NO_UNDO_NOTE,
    protection: {
      kind: review.writeProtected ? 'protected' : 'destructive',
      connectionName: review.connectionName,
      dbName: db,
      operations: review.reasonLabels,
      statement: statementOf(action, review)
    }
  };
}
