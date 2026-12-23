/**
 * The operation-logs browser's read surface: subscriptions, auto-select, keyboard and selection.
 * Writes and exports, covered state, pages and filters live in the `logsModal.*.ts` siblings.
 * Auto-select is a write, so a refresh does not move the selection.
 */

import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { mcpActivityGateCountQuery } from '@renderer/data/queries/mcp';
import {
  type ActivityFilter,
  type ActivityRow,
  activityDetailQuery,
  activityFacetsQuery,
  operationLogsResponseConfigQuery,
  operationLogsRetentionLimitQuery,
  operationLogsStorageSizeQuery
} from '@renderer/data/queries/operationLogs';
import { createLogsInspect } from './detail/logsModal.inspect';
import { createLogsCounts } from './filters/logsModal.counts';
import { createFacetOptions } from './filters/logsModal.facetOptions';
import {
  createFilterHandlers,
  createLogsFilters,
  readParentLabel
} from './filters/logsModal.filters';
import type { LogsPresetFilter } from './filters/logsModal.views';
import { createLogsLive } from './list/logsModal.live';
import { createLogsNesting } from './list/logsModal.nesting';
import { createLogsPaging } from './list/logsModal.paging';
import { createLogsPickModes } from './list/logsModal.pickModes';
import { clearListSelection, stepSelection } from './list/logsModal.selection';
import { createLogsModalActions } from './logsModal.actions';
import { createLogsExport } from './logsModal.export';
import { createLogsNarrow } from './logsModal.narrow';
import { keepLogsPlace, recallLogsPlace } from './logsModal.place';
import { createLogsSettings } from './logsModal.settings';

export interface LogsModalControllerProps {
  /** From the modal system's context; a controller cannot read it itself. */
  modalId: string;
  /** Select this log on open — the AI Activity window links in this way. */
  initialLogId?: string;
  /** AI Activity is directly under this window. See `ModalPropsMap['logs']`. */
  openedFrom?: 'ai-activity';
  /** A closed filter applied once at construction; a restored place wins. */
  initialFilter?: LogsPresetFilter;
}

