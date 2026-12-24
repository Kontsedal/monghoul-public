/**
 * The plan history scenes: the orders join explained three times in
 * one tab. The first two plans read orders with a Seq Scan; the third ran after an index on
 * `status`, so it reads orders with an Index Scan. The tab opens on the first plan, and the
 * sidecar's push of each finished run brings the next two, as Explain does in the app.
 */
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SQLITE_EXPLAIN_PREFIX } from '@shared/providers/sqlite/sqlitePlan';
import type { Emit } from '../mocks/trpc';
import { ANALYZED_PLAN_TEXT, ORDERS_JOIN_SQL, planDraft } from './workspacesPostgresqlPlans';

type PlanJson = Array<{ Plan: Record<string, unknown> } & Record<string, unknown>>;

/** The join's plan with each node's times scaled by `factor`, and its execution time `ms`. */
function retimed(factor: number, ms: number): PlanJson {
  const plan = JSON.parse(ANALYZED_PLAN_TEXT) as PlanJson;
  const walk = (node: Record<string, unknown>) => {
    for (const key of ['Actual Startup Time', 'Actual Total Time']) {
      if (typeof node[key] === 'number')
        node[key] = Math.round((node[key] as number) * factor * 1000) / 1000;
    }
    for (const child of (node['Plans'] as Record<string, unknown>[] | undefined) ?? []) walk(child);
  };
  const first = plan[0] as PlanJson[number];
  walk(first.Plan);
  first['Execution Time'] = ms;
  return plan;
}

/** The join after `CREATE INDEX ON sales.orders (status)`: an Index Scan reads the paid orders. */
function indexed(): PlanJson {
  const plan = retimed(0.2, 2.31);
  const join = ((plan[0] as PlanJson[number]).Plan['Plans'] as Record<string, unknown>[])[0]!;
  const scans = join['Plans'] as Record<string, unknown>[];
  scans[0] = {
    'Node Type': 'Index Scan',
    'Parent Relationship': 'Outer',
    'Scan Direction': 'Forward',
    'Index Name': 'orders_status_idx',
    'Relation Name': 'orders',
    Schema: 'sales',
    Alias: 'o',
    'Startup Cost': 0.29,
    'Total Cost': 96.4,
    'Plan Rows': 2180,
    'Plan Width': 40,
    'Actual Startup Time': 0.014,
    'Actual Total Time': 0.402,
    'Actual Rows': 2154,
    'Actual Loops': 1,
    'Index Cond': "(status = 'paid'::text)",
    'Rows Removed by Index Recheck': 0,
    'Shared Hit Blocks': 31,
    'Shared Read Blocks': 0,
    'Shared Dirtied Blocks': 0,
    'Shared Written Blocks': 0,
    'Local Hit Blocks': 0,
    'Local Read Blocks': 0,
    'Local Dirtied Blocks': 0,
    'Local Written Blocks': 0,
    'Temp Read Blocks': 0,
    'Temp Written Blocks': 0
  };
  return plan;
}

const ANALYZE = { mode: 'analyze' as const, options: ['ANALYZE', 'BUFFERS'] };

/** The draft with its first plan, run at 14:00. */
export const POSTGRESQL_PLAN_HISTORY = (() => {
  const fixture = planDraft(ORDERS_JOIN_SQL, ANALYZED_PLAN_TEXT, 16, ANALYZE);
  const tab = fixture.tabs[0] as ProviderQueryTab & { result: SqlResult };
  tab.result = { ...tab.result, operationId: 'op-plan-1', executedAt: '2026-11-30T14:00:00.000Z' };
  return fixture;
})();

const TAB = POSTGRESQL_PLAN_HISTORY.tabs[0] as ProviderQueryTab & { result: SqlResult };

/** The tab with a later plan run as `operationId` at `executedAt`. */
function withPlan(operationId: string, executedAt: string, plan: PlanJson): ProviderQueryTab {
  const payload = TAB.result.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>;
  return {
    ...TAB,
    result: {
      ...TAB.result,
      operationId,
      executedAt,
      payload: { ...payload, rows: [[JSON.stringify(plan)]] }
    }
  };
}

/**
 * The sidecar's pushes of the two later runs: a rerun at 14:01 with the Seq Scan, and the run at
 * 14:02 after the index. The tab keeps all three plans.
 *
 * The pushes wait for the first plan's table. The history keeps the plans the tab shows, and it
 * loads with the plan's chunk on the first plan (`providerQuery.planMember.ts`), so a push that
 * came before the chunk would be lost and the scene would have one plan and no menu.
 */
export function planHistoryPushes(emit: Emit): () => void {
  const runs: Array<[string, ProviderQueryTab]> = [
    ['op-plan-2', withPlan('op-plan-2', '2026-11-30T14:01:00.000Z', retimed(1.08, 11.2))],
    ['op-plan-3', withPlan('op-plan-3', '2026-11-30T14:02:00.000Z', indexed())]
  ];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const start = () => {
    if (!document.querySelector('[data-testid="plan-tree"]')) {
      timers.push(setTimeout(start, 50));
      return;
    }
    runs.forEach(([operationId, tab], i) => {
      timers.push(
        setTimeout(
          () =>
            emit({ type: 'tab:execute-complete', payload: { tabId: tab.id, operationId, tab } }),
          300 * (i + 1)
        )
      );
    });
  };
  start();
  return () => {
    for (const timer of timers) clearTimeout(timer);
  };
}

/**
 * A world whose Explain of the SQLite join answers as the sidecar does: the run's answer
 * names the statement, and the push of the finished run brings its plan. The window then knows
 * the statement, so the plan reads `SCAN orders o` where SQLite wrote `SCAN o`.
 */
export function sqliteExplainRun(tab: ProviderQueryTab) {
  let push: Emit | undefined;
  const text = tab.request.text;
  const first = tab.result as SqlResult;
  return {
    'system.onTaskEvent': (emit: Emit) => {
      push = emit;
      return () => {
        push = undefined;
      };
    },
    'providerTabs.execute': (input: { operationId: string }) => {
      const result: SqlResult = {
        ...first,
        operationId: input.operationId,
        executedAt: '2026-11-30T14:05:00.000Z'
      };
      setTimeout(
        () =>
          push?.({
            type: 'tab:execute-complete',
            payload: { tabId: tab.id, operationId: input.operationId, tab: { ...tab, result } }
          }),
        50
      );
      return {
        operationId: input.operationId,
        status: 'success' as const,
        result,
        statement: {
          sourceStartUtf16: 0,
          sourceEndUtf16: text.length,
          prefixUtf16: SQLITE_EXPLAIN_PREFIX.length,
          explain: { mode: 'estimate' as const, options: [] }
        }
      };
    }
  };
}
