/**
 * SlowQueries' HISTORY BUFFER — the map of slow operations seen since the tab opened, folded from
 * each `currentOp` sample, plus the fresh-op highlight that is computed from the same snapshot.
 *
 * It is its own module because that fold is the densest ninety lines in the feature — which reads
 * are tracked and which are `peek`ed, why the previous highlight timer is deliberately NOT cleared,
 * why a later sample must not erase a plan summary it has lost, and how the buffer is trimmed —
 * and none of it interacts with the filters, the sorts, the polls or the exports. Its whole
 * interface is "the ops subscription in, `history` out", plus the highlight signal it writes, which
 * the controller owns because the view reads it directly.
 */

import type { Ctx } from '@kontsedal/olas-core';
import { type Signal, signal } from '@kontsedal/olas-core';
import {
  DEFAULT_HISTORY_THRESHOLD_SECS,
  type HistoryEntry,
  MAX_HISTORY,
  NEW_OP_HIGHLIGHT_MS,
  type Operation
} from './slowQueries.helpers';
import { opKey } from './slowQueriesFormat';

export interface SlowQueriesHistoryCollaborators {
  /** The `currentOp` subscription — the only input; every fold reads one sample of it. */
  opsSub: { data: { value: { operations?: unknown } | undefined } };
  /** The fresh-op highlight set the view reads. Written here, owned by the controller. */
  newOpIds: Signal<ReadonlySet<string>>;
}

export function createSlowQueriesHistory(
  ctx: Ctx,
  collaborators: SlowQueriesHistoryCollaborators
): Signal<ReadonlyMap<string, HistoryEntry>> {
  const { opsSub, newOpIds } = collaborators;

  /**
   * An immutable signal rebuilt by the one effect below; `historyOps` / `historySize` are
   * computeds over it.
   */
  const history = signal<ReadonlyMap<string, HistoryEntry>>(new Map());

  /**
   * Plain `let`, not a signal: nothing renders the previous id set, and keeping it
   * out of the reactive graph is what stops the effect re-triggering itself
   * (`longTask()`'s `taskSeen`, `pollLoop`'s `cancelled`).
   */
  let prevOpIds: ReadonlySet<string> = new Set();

  ctx.effect(() => {
    const operations = opsSub.data.value?.operations as Operation[] | undefined;
    if (!operations) return;

    const now = ctx.deps.now();
    const currentIds = new Set(operations.map((op) => opKey(op)));

    // Fresh-op highlight. Same effect as the buffer, because both are computed from the same
    // snapshot and the same `prevOpIds`.
    const freshIds = new Set<string>();
    for (const id of currentIds) {
      if (!prevOpIds.has(id)) freshIds.add(id);
    }
    if (freshIds.size > 0) {
      newOpIds.set(freshIds);
      /**
       * **Quirk**: the previous batch's timer is deliberately *not* cleared, so a batch
       * landing less than 2s after another has its highlight cut short by the older timer. Pinned.
       *
       * It is not cleared at **dispose** either. Not because the write is suppressed — a
       * post-dispose `signal.set` lands, and the kill-timer dispose test relies on exactly that to
       * observe the *absence* of a write — but because it is harmless: nothing reads a disposed
       * controller, so the leak is a leak and not a behavior change.
       */
      setTimeout(() => newOpIds.set(new Set()), NEW_OP_HIGHLIGHT_MS);
    }

    /**
     * `peek`, not `value`: this effect writes the signal it would otherwise track.
     *
     * With `.value` the write would re-run this effect, and the second pass would produce a
     * deep-equal map and settle, so today the two behave the same. Keeping a written signal out of
     * its own dependency set is what stops the next edit here from being a live loop.
     */
    const next = new Map(history.peek());

    // Ops that have left the live list have finished. New objects rather than an in-place field
    // write, which is the whole point of an immutable buffer.
    for (const [id, entry] of next) {
      if (!currentIds.has(id) && entry.completedAt === null) {
        next.set(id, { ...entry, completedAt: now });
      }
    }

    for (const op of operations) {
      // The row is still listed but its run ended: its duration fell under the threshold (a
      // PostgreSQL session went idle, a Redis client stopped waiting) or below the recorded one (a
      // new run). The recorded run completes under a key of its own.
      const listed = next.get(opKey(op));
      if (
        listed &&
        listed.completedAt === null &&
        (op.durationSecs < DEFAULT_HISTORY_THRESHOLD_SECS || op.durationSecs < listed.durationSecs)
      ) {
        const done = `${opKey(op)}@${listed.seenAt}`;
        next.delete(opKey(op));
        next.set(done, { ...listed, key: done, completedAt: now });
      }
      if (op.durationSecs >= DEFAULT_HISTORY_THRESHOLD_SECS) {
        const key = opKey(op);
        const existing = next.get(key);
        if (existing) {
          // The `||` fallbacks matter: a later sample that has lost its plan or command shape must
          // not erase the one already recorded.
          next.set(key, {
            ...existing,
            durationSecs: op.durationSecs,
            durationMicros: op.durationMicros,
            planSummary: op.planSummary || existing.planSummary,
            commandShape: op.commandShape || existing.commandShape,
            rawCommand: op.rawCommand || existing.rawCommand,
            // An engine's row with its own fields (PostgreSQL) carries its state,
            // wait and blockers as they are now. MongoDB's rows have none and keep their fields.
            ...(op.fields
              ? {
                  type: op.type,
                  waitingForLock: op.waitingForLock,
                  blockedBy: op.blockedBy ?? [],
                  fields: op.fields
                }
              : {})
          });
        } else {
          next.set(key, { ...op, seenAt: now, completedAt: null });
        }
      }
    }

    if (next.size > MAX_HISTORY) {
      const entries = [...next.entries()].sort((a, b) => a[1].seenAt - b[1].seenAt);
      for (const [key] of entries.slice(0, entries.length - MAX_HISTORY)) next.delete(key);
    }

    prevOpIds = currentIds;
    history.set(next);
  });

  return history;
}
