/**
 * The chart of a PostgreSQL draft: MongoDB's chart view over the loaded rows as documents
 * (`sqlChartDocuments`), a member only while the view is Chart, its configuration saved in the
 * draft's view state (`providerTabs.updateView`). A Redis console's chart uses the same model with
 * its own view, configuration, save and documents. SQL documents carry column types, so the profile
 * does not sniff them; Redis replies do not. The chart logic loads with the first Chart view
 * (`chartView.load.ts`); until then the view shows its empty fallback.
 */
import { type Ctx, computed, type ReadSignal } from '@kontsedal/olas-core';
import { loadWhen } from '@renderer/platform/lazyModule';
import { chartViewParts } from '@renderer/results/views/chartView/chartView.load';
import type { ProviderQueryTab, ProviderResultView } from '@shared/providers/providerTab';
import { sqlChartColumnTypes, sqlChartDocuments } from '@shared/providers/sql/sqlChart';
import type { TabularSource } from '@shared/providers/sql/sqlResult';
import type { ChartConfig } from '@shared/types';

/** The words of a failed load of the chart's chunk. */
export const CHART_LOAD_FAILED = 'The chart did not load';

export interface ChartInputs {
  /**
   * The rows the chart draws: a read or a RETURNING write with rows, or a payload with no
   * SQL result.
   */
  result: ReadSignal<TabularSource | null>;
  /** The chart view shows. */
  active: ReadSignal<boolean>;
  /** The stored configuration. */
  config: ReadSignal<ChartConfig | undefined>;
  /** Save the configuration the wizard made; the tip and the error toast stay here. */
  persist(chart: ChartConfig): Promise<unknown>;
  /**
   * The documents of the rows; SQL's when absent. SQL's documents carry the declared column
   * types, and other documents carry none, so the chart's profile reads their values.
   */
  documents?: (table: TabularSource) => Record<string, unknown>[];
}

/**
 * A SQL draft's chart inputs: the view it shows and its record's chart, saved through
 * `providerTabs`. The chart is active while the shown view is Chart, so a stored Chart that the
 * Interface settings hide keeps no member.
 */
export function draftChartInputs(
  ctx: Ctx,
  tabId: string,
  record: ReadSignal<ProviderQueryTab | undefined>,
  shownView: ReadSignal<ProviderResultView>
): Omit<ChartInputs, 'result'> {
  return {
    active: computed(() => shownView.value === 'chart'),
    config: computed(() => record.value?.chart),
    persist: (chart) => ctx.deps.trpc.providerTabs.updateView.mutate({ tabId, patch: { chart } })
  };
}

export function createProviderChart(ctx: Ctx, inputs: ChartInputs) {
  const toDocuments = inputs.documents ?? sqlChartDocuments;
  const toColumnTypes = inputs.documents ? undefined : sqlChartColumnTypes;
  /** The chart's chunk, loaded while the chart view shows. */
  const parts = loadWhen(ctx, chartViewParts, {
    when: () => inputs.active.value,
    onError: (error) =>
      ctx.deps.toast.error(CHART_LOAD_FAILED, {
        detail: error instanceof Error ? error.message : String(error)
      })
  });

  /** One document per loaded row, made again only for a new result. */
  const documents = computed<Record<string, unknown>[]>(() => {
    const result = inputs.result.value;
    const loaded = parts.value;
    if (!result || !loaded) return [];
    const docs = toDocuments(result);
    loaded.markSqlChartDocuments(docs);
    if (toColumnTypes) loaded.declareChartColumnTypes(docs, toColumnTypes(result));
    return docs;
  });
  const config = computed<ChartConfig | undefined>(() => inputs.config.value);

  const view = ctx.collection({
    source: computed(() => {
      const loaded = parts.value;
      return inputs.active.value && loaded ? [loaded] : [];
    }),
    keyOf: (): 'chart' => 'chart',
    factory: (loaded) => ({
      controller: loaded.chartViewController,
      props: { data: documents.peek(), chartConfig: config.peek() }
    })
  });

  /** Save the configuration the wizard made, then show the tip MongoDB shows. */
  function saveConfig(chart: ChartConfig): void {
    void inputs
      .persist(chart)
      .then(() => ctx.deps.tips.show('chart-created'))
      .catch((error: unknown) =>
        ctx.deps.toast.error('Could not save the chart', {
          detail: error instanceof Error ? error.message : String(error)
        })
      );
  }

  return { view, documents, config, saveConfig };
}

export type ProviderChart = ReturnType<typeof createProviderChart>;
