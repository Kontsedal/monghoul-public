/** The waits of `query_execute` and `query_explain`, shared by every engine. */

/** The bounded wait: the default keeps a one-call flow, the cap stays under a client's timeout. */
export const DEFAULT_WAIT_MS = 30_000;
export const MAX_WAIT_MS = 55_000;

/** The promise's value when it settles within `ms`, else `undefined`. The timer never outlives it. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
