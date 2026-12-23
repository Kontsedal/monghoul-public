/**
 * A key's TTL in the inspector, as it counts down. Pure: the view gives the clock.
 *
 * Four states. `expires` counts down from the `PTTL` of the last read and the client's time of
 * that read; it never claims the key expired. At zero it is `maybe-expired`, which says so until
 * the next action reads `PTTL` again. A negative `PTTL` is `none`. A fact with no
 * readable `PTTL` is `unknown`. The math is `BigInt`, as a `PTTL` can pass 2^53.
 */
import { DURATION_UNITS, durationText } from '../redisKeyLook';

export type TtlState =
  | { kind: 'expires'; text: string; remainingMs: bigint }
  | { kind: 'none' }
  | { kind: 'maybe-expired' }
  | { kind: 'unknown' };

/** The state of `pttl`, read at `readAt`, at the client time `now`. */
export function ttlState(pttl: string | undefined, readAt: number, now: number): TtlState {
  if (pttl === undefined || !/^-?\d+$/.test(pttl)) return { kind: 'unknown' };
  const ms = BigInt(pttl);
  if (ms < 0n) return { kind: 'none' };
  // A clock set back never makes the TTL grow.
  const elapsed = BigInt(Math.max(0, Math.floor(now - readAt)));
  const remainingMs = ms - elapsed;
  if (remainingMs <= 0n) return { kind: 'maybe-expired' };
  return { kind: 'expires', text: `Expires in ${durationText(remainingMs)}`, remainingMs };
}

/**
 * The milliseconds until the words of `state` change, or null when they never change.
 * The words show two units, so the smaller one says how often they change: each second under an
 * hour, each minute under a day, each hour above. So the wait is one hour at most, well under the
 * 2^31 ms a `setTimeout` takes.
 */
export function nextTtlChange(state: TtlState): number | null {
  if (state.kind !== 'expires') return null;
  const rest = state.remainingMs;
  // `under 1s` changes when the TTL reaches zero.
  if (rest < 1_000n) return Number(rest);
  const first = DURATION_UNITS.findIndex(([, size]) => rest >= size);
  const shown = DURATION_UNITS[Math.min(first + 1, DURATION_UNITS.length - 1)];
  const size = shown?.[1] ?? 1_000n;
  // The count of the smaller unit drops one millisecond after the rest falls under its edge.
  return Number((rest % size) + 1n);
}
