/**
 * The Logs modal's filters: the filter signals, the debounced search, the 30 s clock, the canonical
 * filter and the handlers. A sibling module (`.wiki/guides/client-architecture.md`) in
 * two halves, because the pages need the filter and the handlers need the pages' `reset`:
 * `createLogsFilters` runs before `createLogsPaging`, `createFilterHandlers` after. A view
 * (`logsModal.views.ts`) is the filter's base; `parentOperationId` lists one operation's children.
 * A preset (`initialFilter`) seeds once; a restored place wins over it.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createField, createQuery, debounced, signal } from '@kontsedal/olas-core';
import {
  type ActivityDetail,
  type ActivityFilter,
  activityDetailQuery
} from '@renderer/data/queries/operationLogs';
import {
  type DisplayState,
  NOW_TICK_MS,
  SEARCH_DEBOUNCE_MS,
  SEARCH_TEXT_MAX,
  startDateFor,
  typeFilterOf
} from '../logsModal.helpers';
import type { LogsPlace } from '../logsModal.place';
import type { LogsSourceFilter } from '../logsModal.types';
import {
  derivedViewId,
  type LogsPresetFilter,
  logViewOf,
  presetValues,
  viewAsFilters,
  viewFilter,
  WORK_CATEGORIES
} from './logsModal.views';

export function createLogsFilters(
  ctx: Ctx,
  restored: LogsPlace | undefined,
  preset: LogsPresetFilter | undefined
) {
  /** What the preset sets, used only when no place is restored (`restored ?? preset`). */
  const seed = restored ? undefined : presetValues(preset);
  /** A place saved while the view was a tab keeps its view as Type and Status. */
  const restoredFilters = viewAsFilters(
    restored?.viewId,
    typeFilterOf(restored?.operationTypeFilter),
    restored?.statusFilter ?? 'all'
  );
  /** `category.action`, or a category alone. A 2.0 type maps here. */
  const operationTypeFilter = signal<string>(seed?.type ?? restoredFilters.type);
  const statusFilter = signal<DisplayState | 'all'>(seed?.status ?? restoredFilters.status);
  /**
   * Every read uses the All view: the Type and Status filters scope the list, and Type
   * Connections lists flat. `viewId` is what the filters amount to, for the empty list's words
   * and the saved place.
   */
  const view = computed(() => logViewOf('all'));
  const viewId = computed(() =>
    minorHidden.value ? 'work' : derivedViewId(operationTypeFilter.value, statusFilter.value)
  );
  const connectionFilter = signal<string>(seed?.connection ?? restored?.connectionFilter ?? 'all');
  const timeRangeFilter = signal<string>(restored?.timeRangeFilter ?? 'all');
  const collectionFilter = signal<string>(restored?.collectionFilter ?? 'all');
  const sourceFilter = signal<LogsSourceFilter>(restored?.sourceFilter ?? 'all');
  const providerFilter = signal<string>(seed?.provider ?? restored?.providerFilter ?? 'all');
  /** The attempts of one run: the children of this operation. */
  const parentOperationId = signal<string | null>(
    seed?.parentOperationId ?? restored?.parentOperationId ?? null
  );
  /** The run's summary, for the chip. A preset names no summary. */
  const parentLabel = signal<string | null>(restored?.parentLabel ?? null);
  /**
   * Whether the connection and catalog rows show while no Type is picked. Off by
   * default: a test, a connect, a reconnect or a load of objects is minor work, and it buried the
   * queries and the changes a reader opens the window for.
   */
  const showMinorWork = signal<boolean>(restored?.showMinorWork ?? false);
  /**
   * The minor rows are left out: no Type and no run filter decide the categories, the Source
   * is not Automatic, and the switch is off. A Type pick of a connection or catalog type shows
   * them. So does Source Automatic, because nearly every Automatic row is a reconnect.
   */
  const minorHidden = computed(
    () =>
      !showMinorWork.value &&
      operationTypeFilter.value === 'all' &&
      parentOperationId.value === null &&
      sourceFilter.value !== 'system'
  );
  // Annotated: `createField(ctx, '')` narrows to `Field<''>` under strict TS.
  const searchInput = createField<string>(ctx, restored?.search ?? '');

  /**
   * Re-read every 30s so a relative time filter ("Last Hour") keeps meaning what it says while
   * the modal stays open. Cleared on dispose.
   */
  const now = signal(ctx.deps.now());
  const ticker = setInterval(() => now.set(ctx.deps.now()), NOW_TICK_MS);
  ctx.onDispose(() => clearInterval(ticker));

  const debouncedSearch = debounced(searchInput, SEARCH_DEBOUNCE_MS);
  ctx.onDispose(() => debouncedSearch.dispose());

  const searchHighlight = computed(() => debouncedSearch.value.trim());

  const startDate = computed(() => startDateFor(timeRangeFilter.value, now.value));

  /**
   * The canonical filter of every read: the list, the count and the facets. The view, the
   * type, the status and the run filter build its base (`viewFilter`). All and Queries and
   * changes list the roots, so a query's attempts show under it; the connection views
   * list every connection row flat.
   */
  const activityFilter = computed<ActivityFilter>(() => {
    const f = viewFilter(
      view.value,
      operationTypeFilter.value,
      statusFilter.value,
      parentOperationId.value
    );
    // Most Automatic rows are children (a reconnect under a run), so that pick lists flat, as a
    // connection Type does.
    if (sourceFilter.value === 'system' && f.parentOperationId === undefined) f.mode = 'all';
    // The minor rows left out: only the work categories.
    if (minorHidden.value) f.categories = [...WORK_CATEGORIES];
    if (connectionFilter.value !== 'all') f.connectionId = connectionFilter.value;
    if (collectionFilter.value !== 'all') f.target = { collection: collectionFilter.value };
    if (sourceFilter.value !== 'all') f.origins = [sourceFilter.value];
    if (providerFilter.value !== 'all') f.providers = [providerFilter.value];
    // The filter takes at most 256 characters: a longer paste searches its start, and
    // the list does not fail.
    const text = debouncedSearch.value.trim().slice(0, SEARCH_TEXT_MAX);
    if (text) f.text = text;
    if (startDate.value) f.from = startDate.value.getTime();
    return f;
  });

  /**
   * The facets' filter: the list's less the collection, so picking a collection does not refetch
   * the dropdown. The server leaves out each facet's own field anyway.
   */
  const facetFilter = computed<ActivityFilter>(() => {
    const { target: _collection, ...rest } = activityFilter.value;
    return rest;
  });

  const activeFilterCount = computed(
    () =>
      [
        operationTypeFilter.value !== 'all',
        statusFilter.value !== 'all',
        connectionFilter.value !== 'all',
        timeRangeFilter.value !== 'all',
        collectionFilter.value !== 'all',
        sourceFilter.value !== 'all',
        providerFilter.value !== 'all',
        parentOperationId.value !== null,
        showMinorWork.value,
        searchInput.value.trim() !== ''
      ].filter(Boolean).length
  );

  const hasActiveFilters = computed(() => activeFilterCount.value > 0);

  return {
    /** The 30 s clock: the time filter's start, and a running row's timeline. */
    now,
    viewId,
    view,
    parentOperationId,
    parentLabel,
    showMinorWork,
    minorHidden,
    operationTypeFilter,
    statusFilter,
    connectionFilter,
    timeRangeFilter,
    collectionFilter,
    sourceFilter,
    providerFilter,
    searchInput,
    debouncedSearch,
    searchHighlight,
    activityFilter,
    facetFilter,
    activeFilterCount,
    hasActiveFilters
  };
}

