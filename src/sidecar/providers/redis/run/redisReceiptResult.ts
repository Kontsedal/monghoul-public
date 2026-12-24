/**
 * A Redis write's result from its receipt alone. A repeated operation ID answers from the receipt,
 * and nothing runs again. The receipt keeps the command's name and its phase, and never a reply:
 * an INCR's reply is a value.
 *
 * The phases of a Redis write: `committed` is a reply that came (an EXEC array with an error in
 * it too); `rolled-back` is an error reply, so the server changed nothing; `not-dispatched` is a
 * write that never went out; `unknown` is a write that went out with no reply after it.
 */

import {
  WRITE_NOT_SENT,
  WRITE_OUTCOME_UNKNOWN,
  WRITE_ROLLED_BACK
} from '@shared/providers/providerErrors';
import { REDIS_RESULT_VERSION, type RedisResult } from '@shared/providers/redis/redisResult';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import { recoveredPhase } from '../../writes/writeReceiptResult';

/** The text of a write that went out with no reply after it: the receipt keeps no cause. */
export const REDIS_UNKNOWN_TEXT =
  "Monghoul did not get the server's reply, so the command may have run. Check the keys before you run it again.";
/** The text of a write that passed its time limit after it went out. */
export const REDIS_UNKNOWN_TIME_TEXT =
  'The command passed its time limit after it was sent, so it may have run. Check the keys before you run it again.';
/** The text of a write that a Stop ended after it went out. */
export const REDIS_UNKNOWN_STOP_TEXT =
  'Stop came after the command was sent, so it may have run. Check the keys before you run it again.';
/** The text of a write whose reply came past the reader's bounds. */
export const REDIS_UNKNOWN_LIMIT_TEXT =
  'The server answered, but the reply was too large to read, so Monghoul cannot say how the command ended. Check the keys before you run it again.';
/**
 * The text of a write that changed nothing, read from its receipt: an error reply, or a wait the
 * server unblocked.
 */
export const REDIS_RECORDED_REFUSED_TEXT = 'This write did not change anything.';
/** The text of a write that never went out, read from its receipt. */
export const REDIS_RECORDED_NOT_SENT_TEXT =
  'This write was not sent to the server. Nothing changed.';

/** The result a Redis receipt stands for. A receipt still unfinished reads as a restart does. */
export function redisReceiptResult(
  receipt: Pick<
    WriteReceipt,
    'operationId' | 'requestDigest' | 'targetDatabase' | 'phase' | 'command' | 'createdAt'
  >,
  run: { requestRevision?: number } = {}
): RedisResult {
  const phase = recoveredPhase(receipt.phase);
  const base: RedisResult = {
    version: REDIS_RESULT_VERSION,
    providerId: 'redis',
    operationId: receipt.operationId,
    requestDigest: receipt.requestDigest,
    status: 'success',
    executedAt: new Date(receipt.createdAt).toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    database: receipt.targetDatabase,
    ...(run.requestRevision !== undefined ? { requestRevision: run.requestRevision } : {}),
    ...(receipt.command !== null ? { command: receipt.command } : {}),
    commandClass: 'write',
    completeness: { complete: true, reason: 'complete' }
  };
  if (phase === 'committed') return { ...base, writeOutcome: 'committed' };
  if (phase === 'rolled-back') {
    return {
      ...base,
      status: 'error',
      error: { code: WRITE_ROLLED_BACK, message: REDIS_RECORDED_REFUSED_TEXT, retryable: false }
    };
  }
  if (phase === 'not-dispatched') {
    return {
      ...base,
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { code: WRITE_NOT_SENT, message: REDIS_RECORDED_NOT_SENT_TEXT, retryable: false }
    };
  }
  return {
    ...base,
    status: 'unknown',
    writeOutcome: 'unknown',
    error: { code: WRITE_OUTCOME_UNKNOWN, message: REDIS_UNKNOWN_TEXT, retryable: false }
  };
}
