import { InfoTip } from '@renderer/components/infoTip';
import {
  isCollScan,
  type SortState
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  ariaSortValue,
  durationColor,
  formatDuration
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { Badge } from '@renderer/primitives/display/badge';
import { cn } from '@renderer/utils/cn';
import { MdArrowDownward, MdArrowUpward, MdWarning } from 'react-icons/md';

// Pure presentational cell and badge renderers for the SlowQueries tables. No state, effects or
// context.

export const SortableHeader = <K extends string>({
  label,
  sortKey,
  sort,
  onSort,
  tip,
  className: extraClass
}: {
  label: string;
  sortKey: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  tip?: string;
  className?: string;
}) => {
  const isActive = sort.key === sortKey;
  return (
    <th
      className={cn(
        'text-left px-2 py-1.5 font-medium select-none text-foreground-tertiary',
        extraClass
      )}
      aria-sort={ariaSortValue(sort, sortKey)}
    >
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          className={cn(
            'inline-flex items-center gap-0.5 cursor-pointer transition-colors',
            isActive ? 'text-foreground' : 'text-foreground-tertiary'
          )}
          aria-label={`Sort by ${label}`}
        >
          {label}
          {isActive &&
            (sort.dir === 'asc' ? <MdArrowUpward size={10} /> : <MdArrowDownward size={10} />)}
        </button>
        {tip && <InfoTip text={tip} />}
      </span>
    </th>
  );
};

export const DurationBar = ({
  secs,
  maxSecs,
  format,
  unknown = false
}: {
  secs: number;
  maxSecs: number;
  /** The engine's duration text; MongoDB's `formatDuration` when absent. */
  format?: (seconds: number) => string;
  /** The server reported no duration: a dash, no bar. */
  unknown?: boolean;
}) => {
  if (unknown) return <span className="font-mono text-xs text-foreground-tertiary">-</span>;
  const pct = maxSecs > 0 ? Math.min(100, (secs / maxSecs) * 100) : 0;
  const color =
    secs >= 60
      ? 'var(--color-error)'
      : secs >= 10
        ? 'var(--color-warning)'
        : 'var(--color-primary)';

  return (
    <div className="flex items-center gap-1.5">
      {/*
        A fixed 7ch slot, right-aligned: `42.0s`, `3.0s` and `< 1ms` are different widths,
        and with the text sized to its content each row's bar started at another x. The bar is
        capped too, so a wide column does not draw a 500 px track for one number.
      */}
      <span
        className="font-mono tabular-nums text-xs shrink-0 w-[7ch] text-right whitespace-nowrap"
        style={{ color: durationColor(secs) }}
      >
        {format ? format(secs) : formatDuration(secs, 0)}
      </span>
      <div className="flex-1 max-w-[160px] h-1 rounded-full overflow-hidden min-w-6 bg-background-tertiary">
        {/* dynamic: computed width + threshold color */}
        <div
          className="h-full rounded-full transition-[width] motion-reduce:transition-none duration-300"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
      </div>
    </div>
  );
};

/**
 * A collection scan, in the shared `Badge`: the error colour on the row's own ground with the
 * control edge, never on a tint of itself, which falls under 4.5:1. The table and the stacked
 * rows draw this one chip.
 */
export const CollScanBadge = ({ title, testId }: { title?: string; testId?: string }) => (
  <Badge
    variant="error"
    size="xs"
    icon={<MdWarning size={10} />}
    title={
      title ??
      'Collection scan: reads every document in the collection. Usually means a missing index.'
    }
    {...(testId ? { testId } : {})}
    className="shrink-0"
  >
    COLLSCAN
  </Badge>
);

export const PlanBadge = ({ plan }: { plan: string }) => {
  if (!plan) return <span className="text-foreground-tertiary">-</span>;
  if (isCollScan(plan)) return <CollScanBadge />;
  return (
    <span
      className="inline-block max-w-full truncate whitespace-nowrap align-middle px-1.5 py-0.5 rounded text-10 font-medium bg-background-tertiary text-foreground-secondary"
      title={plan}
    >
      {plan}
    </span>
  );
};

export const DetailChip = ({ label, value }: { label: string; value: string }) => (
  <span className="inline-flex items-center gap-1 text-10">
    <span className="text-foreground-tertiary">{label}:</span>
    <span className="font-mono text-foreground-secondary">{value}</span>
  </span>
);

export const ScanRatio = ({ examined, returned }: { examined: number; returned: number }) => {
  if (returned === 0 && examined === 0) return null;
  const ratio = returned > 0 ? examined / returned : examined;
  const isInefficient = ratio > 10;
  return (
    <span
      className="inline-flex items-center gap-1 text-10"
      title={`${examined} documents scanned to return ${returned}. ${isInefficient ? 'High ratio suggests a missing or suboptimal index.' : 'Good efficiency.'}`}
    >
      <span className="text-foreground-tertiary">Efficiency:</span>
      <span className={cn('font-mono', isInefficient ? 'text-warning' : 'text-success')}>
        {examined}/{returned}
        {isInefficient ? ' (poor)' : ''}
      </span>
    </span>
  );
};