export type LogsFilterState = ReturnType<typeof createLogsFilters>;

/**
 * The run's summary for the "Attempts of" chip when a preset names the run by its ID only:
 * without it the chip would print "Attempts of: one run". The selected attempt's record names its
 * parent's log ID, and the parent's record names its summary. The read stops once the label is
 * set. A parent the log no longer holds is `unavailable`, and the chip keeps "one run".
 */
export function readParentLabel(
  ctx: Ctx,
  state: Pick<LogsFilterState, 'parentOperationId' | 'parentLabel'>,
  selectedDetail: ReadSignal<ActivityDetail | undefined>
): void {
  const { parentOperationId, parentLabel } = state;
  const parentLogId = computed<string | null>(() => {
    const run = parentOperationId.value;
    if (run === null || parentLabel.value !== null) return null;
    const record = selectedDetail.value;
    if (record?.activity.parentOperationId !== run || typeof record.parent !== 'object') {
      return null;
    }
    return record.parent.logId;
  });
  const parentRecord = createQuery(ctx, activityDetailQuery, {
    key: (): [string] => [parentLogId.value ?? ''],
    enabled: () => parentLogId.value !== null
  });
  ctx.effect(() => {
    const record = parentRecord.data.value;
    const run = parentOperationId.value;
    // A keyed read serves the previous key's record for a turn: check it is this run's.
    if (!record || run === null || record.activity.operationId !== run) return;
    if (parentLabel.peek() === null && record.activity.summary) {
      parentLabel.set(record.activity.summary);
    }
  });
}

