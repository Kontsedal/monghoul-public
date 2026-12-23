/**
 * The Logs modal's counts and the option labels they feed. One `activityCounts` read gives the
 * filter's total and the rows of each state, category and origin, each counted under the filter
 * less its own field, so "Error (3)" says what that option would list. A zero stays visible, and
 * the chosen option is never dropped. The Type control counts per category.
 *
 * A pick of connection or catalog work, or the Automatic source, lists flat (`mode: 'all'`),
 * because such rows are often children, so in a nested list those counts come from a second, flat
 * read. The count line's "N failed" reads the Error rows of the list's own filter. A sibling module
 * (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery } from '@kontsedal/olas-core';
import {
  type ActivityFacetCounts,
  type ActivityFilter,
  activityCountsQuery
} from '@renderer/data/queries/operationLogs';
import type { ChoiceOption } from '@renderer/platform/viewTypes';
import {
  CATEGORY_LABELS,
  DISPLAY_STATES,
  SOURCE_OPTIONS,
  STATE_LABEL,
  TYPE_LABELS
} from '../logsModal.helpers';
import type { LogsSourceFilter } from '../logsModal.types';
import { type LogView, viewCategories } from './logsModal.views';

/** The categories whose pick lists flat (`viewFilter`). */
const FLAT_CATEGORIES = ['connection', 'catalog'];

/**
 * The list's counts with the groups whose pick lists flat taken from the flat read: the
 * connection and catalog categories and the `system` origin.
 */
export function pickCounts(
  counts: ActivityFacetCounts | undefined,
  flat: ActivityFacetCounts | undefined
): ActivityFacetCounts | undefined {
  if (!counts || !flat) return counts;
  const categories = { ...counts.categories };
  for (const category of FLAT_CATEGORIES) categories[category] = flat.categories[category] ?? 0;
  return {
    ...counts,
    categories,
    origins: { ...counts.origins, system: flat.origins['system'] ?? 0 }
  };
}

function withCount(label: string, count: number | undefined): string {
  return count === undefined ? label : `${label} (${count.toLocaleString()})`;
}

/** The Type options of a view: each category's entry, then its actions, with category counts. */
export function typeOptions(
  view: LogView,
  counts: ActivityFacetCounts | undefined
): ChoiceOption[] {
  const options: ChoiceOption[] = [{ value: 'all', label: 'All Types' }];
  for (const category of viewCategories(view)) {
    const actions = Object.entries(TYPE_LABELS).filter(([key]) => key.startsWith(`${category}.`));
    const count = counts ? (counts.categories[category] ?? 0) : undefined;
    const categoryLabel = CATEGORY_LABELS[category];
    if (categoryLabel) {
      options.push({ value: category, label: withCount(categoryLabel, count) });
      for (const [value, label] of actions) options.push({ value, label });
    } else {
      // One action: its entry is the category, so it carries the count.
      for (const [value, label] of actions) options.push({ value, label: withCount(label, count) });
    }
  }
  return options;
}

/** The Status options, each with its count. `running` counts the queued rows too. */
export function statusOptions(counts: ActivityFacetCounts | undefined): ChoiceOption[] {
  return [
    { value: 'all', label: 'All Status' },
    ...DISPLAY_STATES.map((value) => {
      const count = counts
        ? value === 'running'
          ? (counts.states['running'] ?? 0) + (counts.states['queued'] ?? 0)
          : (counts.states[value] ?? 0)
        : undefined;
      return { value, label: withCount(STATE_LABEL[value], count) };
    })
  ];
}

export function sourceOptions(counts: ActivityFacetCounts | undefined): ChoiceOption[] {
  return SOURCE_OPTIONS.map((option) =>
    option.value === 'all' || !counts
      ? option
      : { ...option, label: withCount(option.label, counts.origins[option.value] ?? 0) }
  );
}

export interface LogsCountsCollaborators {
  activityFilter: ReadSignal<ActivityFilter>;
  view: ReadSignal<LogView>;
  sourceFilter: ReadSignal<LogsSourceFilter>;
  hasAiActivity: ReadSignal<boolean>;
  /** The connection and catalog rows are left out of the list. */
  minorHidden: ReadSignal<boolean>;
}

