/**
 * The `monitoring` router's reads: MongoDB's five and four for the other engines. The two writes
 * are `createMutation`s in `slowQueries.controller.ts`.
 *
 * Each MongoDB procedure has one reader (`getServerStatus` in `clusterMonitor.controller.ts`, the
 * rest in `slowQueries.controller.ts`). There are no invalidators: these are live server snapshots,
 * and the two writes refetch the affected subscription directly.
 *
 * No `refetchInterval`: the cadence is per-tab user state, which an entry-level interval cannot
 * express (see `queries/operations.ts`); the loops live in `workspace/pollLoop.ts`. `retry: 0` and
 * every `staleTime` are stated because the root defaults differ.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { MonitorStatementsSort } from '@shared/providers/monitor/monitorWire';

export const serverStatusQuery = defineQuery({
  id: 'monitoring.getServerStatus',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.monitoring.getServerStatus.query({ connectionId }, { signal }),
  staleTime: 0,
  retry: 0
});

/**
 * The live `$currentOp` list. `staleTime: 0`, because a live snapshot must not come from cache.
 * `retry: 0`, because the usual failure is a missing `clusterMonitor` role, which the view must
 * show at once. Keyed by the whole input, so the server-side duration filter refetches.
 */
export const currentOpsQuery = defineQuery({
  id: 'monitoring.getCurrentOps',
  key: (connectionId: string, minDurationSecs: number, excludeInternal: boolean) => [
    connectionId,
    minDurationSecs,
    excludeInternal
  ],
  fetcher: (
    { signal, deps },
    connectionId: string,
    minDurationSecs: number,
    excludeInternal: boolean
  ) =>
    deps.trpc.monitoring.getCurrentOps.query(
      { connectionId, minDurationSecs, excludeInternal },
      { signal }
    ),
  staleTime: 0,
  retry: 0
});

/** `system.profile` rows for one database. Same reasoning as `currentOpsQuery`. */
export const profilerDataQuery = defineQuery({
  id: 'monitoring.getProfilerData',
  key: (connectionId: string, dbName: string, minMillis: number, limit: number) => [
    connectionId,
    dbName,
    minMillis,
    limit
  ],
  fetcher: (
    { signal, deps },
    connectionId: string,
    dbName: string,
    minMillis: number,
    limit: number
  ) =>
    deps.trpc.monitoring.getProfilerData.query(
      { connectionId, dbName, minMillis, limit },
      { signal }
    ),
  staleTime: 0,
  retry: 0
});

/**
 * `{ level, slowms }` for one database. The 10s `staleTime` serves both readers on one subscription
 * and keeps a Profiler re-entry from refetching, which is why `setProfilingLevel` refetches
 * explicitly after a write.
 */
export const profilerStatusQuery = defineQuery({
  id: 'monitoring.getProfilerStatus',
  key: (connectionId: string, dbName: string) => [connectionId, dbName],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string) =>
    deps.trpc.monitoring.getProfilerStatus.query({ connectionId, dbName }, { signal }),
  staleTime: 10_000,
  retry: 0
});

/** Database names for the profiler's picker. Slow-moving, hence the 30s `staleTime`. */
export const databaseNamesQuery = defineQuery({
  id: 'monitoring.listDatabaseNames',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.monitoring.listDatabaseNames.query({ connectionId }, { signal }),
  staleTime: 30_000,
  retry: 0
});

/**
 * One sample of an engine other than MongoDB (`monitoring.snapshot`), polled like
 * `serverStatusQuery`. Every poll asks for the slow sections, but the server re-reads each only
 * after its own floor (sizes and the pg_stat_statements probe 60 s, table statistics 30 s), so a
 * 1-second poll costs the six tick statements. `database` is the database the table statistics read
 * (`''` for the profile's own). `keepPreviousData`, so the cards stay up until a new pick's first
 * sample.
 */
export const monitorSnapshotQuery = defineQuery({
  id: 'monitoring.snapshot',
  key: (connectionId: string, database: string) => [connectionId, database],
  fetcher: ({ signal, deps }, connectionId: string, database: string) =>
    deps.trpc.monitoring.snapshot.query(
      database ? { connectionId, database, sections: 'slow' } : { connectionId, sections: 'slow' },
      { signal }
    ),
  staleTime: 0,
  retry: 0,
  keepPreviousData: true
});

/** The databases the table statistics can read, for the picker. */
export const monitorDatabasesQuery = defineQuery({
  id: 'monitoring.listMonitorDatabases',
  key: (connectionId: string) => [connectionId],
  fetcher: ({ signal, deps }, connectionId: string) =>
    deps.trpc.monitoring.listMonitorDatabases.query({ connectionId }, { signal }),
  staleTime: 30_000,
  retry: 0
});

/**
 * The Live list of an engine other than MongoDB (`monitoring.operations`), read
 * by `slowQueries.controller.ts` as `currentOpsQuery` is for MongoDB: polled by the controller,
 * keyed by the whole input so a filter refetches. `includeIdleInTransaction` is the Live mode's
 * switch. `retry: 0` for the reason `currentOpsQuery` gives.
 */
export const monitorOperationsQuery = defineQuery({
  id: 'monitoring.operations',
  key: (connectionId: string, minDurationSecs: number, includeIdleInTransaction: boolean) => [
    connectionId,
    minDurationSecs,
    includeIdleInTransaction
  ],
  fetcher: (
    { signal, deps },
    connectionId: string,
    minDurationSecs: number,
    includeIdleInTransaction: boolean
  ) =>
    deps.trpc.monitoring.operations.query(
      { connectionId, minDurationSecs, includeIdleInTransaction },
      { signal }
    ),
  staleTime: 0,
  retry: 0
});

/**
 * The Statements mode of an engine other than MongoDB (`monitoring.statements`),
 * read by `slowQueries.statements.ts`: polled at most every 10 seconds, keyed by the
 * order the server cuts the 200 statements by. `retry: 0` for the reason `currentOpsQuery` gives.
 */
export const monitorStatementsQuery = defineQuery({
  id: 'monitoring.statements',
  key: (connectionId: string, sort: MonitorStatementsSort) => [connectionId, sort],
  fetcher: ({ signal, deps }, connectionId: string, sort: MonitorStatementsSort) =>
    deps.trpc.monitoring.statements.query({ connectionId, sort }, { signal }),
  staleTime: 0,
  retry: 0
});
