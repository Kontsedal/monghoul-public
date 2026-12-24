/**
 * Progress reporting for a long data-transfer task. 100 is a verdict, not a percentage:
 * `OperationsModel.updateProgress` turns the first 100 into `completed` and broadcasts success.
 * Read-ahead lets `fraction()` reach 1 while parsed documents are still queued, so a report from
 * inside a loop is clamped below 100, and only the report after the work returns may claim it.
 */

/** The highest percentage a report from inside a read loop may carry. */
export const MAX_IN_PROGRESS_PERCENT = 99;

/**
 * Clamp a computed percentage to what an in-loop report may claim: a whole number in 0..99.
 *
 * Use it at every site that derives a percentage from a stream fraction or a processed count.
 * Do NOT use it for the final report, which is the one place 100 is true.
 */
export function inProgressPercent(percentage: number): number {
  // Only a NaN falls back to the start. An overshoot clamps to the ceiling like any other
  // too-large number, because a bar that jumps back to 0 reads as a restart.
  if (Number.isNaN(percentage)) return 0;
  return Math.min(Math.max(Math.floor(percentage), 0), MAX_IN_PROGRESS_PERCENT);
}
