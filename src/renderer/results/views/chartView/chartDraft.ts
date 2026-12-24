/**
 * The chart editor's draft as pure functions over one `ChartConfig`, which may hold empty slots
 * while editing. Per-type rules read `@shared/chart/chartKinds`, so a new kind needs only an entry there.
 */

import type { ChartSeriesType } from '@shared/chart/chartConfig';
import { type FieldReason, type FieldSlot, rankFields } from '@shared/chart/chartFieldRank';
import {
  type ChartKind,
  type ChartOptionKey,
  type ChartXRole,
  chartKindOf,
  optionApplies
} from '@shared/chart/chartKinds';
import type { FieldProfile, ResultProfile } from '@shared/chart/chartProfile';
import type { ProfileWarning } from '@shared/chart/chartRecommend';
import { fieldIntervalFor, HOUR_MS } from '@shared/chart/chartRecommendContext';
import type { ChartAggregation, ChartConfig, ChartType, DateInterval } from '@shared/types';
import { fieldMetadataOf } from './chartFields';
import { fieldFactWords, isRowCount } from './chartWords';
import { getYFields } from './types';

/** The value picker's choice that draws the row count rather than a field. */
export const ROW_COUNT = '#rows';

/** The draft of a chart with nothing picked. */
export const EMPTY_DRAFT: ChartConfig = {
  chartType: 'bar',
  xAxisField: '',
  yAxisFields: [''],
  aggregation: 'sum'
};

/** Whether an option of the registry applies to the draft's type. */
export const applies = (draft: Pick<ChartConfig, 'chartType'>, option: ChartOptionKey): boolean =>
  optionApplies(draft.chartType, option);

/** The Stacked box shows on a line only while it is stacked, so it can be turned off. */
export const stackedShown = (draft: Pick<ChartConfig, 'chartType' | 'stacked'>): boolean =>
  applies(draft, 'stacked') && (draft.chartType !== 'line' || draft.stacked === true);

/** The type draws value fields; a histogram draws the values of its X field and has none. */
export const takesValues = (type: ChartType): boolean => chartKindOf(type).values.max > 0;

/** A second value axis needs two values to put one on each side. */
export const dualAxisApplies = (type: ChartType, valueCount: number): boolean =>
  valueCount >= 2 && optionApplies(type, 'dualAxis');

/** Drawing a value as a line over the bars needs a second value to keep as bars. */
export const seriesTypesApply = (type: ChartType, valueCount: number): boolean =>
  valueCount >= 2 && optionApplies(type, 'seriesTypes');

/** Stacked is on, or the type stacks by itself. */
export const stacks = (draft: Pick<ChartConfig, 'chartType' | 'stacked'>): boolean =>
  optionApplies(draft.chartType, 'stacked')
    ? !!draft.stacked
    : optionApplies(draft.chartType, 'percent');

/** The "as shares of 100%" choice shows while the chart stacks and the type offers it. */
export const percentApplies = (draft: Pick<ChartConfig, 'chartType' | 'stacked'>): boolean =>
  optionApplies(draft.chartType, 'percent') && stacks(draft);

/** A heatmap of a date X can draw the weekday against the hour (`heatmapMode`). */
export const weekdayHour = (draft: Pick<ChartConfig, 'chartType' | 'heatmapMode'>): boolean =>
  draft.heatmapMode === 'weekday-hour' && optionApplies(draft.chartType, 'heatmapMode');

/** A horizontal bar draws its value labels unless the config says no (`buildChartOption`). */
export const labelsShown = (draft: ChartConfig): boolean =>
  draft.showLabels ?? draft.chartType === 'hbar';

/** A date, an epoch number, or a mixed field mostly dates; unreadable values are dropped. */
export const isDateField = (field: FieldProfile | undefined): boolean =>
  field !== undefined &&
  (field.epochUnit !== undefined || fieldMetadataOf(field, 1)?.type === 'date');

const fieldOf = (profile: ResultProfile, path: string): FieldProfile | undefined =>
  profile.fields.find((f) => f.path === path);

