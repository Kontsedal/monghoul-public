import type { LogsFilters } from '@renderer/features/modals/system/logsModal/logsModal.types';

/**
 * The empty list of each view with no filter set, and with one connection only
 * (`forConnection`). Ctrl+K's "Connection attempts for current connection" opens the window on
 * one connection, and a connection with no rows is not a filter that matched nothing.
 */
const EMPTY_VIEW_TEXT: Record<
  LogsFilters['viewId'],
  {
    title: string;
    forConnection: string;
    hint?: string;
    /** The hint names the "Show connections and object loads" link, so it needs the link. */
    hintNeedsHidden?: boolean;
  }
> = {
  all: {
    title: 'No operation logs yet',
    forConnection: 'No operation logs for this connection yet'
  },
  work: {
    title: 'No queries or changes yet',
    forConnection: 'No queries or changes for this connection yet',
    hint: 'Connections and object loads are hidden. Show them from the line above.',
    hintNeedsHidden: true
  },
  connections: {
    title: 'No connection attempts yet',
    forConnection: 'No connection attempts for this connection yet',
    hint: 'Connection tests, connects and reconnects show up here.'
  },
  'failed-connections': {
    title: 'No failed connections',
    forConnection: 'No failed connections for this connection',
    hint: 'Connection tests and opens that fail show up here.'
  }
};

/** What the list says when it holds no row: nothing yet, or nothing that the filters match. */
export function EmptyLogList({ filters }: { filters: LogsFilters }) {
  /** The one filter is a connection, as Ctrl+K's connection attempts command opens the window. */
  const onlyConnection = filters.activeFilterCount === 1 && filters.connectionFilter !== 'all';
  return (
    <div
      className="px-4 py-12 text-center text-xs space-y-1"
      style={{ color: 'var(--color-foreground-tertiary)' }}
    >
      <div>
        {onlyConnection
          ? EMPTY_VIEW_TEXT[filters.viewId].forConnection
          : filters.hasActiveFilters
            ? 'No logs match your filters'
            : EMPTY_VIEW_TEXT[filters.viewId].title}
      </div>
      {(!filters.hasActiveFilters || onlyConnection) &&
        EMPTY_VIEW_TEXT[filters.viewId].hint &&
        (!EMPTY_VIEW_TEXT[filters.viewId].hintNeedsHidden ||
          (filters.minorWork?.hiddenCount ?? 0) > 0) && (
          <div className="text-10">{EMPTY_VIEW_TEXT[filters.viewId].hint}</div>
        )}
      {filters.hasActiveFilters && (
        <button
          type="button"
          onClick={
            onlyConnection ? () => filters.handleConnectionChange('all') : filters.resetFilters
          }
          className="text-xs transition-colors duration-200"
          style={{ color: 'var(--color-primary)' }}
        >
          {onlyConnection ? 'Show all connections' : 'Reset filters'}
        </button>
      )}
    </div>
  );
}
