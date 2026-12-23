/**
 * The sidecar's `operationLogs:changed` event: the operation IDs of log rows that began, changed a
 * step or ended. A refresh of the list, count, facets and counts costs about 400 ms on a large
 * history, and a storm sends up to four events a second, so the reads refresh at most once a second
 * (the first at once, then one per second while events come); only reads with a subscriber refetch.
 * Every event also goes out unthrottled on `events.operationLogsChanged` for the Logs window's "New
 * activity" mark. Split from `serverPush.controller.ts` at the file-size cap.
 */
import type { Ctx } from '@kontsedal/olas-core';
import {
  activityChildrenQuery,
  activityCountQuery,
  activityCountsQuery,
  activityDetailQuery,
  activityFacetsQuery,
  activityPageQuery,
  activityStepsQuery
} from '@renderer/data/queries/operationLogs';
import { bindFor } from '@renderer/data/queries/rootQueries';

/** The shortest gap between two refreshes of the log reads. */
export const LOG_CHANGES_THROTTLE_MS = 1000;

export interface LogChanges {
  /** An `operationLogs:changed` event. */
  changed: (payload: unknown) => void;
  /** The stream connected again: an event sent while it was down is lost, so refresh all. */
  reconnected: () => void;
}

function idsOf(payload: unknown): string[] {
  const ids = (payload as { operationIds?: unknown } | undefined)?.operationIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

export function createLogChanges(ctx: Ctx): LogChanges {
  const { trpc, events } = ctx.deps;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The IDs of the events that came while the timer ran. `null` means "every step read". */
  let pending: Set<string> | null = new Set();
  let dirty = false;

  ctx.onDispose(() => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  });

  /**
   * Refresh the reads. The detail is keyed by log ID and the event names operation IDs, so every
   * detail refreshes. A child row names its own ID, not its parent's, so every child list does.
   * A steps read is keyed by the operation ID, so only the named ones refresh.
   */
  function refresh(ids: Set<string> | null): void {
    bindFor(trpc, activityPageQuery).invalidateAll();
    bindFor(trpc, activityCountQuery).invalidateAll();
    bindFor(trpc, activityFacetsQuery).invalidateAll();
    bindFor(trpc, activityCountsQuery).invalidateAll();
    bindFor(trpc, activityDetailQuery).invalidateAll();
    bindFor(trpc, activityChildrenQuery).invalidateAll();
    const steps = bindFor(trpc, activityStepsQuery);
    if (ids === null) steps.invalidateAll();
    else for (const id of ids) steps.invalidate(id);
  }

  function startWindow(): void {
    timer = setTimeout(() => {
      timer = null;
      if (!dirty) return;
      const ids = pending;
      pending = new Set();
      dirty = false;
      refresh(ids);
      startWindow();
    }, LOG_CHANGES_THROTTLE_MS);
  }

  function schedule(ids: string[] | null): void {
    if (timer === null) {
      refresh(ids === null ? null : new Set(ids));
      startWindow();
      return;
    }
    dirty = true;
    if (ids === null) pending = null;
    else if (pending !== null) for (const id of ids) pending.add(id);
  }

  return {
    changed(payload) {
      const operationIds = idsOf(payload);
      events.operationLogsChanged.emit({ operationIds });
      schedule(operationIds);
    },
    // The events sent while the stream was down are lost, so a held Logs window marks the change.
    reconnected() {
      events.operationLogsChanged.emit({ operationIds: [] });
      schedule(null);
    }
  };
}
