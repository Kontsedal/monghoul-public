/**
 * The operations view's mount point, in its own file because `index.tsx` imports the view, and
 * putting it there would make an import cycle. It attaches: `clusterMonitorController` owns the
 * controller as a 0-or-1 `attachWhen` child gated on `monitorView === 'operations'`, so switching
 * to Metrics resets filters, sort, expansion and history. The `Bound` split keeps the bridge's
 * hooks out of the null guard. `connectionId` is read once (a monitor tab's connection never
 * changes); the other two props are pushed live.
 */

import type { SlowQueriesApi } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import type { SlowQueriesProps } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { useSlowQueriesBridge } from './slowQueries.bridge';
import { SlowQueriesView } from './slowQueries.view';

export function SlowQueries({
  api,
  pollInterval,
  isPaused,
  isTooNarrow = false,
  isStacked = false,
  isLogStacked = false,
  isSideDetail = false
}: {
  api: SlowQueriesApi | null;
  isTooNarrow?: boolean;
  isStacked?: boolean;
  isSideDetail?: boolean;
  isLogStacked?: boolean;
} & SlowQueriesProps) {
  // `null` while the predicate is false.
  if (api === null) return null;
  return (
    <SlowQueriesBound
      api={api}
      pollInterval={pollInterval}
      isPaused={isPaused}
      isTooNarrow={isTooNarrow}
      isStacked={isStacked}
      isLogStacked={isLogStacked}
      isSideDetail={isSideDetail}
    />
  );
}

/** Split out so the bridge's hooks are never called conditionally. */
function SlowQueriesBound({
  api,
  pollInterval,
  isPaused,
  isTooNarrow,
  isStacked,
  isLogStacked,
  isSideDetail
}: {
  api: SlowQueriesApi;
  pollInterval: number;
  isPaused: boolean;
  isTooNarrow: boolean;
  isStacked: boolean;
  isLogStacked: boolean;
  isSideDetail: boolean;
}) {
  const controller = useSlowQueriesBridge(api, { pollInterval, isPaused });
  return (
    <SlowQueriesView
      controller={controller}
      isTooNarrow={isTooNarrow}
      isStacked={isStacked}
      isLogStacked={isLogStacked}
      isSideDetail={isSideDetail}
    />
  );
}
