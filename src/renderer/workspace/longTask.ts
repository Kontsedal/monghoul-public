/**
 * Start a long server task, follow its progress, cancel it, and close the modal when it ends.
 * Progress comes from the push-fed feed, with a gated poll as fallback; `activeLongTaskRuns` keeps
 * the poll fast while a modal waits for the operation to register.
 */
import {
  type Ctx,
  computed,
  createMutation,
  createQuery,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import {
  operationsMap,
  reconcileOperations,
  unwatchOperation,
  watchOperation
} from '@renderer/data/operationsFeed';
import { operationsQuery } from '@renderer/data/queries/operations';
import { releaseLongTaskRun, retainLongTaskRun } from '@renderer/workspace/longTaskRuns';
import type { OperationInfo } from '@shared/operations';
import { nanoid } from 'nanoid';

export type TerminalStatus = 'completed' | 'failed' | 'cancelled' | 'unknown';

const TERMINAL: readonly TerminalStatus[] = ['completed', 'failed', 'cancelled', 'unknown'];

/** Long enough for the completed progress bar to register visually. */
const CLOSE_DELAY_MS = 500;

export interface LongTaskProgress {
  progress: number;
  description: string;
}

export interface LongTaskOptions {
  /** Called `CLOSE_DELAY_MS` after the task reaches a status listed in `closeOn`. */
  onClose?: () => void;
  /** Statuses that close the modal; all three by default, since a toast reports the outcome. */
  closeOn?: TerminalStatus[];
  /** Keep watching after dispose, so a modal built again with `follow` gets the verdict. */
  keepWatchOnDispose?: boolean;
  /** Called when the run ends, with its id and its terminal status when it had one. */
  onEnd?: (operationId: string, status?: TerminalStatus) => void;
  /** Called with a refused start request that `follow` waited for. */
  onStartRefused?: (error: unknown) => void;
}

export interface LongTaskHandle {
  isRunning: ReadSignal<boolean>;
  progress: ReadSignal<LongTaskProgress | null>;
  operationId: ReadSignal<string | null>;
  /** Returns the generated operation id to pass to the enqueuing mutation. */
  start(initialDescription?: string): string;
  /**
   * Follow an enqueued operation without sending anything, after an uncover. A run that is gone
   * ends with `onClose`; a refused `startRequest` ends without it.
   */
  follow(operationId: string, initialDescription?: string, startRequest?: Promise<unknown>): void;
  /** Mark the run's start request; until it settles the operation may not be registered. */
  sent<T>(request: Promise<T>): Promise<T>;
  /** The start request of the current run while it has no answer, else null. */
  pendingStart(): Promise<unknown> | null;
  cancel(): void;
  /** Abandon tracking without closing anything. */
  reset(): void;
}

export function longTask(ctx: Ctx, options: LongTaskOptions = {}): LongTaskHandle {
  const closeOn = options.closeOn ?? TERMINAL;

  const operationId = signal<string | null>(null);
  const isRunning = signal(false);
  /** What `start()` showed before the first poll came back. */
  const seed = signal<LongTaskProgress | null>(null);

  // Not a signal on purpose — see the header.
  let seen = false;

  /** The start request of the current run while it has no answer (`sent`). */
  let startRequest: Promise<unknown> | null = null;

  /** Hold `request` as the run's start request until it settles. */
  function holdStart(request: Promise<unknown>): void {
    startRequest = request;
    const clear = () => {
      if (startRequest === request) startRequest = null;
    };
    request.then(clear, clear);
  }

  /** Holds a slot in `activeLongTaskRuns`; `retain` and `release` are idempotent. */
  let counted = false;

  function retain(): void {
    if (counted) return;
    counted = true;
    retainLongTaskRun();
  }

  function release(): void {
    if (!counted) return;
    counted = false;
    releaseLongTaskRun();
  }

  /** Drop this run's feed claim; every end goes through here. */
  function unwatch(): void {
    const id = operationId.peek();
    if (id !== null) unwatchOperation(id);
  }

  const tasks = createQuery(ctx, operationsQuery, {
    key: () => [] as [],
    // Nothing polls at idle: the subscription only exists mid-run.
    enabled: () => isRunning.value && operationId.value !== null
  });

  /** Pipe the poll into the feed, for a detached window or a down stream. */
  ctx.effect(() => {
    const list = tasks.data.value;
    if (!list) return;
    reconcileOperations(list, ctx.deps.now());
  });

  /** Feed first, then the poll: the feed drops an operation that settled before display. */
  function operationFor(id: string): OperationInfo | undefined {
    return operationsMap.value.get(id)?.info ?? tasks.data.value?.find((t) => t.id === id);
  }

  const progress = computed<LongTaskProgress | null>(() => {
    const id = operationId.value;
    const info = id === null ? undefined : operationFor(id);
    if (!info) return seed.value;
    // `progress` is `number | null` on the wire (null = indeterminate); `LongTaskProgress` stays a
    // number for the modals reading it, so an indeterminate row reads as 0.
    return { progress: info.progress ?? 0, description: info.progressDescription };
  });

  const cancelTask = createMutation(ctx, {
    id: 'operations.cancelTask',
    mutate: (vars: { operationId: string }, { signal }) =>
      ctx.deps.trpc.operations.cancelTask.mutate(vars, { signal })
  });

  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  ctx.onDispose(() => {
    disposed = true;
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    // A modal closed mid-run releases the poll and the feed.
    release();
    if (!(options.keepWatchOnDispose && isRunning.peek())) unwatch();
  });

  function finish(status?: TerminalStatus): void {
    const ended = operationId.peek();
    if (ended !== null) options.onEnd?.(ended, status);
    release();
    unwatch();
    isRunning.set(false);
    seed.set(null);
    operationId.set(null);
    seen = false;
    startRequest = null;
    if (status !== undefined && closeOn.includes(status)) {
      closeTimer = setTimeout(() => options.onClose?.(), CLOSE_DELAY_MS);
    }
  }

  ctx.effect(() => {
    const id = operationId.value;
    if (id === null) return;

    const info = operationFor(id);
    if (!info) {
      // Gone before it was ever seen just means the client heard about the run before
      // the sidecar registered it. `seen` means "either source ever held it".
      if (seen) finish();
      return;
    }

    seen = true;
    if (TERMINAL.includes(info.status as TerminalStatus)) {
      finish(info.status as TerminalStatus);
    }
  });

  /** Track `id` from now on: `start` makes the id, `follow` takes one already enqueued. */
  function begin(id: string, initialDescription: string): void {
    seen = false;
    startRequest = null;
    // Watch, so a fast run's verdict is kept for this handle.
    watchOperation(id);
    // Retain before `isRunning` binds the subscription, or the first gap polls at idle cadence.
    retain();
    // `operationId` last: writing it runs the effect below at once, and a followed run that has
    // already ended finishes there. Written first, the two writes after it would set the run
    // going again.
    isRunning.set(true);
    seed.set({ progress: 0, description: initialDescription });
    operationId.set(id);
  }

  return {
    isRunning,
    progress,
    operationId,
    start(initialDescription = 'Starting...') {
      const id = nanoid();
      begin(id, initialDescription);
      return id;
    },
    follow(id, initialDescription = 'Working...', request) {
      begin(id, initialDescription);
      if (request) holdStart(request);
      void (async () => {
        if (request) {
          try {
            await request;
          } catch (error) {
            // The sidecar refused the start: no operation runs.
            if (!disposed && operationId.peek() === id) {
              finish();
              options.onStartRefused?.(error);
            }
            return;
          }
          if (disposed || operationId.peek() !== id) return;
        }
        let listed: OperationInfo[];
        try {
          listed = await ctx.deps.trpc.operations.listOperations.query();
        } catch {
          // No answer: the feed and the poll keep following it.
          return;
        }
        if (disposed || operationId.peek() !== id) return;
        if (operationsMap.peek().has(id) || listed.some((op) => op.id === id)) return;
        finish();
        options.onClose?.();
      })();
    },
    sent(request) {
      holdStart(request);
      return request;
    },
    pendingStart: () => startRequest,
    cancel() {
      const id = operationId.value;
      if (id === null) return;
      // Fire-and-forget on purpose: a cancel that fails is not surfaced to the user, since
      // the run's own terminal status is what the modal is waiting on. The root `onError`
      // sink logs it.
      cancelTask.run({ operationId: id }).catch(() => {});
    },
    reset() {
      release();
      unwatch();
      isRunning.set(false);
      operationId.set(null);
      seed.set(null);
      seen = false;
      startRequest = null;
    }
  };
}
