/**
 * The outer operation a native feature borrows.
 *
 * A tRPC route or an MCP tool owns the operation; the feature it calls never registers, completes
 * or removes one. One helper registers the
 * operation once, hands the feature a context (the signal, the deadline, the owner and a place to
 * register cleanups), runs every cleanup on each exit, and reports exactly one outcome to the
 * entry's log hook.
 */
import type { RunOwner } from '@shared/providers/queryRun';
import { nanoid } from 'nanoid';
import { logger, serializeError } from '../platform/logger';
import type { ActivityBegin, ActivityFinish, OperationLogsService } from './operationLogsService';
import type { OperationsModel, RegisterOptions } from './operationsModel';
import { scheduleOperationRemoval } from './withOperation';

/** What a feature borrows from its entry's operation. */
export interface FeatureContext {
  operationId: string;
  /**
   * Aborts on a Cancel, a delete, a disconnect or an edit of the client, and on an MCP stop when
   * the owner is an MCP transport generation.
   */
  signal: AbortSignal;
  /** When the work must end, in ms since the epoch; undefined for no deadline. */
  deadlineAt?: number;
  owner: RunOwner;
  /**
   * A cleanup that runs when the operation ends, whatever its outcome (last registered, first).
   * One registered after the end runs at once: a resource that opened after a stop still closes.
   */
  registerResourceCleanup(cleanup: () => void | Promise<void>): void;
}

/** How an outer operation ended, as the entry's log hook hears it once. */
export interface OuterOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  durationMs: number;
  /** The failure or the stop's reason; absent on success. */
  error?: unknown;
}

export interface OuterOperationOptions
  extends Pick<
    RegisterOptions,
    | 'kind'
    | 'title'
    | 'connectionId'
    | 'targetConnectionId'
    | 'configRevision'
    | 'progressDescription'
    | 'determinate'
    | 'cancellable'
    | 'tabId'
    | 'onSuccess'
    | 'onError'
  > {
  owner: RunOwner;
  /** The operation's ID; a new one when absent. */
  id?: string;
  deadlineAt?: number;
  /** Suppresses the automatic cancel and fail toasts; defaults to true, as withOperation. */
  quiet?: boolean;
  /**
   * False keeps the cancel toast of a row that is not quiet but drops its failure toast: the
   * caller shows the failure itself (the schema analysis).
   */
  failureToast?: boolean;
  /**
   * The entry's work when it ends (a partial file, a log line); a failure here is logged and
   * changes no outcome. The log row is `activity`'s.
   */
  log?: (outcome: OuterOutcome) => void | Promise<void>;
  /**
   * The operation's one log row: it begins when the operation registers and
   * ends once with the outcome. A log write that fails is logged and changes no outcome.
   */
  activity?: OuterActivity;
}

export interface OuterActivity {
  logs: Pick<OperationLogsService, 'begin' | 'finish'>;
  /** The row's identity and target; the helper adds the operation ID and the state. */
  begin: Omit<ActivityBegin, 'operationId' | 'state'>;
  /**
   * The end's fields for an outcome. The helper sets the state, the duration, and a failure's
   * error unless these give one.
   */
  finish?: (
    outcome: OuterOutcome
  ) => Partial<ActivityFinish> | Promise<Partial<ActivityFinish>> | undefined;
}

const STATE_OF = { completed: 'success', failed: 'error', cancelled: 'cancelled' } as const;

/**
 * The end of an outer operation's log row, from its outcome and the entry's own fields. Only a
 * failure gets an error: a stop is the `cancelled` state, with no message.
 */
function finishOf(outcome: OuterOutcome, own: Partial<ActivityFinish> = {}): ActivityFinish {
  const message =
    outcome.error === undefined
      ? undefined
      : outcome.error instanceof Error
        ? outcome.error.message
        : String(outcome.error);
  return {
    state: STATE_OF[outcome.status],
    durationMs: outcome.durationMs,
    ...(outcome.status === 'failed' && message !== undefined
      ? { error: { code: 'OPERATION_FAILED', message } }
      : {}),
    ...own
  };
}

