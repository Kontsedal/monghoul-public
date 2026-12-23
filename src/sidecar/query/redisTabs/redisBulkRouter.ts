/**
 * The routes of the key browser's bulk actions: `redisBulk.prepare` reviews an action (counting a
 * pattern's keys first) and issues its token; `redisBulk.run` runs it as one operation and answers
 * its summary.
 * - The tab names the connection and database; closing it stops the run. A build without Redis
 *   writes and a read-only profile are refused before any key is read.
 * - Every action asks for a review. The token is bound to the tab, profile revision, database,
 *   kind, sorted reasons and a digest of the action, so it never runs another selection, TTL or
 *   pattern.
 * - The run holds one lease with no stop signal, so Stop acts between batches. One log row
 *   (`mutation` / `apply`) with no key or pattern, and no write receipt, as Import keys.
 */
import { createHash } from 'node:crypto';
import {
  keysText,
  RD_BULK,
  type RedisBulkAction,
  type RedisBulkNoMatch,
  type RedisBulkReview,
  type RedisBulkSummary
} from '@shared/providers/redis/redisBulk';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { isRedisTtl, TTL_TEXT } from '@shared/providers/redis/redisKeyPlans';
import { RD_SCAN_PATTERN_BYTES } from '@shared/providers/redis/redisLimits';
import {
  REDIS_REVIEW_LABELS,
  type RedisReviewCode
} from '@shared/providers/redis/redisWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { runOuterOperation } from '../../operations/outerOperation';
import { logger, serializeError } from '../../platform/logger';
import { redisRouteError } from '../../providers/catalog/providerCatalogRedis';
import { countPatternKeys, runBulkAction } from '../../providers/redis/catalog/redisBulk';
import type { RedisConnections } from '../../providers/redis/client/redisConnections';
import { RedisConnectionError } from '../../providers/redis/client/redisErrors';
import type { RedisArgument } from '../../providers/redis/client/redisReplies';
import type { RedisRunProfile } from '../../providers/redis/run/redisConsoleRun';
import { READ_ONLY_TEXT } from '../../providers/sql/writes/sqlWriteRules';
import type { CommandWriteReviewBinding, WriteReviews } from '../../providers/writes/writeReviews';
import { procedure, router } from '../../trpc';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { requireWriteReview } from '../providerWriteReview';

const BULK_TOO_MANY_TEXT = `Select ${RD_BULK.selectedKeys.toLocaleString('en-US')} keys or fewer, or use Delete Keys Matching Pattern.`;
const BULK_TOO_LARGE_TEXT =
  'The selected key names pass 32 MiB. Select fewer keys, or use Delete Keys Matching Pattern.';
const BULK_TWICE_TEXT = 'The selection holds a key twice.';
const BULK_PATTERN_TEXT = 'The pattern is longer than 4 KiB. Use the console.';
const BULK_TYPE_TEXT = 'A type is up to 64 letters, digits, _, . or -.';
/** The profile changed between the review and a batch: the run ends there. */
const BULK_PROFILE_CHANGED_TEXT =
  'The connection settings changed during the run, so it stopped. Start the action again.';
/** A second run on one tab. */
const BULK_RUNNING_TEXT = 'A bulk action runs on this tab. Stop it, or wait for its end.';
/** A token that ran out, another selection, or a profile edit. */
export const BULK_REVIEW_INVALID_TEXT =
  'The confirmation ran out, or the keys or the connection changed. Start the action again.';

export interface RedisBulkRouterDeps {
  workspaceModel: Pick<WorkspaceModel, 'getTab' | 'isTabOpen'>;
  operationsModel: OperationsModel;
  operationLogsModel: Pick<OperationLogsModel, 'owner'>;
  connections: Pick<RedisConnections, 'lease'>;
  writeReviews: Pick<WriteReviews, 'prepare' | 'consume'>;
  runProfile(connectionId: string): Promise<RedisRunProfile>;
}

const base64Key = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
// The schema's cap is a ceiling against a runaway request; `bulkRefusal` words the real bound.
const keys = z
  .array(base64Key)
  .min(1)
  .max(RD_BULK.selectedKeys * 2);
const redisBulkActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('delete'), keys }),
  z.strictObject({ kind: z.literal('expire'), keys, seconds: z.string() }),
  z.strictObject({
    kind: z.literal('pattern'),
    pattern: z.string(),
    type: z.string().optional()
  })
]);

const input = {
  tabId: z.string().min(1),
  action: z.unknown(),
  operationId: z.string().min(1).max(200)
};

/** A type the scan takes (`redisBrowser.scan.ts` `typeProblem`). */
const TYPE_TEXT = /^[A-Za-z0-9_.-]{1,64}$/;

/** Why an action cannot run as it is, or null. */
export function bulkRefusal(action: RedisBulkAction): string | null {
  if (action.kind === 'pattern') {
    if (new TextEncoder().encode(action.pattern).length > RD_SCAN_PATTERN_BYTES) {
      return BULK_PATTERN_TEXT;
    }
    if (action.type !== undefined && !TYPE_TEXT.test(action.type)) return BULK_TYPE_TEXT;
    return null;
  }
  if (action.kind === 'expire' && !isRedisTtl(action.seconds)) return TTL_TEXT;
  if (action.keys.length > RD_BULK.selectedKeys) return BULK_TOO_MANY_TEXT;
  if (new Set(action.keys).size !== action.keys.length) return BULK_TWICE_TEXT;
  let bytes = 0;
  for (const key of action.keys) bytes += bytesOfBase64(key).length;
  return bytes > RD_BULK.selectedBytes ? BULK_TOO_LARGE_TEXT : null;
}

/** The reason of each kind: every bulk action asks for a review. */
const REASON: Readonly<Record<RedisBulkAction['kind'], RedisReviewCode>> = {
  delete: 'bulk-delete',
  expire: 'bulk-expire',
  pattern: 'pattern-delete'
};

/** What the token binds: the tab, the profile, the database, the kind and the action's digest. */
function bindingOf(
  tabId: string,
  profile: RedisRunProfile,
  database: string,
  action: RedisBulkAction
): CommandWriteReviewBinding {
  return {
    engine: 'command',
    tabId,
    requestRevision: null,
    subject: `bulk:${action.kind}`,
    requestDigest: createHash('sha256')
      .update(JSON.stringify([database, action]))
      .digest('hex'),
    connectionId: profile.id,
    database,
    configRevision: profile.target.revision,
    reasons: REASON[action.kind]
  };
}

/** The log row's description: what ran, never a key or the pattern. */
function commandText(action: RedisBulkAction): string {
  if (action.kind === 'pattern') return 'UNLINK of the keys that match a pattern';
  const verb = action.kind === 'expire' ? 'EXPIRE' : 'UNLINK';
  const count = action.keys.length;
  return `${verb} of ${count.toLocaleString('en-US')} selected ${count === 1 ? 'key' : 'keys'}`;
}

/** The operation's title in the operations list. */
function titleOf(action: RedisBulkAction, database: string): string {
  if (action.kind === 'pattern') return `Delete keys that match a pattern in db${database}`;
  return action.kind === 'expire'
    ? `Set the TTL of ${keysText(action.keys.length)} in db${database}`
    : `Delete ${keysText(action.keys.length)} from db${database}`;
}

/** The progress line of a run. */
function progressText(action: RedisBulkAction, summary: RedisBulkSummary): string {
  const sent = summary.done + summary.gone + summary.failed;
  const verb = action.kind === 'expire' ? 'Set the TTL of' : 'Deleted';
  if (action.kind === 'pattern') return `${verb} ${keysText(summary.done)}`;
  return `${verb} ${sent.toLocaleString('en-US')} of ${keysText(action.keys.length)}`;
}

/** Progress updates at most this often. */
const PROGRESS_MS = 250;

/** The row's error for a run whose keys the server refused, with no key or server words. */
function refusedRow(summary: RedisBulkSummary | null) {
  if (!summary || (summary.ended !== 'denied' && summary.failed === 0)) return null;
  const prefix = summary.failedKeys[0]?.prefix ?? 'ERR';
  return {
    state: 'error' as const,
    error: {
      code: 'OPERATION_FAILED',
      message: `${keysText(summary.failed)} not written (${prefix}).`
    }
  };
}

