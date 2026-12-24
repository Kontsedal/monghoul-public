/**
 * What changes while a sign-in waits for the person in the browser: each waiting operation shows
 * `OIDC_WAITING_TEXT`, and each caller's deadline pauses (`onBrowserWait`). A caller that joins
 * during the wait enters it at once; one that leaves gets its text and deadline back.
 */
import { OIDC_WAITING_TEXT } from '@shared/oidcSignIn';
import type { OperationsModel } from '../../../../operations/operationsModel';

/** One caller of a sign-in. */
export interface SignInWaiter {
  operationId: string | null;
  onBrowserWait?: (waiting: boolean) => void;
}

/** The operations a wait writes its progress text to. */
export type WaitOperations = Pick<OperationsModel, 'updateProgress' | 'getAll'>;

export class BrowserWait {
  private waiting = false;
  private readonly waiters = new Set<SignInWaiter>();
  /** Each waiting operation's text before the wait, put back when the wait ends. */
  private readonly before = new Map<SignInWaiter, { progress: number | null; text: string }>();
  private readonly operations: WaitOperations | undefined;

  constructor(operations: WaitOperations | undefined) {
    this.operations = operations;
  }

  get size(): number {
    return this.waiters.size;
  }

  add(waiter: SignInWaiter): void {
    this.waiters.add(waiter);
    if (this.waiting) this.enter(waiter);
  }

  remove(waiter: SignInWaiter): void {
    if (!this.waiters.delete(waiter)) return;
    if (this.waiting) this.leave(waiter);
  }

  /** The person opened the page (`true`), or the wait ended in any way (`false`). */
  set(waiting: boolean): void {
    if (this.waiting === waiting) return;
    this.waiting = waiting;
    for (const waiter of this.waiters) {
      if (waiting) this.enter(waiter);
      else this.leave(waiter);
    }
  }

  private enter(waiter: SignInWaiter): void {
    waiter.onBrowserWait?.(true);
    const id = waiter.operationId;
    if (id === null || !this.operations) return;
    const info = this.operations.getAll().find((operation) => operation.id === id);
    if (!info) return;
    this.before.set(waiter, { progress: info.progress, text: info.progressDescription });
    this.operations.updateProgress(id, info.progress, OIDC_WAITING_TEXT);
  }

  private leave(waiter: SignInWaiter): void {
    waiter.onBrowserWait?.(false);
    const previous = this.before.get(waiter);
    this.before.delete(waiter);
    if (!previous || waiter.operationId === null) return;
    this.operations?.updateProgress(waiter.operationId, previous.progress, previous.text);
  }
}
