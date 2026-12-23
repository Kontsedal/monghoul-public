/**
 * SlowQueries' projections: the filter-and-sort pipelines behind the two tables and their two
 * summaries. Seven computeds with no `ctx` and no side effects, so they read as a data
 * transformation (and the bulky per-column sort switches can be skipped). `liveOps`, `historyOps`
 * and `displayOps` stay private.
 */

import { computed, type ReadSignal } from '@kontsedal/olas-core';
import type {
  HistoryEntry,
  Operation,
  OpsSortKey,
  ProfilerEntry,
  ProfilerSortKey,
  SortState,
  ViewMode
} from './slowQueries.helpers';
import {
  compareFields,
  isCollScan,
  operationMatches,
  toNeutralOperation
} from './slowQueries.helpers';
import type { OpsStats } from './slowQueries.types';

export interface SlowQueriesProjectionsCollaborators {
  /** The two data subscriptions the tables render. */
  opsSub: { data: ReadSignal<{ operations?: unknown } | undefined> };
  profilerSub: { data: ReadSignal<{ entries?: unknown } | undefined> };
  /** The history buffer (`slowQueries.history.ts`) — History mode's source. */
  history: ReadSignal<ReadonlyMap<string, HistoryEntry>>;
  /** The four filter / sort inputs, all owned by the controller. */
  viewMode: ReadSignal<ViewMode>;
  nsFilter: ReadSignal<string>;
  opsSort: ReadSignal<SortState<OpsSortKey>>;
  profilerSort: ReadSignal<SortState<ProfilerSortKey>>;
  /** Only the rows another operation blocks. Absent: no such filter. */
  blockedOnly?: ReadSignal<boolean>;
}

export interface SlowQueriesProjections {
  /** Live or history ops, filtered by the search box and sorted by the ops sort. */
  filtered: ReadSignal<Array<Operation | HistoryEntry>>;
  /** Profiler entries, same treatment with the profiler sort's five columns. */
  profilerFiltered: ReadSignal<ProfilerEntry[]>;
  stats: ReadSignal<OpsStats>;
  maxDuration: ReadSignal<number>;
}

export function createSlowQueriesProjections(
  collaborators: SlowQueriesProjectionsCollaborators
): SlowQueriesProjections {
  const { opsSub, profilerSub, history, viewMode, nsFilter, opsSort, profilerSort, blockedOnly } =
    collaborators;

  const liveOps = computed<Operation[]>(() => [
    ...((opsSub.data.value?.operations ?? []) as Operation[])
  ]);
  const historyOps = computed<HistoryEntry[]>(() => [...history.value.values()]);
  const displayOps = computed<Array<Operation | HistoryEntry>>(() =>
    viewMode.value === 'live' ? liveOps.value : historyOps.value
  );

  const filtered = computed<Array<Operation | HistoryEntry>>(() => {
    let ops = displayOps.value;
    const query = nsFilter.value;
    if (query) {
      const q = query.toLowerCase();
      // Through the neutral row, so the search reads the same four fields for any engine.
      ops = ops.filter((op) => operationMatches(toNeutralOperation(op), q));
    }
    if (blockedOnly?.value) ops = ops.filter((op) => (op.blockedBy?.length ?? 0) > 0);
    const sort = opsSort.value;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...ops].sort((a, b) => {
      switch (sort.key) {
        case 'namespace':
          return dir * a.namespace.localeCompare(b.namespace);
        case 'duration':
          return dir * (a.durationSecs - b.durationSecs);
        case 'plan':
          return dir * a.planSummary.localeCompare(b.planSummary);
        default:
          // An engine's own field (`field:<name>`).
          return sort.key.startsWith('field:')
            ? compareFields(
                toNeutralOperation(a),
                toNeutralOperation(b),
                sort.key.slice('field:'.length),
                dir
              )
            : 0;
      }
    });
  });

  const profilerFiltered = computed<ProfilerEntry[]>(() => {
    let entries = (profilerSub.data.value?.entries ?? []) as ProfilerEntry[];
    const query = nsFilter.value;
    if (query) {
      const q = query.toLowerCase();
      entries = entries.filter(
        (e) =>
          e.ns.toLowerCase().includes(q) ||
          e.client.toLowerCase().includes(q) ||
          e.appName.toLowerCase().includes(q) ||
          e.op.toLowerCase().includes(q)
      );
    }
    const sort = profilerSort.value;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...entries].sort((a, b) => {
      switch (sort.key) {
        case 'namespace':
          return dir * a.ns.localeCompare(b.ns);
        case 'duration':
          return dir * (a.millis - b.millis);
        case 'plan':
          return dir * a.planSummary.localeCompare(b.planSummary);
        case 'scanned':
          return dir * (a.docsExamined - b.docsExamined);
        case 'time':
          return dir * a.ts.localeCompare(b.ts);
        default:
          return 0;
      }
    });
  });

  /**
   * **Quirk**: live mode counts the *unfiltered* list while history mode counts the
   * filtered one, so typing in the search box moves the summary bar in History and leaves it alone
   * in Live. Pinned in both directions.
   */
  const stats = computed<OpsStats>(() => {
    const ops = viewMode.value === 'live' ? liveOps.value : filtered.value;
    return {
      total: ops.length,
      collScanCount: ops.filter((op) => isCollScan(op.planSummary)).length,
      lockWaitCount: ops.filter((op) => op.waitingForLock).length,
      maxDuration: ops.length > 0 ? Math.max(...ops.map((op) => op.durationSecs)) : 0
    };
  });

  const maxDuration = computed(() => {
    const ops = filtered.value;
    return ops.length > 0 ? Math.max(...ops.map((op) => op.durationSecs)) : 0;
  });

  return { filtered, profilerFiltered, stats, maxDuration };
}
