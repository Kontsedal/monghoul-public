import { TabToolbar } from '@renderer/components/tabToolbar';
import {
  formatSeconds,
  formatUptime
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { ClusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.types';
import type { MonitorChartsSpec } from '@renderer/features/clusterMonitor/monitorModel';
import { Loader } from '@renderer/primitives/feedback/loader';
import { Button } from '@renderer/primitives/form/button';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { memo, useRef } from 'react';
import { MdInfo, MdMonitorHeart, MdPause, MdPlayArrow } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import { MetricsGrid } from './metrics/metricsGrid';
import { MonitorCharts } from './metrics/monitorCharts';
import { HealthPanel, revealCard } from './metrics/monitorHealth';
import { SlowQueries } from './slowQueries/slowQueries';

type Controller = ClusterMonitorController;

export const ClusterMonitorView = memo(function ClusterMonitorView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  /** The capped content box: `revealCard` looks for a card inside it and nowhere else. */
  const contentRef = useRef<HTMLDivElement>(null);
  if (!ctrl.tab) return null;

  const { adapter } = ctrl;
  /** The sample of the tab's engine: MongoDB's `data`, or another engine's `snapshot`. */
  const wire = ctrl.data ?? ctrl.snapshot;
  /** The server header, in the adapter's words. `null` before any data lands. */
  const header = wire ? adapter.header(adapter.toModel(wire)) : null;
  /**
   * The sample took more than half the poll interval. The header says so and leaves
   * the interval to the user: the monitor never slows itself down.
   */
  const slowSample =
    header?.sampleMs !== undefined && header.sampleMs > ctrl.pollInterval / 2
      ? header.sampleMs
      : null;

  return (
    <div
      ref={ctrl.toolbarRef}
      className="h-full flex flex-col"
      style={{ backgroundColor: 'var(--color-background)' }}
    >
      {/*
        `TabToolbar` owns the box and the `ml-auto` that puts the interval, Pause and the live
        clock on the right. `ml-auto` is on the GROUP, so the three wrap as one unit; a spacer
        would eat a wrapped line's remaining space and split them. `guides/tab-conventions.md` is
        the rule.
      */}
      <TabToolbar
        right={
          <>
            {/*
                Below the content floor the toolbar keeps the view switch and Pause, and loses the
                icon, the interval and the live clock. Pause stays because a poll is still running
                behind the summary. The switch stays because it is navigation. The interval is the
                one thing nobody needs before widening the panel.
              */}
            {!ctrl.isTooNarrowForCards && (
              <div className="flex items-center gap-1.5">
                {ctrl.toolbarTier === 'full' && (
                  <span
                    /* `text-10`, not `text-xs`: `guides/tab-conventions.md` gives a label in
                           this row the numeric family. The two diverge off the stock base. */
                    className="text-10"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    Interval
                  </span>
                )}
                {ctrl.toolbarTier !== 'full' ? (
                  <Select
                    options={adapter.pollOptions.map((opt) => ({
                      value: String(opt.value),
                      label: opt.label
                    }))}
                    value={String(ctrl.pollInterval)}
                    onChange={(v) => ctrl.handlePollIntervalChange(Number(v))}
                    selectSize="xs"
                    disableFocusRing
                  />
                ) : (
                  <SegmentedGroup
                    options={adapter.pollOptions.map((opt) => ({
                      key: opt.value,
                      label: opt.label,
                      /* Named by the label, not the millisecond value. */
                      testId: `monitor-interval-${opt.label}`
                    }))}
                    value={ctrl.pollInterval}
                    onChange={ctrl.handlePollIntervalChange}
                    ariaLabel="Refresh interval"
                  />
                )}
              </div>
            )}

            {/*
                Pause / Resume. It is a `Button` because it sits between two `SegmentedGroup`s and
                `guides/ui-guide.md` principle 4 says a control beside a control shares its box:
                `size="xs"` is the 24px rung, `secondary` is the edge token the groups take, and
                `text-10` comes with it (`guides/tab-conventions.md`).

                Paused is coloured because colour marks a state, which principle 2 allows. A paused
                monitor shows stale numbers, the one reading worth spending colour on. The recipe
                is `danger`'s, in warning tones.
              */}
            <Button
              size="xs"
              variant="secondary"
              onClick={ctrl.togglePause}
              title={ctrl.pauseLabel}
              aria-label={ctrl.pauseLabel}
              className={
                ctrl.isPaused
                  ? 'bg-transparent text-warning border-warning enabled:hover:bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)]'
                  : undefined
              }
            >
              {ctrl.isPaused ? <MdPlayArrow size={13} /> : <MdPause size={13} />}
              {/*
                The label goes when the row cannot hold it; the control never does. The width comes
                from `clusterMonitor.widths.ts` (the row's room and the content floor); `title` and
                `aria-label` keep the verb.
              */}
              {ctrl.showPauseLabel && (ctrl.isPaused ? 'Resume' : 'Pause')}
            </Button>

            {/*
            The status area says only what the button cannot (`guides/ui-guide.md` principle 1).
            The dot and the word render for `Error`, which a pause toggle cannot express. Running
            and paused are carried by the button's verb, icon and colour.

            The clock is the liveness signal: it advances while sampling and freezes on pause.
          */}
            <div className="flex items-center gap-1.5">
              {/* No glow on the dot: `guides/ui-guide.md` names a coloured box-shadow as a smell. */}
              {ctrl.isError && (
                <>
                  <div
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: 'var(--color-error)' }}
                  />
                  <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
                    Error
                  </span>
                </>
              )}
              {/*
                How long this monitoring session has run, not time since the last sample.
                `clusterMonitor.controller.ts` banks a segment on every teardown and freezes while
                paused, so this is a stopwatch that survives pause, resume and a tab switch.
              */}
              {ctrl.elapsed > 0 && !ctrl.isTooNarrowForCards && (
                <span
                  /* `text-10`, the numeric family. `guides/tab-conventions.md`: a status figure in
                     a tab toolbar is `text-10 font-mono tabular-nums`. The figure has no visible
                     label on purpose. That rule gives a status figure its type and names no
                     label for it, so `title` says "Monitoring for ..." on hover instead. */
                  className="text-10 font-mono tabular-nums"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                  title={`Monitoring for ${formatUptime(ctrl.elapsed)}`}
                >
                  {formatUptime(ctrl.elapsed)}
                </span>
              )}
            </div>
          </>
        }
      >
        {adapter.operations !== null && (
          <SegmentedGroup
            options={[
              /*
               * A testid rather than an `aria-label` hook: stories and `layout:check` reach the
               * Operations screen with a CSS selector, and a label that differs from the visible
               * word breaks speech-input users. `SegmentedGroup` names the segments from the
               * same string.
               */
              { key: 'metrics', label: 'Metrics' },
              { key: 'operations', label: 'Operations' }
            ]}
            value={ctrl.monitorView}
            onChange={ctrl.setMonitorView}
            /* `xs`, the default: the same height as the interval group beside it. */
            ariaLabel="Monitor view"
            testIdPrefix="monitor-view"
          />
        )}
      </TabToolbar>

      <div className="flex-1 overflow-hidden">
        {ctrl.isLoading ? (
          <div className="flex items-center justify-center h-full">
            <Loader size="small" message="Connecting to server..." />
          </div>
        ) : ctrl.isError ? (
          <div className="flex items-center justify-center h-full">
            <div
              className="text-center p-6 rounded-lg border max-w-md"
              style={{
                backgroundColor: 'var(--color-background-secondary)',
                borderColor: 'var(--color-error)'
              }}
            >
              <MdInfo size={32} style={{ color: 'var(--color-error)' }} className="mx-auto mb-3" />
              <p className="text-sm font-medium mb-2" style={{ color: 'var(--color-foreground)' }}>
                {ctrl.needsSignIn ? 'Not signed in' : 'Failed to fetch server status'}
              </p>
              <p className="text-xs mb-4" style={{ color: 'var(--color-foreground-tertiary)' }}>
                {ctrl.errorMessage ||
                  'The server may require the clusterMonitor role to access serverStatus.'}
              </p>
              {/* A MONGODB-OIDC sign-in that is missing: Sign in connects, which opens the browser. */}
              <button
                type="button"
                onClick={() => (ctrl.needsSignIn ? ctrl.signIn() : ctrl.refetch())}
                className="px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors"
                style={{
                  backgroundColor: 'var(--color-action)',
                  color: 'var(--color-action-text)'
                }}
              >
                {ctrl.needsSignIn ? 'Sign in' : 'Retry'}
              </button>
            </div>
          </div>
        ) : ctrl.monitorView === 'operations' && adapter.operations !== null ? (
          <SlowQueries
            api={ctrl.slowQueriesApi}
            connectionId={ctrl.connectionId!}
            pollInterval={ctrl.pollInterval}
            isPaused={ctrl.isPaused}
            isTooNarrow={ctrl.isTooNarrowForCards}
            isStacked={ctrl.isOperationsStacked}
            isSideDetail={ctrl.isOperationsSideDetail}
            isLogStacked={ctrl.isLogStacked}
          />
        ) : header && ctrl.isTooNarrowForCards ? (
          /*
            Text only, the shape the query tab uses below its own floor. A card is a layout, and
            at this width there is none left to shrink. The health values are the five numbers
            someone opens this tab for, so they survive as lines of text. Severity still colours
            the value, because that is the signal.
          */
          <div
            className="h-full flex flex-col items-center justify-center gap-1 px-1 text-center"
            data-testid="cluster-monitor-too-narrow"
          >
            <MdMonitorHeart
              size={16}
              style={{ color: 'var(--color-foreground-tertiary)' }}
              aria-hidden
            />
            <span
              className="text-10 font-mono break-all"
              title={header.host}
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {header.host}
            </span>
            {ctrl.healthAlerts.map((alert) => (
              <span key={alert.label} className="text-10 break-all">
                <span style={{ color: 'var(--color-foreground-tertiary)' }}>{alert.label} </span>
                <span
                  style={{
                    color:
                      alert.severity === 'critical'
                        ? 'var(--color-error)'
                        : alert.severity === 'warn'
                          ? 'var(--color-warning)'
                          : 'var(--color-foreground-secondary)'
                  }}
                >
                  {alert.value}
                </span>
              </span>
            ))}
          </div>
        ) : header ? (
          <SimpleBar className="h-full" style={{ maxHeight: '100%' }}>
            {/*
              `@container` is on the capped element, not on the SimpleBar above. A container query
              has to measure the element that constrains the children: on the full panel it would
              switch the metric band to five columns for a grid that is capped narrower.

              The 1800px cap is four lead cards at ~430px or five band cards at ~340px, where
              extra width stops buying legibility.
            */}
            <div ref={contentRef} className="p-4 max-w-[1800px] mx-auto @container">
              {/*
                The identity line: a few facts that never change while the tab is open, as text so
                the health panel gets the top.
              */}
              <div className="mb-3 min-w-0" data-testid="monitor-identity">
                {/* Wraps: the replica-set badge is `shrink-0` and its text is long, so beside a
                    truncating host name it held a floor the row could not shrink past. */}
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
                  <span
                    className="text-sm font-medium font-mono truncate"
                    style={{ color: 'var(--color-foreground)' }}
                    title={header.host}
                  >
                    {header.host}
                  </span>
                  {header.badge !== null && (
                    <span
                      /*
                        NO `uppercase`. A replica-set name comes from the database, and
                        `guides/ui-guide.md`'s casing table puts data and identifiers in the
                        no-transform row (`bun run lint:tokens` cannot see a bare
                        `uppercase`).
                      */
                      className="text-10 font-medium px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        backgroundColor: 'var(--color-primary-muted)',
                        color: 'var(--color-primary)'
                      }}
                    >
                      {header.badge}
                    </span>
                  )}
                  <span
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    {header.facts.map((fact) => (
                      <span key={fact}>{fact}</span>
                    ))}
                    {/* The sample's own cost: what each poll costs the server. */}
                    {header.sampleMs !== undefined && (
                      <span
                        className="font-mono tabular-nums"
                        title="How long the server took to collect the last sample"
                        data-testid="monitor-sample-cost"
                      >
                        Sample {Math.round(header.sampleMs)} ms
                      </span>
                    )}
                    {/* Every field the server reports, in its own window. */}
                    {adapter.serverDetails && (
                      <button
                        type="button"
                        className="underline underline-offset-2 cursor-pointer whitespace-nowrap"
                        style={{ color: 'var(--color-foreground-secondary)' }}
                        onClick={ctrl.openServerDetails}
                        data-testid="monitor-server-details"
                      >
                        {adapter.serverDetails.label}
                      </button>
                    )}
                  </span>
                </div>
                {slowSample !== null && (
                  <p
                    className="text-xs mt-1"
                    style={{ color: 'var(--color-warning)' }}
                    role="status"
                    data-testid="monitor-slow-sample"
                  >
                    The last sample took {formatSeconds(slowSample / 1000)}, more than half the{' '}
                    {formatUptime(ctrl.pollInterval / 1000)} interval. A longer interval lowers the
                    load on the server.
                  </p>
                )}
              </div>

              <HealthPanel
                alerts={ctrl.healthAlerts}
                onShowCard={(key) => revealCard(contentRef.current, key)}
                root={contentRef}
              />

              {/* The overview charts: the engine's numbers over minutes. */}
              <MonitorCharts
                charts={adapter.charts as MonitorChartsSpec<object> | undefined}
                history={ctrl.chartHistory}
                windowMs={ctrl.chartWindow}
                onWindowChange={ctrl.setChartWindow}
              />

              <MetricsGrid ctrl={ctrl} />
            </div>
          </SimpleBar>
        ) : null}
      </div>
    </div>
  );
});
