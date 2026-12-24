import type { MonitorOperationsSpec } from '@renderer/features/clusterMonitor/monitorModel';
import {
  type HistoryEntry,
  isCollScan,
  type Operation,
  type ProfilerEntry,
  type ViewMode
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  durationColor,
  formatDuration,
  formatMillis,
  millisColor,
  opKey
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { Badge } from '@renderer/primitives/display/badge';
import { timeAgo } from '@renderer/utils/formatters';
import type React from 'react';
import { MdExpandLess, MdExpandMore } from 'react-icons/md';
import { CollScanBadge } from './slowQueriesCells';
import { CommandDetail, ProfilerCommandDetail } from './slowQueriesDetail';
import {
  LiveOperationActions,
  operationRowTint,
  profilerClock,
  profilerRowKey,
  profilerRowTint
} from './slowQueriesRows';

/*
 * The Operations lists below the table's floor (`OPERATIONS_TABLE_FLOOR`).
 *
 * A stacked row is two short lines in one cell: the operation and the namespace, then the
 * duration and the time. The other columns go, so nothing scrolls sideways, but a collection scan
 * keeps a `COLLSCAN` chip on the first line: the summary bar counts it, and a tint alone is colour
 * only. A click opens the same detail the table row opens, in a row under it. A live row keeps its
 * Kill, Cancel or Terminate at the end of the second line. It stays a `<tr>` so the keyboard,
 * `aria-expanded` and the detail row work as the table's own rows do.
 */

/**
 * A stacked row's one cell: the chevron and the first line, then the second line under it. The
 * Statements and Query Log lists draw it too.
 */
export function StackedCell({
  isExpanded,
  first,
  second
}: {
  isExpanded: boolean;
  first: React.ReactNode;
  second: React.ReactNode;
}) {
  return (
    <td className="pl-2 pr-2 py-1.5">
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="shrink-0 text-foreground-tertiary">
          {isExpanded ? <MdExpandLess size={14} /> : <MdExpandMore size={14} />}
        </span>
        {first}
      </div>
      <div className="flex items-center gap-2 mt-0.5 pl-5 min-w-0 text-10 font-mono tabular-nums">
        {second}
      </div>
    </td>
  );
}

/** The two lines and the chevron, the same for a live, a history and a profiler row. */
function StackedLines({
  isExpanded,
  kind,
  target,
  lock = false,
  plan = '',
  duration,
  durationTint,
  time,
  actions
}: {
  isExpanded: boolean;
  kind: string;
  target: string;
  lock?: boolean;
  /** The plan summary: a collection scan gets a chip, the fact the summary bar counts. */
  plan?: string;
  duration: string;
  durationTint?: string;
  time?: string;
  /** A live row's Kill, Cancel and row menu, at the end of the second line. */
  actions?: React.ReactNode;
}) {
  return (
    <StackedCell
      isExpanded={isExpanded}
      first={
        <>
          {/* NO `uppercase`: an operation type comes off the server (`guides/ui-guide.md`). */}
          <span
            className="px-1 py-0.5 rounded text-10 font-medium truncate min-w-0 shrink-[0.2] bg-background-tertiary text-foreground-tertiary"
            title={kind}
          >
            {kind}
          </span>
          {lock && (
            <Badge variant="warning" size="xs" className="shrink-0">
              lock
            </Badge>
          )}
          {isCollScan(plan) && (
            /* The table's Plan column says it; this is that fact, with the plan as its title, in
               the shared Badge. */
            <CollScanBadge title={plan} testId="stacked-collscan" />
          )}
          {target ? (
            <span
              className="font-mono text-xs truncate min-w-0 text-foreground-secondary"
              title={target}
            >
              {target}
            </span>
          ) : (
            <span className="text-foreground-tertiary">-</span>
          )}
        </>
      }
      second={
        <>
          {/* dynamic: the duration's threshold colour */}
          <span className="shrink-0" style={durationTint ? { color: durationTint } : undefined}>
            {duration}
          </span>
          {time && (
            <span className="truncate min-w-0 text-foreground-tertiary" title={time}>
              {time}
            </span>
          )}
          {actions && <span className="ml-auto shrink-0 font-sans">{actions}</span>}
        </>
      }
    />
  );
}

/** The row's own props: a click or Enter or Space opens and closes its detail. */
function rowProps(isExpanded: boolean, onToggleExpand: () => void, tint: string) {
  return {
    className: 'group cursor-pointer transition-colors',
    onClick: onToggleExpand,
    onKeyDown: (e: React.KeyboardEvent) => {
      // Only the row's own key: Enter on its Kill or its menu button is that button's.
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onToggleExpand();
      }
    },
    tabIndex: 0,
    'aria-expanded': isExpanded,
    style: {
      borderBottom: isExpanded ? 'none' : '1px solid var(--color-border)',
      backgroundColor: tint
    }
  };
}

