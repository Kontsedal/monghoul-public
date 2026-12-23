/**
 * The `operationLogs:changed` event: the operation IDs of the log rows
 * that began, changed a step or ended. It holds IDs only, so an open Logs window reads what it
 * shows through the routes.
 *
 * - The changes of 250 ms go out as one event, each ID once.
 * - An end goes out at once, with the IDs that wait, so a window sees a finished row without the
 *   wait. The window's 30 s poll stays as a safety net.
 * - An emit that throws changes nothing for the log writer.
 */
import { logger, serializeError } from '../platform/logger';

const LOG_CHANGES_DELAY_MS = 250;

export class LogChanges {
  readonly #emit: (operationIds: string[]) => void;
  readonly #delayMs: number;
  readonly #pending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(emit: (operationIds: string[]) => void, delayMs = LOG_CHANGES_DELAY_MS) {
    this.#emit = emit;
    this.#delayMs = delayMs;
  }

  /** The row of `operationId` changed; `ended` sends the event now. */
  changed(operationId: string, ended = false): void {
    this.#pending.add(operationId);
    if (ended) {
      this.flush();
      return;
    }
    if (this.#timer !== null) return;
    this.#timer = setTimeout(() => this.flush(), this.#delayMs);
    this.#timer.unref?.();
  }

  /** Sends the waiting IDs as one event. */
  flush(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#pending.size === 0) return;
    const operationIds = [...this.#pending];
    this.#pending.clear();
    try {
      this.#emit(operationIds);
    } catch (error) {
      logger.warn({ error: serializeError(error) }, 'The log change event was not sent');
    }
  }
}
