/** The Live and History lists: their loading and error states, the table and the stacked rows. */
import type { HistoryEntry } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import type { SlowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { opKey } from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { MdWarning } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import { SortableHeader } from '../slowQueriesCells';
import { OperationRow } from '../slowQueriesRows';
import { OperationSideDetail } from '../slowQueriesSideDetail';
import { StackedOperationRow } from '../slowQueriesStackedRows';
import { EmptyState } from '../slowQueriesSummary';

export const OperationsPanel = ({
  controller,
  isStacked,
  isSideDetail
}: {
  controller: Pick<
    SlowQueriesController,
    'state' | 'filters' | 'liveOps' | 'kill' | 'actions' | 'operations'
  >;
  /** Narrower than the table's floor: each operation is a stacked row. */
  isStacked: boolean;
  /** Wide enough for the chosen operation's detail beside the table. */
  isSideDetail: boolean;
}) => {
  const { state, filters, liveOps, kill, actions, operations } = controller;
  return liveOps.isLoading ? (
    <div className="flex items-center justify-center h-full">
      <Loader size="small" message="Fetching operations..." />
    </div>
  ) : liveOps.isForbidden ? (
    <div className="p-3 max-w-xs mx-auto mt-4">
      <AlertBox variant="warning" title="Insufficient privileges">
        <span className="text-xs">
          {liveOps.error?.message ||
            'The connected user needs the clusterMonitor role to view current operations.'}
        </span>
      </AlertBox>
    </div>
  ) : liveOps.isError ? (
    <div className="flex items-center justify-center h-full px-4">
      <div className="text-center p-4 rounded-lg border max-w-xs bg-background-secondary border-error">
        <MdWarning size={24} className="mx-auto mb-2 text-error" />
        <p className="text-xs font-medium mb-1.5 text-foreground">Failed to fetch operations</p>
        <p className="text-11 mb-3 text-foreground-secondary">{liveOps.error?.message}</p>
        <button
          type="button"
          onClick={liveOps.refetch}
          className="px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors bg-action text-action-text"
        >
          Retry
        </button>
      </div>
    </div>
  ) : liveOps.filtered.length === 0 ? (
    <EmptyState filtered={filters.isFiltered} viewMode={state.viewMode} />
  ) : isStacked ? (
    /*
        Below the table's floor: two short lines a row, the operation and the
        namespace over the duration and the time. The other columns go, so nothing scrolls
        sideways, and a click opens the same detail. The panel's width is measured on the
        monitor's toolbar, which this branch keeps, so the panel can widen back out.
      */
    <SimpleBar className="h-full" style={{ maxHeight: '100%' }}>
      <table
        className="w-full text-xs border-collapse table-fixed"
        aria-live={state.viewMode === 'live' ? 'polite' : undefined}
        aria-label={state.viewMode === 'live' ? 'Live operations' : 'Operation history'}
      >
        <tbody>
          {liveOps.filtered.map((op) => {
            const rowId = op.key ?? op.opid;
            const historyEntry = 'seenAt' in op ? (op as HistoryEntry) : null;
            return (
              <StackedOperationRow
                key={opKey(op)}
                op={op}
                isExpanded={state.expandedOp === rowId}
                isNew={liveOps.newOpIds.has(opKey(op))}
                isCompleted={
                  historyEntry?.completedAt !== null && historyEntry?.completedAt !== undefined
                }
                historyEntry={historyEntry}
                viewMode={state.viewMode}
                onToggleExpand={() => actions.handleToggleExpand(rowId)}
                operations={operations}
                killingOpId={kill.killingOpId}
                killIsPending={kill.isPending}
                onKillClick={kill.handleKillClick}
                {...(kill.handleTerminate ? { onTerminate: kill.handleTerminate } : {})}
              />
            );
          })}
        </tbody>
      </table>
    </SimpleBar>
  ) : (
    <div className="h-full flex min-h-0">
      <SimpleBar className="h-full flex-1 min-w-0" style={{ maxHeight: '100%' }}>
        {/*
            `min-w` and a wider Plan column. `table-fixed` divides what it is given and
            hands the flexible column whatever is left, including a negative remainder: in a
            420px panel the Collection column would compute to less than zero and the
            namespace would vanish. A floor plus SimpleBar's horizontal scroll keeps every
            column usable. The Plan column is 112px: the COLLSCAN badge needs 89 plus cell
            padding, and long plans like `IXSCAN { ts: -1 }` get a line to themselves.
          */}
        <table
          className="w-full min-w-[540px] text-xs border-collapse table-fixed"
          aria-live={state.viewMode === 'live' ? 'polite' : undefined}
          aria-label={state.viewMode === 'live' ? 'Live operations' : 'Operation history'}
        >
          <colgroup>
            <col style={{ width: '24px' }} />
            {operations.columns.map((column) => (
              <col key={column.key} style={column.width ? { width: column.width } : undefined} />
            ))}
            <col style={{ width: operations.actionWidth ?? '64px' }} />
          </colgroup>
          <thead>
            <tr className="sticky top-0 z-10 bg-background-secondary border-b border-border">
              <th className="text-left pl-2 pr-1 py-1.5 font-medium text-foreground-tertiary" />
              {operations.columns.map((column) => (
                <SortableHeader
                  key={column.key}
                  label={column.label}
                  sortKey={column.sortKey}
                  sort={liveOps.opsSort}
                  onSort={liveOps.toggleOpsSort}
                  tip={column.tip}
                />
              ))}
              <th className="text-left px-2 py-1.5 font-medium text-foreground-tertiary">
                {state.viewMode === 'history' ? 'Status' : ''}
              </th>
            </tr>
          </thead>
          <tbody>
            {liveOps.filtered.map((op) => {
              const key = opKey(op);
              // By the row's key where it has one: a PostgreSQL pid has several rows.
              const rowId = op.key ?? op.opid;
              const isExpanded = state.expandedOp === rowId;
              const isNew = liveOps.newOpIds.has(key);
              const historyEntry = 'seenAt' in op ? (op as HistoryEntry) : null;
              const isCompleted =
                historyEntry?.completedAt !== null && historyEntry?.completedAt !== undefined;

              return (
                <OperationRow
                  key={key}
                  op={op}
                  isExpanded={isExpanded}
                  isNew={isNew}
                  isCompleted={isCompleted}
                  historyEntry={historyEntry}
                  maxDuration={liveOps.maxDuration}
                  viewMode={state.viewMode}
                  killingOpId={kill.killingOpId}
                  killIsPending={kill.isPending}
                  onToggleExpand={() => actions.handleToggleExpand(rowId)}
                  onKillClick={kill.handleKillClick}
                  {...(kill.handleTerminate ? { onTerminate: kill.handleTerminate } : {})}
                  onNsClick={actions.handleNsClick}
                  operations={operations}
                  onShowOperation={actions.handleShowOperation}
                  inlineDetail={!isSideDetail}
                />
              );
            })}
          </tbody>
        </table>
      </SimpleBar>
      {isSideDetail && (
        <OperationSideDetail
          op={liveOps.filtered.find((op) => (op.key ?? op.opid) === state.expandedOp) ?? null}
          chosen={state.expandedOp !== null}
          operations={operations}
          onClose={() => {
            const open = state.expandedOp;
            if (open === null) return;
            const row = liveOps.filtered.find((op) => (op.key ?? op.opid) === open);
            actions.handleToggleExpand(open);
            /* The focus goes back to the row, not to the page body. */
            if (row) {
              const key = CSS.escape(opKey(row));
              requestAnimationFrame(() =>
                document.querySelector<HTMLElement>(`tr[data-row-key="${key}"]`)?.focus()
              );
            }
          }}
        />
      )}
    </div>
  );
};
