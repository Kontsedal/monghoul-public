/**
 * Tells the rest of the app that a tab holds pending grid edits: the sidecar, so an assistant
 * leaves the tab alone, and the window, which asks before the tab leaves or runs again.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';

/** How long a failed pending-count report waits before it is sent again. */
const PENDING_RETRY_MS = 2000;

export function reportPendingEdits(
  ctx: Ctx,
  {
    tabId,
    count,
    pendingNow,
    busy,
    discard
  }: {
    tabId: string;
    count: ReadSignal<number>;
    /** The count of the draft as it is, an untracked read. */
    pendingNow: () => number;
    busy: ReadSignal<boolean>;
    discard: () => void;
  }
): void {
  // Report the pending count, so an assistant cannot close or move the tab meanwhile. Reports go
  // in order; the first says 0 to clear a count a reload left.
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;
  let reported = -1;
  const reportPending = (pending: number): void => {
    queue = queue
      .then(() => ctx.deps.trpc.providerMutations.setPending.mutate({ tabId, count: pending }))
      .catch(() => {
        setTimeout(() => {
          if (!disposed && reported === pending) reportPending(pending);
        }, PENDING_RETRY_MS);
      });
  };
  ctx.effect(() => {
    const pending = count.value;
    if (pending === reported) return;
    reported = pending;
    reportPending(pending);
  });
  ctx.onDispose(() => {
    if (reported > 0) reportPending(0);
    disposed = true;
  });

  // The window asks before this tab leaves or runs again with pending edits. A
  // test with no command owner has no guard.
  try {
    const pendingEdits = ctx.deps.commands?.pendingEdits();
    if (pendingEdits) {
      ctx.onDispose(
        pendingEdits.register(tabId, {
          count: pendingNow,
          busy: () => busy.peek(),
          discard
        })
      );
    }
  } catch {
    // No command owner in this root: nothing to guard.
  }
}
