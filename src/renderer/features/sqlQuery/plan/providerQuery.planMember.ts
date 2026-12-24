/**
 * The plan of a SQL tab's results: the engine's
 * reader (`sqlPlanReaders.ts`), the Explain view's document of the plan, its badge, its raw answer
 * and the tab's plan history. `providerQuery.plan.ts` builds it as a member, one for the tab's life
 * from the first result of a plan's shape, so the history outlives a read between two plans.
 *
 * This module is the plan's chunk. It loads with the first result of a plan's shape, or the first
 * open of the Explain menu, together with MongoDB's Explain view controller, so the boot does not
 * read the plan models (`boot-critical-path.md`, "The plan and the chart load on first use").
 */
import { type CtrlApi, computed, defineController, type ReadSignal } from '@kontsedal/olas-core';
import type { PlanSource } from '@renderer/results/views/explainView/explainView.types';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions.types';
import { sqlPlanReaderOf } from '@renderer/workspace/providers/sql/sqlPlanReaders';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { createPlanHistory } from './providerQuery.planHistory';

/** MongoDB's Explain view, which draws the plan: it loads in this chunk too. */
export { explainViewController } from '@renderer/results/views/explainView/explainView.controller';

/**
 * The server's answer of a plan result as it came, for Copy raw: the one cell of a one-cell answer
 * (PostgreSQL's and ClickHouse's JSON), else the rows as tab-separated lines under the column names
 * (SQLite's steps).
 */
export function rawPlanText(result: SqlResult | null): string | undefined {
  const payload = tabularOf(result);
  if (!payload) return undefined;
  const text = (cell: unknown) =>
    cell === null || cell === undefined
      ? ''
      : typeof cell === 'string'
        ? cell
        : JSON.stringify(cell);
  if (payload.columns.length === 1 && payload.rows.length === 1) return text(payload.rows[0]?.[0]);
  return [
    payload.columns.map((column) => column.name).join('\t'),
    ...payload.rows.map((row) => row.map(text).join('\t'))
  ].join('\n');
}

export interface PlanMemberProps {
  result: ReadSignal<SqlResult | null>;
  tabId: string;
  placed: RunSubmissions['placed'];
  /** The tab's draft: its text names the tables of a plan this window did not run. */
  draft: ReadSignal<ProviderQueryTab | undefined> | undefined;
}

export const planMemberController = defineController((ctx, props: PlanMemberProps) => {
  /** The engine's plan reader, and the plan the result holds. */
  const reader = computed(() => sqlPlanReaderOf(props.result.value?.providerId));
  const plan = computed(() => reader.value?.read(props.result.value) ?? null);
  const document = computed(() => {
    const p = plan.value;
    return p !== null && reader.value ? reader.value.document(p) : null;
  });

  /**
   * The plan's raw answer, and its statement when this window ran it: the placement of the
   * result's own run holds the text it sent, after the Explain prefix.
   */
  const source = computed<PlanSource | undefined>(() => {
    const result = props.result.value;
    const raw = plan.value ? rawPlanText(result) : undefined;
    if (raw === undefined || !result) return undefined;
    const place = props.placed.value.get(props.tabId);
    const statement =
      place && place.operationId === result.operationId
        ? place.executedText.slice(place.prefixUtf16)
        : undefined;
    if (statement !== undefined) return { raw, statement };
    // A plan of another session or window: the draft's text of the revision the run read names
    // its tables, and only to tell which table a plan means.
    const draft = props.draft?.value;
    const same = draft !== undefined && draft.requestRevision === result.requestRevision;
    return same ? { raw, names: draft.request.text } : { raw };
  });

  /** The latest plan's badge, by its table when the statement says which. */
  const latestStats = computed(() => {
    const p = plan.value;
    const text = source.value?.statement ?? source.value?.names;
    return p !== null && reader.value ? reader.value.stats(p, text) : null;
  });

  // The tab's plans; each keeps its badge and its run time for the header.
  const history = createPlanHistory(ctx, {
    result: props.result,
    document,
    source,
    stats: latestStats
  });

  return {
    plan,
    document,
    source,
    history,
    /** The run time of the shown plan: an older plan's, while the view shows one. */
    shownTimeMs: computed(() => history.older.value?.timeMs),
    /** The badge of the shown plan: an older plan's, while the view shows one. */
    stats: computed(() => {
      const older = history.older.value;
      return older ? older.stats : latestStats.value;
    })
  };
});

export type PlanMemberApi = CtrlApi<typeof planMemberController>;
