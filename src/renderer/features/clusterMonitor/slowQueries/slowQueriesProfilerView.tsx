import type {
  ProfilerEntry,
  ProfilerSortKey,
  SortState
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import type { QueryError } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { MdWarning } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import { SortableHeader } from './slowQueriesCells';
import { ProfilerRow } from './slowQueriesRows';
import { StackedProfilerRow } from './slowQueriesStackedRows';
import { EmptyState, NamespaceSummary } from './slowQueriesSummary';

// The profiler-mode content pane for the SlowQueries view. Presentational: it renders one of
// loading, forbidden, error, empty or table states from props, with no state, effects or context
// of its own.

export const ProfilerView = ({
  entries,
  isLoading,
  isError,
  isForbidden,
  error,
  hasDb,
  isFiltered,
  expandedIdx,
  onToggleExpand,
  onRefetch,
  profilingOff,
  onNsClick,
  sort,
  onSort,
  stacked = false
}: {
  entries: ProfilerEntry[];
  isLoading: boolean;
  isError: boolean;
  isForbidden: boolean;
  error: QueryError | null;
  hasDb: boolean;
  isFiltered: boolean;
  expandedIdx: number | null;
  onToggleExpand: (idx: number) => void;
  onRefetch: () => void;
  profilingOff: boolean;
  onNsClick: (ns: string) => void;
  sort: SortState<ProfilerSortKey>;
  onSort: (key: ProfilerSortKey) => void;
  /** Narrower than the table's floor: each entry is a stacked row. */
  stacked?: boolean;
}) => {
  if (!hasDb) {
    return <EmptyState filtered={false} viewMode="profiler" />;
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader size="small" message="Loading profiler data..." />
      </div>
    );
  }

  if (isForbidden) {
    return (
      <div className="p-3 max-w-xs mx-auto mt-4">
        <AlertBox variant="warning" title="Insufficient privileges">
          <span className="text-xs">
            {error?.message || 'Requires read access to system.profile collection.'}
          </span>
        </AlertBox>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex items-center justify-center h-full px-4">
        <div className="text-center p-4 rounded-lg border max-w-xs bg-background-secondary border-error">
          <MdWarning size={24} className="mx-auto mb-2 text-error" />
          <p className="text-xs font-medium mb-1.5 text-foreground">Failed to load profiler data</p>
          <p className="text-11 mb-3 text-foreground-secondary">{error?.message}</p>
          <button
            type="button"
            onClick={onRefetch}
            className="px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors bg-action text-action-text"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (entries.length === 0) {
    return <EmptyState filtered={isFiltered} viewMode="profiler" />;
  }

  const maxMillis = Math.max(...entries.map((e) => e.millis));

  return (
    <SimpleBar className="h-full" style={{ maxHeight: '100%' }}>
      {profilingOff && (
        <div
          className="flex items-center gap-1.5 px-3 py-1 text-11 text-warning border-b border-border"
          style={{ backgroundColor: 'color-mix(in srgb, var(--color-warning) 8%, transparent)' }}
        >
          <MdWarning size={12} />
          Profiling is off — showing historical data. Set profiling to "Slow" above to capture new
          slow queries.
        </div>
      )}
      <NamespaceSummary entries={entries} onNsClick={onNsClick} />
      {stacked ? (
        <table
          className="w-full text-xs border-collapse table-fixed"
          aria-label="Profiled operations"
        >
          <tbody>
            {entries.map((entry, idx) => (
              <StackedProfilerRow
                key={`${entry.ts}-${idx}`}
                entry={entry}
                isExpanded={expandedIdx === idx}
                onToggleExpand={() => onToggleExpand(idx)}
              />
            ))}
          </tbody>
        </table>
      ) : (
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="sticky top-0 z-10 bg-background-secondary border-b border-border">
              <th className="text-left pl-2 pr-1 py-1.5 font-medium text-foreground-tertiary" />
              <SortableHeader
                label="Collection"
                sortKey="namespace"
                sort={sort}
                onSort={onSort}
                tip="The database and collection this query ran against (database.collection)."
              />
              <SortableHeader
                label="Duration"
                sortKey="duration"
                sort={sort}
                onSort={onSort}
                tip="Total time the operation took to complete."
              />
              <SortableHeader
                label="Plan"
                sortKey="plan"
                sort={sort}
                onSort={onSort}
                tip={
                  'IXSCAN = used an index (fast).\nCOLLSCAN = scanned every document (slow, usually means a missing index).'
                }
              />
              <SortableHeader
                label="Scanned"
                sortKey="scanned"
                sort={sort}
                onSort={onSort}
                tip="Documents examined vs. returned. A high ratio (e.g. 1000/1) means the query is doing excessive work — often fixable with an index."
                className="@max-[600px]:hidden"
              />
              <SortableHeader
                label="Time"
                sortKey="time"
                sort={sort}
                onSort={onSort}
                className="@max-[600px]:hidden"
              />
            </tr>
          </thead>
          <tbody>
            {entries.map((entry, idx) => {
              const isExpanded = expandedIdx === idx;
              const pct = maxMillis > 0 ? Math.min(100, (entry.millis / maxMillis) * 100) : 0;
              const barColor =
                entry.millis >= 60000
                  ? 'var(--color-error)'
                  : entry.millis >= 10000
                    ? 'var(--color-warning)'
                    : 'var(--color-primary)';

              return (
                <ProfilerRow
                  key={`${entry.ts}-${idx}`}
                  entry={entry}
                  isExpanded={isExpanded}
                  pct={pct}
                  barColor={barColor}
                  onToggleExpand={() => onToggleExpand(idx)}
                />
              );
            })}
          </tbody>
        </table>
      )}
    </SimpleBar>
  );
};