export const logsModalController = defineController((ctx, props: LogsModalControllerProps) => {
  const { modalId } = props;

  /** Where this window was when another modal covered it, if it was (`logsModal.place.ts`). */
  const { key: placeKey, restored, handedBack, viewMemo } = recallLogsPlace(modalId);

  const filterState = createLogsFilters(ctx, restored, props.initialFilter);
  const {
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
    searchHighlight,
    activityFilter,
    facetFilter,
    activeFilterCount,
    hasActiveFilters
  } = filterState;

  /**
   * AI Activity's cross-link landing, armed before the list resolves since it is rarely on page
   * one.
   */
  const selectedLogId = signal<string | null>(
    handedBack ?? (restored ? restored.selectedLogId : (props.initialLogId ?? null))
  );
  /** The narrow layout: the list, then the detail with Back (`logsModal.narrow.ts`). */
  const { narrow, detailOpen, setNarrow, openDetail, handleBack, backOnEscape } = createLogsNarrow(
    selectedLogId,
    // A cross-link lands on its entry, which may be a hidden minor row with no row to click
    // in the narrow list.
    handedBack === undefined && !restored && props.initialLogId !== undefined
  );
  /** The ticks of a bulk delete and the two sides of a comparison (`logsModal.pickModes.ts`). */
  const { multiSelectMode, selectedIds, diffMode, diffLogIds, ...pickHandlers } =
    createLogsPickModes(() => visibleLogRows.value);

  const collapsedBlocks = signal<Set<string>>(new Set(restored?.collapsedBlocks ?? []));
  const showSettings = signal(restored?.showSettings ?? false);

  keepLogsPlace(ctx, placeKey, () => ({
    viewId: viewId.peek(),
    parentOperationId: parentOperationId.peek(),
    parentLabel: parentLabel.peek(),
    showMinorWork: showMinorWork.peek(),
    expandedIds: [...expandedIds.peek()],
    operationTypeFilter: operationTypeFilter.peek(),
    statusFilter: statusFilter.peek(),
    connectionFilter: connectionFilter.peek(),
    timeRangeFilter: timeRangeFilter.peek(),
    collectionFilter: collectionFilter.peek(),
    sourceFilter: sourceFilter.peek(),
    providerFilter: providerFilter.peek(),
    search: searchInput.peek(),
    walk: paging.walk(),
    selectedLogId: selectedLogId.peek(),
    collapsedBlocks: [...collapsedBlocks.peek()],
    showSettings: showSettings.peek(),
    view: viewMemo
  }));

  /** Whether any MCP history exists, so the Source filter is worth offering; push-invalidated. */
  const aiActivityTotalCount = createQuery(ctx, mcpActivityGateCountQuery, { key: () => [] as [] });
  const hasAiActivity = computed(() => (aiActivityTotalCount.data.value ?? 0) > 0);

  /** The export's filter: the list's, less the hidden work categories. */
  const exportFilter = computed<ActivityFilter>(() => {
    const f = activityFilter.value;
    if (!minorHidden.value) return f;
    const { categories: _work, ...rest } = f;
    return rest;
  });
  const { includeRequests, isExporting, toggleIncludeRequests, handleExport } = createLogsExport(
    ctx,
    exportFilter
  );

  /** The counts and the option labels (`logsModal.counts.ts`). */
  const { changeKey, ...countsAndLabels } = createLogsCounts(ctx, {
    activityFilter,
    view,
    sourceFilter,
    hasAiActivity,
    minorHidden
  });

  /** The keyed pages, the count and the walk (`logsModal.paging.ts`). */
  /** Scrolled down the list: the first page holds (`logsModal.live.ts`). */
  const listScrolled = signal(false);
  const paging = createLogsPaging(ctx, activityFilter, restored?.walk, listScrolled);
  /** A filter, search or page change ends the hold, which would show the old key's rows. */
  const resetList = (): void => {
    listScrolled.set(false);
    paging.reset();
  };
  const { logs, totalCount, totalPages } = paging;
  const rows = computed<ActivityRow[] | undefined>(() => logs.data.value?.rows);
  const { newActivity, setListScrolled, showNewActivity } = createLogsLive(ctx, {
    page: paging.page,
    listScrolled,
    reset: resetList,
    rows,
    changeKey
  });

  /** The open rows and the flat list the view draws (`logsModal.nesting.ts`). */
  const { nested, expandedIds, visibleRows, visibleLogRows, toggleExpanded, expandKey } =
    createLogsNesting(ctx, { rows, activityFilter, restored: restored?.expandedIds });

  const filterHandlers = createFilterHandlers(ctx, filterState, resetList);

  const facets = createQuery(ctx, activityFacetsQuery, {
    key: (): [ActivityFilter] => [facetFilter.value]
  });
  const storageSize = createQuery(ctx, operationLogsStorageSizeQuery, { key: () => [] as [] });
  const retentionLimit = createQuery(ctx, operationLogsRetentionLimitQuery, {
    key: () => [] as []
  });
  const responseConfig = createQuery(ctx, operationLogsResponseConfigQuery, {
    key: () => [] as []
  });
  /** The settings pane's writes (`logsModal.settings.ts`). */
  const settingsWrites = createLogsSettings(ctx, responseConfig.data);

  /** Every engine's profile summaries, for the Connection control. */
  const connectionsSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] as [] });
  const facetOptions = createFacetOptions({
    connectionFilter,
    collectionFilter,
    providerFilter,
    facets: facets.data,
    connections: connectionsSub.data
  });

  /** One definition for the detail and both diff sides, each gated reactively. */
  const selectedLogDetail = createQuery(ctx, activityDetailQuery, {
    key: (): [string] => [selectedLogId.value ?? ''],
    enabled: () => !!selectedLogId.value && !multiSelectMode.value && !diffMode.value
  });

  /** A preset names the run by its ID: its summary comes from the parent's record. */
  readParentLabel(ctx, filterState, selectedLogDetail.data);

  const diffLogA = createQuery(ctx, activityDetailQuery, {
    key: (): [string] => [diffLogIds.value[0] ?? ''],
    enabled: () => diffMode.value && !!diffLogIds.value[0]
  });

  const diffLogB = createQuery(ctx, activityDetailQuery, {
    key: (): [string] => [diffLogIds.value[1] ?? ''],
    enabled: () => diffMode.value && !!diffLogIds.value[1]
  });

  /** Every action on a log, with private mutations; the footer reads two spinners. */
  const {
    handleClearLogs,
    handleDeleteLog,
    handleBulkDelete,
    handleCopyCode,
    handleOpenInTab,
    handleExportServerLogs,
    handleOpenAiActivity,
    isAddTabPending,
    isClearPending,
    isBulkDeleting
  } = createLogsModalActions(ctx, {
    modalId,
    ...(props.openedFrom ? { openedFrom: props.openedFrom } : {}),
    logs: { refetch: () => logs.refetch() },
    selectedLogId,
    selectedIds,
    multiSelectMode
  });

  /** From the page when present, else the by-id record, since a linked log is often off-page. */
  const selectedLog = computed<ActivityRow | null>(() => {
    const id = selectedLogId.value;
    if (!id) return null;
    const row = visibleLogRows.value.find((log) => log.logId === id);
    if (row) return row;
    const detail = selectedLogDetail.data.value;
    // Ids compared, not assumed: a keyed query serves the PREVIOUS key's data for the turn
    // before its own fetch lands, and rendering another log's record as this one is worse than
    // rendering the loading state for a frame.
    return detail && detail.activity.logId === id ? detail.activity : null;
  });

  /** The steps, a query's attempts and the connection row's actions (`logsModal.inspect.ts`). */
  const inspect = createLogsInspect(ctx, {
    selectedLog,
    detail: selectedLogDetail.data,
    enabled: () => !multiSelectMode.value && !diffMode.value,
    now: filterState.now,
    profileIds: computed(() => new Set((connectionsSub.data.value ?? []).map((p) => p.id))),
    handleCopyCode
  });

  /** Keyed by page, so a poll keeps the selection and Escape can still clear it. */
  let autoSelectedFor: string | null = null;
  ctx.effect(() => {
    const list = rows.value;
    const listKey = JSON.stringify(paging.pageKey.value);
    // A list that has gone away — cleared, or filtered down to nothing — releases the latch:
    // whatever arrives next is a new list to open, even under the same filters. That is the
    // difference between "the user emptied the log" and "the user pressed Escape".
    if (!list || list.length === 0) {
      autoSelectedFor = null;
      return;
    }
    if (multiSelectMode.value || diffMode.value) return;
    if (autoSelectedFor === listKey) return;
    autoSelectedFor = listKey;
    // Untracked: a tracked read here is what would make a clear re-fire the effect.
    if (selectedLogId.peek()) return;
    selectedLogId.set(list[0]!.logId);
  });

  /**
   * Arrows and Escape over the rows (`logsModal.selection.ts`); answers whether it handled the key.
   */
  function navigateSelection(delta: 1 | -1): boolean {
    return stepSelection(visibleLogRows.value, (log) => log.logId, selectedLogId, delta);
  }

  function clearSelection(): boolean {
    return backOnEscape() || clearListSelection(visibleLogRows.value, selectedLogId);
  }

  /** Right and Left on the list: open or close a root, or go up from a child. */
  function expandSelection(dir: 'open' | 'close'): boolean {
    return expandKey(selectedLogId.value, dir, (logId) => selectedLogId.set(logId));
  }

  function toggleCollapsed(key: string): void {
    const next = new Set(collapsedBlocks.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    collapsedBlocks.set(next);
  }

  function handleToggleSettings(): void {
    showSettings.update((v) => !v);
  }

  /** Opens on top; Logs unmounts and returns through `coveredModalMemory`. */
  function handleOpenReportIssue(): void {
    ctx.deps.modals.openRegistry('report-issue', {});
  }

  /** A page turn clears the selection so auto-select picks the new page's first row. */
  function handlePrevPage(): void {
    if (paging.page.value === 0) return;
    selectedLogId.set(null);
    listScrolled.set(false);
    paging.previous();
  }

  function handleNextPage(): void {
    if (!paging.canTurnOn.value) return;
    selectedLogId.set(null);
    listScrolled.set(false);
    paging.next();
  }

  function handleSelectLog(logId: string): void {
    selectedLogId.set(logId);
  }

  return {
    /** Gates the Source filter — see above. */
    hasAiActivity,
    ...countsAndLabels,

    // Filters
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
    searchHighlight,
    hasActiveFilters,
    activeFilterCount,
    ...filterHandlers,

    // Options derived from server data
    ...facetOptions,

    // List
    logs,
    newActivity,
    setListScrolled,
    showNewActivity,
    visibleRows,
    nested,
    expandedIds,
    toggleExpanded,
    expandSelection,
    totalCount,
    totalPages,
    page: paging.page,
    handlePrevPage,
    handleNextPage,

    // The narrow layout
    narrow,
    detailOpen,
    setNarrow,
    openDetail,
    handleBack,

    // Selection
    selectedLog,
    ...inspect,
    selectedLogId,
    selectedLogDetail,
    handleSelectLog,
    navigateSelection,
    clearSelection,

    // Multi-select
    multiSelectMode,
    selectedIds,
    // The handlers of both picking modes.
    ...pickHandlers,
    handleBulkDelete,
    isBulkDeleting,

    // Diff
    diffMode,
    diffLogIds,
    diffLogA,
    diffLogB,

    // Settings
    showSettings,
    handleToggleSettings,
    retentionLimit,
    responseConfig,
    ...settingsWrites,
    storageSize,

    // Actions
    handleClearLogs,
    handleDeleteLog,
    handleCopyCode,
    handleOpenInTab,
    handleExport,
    exportIncludeRequests: includeRequests,
    isExporting,
    toggleIncludeRequests,
    handleExportServerLogs,
    handleOpenReportIssue,
    handleOpenAiActivity,
    isClearPending,

    // Code blocks
    collapsedBlocks,
    toggleCollapsed,

    isAddTabPending,

    /** The splitter and scroll position the bridge restores and records. */
    viewMemo
  };
});
