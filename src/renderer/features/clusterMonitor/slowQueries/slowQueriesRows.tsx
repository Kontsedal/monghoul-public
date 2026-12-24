import { Menu, type MenuItem } from '@renderer/components/menu';
import type {
  MonitorKillSpec,
  MonitorOperationsSpec,
  OperationColumnSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import {
  fieldText,
  type HistoryEntry,
  isCollScan,
  type Operation,
  type ProfilerEntry,
  toNeutralOperation,
  type ViewMode
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  formatMillis,
  millisColor,
  opKey,
  statementPreview
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { cn } from '@renderer/utils/cn';
import { timeAgo } from '@renderer/utils/formatters';
import { useState } from 'react';
import { MdClose, MdExpandLess, MdExpandMore, MdMoreHoriz } from 'react-icons/md';
import { DurationBar, PlanBadge } from './slowQueriesCells';
import { CommandDetail, ProfilerCommandDetail } from './slowQueriesDetail';

// Table-row components for the SlowQueries tables. Presentational: every value and callback
// arrives via props, with no state, effects or context of their own.

/** A profiler entry's time as the clock reads it, `HH:MM:SS`. The Time column and a stacked row. */
export function profilerClock(ts: string): string {
  const d = new Date(ts);
  const two = (n: number) => n.toString().padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/**
 * A profiler entry's `data-row-key`, the same in the table and in a stacked row, so the focus can
 * follow the row across a layout switch.
 */
export function profilerRowKey(entry: ProfilerEntry): string {
  return `${entry.ts}|${entry.ns}|${entry.op}|${entry.millis}`;
}

/** An operation row's tint: a new row, a row running 60s or longer, and 10s or longer. */
export function operationRowTint(op: Operation | HistoryEntry, isNew: boolean): string {
  return isNew
    ? 'color-mix(in srgb, var(--color-info) 8%, transparent)'
    : op.durationSecs >= 60
      ? 'color-mix(in srgb, var(--color-error) 5%, transparent)'
      : op.durationSecs >= 10
        ? 'color-mix(in srgb, var(--color-warning) 5%, transparent)'
        : 'transparent';
}

/** How many documents a profiled query examined for each one it returned, and whether that is high. */
function profilerScan(entry: ProfilerEntry): { ratio: number; isInefficient: boolean } {
  const ratio = entry.nreturned > 0 ? entry.docsExamined / entry.nreturned : entry.docsExamined;
  return { ratio, isInefficient: ratio > 10 };
}

/** A profiler row's tint: a collection scan, then a query that examined over ten per result. */
export function profilerRowTint(entry: ProfilerEntry): string {
  return isCollScan(entry.planSummary)
    ? 'color-mix(in srgb, var(--color-error) 5%, transparent)'
    : profilerScan(entry).isInefficient
      ? 'color-mix(in srgb, var(--color-warning) 3%, transparent)'
      : 'transparent';
}

export const ProfilerRow = ({
  entry,
  isExpanded,
  pct,
  barColor,
  onToggleExpand
}: {
  entry: ProfilerEntry;
  isExpanded: boolean;
  pct: number;
  barColor: string;
  onToggleExpand: () => void;
}) => {
  const { isInefficient } = profilerScan(entry);
  const timeStr = profilerClock(entry.ts);

  return (
    <>
      {/* dynamic: conditional border + collscan/inefficient row tint */}
      <tr
        className="group cursor-pointer transition-colors"
        onClick={onToggleExpand}
        onKeyDown={(e) => {
          // The row's own key only: Enter on a button inside the row is that button's.
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleExpand();
          }
        }}
        tabIndex={0}
        aria-expanded={isExpanded}
        data-row-key={profilerRowKey(entry)}
        style={{
          borderBottom: isExpanded ? 'none' : '1px solid var(--color-border)',
          backgroundColor: profilerRowTint(entry)
        }}
      >
        <td className="pl-2 pr-1 py-1.5 w-5 text-foreground-tertiary">
          {isExpanded ? <MdExpandLess size={14} /> : <MdExpandMore size={14} />}
        </td>
        <td className="px-2 py-1.5 overflow-hidden">
          <div className="flex items-center gap-1.5 min-w-0">
            {/* No `uppercase`: an operation type comes off the server, and
                `guides/ui-guide.md`'s casing table gives data no transform. */}
            <span className="px-1 py-0.5 rounded text-10 font-medium shrink-0 bg-background-tertiary text-foreground-tertiary">
              {entry.op}
            </span>
            <span
              className="font-mono text-xs truncate min-w-0 text-foreground-secondary"
              title={entry.ns}
            >
              {entry.ns}
            </span>
          </div>
        </td>
        <td className="px-2 py-1.5">
          <div className="flex items-center gap-1.5">
            {/* dynamic: millisColor is computed per-value */}
            <span
              className="font-mono tabular-nums text-xs shrink-0"
              style={{ color: millisColor(entry.millis) }}
            >
              {formatMillis(entry.millis)}
            </span>
            <div className="flex-1 h-1 rounded-full overflow-hidden min-w-6 bg-background-tertiary">
              {/* dynamic: computed width + threshold color */}
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, backgroundColor: barColor }}
              />
            </div>
          </div>
        </td>
        <td className="px-2 py-1.5">
          <PlanBadge plan={entry.planSummary} />
        </td>
        <td className="px-2 py-1.5 @max-[600px]:hidden">
          <span
            className={cn(
              'font-mono text-10 tabular-nums',
              isInefficient ? 'text-warning' : 'text-foreground-tertiary'
            )}
            title={`${entry.docsExamined} docs examined / ${entry.nreturned} returned`}
          >
            {entry.docsExamined}/{entry.nreturned}
          </span>
        </td>
        <td className="px-2 py-1.5 @max-[600px]:hidden">
          <span className="font-mono text-10 tabular-nums text-foreground-tertiary">{timeStr}</span>
        </td>
      </tr>
      {isExpanded && (
        <tr data-detail-of={profilerRowKey(entry)}>
          <td colSpan={6} className="border-b border-border p-0">
            <ProfilerCommandDetail entry={entry} />
          </td>
        </tr>
      )}
    </>
  );
};

