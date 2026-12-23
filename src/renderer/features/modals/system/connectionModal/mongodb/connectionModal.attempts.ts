/**
 * The attempt a Test or a Save is on: its abort token, and the operation of the Test it runs, so a
 * Cancel and a closed dialog both reach it.
 */
import type { Ctx } from '@kontsedal/olas-core';

export function createAttempts(ctx: Ctx) {
  /** Not a signal: nothing renders it. */
  let inFlight: AbortController | null = null;
  /** The operation id of the test currently running, or `null`. */
  let runningTestId: string | null = null;

  ctx.onDispose(() => {
    inFlight?.abort();
    // A dialog closed while its Test waits for a sign-in stops the Test, and the sidecar stops
    // the sign-in with it, so its loopback port does not stay taken. The raw route: the
    // controller's own mutations are already disposed here.
    if (runningTestId) {
      void ctx.deps.trpc.operations.cancelTask
        .mutate({ operationId: runningTestId })
        .catch(() => {});
    }
  });

  /** Abort whatever was running and take a fresh token for this attempt. */
  function startAttempt(): AbortController {
    inFlight?.abort();
    const controller = new AbortController();
    inFlight = controller;
    return controller;
  }

  function finishAttempt(controller: AbortController): void {
    if (inFlight === controller) inFlight = null;
  }

  return {
    startAttempt,
    finishAttempt,
    /** Abort the attempt in flight, if any, and start no new one. */
    abort(): void {
      inFlight?.abort();
      inFlight = null;
    },
    runningTestId: () => runningTestId,
    setRunningTest(operationId: string | null): void {
      runningTestId = operationId;
    }
  };
}