/** About 30 buckets, finer or none in a grouped result; none under an hour. */
export function intervalFor(profile: ResultProfile, path: string): DateInterval | undefined {
  const field = fieldOf(profile, path);
  if (!field?.dates) return 'day';
  const span = field.dates.max - field.dates.min;
  if (span < HOUR_MS) return undefined;
  return fieldIntervalFor(profile, field);
}

/** How a chart combines a field's values: as they are in a grouped result, else by its kind. */
export function aggregationFor(profile: ResultProfile, path: string): ChartAggregation {
  if (profile.preAggregated) return 'none';
  return fieldOf(profile, path)?.measureKind === 'rate' ? 'avg' : 'sum';
}

/** The role of a field fits the X of a kind. A field the profile does not know fits. */
const fitsX = (kind: ChartKind, field: FieldProfile | undefined): boolean =>
  !field || (kind.x.roles as readonly string[]).includes(field.role);

/** One field a picker offers, with its group and its short fact. */
export interface ChartFieldOption {
  path: string;
  group: string;
  fact: string;
}

export const NOT_USEFUL = 'Not useful here';

const ROLE_GROUPS: Record<ChartXRole, string> = {
  time: 'Dates',
  dimension: 'Categories',
  measure: 'Numbers'
};

/** The group of a ranked field in a slot, or `NOT_USEFUL`. */
function groupOf(slot: FieldSlot, field: FieldProfile, score: number, reason: FieldReason) {
  if (slot === 'value') {
    return field.role === 'measure' && reason.code === 'measure' && score > 20
      ? 'Numbers'
      : NOT_USEFUL;
  }
  if (slot === 'split') return field.role === 'dimension' && score > 0 ? 'Categories' : NOT_USEFUL;
  const group = ROLE_GROUPS[field.role as ChartXRole];
  return group && score > 0 && field.distinctCount >= 2 ? group : NOT_USEFUL;
}

/** A picker's fields grouped by role, best roles first; "Not useful here" last, all selectable. */
export function fieldOptions(
  profile: ResultProfile,
  slot: FieldSlot,
  roles: readonly ChartXRole[] = []
): ChartFieldOption[] {
  const byPath = new Map(profile.fields.map((f) => [f.path, f]));
  const ranked = rankFields(profile, slot).map((r) => {
    const field = byPath.get(r.path) as FieldProfile;
    return {
      path: r.path,
      group: groupOf(slot, field, r.score, r.reason),
      fact: fieldFactWords(field, r.reason)
    };
  });
  const arrays = profile.fields
    .filter((f) => f.role === 'array')
    .map((f) => ({ path: f.path, group: NOT_USEFUL, fact: fieldFactWords(f, undefined) }));
  const present = new Set(ranked.map((o) => o.group));
  const order = [
    ...roles.map((role) => ROLE_GROUPS[role]).filter((g) => present.has(g)),
    ...ranked.map((o) => o.group).filter((g) => g !== NOT_USEFUL)
  ];
  return [...new Set([...order, NOT_USEFUL])].flatMap((group) =>
    [...ranked, ...arrays].filter((o) => o.group === group)
  );
}

/** A saved config as a draft: the Y fields in `yAxisFields` and at least one value slot. */
export function draftOf(config: ChartConfig): ChartConfig {
  const { presetId: _preset, yAxisField: _legacyY, ...rest } = config;
  const ys = getYFields(config);
  return { ...rest, yAxisFields: ys.length > 0 ? [...ys] : [''] };
}

const filled = (paths: readonly string[] | undefined): string[] =>
  (paths ?? []).filter((p) => p !== '');

/** Why the draft cannot be saved, or `null` when it can. The words name the slot to fill. */
export function invalidReason(draft: ChartConfig): string | null {
  const kind = chartKindOf(draft.chartType);
  if (kind.x.need === 'required' && !draft.xAxisField) {
    return kind.values.max === 0 ? 'Pick a field for the values' : 'Pick a field for X';
  }
  if (kind.values.min > 0 && filled(getYFields(draft)).length === 0) {
    return kind.x.need === 'required' ? 'Pick a value for Y' : 'Pick a value';
  }
  if (kind.yCategory && !weekdayHour(draft) && !draft.yCategoryField) {
    return 'Pick a field for the rows';
  }
  return null;
}

