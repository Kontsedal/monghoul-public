/**
 * ATTACH, not construct: the controller is a member of `resultViewerController`'s `views`
 * collection, and its source reproduces the hub view's own `currentView === CHART &&
 * chartSupported` guard — built when the user picks Chart, disposed when the user leaves it. What
 * makes a remount look seamless is that the config lives on the tab record.
 *
 * The seed props (`data` / `chartConfig`) are read once by the collection factory; the bridge keeps
 * them live thereafter.
 */

import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import type { ChartViewProps } from '@renderer/results/views/chartView/types';
import { useChartViewBridge } from './chartView.bridge';
import { ChartViewView } from './chartView.view';

export type { ChartViewProps } from '@renderer/results/views/chartView/types';
export type { ChartViewApi };

export const ChartView = ({ api, ...props }: { api: ChartViewApi | null } & ChartViewProps) => {
  // `null` before the member enters the collection: while the chart's chunk loads on the first
  // Chart view (`chartView.load.ts`), else only for the frame the hub renders this in.
  if (api === null) return null;
  return <ChartViewBound api={api} {...props} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function ChartViewBound({ api, ...props }: { api: ChartViewApi } & ChartViewProps) {
  const controller = useChartViewBridge(api, props);
  return <ChartViewView controller={controller} isSmall={props.isSmall} />;
}
