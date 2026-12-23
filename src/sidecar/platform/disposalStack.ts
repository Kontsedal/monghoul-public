/**
 * What the sidecar closes at shutdown: each start-up step pushes the close of what it built, and
 * `dispose` runs them in reverse, one at a time. A close that fails logs and the next one runs.
 */
import { logger } from './logger';

export interface Disposal {
  /** What closes, for the order and the tests. */
  readonly name: string;
  close(): void | Promise<void>;
  /** The line logged after the close, when the shutdown names it. */
  readonly closedLine?: string;
  /** The line logged when the close throws. */
  readonly failedLine: string;
}

export class DisposalStack {
  readonly #entries: Disposal[] = [];
  #disposing: Promise<void> | null = null;

  /** Whether the shutdown began: a step built after it is closed at once. */
  get closing(): boolean {
    return this.#disposing !== null;
  }

  push(entry: Disposal): void {
    // A step that finished after the shutdown began: nothing else will close what it built.
    if (this.#disposing) {
      void this.#disposing.then(() => closeOne(entry));
      return;
    }
    this.#entries.push(entry);
  }

  /** Closes every entry in reverse, once. A second call returns the first call's promise. */
  dispose(): Promise<void> {
    this.#disposing ??= this.#closeAll();
    return this.#disposing;
  }

  async #closeAll(): Promise<void> {
    for (let entry = this.#entries.pop(); entry; entry = this.#entries.pop()) {
      await closeOne(entry);
    }
  }
}

async function closeOne(entry: Disposal): Promise<void> {
  try {
    await entry.close();
    if (entry.closedLine) logger.info(entry.closedLine);
  } catch (error) {
    logger.error({ error }, entry.failedLine);
  }
}