export interface OperationRowProps {
  op: Operation | HistoryEntry;
  isExpanded: boolean;
  isNew: boolean;
  isCompleted: boolean;
  historyEntry: HistoryEntry | null;
  maxDuration: number;
  viewMode: ViewMode;
  killingOpId: string | number | null;
  killIsPending: boolean;
  onToggleExpand: () => void;
  onKillClick: (opid: string | number, namespace: string) => void;
  onNsClick: (ns: string) => void;
  /** The engine's columns and kill words. The row draws one cell per column. */
  operations: MonitorOperationsSpec;
  /** Opens the row of a blocking operation: the blocked-by cell's links. */
  onShowOperation?: (id: string | number) => void;
  /** The row menu's Terminate. */
  onTerminate?: (opid: string | number) => void;
  /** The detail opens under the row; `false` when it sits beside the table. */
  inlineDetail?: boolean;
}

/**
 * One cell of an operation row, by the column it sits under. The three cells read the MongoDB
 * row; the other cells read a neutral row.
 */
function OperationCell({
  column,
  op,
  maxDuration,
  onNsClick,
  onShowOperation,
  format,
  preview = false
}: {
  column: OperationColumnSpec;
  op: Operation | HistoryEntry;
  maxDuration: number;
  onNsClick: (ns: string) => void;
  onShowOperation?: (id: string | number) => void;
  /** The engine's duration text. */
  format?: (seconds: number) => string;
  /** Show the statement's preview beside the target. */
  preview?: boolean;
}) {
  if (column.key === 'blockedBy') {
    return (
      <td className="px-2 py-1.5 overflow-hidden">
        <BlockedByCell blockedBy={op.blockedBy ?? []} onShowOperation={onShowOperation} />
      </td>
    );
  }
  if (column.key === 'duration') {
    return (
      <td className="px-2 py-1.5">
        <DurationBar
          secs={op.durationSecs}
          maxSecs={maxDuration}
          {...(format ? { format } : {})}
          {...(op.durationUnknown ? { unknown: true } : {})}
        />
      </td>
    );
  }
  if (column.key === 'plan') {
    return (
      <td className="px-2 py-1.5">
        <PlanBadge plan={op.planSummary} />
      </td>
    );
  }
  if (column.key.startsWith('field:')) {
    // An engine's own field: its text, or `—` when the row does not report it.
    const name = column.key.slice('field:'.length);
    const row = toNeutralOperation(op);
    const text = fieldText(row, name);
    // A field the row does not report is a muted dash, as an empty Blocked by is.
    const absent = row.fields?.[name] === null || row.fields?.[name] === undefined;
    return (
      <td className="px-2 py-1.5 overflow-hidden">
        <span
          className={cn('block truncate font-mono', absent && 'text-foreground-tertiary')}
          title={text}
        >
          {text}
        </span>
      </td>
    );
  }
  return (
    <td className="px-2 py-1.5 overflow-hidden">
      <div className="flex items-center gap-1.5 min-w-0">
        {/* No `uppercase`: an operation type comes off the server, and
            `guides/ui-guide.md`'s casing table gives data no transform. */}
        {/* It shrinks last-but-one: PostgreSQL's `idle in transaction` is wider than a narrow cell;
            the title keeps the whole word. */}
        <span
          className="px-1 py-0.5 rounded text-10 font-medium truncate min-w-0 shrink-[0.2] bg-background-tertiary text-foreground-tertiary"
          title={op.type}
        >
          {op.type}
        </span>
        {op.waitingForLock && (
          /* dynamic: warning tint */
          <span
            className="px-1 py-0.5 rounded text-10 font-medium shrink-0 text-warning"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-warning) 15%, transparent)'
            }}
          >
            lock
          </span>
        )}
        {op.namespace ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onNsClick(op.namespace);
            }}
            className={NAMESPACE_CLASS}
            title={`Filter: ${op.namespace}`}
            aria-label={`Filter by namespace ${op.namespace}`}
          >
            {op.namespace}
          </button>
        ) : (
          <span className="text-foreground-tertiary">-</span>
        )}
        {/*
          The statement, short, so rows of one database tell apart. `basis-0`
          gives it only the room the badges and the database leave, so it never takes theirs.
        */}
        {preview && op.commandShape && (
          <span
            className="font-mono text-xs truncate min-w-0 flex-1 basis-0 text-foreground-tertiary"
            title={statementPreview(op.commandShape, 400)}
            data-testid="operation-preview"
          >
            {statementPreview(op.commandShape)}
          </span>
        )}
      </div>
    </td>
  );
}

