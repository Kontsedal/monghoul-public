/**
 * The states of one admitted query run and the moves between them. The coordinator drives each
 * run through them, and a move the table does not hold throws, so a run that skips a state is a
 * bug report and not a silent map update.
 *
 *   admitted ──▶ running ──▶ ran ──▶ publishing ──▶ settled
 *      │            │         ▲
 *      │            ▼         │
 *      │         stopping ────┘
 *      └──────────────────────────────────────────▶ settled
 *
 * - `admitted`: the run owns its tab, and the tab shows it executing.
 * - `running`: the operation is registered and the executor runs.
 * - `stopping`: a Stop, a newer run or the deadline asked the run to end.
 * - `ran`: the executor answered with its verdict. A stop no longer changes anything.
 * - `publishing`: the result, the log row and the operation row are being stored.
 * - `settled`: the run is over. A run whose executing mark failed settles from `admitted`.
 */

export type RunState = 'admitted' | 'running' | 'stopping' | 'ran' | 'publishing' | 'settled';

/** The legal moves from each state. */
export const RUN_TRANSITIONS: Readonly<Record<RunState, readonly RunState[]>> = {
  admitted: ['running', 'settled'],
  running: ['stopping', 'ran'],
  stopping: ['ran'],
  ran: ['publishing'],
  publishing: ['settled'],
  settled: []
};

export class IllegalRunTransitionError extends Error {
  constructor(operationId: string, from: RunState, to: RunState) {
    super(`Run ${operationId} cannot move from ${from} to ${to}.`);
    this.name = 'IllegalRunTransitionError';
  }
}

export interface RunLifecycle {
  readonly operationId: string;
  readonly state: RunState;
}

export function admitRun(operationId: string): RunLifecycle {
  return { operationId, state: 'admitted' };
}

/** Moves `run` to `to`, or throws `IllegalRunTransitionError`. */
export function advance(run: RunLifecycle, to: RunState): void {
  if (!RUN_TRANSITIONS[run.state].includes(to)) {
    throw new IllegalRunTransitionError(run.operationId, run.state, to);
  }
  (run as { state: RunState }).state = to;
}

/** Whether a stop still reaches the run: only before its verdict. */
export function stoppable(run: RunLifecycle): boolean {
  return run.state === 'running';
}
