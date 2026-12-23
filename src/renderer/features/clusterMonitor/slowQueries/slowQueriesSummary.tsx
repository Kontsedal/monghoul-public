import { InfoTip } from '@renderer/components/infoTip';
import {
  isCollScan,
  type ProfilerEntry,
  type ViewMode
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  durationColor,
  formatDuration,
  formatMillis
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { useMemo, useState } from 'react';
import { MdExpandLess, MdExpandMore, MdHistory, MdStorage, MdTimer } from 'react-icons/md';

// Summary and empty-state chrome for the SlowQueries view. Presentational: EmptyState and
// SummaryBar are pure; the NamespaceSummary owns only local collapse UI state (a self-contained
// toggle), not controller or business state.

/*
 * No entrance animation, on purpose. This mounts each time a polled list goes from rows to none, so
 * `animate-empty-state-in` would play again on every poll that emptied the list. That motion
 * follows a poll result and not a user action, and `guides/ui-guide.md` principle 6 gives motion
 * only to a change the user caused.
 */
export const EmptyState = ({ filtered, viewMode }: { filtered: boolean; viewMode: ViewMode }) => (
  <div className="flex flex-col items-center justify-center h-full gap-3 px-4">
    <div className="w-10 h-10 rounded-full flex items-center justify-center bg-background-secondary">
      {viewMode === 'history' ? (
        <MdHistory size={20} className="text-foreground-tertiary" />
      ) : viewMode === 'profiler' ? (
        <MdStorage size={20} className="text-foreground-tertiary" />
      ) : (
        <MdTimer size={20} className="text-foreground-tertiary" />
      )}
    </div>
    <div className="text-center max-w-xs">
      <p className="text-xs mb-1 text-foreground-secondary">
        {filtered
          ? 'No operations match the current filters'
          : viewMode === 'history'
            ? 'No slow queries recorded yet'
            : viewMode === 'profiler'
              ? 'No profiler data found'
              : 'No active operations'}
      </p>
      <p className="text-11 leading-relaxed text-foreground-tertiary">
        {filtered
          ? 'Try adjusting the duration filter or clearing the search.'
          : viewMode === 'history'
            ? 'Operations taking longer than 1 second are automatically recorded here, even after they finish. This helps you catch slow queries you might have missed.'
            : viewMode === 'profiler'
              ? 'Select a database above, then set profiling to "Slow" to start capturing queries that exceed the threshold. Profiled data persists across sessions.'
              : 'This view auto-refreshes and shows queries, writes, and commands as they run. Long-running operations will appear here in real time.'}
      </p>
    </div>
  </div>
);

export const SummaryBar = ({
  total,
  collScanCount,
  lockWaitCount,
  maxDuration,
  totalLabel = 'Active',
  totalTitle = 'Total number of active operations',
  lockWaitLabel = 'Lock wait',
  formatLongest
}: {
  total: number;
  collScanCount: number;
  lockWaitCount: number;
  maxDuration: number;
  /** The engine's word for the first count. */
  totalLabel?: string;
  totalTitle?: string;
  /** The engine's word for the sessions that wait for a lock. */
  lockWaitLabel?: string;
  /** The engine's duration text. */
  formatLongest?: (seconds: number) => string;
}) => {
  if (total === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 border-b shrink-0 bg-background border-border">
      <span title={totalTitle}>
        <Pill label={totalLabel} value={total} />
      </span>
      {collScanCount > 0 && (
        <span title="Operations doing full collection scans (no index) — often fixable by adding an index">
          <Pill label="COLLSCAN" value={collScanCount} color="var(--color-error)" />
        </span>
      )}
      {lockWaitCount > 0 && (
        <span title="Operations blocked waiting for a lock held by another operation">
          <Pill label={lockWaitLabel} value={lockWaitCount} color="var(--color-warning)" />
        </span>
      )}
      {maxDuration > 0 && (
        <span title="Duration of the longest running operation">
          <Pill
            label="Longest"
            value={formatLongest ? formatLongest(maxDuration) : formatDuration(maxDuration, 0)}
            color={durationColor(maxDuration)}
          />
        </span>
      )}
    </div>
  );
};

const Pill = ({
  label,
  value,
  color
}: {
  label: string;
  value: string | number;
  color?: string;
}) => (
  <div className="flex items-center gap-1.5">
    <span className="text-10 font-mono text-foreground-tertiary">{label}</span>
    {/* dynamic: caller passes a computed threshold color */}
    <span
      className="text-xs font-mono font-medium tabular-nums"
      style={{ color: color ?? 'var(--color-foreground)' }}
    >
      {value}
    </span>
  </div>
);

interface NsStat {
  ns: string;
  count: number;
  totalMillis: number;
  avgMillis: number;
  maxMillis: number;
  collScans: number;
}

export const NamespaceSummary = ({
  entries,
  onNsClick
}: {
  entries: ProfilerEntry[];
  onNsClick: (ns: string) => void;
}) => {
  const [collapsed, setCollapsed] = useState(true);

  const summary = useMemo<NsStat[]>(() => {
    const map = new Map<string, NsStat>();
    for (const e of entries) {
      const existing = map.get(e.ns);
      if (existing) {
        existing.count++;
        existing.totalMillis += e.millis;
        existing.maxMillis = Math.max(existing.maxMillis, e.millis);
        existing.avgMillis = existing.totalMillis / existing.count;
        if (isCollScan(e.planSummary)) existing.collScans++;
      } else {
        map.set(e.ns, {
          ns: e.ns,
          count: 1,
          totalMillis: e.millis,
          avgMillis: e.millis,
          maxMillis: e.millis,
          collScans: isCollScan(e.planSummary) ? 1 : 0
        });
      }
    }
    return [...map.values()].sort((a, b) => b.totalMillis - a.totalMillis).slice(0, 10);
  }, [entries]);

  if (summary.length < 2) return null;
  const maxTotal = summary[0]?.totalMillis ?? 1;

  return (
    <div className="border-b shrink-0 border-border">
      {/* The InfoTip is a sibling of the toggle, not inside it: a button may not contain another
          button, and React 19 warns about it. Same shape as
          `sidebar/components/sectionHeader.tsx`. */}
      <div className="flex items-center gap-1.5 px-3 py-1 text-foreground-tertiary">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          className="text-10 font-mono flex items-center gap-1.5 cursor-pointer transition-colors"
          aria-label={collapsed ? 'Expand slowest collections' : 'Collapse slowest collections'}
        >
          {collapsed ? <MdExpandMore size={12} /> : <MdExpandLess size={12} />}
          Slowest collections ({summary.length})
        </button>
        <InfoTip text="Top collections ranked by total time spent. Click a collection to filter the table below." />
      </div>
      {!collapsed && (
        <div className="px-3 pb-2 grid gap-0.5">
          {summary.map((ns) => {
            const pct = (ns.totalMillis / maxTotal) * 100;
            return (
              <button
                type="button"
                key={ns.ns}
                onClick={() => onNsClick(ns.ns)}
                className="grid items-center gap-2 text-left cursor-pointer rounded px-1 py-0.5 transition-colors hover:bg-background-secondary"
                style={{ gridTemplateColumns: 'minmax(80px, 180px) 1fr auto auto auto' }}
                aria-label={`Filter by ${ns.ns}`}
              >
                <span
                  className="font-mono text-11 truncate min-w-0 text-foreground-secondary"
                  title={ns.ns}
                >
                  {ns.ns}
                </span>
                <div className="h-1 rounded-full overflow-hidden bg-background-tertiary">
                  {/* dynamic: computed width + collscan color */}
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${pct}%`,
                      backgroundColor:
                        ns.collScans > 0 ? 'var(--color-error)' : 'var(--color-primary)'
                    }}
                  />
                </div>
                <span
                  className="text-10 font-mono tabular-nums text-right text-foreground-tertiary"
                  style={{ minWidth: 32 }}
                >
                  {formatMillis(ns.totalMillis)}
                </span>
                <span
                  className="text-10 font-mono tabular-nums text-right text-foreground-tertiary"
                  style={{ minWidth: 28 }}
                  title={`${ns.count} queries, avg ${formatMillis(Math.round(ns.avgMillis))}, max ${formatMillis(ns.maxMillis)}`}
                >
                  {ns.count}x
                </span>
                {ns.collScans > 0 ? (
                  <span
                    className="text-9 font-bold text-right text-error"
                    style={{ minWidth: 72 }}
                    title={`${ns.collScans} full collection scan${ns.collScans > 1 ? 's' : ''} — consider adding an index`}
                  >
                    {ns.collScans} COLLSCAN
                  </span>
                ) : (
                  <span style={{ minWidth: 72 }} />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
