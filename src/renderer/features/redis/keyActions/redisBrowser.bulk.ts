/**
 * The key browser's bulk actions in the window: Delete and Set TTL on the selected keys the list
 * shows, and Delete Keys Matching Pattern with the filter bar's pattern and type.
 *
 * - Each action asks `redisBulk.prepare` first: a pattern is counted there, and a pattern with no
 *   key asks nothing. The confirm names the count and the first keys (`redisBulkConfirm`). Cancel
 *   sends nothing and keeps the selection.
 * - The run is one operation (`redisBulk.run`); Stop cancels it, or aborts a count in flight.
 * - After a delete the keys the run reached that went (deleted, or gone already) leave the list
 *   and the selection; a key the server refused stays in both. After Set TTL the facts of every
 *   selected key are forgotten, so each reads again when it shows.
 * - A pattern run that ended complete with the tab's own scanned pattern and type scans again: the
 *   filters do not prove which loaded keys went. Any other end offers Scan.
 * - One bulk action runs at a time, from its review to its end, and none while a key action or
 *   the draft's Apply runs. The sidecar refuses a second run of the tab too.
 * - A lost answer of the run is an unknown outcome: the run may still go on.
 */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ConfirmOptions } from '@renderer/platform/services';
import { redisBulkConfirm } from '@renderer/workspace/providers/redis/redisBulkConfirm';
import { isLostReply } from '@renderer/workspace/providers/runSubmissions';
import {
  bulkSummaryText,
  keysText,
  type RedisBulkAction,
  type RedisBulkNoMatch,
  type RedisBulkReview,
  type RedisBulkSummary
} from '@shared/providers/redis/redisBulk';
import { isRedisTtl, TTL_TEXT } from '@shared/providers/redis/redisKeyPlans';
import { KEY_BUSY_TEXT, type RedisTtlUnit, ttlSecondsOf } from './redisBrowser.keyWrites';

/** What the bar shows while an action is on: its count first, then its run. */
export type RedisBulkPhase =
  { kind: 'idle' } | { kind: 'counting'; pattern: string } | { kind: 'running'; text: string };

/** The line after a run: its words, its tone, and Scan when the list may be out of date. */
export interface RedisBulkOutcome {
  tone: 'success' | 'error';
  text: string;
  scan: boolean;
}

export interface RedisBulkDeps {
  /** The selected keys the list shows, in list order. */
  selected(): readonly string[];
  /** The filter bar's pattern and type, or the words of their problem. */
  pattern(): { pattern: string; type: string } | { problem: string };
  /** The pattern and the type of the last new scan: the loaded keys all match them. */
  scanned(): { pattern: string; type: string };
  /** Why the tab may not write now, or null. */
  refusal(): string | null;
  /** A key action or the draft's Apply runs. */
  busy(): boolean;
  prepare(
    action: RedisBulkAction,
    signal: AbortSignal
  ): Promise<RedisBulkReview | RedisBulkNoMatch>;
  run(action: RedisBulkAction, token: string, operationId: string): Promise<RedisBulkSummary>;
  cancel(operationId: string): void;
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** Takes keys out of the list and the selection, in one change. */
  removeKeys(keys: readonly string[]): void;
  /** A new scan with the filters: after a complete pattern run of the tab's own filters. */
  rescan(): void;
  /** Forgets these keys' facts, and reads the inspector again when it shows one of them. */
  refreshFacts(keys: readonly string[]): void;
  toastError(text: string): void;
}

export interface RedisBulk {
  readonly phase: ReadSignal<RedisBulkPhase>;
  readonly outcome: ReadSignal<RedisBulkOutcome | null>;
  /** The bar's TTL form is open. */
  readonly ttlOpen: ReadSignal<boolean>;
  openTtl(): void;
  closeTtl(): void;
  deleteSelected(): Promise<void>;
  /** Null closes the form; a text is the refusal to show under the field. */
  setTtlSelected(amount: string, unit: RedisTtlUnit): Promise<string | null>;
  deletePattern(): Promise<void>;
  stop(): void;
  dismiss(): void;
}

/** "1 hour", "30 seconds": the TTL as typed, for the confirm. */
const ttlWords = (amount: string, unit: RedisTtlUnit) => {
  const count = Number(amount.trim());
  return `${count.toLocaleString('en-US')} ${count === 1 ? unit.slice(0, -1) : unit}`;
};

/** A run whose answer the window lost. */
export const BULK_LOST_REPLY_TEXT =
  'The window lost the answer of the run, so its outcome is unknown. It may still run: see Operations. Scan to see which keys are left.';

const messageOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Unknown error';

/** The keys of a selection's run that left the server: reached, and not refused. */
export function keysGone(keys: readonly string[], summary: RedisBulkSummary): string[] {
  const failed = new Set(summary.failedKeys.map((one) => one.at));
  return keys.slice(0, summary.reached).filter((_, at) => !failed.has(at));
}

