/**
 * One Redis console write with its durable receipt. The order is `recordedWrite`'s (`sql/writes/sqlRecordedWrite.ts`) with no
 * `commit-pending` phase, because a Redis command commits when the server runs it:
 *
 *   register -> lease -> recheck -> executing -> one socket write -> reply -> settle
 *
 * The run is the console's (`runRedisConsole`) on a connection of its own, with this file's step
 * before the send. The result says how the write ended, and the receipt keeps the same phase: a
 * reply is `committed`, an error reply or an unblocked wait `rolled-back` (the server changed
 * nothing), no reply after the send `unknown`, and nothing sent `not-dispatched`.
 */
import {
  REQUEST_CONFLICT,
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED
} from '@shared/providers/providerErrors';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import { logger } from '../../../platform/logger';
import type { ProviderRunContext } from '../../run/queryRunTypes';
import { RECEIPT_NOT_REGISTERED_TEXT } from '../../sql/writes/sqlRecordedWrite';
import { PROFILE_DELETED_TEXT, profileRecheck } from '../../sql/writes/sqlWriteRules';
import type {
  ProviderWriteReceiptsModel,
  ReceiptRegistration
} from '../../writes/providerWriteReceiptsModel';
import {
  type RedisConsoleDeps,
  type RedisRunInput,
  type RedisWriteStep,
  runRedisConsole
} from './redisConsoleRun';
import { redisReceiptResult } from './redisReceiptResult';

/** A write the recheck stopped before its send: it never ran. */
export const REDIS_PROFILE_CHANGED_TEXT =
  'The connection settings changed before the command was sent. Nothing changed.';
export const REDIS_PROFILE_DELETED_TEXT =
  'The connection was deleted before the command was sent. Nothing changed.';

export interface RedisWriteDeps extends RedisConsoleDeps {
  writeReceipts: Pick<ProviderWriteReceiptsModel, 'register' | 'markExecuting' | 'settle' | 'get'>;
  /** The profile's revision now, read with no await before the send. */
  currentRevision?: (connectionId: string) => number | null;
}

/** The phase a write's result stands for; `sent` says whether the receipt reached `executing`. */
export function redisWritePhase(result: RedisResult, sent: boolean): WriteOutcomePhase {
  if (result.writeOutcome === 'committed') return 'committed';
  if (result.status === 'unknown') return 'unknown';
  return sent ? 'rolled-back' : 'not-dispatched';
}

/**
 * Registers the receipt, runs the write and settles the receipt with the result's phase. A failed
 * registration sends nothing. `notSent` builds the result of a write that never went out.
 */
export async function runRedisWrite(
  input: RedisRunInput,
  ctx: ProviderRunContext,
  digest: string,
  deps: RedisWriteDeps,
  registration: ReceiptRegistration,
  notSent: (code: string, message: string) => RedisResult,
  check?: RedisWriteStep['check']
): Promise<RedisResult> {
  const receipts = deps.writeReceipts;
  const { operationId } = registration;
  let registered: boolean;
  try {
    registered = receipts.register(registration).registered;
  } catch (error) {
    logger.warn({ operationId, error: (error as Error)?.message }, 'A write receipt failed');
    return notSent(WRITE_NOT_RECORDED, RECEIPT_NOT_REGISTERED_TEXT);
  }
  // The coordinator answered an ID with a receipt from it; one here came in between.
  if (!registered) return notSent(REQUEST_CONFLICT, 'Another write holds this operation ID.');
  let sent = false;
  const result = await runRedisConsole(input, ctx, digest, deps, {
    ...(check ? { check } : {}),
    beforeSend: () => {
      const changed = profileRecheck(deps.currentRevision, input.profile.id, input.configRevision);
      if (changed !== null) {
        const message =
          changed === PROFILE_DELETED_TEXT
            ? REDIS_PROFILE_DELETED_TEXT
            : REDIS_PROFILE_CHANGED_TEXT;
        return { code: WRITE_NOT_COMMITTED, message };
      }
      let marked = false;
      try {
        marked = receipts.markExecuting(operationId);
      } catch {
        // The store failed before the send: nothing goes out.
      }
      if (!marked) return { code: WRITE_NOT_RECORDED, message: RECEIPT_NOT_REGISTERED_TEXT };
      sent = true;
      ctx.sent?.();
      return null;
    }
  });
  const phase = redisWritePhase(result, sent);
  try {
    receipts.settle(operationId, phase, { command: input.policy.command });
  } catch (error) {
    // The reply stays the answer; a restart reads the receipt as unknown.
    logger.warn(
      { operationId, error: (error as Error)?.message },
      'A write receipt did not settle'
    );
  }
  return result;
}

/**
 * The answer of a repeated operation ID from its receipt: the same request of the same requester
 * on the same target, or a conflict. Nothing runs again.
 */
export function recordedRedisResult(
  receipt: ReturnType<RedisWriteDeps['writeReceipts']['get']>,
  submitted: { digest: string; requesterId: string; connectionId: string; database: string },
  requestRevision: number | undefined
): RedisResult | 'conflict' | undefined {
  if (!receipt) return undefined;
  const same =
    receipt.submittedDigest === submitted.digest &&
    receipt.requesterId === submitted.requesterId &&
    receipt.targetConnectionId === submitted.connectionId &&
    receipt.targetDatabase === submitted.database;
  if (!same) return 'conflict';
  return redisReceiptResult(receipt, requestRevision === undefined ? {} : { requestRevision });
}