/**
 * The saved config: empty slots, `presetId`, legacy `yAxisField` and unused look options go; every
 * key the data reads stays, so an untouched save draws the same.
 */
export function savedConfigOf(draft: ChartConfig): ChartConfig {
  const {
    presetId: _preset,
    yAxisField: _legacyY,
    yAxisFields: _ys,
    groupByFields,
    dateAggregation,
    stacked,
    stackMode,
    dualAxis,
    seriesTypes,
    sortBy,
    dataLimit,
    showTrendLine,
    showLegend,
    showLabels,
    bins,
    yCategoryField,
    heatmapMode,
    title,
    ...rest
  } = draft;
  const kind = chartKindOf(draft.chartType);
  const has = (option: ChartOptionKey) => kind.options.includes(option);
  const ys = filled(getYFields(draft));
  const groups = filled(groupByFields);
  const byHour = weekdayHour(draft);
  const right = dualAxisApplies(draft.chartType, ys.length)
    ? (dualAxis?.rightAxisIndices ?? []).filter((i) => i < ys.length)
    : [];
  const lines = seriesTypesApply(draft.chartType, ys.length)
    ? (seriesTypes ?? []).slice(0, ys.length)
    : [];
  const trimmedTitle = title?.trim();
  return {
    ...rest,
    ...(kind.values.max > 0 && { yAxisFields: ys }),
    ...(groups.length > 0 && { groupByFields: groups }),
    ...(dateAggregation &&
      !byHour &&
      dateAggregation.field === draft.xAxisField && {
        dateAggregation: { ...dateAggregation }
      }),
    ...(stacked && has('stacked') && { stacked: true }),
    ...(stackMode === 'percent' && percentApplies(draft) && { stackMode }),
    ...(right.length > 0 && { dualAxis: { rightAxisIndices: right } }),
    ...(lines.includes('line') && { seriesTypes: lines }),
    ...(sortBy && { sortBy: { ...sortBy } }),
    ...(dataLimit !== undefined && dataLimit > 0 && { dataLimit }),
    ...(showTrendLine && has('trendLine') && { showTrendLine: true }),
    ...(showLegend !== undefined && has('legend') && { showLegend }),
    ...(showLabels !== undefined && has('labels') && { showLabels }),
    ...(bins !== undefined && has('bins') && { bins }),
    ...(yCategoryField && kind.yCategory && !byHour && { yCategoryField }),
    ...(byHour && { heatmapMode: 'weekday-hour' as const }),
    ...(trimmedTitle && { title: trimmedTitle })
  };
}

/** The options of a draft that each registry option keeps, by its keys. */
const OPTION_KEYS: Record<ChartOptionKey, readonly (keyof ChartConfig)[]> = {
  sort: ['sortBy'],
  limit: ['dataLimit'],
  stacked: ['stacked'],
  percent: ['stackMode'],
  dualAxis: ['dualAxis'],
  seriesTypes: ['seriesTypes'],
  legend: ['showLegend'],
  labels: ['showLabels'],
  trendLine: ['showTrendLine'],
  bins: ['bins'],
  heatmapMode: ['heatmapMode'],
  dateInterval: ['dateAggregation']
};

