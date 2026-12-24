import { TabToolbar } from '@renderer/components/tabToolbar';
import type { SlowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { cn } from '@renderer/utils/cn';
import { memo } from 'react';
import { MdSpeed } from 'react-icons/md';
import { OperationsPanel } from './operations/operationsPanel';
import { QueryLogPanel } from './queryLog/slowQueriesQueryLog';
import { ProfilerView } from './slowQueriesProfilerView';
import { LogStackedSort, PROFILER_SORT_OPTIONS, StackedSort } from './slowQueriesStackedSort';
import { SummaryBar } from './slowQueriesSummary';
import { StatementsPanel } from './statements/slowQueriesStatements';
import {
  ModeControls,
  ModeSwitch,
  type QueryLogMode,
  type StatementsMode
} from './toolbar/slowQueriesModeControls';
import { useKeepRowFocus } from './useKeepRowFocus';

type Controller = SlowQueriesController;

export const SlowQueriesView = memo(
  ({
    controller,
    isTooNarrow = false,
    isStacked = false,
    isLogStacked = false,
    isSideDetail = false
  }: {
    controller: Controller;
    /** Wide enough for the chosen operation's detail beside the table. */
    isSideDetail?: boolean;
    isTooNarrow?: boolean;
    /** Narrower than the table's floor: each operation is a stacked row. */
    isStacked?: boolean;
    /** Narrower than the Statements and Query Log tables' floor. */
    isLogStacked?: boolean;
  }) => {
    // `connectionId` stays on the contract but is not destructured: the pickers and controls read
    // their signals from the controller, not from a query of their own.
    const { state, filters, liveOps, profiler, actions, operations } = controller;
    /** Another engine's third mode: statement statistics, not MongoDB's profiler. */
    const statements: StatementsMode | null =
      controller.statements && operations.statements
        ? { api: controller.statements, spec: operations.statements }
        : null;
    const inStatements = state.viewMode === 'profiler' && statements !== null;
    /** ClickHouse's third mode: its query log. */
    const queryLog: QueryLogMode | null =
      controller.queryLog && operations.queryLog
        ? { api: controller.queryLog, spec: operations.queryLog }
        : null;
    const inQueryLog = state.viewMode === 'profiler' && queryLog !== null;
    /* The focused row survives a switch between the table and the stacked rows. */
    const setListBox = useKeepRowFocus(`${isStacked}:${isLogStacked}`);
    /* Stacked rows have no header, so the count says the order and offers it. */
    const stackedSort =
      isLogStacked && inStatements && statements ? (
        <LogStackedSort api={statements.api} options={statements.spec.columns} />
      ) : isLogStacked && inQueryLog && queryLog ? (
        <LogStackedSort api={queryLog.api} options={queryLog.spec.columns} />
      ) : isStacked && state.viewMode === 'profiler' && !statements && !queryLog ? (
        <StackedSort
          options={PROFILER_SORT_OPTIONS}
          sort={profiler.profilerSort}
          onSort={profiler.toggleProfilerSort}
        />
      ) : isStacked && state.viewMode !== 'profiler' ? (
        <StackedSort
          options={operations.columns.map((column) => ({
            key: column.sortKey,
            label: column.label
          }))}
          sort={liveOps.opsSort}
          onSort={liveOps.toggleOpsSort}
        />
      ) : null;

    /*
     * Below the panel's content floor, the same text summary the metrics view falls back to. At
     * 240px a filter bar, a search box, a stat strip and a table leave no room for the namespace
     * that identifies an operation, so the counts, which are what someone glances at this view
     * for, are what survives.
     */
    if (isTooNarrow) {
      const { total, collScanCount, lockWaitCount } = liveOps.stats;
      return (
        <div
          className="h-full flex flex-col items-center justify-center gap-1 px-1 text-center"
          data-testid="slow-queries-too-narrow"
        >
          <MdSpeed size={16} className="text-foreground-tertiary" aria-hidden />
          <span className="text-10 text-foreground-secondary">
            {total} {total === 1 ? 'operation' : 'operations'}
          </span>
          {collScanCount > 0 && (
            <span className="text-10 text-error">{collScanCount} COLLSCAN</span>
          )}
          {lockWaitCount > 0 && (
            <span className="text-10 text-warning">
              {lockWaitCount} {(operations.lockWaitLabel ?? 'Lock wait').toLowerCase()}
            </span>
          )}
        </div>
      );
    }

    return (
      <div className="h-full flex flex-col @container">
        {/*
          `nested`, because this is the second strip in the Cluster Monitor tab: the monitor's own
          toolbar sits above it. Two rows on `background-secondary` with an edge each read as one
          block, so the inner one takes the page ground (`guides/tab-conventions.md`).

          The op count is the only thing on the right. The search box keeps `flex-1`, so it eats
          the slack between the controls and that count.
        */}
        <TabToolbar
          nested
          right={
            // The count and the sort wrap apart, so a large app font at 280 px keeps both on
            // screen.
            <span className="flex flex-wrap items-center justify-end gap-x-1 min-w-0">
              <span className="text-10 font-mono tabular-nums shrink-0 text-foreground-tertiary">
                {filters.displayCount}{' '}
                {inStatements
                  ? filters.displayCount === 1
                    ? 'statement'
                    : 'statements'
                  : inQueryLog
                    ? filters.displayCount === 1
                      ? (queryLog?.spec.words?.one ?? 'query')
                      : (queryLog?.spec.words?.many ?? 'queries')
                    : filters.displayCount === 1
                      ? (operations.countNoun?.one ?? 'op')
                      : (operations.countNoun?.many ?? 'ops')}
                {stackedSort && ','}
              </span>
              {stackedSort}
            </span>
          }
        >
          {/*
            View mode. `labelClass` drops the words below a 300px panel and keeps the icons.
            `badge` puts the history count after the label. The accessible name is the visible
            word: a name that differs from what is on screen breaks speech-input users.
          */}
          <ModeSwitch controller={controller} hasOwnLog={!!(statements || queryLog)} />
          <ModeControls controller={controller} statements={statements} queryLog={queryLog} />

          <SearchInput
            aria-label="Search operations"
            value={filters.nsFilter}
            onChange={(e) => filters.setNsFilter(e.target.value)}
            onClear={() => filters.setNsFilter('')}
            placeholder="Search..."
            // The one thing this box keeps of its own: a primary border while a filter is set, so
            // the bar says at a glance that the op count below it is not the whole list.
            wrapperClassName={cn('flex-1 min-w-24', filters.nsFilter && 'border-primary')}
          />
        </TabToolbar>

        {state.viewMode !== 'profiler' && (
          <SummaryBar
            {...(operations.summary
              ? {
                  totalLabel:
                    state.viewMode === 'history'
                      ? operations.summary.history
                      : operations.summary.live,
                  totalTitle: operations.summary.title
                }
              : {})}
            {...(operations.formatDuration ? { formatLongest: operations.formatDuration } : {})}
            {...(operations.lockWaitLabel ? { lockWaitLabel: operations.lockWaitLabel } : {})}
            total={liveOps.stats.total}
            collScanCount={liveOps.stats.collScanCount}
            lockWaitCount={liveOps.stats.lockWaitCount}
            maxDuration={liveOps.stats.maxDuration}
          />
        )}

        {/*
          What the list cannot show: a role that sees its own sessions only.
          MongoDB's Live list has no such notice.
        */}
        {state.viewMode === 'live' && liveOps.notice && (
          <div
            className="px-3 py-1.5 text-11 border-b border-border bg-background-secondary text-warning"
            role="status"
            data-testid="operations-notice"
          >
            {liveOps.notice}
          </div>
        )}

        <div className="flex-1 overflow-hidden" ref={setListBox}>
          {inQueryLog && queryLog ? (
            <QueryLogPanel
              api={queryLog.api}
              spec={queryLog.spec}
              filtered={filters.nsFilter.length > 0}
              stacked={isLogStacked}
            />
          ) : inStatements && statements ? (
            <StatementsPanel
              api={statements.api}
              spec={statements.spec}
              filtered={filters.nsFilter.length > 0}
              stacked={isLogStacked}
            />
          ) : state.viewMode === 'profiler' ? (
            <ProfilerView
              entries={profiler.profilerFiltered}
              isLoading={profiler.isLoading}
              isError={profiler.isError}
              isForbidden={profiler.isForbidden}
              error={profiler.error}
              hasDb={!!profiler.profilerDb}
              isFiltered={filters.isFiltered}
              expandedIdx={state.expandedProfilerIdx}
              onToggleExpand={actions.handleToggleProfilerExpand}
              onRefetch={profiler.refetch}
              profilingOff={profiler.profilingOff}
              onNsClick={actions.handleNsClick}
              sort={profiler.profilerSort}
              onSort={profiler.toggleProfilerSort}
              stacked={isStacked}
            />
          ) : (
            <OperationsPanel
              controller={controller}
              isStacked={isStacked}
              isSideDetail={isSideDetail}
            />
          )}
        </div>
      </div>
    );
  }
);

SlowQueriesView.displayName = 'SlowQueriesView';
