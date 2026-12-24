/**
 * A long-task modal that keeps its form and its run across a cover. A cover disposes the controller
 * (`coveredModalMemory.ts`), so the three import modals and Generate Data would come back at their
 * defaults while the job runs on, and a second click would start a second job.
 *
 * This handle makes the modal's `longTask` and, on dispose, keeps the form (the controller's
 * `keepForm`) and the run. The rebuilt controller gets the form back (`restored`) and follows the
 * run (`longTask.follow`); a run that ended meanwhile closes the modal. A cover during Start keeps
 * the start request too: the rebuilt modal waits for its answer, and on a refusal shows its form
 * and passes it to `onStartRefused`. The request goes through `task.sent` from a `detached`
 * mutation, so the cover does not cancel it.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { type LongTaskHandle, longTask } from '@renderer/workspace/longTask';
import { coveredModalKey, recallCoveredState, rememberCoveredState } from './coveredModalMemory';

/** What the stack entry keeps: the form, and the run the modal started. */
interface CoveredLongTaskState<Form> {
  form: Form;
  run?: { operationId: string; ended?: boolean; startRequest?: Promise<unknown> };
}

export interface CoveredLongTask<Form> {
  /** The form an earlier controller of this entry kept, or undefined on a new open. */
  restored: Form | undefined;
  task: LongTaskHandle;
  /** Reads the form when the controller is disposed. Call it once, after the form exists. */
  keepForm(read: () => Form): void;
  /**
   * Gets the refusal of a followed run's start request, so the modal built
   * again can show its note. Call it during the construction.
   */
  onStartRefused(handler: (error: unknown) => void): void;
}

export function coveredLongTask<Form>(
  ctx: Ctx,
  input: {
    modalId: string;
    /** The progress text of a followed run before its first update. */
    description: string;
    onClose: () => void;
  }
): CoveredLongTask<Form> {
  // Read during construction: after that the top may be another modal.
  const key = coveredModalKey(input.modalId);
  const kept = recallCoveredState<CoveredLongTaskState<Form>>(key);
  /** The run that ended while this controller lived; the entry closes when it is built again. */
  let ended: { operationId: string; ended: true } | undefined;
  let disposed = false;
  let refused: ((error: unknown) => void) | undefined;
  ctx.onDispose(() => {
    disposed = true;
  });

  const task = longTask(ctx, {
    onClose: input.onClose,
    // A cover keeps the run watched, so the modal built again sees how it ended.
    keepWatchOnDispose: true,
    onEnd: (operationId) => {
      ended = { operationId, ended: true };
    },
    onStartRefused: (error) => refused?.(error)
  });

  if (kept?.run?.ended) {
    // After the construction: the stack is still publishing this entry.
    queueMicrotask(() => {
      if (!disposed) input.onClose();
    });
  } else if (kept?.run) {
    task.follow(kept.run.operationId, input.description, kept.run.startRequest);
  }

  return {
    restored: kept?.form,
    task,
    keepForm(read) {
      ctx.onDispose(() => {
        const id = task.operationId.peek();
        const startRequest = task.pendingStart();
        const run =
          id !== null && task.isRunning.peek()
            ? { operationId: id, ...(startRequest ? { startRequest } : {}) }
            : ended;
        rememberCoveredState(key, { form: read(), ...(run ? { run } : {}) });
      });
    },
    onStartRefused(handler) {
      refused = handler;
    }
  };
}
