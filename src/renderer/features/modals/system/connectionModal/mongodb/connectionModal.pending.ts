/**
 * The connection modal's pending flags: one per write, and the attempt counter that keeps a
 * superseded run from releasing its flag.
 */
import { type Signal, signal } from '@kontsedal/olas-core';

/**
 * One mutation's share of `isLoading`, plus the attempt counter that keeps a
 * superseded run from releasing it. See `tracked` for why that is needed.
 */
export interface PendingGauge {
  /** What `isLoading` reads. */
  readonly active: Signal<boolean>;
  /** Bumped once per attempt; only the latest may clear `active`. */
  seq: number;
}

export function pendingGauge(): PendingGauge {
  return { active: signal(false), seq: 0 };
}

/**
 * Hold one gauge up for exactly the length of one request.
 *
 * **The attempt check is what makes overlapping runs behave.** Because Cancel does not abort
 * the request, "Test → Cancel → Test again" leaves two live attempts on the same mutation;
 * the first to settle must not release a flag the second is holding, or the Save button goes
 * live while the footer still offers to cancel.
 */
export async function tracked<T>(gauge: PendingGauge, run: () => Promise<T>): Promise<T> {
  const attempt = ++gauge.seq;
  gauge.active.set(true);
  try {
    return await run();
  } finally {
    if (attempt === gauge.seq) gauge.active.set(false);
  }
}
