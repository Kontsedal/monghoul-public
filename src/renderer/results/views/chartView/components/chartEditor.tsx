/**
 * ATTACH, not construct: the editor is the 0-or-1 `editor` member of `chartViewController`, and
 * the chart view's view hands its api down. `null` in the frame before the member exists.
 */
import type { ChartEditorApi } from '@renderer/results/views/chartView/components/chartEditor.controller';
import { useChartEditorBridge } from './chartEditor.bridge';
import { ChartEditorView } from './chartEditor.view';

export const ChartEditor = ({ api }: { api: ChartEditorApi | null }) => {
  if (api === null) return null;
  return <ChartEditorBound api={api} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function ChartEditorBound({ api }: { api: ChartEditorApi }) {
  const controller = useChartEditorBridge(api);
  return <ChartEditorView controller={controller} />;
}
