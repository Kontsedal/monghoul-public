/** The operations toolbar's mode switch, and the controls each mode adds beside it. */
import { InfoTip } from '@renderer/components/infoTip';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import type { SlowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Switch } from '@renderer/primitives/form/switch';
import { cn } from '@renderer/utils/cn';
import { MdHistory, MdPlayArrow, MdQueryStats, MdRefresh, MdStorage } from 'react-icons/md';
import type { MonitorOperationsSpec } from '../../monitorModel';
import type { QueryLogApi } from '../queryLog/slowQueries.queryLog';
import {
  DbSelector,
  DurationDropdown,
  ExportButton,
  ProfilerControls
} from '../slowQueriesControls';
import type { StatementsApi } from '../statements/slowQueries.statements';

/**
 * Hide a segment's words below a 300px PANEL, keeping its icon.
 *
 * A container query rather than a viewport breakpoint, because the panel is what narrows: the
 * toolbar above carries `@container`. The group's `overflow-hidden` would leave the third segment
 * invisible rather than short.
 */
const LABEL_AT_300 = '@max-[300px]:hidden';

/** Another engine's third mode: its state and its words. */
export interface StatementsMode {
  api: StatementsApi;
  spec: NonNullable<MonitorOperationsSpec['statements']>;
}
export interface QueryLogMode {
  api: QueryLogApi;
  spec: NonNullable<MonitorOperationsSpec['queryLog']>;
}

export const ModeSwitch = ({
  controller,
  hasOwnLog
}: {
  controller: Pick<SlowQueriesController, 'state' | 'history' | 'operations'>;
  /** The third mode is another engine's, not MongoDB's profiler. */
  hasOwnLog: boolean;
}) => {
  const { state, history, operations } = controller;
  return (
    <SegmentedGroup
      options={[
        {
          key: 'live' as const,
          label: operations.modes.live,
          icon: MdPlayArrow,
          labelClass: LABEL_AT_300
        },
        {
          key: 'history' as const,
          label: operations.modes.history,
          icon: MdHistory,
          labelClass: LABEL_AT_300,
          badge:
            history.historySize > 0 ? (
              <span
                className={cn(
                  'ml-0.5 text-10 font-mono tabular-nums px-1 rounded',
                  state.viewMode === 'history'
                    ? 'bg-background text-foreground'
                    : 'bg-background text-foreground-tertiary'
                )}
              >
                {history.historySize}
              </span>
            ) : undefined
        },
        // The engine's own log: MongoDB's profiler, PostgreSQL's Statements.
        ...(operations.modes.log !== null
          ? [
              {
                key: 'profiler' as const,
                label: operations.modes.log,
                icon: hasOwnLog ? MdQueryStats : MdStorage,
                labelClass: LABEL_AT_300
              }
            ]
          : [])
      ]}
      value={state.viewMode}
      onChange={state.setViewMode}
      ariaLabel="Slow query view"
    />
  );
};

export const ModeControls = ({
  controller,
  statements,
  queryLog
}: {
  controller: Pick<SlowQueriesController, 'state' | 'filters' | 'profiler' | 'operations'>;
  /** The engine's Statements mode, or null. */
  statements: StatementsMode | null;
  /** The engine's query log mode, or null. */
  queryLog: QueryLogMode | null;
}) => {
  const { state, filters, profiler, operations } = controller;
  const inStatements = state.viewMode === 'profiler' && statements !== null;
  const inQueryLog = state.viewMode === 'profiler' && queryLog !== null;
  return (
    <>
      {/* Statements: the mode's words and a refresh; the list polls by itself. */}
      {inStatements && statements && (
        <>
          <InfoTip text={statements.spec.help} />
          <ToolbarButton
            onClick={statements.api.refetch}
            title="Refresh"
            aria-label="Refresh the statements"
          >
            <MdRefresh size={14} />
          </ToolbarButton>
        </>
      )}

      {/* Query log: the mode's words and a refresh; the list polls by itself. */}
      {inQueryLog && queryLog && (
        <>
          <InfoTip text={queryLog.spec.help} />
          <ToolbarButton
            onClick={queryLog.api.refetch}
            title="Refresh"
            aria-label="Refresh the query log"
          >
            <MdRefresh size={14} />
          </ToolbarButton>
        </>
      )}

      {state.viewMode === 'profiler' && !statements && !queryLog && (
        <>
          <DbSelector
            value={profiler.profilerDb}
            onChange={profiler.setProfilerDb}
            databases={profiler.databases}
            isLoading={profiler.databasesLoading}
            error={profiler.databasesError}
          />
          <ProfilerControls
            dbName={profiler.profilerDb}
            level={profiler.level}
            slowms={profiler.slowms}
            statusError={profiler.statusError}
            setLevel={profiler.setLevel}
            isPending={profiler.setLevelPending}
          />
          <DurationDropdown
            value={filters.profilerMinMillis}
            onChange={filters.setProfilerMinMillis}
            options={operations.logDurations}
          />
          {/* `ToolbarButton`, as the Export trigger beside it is, so the two icon buttons
              share one box. */}
          <ToolbarButton
            onClick={profiler.refetch}
            title="Refresh"
            aria-label="Refresh profiler data"
          >
            <MdRefresh size={14} />
          </ToolbarButton>
          <ExportButton
            entries={profiler.profilerFiltered}
            onExport={profiler.onExport}
            exporting={profiler.exporting}
          />
        </>
      )}

      {state.viewMode === 'live' && (
        <>
          <DurationDropdown
            value={filters.minDurationSecs}
            onChange={filters.setMinDurationSecs}
            options={operations.liveDurations}
          />
          {/*
            `Switch`, not a hand-rolled one: its track and thumb colours are tested for
            contrast across themes. The wrapper carries the `title`, because the explanation is
            about what the toggle does and `Switch` has no slot for one.

            ClickHouse has no such switch.
          */}
          {operations.internal && (
            <>
              <span className="text-10 shrink-0 text-foreground-tertiary">
                {operations.internal.label}
              </span>
              <span
                className="shrink-0 flex items-center"
                title={
                  state.excludeInternal
                    ? operations.internal.titleWhenOn
                    : operations.internal.titleWhenOff
                }
              >
                <Switch
                  size="sm"
                  checked={state.excludeInternal}
                  onChange={state.toggleExcludeInternal}
                  ariaLabel={
                    state.excludeInternal
                      ? operations.internal.ariaWhenOn
                      : operations.internal.ariaWhenOff
                  }
                />
              </span>
            </>
          )}
          {/* The rows another operation blocks, and nothing else. */}
          {operations.blockedOnly && filters.toggleBlockedOnly && (
            <>
              <span className="text-10 shrink-0 text-foreground-tertiary">
                {operations.blockedOnly.label}
              </span>
              <span
                className="shrink-0 flex items-center"
                title={
                  filters.blockedOnly
                    ? operations.blockedOnly.titleWhenOn
                    : operations.blockedOnly.titleWhenOff
                }
              >
                <Switch
                  size="sm"
                  checked={filters.blockedOnly ?? false}
                  onChange={filters.toggleBlockedOnly}
                  ariaLabel={
                    filters.blockedOnly
                      ? operations.blockedOnly.ariaWhenOn
                      : operations.blockedOnly.ariaWhenOff
                  }
                />
              </span>
            </>
          )}
        </>
      )}

      {state.viewMode !== 'profiler' && <InfoTip text={operations.modesHelp} />}
    </>
  );
};
