/**
 * The Logs modal's keyset pages. The first page reads a new snapshot per refresh and answers a
 * boundary and the next cursor; later pages read with their cursor and that first read's boundary,
 * so new records never shift a page. This keeps the walk (page number, one cursor per page, the
 * boundary), so "51–100 of 237" holds. A boundary the server no longer keeps (restart, many newer
 * lists) answers BAD_REQUEST, and the walk restarts at page 1. A sibling module
 * (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery, signal } from '@kontsedal/olas-core';
import {
  type ActivityFilter,
  type ActivityPageKey,
  activityCountQuery,
  activityPageQuery
} from '@renderer/data/queries/operationLogs';
import { PAGE_SIZE } from '../logsModal.helpers';

/** What the place keeps of a walk, so a modal that comes back shows the same page. */
export interface LogsWalk {
  page: number;
  /** `cursors[n]` reads page `n`; page 0 needs none. */
  cursors: string[];
  boundary: string | null;
  /**
   * The filter of the first-page read that started the walk. A later page reads with it, so a
   * relative time range, whose start moves each minute, does not change the cursor's filter.
   * A walk with no filter starts again at page 1.
   */
  filter?: ActivityFilter;
}

const isBadRequest = (error: unknown) =>
  (error as { data?: { code?: string } } | null)?.data?.code === 'BAD_REQUEST';

export function createLogsPaging(
  ctx: Ctx,
  filter: ReadSignal<ActivityFilter>,
  restored: LogsWalk | undefined,
  /** The first page holds while the user reads down it (`logsModal.live.ts`). */
  holdFirstPage?: ReadSignal<boolean>
) {
  // A walk from before the filter was kept (an older place) starts again at page 1.
  const walk = restored?.filter === undefined ? undefined : restored;
  const page = signal(walk?.page ?? 0);
  const cursors = signal<string[]>(walk?.cursors ?? []);
  /** The boundary of the first-page read that started the walk. Page 0 reads none. */
  const walkBoundary = signal<string | null>(walk?.boundary ?? null);
  /** The filter of that read: a later page and its count read with it. */
  const walkFilter = signal<ActivityFilter | null>(walk?.filter ?? null);
  /** The filter a read uses: the live filter on page 0, the walk's on a later page. */
  const readFilter = computed<ActivityFilter>(() =>
    page.value === 0 ? filter.value : (walkFilter.value ?? filter.value)
  );

  /** The list's key: a page and the filter. A poll of page 0 keeps the key and its selection. */
  const pageKey = computed<ActivityPageKey>(() => {
    const base: ActivityPageKey = { filter: readFilter.value, pageSize: PAGE_SIZE };
    const at = page.value;
    if (at === 0) return base;
    const cursor = cursors.value[at];
    const boundary = walkBoundary.value;
    return {
      ...base,
      ...(cursor === undefined ? {} : { cursor }),
      ...(boundary === null ? {} : { boundary })
    };
  });

  /**
   * Off while the first page holds: no subscriber, so a refresh only marks it stale, and its rows
   * stay on screen (`keepDataWhileDisabled`). A later page never holds, since it does not move.
   */
  const logs = createQuery(ctx, activityPageQuery, {
    key: (): [ActivityPageKey] => [pageKey.value],
    enabled: () => page.value > 0 || !(holdFirstPage?.value ?? false),
    keepDataWhileDisabled: true
  });

  /** The boundary the count reads at: page 0's latest snapshot, or the walk's. */
  const boundary = computed(() =>
    page.value === 0 ? (logs.data.value?.boundary ?? null) : walkBoundary.value
  );

  const totalCount = createQuery(ctx, activityCountQuery, {
    key: (): [{ filter: ActivityFilter; boundary?: string }] => {
      const at = boundary.value;
      return [{ filter: readFilter.value, ...(at === null ? {} : { boundary: at }) }];
    },
    // The first page answers the boundary: a count before it would read twice on open.
    enabled: () => page.value > 0 || logs.data.value !== undefined
  });

  const totalPages = computed(() => {
    const count = totalCount.data.value;
    return count ? Math.ceil(count / PAGE_SIZE) : 0;
  });

  /** Back to page 1 and a new walk: a filter change, a new search, or a refused boundary. */
  function reset(): void {
    page.set(0);
    cursors.set([]);
    walkBoundary.set(null);
    walkFilter.set(null);
  }

  /**
   * A boundary the server no longer keeps answers BAD_REQUEST: the walk starts again at page 1.
   * Page 0 has no boundary, so it never sees this error.
   */
  ctx.effect(() => {
    const error = logs.error.value;
    if (error !== undefined && page.peek() > 0 && isBadRequest(error)) reset();
  });

  /**
   * Whether a turn on can happen: the page on screen has landed and has a next page. A re-keyed
   * query serves the page before it for one turn, and that page's cursor would skip a page.
   */
  const canTurnOn = computed(() => !logs.isLoading.value && !!logs.data.value?.nextCursor);

  /** One page on, with the cursor of the page on screen. */
  function next(): boolean {
    const data = logs.data.value;
    if (!canTurnOn.value || !data?.nextCursor) return false;
    const at = page.value;
    if (at === 0) {
      walkBoundary.set(data.boundary);
      walkFilter.set(pageKey.peek().filter);
    }
    const nextCursors = cursors.value.slice(0, at + 1);
    nextCursors[at + 1] = data.nextCursor;
    cursors.set(nextCursors);
    page.set(at + 1);
    return true;
  }

  function previous(): boolean {
    const at = page.value;
    if (at === 0) return false;
    page.set(at - 1);
    return true;
  }

  return {
    page,
    pageKey,
    logs,
    totalCount,
    totalPages,
    canTurnOn,
    reset,
    next,
    previous,
    /** What the place keeps. */
    walk: (): LogsWalk => ({
      page: page.peek(),
      cursors: cursors.peek(),
      boundary: walkBoundary.peek(),
      ...(walkFilter.peek() === null ? {} : { filter: walkFilter.peek() as ActivityFilter })
    })
  };
}
