/**
 * The Logs modal's live list, which does not move under a reader.
 *
 * - The first page refreshes on `operationLogs:changed` and a 30 s safety poll while the user is at
 *   the top.
 * - Scrolled down, the first page holds: its read is off, its rows stay, and a change sets "New
 *   activity". A later page reads a snapshot, so a change marks it too.
 * - "New activity" returns to the top and reads the list again; scrolling to the top does the same
 *   and clears the mark.
 *
 * A change is an event that names a row on screen, an event that names nothing (a reconnect), or a
 * change of the filter's counts while the list holds. An event for a row outside the filter sets no
 * mark. A row that ends while the list holds updates when the hold ends; the detail pane keeps its
 * own refreshes. A sibling module (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import type { ActivityRow } from '@renderer/data/queries/operationLogs';
import { LOG_CHANGES_THROTTLE_MS } from '@renderer/data/serverPush/serverPush.operationLogs';

export interface LogsLiveCollaborators {
  page: ReadSignal<number>;
  /** Scrolled down the list: set by the bridge, read by the pages' hold. */
  listScrolled: Signal<boolean>;
  /** Back to the first page. */
  reset: () => void;
  /** The rows on screen: the page's roots, or every row of a flat list. */
  rows: ReadSignal<ActivityRow[] | undefined>;
  /** The filter's counts and the filter they are of (`logsModal.counts.ts`). */
  changeKey: ReadSignal<{ filter: string; counts: string } | undefined>;
}

export function createLogsLive(ctx: Ctx, collaborators: LogsLiveCollaborators) {
  const { page, listScrolled, reset, rows, changeKey } = collaborators;
  const newActivity = signal(false);
  /** When the last change event came, by the injected clock, and what it named. */
  let lastChangeAt = Number.NEGATIVE_INFINITY;
  let lastChangeIds: readonly string[] = [];

  const holds = () => page.peek() > 0 || listScrolled.peek();

  /** The event changes a row on screen, or names none: a reconnect lost the events it missed. */
  function touchesList(operationIds: readonly string[]): boolean {
    if (operationIds.length === 0) return true;
    return (rows.peek() ?? []).some((row) => operationIds.includes(row.operationId));
  }

  ctx.on(ctx.deps.events.operationLogsChanged, ({ operationIds }) => {
    lastChangeAt = ctx.deps.now();
    lastChangeIds = operationIds;
    if (holds() && touchesList(operationIds)) newActivity.set(true);
  });

  /** At the top of the first page the list is live again, so the mark goes. */
  ctx.effect(() => {
    if (page.value === 0 && !listScrolled.value) newActivity.set(false);
  });

  /**
   * The counts when the hold started. A later change of them under the same filter is a row of
   * the filter that came, went or changed its state. A new filter, such as the 30 s step of a
   * relative time range, takes new counts without the mark.
   */
  let heldCounts: { filter: string; counts: string } | undefined;
  ctx.effect(() => {
    const key = changeKey.value;
    if (page.value === 0 && !listScrolled.value) {
      heldCounts = undefined;
      return;
    }
    if (key === undefined) return;
    if (heldCounts !== undefined && key.filter === heldCounts.filter) {
      if (key.counts !== heldCounts.counts) newActivity.set(true);
      return;
    }
    heldCounts = key;
  });

  /**
   * A change that came in the second before the hold starts may still have its trailing refresh
   * to come, which a held list does not read. So the hold starts with the mark set then, if that
   * change touches the list. A change of another row of the filter shows in
   * its counts, which refresh after the hold starts.
   */
  function setListScrolled(scrolled: boolean): void {
    if (scrolled === listScrolled.peek()) return;
    listScrolled.set(scrolled);
    if (
      scrolled &&
      ctx.deps.now() - lastChangeAt < LOG_CHANGES_THROTTLE_MS &&
      touchesList(lastChangeIds)
    ) {
      newActivity.set(true);
    }
  }

  /** "New activity": the top of the first page. The bridge scrolls the list to the top. */
  function showNewActivity(): void {
    newActivity.set(false);
    listScrolled.set(false);
    if (page.peek() > 0) reset();
  }

  return { newActivity, setListScrolled, showNewActivity };
}
