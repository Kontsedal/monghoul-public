import { useValue } from '@kontsedal/olas-react';
import { usePlanHistoryBridge } from '@renderer/features/sqlQuery/plan/planHistory.bridge';
import type { MongodbPlanHistoryApi } from '@renderer/results/views/explainView/explainView.history';
import type { ExplainViewProps } from '@renderer/results/views/explainView/explainView.types';
import { AdvancedExplainView, type ExplainViewApi } from './index';

type QueryTabExplainProps = {
  api: ExplainViewApi | null;
  history: MongodbPlanHistoryApi | null;
} & ExplainViewProps;

/**
 * A MongoDB query tab's Explain view: the plan of the tab's result, or an older plan the
 * user picked from the tab's history, with its own answer and query for the copies. Until the
 * history is built with the view's chunk, the view draws the result with no history menu.
 */
export function QueryTabExplain({ history, ...props }: QueryTabExplainProps) {
  if (!history) return <AdvancedExplainView {...props} />;
  return <QueryTabExplainWithHistory history={history} {...props} />;
}

/** Split out so the history's hooks are never called conditionally. */
function QueryTabExplainWithHistory({
  history,
  data,
  ...props
}: QueryTabExplainProps & { history: MongodbPlanHistoryApi }) {
  const latestSource = useValue(history.source);
  const shown = usePlanHistoryBridge(history.history);
  const older = shown.older;
  const source = older ? older.source : latestSource;
  return (
    <AdvancedExplainView
      {...props}
      data={older?.document ?? data}
      {...(source === undefined ? {} : { planSource: source })}
      {...(shown.view === undefined ? {} : { planHistory: shown.view })}
    />
  );
}
