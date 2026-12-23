/**
 * Queries for the `operationLogs` router: the canonical activity reads and the log settings, on the
 * root defaults (`queries/defaults.ts`). `LogsModal` is the only cached reader:
 * `platform/diagnostics.ts` reads through the vanilla client, and `data/serverPush/serverPush.controller.ts` (on
 * `operationLogs:invalidate`) and `data/serverPush/serverPush.operationLogs.ts` (on `operationLogs:changed`)
 * only invalidate.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type { ActivityPage } from '@shared/activity';

export type {
  ActivityDetail,
  ActivityFacetCounts,
  ActivityRow,
  ActivityState,
  ActivityStep
} from '@shared/activity';

type ListInput = NonNullable<Parameters<TrpcClient['operationLogs']['listActivities']['query']>[0]>;

/**
 * The filter as the routes take it: taken from the procedure, because its category and
 * action lists are the registered values, which `@shared/activity` types as text.
 */
export type ActivityFilter = NonNullable<ListInput['filter']>;

export type ResponseStorageConfig = Awaited<
  ReturnType<TrpcClient['operationLogs']['getResponseStorageConfig']['query']>
>;

/**
 * The first page, the facets and the counts poll on this beat. The `operationLogs:changed` event
 * refreshes them when a row changes, so the poll is a safety net only.
 */
const LIST_POLL_MS = 30_000;
/** A later page does not poll; see `activityPageQuery`. */
const LATER_PAGE_GAP_MS = 24 * 60 * 60 * 1000;
/** Storage size moves slowly, so it polls at half the rate. */
const STORAGE_POLL_MS = 10000;

/**
 * One page of the list: the filter, and for a later page the cursor and the boundary of the
 * first-page read that started the walk.
 */
export interface ActivityPageKey {
  filter: ActivityFilter;
  pageSize: number;
  cursor?: string;
  boundary?: string;
}

/** A page, marked with whether it is the first one: only the first page polls. */
export interface ActivityListPage extends ActivityPage {
  firstPage: boolean;
}

/**
 * One page of the activity list. The first page reads a new snapshot at each refresh, so new
 * work shows. A later page reads the snapshot its cursor names and does not poll: its rows do not
 * move, and a refresh of the first page starts a new walk.
 *
 * The interval thunk sees only the data, so the page says whether it is the first. A later page
 * gets one refresh before its data lands, because the thunk's first answer has no data. After
 * that its gap is one day: a gap of 0 stops the timer too, but olas warns about it in a dev build.
 */
export const activityPageQuery = defineQuery({
  id: 'operationLogs.listActivities',
  key: (input: ActivityPageKey) => [input],
  fetcher: async ({ signal, deps }, input: ActivityPageKey): Promise<ActivityListPage> => {
    const page = await deps.trpc.operationLogs.listActivities.query(input, { signal });
    return { ...page, firstPage: input.cursor === undefined };
  },
  refetchInterval: (page) => (page?.firstPage === false ? LATER_PAGE_GAP_MS : LIST_POLL_MS)
});

/** The number of records the filter matches, at the list's boundary. */
export const activityCountQuery = defineQuery({
  id: 'operationLogs.countActivities',
  key: (input: { filter: ActivityFilter; boundary?: string }) => [input],
  fetcher: ({ signal, deps }, input: { filter: ActivityFilter; boundary?: string }) =>
    deps.trpc.operationLogs.countActivities.query(input, { signal }),
  // Each poll of page 1 reads a new boundary, so the key changes every few seconds: the count
  // on screen stays until the new one lands, and the pager does not blink.
  keepPreviousData: true
});

/**
 * The values the filters can offer, each under the other filters. Read now, not at a
 * boundary, on the list's beat: the collection dropdown takes the collections that the logs
 * mention, not only the page on screen.
 */
export const activityFacetsQuery = defineQuery({
  id: 'operationLogs.activityFacets',
  key: (filter: ActivityFilter) => [filter],
  fetcher: ({ signal, deps }, filter: ActivityFilter) =>
    deps.trpc.operationLogs.activityFacets.query({ filter }, { signal }),
  refetchInterval: LIST_POLL_MS
});

/**
 * The total of a filter and its counts by state, category and origin. Each group
 * is counted under the filter less its own field, so an option shows how many rows it would give.
 * The previous counts stay on screen while a new key loads, so the option labels do not blink.
 */
export const activityCountsQuery = defineQuery({
  id: 'operationLogs.activityCounts',
  key: (filter: ActivityFilter) => [filter],
  fetcher: ({ signal, deps }, filter: ActivityFilter) =>
    deps.trpc.operationLogs.activityCounts.query({ filter }, { signal }),
  keepPreviousData: true,
  refetchInterval: LIST_POLL_MS
});

/** The steps of one operation, keyed by its operation ID (at most 64). */
export const activityStepsQuery = defineQuery({
  id: 'operationLogs.listActivitySteps',
  key: (operationId: string) => [operationId],
  fetcher: ({ signal, deps }, operationId: string) =>
    deps.trpc.operationLogs.listActivitySteps.query({ operationId }, { signal })
});

/** How many children a nested row reads at most. A larger group links to its own list. */
export const CHILDREN_PAGE_SIZE = 50;

/**
 * The first children of one operation, keyed by the parent's operation ID. It takes no
 * other filter, because the row's own `children` summary counts every visible child, and the
 * nested rows and the summary must agree.
 */
export const activityChildrenQuery = defineQuery({
  id: 'operationLogs.listActivities.children',
  key: (parentOperationId: string) => [parentOperationId],
  fetcher: ({ signal, deps }, parentOperationId: string) =>
    deps.trpc.operationLogs.listActivities.query(
      { filter: { parentOperationId }, pageSize: CHILDREN_PAGE_SIZE },
      { signal }
    )
});

/** Bytes the log table occupies. Drives the storage badge and the 50 MB warning. */
export const operationLogsStorageSizeQuery = defineQuery({
  id: 'operationLogs.storageSize',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.operationLogs.storageSize.query(undefined, { signal }),
  refetchInterval: STORAGE_POLL_MS
});

/**
 * One record with its captured request and response. Three subscribers share this
 * definition (the selected log, and both sides of the diff), each with its own `enabled` gate.
 */
export const activityDetailQuery = defineQuery({
  id: 'operationLogs.getActivity',
  key: (logId: string) => [logId],
  fetcher: ({ signal, deps }, logId: string) =>
    deps.trpc.operationLogs.getActivity.query({ logId }, { signal })
});

/** How many entries the sidecar keeps; `-1` means unlimited. */
export const operationLogsRetentionLimitQuery = defineQuery({
  id: 'operationLogs.getRetentionLimit',
  key: () => [],
  fetcher: ({ signal, deps }) =>
    deps.trpc.operationLogs.getRetentionLimit.query(undefined, { signal })
});

/** Whether (and how much of) a query response is stored alongside each log. */
export const operationLogsResponseConfigQuery = defineQuery({
  id: 'operationLogs.getResponseStorageConfig',
  key: () => [],
  fetcher: ({ signal, deps }) =>
    deps.trpc.operationLogs.getResponseStorageConfig.query(undefined, { signal })
});
