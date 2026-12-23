import { nanoid } from 'nanoid';
import type { OperationsModel, RegisterOptions } from './operationsModel';

/**
 * How long a FAILED row lingers before it is dropped. The model schedules its own linger-delete
 * for the paths it settles itself (`complete`, `stop`); `markAsFailed` deliberately does not,
 * because the long-task producers own 10s remove timers of their own. Request-path operations have
 * no producer to own one, so the wrapper schedules it — at the same 10s, so a failed query row and
 * a failed export row disappear on the same beat.
 */
export const FAILURE_LINGER_MS = 10_000;

/**
 * Drop an operation after `delayMs` — but only if it is still the same row.
 *
 * Identity matters because ids can be reused: `connect:<connectionId>` is deterministic, so a
 * second attempt lands on the id the first one is lingering on. Without the guard, attempt N's
 * timer would delete attempt N+1's live row and tell the client it was removed. (`remove()` is the
 * model's only removal path that emits `operation:removed`, which is why it is what fires here.)
 */
export function scheduleOperationRemoval(
  model: OperationsModel,
  id: string,
  delayMs: number = FAILURE_LINGER_MS
): void {
  const record = model.operations.get(id);
  if (!record) return;
  setTimeout(() => {
    if (model.operations.get(id) !== record) return;
    model.remove(id);
  }, delayMs);
}

/** Record a run whose write may be saved on its row, then let the row linger with it. */
export function settleUnknownOperation(
  model: OperationsModel,
  operationId: string,
  message: string
): void {
  model.markAsUnknown(operationId, message);
  scheduleOperationRemoval(model, operationId);
}

/**
 * Record a failed execution on its operation row, then let the row linger with its verdict. A user
 * cancel is not a failure: `stop()` already wrote `cancelled`, and `markAsFailed` leaves that row
 * alone. So there is no `signal.aborted` check, and there must not be one: a timeout aborts the
 * same controller without `stop()`, and skipping it would strand a running row forever.
 */
export function settleFailedOperation(
  model: OperationsModel,
  operationId: string,
  errorMessage: string
): void {
  model.markAsFailed(operationId, errorMessage);
  scheduleOperationRemoval(model, operationId);
}

/**
 * Run request-path work as a registered, cancellable operation. The wrapper owns the
 * AbortController: a Cancel (footer, `cancelTask`, `stop()`) aborts the signal `run` threaded into
 * a tunnel handshake, a `connect()` or an `updateOne(…, { signal })`. `quiet` defaults to true,
 * unlike `register()`, because the awaiting mutation already reports the error.
 *
 * Settlement:
 * - success → `complete(id)` (the model lingers the row, then removes it)
 * - cancelled → rethrow `signal.reason`; `stop()` already settled the row
 * - failed → `markAsFailed(id, message)`, schedule the removal, rethrow the original error
 */
export async function withOperation<T>(
  model: OperationsModel,
  options: RegisterOptions & { id?: string },
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const { id = nanoid(), ...registerOptions } = options;
  const controller = new AbortController();

  model.register(id, () => controller.abort(new Error('Operation cancelled')), {
    ...registerOptions,
    quiet: registerOptions.quiet ?? true
  });

  try {
    const result = await run(controller.signal);
    // A `run` that resolved anyway after a cancel finds the row already settled: `complete()`
    // ignores anything that is no longer running.
    model.complete(id);
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    model.markAsFailed(id, error instanceof Error ? error.message : String(error));
    scheduleOperationRemoval(model, id);
    throw error;
  }
}