export function createRedisBulk(_ctx: Ctx, deps: RedisBulkDeps): RedisBulk {
  const phase = signal<RedisBulkPhase>({ kind: 'idle' });
  const outcome = signal<RedisBulkOutcome | null>(null);
  const ttlOpen = signal(false);
  let counting: AbortController | null = null;
  let runningId: string | null = null;
  /** An action between its click and its end: the review, the confirm or the run. */
  let pending = false;

  /** Why no action may start now, or null. */
  const blocked = () => {
    if (pending || phase.peek().kind !== 'idle' || deps.busy()) return KEY_BUSY_TEXT;
    return deps.refusal();
  };

  /** The review, the confirm and the run of one action; the words of its end go on the bar. */
  async function act(
    action: RedisBulkAction,
    words: (review: RedisBulkReview) => ConfirmOptions,
    running: (review: RedisBulkReview) => string
  ): Promise<RedisBulkSummary | null> {
    pending = true;
    try {
      return await reviewAndRun(action, words, running);
    } finally {
      pending = false;
    }
  }

  async function reviewAndRun(
    action: RedisBulkAction,
    words: (review: RedisBulkReview) => ConfirmOptions,
    running: (review: RedisBulkReview) => string
  ): Promise<RedisBulkSummary | null> {
    outcome.set(null);
    const abort = new AbortController();
    counting = abort;
    if (action.kind === 'pattern') phase.set({ kind: 'counting', pattern: action.pattern });
    let review: RedisBulkReview | RedisBulkNoMatch;
    try {
      review = await deps.prepare(action, abort.signal);
    } catch (error) {
      phase.set({ kind: 'idle' });
      // A Stop of the count ends quietly: nothing was written.
      if (!abort.signal.aborted)
        outcome.set({ tone: 'error', text: messageOf(error), scan: false });
      return null;
    } finally {
      counting = null;
    }
    if (review.keys === 0) {
      phase.set({ kind: 'idle' });
      const what =
        action.kind === 'pattern'
          ? `${action.pattern}${action.type ? ` with the type ${action.type}` : ''}`
          : '';
      // Only a whole count proves that no key matches.
      outcome.set(
        review.counted === 'all'
          ? { tone: 'success', text: `No key matches ${what}.`, scan: false }
          : {
              tone: 'error',
              text: `The count found no key that matches ${what} before it stopped at its limit, so keys may still match. Use a narrower pattern.`,
              scan: false
            }
      );
      return null;
    }
    const counted = review as RedisBulkReview;
    phase.set({ kind: 'idle' });
    if (!(await deps.confirm(words(counted)))) return null;
    const operationId = crypto.randomUUID();
    runningId = operationId;
    phase.set({ kind: 'running', text: running(counted) });
    try {
      return await deps.run(action, counted.token, operationId);
    } catch (error) {
      outcome.set(
        isLostReply(error)
          ? { tone: 'error', text: BULK_LOST_REPLY_TEXT, scan: true }
          : { tone: 'error', text: messageOf(error), scan: false }
      );
      return null;
    } finally {
      runningId = null;
      phase.set({ kind: 'idle' });
    }
  }

  /** The outcome line of a run: success only when every key went as asked. */
  const settle = (summary: RedisBulkSummary, total: number | undefined, scan: boolean) => {
    const clean = summary.ended === 'complete' && summary.failed === 0;
    const lost = summary.ended === 'lost' || summary.ended === 'failed';
    const text = bulkSummaryText(summary, total);
    outcome.set({
      tone: clean ? 'success' : 'error',
      text: lost ? `${text} Scan to see which keys are left.` : text,
      scan: scan || lost
    });
  };

  const refuse = (words: string) => deps.toastError(words);

  return {
    phase,
    outcome,
    ttlOpen,
    openTtl() {
      const words = blocked();
      if (words) {
        refuse(words);
        return;
      }
      ttlOpen.set(true);
    },
    closeTtl() {
      ttlOpen.set(false);
    },
    async deleteSelected() {
      const words = blocked();
      if (words) {
        refuse(words);
        return;
      }
      const keys = [...deps.selected()];
      if (keys.length === 0) return;
      const action: RedisBulkAction = { kind: 'delete', keys };
      const summary = await act(
        action,
        (review) => redisBulkConfirm(review, action),
        (review) => `Deleting ${keysText(review.keys)}…`
      );
      if (!summary) return;
      deps.removeKeys(keysGone(keys, summary));
      settle(summary, keys.length, false);
    },
    async setTtlSelected(amount, unit) {
      const seconds = ttlSecondsOf(amount, unit);
      if (seconds === null || !isRedisTtl(seconds)) return TTL_TEXT;
      const words = blocked();
      if (words) return words;
      const keys = [...deps.selected()];
      if (keys.length === 0) return null;
      const action: RedisBulkAction = { kind: 'expire', keys, seconds };
      ttlOpen.set(false);
      const summary = await act(
        action,
        (review) => redisBulkConfirm(review, action, ttlWords(amount, unit)),
        (review) => `Setting the TTL of ${keysText(review.keys)}…`
      );
      if (!summary) return null;
      deps.refreshFacts(keys);
      settle(summary, keys.length, false);
      return null;
    },
    async deletePattern() {
      const words = blocked();
      if (words) {
        refuse(words);
        return;
      }
      const filters = deps.pattern();
      if ('problem' in filters) {
        refuse(filters.problem);
        return;
      }
      const action: RedisBulkAction = {
        kind: 'pattern',
        pattern: filters.pattern,
        ...(filters.type ? { type: filters.type } : {})
      };
      const summary = await act(
        action,
        (review) => redisBulkConfirm(review, action),
        () => `Deleting the keys that match ${filters.pattern}…`
      );
      if (!summary) return;
      const scanned = deps.scanned();
      const whole =
        summary.ended === 'complete' &&
        summary.failed === 0 &&
        scanned.pattern === filters.pattern &&
        scanned.type === filters.type;
      if (whole) deps.rescan();
      settle(summary, undefined, !whole);
    },
    stop() {
      if (counting) {
        counting.abort();
        return;
      }
      if (runningId !== null) deps.cancel(runningId);
    },
    dismiss() {
      outcome.set(null);
    }
  };
}
