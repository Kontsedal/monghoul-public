/**
 * ClickHouse's query log mode: the finished and failed
 * queries of the last hour on every replica, or why there is no list.
 *
 * Each number column is an order the server reads the 200 first by. A collapsed row shows the
 * query's first line; the expanded row shows its numbers, its error, and all its text as SQL.
 */
import {
  formatBytes,
  formatNumber
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { MonitorQueryLogSpec } from '@renderer/features/clusterMonitor/monitorModel';
import type {
  QueryLogApi,
  QueryLogRow,
  QueryLogSort
} from '@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueries.queryLog';
import {
  formatStatementTime,
  millisColor
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { cn } from '@renderer/utils/cn';
import { MdExpandLess, MdExpandMore, MdQueryStats, MdWarning } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import { DetailChip, SortableHeader } from '../slowQueriesCells';
import { DetailEditor } from '../slowQueriesDetail';
import { profilerClock } from '../slowQueriesRows';
import { StackedCell } from '../slowQueriesStackedRows';
import { type QueryLogState, useQueryLogBridge } from './slowQueriesQueryLog.bridge';

/** The columns a narrow panel drops first. */
const WIDE_ONLY = '@max-[600px]:hidden';
const WIDE_ONLY_COLUMNS: ReadonlySet<QueryLogSort> = new Set(['readRows', 'memory']);

export const QueryLogPanel = ({
  api,
  spec,
  filtered,
  stacked = false
}: {
  api: QueryLogApi;
  spec: MonitorQueryLogSpec;
  filtered: boolean;
  /** Narrower than the table's floor: each query is a stacked row. */
  stacked?: boolean;
}) => (
  <QueryLogView state={useQueryLogBridge(api)} spec={spec} filtered={filtered} stacked={stacked} />
);

export const QueryLogView = ({
  state,
  spec,
  filtered,
  stacked = false
}: {
  state: QueryLogState;
  spec: MonitorQueryLogSpec;
  filtered: boolean;
  stacked?: boolean;
}) => {
  if (state.isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader size="small" message="Reading the query log..." />
      </div>
    );
  }
  if (state.error) {
    return (
      <div className="flex items-center justify-center h-full px-4">
        <div className="text-center p-4 rounded-lg border max-w-xs bg-background-secondary border-error">
          <MdWarning size={24} className="mx-auto mb-2 text-error" />
          <p className="text-xs font-medium mb-1.5 text-foreground">Failed to read the query log</p>
          <p className="text-11 mb-3 text-foreground-secondary">{state.error.message}</p>
          <button
            type="button"
            onClick={state.refetch}
            className="px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors bg-action text-action-text"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (state.unavailable) {
    return (
      <div className="p-3 max-w-sm mx-auto mt-4" data-testid="query-log-unavailable">
        <AlertBox
          variant="warning"
          title={
            state.unavailable.reason === 'missing'
              ? `No ${(spec.words?.title ?? 'Query log').toLowerCase()}`
              : `${spec.words?.title ?? 'Query log'} not available`
          }
        >
          <span className="text-xs">
            {state.unavailable.hint ?? 'The server did not answer the read.'}
          </span>
        </AlertBox>
        <div className="flex justify-center mt-3">
          <button
            type="button"
            onClick={state.refetch}
            className="px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors bg-background-tertiary text-foreground-secondary hover:text-foreground"
          >
            Check again
          </button>
        </div>
      </div>
    );
  }
  if (state.rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-4">
        <div className="w-10 h-10 rounded-full flex items-center justify-center bg-background-secondary">
          <MdQueryStats size={20} className="text-foreground-tertiary" />
        </div>
        <div className="text-center max-w-xs">
          <p className="text-xs mb-1 text-foreground-secondary">
            {filtered ? 'No queries match the search' : 'No queries logged in the last hour'}
          </p>
          <p className="text-11 leading-relaxed text-foreground-tertiary">
            {filtered
              ? 'Clear the search to see every query.'
              : 'The server writes a query to its log when the query ends, every few seconds.'}
          </p>
        </div>
      </div>
    );
  }
  const maxDuration = Math.max(...state.rows.map((row) => row.durationMs));
  return (
    <div className="h-full flex flex-col">
      {state.notice && (
        <div
          className="px-3 py-1.5 text-11 border-b border-border bg-background-secondary text-warning"
          role="status"
        >
          {state.notice}
        </div>
      )}
      <div className="flex-1 min-h-0">
        <SimpleBar className="h-full" style={{ maxHeight: '100%' }}>
          {/*
            Below the table's 360px floor a query is two short lines: its database and
            its first line, then its duration and the time it ended. The other columns and the
            sort header go, and a click opens the same detail.
          */}
          {stacked ? (
            <table
              className="w-full text-xs border-collapse table-fixed"
              aria-label={spec.words?.title ?? 'Query log'}
            >
              <tbody>
                {state.rows.map((row) => (
                  <QueryLogRowView
                    key={row.key}
                    row={row}
                    spec={spec}
                    isExpanded={state.expanded === row.key}
                    share={0}
                    onToggle={() => state.toggleExpand(row.key)}
                    stacked
                  />
                ))}
              </tbody>
            </table>
          ) : (
            <table
              className="w-full min-w-[360px] text-xs border-collapse"
              aria-label={spec.words?.title ?? 'Query log'}
            >
              <thead>
                <tr className="sticky top-0 z-10 bg-background-secondary border-b border-border">
                  <th className="w-6 text-left pl-2 pr-1 py-1.5 font-medium text-foreground-tertiary" />
                  <th className="w-full text-left px-2 py-1.5 font-medium text-foreground-tertiary">
                    {spec.words?.text ?? 'Query'}
                  </th>
                  {spec.columns.map((column) => (
                    <SortableHeader
                      key={column.key}
                      label={column.label}
                      sortKey={column.key}
                      sort={state.sort}
                      onSort={state.toggleSort}
                      tip={column.tip}
                      className={cn(
                        'whitespace-nowrap',
                        WIDE_ONLY_COLUMNS.has(column.key) && WIDE_ONLY
                      )}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {state.rows.map((row) => (
                  <QueryLogRowView
                    key={row.key}
                    row={row}
                    spec={spec}
                    isExpanded={state.expanded === row.key}
                    share={maxDuration > 0 ? row.durationMs / maxDuration : 0}
                    onToggle={() => state.toggleExpand(row.key)}
                  />
                ))}
              </tbody>
            </table>
          )}
        </SimpleBar>
      </div>
    </div>
  );
};

const QueryLogRowView = ({
  row,
  spec,
  isExpanded,
  share,
  onToggle,
  stacked = false
}: {
  row: QueryLogRow;
  spec: MonitorQueryLogSpec;
  isExpanded: boolean;
  share: number;
  onToggle: () => void;
  stacked?: boolean;
}) => {
  const failed = row.exceptionCode !== null;
  const preview = (row.query ?? '').trim().split('\n')[0] ?? '';
  const cell = (key: QueryLogSort) =>
    key === 'duration'
      ? formatStatementTime(row.durationMs)
      : key === 'readRows'
        ? formatNumber(row.readRows)
        : formatBytes(row.memoryBytes);
  /** Failed, the database and the query's first line: the text cell and a stacked row's first line. */
  const firstLineNode = (
    <>
      {failed && (
        <span
          className="px-1 py-0.5 rounded text-10 font-medium shrink-0 text-error bg-background-tertiary"
          title={row.exception ?? undefined}
        >
          Failed
        </span>
      )}
      {row.database && (
        <span
          className="px-1 py-0.5 rounded text-10 font-medium shrink-0 max-w-24 truncate bg-background-tertiary text-foreground-tertiary"
          title={row.database}
        >
          {row.database}
        </span>
      )}
      <span
        className="font-mono text-xs truncate min-w-0 text-foreground-secondary"
        title={row.query ?? undefined}
      >
        {preview}
      </span>
    </>
  );
  return (
    <>
      <tr
        className="group cursor-pointer transition-colors hover:bg-background-secondary"
        onClick={onToggle}
        onKeyDown={(e) => {
          // The row's own key only: Enter on a button inside the row is that button's.
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
        tabIndex={0}
        aria-expanded={isExpanded}
        data-row-key={row.key}
        style={{ borderBottom: isExpanded ? 'none' : '1px solid var(--color-border)' }}
      >
        {stacked ? (
          <StackedCell
            isExpanded={isExpanded}
            first={firstLineNode}
            second={
              <>
                {/* dynamic: millisColor is computed per-value */}
                <span className="shrink-0" style={{ color: millisColor(row.durationMs) }}>
                  {formatStatementTime(row.durationMs)}
                </span>
                {row.eventTime && (
                  <span
                    className="truncate min-w-0 text-foreground-tertiary"
                    title={profilerClock(row.eventTime)}
                  >
                    {profilerClock(row.eventTime)}
                  </span>
                )}
              </>
            }
          />
        ) : (
          <>
            <td className="pl-2 pr-1 py-1.5 text-foreground-tertiary">
              {isExpanded ? <MdExpandLess size={14} /> : <MdExpandMore size={14} />}
            </td>
            <td className="w-full max-w-0 px-2 py-1.5 overflow-hidden">
              <div className="flex items-center gap-1.5 min-w-0">{firstLineNode}</div>
            </td>
          </>
        )}
        {!stacked &&
          spec.columns.map((column) => (
            <td
              key={column.key}
              className={cn(
                'px-2 py-1.5 whitespace-nowrap',
                WIDE_ONLY_COLUMNS.has(column.key) && WIDE_ONLY
              )}
            >
              {column.key === 'duration' ? (
                <div className="flex items-center gap-1.5">
                  {/* dynamic: millisColor is computed per-value */}
                  <span
                    className="font-mono tabular-nums text-xs shrink-0"
                    style={{ color: millisColor(row.durationMs) }}
                  >
                    {cell(column.key)}
                  </span>
                  <div className="w-10 h-1 rounded-full overflow-hidden shrink-0 bg-background-tertiary">
                    {/* dynamic: the share of the longest query in the list */}
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, share * 100)}%`,
                        // The bar's colour is the time's, as in Live and Profiler.
                        backgroundColor: millisColor(row.durationMs)
                      }}
                    />
                  </div>
                </div>
              ) : (
                <span className="font-mono tabular-nums text-xs text-foreground-secondary">
                  {cell(column.key)}
                </span>
              )}
            </td>
          ))}
      </tr>
      {isExpanded && (
        <tr>
          <td colSpan={stacked ? 1 : 2 + spec.columns.length} className="p-0">
            <div className="px-3 py-2 border-b overflow-x-auto bg-background-secondary border-border">
              <div className="flex flex-wrap items-center gap-1.5 mb-2">
                {/* The engine's words: ClickHouse's when the spec names none. */}
                <DetailChip label={spec.detail?.hostLabel ?? 'Replica'} value={row.host} />
                <DetailChip label={spec.detail?.idLabel ?? 'Query ID'} value={row.queryId} />
                {row.user && (
                  <DetailChip label={spec.detail?.userLabel ?? 'User'} value={row.user} />
                )}
                {row.eventTime && (
                  <DetailChip
                    label={spec.detail?.timeLabel ?? 'Ended'}
                    value={new Date(row.eventTime).toLocaleString()}
                  />
                )}
                {(spec.detail?.numbers ?? true) && (
                  <>
                    <DetailChip label="Rows read" value={formatNumber(row.readRows)} />
                    <DetailChip label="Bytes read" value={formatBytes(row.readBytes)} />
                    <DetailChip label="Rows returned" value={formatNumber(row.resultRows)} />
                    <DetailChip label="Memory" value={formatBytes(row.memoryBytes)} />
                  </>
                )}
              </div>
              {row.exception && (
                <div className="text-11 mb-2 text-error whitespace-pre-wrap break-words">
                  {row.exception}
                </div>
              )}
              {row.query && (
                <DetailEditor value={row.query} language={spec.detail?.language ?? 'sql'} />
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
};
