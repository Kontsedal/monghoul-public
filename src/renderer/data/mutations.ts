/**
 * Shared plumbing for tRPC-backed mutations. Every write calls a procedure and, on failure, toasts
 * the server's message or a fallback, in one call (`toast` is a dep, not a hook):
 *
 *     const createUser = trpcMutation(ctx, ctx.deps.trpc.users.createUser, {
 *       name: 'users.createUser',
 *       errorFallback: 'Failed to create user'
 *     })
 *
 * Variables and result types are inferred from the procedure, so the input shape cannot be wrong.
 */
import type { Ctx, Mutation, MutationConcurrency } from '@kontsedal/olas-core';
import { createMutation } from '@kontsedal/olas-core';

/**
 * Structural shape of a tRPC vanilla-client mutation procedure. Deliberately
 * structural rather than importing tRPC's own types: it keeps this helper
 * usable with the plain object fakes controller tests pass in.
 */
export interface TrpcMutationProcedure<V, R> {
  mutate(input: V, opts?: { signal?: AbortSignal }): Promise<R>;
}

export interface TrpcMutationOptions<V, R> {
  /**
   * The name olas reports this mutation under, in error context and logs. Use the procedure
   * path, e.g. `users.createUser`.
   */
  name: string;
  /**
   * Shown when the rejection carries no usable `message`.
   *
   * The app has two error-toast conventions and keeps both rather than unifying them, since the
   * strings are user-visible: the users modals show the server message alone (`errorFallback`),
   * while most `mutations/` wrappers prefix it (`errorPrefix`). Pass whichever the call site uses.
   */
  errorFallback: string;
  /**
   * When set, the toast says `errorPrefix` and the server's message sits under it as the
   * toast `detail`. A rejection with no usable message shows the prefix alone.
   */
  errorPrefix?: string;
  /**
   * Report failures from the CALLER, not here.
   *
   * Set it where a handler already catches the whole operation and toasts: the wrapper's own
   * toast would show a second message for the same failure. The handler is the better owner: it
   * knows about the refetch and the success message either side of the write.
   */
  reportedByCaller?: true;
  onSuccess?: (result: R, vars: V) => void;
  concurrency?: MutationConcurrency;
  /**
   * Let the write outlive the controller (olas §6.5). By default olas aborts a mutation when its
   * controller disposes and rejects later `run()` calls with `MutationDisposedError`, which is
   * wrong for a write already at the sidecar. Set it on writes the user committed to (anything
   * behind a confirm, persists after a visible action); leave it off reads. The callbacks then run
   * after teardown, so `onSuccess` must touch app-level things only (an invalidation, a toast).
   */
  detached?: true;
}

/** tRPC rejections carry a `message`; anything else falls back. */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * The error as the toast's `detail`: trimmed, and `undefined` when it is empty or says the
 * message again word for word. A toast then reads as a short sentence we wrote with the error
 * that came back under it, not as one line joined by a colon.
 */
export function failureDetail(err: unknown, message: string): string | undefined {
  const detail = errorMessage(err, '').trim();
  return detail && detail !== message.trim() ? detail : undefined;
}

/** Shows `message` as an error toast with the error of `err` as its detail (see `failureDetail`). */
export function toastFailure(
  toast: { error(message: string, options?: { detail?: string }): void },
  message: string,
  err: unknown
): void {
  const detail = failureDetail(err, message);
  if (detail) toast.error(message, { detail });
  else toast.error(message);
}

/**
 * `PRECONDITION_FAILED` — the sidecar's "I need you to confirm this" code, as distinct from a
 * failure. tRPC rejections carry `data.code`. It is read structurally for the same reason
 * `TrpcMutationProcedure` is: a controller test's plain object fake has to be able to throw one.
 */
export function isPreconditionFailed(err: unknown): boolean {
  return (err as { data?: { code?: string } } | null)?.data?.code === 'PRECONDITION_FAILED';
}

export function trpcMutation<V, R>(
  ctx: Ctx,
  procedure: TrpcMutationProcedure<V, R>,
  options: TrpcMutationOptions<V, R>
): Mutation<V, R> {
  return createMutation<V, R>(ctx, {
    id: options.name,
    mutate: (vars, { signal }) => procedure.mutate(vars, { signal }),
    onSuccess: options.onSuccess,
    ...(options.reportedByCaller
      ? {}
      : {
          onError: (err: unknown) => {
            if (!options.errorPrefix) {
              ctx.deps.toast.error(errorMessage(err, options.errorFallback));
              return;
            }
            toastFailure(ctx.deps.toast, options.errorPrefix, err);
          }
        }),
    ...(options.concurrency ? { concurrency: options.concurrency } : {}),
    ...(options.detached ? { detached: true as const } : {})
  });
}
