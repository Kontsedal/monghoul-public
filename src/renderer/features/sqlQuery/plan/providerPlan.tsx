import { useValue } from '@kontsedal/olas-react';
import type { ProviderPlan } from '@renderer/features/sqlQuery/plan/providerQuery.plan';
import type { PlanHistory } from '@renderer/features/sqlQuery/plan/providerQuery.planHistory';
import { AdvancedExplainView } from '@renderer/results/views/explainView';
import { usePlanHistoryBridge } from './planHistory.bridge';

/*
 * The plan of a PostgreSQL draft: MongoDB's Explain view over the
 * document `providerQuery.plan.ts` makes of the plan. It gets no tab or code, so MongoDB's
 * "Compare candidates" re-run is not offered. An older plan the user picked from the tab's history
 * shows in the latest's place, with its own raw answer and statement. Until the plan's
 * chunk loads, the tab has no history and the view draws nothing.
 */
export function ProviderPlanView({ plan }: { plan: ProviderPlan }) {
  const history = useValue(plan.history);
  if (!history) return null;
  return <ProviderPlanBound plan={plan} history={history} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ProviderPlanBound({ plan, history }: { plan: ProviderPlan; history: PlanHistory }) {
  const api = useValue(plan.explain.items, { select: (items) => items[0]?.api ?? null });
  const latest = useValue(plan.document);
  // The raw answer and the statement, for the plan's copies.
  const latestSource = useValue(plan.source);
  const shown = usePlanHistoryBridge(history);
  const document = shown.older?.document ?? latest;
  const source = shown.older ? shown.older.source : latestSource;
  if (!document) return null;
  return (
    <div className="h-full min-h-0" data-testid="result-plan">
      <AdvancedExplainView
        api={api}
        data={document}
        {...(source === undefined ? {} : { planSource: source })}
        {...(shown.view === undefined ? {} : { planHistory: shown.view })}
      />
    </div>
  );
}
