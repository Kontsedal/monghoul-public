/**
 * The view contract, written out because an inferred type cannot survive an api holding signals,
 * and the bridge needs something to be checked against. Groups: `state`, `filters`, `liveOps`,
 * `history`, `profiler` (largest, because the toolbar widgets own no queries), `kill`, `actions`,
 * plus `connectionId`. `setExpandedOp` and `setExpandedProfilerIdx` are left off: the view uses
 * `actions.handleToggleExpand` and `handleToggleProfilerExpand`.
 */

import type { MonitorOperationsSpec } from '../monitorModel';
import type { QueryLogApi } from './queryLog/slowQueries.queryLog';
import type {
  HistoryEntry,
  Operation,
  OpsSortKey,
  ProfilerEntry,
  ProfilerSortKey,
  SortState,
  ViewMode
} from './slowQueries.helpers';
import type { StatementsApi } from './statements/slowQueries.statements';

export interface SlowQueriesProps {
  connectionId: string;
  pollInterval: number;
  isPaused: boolean;
}

/**
 * What the view reads off a failed query: `error?.message`, and nothing else. olas
 * types `subscription.error` as `unknown`, so the controller narrows once here rather
 * than at four call sites; `isForbiddenError` still runs against the raw value inside
 * the controller, where the `data.code` probe needs it.
 */
export type QueryError = { message?: string } | undefined;

export interface OpsStats {
  total: number;
  collScanCount: number;
  lockWaitCount: number;
  maxDuration: number;
}

export interface SlowQueriesController {
  /** Frozen for the controller's lifetime — a construction prop, not a signal. */
  connectionId: string;
  /** The engine's columns, filters and words. Frozen like `connectionId`. */
  operations: MonitorOperationsSpec;

  state: {
    viewMode: ViewMode;
    setViewMode: (mode: ViewMode) => void;
    expandedOp: string | number | null;
    expandedProfilerIdx: number | null;
    excludeInternal: boolean;
    /**
     * A toggle rather than a `Dispatch<SetStateAction<boolean>>`: the sole call site wants the
     * updater form, and reading the current value with `peek()` inside the controller gives it the
     * same double-toggle-per-frame semantics without leaking a React type through the contract.
     */
    toggleExcludeInternal: () => void;
  };

  filters: {
    nsFilter: string;
    setNsFilter: (value: string) => void;
    minDurationSecs: number;
    setMinDurationSecs: (value: number) => void;
    profilerMinMillis: number;
    setProfilerMinMillis: (value: number) => void;
    isFiltered: boolean;
    displayCount: number;
    /** Only the rows another operation blocks. Absent for an engine with no such switch. */
    blockedOnly?: boolean;
    toggleBlockedOnly?: () => void;
  };

  liveOps: {
    filtered: Array<Operation | HistoryEntry>;
    newOpIds: ReadonlySet<string>;
    maxDuration: number;
    stats: OpsStats;
    opsSort: SortState<OpsSortKey>;
    toggleOpsSort: (key: OpsSortKey) => void;
    isLoading: boolean;
    isError: boolean;
    isForbidden: boolean;
    error: QueryError;
    refetch: () => void;
    /** What the Live list cannot show, as "your own sessions only". */
    notice?: string | null;
  };

  history: {
    historySize: number;
  };

  profiler: {
    profilerDb: string;
    setProfilerDb: (db: string) => void;
    profilerFiltered: ProfilerEntry[];
    profilerSort: SortState<ProfilerSortKey>;
    toggleProfilerSort: (key: ProfilerSortKey) => void;
    profilingOff: boolean;
    isLoading: boolean;
    isError: boolean;
    isForbidden: boolean;
    error: QueryError;
    refetch: () => void;

    /** `DbSelector`'s input. */
    databases: string[];
    databasesLoading: boolean;
    databasesError: unknown;

    /**
     * `ProfilerControls`' input. `level` / `slowms` carry the widget's own `?? 0` /
     * `?? 100` defaults so it renders identically off plain numbers, and
     * `statusError` stays raw because the widget branches on `isForbiddenError`
     * (forbidden → "No dbAdmin access", any other error → render nothing at all).
     */
    level: number;
    slowms: number;
    statusError: unknown;
    setLevel: (level: number) => void;
    setLevelPending: boolean;

    /** `ExportButton`'s input. */
    onExport: (format: 'json' | 'csv') => void;
    exporting: boolean;
  };

  kill: {
    killingOpId: string | number | null;
    /** The namespace is the kill's write-protection target. */
    handleKillClick: (opid: string | number, namespace: string) => void;
    isPending: boolean;
    /** Terminate from the row menu. Absent for an engine with no row menu. */
    handleTerminate?: (opid: string | number) => void;
  };

  /**
   * The Statements mode of another engine, as its signals: its panel has its own bridge
   * (`slowQueriesStatements.bridge.ts`), so a poll of the list does not render the whole view.
   * Absent for MongoDB, whose third mode is `profiler`.
   */
  statements?: StatementsApi;
  /** ClickHouse's query log mode, as its signals; its panel has its own bridge. */
  queryLog?: QueryLogApi;

  actions: {
    handleNsClick: (ns: string) => void;
    handleToggleExpand: (opid: string | number) => void;
    handleToggleProfilerExpand: (idx: number) => void;
    /** Opens the row of an operation, from the blocked-by link. */
    handleShowOperation?: (id: string | number) => void;
  };
}
