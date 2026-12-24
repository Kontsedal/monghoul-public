import type { ActivityRow, ActivityStep } from '@shared/activity';
import type { TestApp } from '../testApp';

/**
 * The `connection` rows of the log, read through the real activity routes, newest first. `text` is
 * the row's detail and steps as stored text, so a case can check that no secret, host or port is in
 * it.
 */
export async function connectionRows(
  caller: TestApp['caller']
): Promise<(ActivityRow & { steps: Pick<ActivityStep, 'phase' | 'outcome'>[]; text: string })[]> {
  const page = await caller.operationLogs.listActivities({
    filter: { categories: ['connection'], mode: 'all' },
    pageSize: 200
  });
  return Promise.all(
    page.rows.map(async (row) => {
      const steps = await caller.operationLogs.listActivitySteps({
        operationId: row.operationId
      });
      const detail = await caller.operationLogs.getActivity({ logId: row.logId });
      return {
        ...row,
        steps: steps.map((step) => ({ phase: step.phase, outcome: step.outcome })),
        text: JSON.stringify([detail, steps])
      };
    })
  );
}
