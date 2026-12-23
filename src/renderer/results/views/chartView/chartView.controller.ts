/**
 * The ChartView's controller, a pure state machine: no tRPC, no `deps`. The chart write and the
 * `chart-created` tip belong to the hub; `onConfigSave` arrives as a pushed command.
 *
 * - No saved chart: the editor shows, its draft the first suggestion, drawn at once and not saved.
 * - A saved chart shows alone; `onEdit` opens the editor on it, Cancel returns, Save replaces it.
 * - A re-run keeps a saved chart and an open editor. Leaving the Chart view disposes this
 *   controller and any unsaved draft.
 *
 * `data` and `chartConfig` are seeded from the construction props, so the first effect run is
 * correct, and also pushed by the bridge, so an MCP save reaches the effect.
 *
 * An external config change (an MCP `chart_set`) re-derives `localConfig` and closes the editor.
 * `isEditing` is user state, so the transition writes it, in an effect whose only tracked read is
 * `chartConfig`, with `prevChartConfig` a plain `let`. `onSave` does not touch `prevChartConfig`.
 *
 * The guard compares the config's value (`sameChartConfig`), not its reference:
 * `tabGetQuery.replace` stores the sidecar's read-back with no structural sharing, so every run
 * pushes a new object with the same value, and a reference check would close the editor and lose
 * its edits on every Run.
 */
import { type CtrlApi, computed, defineController, signal } from '@kontsedal/olas-core';
import type { ChartExactnessConfig } from '@shared/chart/chartExactness';
import { profileResult, type ResultProfile } from '@shared/chart/chartProfile';
import { recommendCharts } from '@shared/chart/chartRecommend';
import type { ChartConfig } from '@shared/types';
import { exactnessInputOf } from './chartData/chartData';
import { chartFieldKinds, chartFieldList, declaredChartColumnTypes } from './chartFields';
import { chartResultMarks, chartRounding } from './chartRoundingNote';
import { chartEditorController } from './components/chartEditor.controller';
import { keepEqualValue, sameChartConfig } from './helpers';

/**
 * One stable identity per editor state, so the collection reconciles to a no-op on every write
 * that does not change whether the editor shows.
 */
const NO_EDITOR: readonly 'editor'[] = [];
const ONE_EDITOR: readonly 'editor'[] = ['editor'];

export interface ChartViewControllerProps {
  data: unknown;
  chartConfig: ChartConfig | undefined;
}

export const chartViewController = defineController(
  (ctx, props: ChartViewControllerProps) => {
    const data = signal<unknown>(props.data);
    const chartConfig = signal<ChartConfig | undefined>(props.chartConfig);
    /** Command signal — the HUB owns `onConfigSave`; nullable. */
    const onConfigSaveCmd = signal<((config: ChartConfig) => void) | undefined>(undefined);

    const isEditing = signal(!props.chartConfig);
    const localConfig = signal<ChartConfig | undefined>(props.chartConfig);

    let prevChartConfig = props.chartConfig;
    ctx.effect(() => {
      // The ONLY tracked read in this effect: it must re-run when the HUB pushes a new config
      // and never when the editor's own writes below land.
      const cfg = chartConfig.value;
      if (cfg && !sameChartConfig(cfg, prevChartConfig)) {
        localConfig.set(cfg);
        isEditing.set(false);
      }
      prevChartConfig = cfg;
    });

    const dataArray = computed<Record<string, unknown>[]>(() => {
      const d = data.value;
      if (Array.isArray(d)) return d;
      if (d && typeof d === 'object') return [d] as Record<string, unknown>[];
      return [];
    });
    /**
     * The result profile: one pass over the rows per result. A SQL result's
     * documents carry their declared column types, so the profile does not sniff those fields.
     */
    const profile = computed<ResultProfile>(() => {
      const rows = dataArray.value;
      const columnTypes = declaredChartColumnTypes(rows);
      return profileResult(rows, {
        ...(columnTypes && { columnTypes }),
        marks: chartResultMarks(rows)
      });
    });
    /** The fields of the result, in its column order. */
    const fields = computed(() => chartFieldList(profile.value));
    /** The fields the chart reads as epoch dates or as numbers from text. */
    const fieldKinds = computed(() => chartFieldKinds(fields.value));
    const suggestions = computed(() => recommendCharts(profile.value));
    /** Up to five charts for the result, best first. The editor draws the first one at once. */
    const recommendations = computed(() => suggestions.value.recommendations);
    /** The facts about the fields the suggestions read, such as an epoch date or many nulls. */
    const warnings = computed(() => suggestions.value.warnings);
    /**
     * What the saved chart rounds: the display names the fields on
     * one line and shows the note on request. `null` when every value is exact.
     */
    // The fields the rounding rule reads, kept while their value stays the same: a saved title
    // or legend does not scan the rows again.
    const keepExactness = keepEqualValue<ChartExactnessConfig | null>();
    const exactnessInput = computed(() => {
      const config = localConfig.value;
      return keepExactness(config ? exactnessInputOf(config) : null);
    });
    const rounding = computed(() => {
      const config = exactnessInput.value;
      return config ? chartRounding(dataArray.value, config, fieldKinds.value) : null;
    });
    const roundingNote = computed(() => rounding.value?.note ?? null);

    const onSave = (config: ChartConfig): void => {
      localConfig.set(config);
      isEditing.set(false);
      onConfigSaveCmd.peek()?.(config);
    };

    const onEdit = (): void => isEditing.set(true);

    // `onCancel` exists only when a saved chart does; the closure identity re-mints whenever
    // `localConfig` moves.
    const onCancel = computed<(() => void) | undefined>(() =>
      localConfig.value ? () => isEditing.set(false) : undefined
    );

    /** The responsive gauge, pushed by the bridge. The editor draws its chart with it. */
    const isSmall = signal(false);

    /**
     * The editor, a 0-or-1 collection that exists while the editor is open or no chart is saved. It
     * does not read `dataArray`, so it outlives the view's "No data to chart" state: the draft is
     * the editor's signals, and a re-run that matches nothing must not lose it.
     */
    const editorMembers = computed<readonly 'editor'[]>(() =>
      isEditing.value || !localConfig.value ? ONE_EDITOR : NO_EDITOR
    );

    const editor = ctx.collection({
      source: editorMembers,
      keyOf: (key: 'editor') => key,
      factory: () => {
        const saved = localConfig.peek();
        return {
          controller: chartEditorController,
          props: {
            rows: dataArray,
            profile,
            fieldKinds,
            recommendations,
            isSmall,
            initialConfig: saved,
            save: onSave,
            cancel: saved ? () => isEditing.set(false) : undefined
          }
        };
      }
    });

    return {
      // Pushed-input setters (bridge writes these).
      setData: (v: unknown) => data.set(v),
      /** The responsive gauge — the editor draws its chart with it. */
      setIsSmall: (v: boolean) => isSmall.set(v),
      /** The editor child, when it shows. The bridge projects it and the view renders it. */
      editor,
      setChartConfig: (v: ChartConfig | undefined) => chartConfig.set(v),
      setOnConfigSave: (fn: ((config: ChartConfig) => void) | undefined) => onConfigSaveCmd.set(fn),

      // State / computeds the view reads (via the bridge's `use()`).
      isEditing,
      localConfig,
      dataArray,
      profile,
      fields,
      fieldKinds,
      recommendations,
      warnings,
      rounding,
      roundingNote,
      onCancel,

      // Commands.
      onSave,
      onEdit
    };
  },
  { name: 'chartView' }
);

export type ChartViewApi = CtrlApi<typeof chartViewController>;