/** The filter handlers. Each change goes back to page 1, so each one calls the pages' `reset`. */
export function createFilterHandlers(
  ctx: Ctx,
  state: LogsFilterState,
  reset: () => void
): {
  handleOperationTypeChange: (value: string) => void;
  handleStatusChange: (value: string) => void;
  handleConnectionChange: (value: string) => void;
  handleTimeRangeChange: (value: string) => void;
  handleCollectionChange: (value: string) => void;
  handleSourceChange: (value: string) => void;
  handleProviderChange: (value: string) => void;
  showAttemptsOf: (row: { operationId: string; summary: string }) => void;
  showConnectionAttempts: (connectionId: string) => void;
  clearParentFilter: () => void;
  /** Show or hide the connection and catalog rows. */
  setShowMinorWork: (show: boolean) => void;
  resetFilters: () => void;
} {
  const {
    parentOperationId,
    parentLabel,
    showMinorWork,
    operationTypeFilter,
    statusFilter,
    connectionFilter,
    timeRangeFilter,
    collectionFilter,
    sourceFilter,
    providerFilter,
    searchInput
  } = state;
  const debouncedSearch: ReadSignal<string> = state.debouncedSearch;

  /**
   * The one effect the debounce needs. A new search is a new result set, so the pager has to go
   * back to the first page — and it must fire on the *debounced* value, not the keystroke, or the
   * page would reset mid-typing. Every other filter resets the page inside its own handler.
   */
  let searchSettled = false;
  ctx.effect(() => {
    void debouncedSearch.value;
    // Not on the first run: that is construction, and a window uncovered on page 3 must stay on
    // page 3. A search that has not changed is not a new result set.
    if (!searchSettled) {
      searchSettled = true;
      return;
    }
    reset();
  });

  function handleOperationTypeChange(value: string): void {
    operationTypeFilter.set(typeFilterOf(value));
    reset();
  }

  /** "Show all N attempts": the list of one run's children, with paging, counts and export. */
  function showAttemptsOf(row: { operationId: string; summary: string }): void {
    operationTypeFilter.set('connection');
    statusFilter.set('all');
    collectionFilter.set('all');
    parentOperationId.set(row.operationId);
    parentLabel.set(row.summary);
    reset();
  }

  /** "Show attempts for this connection": the Connections view on one profile. */
  function showConnectionAttempts(connectionId: string): void {
    operationTypeFilter.set('connection');
    statusFilter.set('all');
    collectionFilter.set('all');
    parentOperationId.set(null);
    parentLabel.set(null);
    connectionFilter.set(connectionId);
    reset();
  }

  function clearParentFilter(): void {
    parentOperationId.set(null);
    parentLabel.set(null);
    reset();
  }

  function handleStatusChange(value: string): void {
    statusFilter.set(value as DisplayState | 'all');
    reset();
  }

  function handleConnectionChange(value: string): void {
    connectionFilter.set(value);
    reset();
  }

  function handleTimeRangeChange(value: string): void {
    timeRangeFilter.set(value);
    reset();
  }

  function handleCollectionChange(value: string): void {
    collectionFilter.set(value);
    reset();
  }

  function handleSourceChange(value: string): void {
    sourceFilter.set(value as LogsSourceFilter);
    reset();
  }

  function handleProviderChange(value: string): void {
    providerFilter.set(value);
    reset();
  }

  function setShowMinorWork(show: boolean): void {
    showMinorWork.set(show);
    reset();
  }

  function resetFilters(): void {
    showMinorWork.set(false);
    operationTypeFilter.set('all');
    statusFilter.set('all');
    connectionFilter.set('all');
    timeRangeFilter.set('all');
    collectionFilter.set('all');
    sourceFilter.set('all');
    providerFilter.set('all');
    parentOperationId.set(null);
    parentLabel.set(null);
    searchInput.set('');
    reset();
  }

  return {
    handleOperationTypeChange,
    handleStatusChange,
    handleConnectionChange,
    handleTimeRangeChange,
    handleCollectionChange,
    handleSourceChange,
    handleProviderChange,
    showAttemptsOf,
    showConnectionAttempts,
    clearParentFilter,
    setShowMinorWork,
    resetFilters
  };
}
