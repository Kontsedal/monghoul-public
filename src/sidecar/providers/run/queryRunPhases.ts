/**
 * The phases of one run's log row, marked as they happen and written once before the row ends, so a
 * run that never waits, stops or commits writes no step. `queued` is the wait for an admission
 * slot. `cancelling` runs from the stop request to the end and ends `success` when the run ended
 * cancelled. `committing` runs from the commit to the end, and stays open with no outcome for an
 * `unknown` write. A failed step write changes nothing for the run.
 */
import type { ActivityPhase, OperationLogsService } from '../../operations/operationLogsService';
import { logger, serializeError } from '../../platform/logger';
import type { ExecutorOutcome } from './queryRunTypes';

type Status = ExecutorOutcome['status'];

export class RunPhases {
  readonly #owner: Pick<OperationLogsService, 'phase'>;
  readonly #operationId: string;
  #queuedAt: number | null = null;
  #cancellingAt: number | null = null;
  #committingAt: number | null = null;
  readonly #steps: ActivityPhase[] = [];
  #written = false;

  constructor(owner: Pick<OperationLogsService, 'phase'>, operationId: string) {
    this.#owner = owner;
    this.#operationId = operationId;
  }

  /** The run waits for a slot. */
  queued(): void {
    this.#queuedAt ??= Date.now();
  }

  /** The run's wait ended: it got a slot, or it stopped while it waited. */
  dequeued(stopped: boolean): void {
    if (this.#queuedAt === null) return;
    this.#steps.push({
      phase: 'queued',
      startedAt: this.#queuedAt,
      finishedAt: Math.max(this.#queuedAt, Date.now()),
      outcome: stopped ? 'cancelled' : 'success'
    });
    this.#queuedAt = null;
  }

  /** A stop was asked for. */
  cancelling(): void {
    this.#cancellingAt ??= Date.now();
  }

  /** The write's commit went out. */
  committing(): void {
    this.#committingAt ??= Date.now();
  }

  /** Writes the steps in the order they started, once, before the row ends. */
  write(status: Status): void {
    if (this.#written) return;
    this.#written = true;
    this.dequeued(status === 'cancelled');
    const now = Date.now();
    if (this.#committingAt !== null) {
      this.#steps.push(
        status === 'unknown'
          ? { phase: 'committing', startedAt: this.#committingAt }
          : {
              phase: 'committing',
              startedAt: this.#committingAt,
              finishedAt: Math.max(this.#committingAt, now),
              outcome:
                status === 'success' ? 'success' : status === 'cancelled' ? 'cancelled' : 'error'
            }
      );
    }
    if (this.#cancellingAt !== null) {
      this.#steps.push({
        phase: 'cancelling',
        startedAt: this.#cancellingAt,
        finishedAt: Math.max(this.#cancellingAt, now),
        ...(status === 'cancelled' ? { outcome: 'success' as const } : {})
      });
    }
    for (const step of this.#steps.sort((a, b) => a.startedAt - b.startedAt)) {
      try {
        this.#owner.phase(this.#operationId, step);
      } catch (error) {
        logger.warn(
          { operationId: this.#operationId, error: serializeError(error) },
          'A query log phase was not stored'
        );
      }
    }
  }
}
