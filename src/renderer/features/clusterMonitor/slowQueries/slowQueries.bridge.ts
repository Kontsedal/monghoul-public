/**
 * Unwraps `slowQueriesController`'s signals into the plain-value `SlowQueriesController` and pushes
 * the two values `ClusterMonitor` owns. `pollInterval` and `isPaused` are layout pushes: the view
 * read them during render, and a passive push would let the poll loops act on a stale pause for one
 * frame.
 *
 * `SlowQueriesView` is memoised and gets one controller object, so a missing `useMemo` dependency
 * freezes what it drives. Ten move alone, each tested in `slowQueries.bridge.client.test.tsx`:
 * `expandedOp`, `expandedProfilerIdx`, `killingOpId`, `killIsPending` (a refetch of an equal
 * snapshot keeps `data`'s identity), `exporting`, `newOpIds`, `setLevelPending`, `level`, `slowms`
 * and `statusError`. The list-driven values move with `filtered` or `profilerFiltered`.
 */
import { useValue } from '@kontsedal/olas-react';
import type { SlowQueriesApi } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import type {
  OpsSortKey,
  ProfilerSortKey,
  ViewMode
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import type { SlowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { useLayoutEffect, useMemo } from 'react';

export function useSlowQueriesBridge(
  api: SlowQueriesApi,
  { pollInterval, isPaused }: { pollInterval: number; isPaused: boolean }
): SlowQueriesController {
  useLayoutEffect(() => {
    api.pollInterval.set(pollInterval);
  }, [api, pollInterval]);

  useLayoutEffect(() => {
    api.isPaused.set(isPaused);
  }, [api, isPaused]);

  const viewMode = useValue(api.viewMode);
  const expandedOp = useValue(api.expandedOp);
  const expandedProfilerIdx = useValue(api.expandedProfilerIdx);
  const excludeInternal = useValue(api.excludeInternal);

  const nsFilter = useValue(api.nsFilter);
  const minDurationSecs = useValue(api.minDurationSecs);
  const profilerMinMillis = useValue(api.profilerMinMillis);
  const isFiltered = useValue(api.isFiltered);
  const displayCount = useValue(api.displayCount);

  const filtered = useValue(api.filtered);
  const newOpIds = useValue(api.newOpIds);
  const maxDuration = useValue(api.maxDuration);
  const stats = useValue(api.stats);
  const opsSort = useValue(api.opsSort);
  const opsIsLoading = useValue(api.opsIsLoading);
  const opsIsError = useValue(api.opsIsError);
  const opsIsForbidden = useValue(api.opsIsForbidden);
  const opsError = useValue(api.opsError);

  const historySize = useValue(api.historySize);

  const profilerDb = useValue(api.profilerDb);
  const profilerFiltered = useValue(api.profilerFiltered);
  const profilerSort = useValue(api.profilerSort);
  const profilingOff = useValue(api.profilingOff);
  const profilerIsLoading = useValue(api.profilerIsLoading);
  const profilerIsError = useValue(api.profilerIsError);
  const profilerIsForbidden = useValue(api.profilerIsForbidden);
  const profilerError = useValue(api.profilerError);
  const databases = useValue(api.databases);
  const databasesLoading = useValue(api.databasesLoading);
  const databasesError = useValue(api.databasesError);
  const level = useValue(api.level);
  const slowms = useValue(api.slowms);
  const statusError = useValue(api.statusError);
  const setLevelPending = useValue(api.setLevelPending);
  const exporting = useValue(api.exporting);

  const killingOpId = useValue(api.killingOpId);
  const killIsPending = useValue(api.killIsPending);

  /*
   * Another engine's Live list: the blocked-only switch, the notice and the blocked-by link. A
   * MongoDB tab's contract has none of the three.
   */
  const blockedOnly = useValue(api.blockedOnly);
  const opsNotice = useValue(api.opsNotice);
  const hasBlockedOnly = api.operations.blockedOnly !== undefined;
  const hasSessions = api.operations.sessions !== undefined;

  return useMemo(
    () => ({
      connectionId: api.connectionId,

      state: {
        viewMode,
        setViewMode: (mode: ViewMode) => api.setViewMode(mode),
        expandedOp,
        expandedProfilerIdx,
        excludeInternal,
        toggleExcludeInternal: () => api.toggleExcludeInternal()
      },

      filters: {
        nsFilter,
        setNsFilter: (value: string) => api.setNsFilter(value),
        minDurationSecs,
        setMinDurationSecs: (value: number) => api.setMinDurationSecs(value),
        profilerMinMillis,
        setProfilerMinMillis: (value: number) => api.setProfilerMinMillis(value),
        isFiltered,
        displayCount,
        ...(hasBlockedOnly ? { blockedOnly, toggleBlockedOnly: () => api.toggleBlockedOnly() } : {})
      },

      liveOps: {
        filtered,
        newOpIds,
        maxDuration,
        stats,
        opsSort,
        toggleOpsSort: (key: OpsSortKey) => api.toggleOpsSort(key),
        isLoading: opsIsLoading,
        isError: opsIsError,
        isForbidden: opsIsForbidden,
        error: opsError,
        refetch: () => api.refetchOps(),
        ...(hasSessions ? { notice: opsNotice } : {})
      },

      history: { historySize },

      profiler: {
        profilerDb,
        setProfilerDb: (db: string) => api.setProfilerDb(db),
        profilerFiltered,
        profilerSort,
        toggleProfilerSort: (key: ProfilerSortKey) => api.toggleProfilerSort(key),
        profilingOff,
        isLoading: profilerIsLoading,
        isError: profilerIsError,
        isForbidden: profilerIsForbidden,
        error: profilerError,
        refetch: () => api.refetchProfiler(),

        databases,
        databasesLoading,
        databasesError,

        level,
        slowms,
        statusError,
        setLevel: (value: number) => api.setLevel(value),
        setLevelPending,

        onExport: (format: 'json' | 'csv') => api.onExport(format),
        exporting
      },

      operations: api.operations,
      // Fixed for the tab: the panel reads its signals through its own bridge.
      ...(api.statements ? { statements: api.statements } : {}),
      ...(api.queryLog ? { queryLog: api.queryLog } : {}),

      kill: {
        killingOpId,
        handleKillClick: (opid: string | number, namespace: string) =>
          api.handleKillClick(opid, namespace),
        isPending: killIsPending,
        ...(api.operations.terminate
          ? { handleTerminate: (opid: string | number) => api.handleTerminate(opid) }
          : {})
      },

      actions: {
        handleNsClick: (ns: string) => api.handleNsClick(ns),
        handleToggleExpand: (opid: string | number) => api.handleToggleExpand(opid),
        handleToggleProfilerExpand: (idx: number) => api.handleToggleProfilerExpand(idx),
        ...(hasSessions
          ? { handleShowOperation: (id: string | number) => api.handleShowOperation(id) }
          : {})
      }
    }),
    [
      api,
      viewMode,
      expandedOp,
      expandedProfilerIdx,
      excludeInternal,
      nsFilter,
      minDurationSecs,
      profilerMinMillis,
      isFiltered,
      displayCount,
      filtered,
      newOpIds,
      maxDuration,
      stats,
      opsSort,
      opsIsLoading,
      opsIsError,
      opsIsForbidden,
      opsError,
      historySize,
      profilerDb,
      profilerFiltered,
      profilerSort,
      profilingOff,
      profilerIsLoading,
      profilerIsError,
      profilerIsForbidden,
      profilerError,
      databases,
      databasesLoading,
      databasesError,
      level,
      slowms,
      statusError,
      setLevelPending,
      exporting,
      killingOpId,
      killIsPending,
      blockedOnly,
      opsNotice,
      hasBlockedOnly,
      hasSessions
    ]
  );
}