/**
 * Runs `run` as one registered, cancellable operation that the feature borrows. Rejects with the
 * stop's reason on a cancel and with the failure on a failure, as withOperation does.
 *
 * A registration that stops at once (the connection was deleted, the MCP generation ended, or the
 * run read an older write protection) does not call `run`: nothing starts for a refused run. If
 * `register` itself throws, there is no outcome and no log call; it catches its stop errors, so
 * that is a programming error only.
 */
export async function runOuterOperation<T>(
  model: OperationsModel,
  options: OuterOperationOptions,
  run: (context: FeatureContext) => Promise<T>
): Promise<T> {
  const {
    id = nanoid(),
    owner,
    deadlineAt,
    log,
    activity,
    quiet,
    failureToast,
    ...register
  } = options;
  const controller = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  // A monotonic clock: a wall-clock change during the run does not change its duration.
  const startedAt = performance.now();
  let finished = false;

  const runCleanup = async (cleanup: () => void | Promise<void>) => {
    try {
      await cleanup();
    } catch (error) {
      logger.warn({ operationId: id, error: serializeError(error) }, 'A feature cleanup failed');
    }
  };

  model.register(id, () => controller.abort(new Error('Operation cancelled')), {
    ...register,
    owner,
    quiet: quiet ?? true
  });

  let logBegun = false;
  if (activity) {
    try {
      activity.logs.begin({ ...activity.begin, operationId: id, state: 'running' });
      logBegun = true;
    } catch (error) {
      logger.warn(
        { operationId: id, error: serializeError(error) },
        'An operation log could not begin'
      );
    }
  }

  const context: FeatureContext = {
    operationId: id,
    signal: controller.signal,
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
    owner,
    registerResourceCleanup: (cleanup) => {
      if (finished) void runCleanup(cleanup);
      else cleanups.push(cleanup);
    }
  };

  const finish = async (outcome: Omit<OuterOutcome, 'durationMs'>) => {
    finished = true;
    // Last registered, first. One registered from here on runs at once.
    for (let cleanup = cleanups.pop(); cleanup; cleanup = cleanups.pop()) {
      await runCleanup(cleanup);
    }
    const ended = { ...outcome, durationMs: performance.now() - startedAt };
    if (activity && logBegun) {
      try {
        await activity.logs.finish(id, finishOf(ended, (await activity.finish?.(ended)) ?? {}));
      } catch (error) {
        logger.error({ operationId: id, error: serializeError(error) }, 'An operation log failed');
        // The terminal state stays: an end
        // with the outcome only, so the row does not stay running and hidden. A row the first
        // end did end is not changed (the owner's compare-and-set).
        try {
          await activity.logs.finish(id, finishOf(ended));
        } catch (plain) {
          logger.error(
            { operationId: id, error: serializeError(plain) },
            'An operation log could not end with the outcome only'
          );
        }
      }
    }
    if (!log) return;
    try {
      await log(ended);
    } catch (error) {
      logger.error({ operationId: id, error: serializeError(error) }, 'An operation work failed');
    }
  };

  if (controller.signal.aborted) {
    // The registration stopped it at once: `stop()` settled the row as cancelled.
    await finish({ status: 'cancelled', error: controller.signal.reason });
    throw controller.signal.reason;
  }

  let result: T;
  try {
    result = await run(context);
  } catch (error) {
    if (controller.signal.aborted) {
      // A stop: `stop()` settled the row as cancelled.
      await finish({ status: 'cancelled', error: controller.signal.reason });
      throw controller.signal.reason;
    }
    model.markAsFailed(id, error instanceof Error ? error.message : String(error), {
      toast: failureToast !== false
    });
    scheduleOperationRemoval(model, id);
    await finish({ status: 'failed', error });
    throw error;
  }
  if (controller.signal.aborted) {
    // The work ended anyway after a stop: the stop settled the row as cancelled.
    await finish({ status: 'cancelled', error: controller.signal.reason });
    throw controller.signal.reason;
  }
  model.complete(id);
  await finish({ status: 'completed' });
  return result;
}
