/**
 * The cluster monitor's operations view: four queries, two writes, and the selector, profiler and
 * export state. Each query has its own `enabled` gate; pausing stops the poll loops, not the
 * subscriptions.
 */

import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import {
  currentOpsQuery,
  databaseNamesQuery,
  monitorOperationsQuery,
  profilerDataQuery,
  profilerStatusQuery
} from '@renderer/data/queries/monitoring';
import { pollLoop } from '@renderer/workspace/pollLoop';
import type { MonitorOperationsSpec } from '../monitorModel';
import { createOperationKill } from './kill/slowQueries.kill';
import { createProfilerExport } from './profiler/slowQueries.profilerExport';
import { createProfilingLevel } from './profiler/slowQueries.profilingLevel';
import { createQueryLog } from './queryLog/slowQueries.queryLog';
import {
  isForbiddenError,
  type Operation,
  type OpsSortKey,
  PROFILER_LIMIT,
  type ProfilerSortKey,
  type SortState,
  type ViewMode
} from './slowQueries.helpers';
import { createSlowQueriesHistory } from './slowQueries.history';
import { createSlowQueriesProjections } from './slowQueries.projections';
import type { QueryError } from './slowQueries.types';
import { createStatements } from './statements/slowQueries.statements';

export interface SlowQueriesControllerProps {
  /** Fixed: the view mounts only after the tab has landed. */
  connectionId: string;
  /** `pollInterval` / `isPaused` as of construction; the bridge pushes every change. */
  initialPollInterval: number;
  initialIsPaused: boolean;
  /** The engine's columns, filters and words, from the parent's adapter. */
  operations: MonitorOperationsSpec;
}

