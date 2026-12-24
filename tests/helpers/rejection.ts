/**
 * Await a promise that must reject, and hand back the error it rejected with.
 *
 * Use this instead of `await expect(promise).rejects.toThrow(…)` in the `bun test` suites. That
 * matcher is unsafe against two rejections this codebase produces constantly:
 *
 *  - a raw `MongoServerError` (a duplicate-key `insertOne`, say) makes the matcher HANG. The
 *    test runs to its timeout and then reports "Operation interrupted because client was
 *    closed" from the teardown, which reads like a product bug and is not one.
 *  - a `TRPCError` raised inside `withMongoClient` can SEGFAULT the runner, but only once a
 *    second test file shares the process, so it looks like a random "panic: Internal assertion
 *    failure" rather than like anything one file did.
 *
 * Nothing about the matcher is needed here: the error object in hand is a better assertion
 * target anyway, since `expect(error.message)` says which part of the message is load-bearing.
 */
export async function rejection<T = Error>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (error) {
    return error as T;
  }
  throw new Error('Expected the promise to reject, and it resolved');
}