/** The row's two-click stop, as MongoDB's Kill button draws it; Cancel reuses it. */
function KillButton({
  op,
  kill,
  killingOpId,
  killIsPending,
  onKillClick
}: {
  op: Operation | HistoryEntry;
  kill: MonitorKillSpec;
  killingOpId: string | number | null;
  killIsPending: boolean;
  onKillClick: (opid: string | number, namespace: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onKillClick(op.opid, op.namespace);
      }}
      disabled={killIsPending}
      className={cn(
        'px-2 py-1 rounded text-10 font-medium transition-[color,background-color,opacity,transform] duration-200 cursor-pointer disabled:opacity-50',
        killingOpId === op.opid
          ? 'bg-error text-action-text scale-105'
          : 'bg-transparent text-foreground-tertiary opacity-60 hover:opacity-100 hover:bg-background-tertiary hover:text-foreground-secondary'
      )}
      title={killingOpId === op.opid ? kill.confirmTitle : kill.title}
      aria-label={killingOpId === op.opid ? kill.confirmLabel(op.opid) : kill.label(op.opid)}
    >
      {killingOpId === op.opid ? (
        kill.confirm
      ) : (
        <span className="flex items-center gap-0.5 justify-center">
          <MdClose size={10} />
          {kill.verb}
        </span>
      )}
    </button>
  );
}

/** The row's menu button and its menu: Terminate session. */
function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(e.currentTarget);
        }}
        className="p-1 rounded cursor-pointer text-foreground-tertiary opacity-60 hover:opacity-100 hover:bg-background-tertiary hover:text-foreground-secondary"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
      >
        <MdMoreHoriz size={12} />
      </button>
      <Menu
        items={items}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
      />
    </>
  );
}

/**
 * A live row's actions: Kill or Cancel, and the row menu's Terminate. The table's
 * last cell draws it, and so does a stacked row's second line, with the same rules and the
 * same two-click confirm. `null` for an engine with no kill.
 */
export function LiveOperationActions({
  op,
  operations,
  killingOpId,
  killIsPending,
  onKillClick,
  onTerminate
}: {
  op: Operation | HistoryEntry;
  operations: MonitorOperationsSpec;
  killingOpId: string | number | null;
  killIsPending: boolean;
  onKillClick: (opid: string | number, namespace: string) => void;
  onTerminate?: (opid: string | number) => void;
}) {
  const { kill } = operations;
  if (!kill) return null;
  const button = (
    <KillButton
      op={op}
      kill={kill}
      killingOpId={killingOpId}
      killIsPending={killIsPending}
      onKillClick={onKillClick}
    />
  );
  // MongoDB's Kill alone. Another engine's actions: PostgreSQL's Cancel on a running statement
  // and its row menu, ClickHouse's Kill on the connected replica's queries.
  if (!operations.terminate && !kill.when) return button;
  return (
    <div className="flex items-center gap-1">
      {(kill.when?.(op) ?? true) && button}
      {onTerminate && operations.terminate && (
        <RowMenu
          label={operations.terminate.menuLabel(op.opid)}
          items={[
            {
              id: 'terminate',
              label: operations.terminate.label,
              danger: true,
              onClick: () => onTerminate(op.opid)
            }
          ]}
        />
      )}
    </div>
  );
}