/** A chart type change keeps what fits the new kind and drops the rest, by the registry. */
export function withChartType(
  draft: ChartConfig,
  type: ChartType,
  profile: ResultProfile
): ChartConfig {
  const from = chartKindOf(draft.chartType);
  const to = chartKindOf(type);
  let next: ChartConfig = { ...draft, chartType: type };
  const values = filled(getYFields(draft));
  const rowCount = isRowCount(draft);

  if (to.values.max === 0) {
    // The values of the X are what the kind draws.
    const x = fitsX(to, fieldOf(profile, draft.xAxisField)) ? draft.xAxisField : '';
    const first = rowCount ? '' : (values[0] ?? '');
    next.xAxisField = x || (fitsX(to, fieldOf(profile, first)) ? first : '');
    next.yAxisFields = [''];
  } else if (from.values.max === 0) {
    next.yAxisFields = draft.xAxisField ? [draft.xAxisField] : [''];
    next.xAxisField = '';
    next.aggregation = to.aggregation ? aggregationFor(profile, draft.xAxisField) : 'none';
  } else {
    const field = fieldOf(profile, draft.xAxisField);
    if (draft.xAxisField && to.x.need === 'optional' && !fitsX(to, field)) next.xAxisField = '';
    if (to.x.need === 'none') next.xAxisField = '';
    if (rowCount && !to.rowCount) next.yAxisFields = [''];
    else if (rowCount) next.yAxisFields = [next.xAxisField];
    else next.yAxisFields = values.length > 0 ? values.slice(0, to.values.max) : [''];
  }

  // A split and the rows of a heatmap are the same field: a second category.
  const groups = filled(draft.groupByFields);
  if (!to.split) delete next.groupByFields;
  if (!to.yCategory) delete next.yCategoryField;
  if (to.yCategory && !draft.yCategoryField && groups[0]) next.yCategoryField = groups[0];
  if (to.split && from.yCategory && draft.yCategoryField && groups.length === 0) {
    next.groupByFields = [draft.yCategoryField];
  }

  // A type that stacked by itself hands its stack to a type with a Stacked box.
  const stackedBefore = stacks(draft);
  const optionKeys = Object.entries(OPTION_KEYS) as [ChartOptionKey, readonly string[]][];
  for (const [option, keys] of optionKeys) {
    if (to.options.includes(option)) continue;
    for (const key of keys) delete (next as unknown as Record<string, unknown>)[key];
  }
  if (stackedBefore && to.options.includes('stacked')) next.stacked = true;
  if (!next.xAxisField || next.dateAggregation?.field !== next.xAxisField) {
    delete next.dateAggregation;
  }
  next = withDateInterval(next, profile);
  return next;
}

/** A date X gets the interval of its span, where the kind takes one and the draft has none. */
function withDateInterval(draft: ChartConfig, profile: ResultProfile): ChartConfig {
  const x = draft.xAxisField;
  if (!x || draft.dateAggregation || weekdayHour(draft)) return draft;
  if (!applies(draft, 'dateInterval') || !isDateField(fieldOf(profile, x))) return draft;
  const interval = intervalFor(profile, x);
  return interval ? { ...draft, dateAggregation: { field: x, interval } } : draft;
}

/** A new X; a date X takes the kind's interval, the previous one or one for its span. */
export function withX(draft: ChartConfig, path: string, profile: ResultProfile): ChartConfig {
  const { dateAggregation, ...rest } = draft;
  const next: ChartConfig = { ...rest, xAxisField: path };
  if (isRowCount(draft)) next.yAxisFields = [path];
  const date = isDateField(fieldOf(profile, path));
  if (!date) delete next.heatmapMode;
  if (!date || !applies(draft, 'dateInterval') || weekdayHour(next)) return next;
  const interval = dateAggregation?.interval ?? intervalFor(profile, path);
  return interval ? { ...next, dateAggregation: { field: path, interval } } : next;
}

/** The interval of a date X, or `null` to chart each date as it is. Either ends the weekday mode. */
export function withInterval(draft: ChartConfig, interval: DateInterval | null): ChartConfig {
  const { dateAggregation: _old, heatmapMode: _mode, ...rest } = draft;
  return interval ? { ...rest, dateAggregation: { field: draft.xAxisField, interval } } : rest;
}

/** A heatmap of the weekday against the hour of its date X, in place of an interval and rows. */
export function withWeekdayHour(draft: ChartConfig): ChartConfig {
  const { dateAggregation: _interval, ...rest } = draft;
  return { ...rest, heatmapMode: 'weekday-hour' };
}

/**
 * A field or `ROW_COUNT`, which replaces every slot. A replacing field takes its kind's
 * aggregation.
 */
