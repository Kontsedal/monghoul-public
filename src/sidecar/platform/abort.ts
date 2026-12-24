/**
 * Abort helpers shared by the platform layer.
 *
 * `withAbort` lives here rather than in `providers/mongodb/script/sandbox.ts` because the connection pool
 * and the client factory both need it, and `platform/` must not reach into
 * `query/`.
 */

/**
 * Race a promise against an AbortSignal so cancellation works during a phase the promise itself
 * cannot observe — a driver `connect()`, an ssh2 handshake, a pooled connect shared by several
 * waiters. The losing side is detached, never left listening: the abort listener is removed as
 * soon as the promise settles, and it is registered `once` so aborting removes it too.
 *
 * Note that this only settles the *awaiter*. Whatever the promise is doing keeps doing it unless
 * the caller also tears the underlying resource down (close the client, destroy the ssh client).
 */
export function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // The input promise was already started by the caller. Attach a no-op
    // rejection handler so that if it later rejects it doesn't surface as an
    // unhandled rejection now that we're rejecting for the abort instead.
    promise.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      }
    );
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
