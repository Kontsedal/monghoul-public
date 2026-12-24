/**
 * Unwraps `clusterMonitorController`'s signals into the plain-value `ClusterMonitorController` and
 * owns what is React's:
 *
 * 1. The activation push. The bridge pushes `isActive`, and the controller's `hasBeenActive` gate
 *    latches and never un-sets. It is a layout effect, because a passive latch would leave the
 *    first frame blank.
 * 2. `useContainerWidth(560)`, passed through under the view's keys.
 *
 * `ClusterMonitorView` is memoised and gets one controller object, so a missing `useMemo`
 * dependency freezes what it drives. Dropping `monitorView` or `elapsed` passes the typecheck and
 * kills the Metrics and Operations toggle while paused; `clusterMonitor.bridge.client.test.tsx` pins both.
 */
import { useValue } from '@kontsedal/olas-react';
import type { ClusterMonitorApi } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import type {
  ClusterMonitorController,
  MonitorView
} from '@renderer/features/clusterMonitor/clusterMonitor.types';
import {
  fitMonitorToolbar,
  logsAreStacked,
  type MonitorToolbarParts,
  type MonitorToolbarTier,
  operationsAreStacked,
  operationsHaveSideDetail,
  shouldShowPauseLabel
} from '@renderer/features/clusterMonitor/clusterMonitor.widths';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useLayoutEffect, useMemo, useRef } from 'react';

/**
 * The width below which the tab shows only its health strip, also the width `useContainerWidth`
 * keys off (with its ±10px dead band). Under about 260px a metric card truncates its labels; the
 * health strip's short pills stay true at any width. Same value and reason as the query tab's
 * `TOO_NARROW_FOR_CONTENT`.
 */
export const TOO_NARROW_FOR_CARDS = 260;

export function useClusterMonitorBridge(
  api: ClusterMonitorApi,
  { isActive }: { tabId: string; isActive?: boolean }
): ClusterMonitorController {
  // The controller reads `tab.get` itself; all the bridge pushes is activation, so the once-shown
  // `hasBeenActive` gate latches. A LAYOUT push, so the latch flips the subscription's `enabled`
  // before paint and there is no blank frame. `setActive` only latches on `true` and NEVER un-sets.
  useLayoutEffect(() => {
    api.setActive(isActive ?? false);
  }, [api, isActive]);

  const {
    isSmall: isTooNarrowForCards,
    width: panelWidth,
    containerRef: toolbarRef
  } = useContainerWidth(TOO_NARROW_FOR_CARDS);

  const tab = useValue(api.tab);
  const connectionId = useValue(api.connectionId);
  const isPaused = useValue(api.isPaused);
  const pauseLabel = useValue(api.pauseLabel);
  const pollInterval = useValue(api.pollInterval);
  const monitorView = useValue(api.monitorView);
  /** The Operations-view child — `null` while Metrics is showing. */
  const slowQueriesApi = useValue(api.slowQueries);
  const elapsed = useValue(api.elapsed);
  const adapter = useValue(api.adapter);
  const data = useValue(api.data);
  const snapshot = useValue(api.snapshot);
  const cardContext = useValue(api.cardContext);
  const history = useValue(api.history);
  const sparkTs = useValue(api.sparkTs);
  const rateSparkTs = useValue(api.rateSparkTs);
  const rates = useValue(api.rates);
  const healthAlerts = useValue(api.healthAlerts);
  const chartHistory = useValue(api.chartHistory);
  const chartWindow = useValue(api.chartWindow);
  const isLoading = useValue(api.isLoading);
  const isError = useValue(api.isError);
  const errorMessage = useValue(api.errorMessage);
  const needsSignIn = useValue(api.needsSignIn);

  /*
   * The toolbar's tier, added up from the parts the row is holding right now rather than read off
   * one number. `clusterMonitor.widths.ts` carries the measurements and the reasoning; what is
   * here is which parts are present, and every one of them is a value this bridge already reads.
   */
  const toolbarParts = useMemo<MonitorToolbarParts>(
    () => ({
      interval: !isTooNarrowForCards,
      paused: isPaused,
      clock: elapsed > 0 && !isTooNarrowForCards,
      status: isError,
      // An engine with no operations view has no switch to pay for.
      ...(adapter.operations === null ? { viewSwitch: false } : {})
    }),
    [isTooNarrowForCards, isPaused, elapsed, isError, adapter]
  );

  /* A ref rather than state: `previous` is an input to the next computation and nothing renders
     it, so holding it in state would re-render on every measurement. */
  const tierRef = useRef<MonitorToolbarTier>('full');
  const toolbarTier = fitMonitorToolbar(panelWidth, toolbarParts, tierRef.current);
  tierRef.current = toolbarTier;

  /* Two questions, one answer, and the rule lives beside the budget so it can be gated —
     `useContainerWidth` measures zero under happy-dom, so nothing rendered can reach it here. */
  const showPauseLabel = shouldShowPauseLabel(toolbarTier, isTooNarrowForCards);
  /* The same measure as the toolbar: its ref stays on the toolbar, which every branch draws. The
     last answers go back in for the dead band, in refs for the reason `tierRef` is one. */
  const opsStackedRef = useRef(false);
  const logStackedRef = useRef(false);
  const isOperationsStacked = operationsAreStacked(
    panelWidth,
    isTooNarrowForCards,
    opsStackedRef.current
  );
  const isLogStacked = logsAreStacked(panelWidth, isTooNarrowForCards, logStackedRef.current);
  const sideDetailRef = useRef(false);
  const isOperationsSideDetail = operationsHaveSideDetail(panelWidth, sideDetailRef.current);
  sideDetailRef.current = isOperationsSideDetail;
  opsStackedRef.current = isOperationsStacked;
  logStackedRef.current = isLogStacked;

  return useMemo(
    () => ({
      tab,
      connectionId,

      isPaused,
      pauseLabel,
      togglePause: () => api.togglePause(),

      pollInterval,
      handlePollIntervalChange: (value: number) => api.handlePollIntervalChange(value),

      monitorView,
      slowQueriesApi,
      setMonitorView: (view: MonitorView) => api.setMonitorView(view),

      elapsed,
      adapter,
      data,
      snapshot,
      cardContext,
      pickDatabase: (database: string) => api.pickDatabase(database),
      history,
      sparkTs,
      rateSparkTs,
      rates,
      healthAlerts,
      chartHistory,
      chartWindow,
      setChartWindow: (ms: number) => api.setChartWindow(ms),
      openServerDetails: () => void api.openServerDetails(),

      isLoading,
      isError,
      errorMessage,
      refetch: () => api.refetch(),
      needsSignIn,
      signIn: () => void api.signIn(),

      toolbarTier,
      showPauseLabel,
      isTooNarrowForCards,
      isOperationsStacked,
      isOperationsSideDetail,
      isLogStacked,
      toolbarRef
    }),
    [
      api,
      tab,
      connectionId,
      isPaused,
      pauseLabel,
      pollInterval,
      monitorView,
      slowQueriesApi,
      elapsed,
      adapter,
      data,
      snapshot,
      cardContext,
      history,
      sparkTs,
      rateSparkTs,
      rates,
      healthAlerts,
      chartHistory,
      chartWindow,
      isLoading,
      isError,
      errorMessage,
      needsSignIn,
      toolbarTier,
      showPauseLabel,
      isTooNarrowForCards,
      isOperationsStacked,
      isOperationsSideDetail,
      isLogStacked,
      toolbarRef
    ]
  );
}
