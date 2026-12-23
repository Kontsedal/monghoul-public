import type { ActivityFilter, ActivityPage, ActivityRow, ActivityState } from '@shared/activity';
import {
  ACTIVITY_ACTIONS,
  type ActivityCategory
} from '@sidecar/operations/activity/activitySchema';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';

/** The states of a row that has ended. */
const ENDED_STATES: readonly ActivityState[] = [
  'success',
  'error',
  'cancelled',
  'unknown',
  'interrupted'
];

/**
 * The categories of the work itself: every category but the connection and catalog rows the runtime
 * writes around it. `connectionLogs.ts` reads those.
 */
const WORK_CATEGORIES = (Object.keys(ACTIVITY_ACTIONS) as ActivityCategory[]).filter(
  (category) => category !== 'connection' && category !== 'catalog'
);

/** The tRPC caller's `operationLogs` router, as far as this helper uses it. */
interface ActivityCaller {
  // The input is loose on purpose: the router types its filter with its own zod output.
  listActivities(input: any): Promise<ActivityPage>;
}

/**
 * Every activity row that matches the filter, newest first. It reads all the pages under one
 * boundary and uses `mode: 'all'`, so a child row shows beside its parent. A model reads with no
 * window cap.
 *
 * It leaves out an active row. A test that wants one names `states` in the filter. This way a
 * wait for "the log row" waits for the row to end.
 *
 * It leaves out the connection and catalog rows too, unless the filter names `categories`: a
 * MongoDB query's connect writes a `connection.open` child, and a test of the query counts the
 * query's own rows.
 */
export async function activityRows(
  source: ActivityCaller | OperationLogsModel,
  filter: ActivityFilter = {}
): Promise<ActivityRow[]> {
  const rows: ActivityRow[] = [];
  let cursor: string | undefined;
  let boundary: string | undefined;
  for (;;) {
    const input = {
      filter: {
        mode: 'all' as const,
        states: [...ENDED_STATES],
        categories: WORK_CATEGORIES,
        ...filter
      },
      pageSize: 200,
      ...(cursor === undefined ? {} : { cursor }),
      ...(boundary === undefined ? {} : { boundary })
    };
    const page: ActivityPage =
      source instanceof OperationLogsModel
        ? source.listActivities({ ...input, window: undefined })
        : await source.listActivities(input);
    rows.push(...page.rows);
    if (page.nextCursor === null) return rows;
    cursor = page.nextCursor;
    boundary = page.boundary ?? undefined;
  }
}

/** The MongoDB database and collection a row's saved target names, if it names them. */
export function targetOf(row: Pick<ActivityRow, 'targetSnapshot'>): {
  database?: string;
  collection?: string;
} {
  const { targetSnapshot } = row;
  if (targetSnapshot.kind !== 'saved' || targetSnapshot.native?.providerId !== 'mongodb') {
    return {};
  }
  const { database, collection } = targetSnapshot.native;
  return {
    ...(database === undefined ? {} : { database }),
    ...(collection === undefined ? {} : { collection })
  };
}