export function withValue(
  draft: ChartConfig,
  index: number,
  value: string,
  profile: ResultProfile
): ChartConfig {
  const kind = chartKindOf(draft.chartType);
  const { yAxisField: _legacy, dualAxis: _dual, seriesTypes: _types, ...rest } = draft;
  if (value === ROW_COUNT) {
    if (!kind.rowCount) return draft;
    return { ...rest, yAxisFields: [draft.xAxisField], aggregation: 'count' };
  }
  const ys = isRowCount(draft) ? [''] : [...getYFields(draft)];
  const fresh = isRowCount(draft) || filled(ys).length === 0;
  ys[Math.min(index, ys.length)] = value;
  return {
    ...rest,
    ...(draft.dualAxis && !isRowCount(draft) && { dualAxis: draft.dualAxis }),
    ...(draft.seriesTypes && !isRowCount(draft) && { seriesTypes: draft.seriesTypes }),
    yAxisFields: ys,
    aggregation: fresh && kind.aggregation ? aggregationFor(profile, value) : draft.aggregation
  };
}

/** One more value slot, empty, up to the kind's maximum. A row count is the one value. */
export function withValueAdded(draft: ChartConfig): ChartConfig {
  const ys = getYFields(draft);
  if (ys.length >= chartKindOf(draft.chartType).values.max || isRowCount(draft)) return draft;
  return { ...draft, yAxisFields: [...ys, ''] };
}

/** An index list with `index` removed and the indices after it moved down by one. */
const without = (indices: readonly number[], index: number): number[] =>
  indices.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i));

/** Axis and line choices move with the values after it. */
export function withValueRemoved(draft: ChartConfig, index: number): ChartConfig {
  const ys = getYFields(draft).filter((_, i) => i !== index);
  const { dualAxis, seriesTypes, yAxisField: _legacy, ...rest } = draft;
  const right = without(dualAxis?.rightAxisIndices ?? [], index);
  const types = (seriesTypes ?? []).filter((_, i) => i !== index);
  return {
    ...rest,
    yAxisFields: ys.length > 0 ? ys : [''],
    ...(right.length > 0 && { dualAxis: { rightAxisIndices: right } }),
    ...(types.includes('line') && { seriesTypes: types })
  };
}

export const withAggregation = (draft: ChartConfig, aggregation: ChartAggregation): ChartConfig =>
  isRowCount(draft) ? draft : { ...draft, aggregation };

/** One more split slot, empty, where the kind splits. */
export function withSplitAdded(draft: ChartConfig): ChartConfig {
  if (!chartKindOf(draft.chartType).split) return draft;
  return { ...draft, groupByFields: [...(draft.groupByFields ?? []), ''] };
}

export function withSplit(draft: ChartConfig, index: number, path: string): ChartConfig {
  const groups = [...(draft.groupByFields ?? [])];
  groups[Math.min(index, groups.length)] = path;
  return { ...draft, groupByFields: groups };
}

export function withSplitRemoved(draft: ChartConfig, index: number): ChartConfig {
  const { groupByFields, ...rest } = draft;
  const groups = (groupByFields ?? []).filter((_, i) => i !== index);
  return groups.length > 0 ? { ...rest, groupByFields: groups } : rest;
}

/** The rows of a heatmap: the field whose categories make its Y axis. */
export const withYCategory = (draft: ChartConfig, path: string): ChartConfig => ({
  ...draft,
  yCategoryField: path
});

/** `'none'` keeps the data's order; a type with no sort drops it. */
export function withSort(draft: ChartConfig, direction: 'asc' | 'desc' | 'none'): ChartConfig {
  const { sortBy, ...rest } = draft;
  if (direction === 'none' || !applies(draft, 'sort')) return rest;
  return { ...rest, sortBy: { field: sortBy?.field ?? 'value', direction } };
}

export function withSortField(draft: ChartConfig, field: string): ChartConfig {
  return { ...draft, sortBy: { field, direction: draft.sortBy?.direction ?? 'desc' } };
}

/** Top N, or 0 for all; a type with no limit drops it. */
export function withLimit(draft: ChartConfig, limit: number): ChartConfig {
  const { dataLimit: _old, ...rest } = draft;
  return limit > 0 && applies(draft, 'limit') ? { ...rest, dataLimit: limit } : rest;
}

/** Stacked on or off. Off ends the percent mode, which only a stack has. */
export function withStacked(draft: ChartConfig, on: boolean): ChartConfig {
  const { stackMode: _mode, ...rest } = draft;
  return on ? { ...draft, stacked: true } : { ...rest, stacked: false };
}