const NAMESPACE_CLASS =
  'font-mono text-xs truncate text-left cursor-pointer transition-colors hover:underline min-w-0 text-foreground-secondary';

/**
 * The operations that block this one, each a link that opens its row. The list
 * wraps; a row blocked by none shows a dash.
 */
function BlockedByCell({
  blockedBy,
  onShowOperation
}: {
  blockedBy: ReadonlyArray<string | number>;
  onShowOperation?: (id: string | number) => void;
}) {
  if (blockedBy.length === 0) return <span className="text-foreground-tertiary">-</span>;
  return (
    <span className="flex flex-wrap gap-x-1.5 min-w-0">
      {blockedBy.map((id) =>
        onShowOperation ? (
          <button
            key={String(id)}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShowOperation(id);
            }}
            className="font-mono text-xs cursor-pointer hover:underline text-warning"
            title={`Show session ${id}`}
            aria-label={`Show the blocking session ${id}`}
          >
            {id}
          </button>
        ) : (
          <span key={String(id)} className="font-mono text-xs text-warning">
            {id}
          </span>
        )
      )}
    </span>
  );
}

export const OperationRow = ({
  op,
  isExpanded,
  isNew,
  isCompleted,
  historyEntry,
  maxDuration,
  viewMode,
  killingOpId,
  killIsPending,
  onToggleExpand,
  onKillClick,
  onNsClick,
  operations,
  onShowOperation,
  onTerminate,
  inlineDetail = true
}: OperationRowProps) => {
  const rowBg = operationRowTint(op, isNew);

  return (
    <>
      {/* dynamic: conditional border + new/duration row tint */}
      <tr
        className="group cursor-pointer transition-colors duration-300"
        onClick={onToggleExpand}
        onKeyDown={(e) => {
          // The row's own key only: Enter on a button inside the row is that button's.
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleExpand();
          }
        }}
        tabIndex={0}
        aria-expanded={isExpanded}
        /**
         * The freshly-seen state, in the DOM rather than only in a colour. It drives the tint
         * beside it and nothing else, and the tint is a `color-mix`, which the test DOM drops, so
         * a test needs this attribute to observe the 2s self-clear.
         */
        data-new-op={isNew ? '' : undefined}
        /* Beside the table the row controls the side panel. */
        {...(!inlineDetail ? { 'aria-controls': 'operation-side-detail' } : {})}
        data-row-key={opKey(op)}
        style={{
          borderBottom: isExpanded && inlineDetail ? 'none' : '1px solid var(--color-border)',
          /* Beside the table only the chevron marks the chosen row, so it takes
             the selection ground, as a chosen row does elsewhere in the app. */
          backgroundColor: isExpanded && !inlineDetail ? 'var(--color-selection)' : rowBg
        }}
      >
        <td className="pl-2 pr-1 py-1.5 w-5 text-foreground-tertiary">
          {isExpanded ? <MdExpandLess size={14} /> : <MdExpandMore size={14} />}
        </td>

        {/* The engine's columns: for MongoDB the namespace with its badges, the duration, the plan */}
        {operations.columns.map((column) => (
          <OperationCell
            key={column.key}
            column={column}
            op={op}
            maxDuration={maxDuration}
            onNsClick={onNsClick}
            onShowOperation={onShowOperation}
            {...(operations.formatDuration ? { format: operations.formatDuration } : {})}
            {...(operations.preview ? { preview: true } : {})}
          />
        ))}

        {/* Last column: Kill (live) or Status (history) */}
        <td className="px-2 py-1.5">
          {viewMode === 'history' && historyEntry ? (
            <div className="flex items-center gap-1.5">
              {/* The colour is the state, and `Running` is written out in the span beside it. */}
              <div
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{
                  backgroundColor: isCompleted
                    ? 'var(--color-foreground-tertiary)'
                    : 'var(--color-success)'
                }}
              />
              <span className="text-10 text-foreground-tertiary">
                {isCompleted ? `Done ${timeAgo(historyEntry.completedAt!, 'clock')}` : 'Running'}
              </span>
            </div>
          ) : viewMode === 'live' ? (
            <LiveOperationActions
              op={op}
              operations={operations}
              killingOpId={killingOpId}
              killIsPending={killIsPending}
              onKillClick={onKillClick}
              {...(onTerminate ? { onTerminate } : {})}
            />
          ) : null}
        </td>
      </tr>

      {/* Inline expanded detail, unless it sits beside the table */}
      {isExpanded && inlineDetail && (
        <tr data-detail-of={opKey(op)}>
          <td colSpan={operations.columns.length + 2} className="border-b border-border p-0">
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