/** A live or history operation as a stacked row. Live has no time; history shows its status. */
export const StackedOperationRow = ({
  op,
  isExpanded,
  isNew,
  isCompleted,
  historyEntry,
  viewMode,
  onToggleExpand,
  operations,
  killingOpId,
  killIsPending,
  onKillClick,
  onTerminate
}: {
  op: Operation | HistoryEntry;
  isExpanded: boolean;
  isNew: boolean;
  isCompleted: boolean;
  historyEntry: HistoryEntry | null;
  viewMode: ViewMode;
  onToggleExpand: () => void;
  operations: MonitorOperationsSpec;
  killingOpId: string | number | null;
  killIsPending: boolean;
  onKillClick: (opid: string | number, namespace: string) => void;
  /** The row menu's Terminate. */
  onTerminate?: (opid: string | number) => void;
}) => {
  const format = operations.formatDuration;
  const duration = op.durationUnknown
    ? '-'
    : format
      ? format(op.durationSecs)
      : formatDuration(op.durationSecs, 0);
  const time =
    viewMode === 'history' && historyEntry
      ? isCompleted
        ? `Done ${timeAgo(historyEntry.completedAt!, 'clock')}`
        : 'Running'
      : undefined;
  return (
    <>
      <tr
        {...rowProps(isExpanded, onToggleExpand, operationRowTint(op, isNew))}
        data-new-op={isNew ? '' : undefined}
        data-row-key={opKey(op)}
        data-testid="operation-stacked-row"
      >
        <StackedLines
          isExpanded={isExpanded}
          kind={op.type}
          target={op.namespace}
          lock={op.waitingForLock}
          plan={op.planSummary}
          duration={duration}
          {...(op.durationUnknown ? {} : { durationTint: durationColor(op.durationSecs) })}
          {...(time ? { time } : {})}
          {...(viewMode === 'live'
            ? {
                actions: (
                  <LiveOperationActions
                    op={op}
                    operations={operations}
                    killingOpId={killingOpId}
                    killIsPending={killIsPending}
                    onKillClick={onKillClick}
                    {...(onTerminate ? { onTerminate } : {})}
                  />
                )
              }
            : {})}
        />
      </tr>
      {isExpanded && (
        <tr data-detail-of={opKey(op)}>
          <td className="border-b border-border p-0">
            <CommandDetail
              commandShape={op.commandShape}
              rawCommand={op.rawCommand}
              description={op.description}
              op={op}
              detail={operations.detail}
            />
          </td>
        </tr>
      )}
    </>
  );
};

/** A profiler entry as a stacked row: its duration and the clock time it ran. */
export const StackedProfilerRow = ({
  entry,
  isExpanded,
  onToggleExpand
}: {
  entry: ProfilerEntry;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) => (
  <>
    <tr
      {...rowProps(isExpanded, onToggleExpand, profilerRowTint(entry))}
      data-row-key={profilerRowKey(entry)}
      data-testid="profiler-stacked-row"
    >
      <StackedLines
        isExpanded={isExpanded}
        kind={entry.op}
        target={entry.ns}
        plan={entry.planSummary}
        duration={formatMillis(entry.millis)}
        durationTint={millisColor(entry.millis)}
        time={profilerClock(entry.ts)}
      />
    </tr>
    {isExpanded && (
      <tr data-detail-of={profilerRowKey(entry)}>
        <td className="border-b border-border p-0">
          <ProfilerCommandDetail entry={entry} />
        </td>
      </tr>
    )}
  </>
);