/** A stack as shares of 100%, or as values. */
export function withPercent(draft: ChartConfig, on: boolean): ChartConfig {
  const { stackMode: _mode, ...rest } = draft;
  return on ? { ...rest, stackMode: 'percent' } : rest;
}

/** A second value axis: on, it puts the last value on the right unless a choice exists. */
export function withDualAxis(draft: ChartConfig, on: boolean): ChartConfig {
  const { dualAxis, ...rest } = draft;
  if (!on) return rest;
  const count = filled(getYFields(draft)).length;
  const right = dualAxis?.rightAxisIndices.length ? dualAxis.rightAxisIndices : [count - 1];
  return { ...rest, dualAxis: { rightAxisIndices: right } };
}

export function withRightAxis(draft: ChartConfig, index: number, right: boolean): ChartConfig {
  const now = draft.dualAxis?.rightAxisIndices ?? [];
  const next = right
    ? [...new Set([...now, index])].sort((a, b) => a - b)
    : now.filter((i) => i !== index);
  const { dualAxis: _old, ...rest } = draft;
  return next.length > 0 ? { ...rest, dualAxis: { rightAxisIndices: next } } : rest;
}

/** The value in slot `index` drawn as a line over the bars, or as bars. */
export function withSeriesType(
  draft: ChartConfig,
  index: number,
  type: ChartSeriesType
): ChartConfig {
  const count = Math.max(getYFields(draft).length, index + 1);
  const types: ChartSeriesType[] = Array.from(
    { length: count },
    (_, i) => draft.seriesTypes?.[i] ?? 'bar'
  );
  types[index] = type;
  const { seriesTypes: _old, ...rest } = draft;
  return types.includes('line') ? { ...rest, seriesTypes: types } : rest;
}

/** The bins of a histogram: a number from 2 to 200, or `undefined` for the chart to choose. */
export function withBins(draft: ChartConfig, bins: number | undefined): ChartConfig {
  const { bins: _old, ...rest } = draft;
  if (bins === undefined || !Number.isFinite(bins)) return rest;
  return { ...rest, bins: Math.min(200, Math.max(2, Math.round(bins))) };
}

/** More categories than this make an X the chart cannot label (`chartRecommend.ts`). */
const MANY_CATEGORIES = 200;
/** A field empty in more than this share of rows leaves rows out. */
const MANY_NULLS = 0.2;

/**
 * Warnings for what the draft reads, with `recommendCharts`' codes; nothing the pickers already
 * say.
 */
export function draftWarnings(
  profile: ResultProfile,
  draft: ChartConfig,
  hasSuggestions: boolean
): ProfileWarning[] {
  const x = draft.xAxisField;
  const ys = isRowCount(draft) ? [] : filled(getYFields(draft));
  const read = new Set(
    [x, ...ys, ...filled(draft.groupByFields), draft.yCategoryField ?? ''].filter(Boolean)
  );
  const warnings: ProfileWarning[] = [];
  for (const f of profile.fields) {
    if (f.role === 'array' && !x && !hasSuggestions) {
      warnings.push({ code: 'array-field', facts: { field: f.path } });
    }
    if (!read.has(f.path)) continue;
    const categoryX =
      f.path === x &&
      applies(draft, 'limit') &&
      draft.dateAggregation?.field !== x &&
      !isDateField(f);
    if (categoryX && f.distinctCount > MANY_CATEGORIES && !draft.dataLimit) {
      warnings.push({
        code: 'high-cardinality',
        facts: { field: f.path, distinct: f.distinctCount }
      });
    }
    if (f.mixed) {
      const shares: Partial<Record<keyof FieldProfile['shares'], number>> = {};
      for (const [kind, share] of Object.entries(f.shares) as [
        keyof FieldProfile['shares'],
        number
      ][]) {
        if (kind !== 'null' && share > 0) shares[kind] = share;
      }
      warnings.push({ code: 'mixed-types', facts: { field: f.path, shares } });
    }
    if (f.nullShare > MANY_NULLS) {
      warnings.push({ code: 'many-nulls', facts: { field: f.path, share: f.nullShare } });
    }
  }
  return warnings;
}