export function createLogsCounts(ctx: Ctx, collaborators: LogsCountsCollaborators) {
  const { activityFilter, view, sourceFilter, hasAiActivity, minorHidden } = collaborators;

  const counts = createQuery(ctx, activityCountsQuery, {
    key: (): [ActivityFilter] => [activityFilter.value]
  });
  /** The same filter, flat: only a nested list needs it, since a flat list's counts are flat. */
  const flatFilter = computed<ActivityFilter | null>(() => {
    const f = activityFilter.value;
    if (f.mode === 'all' || f.parentOperationId !== undefined) return null;
    /*
     * While the minor rows hide, the flat read leaves out the work categories. The pick
     * of Automatic lists the reconnects, so its count must hold them. The live
     * mark reads these counts too, and a query's attempt that ends changes them.
     */
    if (minorHidden.value) {
      const { categories: _work, ...rest } = f;
      return { ...rest, mode: 'all' };
    }
    return { ...f, mode: 'all' };
  });
  const flatCounts = createQuery(ctx, activityCountsQuery, {
    key: (): [ActivityFilter] => [flatFilter.value ?? {}],
    enabled: () => flatFilter.value !== null
  });
  /** What a pick would list: the flat counts for the picks that list flat. */
  const optionCounts = computed(() =>
    flatFilter.value === null
      ? counts.data.value
      : pickCounts(counts.data.value, flatCounts.data.value)
  );

  const typeFilterOptions = computed(() => typeOptions(view.value, optionCounts.value));
  const statusFilterOptions = computed(() => statusOptions(counts.data.value));
  const sourceFilterOptions = computed(() => sourceOptions(optionCounts.value));

  /**
   * The Source control shows when it can tell rows apart: with AI history, with Automatic rows,
   * or with a value set (so it can be cleared). Hiding it without AI history would
   * hide Automatic from everyone.
   */
  const showSourceFilter = computed(
    () =>
      hasAiActivity.value ||
      (optionCounts.value?.origins['system'] ?? 0) > 0 ||
      sourceFilter.value !== 'all'
  );

  /**
   * The counts of the list's filter, nested and flat, as one string with the filter they are of:
   * the total and the rows of each state. A change under the same filter says a row of the filter
   * came, went or changed its state, which is what the live list's mark needs
   * (`logsModal.live.ts`). `undefined` while a read is in flight.
   */
  const changeKey = computed<{ filter: string; counts: string } | undefined>(() => {
    if (counts.isFetching.value || (flatFilter.value !== null && flatCounts.isFetching.value)) {
      return undefined;
    }
    const shape = (c: ActivityFacetCounts | undefined) =>
      c ? [c.total, Object.entries(c.states).sort(([a], [b]) => a.localeCompare(b))] : null;
    return {
      filter: JSON.stringify(activityFilter.value),
      counts: JSON.stringify([
        shape(counts.data.value),
        flatFilter.value === null ? null : shape(flatCounts.data.value)
      ])
    };
  });

  /**
   * The Error rows of the list's filter, or `null` at zero or before the counts land. The server
   * counts the states under the filter less its Status, so this is the number Status Error would
   * list, the number on its option too.
   */
  const failedCount = computed(() => {
    const count = counts.data.value?.states['error'] ?? 0;
    return count > 0 ? count : null;
  });

  /**
   * How many connection and catalog rows the list leaves out, for "Show connections and
   * object loads (N)", or `null` while they show or before the counts land. The server counts
   * the categories under the filter less its own categories, so this is what the switch adds:
   * roots only in a nested list, as the list would draw them.
   */
  const hiddenMinorCount = computed(() => {
    if (!minorHidden.value) return null;
    const categories = counts.data.value?.categories;
    if (!categories) return null;
    return (categories['connection'] ?? 0) + (categories['catalog'] ?? 0);
  });

  return {
    counts,
    changeKey,
    hiddenMinorCount,
    typeFilterOptions,
    statusFilterOptions,
    sourceFilterOptions,
    showSourceFilter,
    failedCount
  };
}
