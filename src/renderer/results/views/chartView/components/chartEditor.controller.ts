/**
 * The chart editor: one draft `ChartConfig`, changed through the pure changes of `chartDraft.ts`.
 * `chartView.controller.ts` owns it as a 0-or-1 member and hands it the result's signals.
 *
 * Over a saved chart the draft is that chart; on a fresh result it is the first suggestion, drawn
 * at once and saved only by Save chart. The effect tracks `recommendations` alone: an untouched
 * fresh draft follows a re-run's first suggestion, while a touched draft or a saved chart's draft
 * stays. `appliedIndex` is derived. A suggestion that replaces the user's own draft keeps it for
 * one Undo. The chart's option reads the theme inside its `computed`, so a theme switch redraws it.
 */
import {
  type CtrlApi,
  computed,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import type { ChartSeriesType } from '@shared/chart/chartConfig';
import type { ChartExactnessConfig } from '@shared/chart/chartExactness';
import { chartKindOf } from '@shared/chart/chartKinds';
import type { ResultProfile } from '@shared/chart/chartProfile';
import type { Recommendation } from '@shared/chart/chartRecommend';
import type { ChartAggregation, ChartConfig, ChartType, DateInterval } from '@shared/types';
import {
  buildChartData,
  type ChartDataInput,
  type ChartLookInput,
  chartOptionInputOf,
  dataInputOf,
  exactnessInputOf,
  lookInputOf
} from '../chartData/chartData';
import {
  draftOf,
  draftWarnings,
  EMPTY_DRAFT,
  fieldOptions,
  invalidReason,
  isDateField,
  savedConfigOf,
  withAggregation,
  withBins,
  withChartType,
  withDualAxis,
  withInterval,
  withLimit,
  withPercent,
  withRightAxis,
  withSeriesType,
  withSort,
  withSortField,
  withSplit,
  withSplitAdded,
  withSplitRemoved,
  withStacked,
  withValue,
  withValueAdded,
  withValueRemoved,
  withWeekdayHour,
  withX,
  withYCategory
} from '../chartDraft';
import { buildChartOption } from '../chartOption/buildChartOption';
import { getChartTheme } from '../chartOption/chartTheme';
import { chartRounding } from '../chartRoundingNote';
import { isRowCount } from '../chartWords';
import { keepEqualValue, sameChartConfig } from '../helpers';
import type { AggregatedChartData, ChartFieldKinds } from '../types';

export interface ChartEditorControllerProps {
  rows: ReadSignal<Record<string, unknown>[]>;
  profile: ReadSignal<ResultProfile>;
  fieldKinds: ReadSignal<ChartFieldKinds>;
  recommendations: ReadSignal<Recommendation[]>;
  isSmall: ReadSignal<boolean>;
  /** The saved chart the editor opens over; `undefined` on a fresh result. */
  initialConfig: ChartConfig | undefined;
  /** Save the chart: the chart view stores it and closes the editor. */
  save: (config: ChartConfig) => void;
  /** Return to the saved chart; `undefined` when there is none. */
  cancel: (() => void) | undefined;
}

/** What the chart area draws: the chart, a chart that failed to build, or nothing yet. */
export type ChartEditorChart =
  | { ok: true; data: AggregatedChartData; option: ReturnType<typeof buildChartOption> }
  | { ok: false }
  | null;

/** The index of the suggestion the draft makes, or `null`. */
function suggestionIndex(recommendations: readonly Recommendation[], draft: ChartConfig) {
  const saved = savedConfigOf(draft);
  const index = recommendations.findIndex((r) =>
    sameChartConfig(savedConfigOf(draftOf(r.config)), saved)
  );
  return index === -1 ? null : index;
}

const isEmptyDraft = (draft: ChartConfig): boolean =>
  !draft.xAxisField && invalidReason({ ...draft, xAxisField: 'x' }) !== null;

export const chartEditorController = defineController(
  (ctx, props: ChartEditorControllerProps) => {
    const { rows, profile, fieldKinds, recommendations, isSmall } = props;
    const saved = props.initialConfig;
    const first = recommendations.peek()[0];

    const draft = signal<ChartConfig>(
      saved ? draftOf(saved) : first ? draftOf(first.config) : EMPTY_DRAFT
    );
    /** The user changed the draft, or picked a suggestion. A re-run keeps a touched draft. */
    const touched = signal(false);
    /** The draft a suggestion replaced, for one Undo. */
    const undoDraft = signal<ChartConfig | null>(null);
    /** "More options" is open. It stays as the user left it while the editor is open. */
    const optionsOpen = signal(false);
    /**
     * The narrow editor shows its strip, not the one line that says the chart in words. A
     * suggestion closes it; an incomplete draft shows it whatever this says (`stripShown`).
     */
    const stripOpen = signal(false);
    const keepData = keepEqualValue<ChartDataInput>();
    const keepLook = keepEqualValue<ChartLookInput>();
    const keepExactness = keepEqualValue<ChartExactnessConfig>();
    /** The chart area's width in pixels, pushed by the bridge: a single number fits its figure. */
    const chartWidth = signal(0);

    // A re-run: a fresh, untouched draft takes the new first suggestion
    let prevRecommendations = recommendations.peek();
    ctx.effect(() => {
      const next = recommendations.value; // the ONLY tracked read
      if (next === prevRecommendations) return;
      prevRecommendations = next;
      if (saved || touched.peek()) return;
      const best = next[0];
      draft.set(best ? draftOf(best.config) : EMPTY_DRAFT);
    });

    const config = computed(() => savedConfigOf(draft.value));
    const invalid = computed(() => invalidReason(draft.value));
    const appliedIndex = computed(() => suggestionIndex(recommendations.value, draft.value));
    const rowCount = computed(() => isRowCount(draft.value));
    const isDateX = computed(() =>
      isDateField(profile.value.fields.find((f) => f.path === draft.value.xAxisField))
    );
    /** The kind of the draft's type: its slots and options (`@shared/chart/chartKinds`). */
    const kind = computed(() => chartKindOf(draft.value.chartType));
    /**
     * The X picker's fields, the kind's X roles first. A kind that draws the values of its X (a
     * histogram) ranks them as values.
     */
    const xOptions = computed(() =>
      kind.value.values.max === 0
        ? fieldOptions(profile.value, 'value')
        : fieldOptions(profile.value, 'x', kind.value.x.roles)
    );
    const valueOptions = computed(() => fieldOptions(profile.value, 'value'));
    const splitOptions = computed(() => fieldOptions(profile.value, 'split'));
    /** The fields for the rows of a heatmap: categories first, as an X of categories. */
    const yCategoryOptions = computed(() =>
      fieldOptions(profile.value, 'x', ['dimension', 'time'])
    );
    /** The narrow editor shows its strip while the user opened it or the draft is incomplete. */
    const stripShown = computed(() => stripOpen.value || invalid.value !== null);
    const warnings = computed(() =>
      draftWarnings(profile.value, draft.value, recommendations.value.length > 0)
    );
    /** The draft differs from the saved chart; on a fresh result there is no saved chart. */
    const unsaved = computed(
      () => !saved || !sameChartConfig(config.value, savedConfigOf(draftOf(saved)))
    );
    // Each step reads its own part of the config, kept while its value stays the same: a title,
    // a legend or a width draws the chart again from the data it has, and a box plot of 500,000
    // rows is not sorted again for each key typed.
    const dataInput = computed(() => keepData(dataInputOf(config.value)));
    const lookInput = computed(() => keepLook(lookInputOf(config.value)));
    const exactnessInput = computed(() => keepExactness(exactnessInputOf(config.value)));
    const rounding = computed(() =>
      invalid.value === null
        ? chartRounding(rows.value, exactnessInput.value, fieldKinds.value)
        : null
    );
    const chartData = computed<{ ok: true; data: AggregatedChartData } | { ok: false } | null>(
      () => {
        if (invalid.value !== null) return null;
        try {
          return { ok: true, data: buildChartData(rows.value, dataInput.value, fieldKinds.value) };
        } catch {
          return { ok: false };
        }
      }
    );
    const chart = computed<ChartEditorChart>(() => {
      const built = chartData.value;
      if (built === null || !built.ok) return built;
      const { data } = built;
      try {
        const theme = getChartTheme(ctx.deps.theme.current());
        // The title shows in the saved chart's header, not on its chart: the editor draws the
        // chart as the saved one shows it. The saved image carries the title.
        // Only a single number reads the width, so no other chart is built again on a resize.
        const width = data.kpis ? chartWidth.value : 0;
        const option = buildChartOption(
          chartOptionInputOf({ ...lookInput.value, title: undefined }, data, theme, {
            isSmall: isSmall.value,
            ...(width > 0 && { width })
          })
        );
        return { ok: true, data, option };
      } catch {
        return { ok: false };
      }
    });

    const change = (next: ChartConfig): void => {
      draft.set(next);
      touched.set(true);
      undoDraft.set(null);
    };
    const edit = (fn: (d: ChartConfig) => ChartConfig) => change(fn(draft.peek()));

    const applySuggestion = (index: number): void => {
      const recommendation = recommendations.peek()[index];
      if (!recommendation) return;
      const before = draft.peek();
      const own = appliedIndex.peek() === null && !isEmptyDraft(before);
      draft.set(draftOf(recommendation.config));
      touched.set(true);
      undoDraft.set(own ? before : null);
      stripOpen.set(false);
    };

    const undo = (): void => {
      const before = undoDraft.peek();
      if (!before) return;
      draft.set(before);
      undoDraft.set(null);
    };

    const onSave = (): void => {
      if (invalidReason(draft.peek()) !== null) return;
      props.save(config.peek());
    };

    return {
      // State the view reads.
      draft,
      config,
      invalid,
      appliedIndex,
      rowCount,
      isDateX,
      xOptions,
      valueOptions,
      splitOptions,
      warnings,
      unsaved,
      rounding,
      chart,
      kind,
      yCategoryOptions,
      stripShown,
      optionsOpen,
      undoAvailable: computed(() => undoDraft.value !== null),
      recommendations,
      hasSavedChart: saved !== undefined,

      // The draft's changes.
      applySuggestion,
      undo,
      setChartType: (type: ChartType) => edit((d) => withChartType(d, type, profile.peek())),
      setX: (path: string) => edit((d) => withX(d, path, profile.peek())),
      setInterval: (interval: DateInterval | null) => edit((d) => withInterval(d, interval)),
      setValue: (index: number, value: string) =>
        edit((d) => withValue(d, index, value, profile.peek())),
      addValue: () => edit(withValueAdded),
      removeValue: (index: number) => edit((d) => withValueRemoved(d, index)),
      setAggregation: (aggregation: ChartAggregation) =>
        edit((d) => withAggregation(d, aggregation)),
      addSplit: () => edit(withSplitAdded),
      setSplit: (index: number, path: string) => edit((d) => withSplit(d, index, path)),
      removeSplit: (index: number) => edit((d) => withSplitRemoved(d, index)),
      setSort: (direction: 'asc' | 'desc' | 'none') => edit((d) => withSort(d, direction)),
      setSortField: (field: string) => edit((d) => withSortField(d, field)),
      setLimit: (limit: number) => edit((d) => withLimit(d, limit)),
      setStacked: (on: boolean) => edit((d) => withStacked(d, on)),
      setPercent: (on: boolean) => edit((d) => withPercent(d, on)),
      setSeriesType: (index: number, type: ChartSeriesType) =>
        edit((d) => withSeriesType(d, index, type)),
      setBins: (bins: number | undefined) => edit((d) => withBins(d, bins)),
      setYCategory: (path: string) => edit((d) => withYCategory(d, path)),
      setWeekdayHour: () => edit(withWeekdayHour),
      setDualAxis: (on: boolean) => edit((d) => withDualAxis(d, on)),
      setRightAxis: (index: number, right: boolean) => edit((d) => withRightAxis(d, index, right)),
      setShowLegend: (on: boolean) => edit((d) => ({ ...d, showLegend: on })),
      setShowLabels: (on: boolean) => edit((d) => ({ ...d, showLabels: on })),
      setShowTrendLine: (on: boolean) => edit((d) => ({ ...d, showTrendLine: on })),
      setTitle: (title: string) => edit((d) => ({ ...d, title })),
      setOptionsOpen: (open: boolean) => optionsOpen.set(open),
      setStripOpen: (open: boolean) => stripOpen.set(open),
      setChartWidth: (width: number) => chartWidth.set(width),

      // Actions.
      onSave,
      onCancel: props.cancel
    };
  },
  { name: 'chartEditor' }
);

export type ChartEditorApi = CtrlApi<typeof chartEditorController>;
