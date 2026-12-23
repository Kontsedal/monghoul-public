/**
 * What a Redis console shows of its stored result: the outcome, the view it offers and the one on
 * show, the Raw text, the Tree's document, and a flat reply's grid, chart and export.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { createProviderChart } from '@renderer/features/sqlQuery/resultArea/providerQuery.chart';
import { visibleResultViews } from '@renderer/featureVisibility/featureRegistry';
import { exportResultDropdownController } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type { RedisConsoleLane } from '@renderer/workspace/providers/redis/redisConsoleLane';
import { redisChartDocuments } from '@shared/providers/redis/redisChart';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { RedisConsoleResultView, RedisTab } from '@shared/providers/redis/redisTab';
import type { TabularPayload } from '@shared/providers/tabular';
import { replyDocumentOf } from '../redisReplyDocument';
import { createRedisTable } from '../redisTable';
import { replyRawText, shownView, supportedViews } from './redisConsole.reply';
import { isPreviousResult, type RedisOutcome, redisOutcome } from './redisConsole.result';

export function createConsoleResultViews(
  ctx: Ctx,
  inputs: {
    tabId: string;
    record: ReadSignal<RedisTab | undefined>;
    /** The lane's save of the tab's text. */
    saveStatus: ReturnType<RedisConsoleLane['status']>;
  }
) {
  const { tabId, record, saveStatus } = inputs;
  const outcome = computed<RedisOutcome>(() =>
    redisOutcome(record.value?.result, record.value?.database ?? '')
  );
  const shownResult = computed<RedisResult | undefined>(() => {
    const o = outcome.value;
    return 'result' in o ? o.result : undefined;
  });
  const previous = computed(() => {
    const result = shownResult.value;
    const revision = record.value?.console?.requestRevision;
    if (!result || revision === undefined) return false;
    // A save in flight, failed or met another window's text: the editor no longer matches.
    return isPreviousResult(result, revision, saveStatus.value !== 'idle');
  });
  /** The view the user picked in this window; the stored one until then. */
  const pickedView = signal<RedisConsoleResultView | undefined>(undefined);
  // The views the Interface settings leave on, as on a MongoDB or SQL result.
  const views = computed<RedisConsoleResultView[]>(() => {
    const result = shownResult.value;
    if (!result) return [];
    const all = supportedViews(result);
    const fallback = all.includes('table') ? 'table' : (all[0] ?? 'raw');
    return visibleResultViews(all, (id) => ctx.deps.features.isVisible(id), fallback);
  });
  const view = computed<RedisConsoleResultView>(() => {
    const result = shownResult.value;
    if (!result) return 'raw';
    const shown = shownView(result, pickedView.value ?? record.value?.console?.resultView);
    return views.value.includes(shown) ? shown : (views.value[0] ?? shown);
  });
  function setView(next: RedisConsoleResultView): void {
    pickedView.set(next);
    void ctx.deps.trpc.redisTabs.updateConsoleView
      .mutate({ tabId, patch: { resultView: next } })
      .catch(() => {});
  }
  /** The Raw view's text, made once a result: an 8 MiB reply is about 16 MB of text. */
  const rawText = computed(() => {
    const o = outcome.value;
    return o.kind === 'success' && o.result.reply ? replyRawText(o.result.reply) : '';
  });
  /** The Tree view's document, made once a result. */
  const tree = computed<unknown>(() => {
    const o = outcome.value;
    return o.kind === 'success' && o.result.reply ? replyDocumentOf(o.result.reply) : null;
  });
  /** The grid of a flat reply; its widths, sort and page are this window's. */
  const table = createRedisTable(ctx, {
    tabId,
    payload: computed(() => {
      const o = outcome.value;
      return o.kind === 'success' ? (o.result.table ?? null) : null;
    }),
    resultKey: computed(() => {
      const o = outcome.value;
      return o.kind === 'success' && o.result.table ? o.result.operationId : null;
    })
  });
  /**
   * The chart of a flat reply's table: numeric text reads as
   * numbers, and the configuration saves on the console, so it applies to the next reply.
   */
  const chart = createProviderChart(ctx, {
    result: table.payload,
    active: computed(() => view.value === 'chart'),
    config: computed(() => record.value?.console?.chart),
    persist: (config) =>
      ctx.deps.trpc.redisTabs.updateConsoleView.mutate({ tabId, patch: { chart: config } }),
    documents: (rows) => redisChartDocuments(rows as TabularPayload)
  });
  /** The header's Export menu: the sidecar writes the stored reply. */
  const exportDropdown = ctx.child(exportResultDropdownController, undefined);
  /** When the run on the tab started, for the elapsed seconds. */
  const startedAt = computed(() => record.value?.execution?.startedAt);
  return {
    outcome,
    previous,
    view,
    views,
    setView,
    rawText,
    tree,
    table,
    chart,
    exportDropdown,
    startedAt
  };
}
