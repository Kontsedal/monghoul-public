import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The one serializer for structural workspace writes: panels, the layout, detached windows, and tab
 * placement and order. These are multi-row read-modify-write sequences with `await`s between steps,
 * and tRPC batches, "close others" and MCP tools run them concurrently; without the lock the last
 * layout write wins and a tab can end up in no panel.
 *
 * `run` is a FIFO lock. A failed `work` does not stop the queue; its caller gets the error.
 *
 * The lock is taken at the `WorkspaceModel` entry points. A nested `run` would wait for itself, so
 * an `AsyncLocalStorage` mark lets a nested `run` in the holder's context call `work` directly. A
 * callback the holder starts without awaiting re-queues if it starts after the release, but one
 * that starts before (a listener or timer in the holder's context) can overlap the next holder; no
 * such path calls a locked method today, and none may.
 *
 * Work under this lock can take the per-tab chain (`WorkspaceRepository.chainTabWork`); work in the
 * tab chain must never take this lock.
 */
export class WorkspaceWrites {
  private tail: Promise<void> = Promise.resolve();
  private readonly holder = new AsyncLocalStorage<{ open: boolean }>();

  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.holder.getStore()?.open) return work();
    const mark = { open: true };
    const result = this.tail.then(() => this.holder.run(mark, work));
    const settled = result.then(
      () => {
        mark.open = false;
      },
      () => {
        mark.open = false;
      }
    );
    this.tail = settled;
    return result;
  }
}
