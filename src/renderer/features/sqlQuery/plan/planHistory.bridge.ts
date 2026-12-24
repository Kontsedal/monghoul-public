/**
 * Unwraps the tab's plan history (`providerQuery.planHistory.ts`) into the plain
 * `PlanHistoryView` the plan header draws, and the older plan the view shows in place of the
 * latest. The commands are the module's own functions, stable for the tab's life.
 */
import { useValue } from '@kontsedal/olas-react';
import type {
  PlanHistory,
  PlanHistoryEntry
} from '@renderer/features/sqlQuery/plan/providerQuery.planHistory';
import type { PlanHistoryView } from '@renderer/results/views/explainView/explainView.types';
import { useMemo } from 'react';

export function usePlanHistoryBridge(history: PlanHistory): {
  view: PlanHistoryView | undefined;
  older: PlanHistoryEntry | null;
} {
  const items = useValue(history.items);
  const latest = useValue(history.latest);
  const shownId = useValue(history.shownId);
  const baseline = useValue(history.baseline);
  const older = useValue(history.older);
  const view = useMemo<PlanHistoryView | undefined>(
    () =>
      latest && shownId !== null
        ? {
            items,
            shownId,
            latestId: latest.id,
            baseline,
            show: history.show,
            compareWith: history.compareWith
          }
        : undefined,
    [history, items, latest, shownId, baseline]
  );
  return { view, older };
}
