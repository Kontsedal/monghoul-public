/**
 * The Statements mode's content: the list of
 * pg_stat_statements, or the steps to enable it.
 *
 * Each number column is an order the server cuts the 200 statements by. A collapsed row shows the
 * statement's first line; the expanded row shows its numbers and all its text as SQL. A statement
 * of another role that the role may not read shows no text.
 */
import type { MonitorStatementsSpec } from '@renderer/features/clusterMonitor/monitorModel';
import {
  formatStatementTime,
  millisColor
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import type {
  StatementRow,
  StatementsApi
} from '@renderer/features/clusterMonitor/slowQueries/statements/slowQueries.statements';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { cn } from '@renderer/utils/cn';
import type { MonitorStatementsSort } from '@shared/providers/monitor/monitorWire';
import { MdExpandLess, MdExpandMore, MdQueryStats, MdWarning } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import { SortableHeader } from '../slowQueriesCells';
import { StatementDetail } from '../slowQueriesDetail';
import { StackedCell } from '../slowQueriesStackedRows';
import { type StatementsState, useStatementsBridge } from './slowQueriesStatements.bridge';

/** The columns a narrow panel drops first, as the Profiler's table does. */
const WIDE_ONLY = '@max-[600px]:hidden';
const WIDE_ONLY_COLUMNS: ReadonlySet<MonitorStatementsSort> = new Set([
  'meanTime',
  'rows',
  'blocksRead'
]);

/** The title above the steps, by the reason the list is missing. */
const UNAVAILABLE_TITLE = {
  missing: 'Enable pg_stat_statements',
  privilege: 'Insufficient privileges',
  version: 'Statements are not available',
  failed: 'Statements are not available'
} as const;

/** The panel of a tab: it reads the mode's signals through its own bridge. */
export const StatementsPanel = ({
  api,
  spec,
  filtered,
  stacked = false
}: {
  api: StatementsApi;
  spec: MonitorStatementsSpec;
  filtered: boolean;
  /** Narrower than the table's floor: each statement is a stacked row. */
  stacked?: boolean;
}) => {
  const state = useStatementsBridge(api);
  return <StatementsView state={state} spec={spec} filtered={filtered} stacked={stacked} />;
};

export const StatementsView = ({
  state,
  spec,
  filtered,
  stacked = false
}: {
  state: StatementsState;
  spec: MonitorStatementsSpec;
  filtered: boolean;
  stacked?: boolean;
}) => {
  if (state.isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader size="small" message="Reading pg_stat_statements..." />
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="flex items-center justify-center h-full px-4">
        <div className="text-center p-4 rounded-lg border max-w-xs bg-background-secondary border-error">
          <MdWarning size={24} className="mx-auto mb-2 text-error" />
          <p className="text-xs font-medium mb-1.5 text-foreground">
            Failed to read the statements
          </p>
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

  // The steps to enable the extension: Monghoul never runs them.
  if (state.unavailable) {
    return (
      <div className="p-3 max-w-sm mx-auto mt-4" data-testid="statements-unavailable">
        <AlertBox variant="warning" title={UNAVAILABLE_TITLE[state.unavailable.reason]}>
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
            {filtered ? 'No statements match the search' : 'No statements recorded yet'}
          </p>
          <p className="text-11 leading-relaxed text-foreground-tertiary">
            {filtered
              ? 'Clear the search to see every statement.'
              : 'pg_stat_statements records a statement when it ends. The list reads again every 10 seconds at most.'}
          </p>
        </div>
      </div>
    );
  }

  const maxTotal = Math.max(...state.rows.map((row) => row.totalTimeMs));

  return (
    <div className="h-full flex flex-col">
      {state.notice && (
        <div
          className="px-3 py-1.5 text-11 border-b border-border bg-background-secondary text-warning"
          role="status"
          data-testid="statements-notice"
        >
          {state.notice}
        </div>
      )}
      {/*
        The box under the notice takes the rest of the height, and SimpleBar fills that box: a
        SimpleBar that is itself the flex child does not scroll, and a short panel clipped the
        rows (layout:check, 380px).
      */}
      <div className="flex-1 min-h-0">
        <SimpleBar className="h-full" style={{ maxHeight: '100%' }}>
          {/*
          An auto table, as the Profiler's: a narrow panel hides three number columns, which a
          fixed table's column widths would keep. The statement cell takes the rest (`w-full`)
          and cuts its text (`max-w-0`), and each number cell keeps its one line.
        */}
          {/*
            Below the table's 360px floor a statement is two short lines: its database
            and its first line, then its total time and its calls. The other columns and the
            sort header go, and a click opens the same detail.
          */}
          {stacked ? (
            <table className="w-full text-xs border-collapse table-fixed" aria-label="Statements">
              <tbody>
                {state.rows.map((row) => (
                  <StatementRowView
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
            <table className="w-full min-w-[360px] text-xs border-collapse" aria-label="Statements">
              <thead>
                <tr className="sticky top-0 z-10 bg-background-secondary border-b border-border">
                  <th className="w-6 text-left pl-2 pr-1 py-1.5 font-medium text-foreground-tertiary" />
                  <th className="w-full text-left px-2 py-1.5 font-medium text-foreground-tertiary">
                    {spec.text.label}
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
                  <StatementRowView
                    key={row.key}
                    row={row}
                    spec={spec}
                    isExpanded={state.expanded === row.key}
                    share={maxTotal > 0 ? row.totalTimeMs / maxTotal : 0}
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

/** The words of a row whose text is not shown. */
const HIDDEN_TEXT = "Text hidden: another role's statement";
const NOT_READ_TEXT = 'Text not read';

/** The first line of a statement, for the collapsed row. */
function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

const StatementRowView = ({
  row,
  spec,
  isExpanded,
  share,
  onToggle,
  stacked = false
}: {
  row: StatementRow;
  spec: MonitorStatementsSpec;
  isExpanded: boolean;
  share: number;
  onToggle: () => void;
  stacked?: boolean;
}) => {
  const preview = row.query === null ? null : firstLine(row.query);
  const callsText = `${row.calls.toLocaleString()} ${row.calls === 1 ? 'call' : 'calls'}`;
  const cell = (key: MonitorStatementsSort) => {
    switch (key) {
      case 'calls':
        return row.calls.toLocaleString();
      case 'totalTime':
        return formatStatementTime(row.totalTimeMs);
      case 'meanTime':
        return formatStatementTime(row.meanTimeMs);
      case 'rows':
        return row.rows.toLocaleString();
      case 'blocksRead':
        return row.sharedBlocksRead.toLocaleString();
      default:
        return '';
    }
  };
  /** The database and the statement's first line: the text cell, and a stacked row's first line. */
  const firstLineNode = (
    <>
      {row.database && (
        <span
          className="px-1 py-0.5 rounded text-10 font-medium shrink-0 max-w-24 truncate bg-background-tertiary text-foreground-tertiary"
          title={row.database}
        >
          {row.database}
        </span>
      )}
      {preview === null ? (
        /* A row with a query ID is the role's own: its text was not read. A cut
           text keeps its words in the title. */
        <span
          className="text-xs italic truncate min-w-0 text-foreground-tertiary"
          title={row.queryId === null ? HIDDEN_TEXT : NOT_READ_TEXT}
        >
          {row.queryId === null ? HIDDEN_TEXT : NOT_READ_TEXT}
        </span>
      ) : (
        <span
          className="font-mono text-xs truncate min-w-0 text-foreground-secondary"
          title={row.query ?? undefined}
        >
          {preview}
        </span>
      )}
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
                <span
                  className="shrink-0"
                  style={{ color: millisColor(row.meanTimeMs) }}
                  title={`${row.totalTimeMs.toFixed(2)} ms in all`}
                >
                  {/* "total", so a reader beside the call count does not take it for one
                      call's time. */}
                  {formatStatementTime(row.totalTimeMs)} total
                </span>
                <span className="truncate min-w-0 text-foreground-tertiary" title={callsText}>
                  {callsText}
                </span>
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
              {column.key === 'totalTime' ? (
                <div className="flex items-center gap-1.5">
                  {/* dynamic: millisColor is computed per-value */}
                  <span
                    className="font-mono tabular-nums text-xs shrink-0"
                    style={{ color: millisColor(row.meanTimeMs) }}
                    title={`${row.totalTimeMs.toFixed(2)} ms in all`}
                  >
                    {cell(column.key)}
                  </span>
                  <div className="w-10 h-1 rounded-full overflow-hidden shrink-0 bg-background-tertiary">
                    {/* dynamic: the share of the longest total in the list */}
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, share * 100)}%`,
                        // The bar's colour is the time's, as in Live and Profiler.
                        backgroundColor: millisColor(row.meanTimeMs)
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
            <StatementDetail statement={row} />
          </td>
        </tr>
      )}
    </>
  );
};