export function createRedisBulkRouter(deps: RedisBulkRouterDeps) {
  /** The tabs with a bulk run: one at a time, whatever window asks. */
  const runningTabs = new Set<string>();
  /** The tab, its profile and the parsed action, after the build and profile checks. */
  async function planned(raw: { tabId: string; action: unknown }) {
    const tab = await deps.workspaceModel.getTab(raw.tabId);
    if (tab?.type !== 'redis' || !(await deps.workspaceModel.isTabOpen(raw.tabId))) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Redis tab ${raw.tabId} not found` });
    }
    const parsed = redisBulkActionSchema.safeParse(raw.action);
    if (!parsed.success) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'The action is not valid.' });
    }
    const action = parsed.data as RedisBulkAction;
    const refusal = bulkRefusal(action);
    if (refusal) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal });
    const profile = await deps.runProfile(tab.connectionId).catch(redisRouteError);
    if (profile.target.config.accessMode === 'read-only') {
      throw new TRPCError({ code: 'FORBIDDEN', message: READ_ONLY_TEXT });
    }
    return { tab, profile, action, database: Number(tab.database) };
  }

  return router({
    /** The review of an action with its token; a pattern is counted first. */
    prepare: procedure
      .input(z.strictObject(input))
      .mutation(async ({ input: args }): Promise<RedisBulkReview | RedisBulkNoMatch> => {
        const { tab, profile, action, database } = await planned(args);
        let count = {
          keys: 0,
          counted: 'all' as RedisBulkReview['counted'],
          sample: [] as string[]
        };
        if (action.kind === 'pattern') {
          const startedAt = Date.now();
          const lease = await deps.connections
            .lease(profile.target, {
              operationId: args.operationId,
              database,
              deadlineAt: startedAt + RD_BULK.count.ms + 10_000
            })
            .catch(redisRouteError);
          try {
            count = await countPatternKeys(
              (commands) => lease.connection.pipeline(commands as RedisArgument[][]),
              { pattern: action.pattern, ...(action.type ? { type: action.type } : {}) }
            ).catch(redisRouteError);
          } finally {
            lease.release();
          }
          if (count.keys === 0) return { kind: 'pattern', keys: 0, counted: count.counted };
        } else {
          count = {
            keys: action.keys.length,
            counted: 'all',
            sample: action.keys.slice(0, RD_BULK.sample)
          };
        }
        const { token, expiresAt } = deps.writeReviews.prepare(
          bindingOf(tab.id, profile, tab.database, action)
        );
        const reason = REASON[action.kind];
        return {
          token,
          expiresAt,
          kind: action.kind,
          keys: count.keys,
          counted: count.counted,
          sample: count.sample,
          reasons: [reason],
          reasonLabels: [REDIS_REVIEW_LABELS[reason]],
          writeProtected: profile.writeProtection,
          connectionName: profile.name,
          database: tab.database
        };
      }),

    /** The run with its token; it answers the summary when it ends. */
    run: procedure
      .input(z.strictObject({ ...input, writeReviewToken: z.string().uuid().optional() }))
      .mutation(async ({ input: args }): Promise<RedisBulkSummary> => {
        const { tab, profile, action, database } = await planned(args);
        try {
          requireWriteReview(
            deps.writeReviews,
            args.writeReviewToken,
            bindingOf(tab.id, profile, tab.database, action)
          );
        } catch (error) {
          const reason = (error as { reason?: string }).reason;
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              reason === 'write-review-invalid'
                ? BULK_REVIEW_INVALID_TEXT
                : (error as Error).message,
            cause: error
          });
        }
        if (runningTabs.has(tab.id)) {
          throw new TRPCError({ code: 'CONFLICT', message: BULK_RUNNING_TEXT });
        }
        runningTabs.add(tab.id);
        const { operationsModel } = deps;
        const operationId = args.operationId;
        let last: RedisBulkSummary | null = null;
        let lastProgress = 0;
        let stopSignal: AbortSignal | null = null;
        let lost: RedisConnectionError | null = null;
        /** A profile edit since the review ends the run before its next batch. */
        const beforeBatch = async () => {
          const now = await deps.runProfile(profile.id);
          if (
            now.target.revision !== profile.target.revision ||
            now.target.config.accessMode === 'read-only' ||
            (now.writeProtection && !profile.writeProtection)
          ) {
            throw new Error(BULK_PROFILE_CHANGED_TEXT);
          }
        };
        try {
          return await runOuterOperation(
            operationsModel,
            {
              id: operationId,
              kind: 'admin',
              title: titleOf(action, tab.database),
              connectionId: profile.id,
              configRevision: profile.target.revision,
              tabId: tab.id,
              progressDescription: 'Starting…',
              determinate: action.kind !== 'pattern',
              owner: { kind: 'user' },
              activity: {
                logs: deps.operationLogsModel.owner,
                begin: {
                  providerId: 'redis',
                  category: 'mutation',
                  action: 'apply',
                  origin: 'user',
                  source: 'tab',
                  connectionId: profile.id,
                  command: commandText(action),
                  target: {
                    kind: 'saved',
                    version: 1,
                    profileId: profile.id,
                    configRevision: profile.target.revision,
                    label: profile.name
                  }
                },
                // A Stop keeps what was written: the count goes in the row for every end.
                finish: ({ status, error }) => {
                  const row = { counts: { affected: String(last?.done ?? 0) } };
                  // A run whose keys the server refused ends as an error, not a success.
                  if (status === 'completed') return { ...row, ...(refusedRow(last) ?? {}) };
                  if (status !== 'failed' || profile.storeResultDocs !== 'off') return row;
                  // A profile that keeps no result data keeps no server words in the log.
                  const code =
                    error instanceof Error && error.name !== 'Error'
                      ? error.name
                      : 'OPERATION_FAILED';
                  return {
                    ...row,
                    error: { code: 'OPERATION_FAILED', message: `The bulk write failed (${code}).` }
                  };
                }
              },
              log: ({ status, error }) => {
                if (status === 'failed') {
                  logger.error(
                    { operationId, error: serializeError(error) },
                    'Redis bulk write failed'
                  );
                }
              }
            },
            async (context) => {
              stopSignal = context.signal;
              // No stop signal: a Stop ends the run between two batches.
              const lease = await deps.connections.lease(profile.target, {
                operationId,
                database,
                deadlineAt: Date.now() + RD_BULK.run.ms + 60_000
              });
              context.registerResourceCleanup(() => lease.release());
              const summary = await runBulkAction(
                (commands) => lease.connection.pipeline(commands),
                {
                  action,
                  signal: context.signal,
                  beforeBatch,
                  onLost: (error) => {
                    lost = error;
                  },
                  onProgress: (now) => {
                    last = { ...now, failedKeys: [...now.failedKeys] };
                    const at = Date.now();
                    if (at - lastProgress < PROGRESS_MS) return;
                    lastProgress = at;
                    const sent = now.done + now.gone + now.failed;
                    operationsModel.updateProgress(
                      operationId,
                      action.kind === 'pattern'
                        ? null
                        : Math.min(99, Math.floor((sent * 100) / action.keys.length)),
                      progressText(action, now)
                    );
                  }
                }
              );
              last = summary;
              // A Stop ends as a stop, so the row says cancelled; the summary still answers.
              if (summary.ended === 'stopped') context.signal.throwIfAborted();
              return summary;
            }
          );
        } catch (error) {
          const summary = last as RedisBulkSummary | null;
          const empty: RedisBulkSummary = {
            kind: action.kind,
            done: 0,
            gone: 0,
            failed: 0,
            reached: 0,
            ended: 'complete',
            failedKeys: []
          };
          // A lost connection answers what is known to have run, with the words of the batch in
          // flight, also after a Stop: that batch may have run.
          const lostError = lost as RedisConnectionError | null;
          if (lostError)
            return { ...(summary ?? empty), ended: 'lost', message: lostError.message };
          // A Stop answers what ran before it.
          if ((stopSignal as AbortSignal | null)?.aborted) {
            return { ...(summary ?? empty), ended: 'stopped' };
          }
          // A lost connection answers what is known to have run, with the words of the rest.
          if (error instanceof RedisConnectionError) {
            return { ...(summary ?? empty), ended: 'lost', message: error.message };
          }
          if (summary && error instanceof Error) {
            return { ...summary, ended: 'failed', message: error.message };
          }
          return redisRouteError(error);
        } finally {
          runningTabs.delete(tab.id);
        }
      })
  });
}
