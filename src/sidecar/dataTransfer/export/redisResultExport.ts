/**
 * The export of a Redis console's stored result.
 *
 * The sidecar reads the result itself, by the console tab and the operation that wrote it, and
 * never runs the command again: a Redis read can be slow or block, the tab's last command may be a
 * write, and a run needs the password. The stored reply is already scrubbed. A result a
 * later run replaced is refused with `RESULT_CHANGED_TEXT`; a result with no reply, or whose reply
 * stayed off disk, cannot export; a reply with no table exports as JSON only; a cut value exports
 * only after the user confirms. Each export writes one log row, `transfer` / `export` from the
 * tab, with the count and no command.
 */
import { writeFile } from 'node:fs/promises';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import {
  redisExportCount,
  redisExportFormats,
  redisReplyJsonText,
  redisResultHasCut
} from '@shared/providers/redis/redisResultExport';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';
import type { ActivityFinish } from '../../operations/operationLogsService';
import { logger, serializeError } from '../../platform/logger';
import { docCountBucket, durationBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import { writeThroughPart } from './partFile';
import type { QueryExportResult } from './queryResultExportService';
import { RESULT_CHANGED_TEXT } from './resultExportSource';
import {
  CUT_VALUES_TEXT,
  type SqlResultExportDeps,
  type SqlResultExportInput,
  writeTabular
} from './sqlResultExport';

/** The refusal of a console tab that is gone. */
export const CONSOLE_CLOSED_TEXT = 'The console tab was closed.';

/** The refusal of a result whose reply the profile kept off disk and this session no longer has. */
export const REPLY_NOT_SAVED_TEXT =
  "This result's reply was not saved, so it cannot be exported. Run the command again to export it.";

/** The refusal of a result with no reply: an error, a stop. */
export const NO_REPLY_TEXT = 'This result has no reply to export.';

/** The refusal of a flat format for a reply with no table. */
export const JSON_ONLY_TEXT = 'This reply has no table, so it exports as JSON only.';

/** The console and its result, or a refusal before anything is written. */
async function resultOf(
  deps: SqlResultExportDeps,
  input: SqlResultExportInput
): Promise<{ tab: RedisTab; result: RedisResult }> {
  const stored = await deps.workspaceModel.getTab(input.tabId);
  if (
    stored?.type !== 'redis' ||
    stored.view !== 'console' ||
    !(await deps.workspaceModel.isTabOpen(stored.id))
  ) {
    throw new TRPCError({ code: 'NOT_FOUND', message: CONSOLE_CLOSED_TEXT });
  }
  const result = stored.result;
  if (!result || 'unavailable' in result || result.operationId !== input.operationId) {
    throw new TRPCError({ code: 'CONFLICT', message: RESULT_CHANGED_TEXT });
  }
  if (result.rowsWithheld) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: REPLY_NOT_SAVED_TEXT });
  }
  if (result.status !== 'success' || !result.reply) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: NO_REPLY_TEXT });
  }
  if (!redisExportFormats(result).includes(input.format)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: JSON_ONLY_TEXT });
  }
  if (!input.acceptCut && redisResultHasCut(result)) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: CUT_VALUES_TEXT });
  }
  return { tab: stored, result };
}

/**
 * Check the console's result, then write it to the granted path and record it. A refused result
 * writes no file and no log row. A log row that cannot be written does not fail a written file.
 */
export async function exportRedisResult(
  deps: SqlResultExportDeps,
  input: SqlResultExportInput,
  redeemPath: () => string
): Promise<QueryExportResult> {
  const { tab, result } = await resultOf(deps, input);
  const filePath = redeemPath();
  const profile = await deps.profileOf(tab.connectionId).catch(() => undefined);
  const logs = deps.operationLogsModel.owner;
  const operationId = nanoid();
  const started = performance.now();
  let logBegun = false;
  try {
    logs.begin({
      operationId,
      state: 'running',
      providerId: 'redis',
      category: 'transfer',
      action: 'export',
      origin: 'user',
      source: 'tab',
      connectionId: tab.connectionId,
      target: {
        kind: 'saved',
        version: 1,
        profileId: tab.connectionId,
        configRevision: profile?.configRevision ?? 1,
        label: profile?.name ?? ''
      }
    });
    logBegun = true;
  } catch (error) {
    logger.warn({ error: serializeError(error) }, 'Could not record a result export');
  }
  const end = async (fields: Omit<ActivityFinish, 'durationMs'>) => {
    if (!logBegun) return;
    await logs
      .finish(operationId, { ...fields, durationMs: performance.now() - started })
      .catch((error: unknown) => {
        logger.warn({ error: serializeError(error) }, 'Could not record a result export');
      });
  };
  const count = redisExportCount(result, input.format);
  try {
    const { table } = result;
    if (input.format === 'json') {
      const text = redisReplyJsonText(result);
      await writeThroughPart(filePath, (part) => writeFile(part, text, 'utf8'));
    } else if (table) {
      const format = input.format;
      await writeThroughPart(filePath, (part) => writeTabular(table, format, part));
    }
    await end({
      state: 'success',
      counts: { returned: String(count) },
      transfer: { format: input.format }
    });
    getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
      provider: 'redis',
      format: input.format,
      doc_count_bucket: docCountBucket(count),
      duration_bucket: durationBucket(performance.now() - started)
    });
    return { success: true, documentCount: count, filePath };
  } catch (error) {
    await end({
      state: 'error',
      error: {
        code: 'OPERATION_FAILED',
        message: error instanceof Error ? error.message : String(error)
      }
    });
    throw error;
  }
}