export const slowQueriesController = defineController((ctx, props: SlowQueriesControllerProps) => {
  const { connectionId } = props;

  /** Owned by `ClusterMonitor` and pushed in by the bridge on every change. */
  const pollInterval = signal(props.initialPollInterval);
  const isPaused = signal(props.initialIsPaused);

  const viewMode = signal<ViewMode>('live');
  // Filters on the client, so a change sends no request.
  const nsFilter = signal('');
  const minDurationSecs = signal(0);
  const profilerMinMillis = signal(0);
  const excludeInternal = signal(true);
  const profilerDb = signal('');
  const opsSort = signal<SortState<OpsSortKey>>({ key: 'duration', dir: 'desc' });
  const profilerSort = signal<SortState<ProfilerSortKey>>({ key: 'duration', dir: 'desc' });
  const expandedOp = signal<string | number | null>(null);
  const expandedProfilerIdx = signal<number | null>(null);
  const killingOpId = signal<string | number | null>(null);
  const newOpIds = signal<ReadonlySet<string>>(new Set());
  const exporting = signal(false);
  /** Only the rows another operation blocks, client-side. */
  const blockedOnly = signal(false);
  /** Why a blocked-by link opened nothing. */
  const showNotice = signal<string | null>(null);

  /** Another engine's sessions; MongoDB reads `getCurrentOps`. Fixed for the tab. */
  const sessions = props.operations.sessions;
  /** Another engine's third mode: its statement statistics, not MongoDB's profiler. */
  const statementsMode = props.operations.statements !== undefined;
  /** ClickHouse's third mode: its query log. */
  const queryLogMode = props.operations.queryLog !== undefined;
  /** The third mode is another engine's, so MongoDB's profiler procedures stay unread. */
  const ownLogMode = statementsMode || queryLogMode;
  /** The server filters by duration; history mode needs the unfiltered list. */
  const opsSub = sessions
    ? createQuery(ctx, monitorOperationsQuery, {
        // `excludeInternal` is the engine's one switch: here, the sessions idle in a transaction.
        key: (): [string, number, boolean] => [
          connectionId,
          viewMode.value === 'live' ? minDurationSecs.value : 0,
          excludeInternal.value
        ],
        enabled: () => true
      })
    : createQuery(ctx, currentOpsQuery, {
        key: (): [string, number, boolean] => [
          connectionId,
          viewMode.value === 'live' ? minDurationSecs.value : 0,
          excludeInternal.value
        ],
        // Always on: a pause or a return from Profiler must not blank the rows on screen.
        // `connectionId` is a construction prop, so there is no not-yet-known window to gate on,
        // and nothing fetches behind an inactive loop. A key change still fetches while paused.
        enabled: () => true
      });

  /** Memoized per answer, so the history fold sees one change per sample. */
  const opsList = computed<{ operations?: unknown; notice?: string | null } | undefined>(() => {
    const data = opsSub.data.value;
    if (!data) return undefined;
    return sessions ? sessions.toList(data as never) : (data as { operations?: unknown });
  });
  const opsData = { data: opsList };

  /** The Live list's row of an operation, by its id, in the answer as the server sent it. */
  function liveRowOf(id: string | number): Operation | undefined {
    const operations = (opsList.peek()?.operations ?? []) as Operation[];
    return operations.find((op) => op.opid === id);
  }

  /** The operation a blocked-by link asked for; `fetched` once its read is in flight. */
  let pendingShow: { id: string | number; fetched: boolean } | null = null;

  /** Open the linked row once its read lands, or say why it is missing. */
  ctx.effect(() => {
    const fetching = opsSub.isFetching.value;
    const list = opsList.value;
    if (!pendingShow) return;
    if (fetching) {
      pendingShow.fetched = true;
      return;
    }
    if (!pendingShow.fetched || !list) return;
    const { id } = pendingShow;
    pendingShow = null;
    const row = liveRowOf(id);
    if (row) expandedOp.set(row.key ?? row.opid);
    else {
      showNotice.set(
        `Session ${id} is not in the list. It ended, the role cannot see it, or it is past the 500 longest.`
      );
    }
  });

  const profilerSub = createQuery(ctx, profilerDataQuery, {
    key: (): [string, string, number, number] => [
      connectionId,
      profilerDb.value,
      profilerMinMillis.value,
      PROFILER_LIMIT
    ],
    // NOT gated on `viewMode`: leaving Profiler must retain the rows. Nothing can move this key
    // from outside Profiler — both the picker and the millis filter are Profiler-only UI.
    enabled: () => !!profilerDb.value
  });

  const statusSub = createQuery(ctx, profilerStatusQuery, {
    key: (): [string, string] => [connectionId, profilerDb.value],
    // Gated, `isPaused` deliberately absent: nothing polls this, so detaching is what makes
    // re-entry refetch it once it is older than the 10s `staleTime`.
    enabled: () => !ownLogMode && viewMode.value === 'profiler' && !!profilerDb.value
  });

  const dbNamesSub = createQuery(ctx, databaseNamesQuery, {
    key: (): [string] => [connectionId],
    // `DbSelector` exists only in Profiler mode, so this reproduces its mount/unmount fetch
    // pattern with the 30s `staleTime` intact.
    enabled: () => !ownLogMode && viewMode.value === 'profiler'
  });

  /** A per-tab poll cadence (`workspace/pollLoop.ts`); it stops on error. */
  pollLoop(ctx, {
    active: () => viewMode.value !== 'profiler' && !isPaused.value && !opsSub.error.value,
    intervalMs: () => pollInterval.value,
    refetch: () => opsSub.refetch()
  });

  pollLoop(ctx, {
    active: () =>
      viewMode.value === 'profiler' &&
      !!profilerDb.value &&
      !isPaused.value &&
      !profilerSub.error.value,
    intervalMs: () => pollInterval.value,
    refetch: () => profilerSub.refetch()
  });

  /** The Statements mode of another engine, with its own poll of at least 10 s. */
  const statements = statementsMode
    ? createStatements(ctx, { connectionId, viewMode, isPaused, pollInterval, nsFilter })
    : null;
  /** ClickHouse's query log mode, on the same floor. */
  const queryLog = queryLogMode
    ? createQueryLog(ctx, { connectionId, viewMode, isPaused, pollInterval, nsFilter })
    : null;

  /** Refetch on resume. `wasPaused` starts from the prop, so construction is not a resume. */
  let wasPaused = props.initialIsPaused;
  ctx.effect(() => {
    const paused = isPaused.value;
    if (wasPaused && !paused) {
      if (viewMode.peek() !== 'profiler') opsSub.refetch().catch(() => {});
      else if (profilerDb.peek()) profilerSub.refetch().catch(() => {});
    }
    wasPaused = paused;
  });

  /** Slow operations seen since the tab opened, and the fresh-op highlight. */
  const history = createSlowQueriesHistory(ctx, { opsSub: opsData, newOpIds });

  /** Auto-select the first database; the guard stops the self-write from looping. */
  ctx.effect(() => {
    const dbs = dbNamesSub.data.value;
    const first = dbs?.databases?.[0];
    if (!profilerDb.value && first) profilerDb.set(first);
  });

  /** Reads the Live list again. `.catch` because olas's `refetch()` rejects for real. */
  const refetchOps = (): void => {
    opsSub.refetch().catch(() => {});
  };

  const { profilesSub, ...kill } = createOperationKill(ctx, {
    connectionId,
    sessions,
    killingOpId,
    liveRowOf,
    refetchOps
  });

  const { setLevelPending, sendLevel } = createProfilingLevel(ctx, {
    connectionId,
    profilerDb,
    profilesSub,
    refetchStatus: () => {
      statusSub.refetch().catch(() => {});
    }
  });

  /** The pure filter-and-sort pipelines and summaries behind the two tables. */
  const { filtered, profilerFiltered, stats, maxDuration } = createSlowQueriesProjections({
    opsSub: opsData,
    blockedOnly,
    profilerSub,
    history,
    viewMode,
    nsFilter,
    opsSort,
    profilerSort
  });

  const exportProfilerData = createProfilerExport(ctx, {
    connectionId,
    profilerFiltered,
    exporting
  });

  return {
    // Pushed in by the bridge.
    pollInterval,
    isPaused,

    connectionId,
    /** Plain, like `connectionId`: a tab's engine never changes. */
    operations: props.operations,

    viewMode,
    nsFilter,
    minDurationSecs,
    profilerMinMillis,
    excludeInternal,
    profilerDb,
    opsSort,
    profilerSort,
    expandedOp,
    expandedProfilerIdx,
    killingOpId,
    newOpIds,
    exporting,

    history,
    filtered,
    profilerFiltered,
    stats,
    maxDuration,

    blockedOnly,
    /** What the Live list cannot show: a role that sees its own sessions only. */
    opsNotice: computed(() => {
      const notices = [showNotice.value, opsList.value?.notice ?? null].filter(Boolean);
      return notices.length > 0 ? notices.join(' ') : null;
    }),
    isFiltered: computed(
      () => nsFilter.value.length > 0 || minDurationSecs.value > 0 || blockedOnly.value
    ),
    displayCount: computed(() => {
      if (viewMode.value !== 'profiler') return filtered.value.length;
      if (statements) return statements.rows.value.length;
      return queryLog ? queryLog.rows.value.length : profilerFiltered.value.length;
    }),
    /** The query log mode; `null` for an engine with another third mode. */
    queryLog,
    /** The Statements mode; `null` for MongoDB, whose third mode is its profiler. */
    statements,
    historySize: computed(() => history.value.size),

    /** The `&& !data` term is redundant, but it makes the three observable states explicit. */
    opsIsLoading: computed(() => opsSub.isLoading.value && !opsSub.data.value),
    opsIsError: computed(() => opsSub.error.value !== undefined),
    opsError: computed(() => opsSub.error.value as QueryError),
    opsIsForbidden: computed(
      () => opsSub.error.value !== undefined && isForbiddenError(opsSub.error.value)
    ),

    profilerIsLoading: computed(() => profilerSub.isLoading.value),
    profilerIsError: computed(() => profilerSub.error.value !== undefined),
    profilerError: computed(() => profilerSub.error.value as QueryError),
    profilerIsForbidden: computed(
      () => profilerSub.error.value !== undefined && isForbiddenError(profilerSub.error.value)
    ),
    /** `data?.level === 0`: an absent status is *not* "profiling off". */
    profilingOff: computed(() => statusSub.data.value?.level === 0),

    databases: computed<string[]>(() => dbNamesSub.data.value?.databases ?? []),
    databasesLoading: computed(() => dbNamesSub.isLoading.value),
    databasesError: computed(() => dbNamesSub.error.value),

    /** The widget's own `?? 0` / `?? 100` defaults. */
    level: computed(() => statusSub.data.value?.level ?? 0),
    slowms: computed(() => statusSub.data.value?.slowms ?? 100),
    statusError: computed(() => statusSub.error.value),
    setLevelPending,

    ...kill,

    // A live and history switch also re-arms the poll gap, stretching one gap.
    setViewMode(mode: ViewMode) {
      const previous = viewMode.peek();
      viewMode.set(mode);
      // Re-selecting the current mode must not fetch.
      if (previous === mode) return;
      if (mode === 'profiler') {
        // On the *first* entry `profilerDb` is still empty and the skip is right: the auto-select
        // effect will set it, and that `enabled` flip fetches. On a re-entry the subscription
        // never detached, so this is the only mechanism.
        if (profilerDb.peek() && !isPaused.peek()) profilerSub.refetch().catch(() => {});
      } else if (previous === 'profiler') {
        if (!isPaused.peek()) opsSub.refetch().catch(() => {});
      }
    },

    setNsFilter(value: string) {
      nsFilter.set(value);
    },
    setMinDurationSecs(value: number) {
      minDurationSecs.set(value);
    },
    setProfilerMinMillis(value: number) {
      profilerMinMillis.set(value);
    },
    setProfilerDb(db: string) {
      profilerDb.set(db);
    },
    toggleExcludeInternal() {
      excludeInternal.set(!excludeInternal.peek());
    },
    toggleBlockedOnly() {
      blockedOnly.set(!blockedOnly.peek());
    },

    toggleOpsSort(key: OpsSortKey) {
      const prev = opsSort.peek();
      opsSort.set(
        prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }
      );
    },
    toggleProfilerSort(key: ProfilerSortKey) {
      const prev = profilerSort.peek();
      profilerSort.set(
        prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }
      );
    },

    handleNsClick(ns: string) {
      nsFilter.set(nsFilter.peek() === ns ? '' : ns);
    },
    handleToggleExpand(opid: string | number) {
      showNotice.set(null);
      expandedOp.set(expandedOp.peek() === opid ? null : opid);
    },
    /** From a blocked-by link; a filter hiding the row is cleared. */
    handleShowOperation(opid: string | number) {
      showNotice.set(null);
      blockedOnly.set(false);
      nsFilter.set('');
      if (viewMode.peek() === 'live') {
        const row = liveRowOf(opid);
        if (row) {
          expandedOp.set(row.key ?? row.opid);
          return;
        }
      }
      // Not in the Live list as filtered on the server: drop those filters too, read again, and
      // open the row when the answer lands (the effect above).
      pendingShow = { id: opid, fetched: false };
      viewMode.set('live');
      minDurationSecs.set(0);
      // The engine's switch: for PostgreSQL, show the sessions idle in a transaction.
      excludeInternal.set(true);
      opsSub.refetch().catch(() => {});
    },
    handleToggleProfilerExpand(idx: number) {
      expandedProfilerIdx.set(expandedProfilerIdx.peek() === idx ? null : idx);
    },

    setLevel(level: number) {
      sendLevel(level).catch(() => {});
    },

    onExport(format: 'json' | 'csv'): void {
      // `void`-returning like the view's `onClick`.
      exportProfilerData(format).catch(() => {});
    },

    /** Both Retry buttons. `.catch` because olas's `refetch()` rejects for real. */
    refetchOps,
    refetchProfiler(): void {
      profilerSub.refetch().catch(() => {});
    }
  };
});

export type SlowQueriesApi = CtrlApi<typeof slowQueriesController>;
